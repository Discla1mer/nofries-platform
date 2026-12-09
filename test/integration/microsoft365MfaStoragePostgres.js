'use strict';

const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { applyMigrations } = require('../../scripts/db-migrate');

const connections = 'nofries.dashboard_m365_connections';
const reads = 'nofries.dashboard_mfa_registration_reads';
const migration = '0055_microsoft_365_mfa.sql';
const inverse = readFileSync(path.join(__dirname, '../../database/proposals/0055-microsoft-365-mfa-rollback.sql'), 'utf8');
const googleMigration = '0060_google_workspace_2sv_reads.sql';
const googleInverse = readFileSync(path.join(__dirname, '../../database/proposals/0060-google-workspace-2sv-reads-rollback.sql'), 'utf8');
const admin = randomUUID() + ':' + randomUUID();
const other = randomUUID() + ':' + randomUUID();
const target = process.env.NOFRIES_TEST_DATABASE_URL;

module.exports = function registerMicrosoft365MfaStorage() {
    (target ? describe : describe.skip)('0055 Microsoft 365 connections and MFA reads', () => {
        const suffix = randomUUID().replaceAll('-', '');
        const name = 'nofries_m365_' + suffix;
        let control, db, created, databaseUrl;
        const query = (sql, params) => db.query(sql, params);

        beforeAll(async () => {
            const url = new URL(target);
            if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw Error('loopback required');
            const { Client } = require('pg');
            control = new Client({ connectionString: url.href });
            await control.connect();
            await control.query('CREATE DATABASE ' + name);
            created = true;
            url.pathname = '/' + name;
            databaseUrl = url.href;
            db = new Client({ connectionString: databaseUrl });
            await db.connect();
            expect((await applyMigrations({ client: db })).applied).toContain(migration);
            expect((await applyMigrations({ client: db })).applied).toEqual([]);
            for (const tenantId of ['synthetic-a', 'synthetic-b']) {
                const record = { schemaVersion: 1, tenantId, displayName: 'Synthetic tenant', recordStatus: 'active', revision: 0 };
                await query('INSERT INTO nofries.dashboard_tenants VALUES ($1, 1, 0, $2)', [tenantId, record]);
                for (const organisationId of ['shared-org', 'other-org']) {
                    await query('INSERT INTO nofries.dashboard_organisations VALUES ($1, $2, 1, 0, $3)',
                        [tenantId, organisationId, { ...record, organisationId, domains: [] }]);
                }
            }
        });
        afterAll(async () => {
            if (db) await db.end();
            if (control) try {
                if (created) await control.query('DROP DATABASE ' + name + ' WITH (FORCE)');
            } finally { await control.end(); }
        });
        beforeEach(() => query('BEGIN'));
        afterEach(() => query('ROLLBACK'));
        async function as(role, subject, tenantId = 'synthetic-a', organisationId = 'shared-org') {
            await query('RESET ROLE');
            await query('SET LOCAL ROLE ' + role);
            await query(`SELECT set_config('nofries.tenant_id', $1, true), set_config('nofries.organisation_id', $2, true),
                set_config('nofries.subject_key', $3, true)`, [tenantId, organisationId, subject]);
        }
        async function rejectsDb(expected, work) {
            await query('SAVEPOINT denied');
            await expect(work()).rejects.toMatchObject(expected);
            await query('ROLLBACK TO SAVEPOINT denied');
            await query('RELEASE SAVEPOINT denied');
        }
        function connect({ tenant = 'synthetic-a', org = 'shared-org', revision = 1, status = 'connected', directory = randomUUID(), by } = {}) {
            const columns = ['tenant_id', 'organisation_id', 'revision', 'status', 'directory_id', 'operation_id', ...(by ? ['recorded_by'] : [])];
            const values = [tenant, org, revision, status, directory, randomUUID(), ...(by ? [by] : [])];
            return query(`INSERT INTO ${connections} (${columns.join(', ')}) VALUES (${values.map((_, i) => '$' + (i + 1)).join(',')})`, values);
        }
        function reading({ tenant = 'synthetic-a', org = 'shared-org', total = 5, registered = 4, capable = 3, sha = randomUUID().replaceAll('-', '').padEnd(64, '0'), extra = {} } = {}) {
            const row = { tenant_id: tenant, organisation_id: org, operation_id: randomUUID(), read_sha256: sha, source: 'microsoft_graph',
                observed_at: new Date(Date.now() - 60000).toISOString(), users_total: total, mfa_registered: registered, mfa_capable: capable, ...extra };
            const keys = Object.keys(row);
            return query(`INSERT INTO ${reads} (${keys.join(', ')}) VALUES (${keys.map((_, i) => '$' + (i + 1)).join(',')})`, keys.map(k => row[k]));
        }

        test('a company records its own connection revisions; the database sets the actor and time', async () => {
            await as('nofries_runtime', admin);
            await connect();
            await connect({ revision: 2, status: 'disconnected', directory: null });
            expect((await query(`SELECT revision, status, recorded_by FROM ${connections} ORDER BY revision`)).rows)
                .toEqual([{ revision: 1, status: 'connected', recorded_by: admin }, { revision: 2, status: 'disconnected', recorded_by: admin }]);
            await rejectsDb({ code: '23505' }, () => connect({ revision: 2 }));
            for (const invalid of [{ status: 'connected', directory: null }, { status: 'disconnected' }, { status: 'paused' }, { revision: 0 }]) {
                await rejectsDb({ code: '23514' }, () => connect({ revision: 3, ...invalid }));
            }
            await rejectsDb({ code: '42501' }, () => connect({ revision: 3, by: other }));
            await rejectsDb({ code: '42501' }, () => connect({ revision: 3, tenant: 'synthetic-b' }));
            await rejectsDb({ code: '42501' }, () => connect({ revision: 3, org: 'other-org' }));
            for (const sql of [`UPDATE ${connections} SET status='disconnected'`, `DELETE FROM ${connections}`]) {
                await rejectsDb({ code: '42501' }, () => query(sql));
            }
            for (const values of [['synthetic-b', 'shared-org'], ['synthetic-a', 'other-org']]) {
                await as('nofries_runtime', admin, ...values);
                expect((await query(`SELECT revision FROM ${connections}`)).rows).toEqual([]);
            }
            await as('nofries_runtime', '');
            expect((await query(`SELECT revision FROM ${connections}`)).rows).toEqual([]);
        });

        test('MFA readings keep scoped whole-directory counts only', async () => {
            await as('nofries_runtime', admin);
            await reading();
            expect((await query(`SELECT users_total, mfa_registered, mfa_capable, accepted_by FROM ${reads}`)).rows)
                .toEqual([{ users_total: 5, mfa_registered: 4, mfa_capable: 3, accepted_by: admin }]);
            for (const invalid of [{ registered: 6 }, { capable: 6 }, { total: 10001, registered: 0, capable: 0 }, { registered: -1 },
                { extra: { source: 'admin_csv' } }, { extra: { observed_at: new Date(Date.now() + 3600000).toISOString() } }, { sha: 'not-a-digest' }]) {
                await rejectsDb({ code: '23514' }, () => reading(invalid));
            }
            await rejectsDb({ code: '42501' }, () => reading({ extra: { accepted_by: other } }));
            await rejectsDb({ code: '42501' }, () => reading({ extra: { accepted_at: new Date().toISOString() } }));
            await rejectsDb({ code: '42501' }, () => reading({ tenant: 'synthetic-b' }));
            for (const sql of [`UPDATE ${reads} SET users_total=6`, `DELETE FROM ${reads}`]) {
                await rejectsDb({ code: '42501' }, () => query(sql));
            }
            await as('nofries_runtime', admin, 'synthetic-a', 'other-org');
            expect((await query(`SELECT users_total FROM ${reads}`)).rows).toEqual([]);
        });

        // #1438: Google Workspace readings share the table and also count enforced 2-Step Verification.
        test('0060 Google Workspace readings need an enforced count that Microsoft readings never carry', async () => {
            await as('nofries_runtime', admin);
            await reading({ extra: { source: 'google_workspace', mfa_enforced: 2 } });
            await reading();
            expect((await query(`SELECT source, mfa_enforced FROM ${reads} ORDER BY source`)).rows)
                .toEqual([{ source: 'google_workspace', mfa_enforced: 2 }, { source: 'microsoft_graph', mfa_enforced: null }]);
            for (const extra of [{ source: 'google_workspace' }, { source: 'google_workspace', mfa_enforced: 6 },
                { source: 'google_workspace', mfa_enforced: -1 }, { mfa_enforced: 1 }]) {
                await rejectsDb({ code: '23514' }, () => reading({ extra }));
            }
            await query('RESET ROLE');
            await rejectsDb({ message: 'google_workspace_reads_not_empty' }, () => query(googleInverse));
            await query(`DELETE FROM ${reads} WHERE source='google_workspace'`);
            await query('SAVEPOINT known_checksum');
            await query('UPDATE nofries.schema_migrations SET checksum_sha256=$1 WHERE migration_id=$2', ['f'.repeat(64), googleMigration]);
            await rejectsDb({ message: 'google_workspace_migration_mismatch' }, () => query(googleInverse));
            await query('ROLLBACK TO SAVEPOINT known_checksum');
            await query(googleInverse);
            expect((await query(`SELECT count(*)::int AS n FROM ${reads}`)).rows).toEqual([{ n: 1 }]);
            await rejectsDb({ code: '23514' }, () => reading({ extra: { source: 'google_workspace' } }));
            expect((await query('SELECT 1 FROM nofries.schema_migrations WHERE migration_id=$1', [googleMigration])).rows).toEqual([]);
        });

        test('the account wipe deletes only its tenant and cannot read the directory', async () => {
            for (const tenant of ['synthetic-a', 'synthetic-b']) {
                await as('nofries_runtime', admin, tenant);
                await connect({ tenant });
                await reading({ tenant });
            }
            await query('RESET ROLE');
            await query('SET LOCAL ROLE nofries_account_wipe');
            await query("SELECT set_config('nofries.wipe_tenant_id', 'synthetic-a', true)");
            await rejectsDb({ code: '42501' }, () => query(`SELECT directory_id FROM ${connections}`));
            await rejectsDb({ code: '42501' }, () => query(`SELECT users_total FROM ${reads}`));
            expect((await query(`DELETE FROM ${connections}`)).rowCount).toBe(1);
            expect((await query(`DELETE FROM ${reads}`)).rowCount).toBe(1);
            await query('RESET ROLE');
            expect((await query(`SELECT tenant_id FROM ${connections}`)).rows).toEqual([{ tenant_id: 'synthetic-b' }]);
            expect((await query(`SELECT tenant_id FROM ${reads}`)).rows).toEqual([{ tenant_id: 'synthetic-b' }]);
        });

        test('inverse refuses retained rows and a mismatched ledger, then removes empty tables', async () => {
            await as('nofries_runtime', admin);
            await connect();
            await query('RESET ROLE');
            await query('SAVEPOINT retained');
            await rejectsDb({ message: 'microsoft_365_tables_not_empty' }, () => query(inverse));
            await query('ROLLBACK TO SAVEPOINT retained');
            await query(`DELETE FROM ${connections}`);
            await query('SAVEPOINT known_checksum');
            await query('UPDATE nofries.schema_migrations SET checksum_sha256=$1 WHERE migration_id=$2', ['f'.repeat(64), migration]);
            await rejectsDb({ message: 'microsoft_365_migration_mismatch' }, () => query(inverse));
            await query('ROLLBACK TO SAVEPOINT known_checksum');
            await query(inverse);
            for (const table of [connections, reads]) expect((await query('SELECT to_regclass($1) AS relation', [table])).rows[0].relation).toBeNull();
            expect((await query('SELECT 1 FROM nofries.schema_migrations WHERE migration_id=$1', [migration])).rows).toEqual([]);
        });
    });
};
