'use strict';

// Native checks of migration 0039 (#784 campaign daily counts), registered by the
// disposable PostgreSQL suite. Each run creates and drops its own synthetic
// database and restricted role; no application database is selected.
const crypto = require('node:crypto');
const { applyMigrations } = require('../../scripts/db-migrate');

const MIGRATION = '0039_funnel_campaign_daily_counts.sql';
const TABLE = 'nofries.funnel_campaign_daily_counts';
const EVENTS = ['visit', 'signup_started', 'first_answer', 'result_viewed', 'enquiry_sent'];
const LABEL_LIMIT = 60;
const UPSERT = `INSERT INTO ${TABLE} (day, campaign, event, count) VALUES ($1, $2, $3, 1)
    ON CONFLICT (day, campaign, event) DO UPDATE SET count = funnel_campaign_daily_counts.count + 1`;
const quoteIdentifier = value => `"${String(value).replace(/"/g, '""')}"`;
const quoteLiteral = value => `'${String(value).replace(/'/g, "''")}'`;
function urlFor(value, overrides = {}) {
    const parsed = new URL(value);
    if (overrides.database) parsed.pathname = `/${overrides.database}`;
    if (overrides.username) parsed.username = overrides.username;
    if (overrides.password) parsed.password = overrides.password;
    return parsed.toString();
}
function localTestUrl(env = process.env) {
    const value = String(env.NOFRIES_TEST_DATABASE_URL || '').trim();
    if (!value) return null;
    const parsed = new URL(value);
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) || parsed.search || parsed.hash) {
        throw new Error('Campaign count proof requires an explicitly configured loopback-only disposable PostgreSQL server.');
    }
    return value;
}
const testUrl = localTestUrl();

module.exports = function registerFunnelCampaignDailyCountTests() {
(testUrl ? describe : describe.skip)('campaign daily counts with restricted real PostgreSQL', () => {
    const run = crypto.randomBytes(8).toString('hex');
    const databaseName = `campaign_counts_${run}`, role = `campaign_runtime_${run}`, password = `synthetic-local-campaign-${run}`;
    let controlPool, ownerPool, runtimePool, databaseCreated = false, roleCreated = false;
    const capture = promise => promise.then(value => ({ value }), error => ({ error }));
    const countFor = async (day, campaign, event) => (await ownerPool.query(
        `SELECT count FROM ${TABLE} WHERE day=$1 AND campaign=$2 AND event=$3`, [day, campaign, event])).rows.map(row => Number(row.count));

    beforeAll(async () => {
        const { Pool } = require('pg');
        controlPool = new Pool({ connectionString: testUrl, max: 2 });
        await controlPool.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`); databaseCreated = true;
        ownerPool = new Pool({ connectionString: urlFor(testUrl, { database: databaseName }), max: 4 });
        await applyMigrations({ pool: ownerPool });
        await controlPool.query(`CREATE ROLE ${quoteIdentifier(role)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD ${quoteLiteral(password)}`);
        roleCreated = true;
        await controlPool.query(`GRANT nofries_runtime TO ${quoteIdentifier(role)}`);
        runtimePool = new Pool({ connectionString: urlFor(testUrl, { database: databaseName, username: role, password }),
            max: 10, statement_timeout: 15000 });
    }, 60000);
    afterAll(async () => {
        if (runtimePool) await runtimePool.end();
        if (ownerPool) await ownerPool.end();
        if (controlPool) {
            try {
                if (databaseCreated) await controlPool.query(`DROP DATABASE ${quoteIdentifier(databaseName)}`);
                if (roleCreated) await controlPool.query(`DROP ROLE ${quoteIdentifier(role)}`);
            } finally { await controlPool.end(); }
        }
    });

    test('table forces RLS, has only aggregate columns, and runtime has no DELETE or TRUNCATE', async () => {
        const rel = (await ownerPool.query(`SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='${TABLE}'::regclass`)).rows[0];
        expect(rel).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
        const columns = (await ownerPool.query("SELECT column_name FROM information_schema.columns WHERE table_schema='nofries' AND table_name='funnel_campaign_daily_counts' ORDER BY ordinal_position")).rows;
        expect(columns.map(row => row.column_name)).toEqual(['day', 'campaign', 'event', 'count']);
        const has = (kind, privilege, column) => kind === 'table' ? `has_table_privilege(current_user,'${TABLE}','${privilege}')`
            : `has_column_privilege(current_user,'${TABLE}','${column}','${privilege}')`;
        const privileges = (await runtimePool.query(`SELECT ${has('table', 'SELECT')} AS read,${has('table', 'INSERT')} AS insert,` +
            `${has('table', 'UPDATE')} AS update,${has('column', 'UPDATE', 'count')} AS update_count,${has('column', 'UPDATE', 'day')} AS update_day,` +
            `${has('column', 'UPDATE', 'campaign')} AS update_campaign,${has('column', 'UPDATE', 'event')} AS update_event,` +
            `${has('table', 'DELETE')} AS delete,${has('table', 'TRUNCATE')} AS truncate,` +
            `has_function_privilege(current_user,'nofries.cap_funnel_campaign_labels()','EXECUTE') AS execute_cap`)).rows[0];
        expect(privileges).toEqual({ read: true, insert: true, update: false, update_count: true, update_day: false,
            update_campaign: false, update_event: false, delete: false, truncate: false, execute_cap: false });
    });

    test('every listed step is accepted; server-only steps and unknown steps are rejected', async () => {
        for (const event of EVENTS) await runtimePool.query(UPSERT, ['2026-12-01', 'meta/paid/insurance', event]);
        expect((await ownerPool.query(`SELECT count(*)::integer AS n FROM ${TABLE} WHERE day='2026-12-01'`)).rows[0].n).toBe(EVENTS.length);
        for (const event of ['code_confirmed', 'submitted', 'page_view', 'Visit', '', 'visit ']) {
            expect((await capture(runtimePool.query(UPSERT, ['2026-12-01', 'meta/paid/insurance', event]))).error).toMatchObject({ code: '23514' });
        }
        expect((await capture(runtimePool.query(UPSERT, ['2026-12-01', 'meta/paid/insurance', null]))).error).toMatchObject({ code: '23502' });
    });

    test('only source/medium/campaign labels are stored: no free text, address, email or click id', async () => {
        for (const campaign of ['meta//', 'meta/paid/', 'facebook/paid_social/launch-2026.12', 'a/b/c', 'x'.repeat(40) + '/' + 'y'.repeat(40) + '/' + 'z'.repeat(40)]) {
            await runtimePool.query(UPSERT, ['2026-12-02', campaign, 'visit']);
        }
        for (const campaign of ['', 'meta', 'meta/paid', 'meta/paid/a/b', '/paid/launch', 'Meta/paid/launch', 'meta / paid / launch',
            'meta/paid/launch?fbclid=IwAR0abc', 'someone@example.test/a/b', 'https://nofries.nz/a/b', 'meta/paid/<script>',
            'x'.repeat(41) + '/a/b', 'meta/paid/launch\n', 'meta/paid/' + 'z'.repeat(41)]) {
            expect((await capture(runtimePool.query(UPSERT, ['2026-12-02', campaign, 'visit']))).error).toMatchObject({ code: '23514' });
        }
        expect((await capture(runtimePool.query(UPSERT, ['2026-12-02', null, 'visit']))).error).toMatchObject({ code: '23502' });
        expect((await ownerPool.query(`SELECT count(*)::integer AS n FROM ${TABLE} WHERE day='2026-12-02'`)).rows[0].n).toBe(5);
    });

    test('concurrent runtime upserts sum exactly, per label and step', async () => {
        const total = 200;
        await Promise.all(Array.from({ length: total }, (_, index) =>
            runtimePool.query(UPSERT, ['2026-12-03', index % 2 ? 'meta/paid/insurance' : 'meta/paid/supplier', 'signup_started'])));
        expect(await countFor('2026-12-03', 'meta/paid/insurance', 'signup_started')).toEqual([total / 2]);
        expect(await countFor('2026-12-03', 'meta/paid/supplier', 'signup_started')).toEqual([total / 2]);
        expect(await countFor('2026-12-03', 'meta/paid/insurance', 'visit')).toEqual([]);
    });

    test(`a day holds at most ${LABEL_LIMIT} labels; counted labels keep counting and other days are unaffected`, async () => {
        const label = index => `flood/test/label-${index}`;
        for (let index = 0; index < LABEL_LIMIT; index += 1) await runtimePool.query(UPSERT, ['2026-12-04', label(index), 'visit']);
        const refused = await capture(runtimePool.query(UPSERT, ['2026-12-04', label(LABEL_LIMIT), 'visit']));
        expect(refused.error).toMatchObject({ code: '23514', message: 'funnel_campaign_label_limit' });
        // A label already counted that day can add a count and another step.
        await runtimePool.query(UPSERT, ['2026-12-04', label(0), 'visit']);
        await runtimePool.query(UPSERT, ['2026-12-04', label(0), 'result_viewed']);
        expect(await countFor('2026-12-04', label(0), 'visit')).toEqual([2]);
        expect(await countFor('2026-12-04', label(0), 'result_viewed')).toEqual([1]);
        expect((await ownerPool.query(`SELECT count(DISTINCT campaign)::integer AS n FROM ${TABLE} WHERE day='2026-12-04'`)).rows[0].n).toBe(LABEL_LIMIT);
        await runtimePool.query(UPSERT, ['2026-12-05', label(LABEL_LIMIT), 'visit']);
        expect(await countFor('2026-12-05', label(LABEL_LIMIT), 'visit')).toEqual([1]);
    });

    test('a flood of new labels at once stays near the limit', async () => {
        const results = await Promise.all(Array.from({ length: 200 }, (_, index) =>
            capture(runtimePool.query(UPSERT, ['2026-12-06', `burst/test/label-${index}`, 'visit']))));
        const stored = (await ownerPool.query(`SELECT count(DISTINCT campaign)::integer AS n FROM ${TABLE} WHERE day='2026-12-06'`)).rows[0].n;
        expect(stored).toBeGreaterThanOrEqual(LABEL_LIMIT);
        // The pool allows ten statements at a time, so at most nine can pass the check together.
        expect(stored).toBeLessThan(LABEL_LIMIT + 10);
        expect(results.filter(result => result.error).every(result => result.error.message === 'funnel_campaign_label_limit')).toBe(true);
    });

    test('runtime cannot DELETE, TRUNCATE or rekey rows', async () => {
        await runtimePool.query(UPSERT, ['2026-12-07', 'meta/paid/insurance', 'visit']);
        for (const sql of [`DELETE FROM ${TABLE}`, `TRUNCATE ${TABLE}`,
            `UPDATE ${TABLE} SET day='2026-12-08' WHERE day='2026-12-07'`,
            `UPDATE ${TABLE} SET campaign='meta/paid/other' WHERE day='2026-12-07'`,
            `UPDATE ${TABLE} SET event='result_viewed' WHERE day='2026-12-07'`]) {
            expect((await capture(runtimePool.query(sql))).error).toMatchObject({ code: '42501' });
        }
        expect(await countFor('2026-12-07', 'meta/paid/insurance', 'visit')).toEqual([1]);
    });

    test('the count CHECK holds at both bounds', async () => {
        const insert = `INSERT INTO ${TABLE} (day,campaign,event,count) VALUES ($1,$2,$3,$4)`;
        for (const value of [-1, 10000001]) {
            expect((await capture(runtimePool.query(insert, ['2026-12-09', 'meta/paid/insurance', 'visit', value]))).error).toMatchObject({ code: '23514' });
        }
        await runtimePool.query(insert, ['2026-12-09', 'meta/paid/insurance', 'visit', 10000000]);
        expect((await capture(runtimePool.query(UPSERT, ['2026-12-09', 'meta/paid/insurance', 'visit']))).error).toMatchObject({ code: '23514' });
        expect(await countFor('2026-12-09', 'meta/paid/insurance', 'visit')).toEqual([10000000]);
    });

    test('migrating twice is clean and records 0039 once', async () => {
        const again = await applyMigrations({ pool: ownerPool });
        expect(again.applied).toEqual([]);
        expect(again.skipped).toContain(MIGRATION);
        expect((await ownerPool.query('SELECT migration_id FROM nofries.schema_migrations WHERE migration_id=$1', [MIGRATION])).rows)
            .toEqual([{ migration_id: MIGRATION }]);
        expect((await ownerPool.query("SELECT policyname,cmd FROM pg_policies WHERE schemaname='nofries' AND tablename='funnel_campaign_daily_counts' ORDER BY policyname")).rows)
            .toEqual([{ policyname: 'funnel_campaign_daily_counts_runtime_insert', cmd: 'INSERT' },
                { policyname: 'funnel_campaign_daily_counts_runtime_select', cmd: 'SELECT' },
                { policyname: 'funnel_campaign_daily_counts_runtime_update', cmd: 'UPDATE' }]);
        expect((await ownerPool.query("SELECT tgname FROM pg_trigger WHERE tgrelid='nofries.funnel_campaign_daily_counts'::regclass AND NOT tgisinternal")).rows)
            .toEqual([{ tgname: 'cap_funnel_campaign_labels' }]);
    });
});
};
