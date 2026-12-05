'use strict';

// Native check of migration 0043 (monthly status email) and the sweep as
// nofries_email_reminders, on the disposable CI database only. Synthetic rows
// use per-run identifiers and a far-future month key, and are removed afterwards.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { applyMigrations } = require('../../scripts/db-migrate');
const { createMonthlyStatusSweep, ROLE } = require('../../api/shared/lifecycleEmail/monthlyStatusSweep');
const { createLifecycleEmailDispatcher } = require('../../api/shared/lifecycleEmail/dispatcher');

const target = String(process.env.NOFRIES_TEST_DATABASE_URL || '').trim();
const sql = fs.readFileSync(path.join(__dirname, '../../database/migrations/0043_monthly_status_email.sql'), 'utf8');

module.exports = function registerMonthlyStatusEmailTests() {
test('0043 grants the reminders role narrow reads and a monthly_status insert, and no login', () => {
    const grants = sql.replace(/^\s*--.*$/gm, '').match(/^GRANT[^;]*;/gm).map(line => line.replace(/\s+/g, ' '));
    expect(grants).toEqual([`GRANT USAGE ON SCHEMA nofries TO ${ROLE};`,
        `GRANT SELECT (account_id, activated_at) ON nofries.dashboard_starter_accounts TO ${ROLE};`,
        `GRANT SELECT (tenant_id, organisation_id, account_id, ordinal) ON nofries.dashboard_starter_scopes TO ${ROLE};`,
        `GRANT SELECT (account_id, email_type, unsubscribed_at) ON nofries.email_preferences TO ${ROLE};`,
        `GRANT SELECT (account_id, organisation_id, email_type, dedupe_key) ON nofries.email_outbox TO ${ROLE};`,
        `GRANT INSERT (outbox_id, tenant_id, organisation_id, account_id, email_type, dedupe_key, template_version, params, not_before) ON nofries.email_outbox TO ${ROLE};`]);
    expect(sql.replace(/^\s*--.*$/gm, '')).not.toMatch(/GRANT\s+nofries_email_reminders\s+TO|nofries_runtime|nofries_email_dispatcher/);
});

(target ? describe : describe.skip)('monthly status email (migration 0043, native)', () => {
    const KEY = `monthly-2099-0${1 + crypto.randomInt(9)}`;
    const party = ({ activatedDaysAgo = 30, client = false } = {}) => ({ activatedDaysAgo, client, tenantId: crypto.randomUUID(),
        organisationId: crypto.randomUUID(), accountId: crypto.randomUUID(), subjectKey: `${crypto.randomUUID()}:${crypto.randomUUID()}` });
    const active = party(), unsubscribed = party(), recent = party({ activatedDaysAgo: 3 }), dormant = party({ activatedDaysAgo: null });
    const all = [active, unsubscribed, recent, dormant];
    const ids = all.map(p => p.accountId);
    // The production shape: a login that may SET the role but does not inherit it.
    const login = `monthly_sweep_${crypto.randomBytes(6).toString('hex')}`, password = `synthetic-local-${crypto.randomBytes(8).toString('hex')}`;
    let pool, sweepPool;

    beforeAll(async () => {
        const url = new URL(target);
        if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('disposable_loopback_database_required');
        const { Pool } = require('pg');
        pool = new Pool({ connectionString: target, max: 3, application_name: 'monthly-status-native' });
        for (const p of all) {
            await pool.query(`INSERT INTO nofries.dashboard_starter_accounts (account_id,email_sha256,subject_key,account_type,created_at,activated_at)
                VALUES ($1,$2,$3,'company',clock_timestamp()-interval '60 days',
                    CASE WHEN $4::int IS NULL THEN NULL ELSE clock_timestamp()-make_interval(days => $4::int) END)`,
            [p.accountId, crypto.randomBytes(32).toString('hex'), p.subjectKey, p.activatedDaysAgo]);
            const preparation = { planId: 'nf-starter-2026-09-r1', kind: 'own', subjectKey: p.subjectKey, accountType: 'company',
                scope: { tenantId: p.tenantId, organisationId: p.organisationId } };
            await pool.query(`INSERT INTO nofries.dashboard_starter_scopes (tenant_id,organisation_id,account_id,account_type,subject_key,
                ordinal,authority_id,binding_id,preparation,activation) VALUES ($1,$2,$3,'company',$4,0,$5,$6,$7::jsonb,$8::jsonb)`,
            [p.tenantId, p.organisationId, p.accountId, p.subjectKey, crypto.randomUUID(), crypto.randomUUID(), JSON.stringify(preparation),
                p.activatedDaysAgo === null ? null : JSON.stringify({ synthetic: true })]);
        }
        await pool.query(`INSERT INTO nofries.email_preferences (account_id,email_type,unsubscribed_at,source)
            VALUES ($1,'monthly_status',clock_timestamp(),'settings')`, [unsubscribed.accountId]);
        await pool.query(`CREATE ROLE ${login} LOGIN PASSWORD '${password}' NOINHERIT`);
        await pool.query(`GRANT ${ROLE} TO ${login} WITH INHERIT FALSE, SET TRUE`);
        const sweepUrl = new URL(target); sweepUrl.username = login; sweepUrl.password = password;
        sweepPool = new Pool({ connectionString: sweepUrl.toString(), max: 1, application_name: 'monthly-status-sweep-native' });
    });
    afterAll(async () => {
        if (!pool) return;
        try {
            if (sweepPool) await sweepPool.end();
            await pool.query(`REVOKE ${ROLE} FROM ${login}`).catch(() => {});
            await pool.query(`DROP ROLE IF EXISTS ${login}`);
            // The sweep is global: remove every row this run's month key produced.
            await pool.query("DELETE FROM nofries.email_outbox WHERE email_type='monthly_status' AND dedupe_key=$1", [KEY]);
            await pool.query('DELETE FROM nofries.email_outbox WHERE account_id = ANY($1::uuid[])', [ids]);
            await pool.query('DELETE FROM nofries.email_preferences WHERE account_id = ANY($1::uuid[])', [ids]);
            await pool.query('DELETE FROM nofries.dashboard_starter_scopes WHERE account_id = ANY($1::uuid[])', [ids]);
            await pool.query('DELETE FROM nofries.dashboard_starter_accounts WHERE account_id = ANY($1::uuid[])', [ids]);
        } finally { await pool.end(); }
    });

    async function asReminders(work) {
        const client = await pool.connect();
        try {
            await client.query('BEGIN'); await client.query(`SET LOCAL ROLE ${ROLE}`);
            return await work(client);
        } finally { await client.query('ROLLBACK').catch(() => {}); client.release(); }
    }
    const monthlyRows = async () => (await pool.query(`SELECT account_id, tenant_id, organisation_id, status, template_version, params
        FROM nofries.email_outbox WHERE email_type='monthly_status' AND dedupe_key=$1 AND account_id = ANY($2::uuid[])`, [KEY, ids])).rows;
    const sweep = () => createMonthlyStatusSweep({ pool: sweepPool, log: () => {}, now: () => new Date(`${KEY.slice(8)}-15T00:00:00Z`) });

    test('both CHECKs accept monthly_status and the new role is a bare NOLOGIN capability', async () => {
        const checks = (await pool.query(`SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE conname IN ('email_outbox_email_type_check','email_preferences_email_type_check') ORDER BY conname`)).rows;
        expect(checks).toHaveLength(2);
        for (const check of checks) expect(check.def).toContain("'monthly_status'::text");
        expect((await pool.query(`SELECT rolcanlogin, rolinherit, rolbypassrls, rolsuper FROM pg_roles WHERE rolname=$1`, [ROLE])).rows)
            .toEqual([{ rolcanlogin: false, rolinherit: false, rolbypassrls: false, rolsuper: false }]);
        expect((await pool.query(`SELECT count(*)::int AS n FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid
            JOIN pg_roles member ON member.oid=m.member WHERE r.rolname=$1 AND member.rolname<>$2 AND (m.set_option OR m.inherit_option)`,
        [ROLE, login])).rows[0].n).toBe(0);
    });

    test('the sweep queues one row per eligible account per month, in its own scope', async () => {
        const first = await sweep().runOnce();
        expect(first.code).toBe('monthly_completed');
        expect(await monthlyRows()).toEqual([{ account_id: active.accountId, tenant_id: active.tenantId,
            organisation_id: active.organisationId, status: 'pending', template_version: 'monthly-status-v1', params: {} }]);
        expect((await sweep().runOnce()).code).toBe('monthly_completed');
        expect(await monthlyRows()).toHaveLength(1);
    });

    test('the role cannot write other types, other keys, a foreign scope, or update and delete', async () => {
        const insert = (p, type, key, tenantId = p.tenantId) => asReminders(c => c.query(`INSERT INTO nofries.email_outbox
            (outbox_id,tenant_id,organisation_id,account_id,email_type,dedupe_key,template_version) VALUES ($1,$2,$3,$4,$5,$6,'monthly-status-v1')`,
        [crypto.randomUUID(), tenantId, p.organisationId, p.accountId, type, key]));
        await expect(insert(active, 'welcome', KEY)).rejects.toMatchObject({ code: '42501' });
        await expect(insert(active, 'monthly_status', 'not-a-month')).rejects.toMatchObject({ code: '42501' });
        await expect(insert(active, 'monthly_status', 'monthly-2099-12', unsubscribed.tenantId)).rejects.toMatchObject({ code: '42501' });
        await expect(insert(dormant, 'monthly_status', 'monthly-2099-12')).rejects.toMatchObject({ code: '42501' });
        for (const statement of ["UPDATE nofries.email_outbox SET status='cancelled'", 'DELETE FROM nofries.email_outbox',
            'SELECT subject_key FROM nofries.dashboard_starter_accounts', 'SELECT activation FROM nofries.dashboard_starter_scopes',
            'SELECT 1 FROM nofries.dashboard_ncsc_assessments']) {
            await expect(asReminders(c => c.query(statement))).rejects.toMatchObject({ code: '42501' });
        }
        const seen = await asReminders(c => c.query('SELECT DISTINCT email_type FROM nofries.email_outbox'));
        expect(seen.rows.map(row => row.email_type).filter(type => type !== 'monthly_status')).toEqual([]);
    });

    test('the dispatcher sends the queued row with a monthly_status unsubscribe link', async () => {
        await pool.query("UPDATE nofries.email_outbox SET not_before=clock_timestamp() - interval '23 hours' WHERE email_type='monthly_status' AND dedupe_key=$1", [KEY]);
        const send = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ id: 'msg-monthly-1' }) }));
        await createLifecycleEmailDispatcher({ env: { NOFRIES_LIFECYCLE_EMAIL_SEND_ENABLED: 'true', NOFRIES_LIFECYCLE_REMINDERS_ENABLED: 'true', NOFRIES_LIFECYCLE_EMAIL_TYPES: 'monthly_status',
            NOFRIES_EMAIL_UNSUBSCRIBE_SECRET: 'native-test-only-unsubscribe-secret-0123456789' }, pool, send,
        resolveAddress: async key => (key === active.subjectKey ? 'owner@example.invalid' : null),
        from: 'No Fries <hello@example.invalid>', publicOrigin: 'https://nofries.nz', log: () => {} }).runOnce();
        const mine = send.mock.calls.map(call => call[0]).filter(message => message.to === 'owner@example.invalid');
        expect(mine).toHaveLength(1);
        expect(mine[0].subject).toBe('Your monthly No Fries check-in');
        expect(mine[0].text).toMatch(/unsubscribe: https:\/\/nofries\.nz\/api\/emailPreferences\?t=v1\.[0-9a-f-]+\.monthly_status\./);
        expect(mine[0].headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
        expect((await monthlyRows())[0].status).toBe('sent');
    });

    test('migrating twice is clean', async () => {
        const client = await pool.connect();
        try { expect((await applyMigrations({ client })).applied).toEqual([]); } finally { client.release(); }
    });
});
};
