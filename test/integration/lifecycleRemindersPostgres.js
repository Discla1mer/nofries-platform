'use strict';

// End-to-end native check of the unfinished-assessment nudge and the
// reassessment reminder (#632): enqueue as the runtime role under the account's
// subject, then the dispatcher as nofries_email_dispatcher renders and "sends"
// through a fake provider. Disposable CI database only; synthetic rows use
// per-run identifiers and are removed afterwards.
const crypto = require('node:crypto');
const outbox = require('../../api/shared/lifecycleEmail/outboxWriter');
const { enqueueActivationEmails } = require('../../api/shared/lifecycleEmail/activationEmails');
const { createLifecycleEmailDispatcher } = require('../../api/shared/lifecycleEmail/dispatcher');
const { verifyUnsubscribeToken } = require('../../api/shared/lifecycleEmail/unsubscribeToken');

const target = String(process.env.NOFRIES_TEST_DATABASE_URL || '').trim();
const ENQUEUE = { NOFRIES_LIFECYCLE_EMAIL_ENQUEUE_ENABLED: 'true' };
const REMINDERS = { ...ENQUEUE, NOFRIES_LIFECYCLE_REMINDERS_ENABLED: 'true' };
const SEND = { NOFRIES_LIFECYCLE_EMAIL_SEND_ENABLED: 'true', NOFRIES_LIFECYCLE_REMINDERS_ENABLED: 'true',
    NOFRIES_LIFECYCLE_EMAIL_TYPES: 'nudge_unfinished,reassess_reminder',
    NOFRIES_EMAIL_UNSUBSCRIBE_SECRET: 'native-test-only-unsubscribe-secret-0123456789' };

module.exports = function registerLifecycleRemindersTests() {
(target ? describe : describe.skip)('lifecycle reminders end to end (native)', () => {
    const party = name => ({ name, tenantId: crypto.randomUUID(), organisationId: crypto.randomUUID(), accountId: crypto.randomUUID(),
        subjectKey: `${crypto.randomUUID()}:${crypto.randomUUID()}`, address: `${name}-${crypto.randomBytes(4).toString('hex')}@example.invalid` });
    const a = party('nudge'), b = party('reassess'), c = party('elsewhere');
    const all = [a, b, c], ids = all.map(p => p.accountId);
    let pool;

    beforeAll(async () => {
        const url = new URL(target);
        if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('disposable_loopback_database_required');
        const { Pool } = require('pg');
        pool = new Pool({ connectionString: target, max: 3, application_name: 'lifecycle-reminders-native' });
        for (const p of all) {
            await pool.query(`INSERT INTO nofries.dashboard_starter_accounts (account_id,email_sha256,subject_key,account_type)
                VALUES ($1,$2,$3,'company')`, [p.accountId, crypto.randomBytes(32).toString('hex'), p.subjectKey]);
            const preparation = { planId: 'nf-starter-2026-09-r1', kind: 'own', subjectKey: p.subjectKey, accountType: 'company',
                scope: { tenantId: p.tenantId, organisationId: p.organisationId } };
            await pool.query(`INSERT INTO nofries.dashboard_starter_scopes (tenant_id,organisation_id,account_id,account_type,subject_key,
                ordinal,authority_id,binding_id,preparation,activation) VALUES ($1,$2,$3,'company',$4,0,$5,$6,$7::jsonb,'{"synthetic":true}'::jsonb)`,
            [p.tenantId, p.organisationId, p.accountId, p.subjectKey, crypto.randomUUID(), crypto.randomUUID(), JSON.stringify(preparation)]);
        }
    });
    afterAll(async () => {
        if (!pool) return;
        try {
            for (const table of ['email_outbox', 'email_preferences', 'dashboard_starter_scopes', 'dashboard_starter_accounts']) {
                await pool.query(`DELETE FROM nofries.${table} WHERE account_id = ANY($1::uuid[])`, [ids]);
            }
        } finally { await pool.end(); }
    });

    // The production request transaction: runtime role, tenant, organisation and subject.
    async function runtime(p, work) {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query(`SELECT set_config('nofries.tenant_id',$1,true), set_config('nofries.organisation_id',$2,true),
                set_config('nofries.subject_key',$3,true)`, [p.tenantId, p.organisationId, p.subjectKey]);
            await client.query('SET LOCAL ROLE nofries_runtime');
            const result = await work(client);
            await client.query('COMMIT');
            return result;
        } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    }
    const scopeOf = p => ({ tenantId: p.tenantId, organisationId: p.organisationId, accountId: p.accountId });
    const activate = (p, env) => runtime(p, client => enqueueActivationEmails(client, { ...scopeOf(p), activatedAt: new Date().toISOString() }, env));
    // What the submit path does for one revision (postgresDashboardRepository enqueueSubmitEmails).
    const submit = (p, revision, env = REMINDERS) => runtime(p, async client => {
        await outbox.cancelPending(client, { ...scopeOf(p), types: ['nudge_unfinished', 'reassess_reminder'] });
        await outbox.enqueue(client, { ...scopeOf(p), type: 'result_summary', dedupeKey: revision, notBefore: new Date().toISOString(), params: {} });
        if (outbox.lifecycleRemindersEnabled(env)) await outbox.enqueue(client, { ...scopeOf(p), type: 'reassess_reminder', dedupeKey: revision,
            notBefore: new Date(Date.now() + 90 * 86400000).toISOString(), params: {} });
    });
    const rows = async p => (await pool.query(`SELECT email_type, dedupe_key, status, last_error_code FROM nofries.email_outbox
        WHERE account_id=$1 ORDER BY email_type, dedupe_key`, [p.accountId])).rows;
    // Make this account's pending rows of a type due, ahead of anything due now, but inside the one-day window
    // after which a reminder is expired rather than sent.
    const due = (p, type) => pool.query(`UPDATE nofries.email_outbox SET not_before=clock_timestamp() - interval '23 hours'
        WHERE account_id=$1 AND email_type=$2 AND status='pending'`, [p.accountId, type]);
    async function dispatch(env = SEND) {
        const send = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ id: `msg-${crypto.randomUUID()}` }) }));
        const byKey = new Map(all.map(p => [p.subjectKey, p.address]));
        await createLifecycleEmailDispatcher({ env, pool, send, resolveAddress: async key => byKey.get(key) ?? null,
            from: 'No Fries <hello@example.invalid>', publicOrigin: 'https://nofries.nz', log: () => {} }).runOnce();
        return send.mock.calls.map(call => call[0]).filter(message => all.some(p => p.address === message.to));
    }
    function expectUnsubscribable(message, p, type) {
        const url = new URL(message.headers['List-Unsubscribe'].slice(1, -1));
        expect(message.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
        expect(message.text).toContain(`unsubscribe: ${url}`);
        expect(message.text).toContain('https://nofries.nz/dashboard');
        expect(verifyUnsubscribeToken(url.searchParams.get('t'), SEND)).toEqual({ accountId: p.accountId, subjectKey: p.subjectKey, emailType: type });
        expect(message.text).not.toContain(p.address);
    }

    test('activation queues the nudge only with the reminders flag, once per account', async () => {
        await activate(a, ENQUEUE);
        expect((await rows(a)).map(row => row.email_type)).toEqual(['welcome']);
        await activate(a, REMINDERS);
        await activate(a, REMINDERS);
        expect(await rows(a)).toEqual([{ email_type: 'nudge_unfinished', dedupe_key: a.accountId, status: 'pending', last_error_code: null },
            { email_type: 'welcome', dedupe_key: a.accountId, status: 'pending', last_error_code: null }]);
    });

    test('a due nudge stays pending while the reminders flag is off, then sends with its unsubscribe link', async () => {
        await due(a, 'nudge_unfinished');
        for (const value of [undefined, 'TRUE']) {
            expect(await dispatch({ ...SEND, NOFRIES_LIFECYCLE_REMINDERS_ENABLED: value })).toEqual([]);
            expect((await rows(a)).find(row => row.email_type === 'nudge_unfinished').status).toBe('pending');
        }
        const [message, ...more] = await dispatch();
        expect(more).toEqual([]);
        expect(message).toMatchObject({ to: a.address, subject: 'Your No Fries assessment is waiting' });
        expectUnsubscribable(message, a, 'nudge_unfinished');
        expect((await rows(a)).find(row => row.email_type === 'nudge_unfinished').status).toBe('sent');
    });

    test('a submit cancels the nudge and the older reminder; neither is sent or queued again', async () => {
        await activate(b, REMINDERS);
        await submit(b, 'revision-1');
        await submit(b, 'revision-2');
        await activate(b, REMINDERS);
        await due(b, 'nudge_unfinished');
        expect(await dispatch()).toEqual([]);
        expect((await rows(b)).filter(row => row.email_type !== 'result_summary').map(row => [row.email_type, row.dedupe_key, row.status])).toEqual([
            ['nudge_unfinished', b.accountId, 'cancelled'], ['reassess_reminder', 'revision-1', 'cancelled'],
            ['reassess_reminder', 'revision-2', 'pending'], ['welcome', b.accountId, 'pending']]);
    });

    test('the reassessment reminder sends with its own unsubscribe link, and a link unsubscribe suppresses the next one', async () => {
        await due(b, 'reassess_reminder');
        const [message, ...more] = await dispatch();
        expect(more).toEqual([]);
        expect(message).toMatchObject({ to: b.address, subject: 'Anything changed in your cyber security?' });
        expectUnsubscribable(message, b, 'reassess_reminder');
        await pool.query(`INSERT INTO nofries.email_preferences (account_id,email_type,unsubscribed_at,source)
            VALUES ($1,'reassess_reminder',clock_timestamp(),'link')`, [b.accountId]);
        await submit(b, 'revision-3');
        await due(b, 'reassess_reminder');
        expect(await dispatch()).toEqual([]);
        expect((await rows(b)).filter(row => row.email_type === 'reassess_reminder').map(row => [row.dedupe_key, row.status, row.last_error_code]))
            .toEqual([['revision-1', 'cancelled', null], ['revision-2', 'sent', null], ['revision-3', 'suppressed', 'unsubscribed']]);
    });

    test('with reminders off a submit still cancels but queues no reminder', async () => {
        await activate(c, REMINDERS);
        await submit(c, 'revision-1', ENQUEUE);
        expect((await rows(c)).map(row => [row.email_type, row.status])).toEqual([
            ['nudge_unfinished', 'cancelled'], ['result_summary', 'pending'], ['welcome', 'pending']]);
    });

    test('a nudge due after a submit in another workspace is suppressed, not sent', async () => {
        // The cancel cannot reach the account's own organisation from a client
        // workspace; the dispatcher's result_summary check covers that case.
        await pool.query("UPDATE nofries.email_outbox SET status='pending' WHERE account_id=$1 AND email_type='nudge_unfinished'", [c.accountId]);
        await due(c, 'nudge_unfinished');
        expect(await dispatch()).toEqual([]);
        expect((await rows(c)).find(row => row.email_type === 'nudge_unfinished'))
            .toMatchObject({ status: 'suppressed', last_error_code: 'already_submitted' });
    });

    test('a reminder that waited more than a day (for example while reminders were off) is expired, not sent', async () => {
        await pool.query(`UPDATE nofries.email_outbox SET status='pending', last_error_code=NULL, not_before=clock_timestamp() - interval '2 days'
            WHERE account_id=$1 AND email_type='nudge_unfinished'`, [c.accountId]);
        expect(await dispatch()).toEqual([]);
        expect((await rows(c)).find(row => row.email_type === 'nudge_unfinished'))
            .toMatchObject({ status: 'suppressed', last_error_code: 'reminder_expired' });
    });
});
};
