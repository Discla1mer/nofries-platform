'use strict';

// Signed webhook endpoints (#1419, docs/webhooks.md): list, register, send a test,
// rotate the secret and switch off, inside the dashboard's locked, generation-bound
// tenant transaction. Only organisation admins on the paid plan may manage them
// (webhookAccess). The 0058 policies keep rows in the selected organisation, stamp the
// creator and cap live endpoints at three. Secrets are derived, never stored, and are
// returned once: on registration and on rotation.
const crypto = require('node:crypto');
const { requireTenantRequestContext } = require('../appLifecycle/tenantRequestContext');
const { dataStorage } = require('../appLifecycle/postgresDashboardBootstrap');
const { paidSnapshot } = require('../appLifecycle/paidFrameworkDecisions');
const { WebhookError, webhookAccess } = require('./webhookAccess');
const { EVENT_TYPES, endpointSecret } = require('./webhookSigning');
const { endpointUrl } = require('./webhookDelivery');

const MAX_LIVE = 3;
const MAX_LISTED = 10;
const MAX_EVENTS_LISTED = 20;
const SUBSCRIBABLE = Object.freeze(EVENT_TYPES.filter(type => type !== 'webhook.test'));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LABEL = /^[^\u0000-\u001f\u007f]{1,60}$/u;
const fail = (code, status) => { throw new WebhookError(code, status); };
const plain = input => !!input && typeof input === 'object' && !Array.isArray(input) && Object.getPrototypeOf(input) === Object.prototype;

// undefined lists. Otherwise one of:
// {action:'create', label, url, events}, {action:'test'|'rotate'|'disable', endpointId}.
function normaliseWebhookCommand(input) {
    if (input === undefined) return null;
    try {
        if (!plain(input)) throw new Error();
        const keys = Object.keys(input).sort().join(',');
        if (input.action === 'create' && keys === 'action,events,label,url') {
            const label = typeof input.label === 'string' ? input.label.trim() : '';
            const events = Array.isArray(input.events) ? [...new Set(input.events)] : [];
            if (!LABEL.test(label) || !events.length || events.length !== input.events.length ||
                !events.every(type => SUBSCRIBABLE.includes(type))) throw new Error();
            return Object.freeze({ action: 'create', label, url: endpointUrl(input.url), events: Object.freeze(SUBSCRIBABLE.filter(type => events.includes(type))) });
        }
        if (['test', 'rotate', 'disable'].includes(input.action) && keys === 'action,endpointId') {
            if (typeof input.endpointId !== 'string' || !UUID.test(input.endpointId)) throw new Error();
            return Object.freeze({ action: input.action, endpointId: input.endpointId });
        }
        throw new Error();
    } catch { return fail('webhook_input_invalid', 400); }
}

const COLUMNS = `endpoint_id, url, label, events, secret_version, created_by, created_at, verified_at, disabled_at,
        disabled_reason, consecutive_failures, last_attempt_at, last_status`;
const LIST_SQL = `SELECT ${COLUMNS} FROM nofries.dashboard_webhook_endpoints WHERE tenant_id=$1 AND organisation_id=$2
    ORDER BY (disabled_at IS NULL) DESC, created_at DESC, endpoint_id LIMIT ${MAX_LISTED}`;
const EVENTS_SQL = `SELECT event_id, endpoint_id, event_type, occurred_at, status, attempts, last_status
    FROM nofries.dashboard_webhook_events WHERE tenant_id=$1 AND organisation_id=$2
    ORDER BY occurred_at DESC, event_id LIMIT ${MAX_EVENTS_LISTED}`;
const LIVE_SQL = `SELECT count(*)::int AS live FROM nofries.dashboard_webhook_endpoints
    WHERE tenant_id=$1 AND organisation_id=$2 AND disabled_at IS NULL`;
const FIND_SQL = `SELECT endpoint_id, secret_version, disabled_at FROM nofries.dashboard_webhook_endpoints
    WHERE tenant_id=$1 AND organisation_id=$2 AND endpoint_id=$3`;
const INSERT_SQL = `INSERT INTO nofries.dashboard_webhook_endpoints (endpoint_id, tenant_id, organisation_id, url, label, events)
    VALUES ($1, $2, $3, $4, $5, $6::text[])`;
// One unsent test per endpoint, so repeated clicks (or a stolen session) can't queue a burst.
const PENDING_TEST_SQL = `SELECT 1 FROM nofries.dashboard_webhook_events
    WHERE tenant_id=$1 AND organisation_id=$2 AND endpoint_id=$3 AND event_type = 'webhook.test' AND status IN ('pending', 'sending')
    LIMIT 1`;
const QUEUE_TEST_SQL = `INSERT INTO nofries.dashboard_webhook_events (event_id, endpoint_id, tenant_id, organisation_id, event_type, module)
    VALUES ($1, $4, $2, $3, 'webhook.test', 'overview')`;
const ROTATE_SQL = `UPDATE nofries.dashboard_webhook_endpoints SET secret_version = secret_version + 1
    WHERE tenant_id=$1 AND organisation_id=$2 AND endpoint_id=$3 AND disabled_at IS NULL AND secret_version < 1000
    RETURNING secret_version`;
const DISABLE_SQL = `UPDATE nofries.dashboard_webhook_endpoints
    SET disabled_at = date_trunc('milliseconds', clock_timestamp()), disabled_reason = 'owner'
    WHERE tenant_id=$1 AND organisation_id=$2 AND endpoint_id=$3 AND disabled_at IS NULL`;
// 0058 stamps the creator from these settings; refuse if the transaction is bound elsewhere.
const BINDING_SQL = `SELECT current_setting('nofries.tenant_id', true) = $1 AND current_setting('nofries.organisation_id', true) = $2
    AND current_setting('nofries.subject_key', true) = $3 AS matches`;

const iso = value => value == null ? null : (value instanceof Date ? value : new Date(value)).toISOString();
function endpointFromRow(row, subjectKey) {
    if (!row || typeof row.endpoint_id !== 'string' || !UUID.test(row.endpoint_id) || typeof row.url !== 'string' ||
        typeof row.label !== 'string' || !Array.isArray(row.events)) fail();
    const status = row.disabled_at ? (row.disabled_reason === 'failures' ? 'stopped' : 'off') : row.verified_at ? 'live' : 'waiting';
    return Object.freeze({ endpointId: row.endpoint_id, url: row.url, label: row.label, events: Object.freeze(row.events.slice()), status,
        createdAt: iso(row.created_at), verifiedAt: iso(row.verified_at), disabledAt: iso(row.disabled_at),
        failures: row.consecutive_failures, lastAttemptAt: iso(row.last_attempt_at), lastStatus: row.last_status ?? null,
        createdByYou: row.created_by === subjectKey });
}
function eventFromRow(row) {
    if (!row || typeof row.event_id !== 'string' || !UUID.test(row.event_id) || !EVENT_TYPES.includes(row.event_type)) fail();
    return Object.freeze({ eventId: row.event_id, endpointId: row.endpoint_id, type: row.event_type, occurredAt: iso(row.occurred_at),
        status: row.status, attempts: row.attempts, lastStatus: row.last_status ?? null });
}

async function webhooks({ database, clock, audit, key, newId = () => crypto.randomUUID() }, contextInput, command) {
    const context = requireTenantRequestContext(contextInput);
    const scope = context.scope, subjectKey = context.identity.subjectKey, pair = [scope.tenantId, scope.organisationId];
    if (!Buffer.isBuffer(key)) throw new WebhookError();
    try {
        return await database.withTenantTransaction(scope.tenantId, async tx => {
            const raw = await (command ? dataStorage.loadSnapshotForUpdate : dataStorage.loadSnapshotForShare)(tx, scope);
            const at = new Date(clock()).toISOString();
            const snapshot = await paidSnapshot(tx, scope, raw, at);
            const grant = webhookAccess(snapshot, context, at);
            const binding = await tx.query(BINDING_SQL, [...pair, subjectKey]);
            if (binding.rows[0]?.matches !== true) fail('webhook_denied', 403);
            const queueTest = async endpointId => {
                const id = newId();
                if (typeof id !== 'string' || !UUID.test(id) || (await tx.query(QUEUE_TEST_SQL, [id, ...pair, endpointId])).rowCount !== 1) fail();
            };
            const live = async endpointId => {
                const row = (await tx.query(FIND_SQL, [...pair, endpointId])).rows[0];
                if (!row || row.disabled_at) fail('webhook_not_found', 404);
                return row;
            };
            let extra = {};
            if (command?.action === 'create') {
                const count = (await tx.query(LIVE_SQL, pair)).rows[0];
                if (!count || !Number.isSafeInteger(count.live)) fail();
                if (count.live >= MAX_LIVE) fail('webhook_limit', 409);
                const endpointId = newId();
                if (typeof endpointId !== 'string' || !UUID.test(endpointId)) fail();
                if ((await tx.query(INSERT_SQL, [endpointId, ...pair, command.url, command.label, command.events])).rowCount !== 1) fail();
                await queueTest(endpointId);
                extra = { created: endpointId, secret: endpointSecret(key, endpointId, 1) };
            } else if (command?.action === 'test') {
                await live(command.endpointId);
                if ((await tx.query(PENDING_TEST_SQL, [...pair, command.endpointId])).rows.length) fail('webhook_test_pending', 409);
                await queueTest(command.endpointId);
                extra = { tested: command.endpointId };
            } else if (command?.action === 'rotate') {
                await live(command.endpointId);
                const rotated = (await tx.query(ROTATE_SQL, [...pair, command.endpointId])).rows[0];
                if (!rotated || !Number.isSafeInteger(rotated.secret_version)) fail('webhook_not_found', 404);
                extra = { rotated: command.endpointId, secret: endpointSecret(key, command.endpointId, rotated.secret_version) };
            } else if (command?.action === 'disable') {
                if ((await tx.query(DISABLE_SQL, [...pair, command.endpointId])).rowCount !== 1) fail('webhook_not_found', 404);
                extra = { disabled: command.endpointId };
            }
            if (command) await audit.writeEvent(audit.createEvent(context, { action: 'organisation.manage', module: 'overview', result: 'succeeded' }));
            const endpoints = Object.freeze((await tx.query(LIST_SQL, pair)).rows.map(row => endpointFromRow(row, subjectKey)));
            const events = Object.freeze((await tx.query(EVENTS_SQL, pair)).rows.map(eventFromRow));
            if (extra.created && !endpoints.some(row => row.endpointId === extra.created && row.status === 'waiting')) fail();
            const end = new Date(clock()).toISOString();
            if (end < at || webhookAccess(snapshot, context, end) !== grant) fail('webhook_denied', 403);
            return Object.freeze({ schemaVersion: 1, eventTypes: SUBSCRIBABLE, maxLive: MAX_LIVE, endpoints, events, ...extra });
        });
    } catch (error) {
        if (error instanceof WebhookError) throw error;
        throw new WebhookError();
    }
}

module.exports = { MAX_LIVE, SUBSCRIBABLE, normaliseWebhookCommand, webhooks };
