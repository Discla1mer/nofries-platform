'use strict';

// Monthly status email sweep (#151 reminders). Off unless
// NOFRIES_LIFECYCLE_REMINDERS_ENABLED and NOFRIES_LIFECYCLE_EMAIL_ENQUEUE_ENABLED
// are both exactly 'true'. Once a day it queues at most one monthly_status row
// per activated starter account per New Zealand calendar month, keyed
// monthly-YYYY-MM, in the account's own (ordinal 0) scope. Accounts that turned
// monthly_status off, or were activated in the last 14 days (they have the welcome
// and the unfinished nudge), are skipped. The dispatcher sends the rows.
//
// Each batch runs under SET LOCAL ROLE nofries_email_reminders (migration 0043),
// which may only read the few columns it needs and insert monthly_status rows in
// an activated account's own scope. Logs carry a fixed code and a count only.
// Nothing here throws to the host.
const { createPostgresPool } = require('../database/postgres');
const { lifecycleRemindersEnabled } = require('./outboxWriter');
const { TEMPLATE_VERSIONS } = require('./templateVersions');

const ROLE = 'nofries_email_reminders';
const ROLE_PROBE = `SELECT pg_has_role(current_user, '${ROLE}', 'SET') AS can_set,
    pg_has_role(current_user, '${ROLE}', 'USAGE') AS inherited`;
const BATCH = 200;
const MAX_BATCHES = 50;
const STATEMENT_TIMEOUT_MS = 15000;
const FIRST_RUN_DELAY_MS = 15 * 60 * 1000;
const INTERVAL_MS = 24 * 60 * 60 * 1000;
const NEW_ACCOUNT_GRACE = '14 days';
const DEDUPE_KEY = /^monthly-[0-9]{4}-(0[1-9]|1[0-2])$/;
// gen_random_uuid() keeps one statement per batch; ON CONFLICT without a target
// needs no SELECT on the arbiter columns.
const ENQUEUE_SQL = `INSERT INTO nofries.email_outbox
        (outbox_id, tenant_id, organisation_id, account_id, email_type, dedupe_key, template_version, params, not_before)
    SELECT gen_random_uuid(), s.tenant_id, s.organisation_id, s.account_id, 'monthly_status', $1, $2, '{}'::jsonb, clock_timestamp()
    FROM nofries.dashboard_starter_scopes s JOIN nofries.dashboard_starter_accounts a ON a.account_id = s.account_id
    WHERE s.ordinal = 0 AND a.activated_at IS NOT NULL AND a.activated_at < clock_timestamp() - interval '${NEW_ACCOUNT_GRACE}'
      AND NOT EXISTS (SELECT 1 FROM nofries.email_preferences p WHERE p.account_id = s.account_id
          AND p.email_type = 'monthly_status' AND p.unsubscribed_at IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM nofries.email_outbox o WHERE o.account_id = s.account_id
          AND o.organisation_id = s.organisation_id AND o.email_type = 'monthly_status' AND o.dedupe_key = $1)
    ORDER BY s.account_id LIMIT $3
    ON CONFLICT DO NOTHING`;

const sweepEnabled = (env = process.env) => lifecycleRemindersEnabled(env);

// The New Zealand calendar month of an instant, as monthly-YYYY-MM.
function monthKey(at = new Date()) {
    const parts = new Intl.DateTimeFormat('en-NZ', { timeZone: 'Pacific/Auckland', year: 'numeric', month: '2-digit' })
        .formatToParts(at);
    const part = type => parts.find(entry => entry.type === type)?.value;
    const key = `monthly-${part('year')}-${part('month')}`;
    if (!DEDUPE_KEY.test(key)) throw new Error('monthly_key_invalid');
    return key;
}

function createMonthlyStatusSweep({ pool, log = defaultLog, now = () => new Date(), batchSize = BATCH, maxBatches = MAX_BATCHES }) {
    async function enqueueBatch(key) {
        const client = await pool.connect();
        let discard = false;
        try {
            await client.query('BEGIN');
            await client.query(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
            await client.query(`SET LOCAL ROLE ${ROLE}`);
            const result = await client.query(ENQUEUE_SQL, [key, TEMPLATE_VERSIONS.monthly_status, batchSize]);
            await client.query('COMMIT');
            return Number(result.rowCount) || 0;
        } catch (error) {
            try { await client.query('ROLLBACK'); } catch (_) { discard = true; }
            throw error;
        } finally { client.release(discard); }
    }
    async function runOnce() {
        let probe;
        try { probe = (await pool.query(ROLE_PROBE)).rows?.[0]; }
        catch (_) { return report('monthly_probe_failed', 0); }
        if (probe?.can_set !== true) return report('monthly_role_unavailable', 0);
        if (probe.inherited !== false) return report('monthly_role_inherited', 0);
        let queued = 0;
        try {
            const key = monthKey(now());
            for (let batch = 0; batch < maxBatches; batch += 1) {
                const count = await enqueueBatch(key);
                queued += count;
                if (count < batchSize) return report('monthly_completed', queued);
            }
            return report('monthly_batch_limit', queued);
        } catch (_) { return report('monthly_failed', queued); }
    }
    function report(code, count) {
        try { log({ code, queued: count }); } catch (_) { /* logging must not stop the job */ }
        return { code, queued: count };
    }
    return Object.freeze({ runOnce });
}

// The App Service runtime login, by managed identity, as contact request retention uses.
function createProductionPool(env, dependencies = {}) {
    const ManagedIdentityCredential = dependencies.ManagedIdentityCredential || require('@azure/identity').ManagedIdentityCredential;
    const credential = env.NOFRIES_MANAGED_IDENTITY_CLIENT_ID
        ? new ManagedIdentityCredential({ clientId: env.NOFRIES_MANAGED_IDENTITY_CLIENT_ID }) : new ManagedIdentityCredential();
    return (dependencies.createPostgresPool || createPostgresPool)({ env, poolMax: 1, statementTimeoutMs: STATEMENT_TIMEOUT_MS,
        connectionTimeoutMs: 5000, applicationName: 'nofries-monthly-status', credential });
}

// Never throws. The first run is a few minutes after start, then daily.
let active = null;
function startMonthlyStatusSweep({ env = process.env, dependencies, setTimeoutImpl = setTimeout,
    setIntervalImpl = setInterval, log = defaultLog } = {}) {
    if (!sweepEnabled(env)) return null;
    if (active) return active;
    let job;
    try { job = createMonthlyStatusSweep({ pool: createProductionPool(env, dependencies), log }); }
    catch (_) {
        try { log({ code: 'monthly_start_failed', queued: 0 }); } catch (__) { /* nothing more to do */ }
        return null;
    }
    let running = false;
    async function tick() {
        if (running) return null;
        running = true;
        try { return await job.runOnce(); } catch (_) { return null; } finally { running = false; }
    }
    const first = setTimeoutImpl(tick, FIRST_RUN_DELAY_MS); first?.unref?.();
    const timer = setIntervalImpl(tick, INTERVAL_MS); timer?.unref?.();
    const handle = Object.freeze({ tick, stop() { clearTimeout(first); clearInterval(timer); if (active === handle) active = null; } });
    active = handle;
    return handle;
}

function defaultLog({ code, queued }) {
    console.info(JSON.stringify({ event: 'lifecycle_email_monthly_status', code, queued }));
}

module.exports = { createMonthlyStatusSweep, startMonthlyStatusSweep, sweepEnabled, monthKey, ENQUEUE_SQL,
    ROLE, ROLE_PROBE, BATCH, MAX_BATCHES, FIRST_RUN_DELAY_MS, INTERVAL_MS };
