'use strict';

// Read-only API v1 (#1409): GET /api/v1/summary with header X-NoFries-Key: nfk_<token>.
// The Static Web App in front of this host replaces the Authorization header, so the
// key travels in its own header. The token is never stored or logged: its SHA-256
// digest is the only RLS context (nofries.api_token_sha256) until the one live key row
// is found. The request then runs as the key's creator inside that organisation, and
// the creator's current authority is checked on every call (admin, paid plan, the
// api_access switch). The answer is the same fixed projection a share link publishes
// (buildShareSummary) for the latest submitted NCSC check, read live.
const { apiSecurityHeaders } = require('../securityHeaders');
const { telemetryKey } = require('../funnelCounts');
const { dataStorage } = require('../appLifecycle/postgresDashboardBootstrap');
const { paidSnapshot } = require('../appLifecycle/paidFrameworkDecisions');
const { buildShareSummary, LATEST_SQL, ShareLinkError } = require('../shareLinks/shareLinksService');
const { apiKeyAccess, ApiKeyError } = require('./apiKeyAccess');
const { TOKEN, tokenDigest } = require('./apiKeysService');
const { normaliseInstanceRow, equal, uuid } = require('../appLifecycle/dashboardRuntimeRecords');

const PATH = '/api/v1/summary';
const HEADER = 'x-nofries-key';
const WINDOW_MS = 60 * 1000;
const CLIENT_MAX = 60, FAILED_MAX = 10, KEY_MAX = 30, MAX_BUCKETS = 2000, MAX_IN_FLIGHT = 4;
const KEY_SQL = `SELECT key_id, tenant_id, organisation_id, created_by FROM nofries.dashboard_api_keys WHERE token_sha256 = $1`;
// Explicit liveness, not token RLS: after SCOPE_SQL the organisation policy also admits the row.
const LIVE_SQL = `SELECT 1 AS live FROM nofries.dashboard_api_keys
    WHERE key_id = $1 AND token_sha256 = $2 AND revoked_at IS NULL AND expires_at > clock_timestamp()`;
// #922: the name as corrected in Settings (0062), else the sign-up name.
const ORGANISATION_SQL = `SELECT COALESCE(p.display_name, o.payload->>'displayName') AS name FROM nofries.dashboard_organisations o
    LEFT JOIN nofries.dashboard_organisation_profiles p ON p.tenant_id=o.tenant_id AND p.organisation_id=o.organisation_id
    WHERE o.tenant_id=$1 AND o.organisation_id=$2`;
// At most one use stamp an hour, so reads stay cheap.
const TOUCH_SQL = `UPDATE nofries.dashboard_api_keys SET last_used_at = date_trunc('milliseconds', clock_timestamp())
    WHERE token_sha256 = $1 AND (last_used_at IS NULL OR last_used_at < clock_timestamp() - interval '1 hour')`;
// The runtime recovery fence (#1409 Codex finding): the same shared instance lock the dashboard
// takes, so ingress-off and a restore wait for this read, and the same instance row checks.
const FENCE_SQL = `SELECT set_config('nofries.runtime_instance_id', $1, true), pg_advisory_xact_lock_shared(71002, hashtext($1))`;
const INSTANCE_SQL = 'SELECT * FROM nofries.dashboard_runtime_instance WHERE instance_id = $1';
const isUuid = value => { try { uuid(value); return true; } catch { return false; } };
const SCOPE_SQL = `SELECT set_config('nofries.tenant_id', $1, true), set_config('nofries.organisation_id', $2, true),
    set_config('nofries.subject_key', $3, true)`;

function createLimiter(max) {
    const buckets = new Map();
    const bucket = (key, nowMs) => {
        let found = buckets.get(key);
        if (!found || nowMs - found.start >= WINDOW_MS) {
            buckets.delete(key);
            if (buckets.size >= MAX_BUCKETS) buckets.delete(buckets.keys().next().value);
            found = { start: nowMs, count: 0 };
            buckets.set(key, found);
        }
        return found;
    };
    return {
        allow(key, nowMs = Date.now()) { return bucket(key, nowMs).count < max; },
        spend(key, nowMs = Date.now()) { bucket(key, nowMs).count += 1; },
        clear() { buckets.clear(); }
    };
}
const clientLimiter = createLimiter(CLIENT_MAX), failedLimiter = createLimiter(FAILED_MAX), keyLimiter = createLimiter(KEY_MAX);
let inFlight = 0;
function resetApiRateLimitForTests() { clientLimiter.clear(); failedLimiter.clear(); keyLimiter.clear(); inFlight = 0; }

// Returns null for an unknown, expired or revoked key; throws ApiKeyError('api_key_denied') when
// the creator may no longer use it; otherwise { keyId, body }. A fenced or restored runtime
// throws, so the route answers 503 and discloses nothing.
function createApiSummaryReader({ pool, clock = Date.now, instanceId, readExternalRuntimeEpoch }) {
    if (!pool || typeof pool.connect !== 'function') throw new Error('api_pool_invalid');
    if (!isUuid(instanceId) || typeof readExternalRuntimeEpoch !== 'function') throw new Error('api_runtime_invalid');
    // The external restore epoch for this instance, read outside the database like the dashboard does.
    async function epoch() {
        const value = await readExternalRuntimeEpoch();
        if (!value || value.instanceId !== instanceId || !isUuid(value.restoreEpoch)) throw new Error('api_runtime_fenced');
        return Object.freeze({ instanceId: value.instanceId, restoreEpoch: value.restoreEpoch });
    }
    return async function read(token) {
        const external = await epoch();
        const client = await pool.connect();
        let discard = false;
        try {
            await client.query('BEGIN');
            try {
                await client.query('SET LOCAL ROLE nofries_runtime');
                await client.query(FENCE_SQL, [instanceId]);
                const instances = (await client.query(INSTANCE_SQL, [instanceId])).rows;
                if (instances.length !== 1) throw new Error('api_runtime_fenced');
                const instance = normaliseInstanceRow(instances[0]).record;
                if (instance.instanceId !== instanceId || instance.restoreEpoch !== external.restoreEpoch || instance.ingressStatus !== 'enabled' ||
                    new Date(clock()).toISOString() < instance.changedAt) throw new Error('api_runtime_fenced');
                const digest = tokenDigest(token);
                await client.query("SELECT set_config('nofries.api_token_sha256', $1, true)", [digest]);
                const keys = (await client.query(KEY_SQL, [digest])).rows;
                if (keys.length !== 1) { await client.query('ROLLBACK'); return null; }
                const key = keys[0], scope = Object.freeze({ tenantId: key.tenant_id, organisationId: key.organisation_id });
                await client.query(SCOPE_SQL, [scope.tenantId, scope.organisationId, key.created_by]);
                const at = new Date(clock()).toISOString();
                const context = Object.freeze({ scope, identity: Object.freeze({ subjectKey: key.created_by }), resolvedAt: at });
                const raw = await dataStorage.loadSnapshotForShare(client, scope);
                // Revocation takes the exclusive tenant lock, so a revoke that committed while this read
                // waited is visible now, and a later one waits for this read to finish.
                const stillLive = async () => (await client.query(LIVE_SQL, [key.key_id, digest])).rows.length === 1;
                if (!await stillLive()) { await client.query('ROLLBACK'); return null; }
                const snapshot = await paidSnapshot(client, scope, raw, at);
                const grant = apiKeyAccess(snapshot, context, at);
                const latest = (await client.query(LATEST_SQL, [scope.tenantId, scope.organisationId])).rows;
                const organisation = (await client.query(ORGANISATION_SQL, [scope.tenantId, scope.organisationId])).rows;
                if (latest.length > 1 || organisation.length !== 1) throw new Error('api_rows_invalid');
                let check = null;
                if (latest.length) {
                    try { check = buildShareSummary({ organisationName: organisation[0].name, envelope: latest[0].payload }); }
                    catch (error) { if (!(error instanceof ShareLinkError && error.code === 'share_link_no_results')) throw error; }
                }
                await client.query(TOUCH_SQL, [digest]);
                const end = new Date(clock()).toISOString();
                if (end < at || apiKeyAccess(snapshot, context, end) !== grant) throw new ApiKeyError('api_key_denied', 403);
                // A key that expired during the read answers as unknown.
                if (!await stillLive()) { await client.query('ROLLBACK'); return null; }
                // A restore that moved the external epoch during the read stops the answer.
                if (!equal(await epoch(), external)) throw new Error('api_runtime_fenced');
                await client.query('COMMIT');
                return { keyId: key.key_id, body: Object.freeze({ schemaVersion: 1, organisationId: scope.organisationId, asOf: end, latestCheck: check }) };
            } catch (error) {
                try { await client.query('ROLLBACK'); } catch { discard = true; }
                throw error;
            }
        } finally { client.release(discard); }
    };
}

const HEADERS = Object.freeze({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow, noarchive', 'Referrer-Policy': 'no-referrer' });
const answer = (status, body, extra = {}) => ({ status, isRaw: true, headers: apiSecurityHeaders({ ...HEADERS, ...extra }), body: JSON.stringify(body) });

async function handleApiSummaryRequest(req, { read, clientKey, log = console }) {
    if (!read || req.path !== PATH) return answer(404, { code: 'not_found' });
    if (req.method !== 'GET') return answer(405, { code: 'read_only' }, { Allow: 'GET' });
    const client = telemetryKey(clientKey);
    if (!clientLimiter.allow(client) || !failedLimiter.allow(client)) return answer(429, { code: 'rate_limited' }, { 'Retry-After': '60' });
    clientLimiter.spend(client);
    const values = req.headers && req.headers[HEADER];
    const token = typeof values === 'string' ? values.trim() : '';
    const missing = () => { failedLimiter.spend(client); return answer(401, { code: 'api_key_invalid' }); };
    if (!TOKEN.test(token)) return missing();
    const digest = tokenDigest(token);
    if (!keyLimiter.allow(digest)) return answer(429, { code: 'rate_limited' }, { 'Retry-After': '60' });
    keyLimiter.spend(digest);
    if (inFlight >= MAX_IN_FLIGHT) return answer(503, { code: 'api_busy' }, { 'Retry-After': '5' });
    inFlight += 1;
    try {
        const result = await read(token);
        if (!result) return missing();
        return answer(200, result.body);
    } catch (error) {
        if (error instanceof ApiKeyError && error.code === 'api_key_denied') return answer(403, { code: 'api_key_denied' });
        try { log.warn('API summary read failed'); } catch { /* logging cannot change the answer */ }
        return answer(503, { code: 'api_unavailable' }, { 'Retry-After': '5' });
    } finally { inFlight -= 1; }
}

module.exports = { PATH, HEADER, createApiSummaryReader, handleApiSummaryRequest, resetApiRateLimitForTests };
