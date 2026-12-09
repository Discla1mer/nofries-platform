'use strict';

const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { applyMigrations } = require('../../scripts/db-migrate');

const table = 'nofries.dashboard_provider_site_bindings';
const migration = '0054_provider_site_bindings.sql';
const inverse = readFileSync(path.join(__dirname, '../../database/proposals/0054-provider-site-bindings-rollback.sql'), 'utf8');
const staff = randomUUID() + ':' + randomUUID();
const customer = randomUUID() + ':' + randomUUID();
const target = process.env.NOFRIES_TEST_DATABASE_URL;

module.exports = function registerProviderSiteBindings() {
    (target ? describe : describe.skip)('0054 staff Datto site links', () => {
        const suffix = randomUUID().replaceAll('-', '');
        const name = 'nofries_psb_' + suffix;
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
        function link({ tenant = 'synthetic-a', org = 'shared-org', revision = 1, status = 'linked',
            site = 'synthetic-site-0001', subject = staff, reason = 'managed_it_onboarding' } = {}) {
            return query(`INSERT INTO ${table} (tenant_id, organisation_id, system, revision, status, site_uid, operation_id,
                staff_subject, reason_code) VALUES ($1,$2,'datto_rmm',$3,$4,$5,$6,$7,$8)`,
            [tenant, org, revision, status, site, randomUUID(), subject, reason]);
        }

        test('staff append scoped revisions as themselves; links and unlinks are typed', async () => {
            await as('nofries_provider_binder', staff);
            await link();
            await link({ revision: 2, status: 'unlinked', site: null, reason: 'offboarding' });
            await rejectsDb({ code: '23505' }, () => link({ revision: 2 }));
            for (const invalid of [{ status: 'linked', site: null }, { status: 'unlinked' }, { site: 'bad site!' },
                { revision: 0 }, { reason: 'other' }]) {
                await rejectsDb({ code: '23514' }, () => link({ revision: 3, ...invalid }));
            }
            await rejectsDb({ code: '42501' }, () => link({ revision: 3, subject: customer }));
            await rejectsDb({ code: '42501' }, () => link({ revision: 3, tenant: 'synthetic-b' }));
            await rejectsDb({ code: '42501' }, () => link({ revision: 3, org: 'other-org' }));
            for (const sql of [`UPDATE ${table} SET status='unlinked'`, `DELETE FROM ${table}`]) {
                await rejectsDb({ code: '42501' }, () => query(sql));
            }
            await as('nofries_provider_binder', staff, 'synthetic-a', 'other-org');
            expect((await query(`SELECT revision FROM ${table}`)).rows).toEqual([]);
        });

        test('the customer runtime reads only its own site link and never the staff columns or writes', async () => {
            await as('nofries_provider_binder', staff);
            await link();
            await as('nofries_runtime', customer);
            expect((await query(`SELECT system, revision, status, site_uid FROM ${table}`)).rows)
                .toEqual([{ system: 'datto_rmm', revision: 1, status: 'linked', site_uid: 'synthetic-site-0001' }]);
            for (const column of ['staff_subject', 'reason_code', 'operation_id']) {
                await rejectsDb({ code: '42501' }, () => query(`SELECT ${column} FROM ${table}`));
            }
            await rejectsDb({ code: '42501' }, () => link({ revision: 2, subject: customer }));
            for (const values of [['synthetic-b', 'shared-org'], ['synthetic-a', 'other-org']]) {
                await as('nofries_runtime', customer, ...values);
                expect((await query(`SELECT revision FROM ${table}`)).rows).toEqual([]);
            }
            await as('nofries_runtime', '');
            expect((await query(`SELECT revision FROM ${table}`)).rows).toEqual([]);
        });

        test('the staff action repository SQL runs under the runtime read and binder append grants', async () => {
            const { LATEST_SQL, INSERT_SQL } = require('../../api/shared/dashboardAdmin/siteLinkRepository');
            await as('nofries_runtime', staff);
            expect((await query(LATEST_SQL, ['synthetic-a', 'shared-org'])).rows).toEqual([]);
            await as('nofries_provider_binder', staff);
            await query(INSERT_SQL, ['synthetic-a', 'shared-org', 1, 'linked', 'synthetic-site-0001', randomUUID(), staff, 'managed_it_onboarding']);
            await query(INSERT_SQL, ['synthetic-a', 'shared-org', 2, 'unlinked', null, randomUUID(), staff, 'offboarding']);
            await as('nofries_runtime', staff);
            expect((await query(LATEST_SQL, ['synthetic-a', 'shared-org'])).rows).toEqual([{ revision: 2, status: 'unlinked', site_uid: null }]);
        });

        test('the account wipe deletes only its tenant and cannot read the site', async () => {
            await as('nofries_provider_binder', staff);
            await link();
            await as('nofries_provider_binder', staff, 'synthetic-b');
            await link({ tenant: 'synthetic-b' });
            await query('RESET ROLE');
            await query('SET LOCAL ROLE nofries_account_wipe');
            await query("SELECT set_config('nofries.wipe_tenant_id', 'synthetic-a', true)");
            await rejectsDb({ code: '42501' }, () => query(`SELECT site_uid FROM ${table}`));
            expect((await query(`DELETE FROM ${table}`)).rowCount).toBe(1);
            await query('RESET ROLE');
            expect((await query(`SELECT tenant_id FROM ${table}`)).rows).toEqual([{ tenant_id: 'synthetic-b' }]);
        });

        test('inverse refuses retained links and a mismatched ledger, then removes an empty table', async () => {
            await as('nofries_provider_binder', staff);
            await link();
            await query('RESET ROLE');
            await query('SAVEPOINT retained');
            await rejectsDb({ message: 'provider_site_bindings_not_empty' }, () => query(inverse));
            await query('ROLLBACK TO SAVEPOINT retained');
            await query(`DELETE FROM ${table}`);
            await query('SAVEPOINT known_checksum');
            await query('UPDATE nofries.schema_migrations SET checksum_sha256=$1 WHERE migration_id=$2', ['f'.repeat(64), migration]);
            await rejectsDb({ message: 'provider_binding_migration_mismatch' }, () => query(inverse));
            await query('ROLLBACK TO SAVEPOINT known_checksum');
            await query(inverse);
            expect((await query('SELECT to_regclass($1) AS relation', [table])).rows[0].relation).toBeNull();
            expect((await query('SELECT 1 FROM nofries.schema_migrations WHERE migration_id=$1', [migration])).rows).toEqual([]);
        });
    });
};
