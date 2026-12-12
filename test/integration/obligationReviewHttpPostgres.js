'use strict';

const { tuples } = require('../../api/shared/appLifecycle/paidFrameworkDecisions');

// #1290: the monthly obligation review through the signed-in dashboard route.
const REVIEW_DAY = '2026-12-10T01:00:00.000Z';

module.exports = function register({ httpSetup, httpJson, getOwnerPool, nextId, generationHeader }) {
    const reviews = async () => (await getOwnerPool().query(
        'SELECT obligation_id, edition, proof_kind FROM nofries.dashboard_obligation_reviews ORDER BY reviewed_at')).rows;
    const links = async () => (await getOwnerPool().query(
        'SELECT obligation_id, edition FROM nofries.dashboard_obligation_links ORDER BY obligation_id')).rows;

    async function setup({ role = 'editor', paid = true, flags = {} } = {}) {
        const h = await httpSetup({ customerProvider: true, customerAccountType: 'company', paidFrameworksEnabled: true,
            prepareCanonical(initial) {
                initial.membershipState = { ...initial.membershipState,
                    invitations: initial.membershipState.invitations.map(row => ({ ...row, roles: [role] })),
                    memberships: initial.membershipState.memberships.map(row => ({ ...row, roles: [role] })) };
                initial.entitlementState.grants[0].modules = ['cyber_security', 'evidence', 'overview'];
                // A single paid profile is the legacy purchase that does not include the review.
                const frameworks = paid ? tuples : tuples.slice(0, 1);
                initial.entitlementState.grants[0].frameworks = frameworks;
                initial.flags = { ...initial.flags, enabled: { ...initial.flags.enabled, cyber_security: true, evidence: true, ...flags }, frameworks };
            } });
        // The published review editions take effect on 9 December 2026.
        h.state.now = REVIEW_DAY;
        // Sign in again at that time: the setup sign-in session belongs to the earlier fixture clock.
        await h.login();
        await h.initialize();
        h.generation = (await h.get('session')).body.generation;
        h.read = () => h.get('obligations').set(generationHeader, h.generation);
        h.send = body => h.post('obligations', body).set(generationHeader, h.generation);
        return h;
    }
    async function requirement(h) {
        const saved = await h.post('tools/own-requirements', { action: 'import', source: 'Privacy officer checklist', owner: '',
            names: ['Answer access and correction requests'], expectedCount: 0 }).set(generationHeader, h.generation);
        httpJson(saved, 200);
        return saved.body.requirements[0].requirementId;
    }

    describe('HTTP monthly obligation review', () => {
        test('scope, link and a self-reported review move an obligation through the queue', async () => {
            const h = await setup();
            const first = await h.read(); httpJson(first, 200);
            expect(first.body.scope).toEqual({ revision: null, profile: {} });
            expect(first.body.queue.items).toEqual([]);
            expect(first.body.editions.map(edition => edition.id)).toContain('nz.privacy.review.requests');
            expect(JSON.stringify(first.body.editions)).not.toContain('appliesWhen');

            const requirementId = await requirement(h);
            const ref = { id: 'nz.privacy.review.requests', version: '1', requirementId };
            const compare = { action: 'compare', ...ref };
            const preview = await h.send(compare); httpJson(preview, 200);
            expect(preview.body.comparison).toMatchObject({ ...ref, linked: false, applicability: 'unknown', proof: null });
            expect(await links()).toEqual([]);
            httpJson(await h.send({ ...compare, version: '2' }), 404, 'obligation_edition_missing');
            httpJson(await h.send({ ...compare, tenantId: 'other' }), 400);
            httpJson(await h.send({ action: 'link', ...ref }), 200);
            httpJson(await h.send({ action: 'link', ...ref }), 200);
            expect(await links()).toEqual([{ obligation_id: 'nz.privacy.review.requests', edition: '1' }]);

            const unknown = await h.read(); httpJson(unknown, 200);
            expect(unknown.body.queue.items).toEqual([expect.objectContaining({ ...ref, applicability: 'unknown', proof: null })]);
            // The database stamps reviewed_at from its own clock, so the observed day cannot be after the real today.
            const observedOn = '2026-12-09';
            const review = { action: 'review', ...ref, reviewId: nextId(), expectedReviewId: null, observedOn };
            httpJson(await h.send(review), 409, 'obligation_scope_unconfirmed');

            const scoped = await h.send({ action: 'scope', profile: { dataKinds: ['personal'] }, expectedRevision: null });
            httpJson(scoped, 200);
            expect(scoped.body.scope).toEqual({ revision: 1, profile: { dataKinds: ['personal'] } });
            httpJson(await h.send({ action: 'scope', profile: { dataKinds: ['health'] }, expectedRevision: null }), 409, 'obligation_profile_conflict');
            expect((await h.read()).body.queue.items).toEqual([expect.objectContaining({ applicability: 'applies' })]);

            const done = await h.send(review); httpJson(done, 200);
            expect(done.body.review).toEqual({ reviewId: review.reviewId });
            httpJson(await h.send(review), 200);
            expect(await reviews()).toEqual([{ obligation_id: 'nz.privacy.review.requests', edition: '1', proof_kind: 'self_reported' }]);
            expect((await h.read()).body.queue.items).toEqual([]);
            const comparison = await h.send(compare); httpJson(comparison, 200);
            expect(comparison.body.comparison).toEqual({ ...ref, asOf: '2026-12-10', linked: true, applicability: 'applies',
                proof: { kind: 'self_reported', observedOn, dueOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) } });
            expect((await h.send({ ...compare, requirementId: nextId() })).body.comparison).toMatchObject({ linked: false, proof: null });
            httpJson(await h.send({ action: 'scope', profile: {}, expectedRevision: 1 }), 200);
            expect((await h.send(compare)).body.comparison).toMatchObject({ linked: true, applicability: 'unknown', proof: null });
            expect(await reviews()).toHaveLength(1);
        });

        test('a browser cannot send its own rule, edition or reviewer', async () => {
            const h = await setup();
            const requirementId = await requirement(h);
            httpJson(await h.send({ action: 'link', id: 'example.made-up', version: '1', requirementId }), 404, 'obligation_edition_missing');
            httpJson(await h.send({ action: 'link', id: 'nz.privacy.review.requests', version: '1', requirementId, reviewer: 'x' }), 400);
            httpJson(await h.send({ action: 'rules', editions: [] }), 400);
            expect(await links()).toEqual([]);
        });

        test('a viewer cannot change scope or links', async () => {
            const h = await setup({ role: 'viewer' });
            expect((await h.send({ action: 'scope', profile: {}, expectedRevision: null })).status).toBe(403);
            expect(await links()).toEqual([]);
        });

        test('the free plan and a revoked organisation get no review', async () => {
            const free = await setup({ paid: false });
            httpJson(await free.read(), 403, 'obligation_review_denied');
            httpJson(await free.send({ action: 'compare', requirementId: nextId(), id: 'nz.privacy.review.requests', version: '1' }),
                403, 'obligation_review_denied');
            httpJson(await (await setup({ flags: { monthly_obligation_review: false } })).read(), 403, 'obligation_review_denied');
        });
    });
};
