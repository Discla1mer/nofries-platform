'use strict';

// POST /api/dashboard/ncsc/assessments/<id>/amend (#948 live assessment):
// refusals through the real Express host, before any session or SQL work. The
// repository is covered natively in test/integration/ncscAssessmentPostgres.js
// and the route parsing in test/ncscAssessmentHandlers.test.js.
const request = require('supertest');
const crypto = require('node:crypto');
const { createNoFriesApp } = require('../server');
const { MemoryBrowserSessionStore } = require('../api/shared/browserSessionStore');
const { resetAbuseProtectionForTests } = require('../api/shared/abuseProtection');
const uid = n => `74000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = Date.parse('2026-11-27T08:00:00.000Z');
const GENERATION = 'a'.repeat(64);
const ROUTE = '/api/dashboard/ncsc/assessments/assessment-1/amend';
let serial = 0;

function harness({ enabled = true, review = false, report = false } = {}) {
    const origin = `https://live-assessment-${++serial}.invalid`, state = { bytes: 1, sequence: 100, now: NOW };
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
        identityPolicy: { policyId: 'synthetic-live-assessment-http', policyRevision: 0,
            issuer: `https://login.microsoftonline.com/${uid(1)}/v2.0`, identityTenantId: uid(1), audience: uid(2) },
        proofStore, clock: () => new Date(state.now).toISOString(),
        readExternalRuntimeEpoch: jest.fn(async () => ({ instanceId: uid(4), restoreEpoch: uid(5) })),
        newRequestId: () => uid(++state.sequence), requestBudgetMs: 1000, pool, instanceId: uid(4),
        historyBudget: { maxRecords: 4096, maxBytes: 67108864, maxDurationMs: 60000 },
        newId: () => uid(++state.sequence), newOperationId: () => uid(++state.sequence),
        newGenerationToken: () => crypto.createHash('sha256').update(String(++state.sequence)).digest('hex'),
        ncsc: { resolveSubmissionQuota: () => { throw new Error('PRIVATE_SYNTHETIC_QUOTA'); } },
        ...(enabled ? { liveAssessmentEnabled: true } : {}),
        ...(review ? { naReviewEnabled: true } : {}),
        ...(report ? { assessmentReportEnabled: true } : {})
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

const BODY = { assessmentId: 'assessment-2', idempotencyKey: 'amend-1', expectedRevision: 2,
    payload: { responses: [{ itemId: 'NF-NCSC-MCSS-RM-01-Q1', optionId: 'no', rationale: null }] } };

describe('live assessment amend route refusals', () => {
    test('flag off: the amend route is unknown and nothing private runs', async () => {
        const h = harness({ enabled: false });
        closed(await h.sameOrigin(request(h.app).post(ROUTE)).send(BODY), 404, 'dashboard_not_found');
        noPrivateWork(h);
    });
    test('flag on: POST only', async () => {
        const h = harness();
        const get = await h.sameOrigin(request(h.app).get(ROUTE));
        expect(get.status).toBe(405);
        expect(get.headers.allow).toBe('POST');
        noPrivateWork(h);
    });
    test('flag on: an unauthenticated amend is refused before SQL', async () => {
        const h = harness();
        const result = await h.sameOrigin(request(h.app).post(ROUTE)).send(BODY);
        expect(result.status).toBe(401);
        expect(h.pool.connect).not.toHaveBeenCalled();
    });
    test('flag on: other suffixes stay unknown', async () => {
        const h = harness();
        closed(await h.sameOrigin(request(h.app).post('/api/dashboard/ncsc/assessments/assessment-1/amendment')).send(BODY), 404, 'dashboard_not_found');
        noPrivateWork(h);
    });
    test.each(['view=current', 'view=history', 'view=history&before=assessment-1'])('flag on: GET ?%s is refused unauthenticated before SQL', async query => {
        const h = harness();
        const result = await h.sameOrigin(request(h.app).get('/api/dashboard/ncsc/assessments?' + query));
        expect(result.status).toBe(401);
        expect(h.pool.connect).not.toHaveBeenCalled();
    });
    test.each(['view=current', 'view=everything', 'view=current&before=a', 'view=history&limit=5', 'before=a'])('flag off or malformed: GET ?%s is a 400 before any session work', async query => {
        for (const enabled of [false, true]) {
            if (enabled && query === 'view=current') continue;
            const h = harness({ enabled });
            const result = await h.sameOrigin(request(h.app).get('/api/dashboard/ncsc/assessments?' + query));
            expect([400, 404]).toContain(result.status);
            noPrivateWork(h);
        }
    });
    test('#948 extras: the confirm route is unknown with the flag off, POST only and authenticated with it on; trend reads authenticate', async () => {
        const confirm = '/api/dashboard/ncsc/assessments/assessment-1/confirm', body = { schemaVersion: 1, itemIds: ['NF-NCSC-MCSS-RM-01-Q1'] };
        const off = harness({ enabled: false });
        closed(await off.sameOrigin(request(off.app).post(confirm)).send(body), 404, 'dashboard_not_found');
        noPrivateWork(off);
        const on = harness();
        const get = await on.sameOrigin(request(on.app).get(confirm));
        expect(get.status).toBe(405); expect(get.headers.allow).toBe('POST');
        expect((await on.sameOrigin(request(on.app).post(confirm)).send(body)).status).toBe(401);
        expect((await on.sameOrigin(request(on.app).get('/api/dashboard/ncsc/assessments?view=trend'))).status).toBe(401);
        expect(on.pool.connect).not.toHaveBeenCalled();
    });
    test.each([false, null, 'true', 1, {}])('rejects explicit liveAssessmentEnabled=%p', value => {
        const h = harness({ enabled: false });
        expect(() => createNoFriesApp({ dashboard: { ...h.configuration, liveAssessmentEnabled: value } })).toThrow();
    });
});

// #1008 review of not applicable answers, behind its own flag.
describe('applicability review route refusals (#1008)', () => {
    const route = '/api/dashboard/ncsc/assessments/assessment-1/applicability';
    const body = { schemaVersion: 1, itemId: 'NF-NCSC-CC-NS-01-Q1', decision: 'approved' };
    test('flag off: the route is unknown for GET and POST and nothing private runs', async () => {
        const h = harness();
        closed(await h.sameOrigin(request(h.app).get(route)), 404, 'dashboard_not_found');
        closed(await h.sameOrigin(request(h.app).post(route)).send(body), 404, 'dashboard_not_found');
        noPrivateWork(h);
    });
    test('flag on: GET and POST only, both authenticated before SQL', async () => {
        const h = harness({ enabled: false, review: true });
        const put = await h.sameOrigin(request(h.app).put(route)).send(body);
        expect(put.status).toBe(405); expect(put.headers.allow).toBe('GET, POST');
        expect((await h.sameOrigin(request(h.app).get(route))).status).toBe(401);
        expect((await h.sameOrigin(request(h.app).post(route)).send(body)).status).toBe(401);
        expect(h.pool.connect).not.toHaveBeenCalled();
    });
    test.each([false, null, 'true', 1, {}])('rejects explicit naReviewEnabled=%p', value => {
        const h = harness({ enabled: false });
        expect(() => createNoFriesApp({ dashboard: { ...h.configuration, naReviewEnabled: value } })).toThrow();
    });
});

// #1041 downloadable assessment report, behind its own flag.
describe('assessment report route refusals (#1041)', () => {
    const route = '/api/dashboard/ncsc/assessments/assessment-1/report';
    test('flag off: the route is unknown and nothing private runs', async () => {
        const h = harness();
        closed(await h.sameOrigin(request(h.app).get(route)), 404, 'dashboard_not_found');
        noPrivateWork(h);
    });
    test('flag on: GET only, authenticated before SQL', async () => {
        const h = harness({ enabled: false, report: true });
        const post = await h.sameOrigin(request(h.app).post(route)).send({});
        expect(post.status).toBe(405); expect(post.headers.allow).toBe('GET');
        expect((await h.sameOrigin(request(h.app).get(route))).status).toBe(401);
        expect(h.pool.connect).not.toHaveBeenCalled();
    });
    test.each([false, null, 'true', 1, {}])('rejects explicit assessmentReportEnabled=%p', value => {
        const h = harness({ enabled: false });
        expect(() => createNoFriesApp({ dashboard: { ...h.configuration, assessmentReportEnabled: value } })).toThrow();
    });
});

describe('paid framework live routes (#948)', () => {
    const { parsePaidRoute } = require('../api/shared/assessmentLifecycle/paidAssessments');
    test('amend parses only when the live assessment is on', () => {
        const path = 'frameworks/nf-nist-csf-2-0-core/2026-09-08.1/assessments/a1/amend';
        expect(parsePaidRoute(path)).toBeNull();
        expect(parsePaidRoute(path, false)).toBeNull();
        expect(parsePaidRoute(path, true)).toEqual({ profileId: 'nf-nist-csf-2-0-core', version: '2026-09-08.1', assessmentId: 'a1', mutation: 'amend' });
        expect(parsePaidRoute('frameworks/nf-nist-csf-2-0-core/2026-09-08.1/assessments/a1/submit', true).mutation).toBe('submit');
    });
    test('#948 extras: confirm parses only when the live assessment is on', () => {
        const path = 'frameworks/nf-iso-27001-2022-readiness/2026-11-19.1/assessments/a1/confirm';
        expect(parsePaidRoute(path)).toBeNull();
        expect(parsePaidRoute(path, true)).toEqual({ profileId: 'nf-iso-27001-2022-readiness', version: '2026-11-19.1', assessmentId: 'a1', mutation: 'confirm' });
        expect(parsePaidRoute(path + 'ed', true)).toBeNull();
    });
});
