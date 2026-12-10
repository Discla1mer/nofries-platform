'use strict';

const { tuples } = require('../../api/shared/appLifecycle/paidFrameworkDecisions');

// #1279: prepare and confirm a private Health supplier proof request through the signed-in route.
module.exports = function register({ httpSetup, httpJson, getOwnerPool, generationHeader }) {
    const unknown = { result: 'unknown' }, blank = { identity: unknown, data: unknown, sharing: unknown, visibility: unknown, recovery: unknown };
    const payload = { vendor: 'Harbour Example', product: 'Practice Cloud', plan: 'Clinic', instance: 'Main clinic',
        intendedUse: 'Fictional bookings', decision: 'needs_review', layers: { vendor: blank, settings: blank, outside: blank } };
    const documents = async () => (await getOwnerPool().query(
        'SELECT kind, mfa, backup, restore, offshore FROM nofries.dashboard_health_documents ORDER BY approved_at')).rows;

    async function setup({ role = 'editor', flags = {} } = {}) {
        const h = await httpSetup({ customerProvider: true, customerAccountType: 'company', paidFrameworksEnabled: true,
            prepareCanonical(initial) {
                initial.membershipState = { ...initial.membershipState,
                    invitations: initial.membershipState.invitations.map(row => ({ ...row, roles: [role] })),
                    memberships: initial.membershipState.memberships.map(row => ({ ...row, roles: [role] })) };
                initial.entitlementState.grants[0].modules = ['cyber_security', 'evidence', 'overview'];
                initial.entitlementState.grants[0].frameworks = tuples;
                initial.flags = { ...initial.flags, enabled: { ...initial.flags.enabled, cyber_security: true, evidence: true, ...flags }, frameworks: tuples };
            } });
        // The health supplier edition takes effect on 9 December 2026.
        // The database stamps sign-ins and rows from its real clock, so the fixture clock must stay a little
        // ahead of it (this test passed at 00:28Z and failed after 01:00Z when it was a fixed time).
        h.state.now = new Date(Math.max(Date.parse('2026-12-10T01:00:00.000Z'), Date.now() + 5 * 60 * 1000)).toISOString();
        // Sign in again at that time: the setup sign-in session belongs to the earlier fixture clock.
        await h.login();
        await h.initialize();
        h.generation = (await h.get('session')).body.generation;
        h.call = (path, body) => h.post(path, body).set(generationHeader, h.generation);
        h.request = body => h.call('health/proof-packs', body);
        return h;
    }
    async function prepared(h) {
        const supplier = await h.call('tools/supplier-review', { action: 'add', kind: 'supplier_review', payload }); httpJson(supplier, 200);
        const requirement = await h.call('tools/own-requirements', { action: 'import', source: 'Health NZ letter', owner: '',
            names: ['Ask our practice software supplier for security evidence'], expectedCount: 0 }); httpJson(requirement, 200);
        const requirementId = requirement.body.requirements[0].requirementId;
        httpJson(await h.call('obligations', { action: 'link', id: 'nz.health.supplier-proof-review', version: '1', requirementId }), 200);
        httpJson(await h.call('obligations', { action: 'scope', profile: { sector: 'health', activities: ['supplier-management'] }, expectedRevision: null }), 200);
        return { serviceId: supplier.body.records[0].recordId, requirementId, id: 'nz.health.supplier-proof-review', version: '1', topics: ['restore', 'mfa', 'backups'] };
    }

    describe('HTTP Health supplier requests', () => {
        test('preparing shows the fixed questions and stores nothing; confirming stores the requested markers once', async () => {
            const h = await setup({ flags: { health_proof_pack: false } });
            const selection = await prepared(h);
            const draft = await h.request({ action: 'prepareRequest', ...selection }); httpJson(draft, 200);
            expect(draft.body.request.draft.questions).toHaveLength(3);
            expect(draft.body.request.draft.questions[0]).toMatch(/multi-factor/);
            expect(draft.body.request.source.citation.label).toMatch(/HISO 10029/);
            expect(JSON.stringify(draft.body)).not.toContain(payload.vendor);
            expect(await documents()).toEqual([]);
            const confirm = { action: 'confirmRequest', ...selection, confirmed: true, review: draft.body.request.review };
            const done = await h.request(confirm); httpJson(done, 200);
            expect(done.body.receipt).toEqual({ documentId: draft.body.request.review.documentId });
            expect(await documents()).toEqual([{ kind: 'request', mfa: 'requested', backup: 'requested', restore: 'requested', offshore: null }]);
            httpJson(await h.request(confirm), 200);
            expect(await documents()).toHaveLength(1);
        });

        test('a changed selection or tampered review saves nothing', async () => {
            const h = await setup();
            const selection = await prepared(h);
            const draft = await h.request({ action: 'prepareRequest', ...selection }); httpJson(draft, 200);
            httpJson(await h.request({ action: 'confirmRequest', ...selection, topics: ['mfa'], confirmed: true, review: draft.body.request.review }), 409, 'health_supplier_review_changed');
            httpJson(await h.request({ action: 'prepareRequest', ...selection, topics: ['payroll'] }), 400, 'health_supplier_selection_invalid');
            expect(await documents()).toEqual([]);
        });

        test('a viewer cannot prepare a request, and the request switch turns requests off', async () => {
            const selection = { serviceId: '11111111-1111-4111-8111-111111111111', requirementId: '11111111-1111-4111-8111-111111111112',
                id: 'nz.health.supplier-proof-review', version: '1', topics: ['mfa'] };
            const viewer = await setup({ role: 'viewer' });
            httpJson(await viewer.request({ action: 'prepareRequest', ...selection }), 403, 'health_proof_denied');
            const off = await setup({ flags: { health_supplier_request: false } });
            httpJson(await off.request({ action: 'prepareRequest', ...selection }), 403, 'health_proof_denied');
            expect(await documents()).toEqual([]);
        });
    });
};
