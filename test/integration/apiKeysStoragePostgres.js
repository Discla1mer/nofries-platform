'use strict';

const { randomUUID, randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { applyMigrations } = require('../../scripts/db-migrate');

// Native checks of migration 0056 (#1409 API keys), registered by the disposable PostgreSQL suite.
const keys = 'nofries.dashboard_api_keys';
const migration = '0056_api_keys.sql';
const inverse = readFileSync(path.join(__dirname, '../../database/proposals/0056-api-keys-rollback.sql'), 'utf8');
const admin = randomUUID() + ':' + randomUUID();
const other = randomUUID() + ':' + randomUUID();
const target = process.env.NOFRIES_TEST_DATABASE_URL;
const NOW = "date_trunc('milliseconds', clock_timestamp())";

module.exports = function registerApiKeysStorage() {
    (target ? describe : describe.skip)('0056 API keys', () => {
        const suffix = randomUUID().replaceAll('-', '');
        const name = 'nofries_api_keys_' + suffix;
        let control, db, created;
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
            db = new Client({ connectionString: url.href });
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
        async function as(role, subject, tenantId = 'synthetic-a', organisationId = 'shared-org', token = '') {
            await query('RESET ROLE');
            await query('SET LOCAL ROLE ' + role);
            await query(`SELECT set_config('nofries.tenant_id', $1, true), set_config('nofries.organisation_id', $2, true),
                set_config('nofries.subject_key', $3, true), set_config('nofries.api_token_sha256', $4, true)`, [tenantId, organisationId, subject, token]);
        }
        // A key holder: runtime with no tenant, organisation or subject, presenting one digest.
        const holder = token => as('nofries_runtime', '', '', '', token);
        async function rejectsDb(expected, work) {
            await query('SAVEPOINT denied');
            await expect(work()).rejects.toMatchObject(expected);
            await query('ROLLBACK TO SAVEPOINT denied');
            await query('RELEASE SAVEPOINT denied');
        }
        const digest = () => randomBytes(32).toString('hex');
        function issue({ tenant = 'synthetic-a', org = 'shared-org', token = digest(), label = 'Reporting', scope = 'summary.read', days = 90, extra = {} } = {}) {
            const row = { key_id: randomUUID(), tenant_id: tenant, organisation_id: org, token_sha256: token, label, scope, ...extra };
            const columns = Object.keys(row);
            return query(`INSERT INTO ${keys} (${columns.join(', ')}, expires_at)
                VALUES (${columns.map((_, i) => '$' + (i + 1)).join(',')}, ${NOW} + make_interval(days => $${columns.length + 1})) RETURNING key_id`,
            [...columns.map(key => row[key]), days]);
        }

        test('an organisation member creates, lists and revokes its own keys; the database stamps the creator', async () => {
            await as('nofries_runtime', admin);
            const id = (await issue()).rows[0].key_id;
            expect((await query(`SELECT label, created_by, revoked_at, last_used_at FROM ${keys}`)).rows)
                .toEqual([{ label: 'Reporting', created_by: admin, revoked_at: null, last_used_at: null }]);
            for (const invalid of [{ label: '' }, { label: ' padded' }, { label: 'x'.repeat(61) }, { label: 'bell\u0007' },
                { scope: 'evidence.write' }, { days: 367 }, { days: 0 }, { token: 'not-a-digest' }]) {
                await rejectsDb({ code: '23514' }, () => issue(invalid));
            }
            await rejectsDb({ code: '42501' }, () => issue({ extra: { created_by: other } }));
            await rejectsDb({ code: '42501' }, () => issue({ extra: { created_at: new Date().toISOString() } }));
            await rejectsDb({ code: '42501' }, () => issue({ tenant: 'synthetic-b' }));
            await rejectsDb({ code: '42501' }, () => issue({ org: 'other-org' }));
            await rejectsDb({ code: '42501' }, () => query(`UPDATE ${keys} SET label='Renamed'`));
            await rejectsDb({ code: '42501' }, () => query(`DELETE FROM ${keys}`));
            await rejectsDb({ message: 'api_key_invalid' }, () => query(`UPDATE ${keys} SET revoked_at=${NOW}, last_used_at=${NOW}`));
            expect((await query(`UPDATE ${keys} SET revoked_at=${NOW} WHERE key_id=$1`, [id])).rowCount).toBe(1);
            // A revoked key stays revoked.
            expect((await query(`UPDATE ${keys} SET revoked_at=NULL WHERE key_id=$1`, [id])).rowCount).toBe(0);
            for (const values of [['synthetic-b', 'shared-org'], ['synthetic-a', 'other-org']]) {
                await as('nofries_runtime', admin, ...values);
                expect((await query(`SELECT key_id FROM ${keys}`)).rows).toEqual([]);
            }
            await as('nofries_runtime', '');
            expect((await query(`SELECT key_id FROM ${keys}`)).rows).toEqual([]);
        });

        test('a key holder sees only its one live row and can only stamp its use', async () => {
            const token = digest(), spare = digest();
            await as('nofries_runtime', admin);
            const id = (await issue({ token })).rows[0].key_id;
            await issue({ token: spare });
            await holder(token);
            expect((await query(`SELECT key_id, tenant_id, organisation_id, created_by FROM ${keys}`)).rows)
                .toEqual([{ key_id: id, tenant_id: 'synthetic-a', organisation_id: 'shared-org', created_by: admin }]);
            expect((await query(`UPDATE ${keys} SET last_used_at=${NOW} WHERE token_sha256=$1`, [token])).rowCount).toBe(1);
            await rejectsDb({ code: '42501' }, () => query(`UPDATE ${keys} SET revoked_at=${NOW} WHERE token_sha256=$1`, [token]));
            await rejectsDb({ code: '42501' }, () => query(`INSERT INTO ${keys} (key_id, tenant_id, organisation_id, token_sha256, label, scope, expires_at)
                VALUES ($1, 'synthetic-a', 'shared-org', $2, 'Planted', 'summary.read', ${NOW} + interval '1 day')`, [randomUUID(), digest()]));
            await holder(digest());
            expect((await query(`SELECT key_id FROM ${keys}`)).rows).toEqual([]);
            // After revocation the holder sees nothing.
            await as('nofries_runtime', admin);
            await query(`UPDATE ${keys} SET revoked_at=${NOW} WHERE key_id=$1`, [id]);
            await holder(token);
            expect((await query(`SELECT key_id FROM ${keys}`)).rows).toEqual([]);
            expect((await query(`UPDATE ${keys} SET last_used_at=${NOW} WHERE token_sha256=$1`, [token])).rowCount).toBe(0);
        });

        test('the account wipe deletes only its tenant and cannot read digests', async () => {
            for (const tenant of ['synthetic-a', 'synthetic-b']) {
                await as('nofries_runtime', admin, tenant);
                await issue({ tenant });
            }
            await query('RESET ROLE');
            await query('SET LOCAL ROLE nofries_account_wipe');
            await query("SELECT set_config('nofries.wipe_tenant_id', 'synthetic-a', true)");
            await rejectsDb({ code: '42501' }, () => query(`SELECT token_sha256 FROM ${keys}`));
            expect((await query(`DELETE FROM ${keys}`)).rowCount).toBe(1);
            await query('RESET ROLE');
            expect((await query(`SELECT tenant_id FROM ${keys}`)).rows).toEqual([{ tenant_id: 'synthetic-b' }]);
        });

        test('inverse refuses retained rows and a mismatched ledger, then removes the empty table', async () => {
            await as('nofries_runtime', admin);
            await issue();
            await query('RESET ROLE');
            await rejectsDb({ message: 'api_keys_table_not_empty' }, () => query(inverse));
            await query(`DELETE FROM ${keys}`);
            await query('SAVEPOINT known_checksum');
            await query('UPDATE nofries.schema_migrations SET checksum_sha256=$1 WHERE migration_id=$2', ['f'.repeat(64), migration]);
            await rejectsDb({ message: 'api_keys_migration_mismatch' }, () => query(inverse));
            await query('ROLLBACK TO SAVEPOINT known_checksum');
            await query(inverse);
            expect((await query('SELECT to_regclass($1) AS relation', [keys])).rows[0].relation).toBeNull();
            expect((await query('SELECT 1 FROM nofries.schema_migrations WHERE migration_id=$1', [migration])).rows).toEqual([]);
        });
    });
};
