'use strict';

const { createLifecycleEmailDispatcher, startLifecycleEmailDispatcher, allowedTypes, sendableTypes, BACKOFF_MS, CLAIM_SQL } = require('../api/shared/lifecycleEmail/dispatcher');
const { verifyUnsubscribeToken } = require('../api/shared/lifecycleEmail/unsubscribeToken');
const { PATH: UNSUBSCRIBE_PATH } = require('../api/shared/lifecycleEmail/unsubscribeEndpoint');

const ADDRESS = 'owner@example.invalid';
const ON = Object.freeze({ NOFRIES_LIFECYCLE_EMAIL_SEND_ENABLED: 'true' });
const ACCOUNT = '11111111-1111-4111-8111-111111111111', ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', LEASE = '1794000000.123456';
const row = (over = {}) => ({ outbox_id: ID, account_id: ACCOUNT, email_type: 'welcome', template_version: 'welcome-v1',
    attempts: 1, prior_attempts: 0, lease: LEASE, ...over });

function harness({ env = ON, rows = [row()], unsubscribed = [], response = { ok: true, status: 200, json: async () => ({ id: 'msg_1' }) },
    resolveAddress = async () => ADDRESS, rowCount = 1, subjectKey = 'subject:key', submitted = false } = {}) {
    const queries = [], logs = [], updates = [], claims = [];
    const client = { release: jest.fn(), async query(sql, params) {
        queries.push(sql);
        if (sql === CLAIM_SQL) { claims.push(params); return { rows: rows.splice(0) }; }
        if (sql.includes('FROM nofries.dashboard_starter_accounts')) return { rows: [{ account_id: ACCOUNT, subject_key: subjectKey, unsubscribed, submitted }] };
        if (sql.startsWith('UPDATE nofries.email_outbox SET locked_until=NULL')) { updates.push({ sql, params }); return { rowCount, rows: [] }; }
        return { rows: [] };
    } };
    const pool = { connect: jest.fn(async () => client) };
    const send = jest.fn(async () => (typeof response === 'function' ? response() : response));
    const dispatcher = createLifecycleEmailDispatcher({ env, pool, resolveAddress, send, from: 'No Fries <hello@example.invalid>',
        publicOrigin: 'https://nofries.nz', log: entry => logs.push(entry) });
    return { dispatcher, pool, send, queries, logs, updates, claims };
}

describe('lifecycle email dispatcher', () => {
    test.each([[{}], [{ NOFRIES_LIFECYCLE_EMAIL_SEND_ENABLED: 'TRUE' }], [{ NOFRIES_LIFECYCLE_EMAIL_SEND_ENABLED: '1' }]])('flag off (%p) claims nothing', async env => {
        const h = harness({ env }); expect(await h.dispatcher.runOnce()).toEqual({ claimed: 0 });
        expect(h.pool.connect).not.toHaveBeenCalled();
        expect(startLifecycleEmailDispatcher({ env })).toBeNull();
    });

    test('claims as the dispatcher role, counts the attempt and sends with the outbox id as idempotency key', async () => {
        const h = harness(); expect(await h.dispatcher.runOnce()).toEqual({ claimed: 1 });
        expect(h.queries.slice(0, 3)).toEqual(['BEGIN', 'SET LOCAL ROLE nofries_email_dispatcher', CLAIM_SQL]);
        expect(CLAIM_SQL).toContain('FOR UPDATE SKIP LOCKED'); expect(CLAIM_SQL).toContain('attempts=LEAST(o.attempts+1, 6)');
        expect(h.send).toHaveBeenCalledWith(expect.objectContaining({ to: ADDRESS, idempotencyKey: ID,
            subject: 'Welcome to No Fries', text: expect.stringContaining('https://nofries.nz/dashboard') }));
        expect(h.send.mock.calls[0][0]).not.toHaveProperty('headers');
        expect(h.updates).toEqual([{ sql: expect.stringContaining("status='sent'"), params: [ID, LEASE, 'msg_1'] }]);
        expect(h.logs).toEqual([{ outboxId: ID, type: 'welcome', status: 'sent', errorCode: null }]);
    });

    test('every completion is fenced by the claimed lease, and a lost lease is logged by id only', async () => {
        const h = harness({ rowCount: 0 }); await h.dispatcher.runOnce();
        expect(h.updates[0].sql).toMatch(/WHERE outbox_id=\$1 AND status='sending' AND extract\(epoch FROM locked_until\) = \$2::numeric$/);
        expect(CLAIM_SQL).toContain('extract(epoch FROM o.locked_until)::text AS lease');
        expect(h.logs).toEqual([{ outboxId: ID, type: null, status: null, errorCode: 'lease_lost' }]);
    });

    test('a row claimed at the attempt cap fails as attempts_exhausted without sending', async () => {
        const h = harness({ rows: [row({ prior_attempts: 6, attempts: 6 })] }); await h.dispatcher.runOnce();
        expect(h.updates[0]).toEqual({ sql: expect.stringContaining("status='failed'"), params: [ID, LEASE, 'attempts_exhausted'] });
        expect(h.send).not.toHaveBeenCalled();
    });

    test('backs off 5 min, 30 min, 2 h, 8 h, 24 h, then fails', async () => {
        expect(BACKOFF_MS).toEqual([300000, 1800000, 7200000, 28800000, 86400000]);
        for (let attempts = 1; attempts <= 6; attempts += 1) {
            const h = harness({ rows: [row({ attempts, prior_attempts: attempts - 1 })], response: { ok: false, status: 503 } });
            await h.dispatcher.runOnce();
            expect(h.updates[0]).toEqual(attempts < 6
                ? { sql: expect.stringContaining("status='pending'"), params: [ID, LEASE, 'provider_503', BACKOFF_MS[attempts - 1]] }
                : { sql: expect.stringContaining("status='failed'"), params: [ID, LEASE, 'provider_503'] });
        }
    });

    test('network errors and 429 retry; other 4xx fail at once with a short code', async () => {
        for (const [response, code] of [[() => { throw new Error(ADDRESS); }, 'network_error'], [{ ok: false, status: 429 }, 'provider_429']]) {
            const h = harness({ response }); await h.dispatcher.runOnce();
            expect(h.updates[0].params).toEqual([ID, LEASE, code, BACKOFF_MS[0]]);
        }
        for (const status of [400, 403, 422]) {
            const h = harness({ response: { ok: false, status } }); await h.dispatcher.runOnce();
            expect(h.updates[0]).toEqual({ sql: expect.stringContaining("status='failed'"), params: [ID, LEASE, `provider_${status}`] });
        }
    });

    test('suppresses unsubscribed types without resolving an address or sending', async () => {
        const resolveAddress = jest.fn(async () => ADDRESS), h = harness({ unsubscribed: ['welcome'], resolveAddress });
        await h.dispatcher.runOnce();
        expect(h.updates[0]).toEqual({ sql: expect.stringContaining("status='suppressed'"), params: [ID, LEASE, 'unsubscribed'] });
        expect(resolveAddress).not.toHaveBeenCalled(); expect(h.send).not.toHaveBeenCalled();
    });

    test('suppresses the unfinished nudge once the account has submitted anywhere, and only that type', async () => {
        const nudge = harness({ submitted: true, rows: [row({ email_type: 'nudge_unfinished', template_version: 'nudge-unfinished-v2' })] });
        await nudge.dispatcher.runOnce();
        expect(nudge.updates[0]).toEqual({ sql: expect.stringContaining("status='suppressed'"), params: [ID, LEASE, 'already_submitted'] });
        expect(nudge.send).not.toHaveBeenCalled();
        expect(nudge.queries.find(sql => sql.includes('FROM nofries.dashboard_starter_accounts')))
            .toContain("s.email_type='result_summary'");
        const welcome = harness({ submitted: true });
        await welcome.dispatcher.runOnce();
        expect(welcome.send).toHaveBeenCalledTimes(1);
    });

    test('the allow-list filters the claim; an empty or invalid list claims nothing', async () => {
        expect([...allowedTypes({})].sort()).toEqual(['monthly_status', 'nudge_unfinished', 'reassess_reminder', 'result_summary', 'welcome']);
        expect([...allowedTypes({ NOFRIES_LIFECYCLE_EMAIL_TYPES: ' welcome , result_summary' })]).toEqual(['welcome', 'result_summary']);
        for (const types of ['', ' ', 'welcome,bogus', 'welcome,']) {
            const h = harness({ env: { ...ON, NOFRIES_LIFECYCLE_EMAIL_TYPES: types } });
            expect(await h.dispatcher.runOnce()).toEqual({ claimed: 0 }); expect(h.pool.connect).not.toHaveBeenCalled();
        }
        const h = harness({ env: { ...ON, NOFRIES_LIFECYCLE_EMAIL_TYPES: 'result_summary' } }); await h.dispatcher.runOnce();
        expect(h.claims).toEqual([[20, ['result_summary']]]);
        expect(CLAIM_SQL).toContain('email_type = ANY($2::text[])'); expect(h.updates.map(u => u.sql).join()).not.toContain('suppressed');
    });

    test('without the unsubscribe secret, nudge and reassess types are never claimed, even when allow-listed', async () => {
        expect(sendableTypes({})).toEqual(['welcome', 'result_summary']);
        const h = harness({ env: { ...ON, NOFRIES_LIFECYCLE_EMAIL_TYPES: 'nudge_unfinished,reassess_reminder,monthly_status' } });
        expect(await h.dispatcher.runOnce()).toEqual({ claimed: 0 }); expect(h.pool.connect).not.toHaveBeenCalled();
    });

    describe('with the unsubscribe secret', () => {
        const SUBJECT = '22222222-2222-4222-8222-222222222222:33333333-3333-4333-8333-333333333333';
        const SIGNED = { ...ON, NOFRIES_EMAIL_UNSUBSCRIBE_SECRET: 'unit-test-only-unsubscribe-secret-0123456789',
            NOFRIES_LIFECYCLE_REMINDERS_ENABLED: 'true' };

        test('every allowed type is sendable, including nudge and reassess', () => {
            expect(sendableTypes(SIGNED)).toEqual(['welcome', 'result_summary', 'nudge_unfinished', 'reassess_reminder', 'monthly_status']);
            expect(sendableTypes({ ...SIGNED, NOFRIES_EMAIL_UNSUBSCRIBE_SECRET: 'short' })).toEqual(['welcome', 'result_summary']);
        });

        test.each([['nudge_unfinished', 'nudge-unfinished-v2'], ['reassess_reminder', 'reassess-reminder-v2'], ['monthly_status', 'monthly-status-v1']])(
            'a %s row due for over a day is suppressed as reminder_expired, not sent', async (type, version) => {
                const h = harness({ env: SIGNED, subjectKey: SUBJECT, rows: [row({ email_type: type, template_version: version, stale: true })] });
                expect(await h.dispatcher.runOnce()).toEqual({ claimed: 1 });
                expect(h.send).not.toHaveBeenCalled();
                expect(h.updates).toHaveLength(1);
                expect(h.updates[0].sql).toContain("status='suppressed'");
                expect(h.updates[0].params).toEqual([ID, LEASE, 'reminder_expired']);
            });

        test('a stale welcome or result summary is still sent', async () => {
            const h = harness({ env: SIGNED, subjectKey: SUBJECT, rows: [row({ stale: true })] });
            await h.dispatcher.runOnce();
            expect(h.send).toHaveBeenCalledTimes(1);
            expect(CLAIM_SQL).toContain("(c.not_before < clock_timestamp() - interval '1 day') AS stale");
        });

        test('sends a signed per-type link and the RFC 8058 one-click headers', async () => {
            const h = harness({ env: SIGNED, subjectKey: SUBJECT,
                rows: [row({ email_type: 'nudge_unfinished', template_version: 'nudge-unfinished-v2' })] });
            expect(await h.dispatcher.runOnce()).toEqual({ claimed: 1 });
            const message = h.send.mock.calls[0][0];
            const url = new URL(message.headers['List-Unsubscribe'].slice(1, -1));
            expect(message.headers).toEqual({ 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
            expect(`${url.origin}${url.pathname}`).toBe(`https://nofries.nz${UNSUBSCRIBE_PATH}`);
            expect(message.text).toContain(`unsubscribe: ${url}`);
            expect(message.text).toContain('https://nofries.nz/dashboard');
            expect(message.text).not.toContain(SUBJECT.split(':')[1]);
            expect(verifyUnsubscribeToken(url.searchParams.get('t'), SIGNED))
                .toEqual({ accountId: ACCOUNT, subjectKey: SUBJECT, emailType: 'nudge_unfinished' });
            expect(h.logs).toEqual([{ outboxId: ID, type: 'nudge_unfinished', status: 'sent', errorCode: null }]);
        });

        test('a subject key that cannot be signed fails the row without sending', async () => {
            const h = harness({ env: SIGNED }); await h.dispatcher.runOnce();
            expect(h.send).not.toHaveBeenCalled();
            expect(h.updates).toEqual([{ sql: expect.stringContaining("status='failed'"), params: [ID, LEASE, 'unsubscribe_link_invalid'] }]);
        });

        test('reminder types stay pending until the reminders flag is exactly true (#632)', async () => {
            for (const value of [undefined, '', 'TRUE', '1', 'true ']) {
                const env = { ...SIGNED, NOFRIES_LIFECYCLE_REMINDERS_ENABLED: value };
                expect(sendableTypes(env)).toEqual(['welcome', 'result_summary']);
                const h = harness({ env: { ...env, NOFRIES_LIFECYCLE_EMAIL_TYPES: 'nudge_unfinished,reassess_reminder' } });
                expect(await h.dispatcher.runOnce()).toEqual({ claimed: 0 }); expect(h.pool.connect).not.toHaveBeenCalled();
            }
        });
    });

    test('an unreadable, invalid or missing recipient record retries or fails without sending', async () => {
        for (const [resolveAddress, params] of [
            [async () => { throw Object.assign(new Error(), { statusCode: 503 }); }, ['recipient_store_unavailable', BACKOFF_MS[0]]],
            [async () => { throw Object.assign(new Error(), { statusCode: 401 }); }, ['recipient_invalid']], [async () => null, ['recipient_missing']]]) {
            const h = harness({ resolveAddress }); await h.dispatcher.runOnce();
            expect(h.updates[0].params).toEqual([ID, LEASE, ...params]); expect(h.send).not.toHaveBeenCalled();
        }
    });

    test('logs and stored codes never contain the address or the body', async () => {
        const spy = jest.spyOn(console, 'info').mockImplementation(() => {});
        try {
            for (const response of [{ ok: true, status: 200, json: async () => ({ id: ADDRESS }) }, { ok: false, status: 422 },
                () => { throw new Error(ADDRESS); }]) {
                const h = harness({ response }); await h.dispatcher.runOnce();
                const text = JSON.stringify([h.logs, h.updates]);
                expect(text).not.toContain(ADDRESS); expect(text).not.toContain('Kia ora');
                for (const entry of h.logs) expect(Object.keys(entry).sort()).toEqual(['errorCode', 'outboxId', 'status', 'type']);
            }
        } finally { spy.mockRestore(); }
    });
});

describe('lifecycle email start-up', () => {
    const env = { ...ON, AZURE_STORAGE_ACCOUNT_NAME: 'nofriesdata', NOFRIES_STARTER_AUTHORITY_CONTAINER: 'starter-authority',
        NOFRIES_SCOPE_EMAIL_FROM: 'No Fries <hello@example.invalid>', RESEND_API_KEY: 'test-key' };
    function deps(probe) {
        const containers = [], credentials = [];
        const createPostgresPool = jest.fn(() => ({ query: jest.fn(probe) }));
        return { containers, credentials, createPostgresPool, ManagedIdentityCredential: function (options) { credentials.push(options); },
            BlobServiceClient: function () { this.getContainerClient = name => { containers.push(name); return {}; }; } };
    }
    const okProbe = async () => ({ rows: [{ ok: true }] });

    test('configuration errors log a fixed code and never throw', () => {
        for (const bad of [{ RESEND_API_KEY: '' }, { NOFRIES_STARTER_AUTHORITY_CONTAINER: '' }, { NOFRIES_EMAIL_DISPATCHER_DB_CLIENT_ID: 'not-a-uuid' },
            { NOFRIES_EMAIL_DISPATCHER_DB_USER: 'dispatcher' }]) {
            const logs = [];
            expect(startLifecycleEmailDispatcher({ env: { ...env, ...bad }, dependencies: deps(okProbe), log: e => logs.push(e) })).toBeNull();
            expect(logs).toEqual([{ outboxId: null, type: null, status: null, errorCode: 'dispatcher_start_failed' }]);
        }
        const logs = [], dependencies = deps(okProbe);
        dependencies.createPostgresPool = () => { throw new Error('postgres_configuration_invalid'); };
        expect(startLifecycleEmailDispatcher({ env, dependencies, log: e => logs.push(e) })).toBeNull();
        expect(logs.map(e => e.errorCode)).toEqual(['dispatcher_start_failed']);
    });

    test('schedules every 5 minutes only after the SET ROLE probe passes', async () => {
        const dependencies = deps(okProbe), setIntervalImpl = jest.fn(() => ({ unref() {} }));
        const started = startLifecycleEmailDispatcher({ env, dependencies, setIntervalImpl, log: () => {} });
        try {
            expect(await started.ready).toBe(true);
            expect(dependencies.createPostgresPool.mock.results[0].value.query).toHaveBeenCalledWith(
                "SELECT pg_has_role(current_user,'nofries_email_dispatcher','SET') AS ok");
            expect(setIntervalImpl).toHaveBeenCalledWith(expect.any(Function), 300000);
            expect(dependencies.containers).toEqual(['starter-authority']);
        } finally { started.stop(); }
    });

    test.each([[async () => ({ rows: [{ ok: false }] })], [async () => { throw new Error('connect failed'); }]])('a failed probe logs once and schedules nothing', async probe => {
        const logs = [], setIntervalImpl = jest.fn();
        const started = startLifecycleEmailDispatcher({ env, dependencies: deps(probe), setIntervalImpl, log: e => logs.push(e) });
        try {
            expect(await started.ready).toBe(false);
            expect(logs).toEqual([{ outboxId: null, type: null, status: null, errorCode: 'dispatcher_role_unavailable' }]);
            expect(setIntervalImpl).not.toHaveBeenCalled();
        } finally { started.stop(); }
    });

    test('an optional dedicated database identity is used for the pool only', () => {
        const dependencies = deps(okProbe), clientId = '22222222-2222-4222-8222-222222222222';
        const started = startLifecycleEmailDispatcher({ env: { ...env, NOFRIES_EMAIL_DISPATCHER_DB_CLIENT_ID: clientId, NOFRIES_EMAIL_DISPATCHER_DB_USER: 'nofries-email' },
            dependencies, setIntervalImpl: () => ({}), log: () => {} });
        started.stop();
        expect(dependencies.credentials).toEqual([undefined, { clientId }]);
        expect(dependencies.createPostgresPool).toHaveBeenCalledWith(expect.objectContaining({ user: 'nofries-email', credential: expect.any(Object) }));
    });
});
