'use strict';

// Signed webhook dispatcher (#1419, docs/webhooks.md). Off unless NOFRIES_WEBHOOKS_ENABLED
// is exactly 'true' and NOFRIES_WEBHOOK_SIGNING_KEY holds at least 32 bytes. Every minute
// it claims due events as nofries_webhook_dispatcher (migration 0058), signs each one and
// posts it to its endpoint's checked public address outside any transaction, then records
// the outcome under the claim's lease. A 2xx verifies the endpoint; other answers retry
// after 1, 5 and 30 minutes, 2 and 12 hours, then fail. Twenty failed attempts in a row
// switch the endpoint off. Logs carry the event id, type, outcome and a fixed code only:
// never the address, body or secret. Nothing here throws to the host.
const { createPostgresPool } = require('../database/postgres');
const { signingKey, eventBody, signedHeaders } = require('./webhookSigning');
const { createWebhookDelivery, delivered } = require('./webhookDelivery');

const ROLE = 'nofries_webhook_dispatcher';
const BATCH = 20;
const INTERVAL_MS = 60 * 1000;
const BACKOFF_MS = Object.freeze([60e3, 5 * 60e3, 30 * 60e3, 2 * 3600e3, 12 * 3600e3]);
const MAX_ATTEMPTS = BACKOFF_MS.length + 1;
const DISABLE_AFTER = 20;
const NOW = "date_trunc('milliseconds', clock_timestamp())";

// Events of an endpoint that was switched off are cancelled, not sent.
const CANCEL_SQL = `UPDATE nofries.dashboard_webhook_events ev SET status = 'cancelled', locked_until = NULL, last_error_code = 'endpoint_off'
    FROM nofries.dashboard_webhook_endpoints e
    WHERE e.endpoint_id = ev.endpoint_id AND e.disabled_at IS NOT NULL AND ev.status IN ('pending', 'sending')`;
// Due pending events, plus expired leases after a crash. Each claim counts as an attempt,
// so a crash loop stops at the cap; the lease value fences every later update.
const CLAIM_SQL = `UPDATE nofries.dashboard_webhook_events ev SET status = 'sending', attempts = LEAST(ev.attempts + 1, 8),
        locked_until = clock_timestamp() + interval '2 minutes'
    FROM (SELECT event_id FROM nofries.dashboard_webhook_events
        WHERE (status = 'pending' AND not_before <= clock_timestamp()) OR (status = 'sending' AND locked_until < clock_timestamp())
        ORDER BY not_before, event_id LIMIT $1 FOR UPDATE SKIP LOCKED) c
    WHERE ev.event_id = c.event_id
    RETURNING ev.event_id, ev.endpoint_id, ev.organisation_id, ev.event_type, ev.module, ev.occurred_at, ev.attempts,
        extract(epoch FROM ev.locked_until)::text AS lease`;
const FENCE = `WHERE event_id = $1 AND status = 'sending' AND extract(epoch FROM locked_until) = $2::numeric`;
// Just before each send: a fresh two-minute lease (longer than one delivery's limit), so a
// slow batch never sends an event another dispatcher could have reclaimed, and the
// endpoint as it is now, so one switched off during the batch gets nothing more.
const RENEW_SQL = `UPDATE nofries.dashboard_webhook_events SET locked_until = clock_timestamp() + interval '2 minutes' ${FENCE}
    RETURNING extract(epoch FROM locked_until)::text AS lease`;
const ENDPOINT_SQL = `SELECT endpoint_id, url, secret_version, disabled_at FROM nofries.dashboard_webhook_endpoints
    WHERE endpoint_id = $1`;
const FINISH_SQL = Object.freeze({
    delivered: `UPDATE nofries.dashboard_webhook_events SET status = 'delivered', delivered_at = ${NOW}, locked_until = NULL,
        last_status = $3, last_error_code = NULL ${FENCE}`,
    pending: `UPDATE nofries.dashboard_webhook_events SET status = 'pending', locked_until = NULL, last_status = $3, last_error_code = $4,
        not_before = clock_timestamp() + $5::int * interval '1 millisecond' ${FENCE}`,
    failed: `UPDATE nofries.dashboard_webhook_events SET status = 'failed', locked_until = NULL, last_status = $3, last_error_code = $4 ${FENCE}`,
    cancelled: `UPDATE nofries.dashboard_webhook_events SET status = 'cancelled', locked_until = NULL, last_status = $3,
        last_error_code = $4 ${FENCE}`
});
const SUCCESS_SQL = `UPDATE nofries.dashboard_webhook_endpoints SET verified_at = COALESCE(verified_at, ${NOW}),
        consecutive_failures = 0, last_attempt_at = ${NOW}, last_status = $2
    WHERE endpoint_id = $1 AND disabled_at IS NULL`;
const FAILURE_SQL = `UPDATE nofries.dashboard_webhook_endpoints SET consecutive_failures = LEAST(consecutive_failures + 1, 1000),
        last_attempt_at = ${NOW}, last_status = $2,
        disabled_at = CASE WHEN consecutive_failures + 1 >= ${DISABLE_AFTER} THEN ${NOW} END,
        disabled_reason = CASE WHEN consecutive_failures + 1 >= ${DISABLE_AFTER} THEN 'failures' END
    WHERE endpoint_id = $1 AND disabled_at IS NULL`;
// Finished events are kept 30 days for the delivery list; the 0058 policy enforces the age.
const PRUNE_SQL = `DELETE FROM nofries.dashboard_webhook_events WHERE event_id IN (SELECT event_id FROM nofries.dashboard_webhook_events
    WHERE status IN ('delivered', 'failed', 'cancelled') AND occurred_at < clock_timestamp() - interval '30 days' LIMIT 500)`;

const deliveryEnabled = (env = process.env) => env.NOFRIES_WEBHOOKS_ENABLED === 'true' && signingKey(env) !== null;
const CODE = /^[a-z0-9_]{1,40}$/;

async function asDispatcher(pool, work) {
    const client = await pool.connect();
    let discard = false;
    try {
        await client.query('BEGIN');
        await client.query(`SET LOCAL ROLE ${ROLE}`);
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch (_) { discard = true; }
        throw error;
    } finally { client.release(discard); }
}

function createWebhookDispatcher({ pool, key, deliver = createWebhookDelivery(), now = () => new Date(), log = defaultLog, batchSize = BATCH }) {
    if (!pool || typeof pool.connect !== 'function' || !Buffer.isBuffer(key)) throw new Error('webhook_dispatcher_invalid');
    async function finish(row, status, { httpStatus = null, code = null, delayMs = 0 } = {}) {
        const params = status === 'delivered' ? [row.event_id, row.lease, httpStatus] : status === 'pending'
            ? [row.event_id, row.lease, httpStatus, code, delayMs] : [row.event_id, row.lease, httpStatus, code];
        const result = await asDispatcher(pool, async client => {
            const updated = await client.query(FINISH_SQL[status], params);
            if (updated.rowCount === 1 && row.attempted) {
                await client.query(status === 'delivered' ? SUCCESS_SQL : FAILURE_SQL, [row.endpoint_id, httpStatus ?? 0]);
            }
            return updated;
        });
        log({ eventId: row.event_id, type: row.event_type, status: result.rowCount === 1 ? status : null,
            code: result.rowCount === 1 ? code : 'lease_lost', httpStatus });
    }
    async function send(row, endpoint) {
        if (row.attempts > MAX_ATTEMPTS) return finish(row, 'failed', { code: 'attempts_exhausted' });
        if (!endpoint || endpoint.disabled_at) return finish(row, 'cancelled', { code: 'endpoint_off' });
        let body, headers;
        try {
            body = eventBody({ type: row.event_type, occurredAt: new Date(row.occurred_at), organisationId: row.organisation_id, module: row.module });
            headers = signedHeaders(key, { endpointId: row.endpoint_id, secretVersion: endpoint.secret_version, eventId: row.event_id, body, now: now() });
        } catch (_) { return finish(row, 'failed', { code: 'event_invalid' }); }
        row.attempted = true;
        let answer;
        try { answer = await deliver({ url: endpoint.url, headers, body }); }
        catch (error) {
            const code = error && typeof error.code === 'string' && CODE.test(error.code) ? error.code : 'webhook_send_failed';
            return retry(row, code, null);
        }
        if (delivered(answer.status)) return finish(row, 'delivered', { httpStatus: answer.status });
        const httpStatus = Number.isInteger(answer.status) && answer.status >= 100 && answer.status <= 599 ? answer.status : null;
        return retry(row, httpStatus ? 'http_' + httpStatus : 'webhook_answer_invalid', httpStatus);
    }
    function retry(row, code, httpStatus) {
        if (row.attempts >= MAX_ATTEMPTS) return finish(row, 'failed', { code, httpStatus });
        return finish(row, 'pending', { code, httpStatus, delayMs: BACKOFF_MS[row.attempts - 1] });
    }
    async function prepare(row) {
        return asDispatcher(pool, async client => {
            const renewed = await client.query(RENEW_SQL, [row.event_id, row.lease]);
            if (renewed.rowCount !== 1 || !renewed.rows || renewed.rows.length !== 1) return null;
            const found = (await client.query(ENDPOINT_SQL, [row.endpoint_id])).rows;
            return { lease: renewed.rows[0].lease, endpoint: found.length === 1 ? found[0] : null };
        });
    }
    async function runOnce() {
        const rows = await asDispatcher(pool, async client => {
            await client.query(CANCEL_SQL);
            await client.query(PRUNE_SQL);
            return (await client.query(CLAIM_SQL, [batchSize])).rows;
        });
        for (const claimed of rows) {
            try {
                const fresh = await prepare(claimed);
                if (!fresh) { log({ eventId: claimed.event_id, type: claimed.event_type, status: null, code: 'lease_lost', httpStatus: null }); continue; }
                await send({ ...claimed, lease: fresh.lease }, fresh.endpoint);
            } catch (_) { log({ eventId: claimed.event_id, type: claimed.event_type, status: 'sending', code: 'dispatch_error', httpStatus: null }); }
        }
        return { claimed: rows.length };
    }
    return Object.freeze({ runOnce });
}

// The App Service runtime login, by managed identity, as the other in-app jobs use.
function createProductionPool(env, dependencies = {}) {
    const ManagedIdentityCredential = dependencies.ManagedIdentityCredential || require('@azure/identity').ManagedIdentityCredential;
    const credential = env.NOFRIES_MANAGED_IDENTITY_CLIENT_ID
        ? new ManagedIdentityCredential({ clientId: env.NOFRIES_MANAGED_IDENTITY_CLIENT_ID }) : new ManagedIdentityCredential();
    return (dependencies.createPostgresPool || createPostgresPool)({ env, poolMax: 2, statementTimeoutMs: 15000,
        connectionTimeoutMs: 5000, applicationName: 'nofries-webhooks', credential });
}

// Never throws: a configuration, setup or probe failure logs one fixed code and leaves the
// host running without delivery. Runs start only once the login can SET ROLE the dispatcher.
// A probe that cannot reach the database (a startup outage) is tried again with backoff;
// a login that definitely lacks the role stops, and a later start may try again.
const PROBE_RETRY_MS = Object.freeze([5000, 15000, 30000, 60000, 300000]);
let active = null;
function startWebhookDispatcher({ env = process.env, dependencies, setIntervalImpl = setInterval,
    setTimeoutImpl = setTimeout, log = defaultLog } = {}) {
    if (!deliveryEnabled(env)) return null;
    if (active) return active;
    let dispatcher, pool, timer = null, retry = null, stopped = false, running = false;
    try {
        pool = createProductionPool(env, dependencies);
        dispatcher = createWebhookDispatcher({ pool, key: signingKey(env), log, ...(dependencies?.deliver ? { deliver: dependencies.deliver } : {}) });
    } catch (_) {
        log({ eventId: null, type: null, status: null, code: 'dispatcher_start_failed', httpStatus: null });
        return null;
    }
    async function tick() {
        if (running) return;
        running = true;
        try { await dispatcher.runOnce(); }
        catch (_) { log({ eventId: null, type: null, status: null, code: 'run_failed', httpStatus: null }); }
        finally { running = false; }
    }
    const handle = { tick, stop() {
        stopped = true;
        if (timer) clearInterval(timer);
        if (retry) clearTimeout(retry);
        if (active === handle) active = null;
    } };
    const wait = ms => new Promise(resolve => { retry = setTimeoutImpl(resolve, ms); retry?.unref?.(); });
    handle.ready = (async () => {
        for (let attempt = 0; ; attempt += 1) {
            let allowed;
            try { allowed = (await pool.query(`SELECT pg_has_role(current_user, '${ROLE}', 'SET') AS ok`)).rows[0]?.ok === true; }
            catch (_) { allowed = null; }
            if (stopped || active !== handle) return false;
            if (allowed === false) {
                log({ eventId: null, type: null, status: null, code: 'dispatcher_role_unavailable', httpStatus: null });
                active = null;
                return false;
            }
            if (allowed === true) break;
            log({ eventId: null, type: null, status: null, code: 'dispatcher_probe_failed', httpStatus: null });
            await wait(PROBE_RETRY_MS[Math.min(attempt, PROBE_RETRY_MS.length - 1)]);
            retry = null;
            if (stopped || active !== handle) return false;
        }
        timer = setIntervalImpl(tick, INTERVAL_MS); timer?.unref?.();
        return true;
    })();
    active = Object.freeze(handle);
    return active;
}

function defaultLog({ eventId, type, status, code, httpStatus }) {
    console.info(JSON.stringify({ event: 'webhook_delivery', eventId, type, status, code, httpStatus }));
}

module.exports = { createWebhookDispatcher, startWebhookDispatcher, deliveryEnabled, BACKOFF_MS, MAX_ATTEMPTS, DISABLE_AFTER,
    INTERVAL_MS, PROBE_RETRY_MS, CLAIM_SQL, FAILURE_SQL };
