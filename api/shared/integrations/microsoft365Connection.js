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
const ACTIONS = ['status', 'start', 'verify', 'connect', 'disconnect'];
const STATE_MS = 15 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STATE = /^[A-Za-z0-9_-]{16,1024}\.[A-Za-z0-9_-]{43}$/;
const validated = new WeakSet();
const conflict = () => new EvidenceMetadataError('evidence_import_conflict', 409);
const refused = () => new EvidenceMetadataError('evidence_input_invalid', 400);
const unavailable = () => new EvidenceMetadataError('evidence_unavailable', 503);

function command(input) {
    const action = input && input.action;
    const extra = action === 'verify' ? ['state', 'directoryId'] : action === 'connect' ? ['state', 'code'] : [];
    fields(input, ['action', 'operationId', ...extra]);
    uuid(input.operationId);
    if (!ACTIONS.includes(action) || extra.includes('state') && (typeof input.state !== 'string' || !STATE.test(input.state)) ||
        action === 'verify' && (typeof input.directoryId !== 'string' || !UUID.test(input.directoryId)) ||
        action === 'connect' && (typeof input.code !== 'string' || !/^[A-Za-z0-9._-]{16,4096}$/.test(input.code))) throw new Error('invalid_microsoft_365');
    const result = freeze({ action, operationId: input.operationId, state: input.state || null,
        directoryId: input.directoryId || null, code: input.code || null });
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
    const row = (await tx.query(`SELECT revision, status, directory_id FROM ${table}
        WHERE tenant_id=$1 AND organisation_id=$2 ORDER BY revision DESC LIMIT 1`, [scope.tenantId, scope.organisationId])).rows[0];
    return row ? { revision: row.revision, status: row.status, directoryId: row.directory_id } : { revision: 0, status: 'disconnected', directoryId: null };
}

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

    const current = await pair.database.withTenantTransaction(scope.tenantId, tx => latest(tx, scope));
    const view = state => ({ state });
    if (input.action === 'status') return view(!configured ? 'not_available' : current.status === 'connected' ? 'connected' : 'not_connected');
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
    // disconnect: removing the app in the customer's tenant also stops reads at once.
    return pair.database.withTenantTransaction(scope.tenantId, async tx => {
        const now2 = await latest(tx, scope);
        if (now2.status !== 'connected') return view('not_connected');
        await record(pair, tx, context, input, now2, 'disconnected', null);
        return view('not_connected');
    });
}

module.exports = { operation, command, reviewScope, auditEventId, connection, sign, open, STATE_MS };
