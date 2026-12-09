'use strict';

const crypto = require('node:crypto');
const { fields, freeze, hash, uuid } = require('../appLifecycle/dashboardRuntimeRecords');
const adminReports = require('../adminReports/confirmedImport');
const { EvidenceMetadataError } = require('../evidenceMetadataService');

// #1438: a company admin reads Google Workspace 2-Step Verification counts and saves one.
//   start   -> Google sign-in and consent for one read-only scope (signed state, 15 minutes)
//   review  -> No Fries redeems the code, reads the domain counts once and revokes the token;
//              the counts come back inside a signed review bound to the person and organisation
//   confirm -> the person confirms; the reading is saved under the same paid evidence authority
// Nothing from Google is kept but the counts: no token, customer id, names or addresses.

const operation = 'google_workspace.import';
const ACTIONS = ['status', 'start', 'review', 'confirm'];
const READS = 'nofries.dashboard_mfa_registration_reads';
const READ_COLUMNS = 'operation_id, accepted_at, observed_at, users_total, mfa_registered, mfa_capable, mfa_enforced';
const STATE_MS = 15 * 60 * 1000;
const SIGNED = /^[A-Za-z0-9_-]{16,2048}\.[A-Za-z0-9_-]{43}$/;
const validated = new WeakSet();
const conflict = () => new EvidenceMetadataError('evidence_import_conflict', 409);
const refused = () => new EvidenceMetadataError('evidence_input_invalid', 400);
const unavailable = () => new EvidenceMetadataError('evidence_unavailable', 503);
// Outcomes the person can act on; anything else is a temporary failure.
const OUTCOMES = Object.freeze({ google_admin_required: 'admin_required', google_not_consented: 'consent_declined',
    google_report_not_ready: 'not_ready', google_domain_too_large: 'too_large' });

function command(input) {
    const action = input && input.action;
    const extra = action === 'review' ? ['state', 'code'] : action === 'confirm' ? ['confirmed', 'review'] : [];
    fields(input, ['action', 'operationId', ...extra]);
    uuid(input.operationId);
    if (!ACTIONS.includes(action) || action === 'review' && (typeof input.state !== 'string' || !SIGNED.test(input.state) ||
        typeof input.code !== 'string' || !/^[A-Za-z0-9/._-]{16,2048}$/.test(input.code)) ||
        action === 'confirm' && (input.confirmed !== true || typeof input.review !== 'string' || !SIGNED.test(input.review))) throw new Error('invalid_google_workspace');
    const result = freeze({ action, operationId: input.operationId, state: input.state || null, code: input.code || null, review: input.review || null });
    validated.add(result);
    return result;
}

// Same authority as confirmed evidence imports: a company editor or admin on the paid plan.
function reviewScope(authority, context, account, gate, at) {
    return hash({ purpose: 'google-workspace-review-v1', base: adminReports.reviewScope(authority, context, account, gate, at) });
}
function auditEventId(scope, operationId) {
    const hex = hash({ purpose: 'google-workspace-accepted-v1', ...scope, operationId });
    return [hex.slice(0, 8), hex.slice(8, 12), '8' + hex.slice(13, 16), 'a' + hex.slice(17, 20), hex.slice(20, 32)].join('-');
}

// The signing key is derived from the client secret: rotating the secret ends every open flow.
const key = secret => crypto.createHmac('sha256', secret).update('nofries-google-workspace-state-v1').digest();
function sign(secret, payload) {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return body + '.' + crypto.createHmac('sha256', key(secret)).update(body).digest('base64url');
}
function open(secret, signed, expected, now) {
    const [body, mac] = signed.split('.');
    const wanted = crypto.createHmac('sha256', key(secret)).update(body).digest();
    const given = Buffer.from(mac, 'base64url');
    if (given.length !== wanted.length || !crypto.timingSafeEqual(given, wanted)) throw conflict();
    let payload;
    try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch (_) { throw conflict(); }
    if (!payload || payload.v !== 1 || ['step', 'tenantId', 'organisationId', 'subject'].some(name => payload[name] !== expected[name]) ||
        !Number.isSafeInteger(payload.expiresAt) || payload.expiresAt <= now || payload.expiresAt > now + STATE_MS) throw conflict();
    return payload;
}

const vector = c => [c.usersTotal, c.mfaRegistered, c.mfaCapable, c.mfaEnforced];
function reading(row) {
    return row ? { observedAt: row.observed_at.toISOString(), acceptedAt: row.accepted_at.toISOString(), usersTotal: row.users_total,
        mfaRegistered: row.mfa_registered, mfaCapable: row.mfa_capable, mfaEnforced: row.mfa_enforced } : null;
}
// The report covers a whole day, so the reading is dated at the start of that day.
function counts(read, at) {
    const whole = n => Number.isSafeInteger(n) && n >= 0;
    const observedAt = read && typeof read.reportDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(read.reportDate) ? read.reportDate + 'T00:00:00.000Z' : '';
    if (!observedAt || Number.isNaN(Date.parse(observedAt)) || Date.parse(observedAt) > at || !whole(read.usersTotal) || read.usersTotal > 10000 ||
        [read.mfaRegistered, read.mfaCapable, read.mfaEnforced].some(n => !whole(n) || n > read.usersTotal)) throw unavailable();
    return { observedAt, usersTotal: read.usersTotal, mfaRegistered: read.mfaRegistered, mfaCapable: read.mfaCapable, mfaEnforced: read.mfaEnforced };
}

// createClient(now): the Reports client on the request clock. secret: the client secret, for signing.
async function connection(pair, context, input, { createClient, secret }) {
    if (!validated.has(input)) throw refused();
    const { scope } = context;
    let client = null;
    try { client = createClient(() => new Date(pair.clock())); } catch (_) { client = null; }
    let configured = false;
    try { configured = !!client && client.status().configured === true && typeof secret === 'string' && secret.length >= 16; } catch (_) { configured = false; }
    const bound = { tenantId: scope.tenantId, organisationId: scope.organisationId, subject: hash({ subject: context.identity.subjectKey }) };
    const now = () => Date.parse(pair.clock());
    const first = await pair.database.withTenantTransaction(scope.tenantId, async (tx, scopeDigest) => ({ scopeDigest,
        latest: reading((await tx.query(`SELECT ${READ_COLUMNS} FROM ${READS} WHERE tenant_id=$1 AND organisation_id=$2
            AND source='google_workspace' ORDER BY accepted_at DESC, operation_id LIMIT 1`, [scope.tenantId, scope.organisationId])).rows[0]) }));

    if (input.action === 'status') return configured ? { state: 'ready', latest: first.latest } : { state: 'not_available' };
    if (!configured) throw unavailable();
    if (input.action === 'start') {
        return { state: 'consent', url: client.consentUrl(sign(secret, { v: 1, step: 'consent', ...bound, expiresAt: now() + STATE_MS,
            n: crypto.randomBytes(16).toString('base64url') })) };
    }
    const digestFor = (scopeDigest, health) => hash({ scopeDigest, operationId: input.operationId, counts: vector(health), observedAt: health.observedAt });
    if (input.action === 'review') {
        open(secret, input.state, { step: 'consent', ...bound }, now());
        let health;
        try { health = counts(await client.readTwoStep(input.code), now()); }
        catch (error) {
            const code = error && error.code;
            if (Object.hasOwn(OUTCOMES, code)) return { state: OUTCOMES[code] };
            if (code === 'google_signin_invalid') throw conflict();
            throw unavailable();
        }
        // A fresh guarded transaction rechecks the person's authority after the Google read.
        await pair.database.withTenantTransaction(scope.tenantId, async (tx, scopeDigest) => {
            if (scopeDigest !== first.scopeDigest) throw conflict();
        });
        const review = sign(secret, { v: 1, step: 'review', ...bound, operationId: input.operationId, health,
            digest: digestFor(first.scopeDigest, health), expiresAt: now() + STATE_MS });
        return { state: 'review', operationId: input.operationId, review, reading: health, latest: first.latest };
    }
    // confirm
    const signed = open(secret, input.review, { step: 'review', ...bound }, now());
    if (signed.operationId !== input.operationId) throw conflict();
    let health;
    try { health = counts({ ...signed.health, reportDate: String(signed.health && signed.health.observedAt).slice(0, 10) }, now()); }
    catch (_) { throw conflict(); }
    if (health.observedAt !== signed.health.observedAt) throw conflict();
    return pair.database.withTenantTransaction(scope.tenantId, async (tx, scopeDigest) => {
        if (digestFor(scopeDigest, health) !== signed.digest) throw conflict();
        const key = [scope.tenantId, scope.organisationId, input.operationId];
        const sha = hash({ purpose: 'google-workspace-read-v1', ...scope, operationId: input.operationId, observedAt: health.observedAt, counts: vector(health) });
        const saved = await tx.query(`INSERT INTO ${READS} (tenant_id, organisation_id, operation_id, read_sha256, source, observed_at,
            users_total, mfa_registered, mfa_capable, mfa_enforced) VALUES ($1,$2,$3,$4,'google_workspace',$5,$6,$7,$8,$9)
            ON CONFLICT DO NOTHING RETURNING operation_id`, [...key, sha, health.observedAt, ...vector(health)]);
        if (saved.rowCount === 1) {
            await pair.audit.writeEvent(pair.audit.createEvent(context, { action: 'evidence.link', module: 'evidence', result: 'succeeded' }));
        }
        // A retry returns this actor's own receipt for the same counts; anything else is refused.
        const receipt = (await tx.query(`SELECT ${READ_COLUMNS} FROM ${READS}
            WHERE tenant_id=$1 AND organisation_id=$2 AND operation_id=$3 AND accepted_by=$4 AND source='google_workspace'`,
        [...key, context.identity.subjectKey])).rows[0];
        if (!receipt || vector(reading(receipt)).join() !== vector(health).join() ||
            receipt.observed_at.toISOString() !== health.observedAt) throw conflict();
        return { state: 'confirmed', operationId: input.operationId, latest: reading(receipt) };
    });
}

module.exports = { operation, command, reviewScope, auditEventId, connection, sign, open, STATE_MS };
