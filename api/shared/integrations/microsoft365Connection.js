'use strict';

const crypto = require('node:crypto');
const { fields, freeze, hash, uuid } = require('../appLifecycle/dashboardRuntimeRecords');
const adminReports = require('../adminReports/confirmedImport');
const { EvidenceMetadataError } = require('../evidenceMetadataService');

// #1287: a company connects its Microsoft Entra directory for live MFA counts.
//   start   -> Microsoft admin consent (grants AuditLog.Read.All to No Fries' app)
//   verify  -> Microsoft sign-in in that directory, which proves the directory id
//   connect -> No Fries redeems the sign-in server-side, checks the consent, saves it
// Each step carries a signed state bound to the organisation, the person and a time
// limit, so a return address cannot be replayed into another organisation.

const operation = 'microsoft_365.import';
const table = 'nofries.dashboard_m365_connections';
const ACTIONS = ['status', 'start', 'verify', 'connect', 'disconnect', 'review', 'confirm', 'checks'];
const READS = 'nofries.dashboard_mfa_registration_reads';
const READ_COLUMNS = 'operation_id, accepted_at, observed_at, users_total, mfa_registered, mfa_capable';
const STATE_MS = 15 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STATE = /^[A-Za-z0-9_-]{16,1024}\.[A-Za-z0-9_-]{43}$/;
const validated = new WeakSet();
const conflict = () => new EvidenceMetadataError('evidence_import_conflict', 409);
const refused = () => new EvidenceMetadataError('evidence_input_invalid', 400);
const unavailable = () => new EvidenceMetadataError('evidence_unavailable', 503);

function command(input) {
    const action = input && input.action;
    const extra = action === 'verify' ? ['state', 'directoryId'] : action === 'connect' ? ['state', 'code'] :
        action === 'confirm' ? ['confirmed', 'reviewDigest'] : [];
    fields(input, ['action', 'operationId', ...extra]);
    uuid(input.operationId);
    if (!ACTIONS.includes(action) || extra.includes('state') && (typeof input.state !== 'string' || !STATE.test(input.state)) ||
        action === 'verify' && (typeof input.directoryId !== 'string' || !UUID.test(input.directoryId)) ||
        action === 'connect' && (typeof input.code !== 'string' || !/^[A-Za-z0-9._-]{16,4096}$/.test(input.code)) ||
        action === 'confirm' && (input.confirmed !== true || typeof input.reviewDigest !== 'string' || !/^[a-f0-9]{64}$/.test(input.reviewDigest))) throw new Error('invalid_microsoft_365');
    const result = freeze({ action, operationId: input.operationId, state: input.state || null,
        directoryId: input.directoryId || null, code: input.code || null, reviewDigest: input.reviewDigest || null });
    validated.add(result);
    return result;
}

// Same authority as confirmed evidence imports: a company editor or admin on the paid plan.
function reviewScope(authority, context, account, gate, at) {
    return hash({ purpose: 'microsoft-365-review-v1', base: adminReports.reviewScope(authority, context, account, gate, at) });
}

function auditEventId(scope, operationId) {
    const hex = hash({ purpose: 'microsoft-365-accepted-v1', ...scope, operationId });
    return [hex.slice(0, 8), hex.slice(8, 12), '8' + hex.slice(13, 16), 'a' + hex.slice(17, 20), hex.slice(20, 32)].join('-');
}

// The signing key is derived from the app secret: rotating the secret ends every open flow.
function stateKey(secret) {
    return crypto.createHmac('sha256', secret).update('nofries-microsoft-365-state-v1').digest();
}
function sign(secret, payload) {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return body + '.' + crypto.createHmac('sha256', stateKey(secret)).update(body).digest('base64url');
}
function open(secret, state, expected, now) {
    const [body, mac] = state.split('.');
    const wanted = crypto.createHmac('sha256', stateKey(secret)).update(body).digest();
    const given = Buffer.from(mac, 'base64url');
    if (given.length !== wanted.length || !crypto.timingSafeEqual(given, wanted)) throw conflict();
    let payload;
    try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch (_) { throw conflict(); }
    if (!payload || payload.v !== 1 || payload.step !== expected.step || payload.tenantId !== expected.tenantId ||
        payload.organisationId !== expected.organisationId || payload.subject !== expected.subject ||
        !Number.isSafeInteger(payload.expiresAt) || payload.expiresAt <= now || payload.expiresAt > now + STATE_MS) throw conflict();
    return payload;
}

async function latest(tx, scope) {
    const row = (await tx.query(`SELECT revision, status, directory_id, recorded_at FROM ${table}
        WHERE tenant_id=$1 AND organisation_id=$2 ORDER BY revision DESC LIMIT 1`, [scope.tenantId, scope.organisationId])).rows[0];
    return row ? { revision: row.revision, status: row.status, directoryId: row.directory_id, recordedAt: row.recorded_at }
        : { revision: 0, status: 'disconnected', directoryId: null, recordedAt: null };
}

function reading(row) {
    return row ? { observedAt: row.observed_at.toISOString(), acceptedAt: row.accepted_at.toISOString(), usersTotal: row.users_total,
        mfaRegistered: row.mfa_registered, mfaCapable: row.mfa_capable } : null;
}
// Only readings saved since the current connection began: a reading from a directory
// connected earlier is never shown as this connection's latest.
async function latestReading(tx, scope, current) {
    if (current.status !== 'connected' || !current.recordedAt) return null;
    return reading((await tx.query(`SELECT ${READ_COLUMNS} FROM ${READS} WHERE tenant_id=$1 AND organisation_id=$2
        AND source='microsoft_graph' AND accepted_at >= $3 ORDER BY accepted_at DESC, operation_id LIMIT 1`, [scope.tenantId, scope.organisationId, current.recordedAt])).rows[0]);
}
function counts(read, directoryId, at) {
    const whole = n => Number.isSafeInteger(n) && n >= 0;
    if (!read || read.directoryId !== directoryId || typeof read.readAt !== 'string' || Date.parse(read.readAt) > at ||
        new Date(Date.parse(read.readAt)).toISOString() !== read.readAt || !whole(read.usersTotal) || read.usersTotal > 10000 ||
        !whole(read.mfaRegistered) || !whole(read.mfaCapable) || read.mfaRegistered > read.usersTotal || read.mfaCapable > read.usersTotal) throw unavailable();
    return { observedAt: read.readAt, usersTotal: read.usersTotal, mfaRegistered: read.mfaRegistered, mfaCapable: read.mfaCapable };
}
const vector = c => [c.usersTotal, c.mfaRegistered, c.mfaCapable];

async function record(pair, tx, context, input, current, status, directoryId) {
    const { scope } = context;
    const saved = await tx.query(`INSERT INTO ${table} (tenant_id, organisation_id, revision, status, directory_id, operation_id)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING revision`,
    [scope.tenantId, scope.organisationId, current.revision + 1, status, directoryId, input.operationId]);
    if (saved.rowCount !== 1) throw conflict();
    await pair.audit.writeEvent(pair.audit.createEvent(context, { action: 'evidence.link', module: 'evidence', result: 'succeeded' }));
}

// createClient(now): the Graph client on the request clock. secret: the app secret, for state.
async function connection(pair, context, input, { createClient, secret }) {
    if (!validated.has(input)) throw refused();
    const { scope } = context;
    let client = null;
    try { client = createClient(() => new Date(pair.clock())); } catch (_) { client = null; }
    let configured = false;
    try { configured = !!client && client.status().configured === true && typeof secret === 'string' && secret.length >= 16; } catch (_) { configured = false; }
    const bound = { tenantId: scope.tenantId, organisationId: scope.organisationId, subject: hash({ subject: context.identity.subjectKey }) };
    const now = () => Date.parse(pair.clock());

    const first = await pair.database.withTenantTransaction(scope.tenantId, async (tx, scopeDigest) => {
        const current = await latest(tx, scope);
        return { scopeDigest, current, saved: input.action === 'checks' ? null : await latestReading(tx, scope, current) };
    });
    const current = first.current;
    const checksAvailable = configured && typeof client.readChecks === 'function';
    const view = state => state === 'connected' && checksAvailable ? { state, checksAvailable } : { state };
    if (input.action === 'status') {
        if (!configured) return view('not_available');
        return current.status === 'connected' ? { ...view('connected'), latest: first.saved } : view('not_connected');
    }
    if (input.action === 'checks') {
        if (!checksAvailable) return view('not_available');
        if (current.status !== 'connected') return view('not_connected');
        // Revalidate between pages and before disclosure without holding a transaction over Graph I/O.
        const recheck = () => pair.database.withTenantTransaction(scope.tenantId, async (tx, scopeDigest) => {
            const after = await latest(tx, scope);
            if (scopeDigest !== first.scopeDigest || after.status !== 'connected' || after.revision !== current.revision ||
                after.directoryId !== current.directoryId) throw conflict();
        });
        const started = now();
        let read;
        try { read = await client.readChecks(current.directoryId, recheck); }
        catch (error) {
            if (error instanceof EvidenceMetadataError) throw error;
            if (error?.code === 'graph_not_consented') return view('consent_removed');
            throw unavailable();
        }
        await recheck();
        try {
            const reading = require('./microsoftGraphChecks').project(read, current.directoryId, started, now());
            return { state: 'checks', operationId: input.operationId, reading };
        } catch { throw unavailable(); }
    }
    if (!configured) throw new EvidenceMetadataError('evidence_unavailable', 503);

    if (input.action === 'start') {
        return { state: 'consent', url: client.consentUrl(sign(secret, { v: 1, step: 'consent', ...bound, expiresAt: now() + STATE_MS,
            n: crypto.randomBytes(16).toString('base64url') })) };
    }
    if (input.action === 'verify') {
        open(secret, input.state, { step: 'consent', ...bound }, now());
        const nonce = crypto.randomBytes(16).toString('base64url');
        return { state: 'sign_in', url: client.signInUrl(input.directoryId, sign(secret, { v: 1, step: 'sign_in', ...bound,
            directoryId: input.directoryId, nonce, expiresAt: now() + STATE_MS }), nonce) };
    }
    if (input.action === 'connect') {
        const flow = open(secret, input.state, { step: 'sign_in', ...bound }, now());
        if (typeof flow.directoryId !== 'string' || !UUID.test(flow.directoryId) || typeof flow.nonce !== 'string') throw conflict();
        let proven;
        try {
            proven = await client.redeemSignIn(flow.directoryId, input.code, flow.nonce);
            await client.checkConsent(proven.directoryId);
        } catch (error) {
            if (error && ['graph_not_consented', 'graph_signin_invalid'].includes(error.code)) throw conflict();
            throw unavailable();
        }
        return pair.database.withTenantTransaction(scope.tenantId, async tx => {
            const now2 = await latest(tx, scope);
            if (now2.revision !== current.revision) throw conflict();
            if (now2.status === 'connected' && now2.directoryId === proven.directoryId) return view('connected');
            await record(pair, tx, context, input, now2, 'connected', proven.directoryId);
            return view('connected');
        });
    }
    if (input.action === 'review' || input.action === 'confirm') {
        if (current.status !== 'connected') return view('not_connected');
        let health;
        try { health = counts(await client.readMfaRegistration(current.directoryId), current.directoryId, now()); }
        catch (error) {
            if (error && error.code === 'graph_licence_required') return { state: 'licence_required' };
            if (error && error.code === 'graph_not_consented') return { state: 'consent_removed' };
            throw unavailable();
        }
        const digestFor = scopeDigest => hash({ scopeDigest, operationId: input.operationId, revision: current.revision, counts: vector(health) });
        if (input.action === 'review') {
            // A fresh guarded transaction rechecks the person's authority after the Graph read, and the
            // connection must be unchanged: a disconnect or new directory meanwhile never shows the old counts.
            await pair.database.withTenantTransaction(scope.tenantId, async (tx, scopeDigest) => {
                const now2 = await latest(tx, scope);
                if (now2.revision !== current.revision || scopeDigest !== first.scopeDigest) throw conflict();
            });
            return { state: 'review', operationId: input.operationId, reviewDigest: digestFor(first.scopeDigest), reading: health, latest: first.saved };
        }
        return pair.database.withTenantTransaction(scope.tenantId, async (tx, scopeDigest) => {
            const now2 = await latest(tx, scope);
            if (now2.revision !== current.revision || digestFor(scopeDigest) !== input.reviewDigest) throw conflict();
            const key = [scope.tenantId, scope.organisationId, input.operationId];
            const sha = hash({ purpose: 'microsoft-365-read-v1', ...scope, revision: current.revision, observedAt: health.observedAt, counts: vector(health) });
            const saved = await tx.query(`INSERT INTO ${READS} (tenant_id, organisation_id, operation_id, read_sha256, source, observed_at,
                users_total, mfa_registered, mfa_capable) VALUES ($1,$2,$3,$4,'microsoft_graph',$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING operation_id`,
            [...key, sha, health.observedAt, ...vector(health)]);
            if (saved.rowCount === 1) {
                await pair.audit.writeEvent(pair.audit.createEvent(context, { action: 'evidence.link', module: 'evidence', result: 'succeeded' }));
            }
            // A retried confirmation returns this actor's own receipt; anyone else's stays private.
            // A retry returns this actor's receipt when it holds the same counts under this connection
            // (a fresh read has a new time, so the time is not compared). An operation id already used
            // for other counts is refused rather than answered with the old receipt.
            const receipt = (await tx.query(`SELECT ${READ_COLUMNS} FROM ${READS}
                WHERE tenant_id=$1 AND organisation_id=$2 AND operation_id=$3 AND accepted_by=$4 AND accepted_at >= $5
                AND source='microsoft_graph'`,
            [...key, context.identity.subjectKey, now2.recordedAt])).rows[0];
            if (!receipt || receipt.users_total !== health.usersTotal || receipt.mfa_registered !== health.mfaRegistered ||
                receipt.mfa_capable !== health.mfaCapable) throw conflict();
            return { state: 'confirmed', operationId: input.operationId, latest: reading(receipt) };
        });
    }
    // disconnect: removing the app in the customer's tenant also stops reads at once.
    return pair.database.withTenantTransaction(scope.tenantId, async tx => {
        const now2 = await latest(tx, scope);
        if (now2.status !== 'connected') return view('not_connected');
        await record(pair, tx, context, input, now2, 'disconnected', null);
        return view('not_connected');
    });
}

module.exports = { operation, command, reviewScope, auditEventId, connection, sign, open, STATE_MS };
