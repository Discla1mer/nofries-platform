'use strict';

const http = require('node:http');
const { createHash, randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const { checkRateLimits, checkRateLimit, rateLimitHeaders } = require('../../api/shared/abuseProtection');
const { resolveAssessmentAccess, resolveEvidenceAccess } = require('../../api/shared/appLifecycle/dashboardResourceAuthority');
const { tuples, sameTuple } = require('../../api/shared/appLifecycle/paidFrameworkDecisions');
const { evidenceFixture, SUBJECT } = require('../../test/fixtures/evidenceMetadataFixture');

const limits = Object.freeze({ NOFRIES_RATE_SANDBOX_KEY_MAX: 10, NOFRIES_RATE_SANDBOX_ORG_MAX: 20,
    NOFRIES_RATE_SANDBOX_ALL_MAX: 120, NOFRIES_RATE_SANDBOX_KEY_WINDOW_MS: 60000,
    NOFRIES_RATE_SANDBOX_ORG_WINDOW_MS: 60000, NOFRIES_RATE_SANDBOX_ALL_WINDOW_MS: 60000 });
const hash = value => createHash('sha256').update(value).digest();
const keyFormat = /^Bearer nfsb_([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/;

function sandboxOrganisation(organisationId, paid, at) {
    const tenantId = organisationId === 'sandbox-studio' ? 'synthetic-studio-tenant' : 'synthetic-workshop-tenant';
    const authority = evidenceFixture({ organisationId, now: at, tenantId, modules: ['overview', 'cyber_security', 'evidence'] });
    if (paid) {
        authority.flags.frameworks.push(...tuples);
        authority.entitlementState.grants[0].frameworks.push(...tuples);
    }
    return { authority, context: { scope: authority.scope, identity: { subjectKey: SUBJECT }, resolvedAt: at } };
}

function createSandbox(clock = Date.now, observedAtMs = clock()) {
    const start = clock(), startedAt = new Date(start).toISOString(), instance = randomUUID();
    if (!Number.isSafeInteger(observedAtMs) || observedAtMs > start || observedAtMs < 0) throw Error('invalid_fixture_observation');
    const observedAt = new Date(observedAtMs).toISOString();
    const accounts = new Map(['sandbox-workshop', 'sandbox-studio', 'sandbox-free'].map(id =>
        [id, sandboxOrganisation(id, id !== 'sandbox-free', startedAt)]));
    const keys = new Map();
    function eligible(id) {
        const account = accounts.get(id);
        if (!account) return false;
        try {
            const { authority, context } = account, at = new Date(clock()).toISOString();
            resolveAssessmentAccess(authority, context, 'assessment.read', at, rows =>
                tuples.every(ref => rows.some(row => sameTuple(row, ref))));
            resolveEvidenceAccess(authority, context, at);
            return true;
        } catch { return false; }
    }
    function issue(id) {
        for (const [keyId, record] of keys) if (clock() >= record.expiresAt) keys.delete(keyId);
        if (!eligible(id) || keys.size >= 32) throw Error('sandbox_key_unavailable');
        const keyId = randomUUID(), secret = randomBytes(32).toString('base64url');
        keys.set(keyId, { digest: hash(secret), ...accounts.get(id).context.scope, scope: 'evidence.read',
            expiresAt: clock() + 3600000 });
        return { keyId, bearer: 'nfsb_' + keyId + '.' + secret };
    }
    function revoke(organisationId, keyId) {
        return keys.get(keyId)?.organisationId === organisationId && keys.delete(keyId);
    }
    function handler(req, res) {
        const send = (status, data, headers = {}) => {
            res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store',
                'X-Content-Type-Options': 'nosniff', ...headers });
            res.end(JSON.stringify(data));
        };
        const denied = () => send(401, { error: 'invalid_key' }, { 'WWW-Authenticate': 'Bearer' });
        const throttle = budget => send(429, { error: 'rate_limited' }, rateLimitHeaders(budget));
        const front = checkRateLimit('sandboxAll', instance, limits);
        if (!front.allowed) return throttle(front);
        if (req.method !== 'GET') return send(405, { error: 'read_only' }, { Allow: 'GET' });
        const route = /^\/api\/v1\/organisations\/(sandbox-workshop|sandbox-studio|sandbox-free)\/evidence$/.exec(req.url);
        if (!route) return send(404, { error: 'not_found' });
        const match = keyFormat.exec(req.headers.authorization || '');
        if (!match) return denied();
        const key = keys.get(match[1]);
        if (!key || !timingSafeEqual(key.digest, hash(match[2])) || clock() >= key.expiresAt) return denied();
        if (key.scope !== 'evidence.read' || key.organisationId !== route[1] || key.tenantId !== accounts.get(route[1]).context.scope.tenantId || !eligible(route[1])) return send(403, { error: 'access_denied' });
        const budget = checkRateLimits([['sandboxKey', instance + ':' + match[1]], ['sandboxOrg', instance + ':' + route[1]]], limits);
        if (!budget.allowed) return throttle(budget);
        const age = clock() - observedAtMs;
        const fresh = age >= 0 && age < 7 * 86400000;
        return send(200, { version: 1, organisationId: route[1], mode: 'synthetic', source: 'Sandbox fixture',
            lastReadAt: observedAt, mfaCapable: fresh ? (route[1] === 'sandbox-workshop' ? 18 : 5) : null,
            total: fresh ? (route[1] === 'sandbox-workshop' ? 20 : 8) : null });
    }
    return { handler, issue, revoke };
}

async function demo() {
    const sandbox = createSandbox(), org = 'sandbox-workshop';
    const { keyId, bearer } = sandbox.issue(org);
    const server = http.createServer(sandbox.handler);
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    try {
        const read = () => new Promise((resolve, reject) => {
            const req = http.get({ hostname: '127.0.0.1', port: server.address().port, agent: false,
                path: '/api/v1/organisations/' + org + '/evidence', headers: { Authorization: 'Bearer ' + bearer } }, res => {
                let body = '';
                res.setEncoding('utf8');
                res.on('data', part => { body += part; });
                res.once('error', reject);
                res.once('end', () => resolve({ status: res.statusCode, body }));
            });
            req.once('error', reject);
        });
        const before = await read();
        if (before.status !== 200) throw Error('sandbox_read_failed');
        console.log(before.body);
        sandbox.revoke(org, keyId);
        const after = await read();
        if (after.status !== 401) throw Error('sandbox_revocation_failed');
        console.log('Revoked sandbox key returned HTTP 401.');
    } finally { sandbox.revoke(org, keyId); await new Promise(resolve => server.close(resolve)); }
}
if (require.main === module) demo().catch(() => { console.error('Sandbox unavailable.'); process.exitCode = 1; });
module.exports = { createSandbox };
