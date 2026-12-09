'use strict';

const { randomBytes, randomUUID } = require('node:crypto');
const { createWebhookDispatcher, startWebhookDispatcher, deliveryEnabled, BACKOFF_MS, MAX_ATTEMPTS, INTERVAL_MS, PROBE_RETRY_MS } = require('../api/shared/webhooks/webhookDispatcher');
const { endpointSecret, verify } = require('../api/shared/webhooks/webhookSigning');

const key = randomBytes(32);
const endpointId = randomUUID(), eventId = randomUUID();
const at = new Date('2026-12-09T06:00:00.000Z');

// A fake pool that records statements and answers the dispatcher's own SQL.
// endpoints: the rows each endpoint read returns, in turn (the last one repeats).
// renewals: which lease renewals succeed, in turn (default: all).
function fakePool({ claimed = [], endpoints = [], finishRows = 1, renewals = null, onRenew = () => {} } = {}) {
    const calls = [];
    let endpointReads = 0, renewCount = 0;
    const client = {
        async query(sql, params) {
            calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
            if (/^UPDATE nofries\.dashboard_webhook_events ev SET status = 'sending'/.test(calls.at(-1).sql)) return { rows: claimed.map(row => ({ ...row })) };
            if (/^UPDATE nofries\.dashboard_webhook_events SET locked_until = clock_timestamp\(\)/.test(calls.at(-1).sql)) {
                const ok = renewals ? renewals[renewCount] : true;
                renewCount += 1; onRenew(renewCount);
                return ok ? { rowCount: 1, rows: [{ lease: 'renewed-' + renewCount }] } : { rowCount: 0, rows: [] };
            }
            if (/FROM nofries\.dashboard_webhook_endpoints WHERE endpoint_id = \$1/.test(calls.at(-1).sql)) {
                const found = Array.isArray(endpoints[0]) ? endpoints[Math.min(endpointReads, endpoints.length - 1)] : endpoints;
                endpointReads += 1;
                return { rows: found };
            }
            if (/^UPDATE nofries\.dashboard_webhook_events SET status = '(delivered|pending|failed|cancelled)'/.test(calls.at(-1).sql)) return { rowCount: finishRows, rows: [] };
            return { rowCount: 0, rows: [] };
        },
        release: jest.fn()
    };
    return { calls, pool: { connect: async () => client, query: client.query } };
}
const row = (values = {}) => ({ event_id: eventId, endpoint_id: endpointId, organisation_id: 'org-1', event_type: 'webhook.test',
    module: 'overview', occurred_at: at, attempts: 1, lease: '1765260000.5', ...values });
const endpoint = (values = {}) => ({ endpoint_id: endpointId, url: 'https://hooks.example.test/in', secret_version: 2, disabled_at: null, ...values });
const finishes = calls => calls.filter(call => /^UPDATE nofries\.dashboard_webhook_(events SET status = '(?!sending)|endpoints)/.test(call.sql));
const renews = calls => calls.filter(call => /SET locked_until = clock_timestamp\(\)/.test(call.sql));

test('runs only when switched on with a signing key', () => {
    expect(deliveryEnabled({})).toBe(false);
    expect(deliveryEnabled({ NOFRIES_WEBHOOKS_ENABLED: 'true' })).toBe(false);
    expect(deliveryEnabled({ NOFRIES_WEBHOOKS_ENABLED: 'yes', NOFRIES_WEBHOOK_SIGNING_KEY: key.toString('base64') })).toBe(false);
    expect(deliveryEnabled({ NOFRIES_WEBHOOKS_ENABLED: 'true', NOFRIES_WEBHOOK_SIGNING_KEY: key.toString('base64') })).toBe(true);
    expect(startWebhookDispatcher({ env: {} })).toBeNull();
});

test('a 2xx delivers a signed event, verifies the endpoint and logs no address', async () => {
    const { pool, calls } = fakePool({ claimed: [row()], endpoints: [endpoint()] });
    const sent = [], logs = [];
    const deliver = jest.fn(async request => { sent.push(request); return { status: 204 }; });
    const result = await createWebhookDispatcher({ pool, key, deliver, now: () => at, log: entry => logs.push(entry) }).runOnce();
    expect(result).toEqual({ claimed: 1 });
    // Claim, renew-and-read, finish: each its own transaction.
    expect(calls.filter(call => call.sql === 'SET LOCAL ROLE nofries_webhook_dispatcher').length).toBe(3);
    const [{ url, headers, body }] = sent;
    expect(url).toBe('https://hooks.example.test/in');
    expect(JSON.parse(body)).toEqual({ type: 'webhook.test', timestamp: at.toISOString(), data: { organisationId: 'org-1', module: 'overview' } });
    expect(verify(endpointSecret(key, endpointId, 2), headers, body, { now: at })).toBe(true);
    expect(verify(endpointSecret(key, endpointId, 1), headers, body, { now: at })).toBe(false);
    const [done, verified] = finishes(calls);
    expect(done.sql).toMatch(/SET status = 'delivered'/);
    expect(done.params).toEqual([eventId, 'renewed-1', 204]);
    expect(verified.sql).toMatch(/verified_at = COALESCE\(verified_at/);
    expect(verified.params).toEqual([endpointId, 204]);
    expect(JSON.stringify(logs)).not.toContain('hooks.example.test');
    expect(logs).toEqual([{ eventId, type: 'webhook.test', status: 'delivered', code: null, httpStatus: 204 }]);
});

test('other answers and transport failures back off, then fail; each counts against the endpoint', async () => {
    for (const [attempts, answer, expected] of [[1, { status: 500 }, ['pending', 'http_500', BACKOFF_MS[0]]],
        [3, Object.assign(new Error('x'), { code: 'webhook_timeout' }), ['pending', 'webhook_timeout', BACKOFF_MS[2]]],
        [MAX_ATTEMPTS, { status: 410 }, ['failed', 'http_410']], [2, new Error('boom 10.0.0.1'), ['pending', 'webhook_send_failed', BACKOFF_MS[1]]]]) {
        const { pool, calls } = fakePool({ claimed: [row({ attempts })], endpoints: [endpoint()] });
        const deliver = async () => { if (answer instanceof Error) throw answer; return answer; };
        await createWebhookDispatcher({ pool, key, deliver, log: () => {} }).runOnce();
        const [done, failure] = finishes(calls);
        expect(done.sql).toMatch(new RegExp(`SET status = '${expected[0]}'`));
        expect(done.params[3]).toBe(expected[1]);
        if (expected[2] !== undefined) expect(done.params[4]).toBe(expected[2]);
        expect(failure.sql).toMatch(/consecutive_failures = LEAST\(consecutive_failures \+ 1/);
        expect(failure.sql).toMatch(/>= 20 THEN/);
    }
});

test('events of a switched-off or missing endpoint are cancelled without sending; crash loops stop', async () => {
    for (const [claimed, endpoints, status, code] of [[row(), [endpoint({ disabled_at: at })], 'cancelled', 'endpoint_off'],
        [row(), [], 'cancelled', 'endpoint_off'], [row({ attempts: MAX_ATTEMPTS + 1 }), [endpoint()], 'failed', 'attempts_exhausted']]) {
        const { pool, calls } = fakePool({ claimed: [claimed], endpoints });
        const deliver = jest.fn();
        await createWebhookDispatcher({ pool, key, deliver, log: () => {} }).runOnce();
        expect(deliver).not.toHaveBeenCalled();
        const changed = finishes(calls);
        expect(changed).toHaveLength(1);
        expect(changed[0].sql).toMatch(new RegExp(`SET status = '${status}'`));
        expect(changed[0].params[3]).toBe(code);
    }
});

test('a lost lease records nothing against the endpoint', async () => {
    const { pool, calls } = fakePool({ claimed: [row()], endpoints: [endpoint()], finishRows: 0 });
    const logs = [];
    await createWebhookDispatcher({ pool, key, deliver: async () => ({ status: 200 }), log: entry => logs.push(entry) }).runOnce();
    expect(finishes(calls)).toHaveLength(1);
    expect(logs[0]).toMatchObject({ status: null, code: 'lease_lost' });
});

test('each event gets a fresh lease just before it is sent; a lost lease sends nothing', async () => {
    const second = randomUUID();
    const { pool, calls } = fakePool({ claimed: [row(), row({ event_id: second })], endpoints: [endpoint()], renewals: [true, false] });
    const deliver = jest.fn(async () => ({ status: 200 }));
    const logs = [];
    await createWebhookDispatcher({ pool, key, deliver, log: entry => logs.push(entry) }).runOnce();
    expect(renews(calls).map(call => call.params)).toEqual([[eventId, '1765260000.5'], [second, '1765260000.5']]);
    // The first is sent under its renewed lease; the second was taken by another dispatcher.
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(finishes(calls)[0].params.slice(0, 2)).toEqual([eventId, 'renewed-1']);
    expect(logs.at(-1)).toMatchObject({ eventId: second, status: null, code: 'lease_lost' });
});

test('an endpoint switched off during a batch gets no more of it', async () => {
    const ids = [eventId, randomUUID(), randomUUID()];
    // The first failure is the twentieth in a row, so the endpoint is off when the next event is read.
    const { pool, calls } = fakePool({ claimed: ids.map(id => row({ event_id: id })),
        endpoints: [[endpoint()], [endpoint({ disabled_at: at })]] });
    const deliver = jest.fn(async () => ({ status: 500 }));
    await createWebhookDispatcher({ pool, key, deliver, log: () => {} }).runOnce();
    expect(deliver).toHaveBeenCalledTimes(1);
    const statuses = finishes(calls).filter(call => /dashboard_webhook_events/.test(call.sql)).map(call => [call.params[0], /SET status = '(\w+)'/.exec(call.sql)[1]]);
    expect(statuses).toEqual([[ids[0], 'pending'], [ids[1], 'cancelled'], [ids[2], 'cancelled']]);
});

test('start retries a probe that cannot reach the database, then runs once the role is there', async () => {
    const env = { NOFRIES_WEBHOOKS_ENABLED: 'true', NOFRIES_WEBHOOK_SIGNING_KEY: key.toString('base64') };
    const logs = [];
    const delays = [];
    const intervals = [];
    const results = [() => { throw new Error('connect ECONNREFUSED'); }, () => { throw new Error('token unavailable'); }, () => ({ rows: [{ ok: true }] })];
    const pool = { connect: jest.fn(), query: jest.fn(async () => results.shift()()) };
    const handle = startWebhookDispatcher({ env, log: entry => logs.push(entry),
        setTimeoutImpl: (resolve, ms) => { delays.push(ms); resolve(); return null; },
        setIntervalImpl: (fn, ms) => { intervals.push(ms); return null; },
        dependencies: { createPostgresPool: () => pool, ManagedIdentityCredential: function Credential() {} } });
    await expect(handle.ready).resolves.toBe(true);
    expect(pool.query).toHaveBeenCalledTimes(3);
    expect(delays).toEqual(PROBE_RETRY_MS.slice(0, 2));
    expect(intervals).toEqual([INTERVAL_MS]);
    expect(logs.map(entry => entry.code)).toEqual(['dispatcher_probe_failed', 'dispatcher_probe_failed']);
    handle.stop();
});

test('a stopped start does not keep retrying the probe', async () => {
    const env = { NOFRIES_WEBHOOKS_ENABLED: 'true', NOFRIES_WEBHOOK_SIGNING_KEY: key.toString('base64') };
    let wake;
    const pool = { connect: jest.fn(), query: jest.fn(async () => { throw new Error('down'); }) };
    const intervals = [];
    const handle = startWebhookDispatcher({ env, log: () => {},
        setTimeoutImpl: resolve => { wake = resolve; return null; }, setIntervalImpl: fn => { intervals.push(fn); return null; },
        dependencies: { createPostgresPool: () => pool, ManagedIdentityCredential: function Credential() {} } });
    await new Promise(resolve => setImmediate(resolve));
    handle.stop();
    wake();
    await expect(handle.ready).resolves.toBe(false);
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(intervals).toEqual([]);
});

test('start waits for the role and never throws', async () => {
    const env = { NOFRIES_WEBHOOKS_ENABLED: 'true', NOFRIES_WEBHOOK_SIGNING_KEY: key.toString('base64') };
    const logs = [];
    const pool = { connect: jest.fn(), query: jest.fn(async () => ({ rows: [{ ok: false }] })) };
    const handle = startWebhookDispatcher({ env, log: entry => logs.push(entry),
        dependencies: { createPostgresPool: () => pool, ManagedIdentityCredential: function Credential() {} } });
    await expect(handle.ready).resolves.toBe(false);
    expect(logs).toEqual([expect.objectContaining({ code: 'dispatcher_role_unavailable' })]);
    // A login without the role releases the slot, so a later start can check again.
    const again = startWebhookDispatcher({ env, log: () => {}, dependencies: { createPostgresPool: () => pool, ManagedIdentityCredential: function Credential() {} } });
    expect(again).not.toBe(handle);
    await again.ready;
    handle.stop();
    expect(startWebhookDispatcher({ env, log: entry => logs.push(entry), dependencies: { createPostgresPool: () => { throw new Error('x'); },
        ManagedIdentityCredential: function Credential() {} } })).toBeNull();
    expect(logs.at(-1)).toMatchObject({ code: 'dispatcher_start_failed' });
});
