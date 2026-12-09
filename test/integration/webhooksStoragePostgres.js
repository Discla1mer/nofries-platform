'use strict';

const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { applyMigrations } = require('../../scripts/db-migrate');

// Native checks of migration 0058 (signed webhooks), registered by the disposable PostgreSQL suite.
const endpoints = 'nofries.dashboard_webhook_endpoints';
const events = 'nofries.dashboard_webhook_events';
const migration = '0058_webhooks.sql';
const inverse = readFileSync(path.join(__dirname, '../../database/proposals/0058-webhooks-rollback.sql'), 'utf8');
const admin = randomUUID() + ':' + randomUUID();
const other = randomUUID() + ':' + randomUUID();
const target = process.env.NOFRIES_TEST_DATABASE_URL;
const NOW = "date_trunc('milliseconds', clock_timestamp())";

module.exports = function registerWebhooksStorage() {
    (target ? describe : describe.skip)('0058 webhooks', () => {
        const suffix = randomUUID().replaceAll('-', '');
        const name = 'nofries_webhooks_' + suffix;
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
        async function as(role, subject, tenantId = 'synthetic-a', organisationId = 'shared-org') {
            await query('RESET ROLE');
            await query('SET LOCAL ROLE ' + role);
            await query(`SELECT set_config('nofries.tenant_id', $1, true), set_config('nofries.organisation_id', $2, true),
                set_config('nofries.subject_key', $3, true)`, [tenantId, organisationId, subject]);
        }
        const dispatcher = () => as('nofries_webhook_dispatcher', '', '', '');
        async function rejectsDb(expected, work) {
            await query('SAVEPOINT denied');
            await expect(work()).rejects.toMatchObject(expected);
            await query('ROLLBACK TO SAVEPOINT denied');
            await query('RELEASE SAVEPOINT denied');
        }
        async function register({ tenant = 'synthetic-a', org = 'shared-org', url = 'https://hooks.example.test/nofries',
            label = 'Receiver', types = ['webhook.test', 'assessment.updated'], extra = {} } = {}) {
            const row = { endpoint_id: randomUUID(), tenant_id: tenant, organisation_id: org, url, label, events: types, ...extra };
            const columns = Object.keys(row);
            await query(`INSERT INTO ${endpoints} (${columns.join(', ')}) VALUES (${columns.map((_, i) => '$' + (i + 1)).join(',')})`,
                columns.map(key => row[key]));
            return row.endpoint_id;
        }
        function queue(endpointId, type = 'webhook.test', { tenant = 'synthetic-a', org = 'shared-org', extra = {} } = {}) {
            const row = { event_id: randomUUID(), endpoint_id: endpointId, tenant_id: tenant, organisation_id: org, event_type: type, module: 'overview', ...extra };
            const columns = Object.keys(row);
            return query(`INSERT INTO ${events} (${columns.join(', ')}) VALUES (${columns.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING event_id`,
                columns.map(key => row[key]));
        }

        test('an organisation member registers up to three endpoints for its own organisation only', async () => {
            await as('nofries_runtime', admin);
            const id = await register();
            expect((await query(`SELECT created_by, secret_version, verified_at, disabled_at FROM ${endpoints}`)).rows)
                .toEqual([{ created_by: admin, secret_version: 1, verified_at: null, disabled_at: null }]);
            for (const url of ['http://hooks.example.test/', 'https://user@hooks.example.test/', 'https://hooks.example.test:8443/',
                'https://10.0.0.1/', 'https://Hooks.Example.test/', 'https://localhost/', 'https://hooks.example.test/#frag', 'https://x.test/' + 'a'.repeat(500)]) {
                await rejectsDb({ code: '23514' }, () => register({ url }));
            }
            for (const types of [[], ['secrets.read'], ['webhook.test', null]]) await rejectsDb({ code: '23514' }, () => register({ types }));
            await rejectsDb({ code: '23514' }, () => register({ label: ' padded' }));
            await rejectsDb({ code: '42501' }, () => register({ extra: { created_by: other } }));
            await rejectsDb({ code: '42501' }, () => register({ extra: { verified_at: new Date().toISOString() } }));
            await rejectsDb({ code: '42501' }, () => register({ tenant: 'synthetic-b' }));
            await rejectsDb({ code: '42501' }, () => register({ org: 'other-org' }));
            await register(); await register();
            await rejectsDb({ message: 'webhook_endpoint_limit' }, () => register());
            // Owner changes: events, a one-step rotation, then switching off, which is final.
            expect((await query(`UPDATE ${endpoints} SET events=ARRAY['webhook.test'], secret_version=2 WHERE endpoint_id=$1`, [id])).rowCount).toBe(1);
            await rejectsDb({ message: 'webhook_endpoint_invalid' }, () => query(`UPDATE ${endpoints} SET secret_version=4 WHERE endpoint_id=$1`, [id]));
            await rejectsDb({ code: '42501' }, () => query(`UPDATE ${endpoints} SET url='https://elsewhere.example.test/' WHERE endpoint_id=$1`, [id]));
            await rejectsDb({ code: '42501' }, () => query(`UPDATE ${endpoints} SET verified_at=${NOW} WHERE endpoint_id=$1`, [id]));
            await rejectsDb({ code: '42501' }, () => query(`UPDATE ${endpoints} SET disabled_at=${NOW}, disabled_reason='failures' WHERE endpoint_id=$1`, [id]));
            expect((await query(`UPDATE ${endpoints} SET disabled_at=${NOW}, disabled_reason='owner' WHERE endpoint_id=$1`, [id])).rowCount).toBe(1);
            expect((await query(`UPDATE ${endpoints} SET disabled_at=NULL, disabled_reason=NULL WHERE endpoint_id=$1`, [id])).rowCount).toBe(0);
            await rejectsDb({ code: '42501' }, () => query(`DELETE FROM ${endpoints}`));
            await register();
            for (const values of [['synthetic-b', 'shared-org'], ['synthetic-a', 'other-org']]) {
                await as('nofries_runtime', admin, ...values);
                expect((await query(`SELECT endpoint_id FROM ${endpoints}`)).rows).toEqual([]);
            }
        });

        test('a write queues events only for a live, subscribed endpoint of its organisation', async () => {
            await as('nofries_runtime', admin);
            const id = await register();
            await queue(id, 'webhook.test');
            // A test goes to any live endpoint, even one that did not list the test type.
            const unlisted = await register({ types: ['assessment.updated'] });
            await queue(unlisted, 'webhook.test');
            await rejectsDb({ code: '42501' }, () => queue(unlisted, 'assessment.updated'));
            // Dashboard events wait for verification.
            await rejectsDb({ code: '42501' }, () => queue(id, 'assessment.updated'));
            await dispatcher();
            await query(`UPDATE ${endpoints} SET verified_at=${NOW}, last_attempt_at=${NOW}, last_status=204 WHERE endpoint_id=$1`, [id]);
            await as('nofries_runtime', admin);
            await queue(id, 'assessment.updated');
            await rejectsDb({ code: '42501' }, () => queue(id, 'evidence.updated'));
            await rejectsDb({ code: '42501' }, () => queue(id, 'webhook.test', { org: 'other-org' }));
            await rejectsDb({ code: '42501' }, () => queue(id, 'webhook.test', { extra: { status: 'delivered' } }));
            await as('nofries_runtime', admin, 'synthetic-a', 'other-org');
            await rejectsDb({ code: '42501' }, () => queue(id, 'webhook.test', { org: 'other-org' }));
            await as('nofries_runtime', admin);
            await rejectsDb({ code: '42501' }, () => query(`UPDATE ${events} SET status='cancelled'`));
            await query(`UPDATE ${endpoints} SET disabled_at=${NOW}, disabled_reason='owner' WHERE endpoint_id=$1`, [id]);
            await rejectsDb({ code: '42501' }, () => queue(id, 'webhook.test'));
            expect((await query(`SELECT event_type, status, attempts FROM ${events} WHERE endpoint_id=$1 ORDER BY event_type`, [id])).rows).toEqual([
                { event_type: 'assessment.updated', status: 'pending', attempts: 0 }, { event_type: 'webhook.test', status: 'pending', attempts: 0 }]);
        });

        test('the dispatcher reads every tenant, records attempts and finishes events once', async () => {
            const ids = [];
            for (const tenant of ['synthetic-a', 'synthetic-b']) {
                await as('nofries_runtime', admin, tenant);
                const id = await register({ tenant });
                ids.push(id);
                await queue(id, 'webhook.test', { tenant });
            }
            await dispatcher();
            expect((await query(`SELECT count(*)::int AS n FROM ${events} WHERE status='pending'`)).rows[0].n).toBe(2);
            await rejectsDb({ code: '42501' }, () => query(`INSERT INTO ${events} (event_id, endpoint_id, tenant_id, organisation_id, event_type, module)
                VALUES ($1, $2, 'synthetic-a', 'shared-org', 'webhook.test', 'overview')`, [randomUUID(), ids[0]]));
            await rejectsDb({ code: '42501' }, () => query(`UPDATE ${endpoints} SET url='https://elsewhere.example.test/'`));
            await rejectsDb({ code: '42501' }, () => query(`UPDATE ${endpoints} SET events=ARRAY['webhook.test']`));
            await rejectsDb({ code: '42501' }, () => query(`UPDATE ${events} SET event_type='health.updated'`));
            await query(`UPDATE ${events} SET status='sending', attempts=1, locked_until=clock_timestamp() + interval '1 minute' WHERE endpoint_id=$1`, [ids[0]]);
            await query(`UPDATE ${events} SET status='delivered', delivered_at=${NOW}, last_status=204, locked_until=NULL WHERE endpoint_id=$1`, [ids[0]]);
            expect((await query(`UPDATE ${events} SET status='pending', delivered_at=NULL WHERE endpoint_id=$1`, [ids[0]])).rowCount).toBe(0);
            await query(`UPDATE ${events} SET attempts=1 WHERE endpoint_id=$1`, [ids[1]]);
            await rejectsDb({ message: 'webhook_event_invalid' }, () => query(`UPDATE ${events} SET attempts=0 WHERE endpoint_id=$1`, [ids[1]]));
            await query(`UPDATE ${endpoints} SET consecutive_failures=20, disabled_at=${NOW}, disabled_reason='failures' WHERE endpoint_id=$1`, [ids[1]]);
            await rejectsDb({ code: '42501' }, () => query(`UPDATE ${endpoints} SET disabled_at=${NOW}, disabled_reason='owner' WHERE endpoint_id=$1`, [ids[0]]));
            // Recent finished events are kept; nothing is pruned yet.
            expect((await query(`DELETE FROM ${events}`)).rowCount).toBe(0);
        });

        test('the account wipe deletes only its tenant', async () => {
            for (const tenant of ['synthetic-a', 'synthetic-b']) {
                await as('nofries_runtime', admin, tenant);
                await queue(await register({ tenant }), 'webhook.test', { tenant });
            }
            await query('RESET ROLE');
            await query('SET LOCAL ROLE nofries_account_wipe');
            await query("SELECT set_config('nofries.wipe_tenant_id', 'synthetic-a', true)");
            await rejectsDb({ code: '42501' }, () => query(`SELECT url FROM ${endpoints}`));
            expect((await query(`DELETE FROM ${events}`)).rowCount).toBe(1);
            expect((await query(`DELETE FROM ${endpoints}`)).rowCount).toBe(1);
            await query('RESET ROLE');
            expect((await query(`SELECT tenant_id FROM ${endpoints}`)).rows).toEqual([{ tenant_id: 'synthetic-b' }]);
        });

        test('inverse refuses retained rows and a mismatched ledger, then removes the empty tables', async () => {
            await as('nofries_runtime', admin);
            await register();
            await query('RESET ROLE');
            await rejectsDb({ message: 'webhooks_tables_not_empty' }, () => query(inverse));
            await query(`DELETE FROM ${endpoints}`);
            await query('SAVEPOINT known_checksum');
            await query('UPDATE nofries.schema_migrations SET checksum_sha256=$1 WHERE migration_id=$2', ['f'.repeat(64), migration]);
            await rejectsDb({ message: 'webhooks_migration_mismatch' }, () => query(inverse));
            await query('ROLLBACK TO SAVEPOINT known_checksum');
            await query(inverse);
            for (const table of [endpoints, events]) {
                expect((await query('SELECT to_regclass($1) AS relation', [table])).rows[0].relation).toBeNull();
            }
            expect((await query("SELECT has_schema_privilege('nofries_webhook_dispatcher', 'nofries', 'USAGE') AS usage")).rows[0].usage).toBe(false);
            expect((await query('SELECT 1 FROM nofries.schema_migrations WHERE migration_id=$1', [migration])).rows).toEqual([]);
        });
    });
};
