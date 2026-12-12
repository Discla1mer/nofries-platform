'use strict';

const { tuples } = require('../../api/shared/appLifecycle/paidFrameworkDecisions');

// #1287: the Microsoft 365 connect steps through the signed-in dashboard route.
module.exports = function register({ httpSetup, httpJson, getOwnerPool, nextId, generationHeader }) {
    const path = 'evidence/microsoft-365';
    const CLIENT = '11111111-2222-4333-8444-555555555555', DIRECTORY = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const ENV = { NOFRIES_M365_CLIENT_ID: CLIENT, NOFRIES_M365_CLIENT_SECRET: 'synthetic-client-secret-value',
        NOFRIES_PUBLIC_URL: 'https://nofries.example', NOFRIES_M365_CHECKS_ENABLED: 'false' };
    const jwt = claims => ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.');
    const stored = async () => (await getOwnerPool().query('SELECT revision, status, directory_id FROM nofries.dashboard_m365_connections ORDER BY revision')).rows;
    const audits = async () => (await getOwnerPool().query("SELECT payload FROM nofries.dashboard_runtime_audit WHERE payload->>'action'='evidence.link'")).rows;
    let saved, fetchSpy, signInTenant, graphUsers;
    const reads = async () => (await getOwnerPool().query('SELECT users_total, mfa_registered, mfa_capable, source FROM nofries.dashboard_mfa_registration_reads')).rows;

    function install() {
        saved = Object.fromEntries(Object.keys(ENV).map(key => [key, process.env[key]]));
        Object.assign(process.env, ENV);
        signInTenant = DIRECTORY;
        const original = globalThis.fetch;
        graphUsers = [{ id: 'u1', userType: 'member', isMfaRegistered: true, isMfaCapable: true },
            { id: 'u2', userType: 'member', isMfaRegistered: false, isMfaCapable: false },
            { id: 'g1', userType: 'guest', isMfaRegistered: false, isMfaCapable: false }];
        fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
            if (String(url).startsWith('https://graph.microsoft.com/')) {
                return new Response(JSON.stringify({ value: graphUsers }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            if (!String(url).startsWith('https://login.microsoftonline.com/')) return original(url, init);
            const form = new URLSearchParams(init.body);
            const body = form.get('grant_type') === 'authorization_code'
                ? { id_token: jwt({ aud: CLIENT, tid: signInTenant, nonce: pending.nonce, iss: `https://login.microsoftonline.com/${signInTenant}/v2.0` }) }
                : { access_token: jwt({ tid: DIRECTORY, appid: CLIENT, roles: ['AuditLog.Read.All'] }) };
            return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
        });
    }
    function restore() {
        fetchSpy.mockRestore();
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
    }
    const pending = {};

    async function setup({ role = 'editor' } = {}) {
        const h = await httpSetup({ customerProvider: true, customerAccountType: 'company', paidFrameworksEnabled: true,
            prepareCanonical(initial) {
                initial.membershipState = { ...initial.membershipState,
                    invitations: initial.membershipState.invitations.map(row => ({ ...row, roles: [role] })),
                    memberships: initial.membershipState.memberships.map(row => ({ ...row, roles: [role] })) };
                initial.entitlementState.grants[0].modules = ['cyber_security', 'evidence', 'overview'];
                initial.entitlementState.grants[0].frameworks = tuples;
                initial.flags = { ...initial.flags, enabled: { ...initial.flags.enabled, cyber_security: true, evidence: true }, frameworks: tuples };
            } });
        await h.initialize();
        h.generation = (await h.get('session')).body.generation;
        h.m365 = body => h.post(path, { operationId: nextId(), ...body }).set(generationHeader, h.generation);
        return h;
    }
    async function signIn(h) {
        const start = await h.m365({ action: 'start' }); httpJson(start, 200);
        const consentState = new URL(start.body.url).searchParams.get('state');
        const verify = await h.m365({ action: 'verify', state: consentState, directoryId: DIRECTORY }); httpJson(verify, 200);
        const url = new URL(verify.body.url);
        pending.nonce = url.searchParams.get('nonce');
        return url.searchParams.get('state');
    }

    describe('HTTP Microsoft 365 connection', () => {
        // Scoped to these tests: the journey's other tests keep the real fetch and environment.
        beforeEach(install);
        afterEach(restore);

        test('without app settings the connection is not available and nothing is called', async () => {
            const h = await setup();
            delete process.env.NOFRIES_M365_CLIENT_SECRET;
            const status = await h.m365({ action: 'status' }); httpJson(status, 200);
            expect(status.body).toEqual({ state: 'not_available' });
            httpJson(await h.m365({ action: 'start' }), 503, 'evidence_unavailable');
            expect(fetchSpy.mock.calls.filter(([url]) => String(url).includes('microsoftonline'))).toEqual([]);
        });

        test('consent and sign-in connect the proven directory; disconnect ends it', async () => {
            const h = await setup();
            expect((await h.m365({ action: 'status' })).body).toEqual({ state: 'not_connected' });
            const state = await signIn(h);
            const connected = await h.m365({ action: 'connect', state, code: 'c'.repeat(40) }); httpJson(connected, 200);
            expect(connected.body).toEqual({ state: 'connected' });
            expect(await stored()).toEqual([{ revision: 1, status: 'connected', directory_id: DIRECTORY }]);
            expect(await audits()).toHaveLength(1);
            expect(JSON.stringify(await audits())).not.toContain(DIRECTORY);
            expect((await h.m365({ action: 'status' })).body).toEqual({ state: 'connected', latest: null });

            const review = await h.m365({ action: 'review' }); httpJson(review, 200);
            expect(review.body).toMatchObject({ state: 'review', reading: { usersTotal: 2, mfaRegistered: 1, mfaCapable: 1 }, latest: null });
            const confirm = body => h.post(path, { action: 'confirm', confirmed: true, operationId: review.body.operationId, ...body }).set(generationHeader, h.generation);
            graphUsers = [...graphUsers, { id: 'u3', userType: 'member', isMfaRegistered: true, isMfaCapable: true }];
            httpJson(await confirm({ reviewDigest: review.body.reviewDigest }), 409, 'evidence_import_conflict');
            graphUsers = graphUsers.slice(0, 3);
            const done = await confirm({ reviewDigest: review.body.reviewDigest }); httpJson(done, 200);
            expect(done.body).toMatchObject({ state: 'confirmed', latest: { usersTotal: 2, mfaRegistered: 1, mfaCapable: 1 } });
            expect(await reads()).toEqual([{ users_total: 2, mfa_registered: 1, mfa_capable: 1, source: 'microsoft_graph' }]);
            expect(await audits()).toHaveLength(2);
            expect((await h.m365({ action: 'status' })).body).toEqual({ state: 'connected', latest: done.body.latest });
            httpJson(await h.m365({ action: 'disconnect' }), 200);
            expect(await stored()).toEqual([{ revision: 1, status: 'connected', directory_id: DIRECTORY }, { revision: 2, status: 'disconnected', directory_id: null }]);
        });

        test('extra checks use only the bound organisation and never create evidence or change the connection', async () => {
            const h = await setup();
            httpJson(await h.m365({ action: 'connect', state: await signIn(h), code: 'c'.repeat(40) }), 200);
            fetchSpy.mockClear();
            expect((await h.m365({ action: 'checks' })).body).toEqual({ state: 'not_available' });
            expect(fetchSpy).not.toHaveBeenCalled();
            process.env.NOFRIES_M365_CHECKS_ENABLED = 'true';
            expect((await h.m365({ action: 'status' })).body).toEqual({ state: 'connected', latest: null, checksAvailable: true });
            expect(fetchSpy).not.toHaveBeenCalled();
            fetchSpy.mockImplementation(async url => {
                if (url === 'https://login.microsoftonline.com/' + DIRECTORY + '/oauth2/v2.0/token') return Response.json({ access_token: 'fixture' });
                if (new URL(url).pathname === '/v1.0/users') return Response.json({ value: [{ id: 'guest', userType: 'Guest', accountEnabled: true }] });
                return Response.json({}, { status: 403 });
            });
            const operationId = nextId();
            const result = await h.m365({ action: 'checks', operationId }); httpJson(result, 200);
            expect(result.body).toEqual({ state: 'checks', operationId, reading: { observedAt: h.state.now,
                expiresAt: new Date(Date.parse(h.state.now) + 7 * 86400000).toISOString(), defaults: null, adminMfa: null,
                adminCapable: null, legacy: null, guests: { matched: 1, total: 1 }, inactive: null, encryption: null, compliance: null } });
            expect(await reads()).toEqual([]);
            expect(await audits()).toHaveLength(1);
            expect(await stored()).toHaveLength(1);
            httpJson(await h.m365({ action: 'disconnect' }), 200);
            fetchSpy.mockClear();
            expect((await h.m365({ action: 'checks' })).body).toEqual({ state: 'not_connected' });
            expect(fetchSpy).not.toHaveBeenCalled();
        });

        test('a sign-in from another directory or a tampered state saves nothing', async () => {
            const h = await setup();
            const state = await signIn(h);
            signInTenant = 'ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeee';
            httpJson(await h.m365({ action: 'connect', state, code: 'c'.repeat(40) }), 409, 'evidence_import_conflict');
            signInTenant = DIRECTORY;
            httpJson(await h.m365({ action: 'connect', state: state.slice(0, -2) + 'AA', code: 'c'.repeat(40) }), 409, 'evidence_import_conflict');
            expect(await stored()).toEqual([]);
            expect(await audits()).toEqual([]);
        });

        test('a viewer cannot start or connect', async () => {
            const h = await setup({ role: 'viewer' });
            process.env.NOFRIES_M365_CHECKS_ENABLED = 'true';
            for (const action of ['status', 'start', 'review', 'checks']) expect((await h.m365({ action })).status).toBe(403);
            expect(fetchSpy).not.toHaveBeenCalled();
            expect(await stored()).toEqual([]);
        });
    });
};
