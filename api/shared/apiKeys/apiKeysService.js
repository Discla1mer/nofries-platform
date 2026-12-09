'use strict';

// Read-only API v1 keys (#1409): list, create and revoke inside the dashboard's locked,
// generation-bound tenant transaction. Only organisation admins on the paid plan may
// manage keys (apiKeyAccess). The 0056 policies keep rows inside the selected
// organisation and stamp the creator; a revoke happens once.
//
// A token is "nfk_" plus 32 random bytes in base64url. Only its SHA-256 digest is
// stored; the token is returned once, to the admin who created it.
const crypto = require('node:crypto');
const { requireTenantRequestContext } = require('../appLifecycle/tenantRequestContext');
const { dataStorage } = require('../appLifecycle/postgresDashboardBootstrap');
const { paidSnapshot } = require('../appLifecycle/paidFrameworkDecisions');
const { ApiKeyError, apiKeyAccess } = require('./apiKeyAccess');

const EXPIRY_DAYS = Object.freeze([30, 90, 365]);
const MAX_LIVE_KEYS = 5;
const MAX_LISTED = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOKEN = /^nfk_[A-Za-z0-9_-]{43}$/;
const LABEL = /^[^\u0000-\u001f\u007f]{1,60}$/u;
const fail = (code, status) => { throw new ApiKeyError(code, status); };

const tokenDigest = token => crypto.createHash('sha256').update(token, 'utf8').digest('hex');
const newToken = () => 'nfk_' + crypto.randomBytes(32).toString('base64url');

// undefined lists. Otherwise {action:'create', label, expiresInDays} or {action:'revoke', keyId}.
function normaliseApiKeyCommand(input) {
    if (input === undefined) return null;
    try {
        if (!input || typeof input !== 'object' || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype) throw new Error();
        const keys = Object.keys(input).sort().join(',');
        if (input.action === 'create' && keys === 'action,expiresInDays,label') {
            const label = typeof input.label === 'string' ? input.label.trim() : '';
            if (!LABEL.test(label) || !EXPIRY_DAYS.includes(input.expiresInDays)) throw new Error();
            return Object.freeze({ action: 'create', label, expiresInDays: input.expiresInDays });
        }
        if (input.action === 'revoke' && keys === 'action,keyId') {
            if (typeof input.keyId !== 'string' || !UUID.test(input.keyId)) throw new Error();
            return Object.freeze({ action: 'revoke', keyId: input.keyId });
        }
        throw new Error();
    } catch { return fail('api_key_input_invalid', 400); }
}

const LIST_SQL = `SELECT key_id, label, created_by, created_at, expires_at, revoked_at, last_used_at,
        expires_at <= clock_timestamp() AS expired
    FROM nofries.dashboard_api_keys WHERE tenant_id=$1 AND organisation_id=$2
    ORDER BY (revoked_at IS NULL AND expires_at > clock_timestamp()) DESC, created_at DESC, key_id LIMIT ${MAX_LISTED}`;
const LIVE_SQL = `SELECT count(*)::int AS live FROM nofries.dashboard_api_keys
    WHERE tenant_id=$1 AND organisation_id=$2 AND revoked_at IS NULL AND expires_at > clock_timestamp()`;
const INSERT_SQL = `INSERT INTO nofries.dashboard_api_keys (key_id, tenant_id, organisation_id, token_sha256, label, scope, expires_at)
    VALUES ($1, $2, $3, $4, $5, 'summary.read', date_trunc('milliseconds', clock_timestamp()) + make_interval(days => $6))`;
const REVOKE_SQL = `UPDATE nofries.dashboard_api_keys SET revoked_at = date_trunc('milliseconds', clock_timestamp())
    WHERE tenant_id=$1 AND organisation_id=$2 AND key_id=$3 AND revoked_at IS NULL`;
// 0056 stamps the creator from these settings; refuse if the transaction is bound elsewhere.
const BINDING_SQL = `SELECT current_setting('nofries.tenant_id', true) = $1 AND current_setting('nofries.organisation_id', true) = $2
    AND current_setting('nofries.subject_key', true) = $3 AS matches`;

const iso = value => (value instanceof Date ? value : new Date(value)).toISOString();
function keyFromRow(row, subjectKey) {
    if (!row || typeof row.key_id !== 'string' || !UUID.test(row.key_id) || typeof row.label !== 'string') fail();
    const status = row.revoked_at ? 'revoked' : row.expired ? 'expired' : 'live';
    return Object.freeze({ keyId: row.key_id, label: row.label, status, createdAt: iso(row.created_at), expiresAt: iso(row.expires_at),
        revokedAt: row.revoked_at ? iso(row.revoked_at) : null, lastUsedAt: row.last_used_at ? iso(row.last_used_at) : null,
        createdByYou: row.created_by === subjectKey });
}

async function apiKeys({ database, clock, audit, newId = () => crypto.randomUUID(), makeToken = newToken }, contextInput, command) {
    const context = requireTenantRequestContext(contextInput);
    const scope = context.scope, subjectKey = context.identity.subjectKey, pair = [scope.tenantId, scope.organisationId];
    try {
        return await database.withTenantTransaction(scope.tenantId, async tx => {
            const raw = await (command ? dataStorage.loadSnapshotForUpdate : dataStorage.loadSnapshotForShare)(tx, scope);
            const at = new Date(clock()).toISOString();
            const snapshot = await paidSnapshot(tx, scope, raw, at);
            const grant = apiKeyAccess(snapshot, context, at);
            const binding = await tx.query(BINDING_SQL, [...pair, subjectKey]);
            if (binding.rows[0]?.matches !== true) fail('api_key_denied', 403);
            const list = async () => Object.freeze((await tx.query(LIST_SQL, pair)).rows.map(row => keyFromRow(row, subjectKey)));
            let extra = {};
            if (command?.action === 'revoke') {
                if ((await tx.query(REVOKE_SQL, [...pair, command.keyId])).rowCount !== 1) fail('api_key_not_found', 404);
                extra = { revoked: command.keyId };
            } else if (command?.action === 'create') {
                const live = (await tx.query(LIVE_SQL, pair)).rows[0];
                if (!live || !Number.isSafeInteger(live.live)) fail();
                if (live.live >= MAX_LIVE_KEYS) fail('api_key_limit', 409);
                const token = makeToken(), keyId = newId();
                if (!TOKEN.test(token) || typeof keyId !== 'string' || !UUID.test(keyId)) fail();
                const inserted = await tx.query(INSERT_SQL, [keyId, ...pair, tokenDigest(token), command.label, command.expiresInDays]);
                if (inserted.rowCount !== 1) fail();
                extra = { created: keyId, token };
            }
            if (command) await audit.writeEvent(audit.createEvent(context, { action: 'organisation.manage', module: 'overview', result: 'succeeded' }));
            const keys = await list();
            if (extra.created && !keys.some(key => key.keyId === extra.created && key.status === 'live')) fail();
            const end = new Date(clock()).toISOString();
            if (end < at || apiKeyAccess(snapshot, context, end) !== grant) fail('api_key_denied', 403);
            return Object.freeze({ schemaVersion: 1, expiryDays: EXPIRY_DAYS, maxLiveKeys: MAX_LIVE_KEYS, keys, ...extra });
        });
    } catch (error) {
        if (error instanceof ApiKeyError) throw error;
        throw new ApiKeyError();
    }
}

module.exports = { EXPIRY_DAYS, MAX_LIVE_KEYS, TOKEN, tokenDigest, normaliseApiKeyCommand, apiKeys };
