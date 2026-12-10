'use strict';

const { tuples } = require('../../api/shared/appLifecycle/paidFrameworkDecisions');

// #1273: preview, confirm and read a Health proof pack through the signed-in route.
module.exports = function register({ httpSetup, httpJson, getOwnerPool, generationHeader }) {
    const seen = (result, reviewedOn = '2026-01-01', reviewDue = '2099-01-01') => ({ result, basis: 'supplier_statement', reviewedOn, reviewDue });
    const settings = (result, reviewedOn = '2026-01-01', reviewDue = '2099-01-01') => ({ result, basis: 'reviewed_settings', reviewedOn, reviewDue });
    const unknown = { result: 'unknown' };
    const payload = { vendor: 'Harbour Example', product: 'Practice Cloud', plan: 'Clinic', instance: 'Main clinic',
        intendedUse: 'Fictional bookings', decision: 'approved_with_restrictions', layers: {
            vendor: { identity: seen('pass'), data: unknown, sharing: unknown, visibility: seen('pass'), recovery: seen('pass') },
            settings: { identity: settings('pass'), data: unknown, sharing: unknown, visibility: unknown, recovery: settings('fail') },
            outside: { identity: unknown, data: unknown, sharing: unknown, visibility: unknown, recovery: unknown } } };
    const documents = async () => (await getOwnerPool().query(
        'SELECT kind, lifetime_days, mfa, logging, restore, offshore FROM nofries.dashboard_health_documents ORDER BY approved_at')).rows;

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
        h.pack = body => h.call('health/proof-packs', body);
        return h;
    }
    // The supplier, a requirement linked to the health supplier edition, and a scope where it applies.
    async function prepared(h) {
        const supplier = await h.call('tools/supplier-review', { action: 'add', kind: 'supplier_review', payload }); httpJson(supplier, 200);
        const serviceId = supplier.body.records[0].recordId;
        const requirement = await h.call('tools/own-requirements', { action: 'import', source: 'Health NZ letter', owner: '',
            names: ['Review evidence from our practice software supplier'], expectedCount: 0 }); httpJson(requirement, 200);
        const requirementId = requirement.body.requirements[0].requirementId;
        httpJson(await h.call('obligations', { action: 'link', id: 'nz.health.supplier-proof-review', version: '1', requirementId }), 200);
        httpJson(await h.call('obligations', { action: 'scope', profile: { sector: 'health', activities: ['supplier-management'] }, expectedRevision: null }), 200);
        return { serviceId, requirementId, id: 'nz.health.supplier-proof-review', version: '1', days: 7, topics: ['mfa', 'logging', 'restore', 'offshore'] };
    }

    describe('HTTP Health proof packs', () => {
        test('a preview shows statuses from the supplier review; confirming stores exactly that pack', async () => {
            const h = await setup();
            const selection = await prepared(h);
            const preview = await h.pack({ action: 'prepare', ...selection }); httpJson(preview, 200);
            expect(preview.body.preview.items).toEqual([{ topic: 'Multi-factor authentication', status: 'Evidence reviewed' },
                { topic: 'Activity logging', status: 'Evidence reviewed' }, { topic: 'Restore test', status: 'Follow-up needed' },
                { topic: 'Offshore support', status: 'Evidence not reviewed' }]);
            expect(await documents()).toEqual([]);
            const confirm = { action: 'confirm', ...selection, confirmed: true, review: preview.body.preview.review };
            const done = await h.pack(confirm); httpJson(done, 200);
            expect(done.body.receipt.documentId).toBe(preview.body.preview.review.documentId);
            expect(await documents()).toEqual([{ kind: 'pack', lifetime_days: 7, mfa: 'reviewed', logging: 'reviewed', restore: 'gap', offshore: 'unknown' }]);
            httpJson(await h.pack(confirm), 200);
            expect(await documents()).toHaveLength(1);
            const read = await h.pack({ action: 'read', serviceId: selection.serviceId, documentId: done.body.receipt.documentId }); httpJson(read, 200);
            expect(read.body.pack.items).toHaveLength(4);
            expect(JSON.stringify(read.body)).not.toContain(payload.vendor);
        });

        test('a changed selection or tampered review saves nothing', async () => {
            const h = await setup();
            const selection = await prepared(h);
            const preview = await h.pack({ action: 'prepare', ...selection }); httpJson(preview, 200);
            httpJson(await h.pack({ action: 'confirm', ...selection, days: 30, confirmed: true, review: preview.body.preview.review }), 409, 'health_proof_review_changed');
            httpJson(await h.pack({ action: 'confirm', ...selection, confirmed: true, review: { ...preview.body.preview.review, stamp: '0'.repeat(64) } }), 409, 'health_proof_review_changed');
            httpJson(await h.pack({ action: 'prepare', ...selection, statuses: { mfa: 'reviewed' } }), 400, 'dashboard_input_invalid');
            expect(await documents()).toEqual([]);
        });

        test('a viewer cannot preview or confirm, and the switch turns packs off', async () => {
            const viewer = await setup({ role: 'viewer' });
            httpJson(await viewer.pack({ action: 'prepare', serviceId: '11111111-1111-4111-8111-111111111111', requirementId: '11111111-1111-4111-8111-111111111112',
                id: 'nz.health.supplier-proof-review', version: '1', days: 7, topics: ['mfa'] }), 403, 'health_proof_denied');
            const off = await setup({ flags: { health_proof_pack: false } });
            httpJson(await off.pack({ action: 'read', serviceId: '11111111-1111-4111-8111-111111111111', documentId: '11111111-1111-4111-8111-111111111113' }), 403, 'health_proof_denied');
            expect(await documents()).toEqual([]);
        });
    });
};
