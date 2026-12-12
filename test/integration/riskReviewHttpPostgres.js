'use strict';
const { randomUUID } = require('node:crypto');

module.exports = function register({ ncscHttpSetup, improvementHttpSetup, httpJson, generationHeader, getOwnerPool }) {
    const list = { action: 'list', after: null, links: false };
    const setup = async (opts = {}) => {
        const h = await improvementHttpSetup({ customerProvider: true, customerAccountType: 'company', ...opts });
        const generated = await h.improvementPost(h.generateImprovement());
        httpJson(generated, 200);
        const send = body => h.post('improvement/risks', body).set(generationHeader, h.generation);
        const decision = { riskId: randomUUID(), owner: 'Operations lead', reviewer: 'Ari', likelihood: null,
            impact: null, treatment: 'Practise a restore', reason: 'Confirm recovery time', reviewedOn: '2026-08-01', nextReview: '2026-09-01' };
        const create = { ...decision, action: 'create', operationId: randomUUID(), description: 'Work stops after data loss',
            parentId: null, planId: 'plan-a', planRevision: 0, actionId: generated.body.plan.actions[0].actionId, obligation: null };
        const review = { ...decision, action: 'review', operationId: randomUUID(), expectedRevision: 1,
            owner: 'Recovery lead', reviewedOn: '2026-09-01', nextReview: '2027-02-01', impact: 'One day of work', reason: 'Rehearsal complete' };
        return { h, send, create, review };
    };
    test('G6 HTTP risk creation, child, review, history and stale revisions', async () => {
        const { h, send, create, review } = await setup();
        httpJson(await h.post('improvement/risks', list), 403, 'dashboard_access_denied');
        httpJson(await send({ ...list, links: true }), 403, 'improvement_access_denied');
        httpJson(await send({ ...create, tenantId: 'wrong' }), 400, 'dashboard_input_invalid');
        httpJson(await send({ ...create, actionId: 'action:' + '0'.repeat(64) }), 404, 'improvement_not_found');
        httpJson(await send({ ...create, planRevision: 3 }), 409, 'improvement_revision_conflict');
        httpJson(await send({ ...create, parentId: randomUUID() }), 404, 'improvement_not_found');
        httpJson(await send(create), 200);
        httpJson(await send(create), 409, 'improvement_revision_conflict');
        httpJson(await send({ ...review, operationId: create.operationId }), 409, 'improvement_operation_conflict');
        httpJson(await send({ ...review, reviewedOn: '2026-01-01' }), 400, 'improvement_input_invalid');
        httpJson(await send(review), 200);
        httpJson(await send(review), 409, 'improvement_revision_conflict');
        const child = { ...create, riskId: randomUUID(), parentId: create.riskId, operationId: randomUUID() };
        httpJson(await send(child), 200);
        const latest = await send(list); httpJson(latest, 200);
        expect(latest.body.items).toHaveLength(2);
        expect(latest.body.items).toContainEqual(expect.objectContaining({ riskId: child.riskId, parentId: create.riskId, parent: create.description }));
        expect(JSON.stringify(latest.body)).not.toMatch(/tenant|subject|recordedBy|obligation|operationId/i);
        const past = await send({ action: 'history', riskId: create.riskId, before: null });
        httpJson(past, 200);
        expect(past.body.items).toMatchObject([{ revision: 2, owner: review.owner, likelihood: null, impact: review.impact },
            { revision: 1, owner: create.owner, likelihood: null, impact: null }]);
        expect((await getOwnerPool().query('SELECT count(*)::int AS n FROM nofries.dashboard_risk_reviews')).rows).toEqual([{ n: 3 }]);
    });
    test('G6 HTTP viewer cannot append a decision or read a restricted link', async () => {
        const h = await ncscHttpSetup({ customerProvider: true, customerAccountType: 'company', role: 'viewer',
            improvementEnabled: true });
        const send = body => h.post('improvement/risks', body).set(generationHeader, h.generation);
        httpJson(await send({ action: 'review', expectedRevision: 1, riskId: randomUUID(), operationId: randomUUID(),
            owner: 'Ari', reviewer: 'Lee', likelihood: null, impact: null, treatment: 'Practise', reason: 'Test',
            reviewedOn: '2026-08-01', nextReview: '2026-09-01' }), 403, 'improvement_access_denied');
        httpJson(await send({ ...list, links: true }), 403, 'improvement_access_denied');
    });
    test('G6 HTTP risk records refuse operator sessions', async () => {
        const { send } = await setup({ customerProvider: false, customerAccountType: null });
        httpJson(await send(list), 403, 'improvement_access_denied');
    });
    test('G6 HTTP risk links require the saved requirement and exact obligation edition', async () => {
        const { h, send, create } = await setup({ paidFrameworksEnabled: true });
        h.state.now = '2026-12-10T01:00:00.000Z';
        await h.login(); await h.initialize();
        h.generation = (await h.get('session')).body.generation;
        const saved = await h.post('tools/own-requirements', { action: 'import', source: 'Checklist', owner: '',
            names: ['Handle requests'], expectedCount: 0 }).set(generationHeader, h.generation);
        httpJson(saved, 200);
        const obligation = { requirementId: saved.body.requirements[0].requirementId, id: 'nz.privacy.review.requests', version: '1' };
        httpJson(await send({ ...create, obligation }), 404, 'improvement_not_found');
        httpJson(await h.post('obligations', { action: 'link', ...obligation }).set(generationHeader, h.generation), 200);
        httpJson(await send({ ...create, obligation }), 200);
        expect((await send(list)).body.items[0]).not.toHaveProperty('obligation');
        expect((await send({ ...list, links: true })).body.items[0].obligation).toEqual(obligation);
    });
};
