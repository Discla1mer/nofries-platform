'use strict';

const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { applyMigrations } = require('../../scripts/db-migrate');

const table = 'nofries.dashboard_admin_report_imports';
const migration = '0051_confirmed_admin_report_imports.sql';
const inverse = readFileSync(path.join(__dirname, '../../database/proposals/0051-confirmed-admin-report-imports-rollback.sql'), 'utf8');
const actor = randomUUID() + ':' + randomUUID();
const target = process.env.NOFRIES_TEST_DATABASE_URL;

module.exports = function registerConfirmedAdminReportStorage() {
    (target ? describe : describe.skip)('0051 confirmed aggregate CSV storage', () => {
        const suffix = randomUUID().replaceAll('-', '');
        const name = 'nofries_csv_' + suffix;
        const ownerRole = 'nf_csv_owner_' + suffix;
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
        async function runtime(tenantId = 'synthetic-a', organisationId = 'shared-org', subject = actor) {
            await query('SET LOCAL ROLE nofries_runtime');
            await query(`SELECT set_config('nofries.tenant_id', $1, true), set_config('nofries.organisation_id', $2, true),
                set_config('nofries.subject_key', $3, true)`, [tenantId, organisationId, subject]);
        }
        async function rejectsDb(expected, work) {
            await query('SAVEPOINT denied');
            await expect(work()).rejects.toMatchObject(expected);
            await query('ROLLBACK TO SAVEPOINT denied');
            await query('RELEASE SAVEPOINT denied');
        }
        function insert({ tenant = 'synthetic-a', org = 'shared-org', id = randomUUID(), digest = 'a'.repeat(64),
            covered = 1, total = 2, observed = new Date(0) } = {}) {
            return query(`INSERT INTO ${table} (tenant_id, organisation_id, operation_id, report_sha256,
                mfa_registered, mfa_total, mfa_observed_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
                RETURNING operation_id, accepted_at, accepted_by`, [tenant, org, id, digest, covered, total, observed]);
        }

        test('only typed aggregate columns are retained and acceptance metadata belongs to the database', async () => {
            const columns = await query("SELECT column_name FROM information_schema.columns WHERE table_schema='nofries' AND table_name='dashboard_admin_report_imports' ORDER BY ordinal_position");
            expect(columns.rows.map(row => row.column_name)).toEqual(['tenant_id', 'organisation_id', 'operation_id',
                'report_sha256', 'accepted_at', 'accepted_by', 'mfa_registered', 'mfa_total', 'mfa_observed_at',
                'devices_managed', 'devices_total', 'devices_observed_at']);
            await runtime();
            const { rows: [receipt] } = await insert();
            expect(receipt.accepted_by).toBe(actor);
            expect(receipt.accepted_at).toBeInstanceOf(Date);
            await rejectsDb({ code: '23505' }, () => insert({ id: receipt.operation_id, digest: 'b'.repeat(64) }));
            await rejectsDb({ code: '23505' }, () => insert());
            for (const invalid of [{ covered: 3 }, { total: 100000000 }, { total: null }, { covered: -1 },
                { observed: 'infinity' }, { observed: '2100-01-01' }, { digest: 'invalid' }]) {
                await rejectsDb({ code: '23514' }, () => insert({ digest: 'c'.repeat(64), ...invalid }));
            }
            for (const column of ['accepted_at', 'accepted_by']) {
                await rejectsDb({ code: '42501' }, () => query('INSERT INTO ' + table + ' (' + column + ') VALUES (DEFAULT)'));
            }
            for (const sql of ['UPDATE ' + table + ' SET mfa_total=2', 'DELETE FROM ' + table]) {
                await rejectsDb({ code: '42501' }, () => query(sql));
            }
        });

        test('tenant, organisation and subject bind runtime access and the wipe cannot read counts', async () => {
            await runtime();
            await insert();
            await rejectsDb({ code: '42501' }, () => insert({ tenant: 'synthetic-b' }));
            await rejectsDb({ code: '42501' }, () => insert({ org: 'other-org' }));
            for (const values of [['synthetic-b', 'shared-org'], ['synthetic-a', 'other-org'], ['synthetic-a', 'shared-org', '']]) {
                await runtime(...values);
                expect((await query('SELECT operation_id FROM ' + table)).rows).toEqual([]);
            }
            await runtime('synthetic-b');
            await insert({ tenant: 'synthetic-b' });
            await query('RESET ROLE');
            await query('SET LOCAL ROLE nofries_account_wipe');
            await query("SELECT set_config('nofries.wipe_tenant_id', 'synthetic-a', true)");
            await rejectsDb({ code: '42501' }, () => query('SELECT mfa_total FROM ' + table));
            expect((await query('DELETE FROM ' + table)).rowCount).toBe(1);
            await query('RESET ROLE');
            expect((await query('SELECT tenant_id FROM ' + table)).rows).toEqual([{ tenant_id: 'synthetic-b' }]);
        });

        test('inverse waits for the migration runner and fails closed at the lock deadline', async () => {
            const blocker = new (require('pg').Client)({ connectionString: databaseUrl });
            await blocker.connect();
            try {
                await blocker.query('BEGIN');
                await blocker.query('SELECT pg_advisory_xact_lock(1313822278, 1)');
                await rejectsDb({ code: '55P03' }, () => query(inverse));
                expect((await query('SELECT to_regclass($1) IS NOT NULL AS present', [table])).rows[0].present).toBe(true);
            } finally {
                await blocker.end();
            }
        });

        test('inverse refuses retained or RLS-hidden reports and a mismatched ledger, then removes an empty table', async () => {
            await query('SAVEPOINT empty');
            await runtime();
            await insert();
            await query('RESET ROLE');
            await rejectsDb({ message: 'admin_report_imports_not_empty' }, () => query(inverse));
            await query('CREATE ROLE ' + ownerRole + ' NOSUPERUSER NOBYPASSRLS');
            await query('GRANT USAGE ON SCHEMA nofries TO ' + ownerRole);
            await query('GRANT SELECT, UPDATE ON nofries.schema_migrations TO ' + ownerRole);
            await query('ALTER TABLE ' + table + ' OWNER TO ' + ownerRole);
            await query('SET LOCAL ROLE ' + ownerRole);
            expect((await query('SELECT operation_id FROM ' + table)).rows).toEqual([]);
            await rejectsDb({ code: '42501', message: expect.stringContaining('row-level security') }, () => query(inverse));
            await query('ROLLBACK TO SAVEPOINT empty');
            const ledger = () => query('SELECT migration_id, checksum_sha256 FROM nofries.schema_migrations ORDER BY migration_id');
            const before = (await ledger()).rows;
            await query('SAVEPOINT known_checksum');
            await query('UPDATE nofries.schema_migrations SET checksum_sha256=$1 WHERE migration_id=$2', ['f'.repeat(64), migration]);
            await rejectsDb({ message: 'admin_report_migration_mismatch' }, () => query(inverse));
            await query('ROLLBACK TO SAVEPOINT known_checksum');
            await query(inverse);
            expect((await query('SELECT to_regclass($1) AS relation', [table])).rows[0].relation).toBeNull();
            expect((await ledger()).rows).toEqual(before.filter(row => row.migration_id !== migration));
        });
    });
};
