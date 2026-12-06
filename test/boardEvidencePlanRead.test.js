'use strict';
const { readApplicableActions } = require('../api/shared/protectedAssets/improvementActionPlanClient');
const { plan } = require('./fixtures/evidenceRegisterPlan');
const { input } = require('./fixtures/ncscAcceptedEvaluation.json');

function fixture() {
    const model = JSON.parse(JSON.stringify(plan()));
    const { tenantId, organisationId } = model.scope;
    const source = (id, digest) => ({ assessmentId: id, revisionSha256: digest.repeat(64), revision: 1,
        submittedAt: model.source.scoreAsOf, profileRef: { ...input.profileRef } });
    const current = source('new', 'c'), middle = source('middle', 'b'), first = source(model.source.assessmentId, 'a');
    model.scope.planId = 'overview-plan-' + first.revisionSha256;
    const index = { schemaVersion: 1, scope: { tenantId, organisationId }, plans: [{ planId: model.scope.planId }], nextAfterPlanId: null };
    const request = jest.fn(async path => ({ status: 200, value: path.includes('/plans?') ? index : model }));
    const change = (to, from) => ({ assessmentId: to.assessmentId, supersedesAssessmentId: from.assessmentId,
        answers: [], scopeChanged: false });
    const firstPage = { changes: [change(current, middle)], more: true };
    const secondPage = { changes: [change(middle, first)], more: false };
    const history = jest.fn(async before => before === null ? firstPage : secondPage);
    const atoms = model.actions.map(action => ({ itemId: action.itemId, controlId: action.controlId, domainId: action.domainId,
        response: action.rationale.response, responseOrigin: action.rationale.responseOrigin, evidenceState: action.evidence.assessmentState }));
    const assessment = jest.fn(async id => {
        const ref = [current, middle, first].find(row => row.assessmentId === id);
        return { ...ref, status: 'submitted', scopePopulation: { description: 'Example workshop' },
            submission: { submittedAt: ref.submittedAt, evaluation: {
                outputSha256: model.source.evaluationOutputSha256, provenance: { organisationId }, atoms } } };
    });
    return { model, index, firstPage, secondPage, current, first, atoms, request, history, assessment,
        read: () => readApplicableActions(request, organisationId, [current, middle, first], history, assessment) };
}

test('uses only the connected, unchanged rows across history pages', async () => {
    const f = fixture();
    f.firstPage.changes[0].answers.push({ itemId: f.model.actions[0].itemId });
    expect(await f.read()).toEqual(f.model.actions.slice(1));
    expect(f.history.mock.calls).toEqual([[null], ['middle']]);
    f.atoms[1].responseOrigin = 'approved_not_applicable';
    expect(await f.read()).toEqual([]);
});

test.each([
    ['unrelated history head', f => { f.firstPage.changes[0].assessmentId = 'independent'; }],
    ['disconnected page', f => { f.secondPage.changes[0].assessmentId = 'other'; }],
    ['cycle', f => { f.secondPage.changes[0].supersedesAssessmentId = 'new'; }],
    ['unknown scope history', f => { delete f.secondPage.changes[0].scopeChanged; }],
    ['unlisted predecessor', f => { f.secondPage.changes[0].supersedesAssessmentId = 'missing'; }],
    ['wrong tenant, same organisation ID', f => { f.model.scope.tenantId = 'separate-tenant'; }],
    ['wrong organisation', f => { f.model.scope.organisationId = 'separate-organisation'; }],
    ['unavailable plan', f => { f.request.mockImplementation(async path =>
        path.includes('/plans?') ? { status: 200, value: f.index } : { status: 403 }); }],
    ['wrong sealed output', f => { const detail = f.assessment.getMockImplementation();
        f.assessment.mockImplementation(async id => { const row = await detail(id);
            row.submission.evaluation.outputSha256 = 'd'.repeat(64); return row; }); }]
])('%s cannot supply actions', async (_name, modify) => {
    const f = fixture(); modify(f);
    await expect(f.read()).rejects.toThrow();
});

test('stops at a scope change and never uses an unrelated existing plan', async () => {
    const f = fixture();
    f.firstPage.changes[0].scopeChanged = true;
    expect(await f.read()).toBeNull();
    f.firstPage.changes = []; f.firstPage.more = false;
    expect(await f.read()).toBeNull();
    expect(f.assessment).not.toHaveBeenCalled();
});

test('an indexed exact plan takes precedence even when submission times tie', async () => {
    const f = fixture();
    f.model.scope.planId = 'overview-plan-' + f.current.revisionSha256;
    f.model.source.assessmentId = f.current.assessmentId;
    f.index.plans.push({ planId: f.model.scope.planId });
    expect(await f.read()).toEqual(f.model.actions);
    expect(f.history).not.toHaveBeenCalled();
    expect(f.assessment.mock.calls).toEqual([['new']]);
});
