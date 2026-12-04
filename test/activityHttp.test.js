'use strict';

// GET /api/dashboard/activity (#734 B): refusals through the real Express host,
// before any session or SQL work. The service is covered in test/activityLog.test.js
// and the 0040 policy in test/integration/customerActivityPrivacyPostgres.js.
const request = require('supertest');
const crypto = require('node:crypto');
const { createNoFriesApp } = require('../server');
const { MemoryBrowserSessionStore } = require('../api/shared/browserSessionStore');
const { resetAbuseProtectionForTests } = require('../api/shared/abuseProtection');
const uid = n => `74000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = Date.parse('2026-11-27T08:00:00.000Z');
const GENERATION = 'a'.repeat(64);
const ROUTE = '/api/dashboard/activity';
let serial = 0;

function harness({ enabled = true } = {}) {
    const origin = `https://activity-${++serial}.invalid`, state = { bytes: 1, sequence: 100, now: NOW };
    const env = { NOFRIES_REQUIRE_AUTH: 'true', NOFRIES_PUBLIC_URL: origin,
        NOFRIES_ENTRA_TENANT_ID: uid(1), NOFRIES_ENTRA_CLIENT_ID: uid(2),
        NOFRIES_ENTRA_CLIENT_SECRET: 'synthetic-http-provider-only', NOFRIES_ALLOWED_SUBJECTS: uid(1) + ':' + uid(3) };
    const store = new MemoryBrowserSessionStore();
    store.loadSession = jest.fn(store.loadSession.bind(store));
    const proofs = new Map(), proofStore = {
        createOriginalProof: jest.fn(async (key, value) => { proofs.set(key, JSON.parse(JSON.stringify(value))); }),
        readOriginalProof: jest.fn(async key => proofs.get(key) || null)
    };
    const pool = { end: jest.fn(), connect: jest.fn(async () => { throw new Error('PRIVATE_SYNTHETIC_SQL_UNAVAILABLE'); }) };
    const configuration = {
        browserAuthOptions: { env, store, randomBytes: size => Buffer.alloc(size, state.bytes++),
            cryptoProvider: { generatePkceCodes: async () => ({ verifier: 'v'.repeat(64), challenge: 'c'.repeat(43) }) },
            clientApplication: {
                async getAuthCodeUrl(input) {
                    return `https://login.microsoftonline.com/${uid(1)}/oauth2/v2.0/authorize?` +
                        new URLSearchParams({ client_id: uid(2), redirect_uri: input.redirectUri, response_type: 'code',
                            response_mode: 'form_post', state: input.state, nonce: input.nonce,
                            code_challenge: input.codeChallenge, code_challenge_method: 'S256' });
                },
                async acquireTokenByCode(input) {
                    return { idTokenClaims: { tid: uid(1), oid: uid(3), aud: uid(2),
                        iss: `https://login.microsoftonline.com/${uid(1)}/v2.0`, nonce: input.nonce,
                        exp: state.now / 1000 + 600 }, account: { tenantId: uid(1), localAccountId: uid(3) } };
                },
                getTokenCache: () => ({ removeAccount: async () => {} })
            } },
        identityPolicy: { policyId: 'synthetic-activity-http', policyRevision: 0,
            issuer: `https://login.microsoftonline.com/${uid(1)}/v2.0`, identityTenantId: uid(1), audience: uid(2) },
        proofStore, clock: () => new Date(state.now).toISOString(),
        readExternalRuntimeEpoch: jest.fn(async () => ({ instanceId: uid(4), restoreEpoch: uid(5) })),
        newRequestId: () => uid(++state.sequence), requestBudgetMs: 1000, pool, instanceId: uid(4),
        historyBudget: { maxRecords: 4096, maxBytes: 67108864, maxDurationMs: 60000 },
        newId: () => uid(++state.sequence), newOperationId: () => uid(++state.sequence),
        newGenerationToken: () => crypto.createHash('sha256').update(String(++state.sequence)).digest('hex'),
        ...(enabled ? { activityLogEnabled: true } : {})
    };
    const app = createNoFriesApp({ dashboard: configuration });
    const sameOrigin = call => call.set('Origin', origin).set('Sec-Fetch-Site', 'same-origin');
    async function login() {
        const begun = await request(app).get('/api/auth/login?returnTo=%2Fportal');
        const callback = await request(app).post('/api/auth/callback')
            .set('Cookie', begun.headers['set-cookie'][0].split(';')[0]).type('form')
            .send({ state: new URL(begun.headers.location).searchParams.get('state'), code: 'synthetic-code' });
        expect(callback.status).toBe(303);
        const cookie = callback.headers['set-cookie'][0].split(';')[0];
        store.loadSession.mockClear(); proofStore.readOriginalProof.mockClear(); pool.connect.mockClear();
        return cookie;
    }
    return { app, configuration, origin, store, pool, proofStore, sameOrigin, login };
}
function closed(result, status, code) {
    expect([result.status, result.body]).toEqual([status, { code }]);
    // The edge rule carries no headers (config size), so the app's own must be complete.
    expect(result.headers['cache-control']).toMatch(/private.*no-store/);
    expect(result.headers['content-security-policy']).toContain("default-src 'none'");
    expect(result.headers['x-robots-tag']).toMatch(/noindex/);
    expect(result.headers['x-content-type-options']).toBe('nosniff');
    expect(result.headers['content-type']).toMatch(/^application\/json/);
    expect(result.text).not.toMatch(/PRIVATE_SYNTHETIC|synthetic-http-provider-only/);
}
function noPrivateWork(h) {
    expect(h.store.loadSession).not.toHaveBeenCalled();
    expect(h.pool.connect).not.toHaveBeenCalled(); expect(h.proofStore.readOriginalProof).not.toHaveBeenCalled();
}
beforeEach(() => resetAbuseProtectionForTests());

describe('activity route refusals', () => {
    test('flag off: the route is unknown and nothing private runs', async () => {
        const h = harness({ enabled: false });
        closed(await h.sameOrigin(request(h.app).get(ROUTE)), 404, 'dashboard_not_found');
        noPrivateWork(h);
    });
    test('flag on: GET only; POST is refused before any body is read', async () => {
        const h = harness();
        const post = await h.sameOrigin(request(h.app).post(ROUTE)).set('Content-Type', 'text/plain').send('x'.repeat(4096));
        expect(post.status).toBe(405);
        expect(post.headers.allow).toBe('GET');
        noPrivateWork(h);
    });
    test('flag on: an unauthenticated read is refused before SQL', async () => {
        const h = harness();
        const result = await h.sameOrigin(request(h.app).get(ROUTE));
        expect(result.status).toBe(401);
        expect(h.pool.connect).not.toHaveBeenCalled();
    });
    test.each([false, null, 'true', 1, {}])('rejects explicit activityLogEnabled=%p', value => {
        const h = harness({ enabled: false });
        expect(() => createNoFriesApp({ dashboard: { ...h.configuration, activityLogEnabled: value } })).toThrow();
    });
});
