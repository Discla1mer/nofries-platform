'use strict';

const { Readable } = require('node:stream');
const { createDashboardAuthorityStore } = require('../api/shared/dashboardAuthorityStore');
const { createProductionDashboardConfiguration } = require('../lib/dashboardProduction');
const uid = n => `60000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const INSTANCE = uid(1), EPOCH = uid(2), SESSION = 'a'.repeat(64);
const proof = () => ({ schemaVersion: 1, kind: 'operator_dashboard_issuance', sessionSha256: SESSION,
    identitySha256: 'b'.repeat(64), instanceId: INSTANCE, restoreEpoch: EPOCH,
    issuedAt: '2026-09-12T06:00:00.000Z', expiresAt: '2026-09-12T07:00:00.000Z' });
function container() {
    const records = new Map();
    const download = jest.fn(async key => {
        if (!records.has(key)) throw Object.assign(new Error('private provider detail'), { statusCode: 404, code: 'BlobNotFound' });
        const bytes = records.get(key);
        return { contentLength: bytes.length, readableStreamBody: Readable.from([bytes]) };
    });
    const upload = jest.fn(async (key, bytes, options) => {
        if (options.conditions.ifNoneMatch !== '*' || records.has(key)) throw Object.assign(new Error('private conflict'), { statusCode: 412 });
        records.set(key, bytes);
    });
    return { records, download, upload, getBlockBlobClient: jest.fn(key => ({
        download: (...args) => download(key, ...args), uploadData: (...args) => upload(key, ...args)
    })) };
}
function harness() {
    const proofs = container(), epochs = container();
    epochs.records.set(`runtime-epochs/${INSTANCE}.json`, Buffer.from(JSON.stringify({ instanceId: INSTANCE, restoreEpoch: EPOCH })));
    const adapter = createDashboardAuthorityStore({ proofContainer: proofs, epochContainer: epochs, instanceId: INSTANCE });
    return { proofs, epochs, ...adapter };
}

test('original proof survives a new adapter and duplicate creation cannot replace it', async () => {
    const h = harness();
    expect(await h.proofStore.createOriginalProof(SESSION, proof())).toBeUndefined();
    const second = createDashboardAuthorityStore({ proofContainer: h.proofs, epochContainer: h.epochs, instanceId: INSTANCE });
    expect(await second.proofStore.readOriginalProof(SESSION)).toEqual(proof());
    await expect(second.proofStore.createOriginalProof(SESSION, { ...proof(), restoreEpoch: uid(9) })).rejects.toThrow('dashboard_authority_store_unavailable');
    expect(await second.proofStore.readOriginalProof(SESSION)).toEqual(proof());
});
test('only missing original proof returns null; missing epoch is unavailable', async () => {
    const h = harness();
    expect(await h.proofStore.readOriginalProof(SESSION)).toBeNull();
    h.epochs.records.clear();
    await expect(h.readExternalRuntimeEpoch()).rejects.toThrow('dashboard_authority_store_unavailable');
});
test.each([409, 412])('reconciles committed proof after lost upload response and %s retry', async statusCode => {
    const h = harness();
    h.proofs.upload.mockImplementationOnce(async (key, bytes) => {
        h.proofs.records.set(key, bytes);
        throw Object.assign(new Error('lost response then retry conflict'), { statusCode });
    });
    await expect(h.proofStore.createOriginalProof(SESSION, proof())).resolves.toBeUndefined();
    await expect(h.proofStore.createOriginalProof(SESSION, proof())).resolves.toBeUndefined();
    expect(await h.proofStore.readOriginalProof(SESSION)).toEqual(proof());
});
test.each([null, { ...proof(), identitySha256: 'c'.repeat(64) }])('rejects malformed or changed proof on conflict', async stored => {
    const h = harness();
    h.proofs.records.set(`dashboard-proofs/${SESSION}.json`, Buffer.from(JSON.stringify(stored)));
    await expect(h.proofStore.createOriginalProof(SESSION, proof())).rejects.toThrow('dashboard_authority_store_unavailable');
});
test('conflict without readable stored proof fails closed', async () => {
    const h = harness();
    h.proofs.upload.mockRejectedValue(Object.assign(new Error('conflict'), { statusCode: 412 }));
    await expect(h.proofStore.createOriginalProof(SESSION, proof())).rejects.toThrow('dashboard_authority_store_unavailable');
});
describe('original proof read cache', () => {
    afterEach(() => { jest.useRealTimers(); });
    test('a found proof is read from storage once, and each hit is a fresh equal object', async () => {
        const h = harness();
        await h.proofStore.createOriginalProof(SESSION, proof());
        const first = await h.proofStore.readOriginalProof(SESSION), second = await h.proofStore.readOriginalProof(SESSION);
        expect(first).toEqual(proof()); expect(second).toEqual(proof()); expect(second).not.toBe(first);
        expect(h.proofs.download).toHaveBeenCalledTimes(1);
    });
    test('a missing proof and a failed read are never kept', async () => {
        const h = harness();
        expect(await h.proofStore.readOriginalProof(SESSION)).toBeNull();
        h.proofs.download.mockRejectedValueOnce(Object.assign(new Error('transient'), { statusCode: 503 }));
        await expect(h.proofStore.readOriginalProof(SESSION)).rejects.toThrow('dashboard_authority_store_unavailable');
        await h.proofStore.createOriginalProof(SESSION, proof());
        expect(await h.proofStore.readOriginalProof(SESSION)).toEqual(proof());
        expect(h.proofs.download).toHaveBeenCalledTimes(3);
    });
    test('an invalid stored proof is rejected and not kept', async () => {
        const h = harness();
        h.proofs.records.set(`dashboard-proofs/${SESSION}.json`, Buffer.from(JSON.stringify({ ...proof(), instanceId: uid(8) })));
        await expect(h.proofStore.readOriginalProof(SESSION)).rejects.toThrow('dashboard_authority_store_unavailable');
        await expect(h.proofStore.readOriginalProof(SESSION)).rejects.toThrow('dashboard_authority_store_unavailable');
        expect(h.proofs.download).toHaveBeenCalledTimes(2);
    });
    test('the kept proof expires after five minutes and is separate per adapter and per session', async () => {
        jest.useFakeTimers();
        const h = harness(), other = 'c'.repeat(64);
        await h.proofStore.createOriginalProof(SESSION, proof());
        await h.proofStore.readOriginalProof(SESSION);
        expect(await h.proofStore.readOriginalProof(other)).toBeNull();
        jest.advanceTimersByTime(299999);
        await h.proofStore.readOriginalProof(SESSION);
        expect(h.proofs.download).toHaveBeenCalledTimes(2);
        jest.advanceTimersByTime(2);
        await h.proofStore.readOriginalProof(SESSION);
        expect(h.proofs.download).toHaveBeenCalledTimes(3);
        const second = createDashboardAuthorityStore({ proofContainer: h.proofs, epochContainer: h.epochs, instanceId: INSTANCE });
        await second.proofStore.readOriginalProof(SESSION);
        expect(h.proofs.download).toHaveBeenCalledTimes(4);
    });
    test('the cache is bounded', async () => {
        const h = harness();
        const key = n => n.toString(16).padStart(64, '0');
        for (let n = 0; n < 513; n += 1) {
            h.proofs.records.set(`dashboard-proofs/${key(n)}.json`, Buffer.from(JSON.stringify({ ...proof(), sessionSha256: key(n) })));
            await h.proofStore.readOriginalProof(key(n));
        }
        await h.proofStore.readOriginalProof(key(512));
        expect(h.proofs.download).toHaveBeenCalledTimes(513);
        await h.proofStore.readOriginalProof(key(0));
        expect(h.proofs.download).toHaveBeenCalledTimes(514);
    });
});
describe('restore marker reuse (D-013)', () => {
    afterEach(() => jest.useRealTimers());
    const set = value => Buffer.from(JSON.stringify(value));
    test('a read marker is reused for under two seconds, then external change is observed; no write capability', async () => {
        jest.useFakeTimers();
        const h = harness();
        expect(await h.readExternalRuntimeEpoch()).toEqual({ instanceId: INSTANCE, restoreEpoch: EPOCH });
        h.epochs.records.set(`runtime-epochs/${INSTANCE}.json`, set({ instanceId: INSTANCE, restoreEpoch: uid(3) }));
        jest.advanceTimersByTime(1999);
        expect(await h.readExternalRuntimeEpoch()).toEqual({ instanceId: INSTANCE, restoreEpoch: EPOCH });
        expect(h.epochs.download).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(1);
        expect(await h.readExternalRuntimeEpoch()).toEqual({ instanceId: INSTANCE, restoreEpoch: uid(3) });
        expect(h.epochs.download).toHaveBeenCalledTimes(2);
        expect(h.epochs.upload).not.toHaveBeenCalled();
    });
    test('callers arriving together share one read', async () => {
        const h = harness();
        const values = await Promise.all([h.readExternalRuntimeEpoch(), h.readExternalRuntimeEpoch(), h.readExternalRuntimeEpoch()]);
        values.forEach(value => expect(value).toEqual({ instanceId: INSTANCE, restoreEpoch: EPOCH }));
        expect(h.epochs.download).toHaveBeenCalledTimes(1);
    });
    test('a failed or malformed read is never kept', async () => {
        const h = harness();
        h.epochs.download.mockRejectedValueOnce(new Error('private configuration detail'));
        await expect(h.readExternalRuntimeEpoch()).rejects.toThrow('dashboard_authority_store_unavailable');
        h.epochs.records.set(`runtime-epochs/${INSTANCE}.json`, set({ instanceId: INSTANCE, restoreEpoch: 'old' }));
        await expect(h.readExternalRuntimeEpoch()).rejects.toThrow('dashboard_authority_store_unavailable');
        h.epochs.records.set(`runtime-epochs/${INSTANCE}.json`, set({ instanceId: INSTANCE, restoreEpoch: EPOCH }));
        expect(await h.readExternalRuntimeEpoch()).toEqual({ instanceId: INSTANCE, restoreEpoch: EPOCH });
        expect(h.epochs.download).toHaveBeenCalledTimes(3);
    });
    test('a missing marker after the reuse window is unavailable, and adapters do not share a kept marker', async () => {
        jest.useFakeTimers();
        const h = harness();
        await h.readExternalRuntimeEpoch();
        const second = createDashboardAuthorityStore({ proofContainer: h.proofs, epochContainer: h.epochs, instanceId: INSTANCE });
        await second.readExternalRuntimeEpoch();
        expect(h.epochs.download).toHaveBeenCalledTimes(2);
        h.epochs.records.clear();
        jest.advanceTimersByTime(2000);
        await expect(h.readExternalRuntimeEpoch()).rejects.toThrow('dashboard_authority_store_unavailable');
    });
});
test.each(['ContainerNotFound', 'ResourceNotFound', undefined])('404 %s is an unavailable store, not an absent proof', async code => {
    const h = harness();
    h.proofs.download.mockRejectedValue(Object.assign(new Error('private configuration detail'), { statusCode: 404, code }));
    await expect(h.proofStore.readOriginalProof(SESSION)).rejects.toThrow('dashboard_authority_store_unavailable');
});
test.each([
    ['wrong key', SESSION, { ...proof(), sessionSha256: 'c'.repeat(64) }],
    ['wrong instance', SESSION, { ...proof(), instanceId: uid(4) }],
    ['extra field', SESSION, { ...proof(), elevated: true }],
    ['invalid key', '../escape', proof()],
    ['wrong lifetime', SESSION, { ...proof(), expiresAt: proof().issuedAt }]
])('rejects %s before writing proof', async (_, key, input) => {
    const h = harness();
    await expect(h.proofStore.createOriginalProof(key, input)).rejects.toThrow('dashboard_authority_store_unavailable');
    expect(h.proofs.upload).not.toHaveBeenCalled();
});
test.each([
    Buffer.from('x'.repeat(16385)), Buffer.from('{broken'), Buffer.from([0xff]), Buffer.from('null'),
    Buffer.from(JSON.stringify({ ...proof(), sessionSha256: 'c'.repeat(64) }))
])('rejects corrupt stored proof with sanitized error', async bytes => {
    const h = harness(); h.proofs.records.set(`dashboard-proofs/${SESSION}.json`, bytes);
    await expect(h.proofStore.readOriginalProof(SESSION)).rejects.toThrow('dashboard_authority_store_unavailable');
});
test('rejects response body longer than declared length and destroys the stream', async () => {
    const h = harness(), stream = Readable.from([Buffer.from('12345')]);
    h.proofs.download.mockResolvedValue({ contentLength: 2, readableStreamBody: stream });
    await expect(h.proofStore.readOriginalProof(SESSION)).rejects.toThrow('dashboard_authority_store_unavailable');
    expect(stream.destroyed).toBe(true);
});
test('aborts and destroys a stalled response body within the store deadline', async () => {
    jest.useFakeTimers();
    try {
        const h = harness(), stream = new Readable({ read() {} });
        h.proofs.download.mockResolvedValue({ contentLength: 10, readableStreamBody: stream });
        const rejected = expect(h.proofStore.readOriginalProof(SESSION)).rejects.toThrow('dashboard_authority_store_unavailable');
        await jest.advanceTimersByTimeAsync(5000); await rejected;
        expect(stream.destroyed).toBe(true);
    } finally { jest.useRealTimers(); }
});
test.each([{ instanceId: uid(8), restoreEpoch: EPOCH }, { instanceId: INSTANCE, restoreEpoch: EPOCH, extra: true }, { instanceId: INSTANCE, restoreEpoch: 'old' }])('rejects malformed external epoch', async input => {
    const h = harness(); h.epochs.records.set(`runtime-epochs/${INSTANCE}.json`, Buffer.from(JSON.stringify(input)));
    await expect(h.readExternalRuntimeEpoch()).rejects.toThrow('dashboard_authority_store_unavailable');
});

function environment(overrides = {}) {
    return { NODE_ENV: 'production', NOFRIES_REQUIRE_AUTH: 'true', NOFRIES_BROWSER_AUTH_MODE: 'entra_bff',
        NOFRIES_TRUSTED_AUTH_PROXY: 'false', NOFRIES_BROWSER_SESSION_STORE: 'azure',
        NOFRIES_BROWSER_AUTH_STORAGE_ACCOUNT: 'syntheticauth123', AZURE_STORAGE_ACCOUNT_NAME: 'syntheticdata123',
        NOFRIES_PUBLIC_URL: 'https://nofries.example.test', NOFRIES_ENTRA_CLIENT_SECRET: 'synthetic-secret',
        NOFRIES_SCOPE_SIGNING_SECRET: 's'.repeat(32), NOFRIES_PROSPECT_SIGNING_SECRET: 'p'.repeat(32),
        NOFRIES_ENTRA_TENANT_ID: uid(6), NOFRIES_ENTRA_CLIENT_ID: uid(7),
        NOFRIES_ALLOWED_SUBJECTS: `${uid(6)}:${uid(8)}`, NOFRIES_DASHBOARD_RUNTIME_ENABLED: 'true',
        NOFRIES_DASHBOARD_INSTANCE_ID: INSTANCE, NOFRIES_DASHBOARD_IDENTITY_POLICY_ID: 'internal-operator-policy',
        NOFRIES_DASHBOARD_IDENTITY_POLICY_REVISION: '0', NOFRIES_DASHBOARD_PROOF_CONTAINER: 'dashboard-proofs',
        NOFRIES_DASHBOARD_EPOCH_CONTAINER: 'dashboard-epochs', NOFRIES_POSTGRES_HOST: 'synthetic.postgres.database.azure.com',
        NOFRIES_POSTGRES_DATABASE: 'nofries', NOFRIES_POSTGRES_USER: 'nofries_app', ...overrides };
}
test.each([undefined, 'false', 'TRUE', '1', ' true', 'true'])('paid frameworks only enable for exact true (%p)', value => {
    const config = createProductionDashboardConfiguration(environment({ NOFRIES_PAID_FRAMEWORKS_ENABLED: value }), dependencies());
    expect(config.paidFrameworksEnabled).toBe(value === 'true' ? true : undefined);
});

function dependencies() {
    const pool = { connect: jest.fn(), end: jest.fn() }, store = require('../api/shared/browserSessionStore').MemoryBrowserSessionStore;
    const credential = { getToken: jest.fn() };
    return { pool, credential,
        ManagedIdentityCredential: jest.fn(function () { return credential; }),
        BlobServiceClient: jest.fn(function () { return { getContainerClient: jest.fn(() => container()) }; }),
        createBrowserSessionStore: jest.fn(() => new store()), createPostgresPool: jest.fn(() => pool) };
}
test.each([undefined, '', 'false'])('disabled configuration performs no provider construction', enabled => {
    const d = dependencies(); expect(createProductionDashboardConfiguration({ NOFRIES_DASHBOARD_RUNTIME_ENABLED: enabled }, d)).toBeNull();
    expect(d.ManagedIdentityCredential).not.toHaveBeenCalled();
});
test.each([
    { NOFRIES_DASHBOARD_RUNTIME_ENABLED: 'TRUE' }, { NODE_ENV: 'development' }, { NOFRIES_REQUIRE_AUTH: 'false' },
    { NOFRIES_DASHBOARD_INSTANCE_ID: 'bad' }, { NOFRIES_DASHBOARD_IDENTITY_POLICY_REVISION: '-1' },
    { NOFRIES_DASHBOARD_PROOF_CONTAINER: 'dashboard-epochs' }, { NOFRIES_DASHBOARD_EPOCH_CONTAINER: 'nofries-browser-auth' },
    { NOFRIES_POSTGRES_HOST: 'attacker.test' }, { NOFRIES_DATABASE_URL: 'postgres://private' },
    { NOFRIES_MANAGED_IDENTITY_CLIENT_ID: 'bad' }
])('invalid enabled configuration fails closed', overrides => {
    expect(() => createProductionDashboardConfiguration(environment(overrides), dependencies())).toThrow('dashboard_production_configuration_invalid');
});
test('production configuration binds managed identity, TLS pool factory and concrete genuine host', () => {
    const d = dependencies(), env = environment({ NOFRIES_MANAGED_IDENTITY_CLIENT_ID: uid(9) });
    const configuration = createProductionDashboardConfiguration(env, d);
    expect(d.ManagedIdentityCredential).toHaveBeenCalledWith({ clientId: uid(9) });
    expect(d.createPostgresPool).toHaveBeenCalledWith(expect.objectContaining({ env, credential: d.credential }));
    // #1447: no fixed cap of 5; the shared default of 10 (or NOFRIES_POSTGRES_POOL_MAX) applies.
    expect(d.createPostgresPool.mock.calls[0][0]).not.toHaveProperty('poolMax');
    expect(configuration.identityPolicy).toMatchObject({ audience: uid(7), identityTenantId: uid(6) });
    expect(configuration.newGenerationToken()).toMatch(/^[a-f0-9]{64}$/);
    expect(() => require('../server').createNoFriesApp({ dashboard: configuration })).not.toThrow();
    expect(d.pool.connect).not.toHaveBeenCalled();
});
test('provider initialization detail is never surfaced', () => {
    const d = dependencies(); d.createPostgresPool.mockImplementation(() => { throw new Error('private-secret'); });
    expect(() => createProductionDashboardConfiguration(environment(), d)).toThrow('dashboard_production_configuration_invalid');
});

function syntheticNcscPolicies() {
    return { schemaVersion: 1, policies: [{ schemaVersion: 1, tenantId: 'synthetic-a', organisationId: 'synthetic-org',
        productGrantId: 'synthetic-product', agreementRef: 'synthetic-agreement', moduleId: 'cyber_security',
        profileRef: { ...require('../api/shared/assessmentEngine/ncscAssessmentEvaluator').ACCEPTED_PROFILE_REF },
        policyId: 'synthetic-policy', policyRevision: 0,
        validFrom: '2026-09-01T00:00:00.000Z', validUntil: '2026-10-01T00:00:00.000Z',
        limit: 'assessment_runs', amount: 1 }] };
}
test.each([undefined, '', 'false'])('NCSC absent or disabled %p preserves unavailable routes', async enabled => {
    const d = dependencies();
    const env = environment();
    if (enabled !== undefined) env.NOFRIES_DASHBOARD_NCSC_ENABLED = enabled;
    const configuration = createProductionDashboardConfiguration(env, d);
    expect(configuration).not.toHaveProperty('ncsc');
    const response = await require('supertest')(require('../server').createNoFriesApp({ dashboard: configuration }))
        .get('/api/dashboard/ncsc/assessments');
    expect(response.status).toBe(404); expect(d.pool.connect).not.toHaveBeenCalled();
});
test.each([undefined, '', 'false', 'true'])('Improvement flag %p controls queue route availability without authentication or SQL', async enabled => {
    const d = dependencies(), env = environment();
    if (enabled === undefined) delete env.NOFRIES_DASHBOARD_IMPROVEMENT_ENABLED;
    else env.NOFRIES_DASHBOARD_IMPROVEMENT_ENABLED = enabled;
    const configuration = createProductionDashboardConfiguration(env, d);
    if (enabled === 'true') expect(configuration.improvementEnabled).toBe(true);
    else expect(configuration).not.toHaveProperty('improvementEnabled');
    const response = await require('supertest')(require('../server').createNoFriesApp({ dashboard: configuration }))
        .get('/api/dashboard/work-queue');
    expect(response.status).toBe(enabled === 'true' ? 401 : 404);
    expect(response.body.code).toBe(enabled === 'true' ? 'dashboard_authentication_required' : 'dashboard_not_found');
    expect(response.body).not.toHaveProperty('workQueueAvailable');
    expect(d.pool.connect).not.toHaveBeenCalled();
});

test.each([undefined, '', 'false', 'TRUE', '1', ' true ', 'true'])('contact request flag %p enables the route only for exactly true, before body, authentication or SQL', async enabled => {
    const d = dependencies(), env = environment();
    if (enabled === undefined) delete env.NOFRIES_CONTACT_REQUESTS_ENABLED;
    else env.NOFRIES_CONTACT_REQUESTS_ENABLED = enabled;
    const configuration = createProductionDashboardConfiguration(env, d);
    if (enabled === 'true') expect(configuration.contactRequestsEnabled).toBe(true);
    else expect(configuration).not.toHaveProperty('contactRequestsEnabled');
    const response = await require('supertest')(require('../server').createNoFriesApp({ dashboard: configuration }))
        .post('/api/dashboard/contact-requests').set('Content-Type', 'text/plain').send('not json');
    // Off: an unknown route, decided before the body is read. On: the media type is refused before sign-in is checked.
    expect([response.status, response.body.code]).toEqual(enabled === 'true' ? [415, 'dashboard_unsupported_media_type'] : [404, 'dashboard_not_found']);
    expect(d.pool.connect).not.toHaveBeenCalled();
});
test.each([
    ['true', undefined, false], ['true', 'TRUE', false], ['true', ' true ', false], ['true', '1', false],
    ['true', 'true', true], [undefined, 'true', false], ['false', 'true', false]
])('contact request email is wired only when the route (%p) and its own flag (%p) are exactly true', async (route, email, wired) => {
    const d = dependencies(), env = environment();
    if (route === undefined) delete env.NOFRIES_CONTACT_REQUESTS_ENABLED; else env.NOFRIES_CONTACT_REQUESTS_ENABLED = route;
    if (email === undefined) delete env.NOFRIES_CONTACT_REQUEST_EMAIL_ENABLED; else env.NOFRIES_CONTACT_REQUEST_EMAIL_ENABLED = email;
    const notify = jest.fn();
    d.createContactRequestNotifier = jest.fn(() => notify);
    const configuration = createProductionDashboardConfiguration(env, d);
    if (wired) {
        expect(configuration.contactRequestEmail).toBe(notify);
        expect(d.createContactRequestNotifier).toHaveBeenCalledWith({ env });
    } else {
        expect(configuration).not.toHaveProperty('contactRequestEmail');
        expect(d.createContactRequestNotifier).not.toHaveBeenCalled();
    }
    // The genuine host accepts the wiring; constructing it sends nothing.
    expect(() => require('../server').createNoFriesApp({ dashboard: configuration })).not.toThrow();
    expect(notify).not.toHaveBeenCalled();
    expect(d.pool.connect).not.toHaveBeenCalled();
});
test('the host refuses a contact request notifier without the route, or one that is not a plain function', () => {
    const d = dependencies();
    const base = createProductionDashboardConfiguration(environment(), d);
    expect(() => require('../server').createNoFriesApp({ dashboard: { ...base, contactRequestEmail: () => {} } }))
        .toThrow('No Fries could not complete sign-in.');
    const routed = createProductionDashboardConfiguration(environment({ NOFRIES_CONTACT_REQUESTS_ENABLED: 'true' }), d);
    for (const value of ['send', null, new Proxy(() => {}, {})]) {
        expect(() => require('../server').createNoFriesApp({ dashboard: { ...routed, contactRequestEmail: value } }))
            .toThrow('No Fries could not complete sign-in.');
    }
});
test.each(['TRUE', '1', true, ' true '])('invalid NCSC flag %p fails before provider construction', enabled => {
    const d = dependencies();
    expect(() => createProductionDashboardConfiguration(environment({ NOFRIES_DASHBOARD_NCSC_ENABLED: enabled }), d))
        .toThrow('dashboard_production_configuration_invalid');
    expect(d.ManagedIdentityCredential).not.toHaveBeenCalled();
});
test('an explicitly undefined environment property remains rejected by the genuine host', () => {
    const d = dependencies();
    const configuration = createProductionDashboardConfiguration(environment({ NOFRIES_DASHBOARD_NCSC_ENABLED: undefined }), d);
    expect(() => require('../server').createNoFriesApp({ dashboard: configuration })).toThrow('No Fries could not complete sign-in.');
    expect(d.pool.connect).not.toHaveBeenCalled();
});
test('NCSC opt-in with empty packaged policies registers authenticated draft routes but denies submission', async () => {
    const d = dependencies();
    const configuration = createProductionDashboardConfiguration(environment({ NOFRIES_DASHBOARD_NCSC_ENABLED: 'true' }), d);
    const response = await require('supertest')(require('../server').createNoFriesApp({ dashboard: configuration }))
        .get('/api/dashboard/ncsc/assessments');
    expect(response.status).toBe(401);
    expect(response.body.code).toBe('dashboard_authentication_required');
    expect(d.pool.connect).not.toHaveBeenCalled();
    expect(() => configuration.ncsc.resolveSubmissionQuota({
        tenantId: 'synthetic-a', organisationId: 'synthetic-org', assessmentId: 'synthetic-assessment',
        actorSubjectKey: `${uid(6)}:${uid(8)}`, moduleId: 'cyber_security',
        profileRef: { ...require('../api/shared/assessmentEngine/ncscAssessmentEvaluator').ACCEPTED_PROFILE_REF },
        productGrantId: 'synthetic-product', agreementRef: 'synthetic-agreement',
        expectedRevision: 1, submissionRevision: 2, at: '2026-09-16T00:00:00.000Z'
    })).toThrow('ncsc_submission_policy_unavailable');
});
test('reviewed policies wire genuine NCSC HTTP routes while retaining authentication', async () => {
    const d = dependencies(); d.ncscPolicies = syntheticNcscPolicies();
    const configuration = createProductionDashboardConfiguration(environment({ NOFRIES_DASHBOARD_NCSC_ENABLED: 'true' }), d);
    expect(typeof configuration.ncsc.resolveSubmissionQuota).toBe('function');
    const response = await require('supertest')(require('../server').createNoFriesApp({ dashboard: configuration }))
        .get('/api/dashboard/ncsc/assessments');
    expect(response.status).toBe(401);
    expect(response.body.code).toBe('dashboard_authentication_required');
    expect(d.pool.connect).not.toHaveBeenCalled();
});

test('customer production NCSC reads the existing separate authority container without granting any write capability', async () => {
    const d = dependencies(), authority = container();
    d.BlobServiceClient.mockImplementation(function (url) {
        return { getContainerClient: jest.fn(name => url.includes('syntheticdata123') && name === 'customer-authority' ? authority : container()) };
    });
    const configuration = createProductionDashboardConfiguration(environment({ NOFRIES_DASHBOARD_NCSC_ENABLED: 'true',
        NOFRIES_CUSTOMER_SIGNUP_ENABLED: 'true', NOFRIES_CUSTOMER_AUTHORITY_CONTAINER: 'customer-authority' }), d);
    const input = { tenantId: 'synthetic-a', organisationId: 'synthetic-org', assessmentId: 'synthetic-assessment',
        actorSubjectKey: `${uid(6)}:${uid(8)}`, moduleId: 'cyber_security',
        profileRef: { ...require('../api/shared/assessmentEngine/ncscAssessmentEvaluator').ACCEPTED_PROFILE_REF },
        productGrantId: 'synthetic-product', agreementRef: 'synthetic-agreement',
        expectedRevision: 1, submissionRevision: 2, at: '2026-09-28T00:00:00.000Z' };
    await expect(configuration.ncsc.resolveSubmissionQuota(input)).rejects.toMatchObject({ code: 'ncsc_submission_unavailable' });
    expect(authority.download).toHaveBeenCalledTimes(1); expect(authority.upload).not.toHaveBeenCalled();
    expect(d.pool.connect).not.toHaveBeenCalled();
});

test.each([undefined, '', 'false', 'TRUE', '1', ' true ', 'true'])('organisation profile flag %p enables the route only for exactly true (#608)', async enabled => {
    const d = dependencies(), env = environment();
    if (enabled === undefined) delete env.NOFRIES_ORGANISATION_PROFILE_ENABLED;
    else env.NOFRIES_ORGANISATION_PROFILE_ENABLED = enabled;
    const configuration = createProductionDashboardConfiguration(env, d);
    if (enabled === 'true') expect(configuration.organisationProfileEnabled).toBe(true);
    else expect(configuration).not.toHaveProperty('organisationProfileEnabled');
    const response = await require('supertest')(require('../server').createNoFriesApp({ dashboard: configuration }))
        .get('/api/dashboard/organisation-profile');
    // Off: an unknown route. On: sign-in is required before any SQL.
    expect(response.body.code).toBe(enabled === 'true' ? 'dashboard_authentication_required' : 'dashboard_not_found');
    expect(d.pool.connect).not.toHaveBeenCalled();
});

test.each([undefined, '', 'false', 'TRUE', '1', ' true ', 'true'])('consultant assignments flag %p is passed through only for exactly true (#765 B)', async enabled => {
    const d = dependencies(), env = environment();
    if (enabled === undefined) delete env.NOFRIES_CONSULTANT_ASSIGNMENTS_ENABLED;
    else env.NOFRIES_CONSULTANT_ASSIGNMENTS_ENABLED = enabled;
    const configuration = createProductionDashboardConfiguration(env, d);
    if (enabled === 'true') expect(configuration.consultantAssignmentsEnabled).toBe(true);
    else expect(configuration).not.toHaveProperty('consultantAssignmentsEnabled');
    // The host accepts the composed flag; nothing reaches SQL before sign-in.
    const response = await require('supertest')(require('../server').createNoFriesApp({ dashboard: configuration }))
        .get('/api/dashboard/organisations');
    expect(response.body.code).toBe('dashboard_authentication_required');
    expect(d.pool.connect).not.toHaveBeenCalled();
    // Anything but exactly true is refused by the host rather than ignored.
    expect(() => require('../server').createNoFriesApp({ dashboard: { ...configuration, consultantAssignmentsEnabled: 'true' } })).toThrow();
});

test.each([undefined, '', 'false', 'TRUE', '1', ' true ', 'true'])('activity log flag %p is passed through only for exactly true (#734 B)', async enabled => {
    const d = dependencies(), env = environment();
    if (enabled === undefined) delete env.NOFRIES_ACTIVITY_LOG_ENABLED;
    else env.NOFRIES_ACTIVITY_LOG_ENABLED = enabled;
    const configuration = createProductionDashboardConfiguration(env, d);
    if (enabled === 'true') expect(configuration.activityLogEnabled).toBe(true);
    else expect(configuration).not.toHaveProperty('activityLogEnabled');
    // The host accepts the composed flag; nothing reaches SQL before sign-in.
    const response = await require('supertest')(require('../server').createNoFriesApp({ dashboard: configuration }))
        .get('/api/dashboard/organisations');
    expect(response.body.code).toBe('dashboard_authentication_required');
    expect(d.pool.connect).not.toHaveBeenCalled();
    // Anything but exactly true is refused by the host rather than ignored.
    expect(() => require('../server').createNoFriesApp({ dashboard: { ...configuration, activityLogEnabled: 'true' } })).toThrow();
});

test.each([undefined, '', 'false', 'TRUE', '1', ' true ', 'true'])('assessment report flag %p is passed through only for exactly true (#1041)', async enabled => {
    const d = dependencies(), env = environment();
    if (enabled === undefined) delete env.NOFRIES_ASSESSMENT_REPORT_DOWNLOAD_ENABLED;
    else env.NOFRIES_ASSESSMENT_REPORT_DOWNLOAD_ENABLED = enabled;
    const configuration = createProductionDashboardConfiguration(env, d);
    if (enabled === 'true') expect(configuration.assessmentReportEnabled).toBe(true);
    else expect(configuration).not.toHaveProperty('assessmentReportEnabled');
    const response = await require('supertest')(require('../server').createNoFriesApp({ dashboard: configuration }))
        .get('/api/dashboard/organisations');
    expect(response.body.code).toBe('dashboard_authentication_required');
    expect(d.pool.connect).not.toHaveBeenCalled();
});

test.each([undefined, '', 'false', 'TRUE', '1', ' true ', 'true'])('more tools pages flag %p is passed through only for exactly true (#1084)', async enabled => {
    const d = dependencies(), env = environment();
    if (enabled === undefined) delete env.NOFRIES_MORE_TOOLS_PAGES_ENABLED;
    else env.NOFRIES_MORE_TOOLS_PAGES_ENABLED = enabled;
    const configuration = createProductionDashboardConfiguration(env, d);
    if (enabled === 'true') expect(configuration.moreToolsPagesEnabled).toBe(true);
    else expect(configuration).not.toHaveProperty('moreToolsPagesEnabled');
    const response = await require('supertest')(require('../server').createNoFriesApp({ dashboard: configuration }))
        .get('/api/dashboard/organisations');
    expect(response.body.code).toBe('dashboard_authentication_required');
    expect(d.pool.connect).not.toHaveBeenCalled();
});

test.each([
    ['NOFRIES_AI_GOVERNANCE_ENABLED', 'aiGovernanceEnabled'], ['NOFRIES_IT_OPTIMISATION_ENABLED', 'itOptimisationEnabled']
])('%s is passed through only for exactly true (#1082, #1083)', async (name, key) => {
    for (const enabled of [undefined, '', 'false', 'TRUE', '1', ' true ', 'true']) {
        const d = dependencies(), env = environment();
        if (enabled === undefined) delete env[name];
        else env[name] = enabled;
        const configuration = createProductionDashboardConfiguration(env, d);
        if (enabled === 'true') expect(configuration[key]).toBe(true);
        else expect(configuration).not.toHaveProperty(key);
        const response = await require('supertest')(require('../server').createNoFriesApp({ dashboard: configuration }))
            .get('/api/dashboard/organisations');
        expect(response.body.code).toBe('dashboard_authentication_required');
        expect(d.pool.connect).not.toHaveBeenCalled();
    }
});
