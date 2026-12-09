'use strict';

const { tuples } = require('../../api/shared/appLifecycle/paidFrameworkDecisions');

// #1438: Google Workspace 2-Step Verification counts through the signed-in dashboard route.
module.exports = function register({ httpSetup, httpJson, getOwnerPool, nextId, generationHeader }) {
    const path = 'evidence/google-workspace';
    const ENV = { NOFRIES_GOOGLE_CLIENT_ID: '123456789012-abcdefghijklmnop.apps.googleusercontent.com',
        NOFRIES_GOOGLE_CLIENT_SECRET: 'synthetic-client-secret-value', NOFRIES_PUBLIC_URL: 'https://nofries.example' };
    const SCOPE = 'https://www.googleapis.com/auth/admin.reports.usage.readonly';
    const reads = async () => (await getOwnerPool().query(`SELECT users_total, mfa_registered, mfa_capable, mfa_enforced
        FROM nofries.dashboard_mfa_registration_reads WHERE source='google_workspace'`)).rows;
    let saved, fetchSpy, revoked;

    function install() {
        saved = Object.fromEntries(Object.keys(ENV).map(key => [key, process.env[key]]));
        Object.assign(process.env, ENV);
        revoked = 0;
        const original = globalThis.fetch;
        const json = body => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
        fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
            const href = String(url);
            if (href === 'https://oauth2.googleapis.com/token') return json({ access_token: 'ya29.synthetic', scope: SCOPE, token_type: 'Bearer' });
            if (href === 'https://oauth2.googleapis.com/revoke') { revoked += 1; return json({}); }
            if (href.startsWith('https://admin.googleapis.com/admin/reports/v1/usage/dates/')) {
                const date = new URL(href).pathname.split('/').pop();
                return json({ usageReports: [{ date, entity: { type: 'CUSTOMER' }, parameters: [['num_users', '5'], ['num_users_2sv_enrolled', '4'],
                    ['num_users_2sv_enforced', '2'], ['num_users_2sv_protected', '3']].map(([name, intValue]) => ({ name: 'accounts:' + name, intValue })) }] });
            }
            return original(url, init);
        });
    }
    function restore() {
        fetchSpy.mockRestore();
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
    }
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
        h.google = (body, operationId = nextId()) => h.post(path, { operationId, ...body }).set(generationHeader, h.generation);
        return h;
    }

    describe('HTTP Google Workspace 2-Step Verification', () => {
        beforeEach(install);
        afterEach(restore);

        test('without the Google client settings the check is not available and Google is never called', async () => {
            const h = await setup();
            delete process.env.NOFRIES_GOOGLE_CLIENT_SECRET;
            const status = await h.google({ action: 'status' }); httpJson(status, 200);
            expect(status.body).toEqual({ state: 'not_available' });
            httpJson(await h.google({ action: 'start' }), 503, 'evidence_unavailable');
            expect(fetchSpy.mock.calls.filter(([url]) => String(url).includes('googleapis'))).toEqual([]);
        });

        test('one sign-in reads the counts, revokes the token and saves the reviewed reading once', async () => {
            const h = await setup();
            expect((await h.google({ action: 'status' })).body).toEqual({ state: 'ready', latest: null });
            const start = await h.google({ action: 'start' }); httpJson(start, 200);
            const state = new URL(start.body.url).searchParams.get('state');
            const operationId = nextId();
            const review = await h.google({ action: 'review', state, code: '4/0Synthetic-authorisation-code' }, operationId); httpJson(review, 200);
            expect(review.body).toMatchObject({ state: 'review', reading: { usersTotal: 5, mfaRegistered: 4, mfaCapable: 3, mfaEnforced: 2 } });
            expect(revoked).toBe(1);
            expect(await reads()).toEqual([]);
            httpJson(await h.google({ action: 'confirm', confirmed: true, review: review.body.review }), 409, 'evidence_import_conflict');
            const done = await h.google({ action: 'confirm', confirmed: true, review: review.body.review }, operationId); httpJson(done, 200);
            expect(await reads()).toEqual([{ users_total: 5, mfa_registered: 4, mfa_capable: 3, mfa_enforced: 2 }]);
            expect((await h.google({ action: 'status' })).body).toEqual({ state: 'ready', latest: done.body.latest });
        });

        test('a viewer cannot start, review or read the status', async () => {
            const h = await setup({ role: 'viewer' });
            for (const action of ['status', 'start']) expect((await h.google({ action })).status).toBe(403);
            expect(await reads()).toEqual([]);
        });
    });
};
