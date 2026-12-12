'use strict';

// Recurring evidence reviews: a 'complete' command carrying review: 'confirmed'
// re-confirms completed work, keeps the original completion and sets the next
// review date. Needs-work goes through the existing reopen command.
const { createImprovementPlan, getImprovementPlanView, applyImprovementActionCommand } = require('../api/shared/improvementPlan/improvementPlanDomain');
const { normaliseImprovementCommand } = require('../api/shared/improvementPlan/improvementPlanService');
const { projectImprovementActionList } = require('../api/shared/improvementPlan/improvementActionListProjection');
const { projectImprovementActionPlanPresentation } = require('../api/shared/improvementPlan/improvementActionPlanPresentation');
const { acceptedRegistry: registry } = require('../api/shared/assessmentLifecycle/ncscAssessmentSubmission');
const input = require('./fixtures/ncscAcceptedEvaluation.json').input;
const ACTOR = '11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333:44444444-4444-4444-8444-444444444444';
const scope = { tenantId: 'synthetic-tenant', organisationId: input.organisationId, planId: 'synthetic-plan' };
const context = { tenantId: scope.tenantId, organisationId: scope.organisationId, actorSubjectKey: ACTOR, eligibleOwnerSubjectKeys: [ACTOR] };
const done = { note: 'Completed synthetic work.', evidenceReference: 'evidence:synthetic', nextReviewDate: '2026-12-01' };
const review = { note: 'Checked the backups still run.', evidenceReference: 'evidence:reviewed', nextReviewDate: '2027-03-01', review: 'confirmed' };
const clone = value => JSON.parse(JSON.stringify(value));
function command(state, type, details, at = '2026-09-14T09:01:00.000Z', actor = ACTOR) {
    return { ...scope, evaluationOutputSha256: state.source.evaluationOutputSha256, actionId: state.proposals[0].actionId,
        operationId: 'op-' + state.commands.length, expectedRevision: state.commands.length,
        actorSubjectKey: actor, at, type, payload: details };
}
function step(state, type, details, at, actor = ACTOR) {
    return applyImprovementActionCommand(state, command(state, type, details, at, actor), { ...context, actorSubjectKey: actor });
}
function completed() {
    const state = createImprovementPlan({ ...scope, createdAt: '2026-09-14T09:00:00.000Z', actorSubjectKey: ACTOR }, input, { registry });
    return step(step(step(state, 'assign', { ownerSubjectKey: ACTOR, dueDate: '2026-10-01' }), 'start', {}), 'complete', done);
}
function list(state) {
    return projectImprovementActionList(state, { scope, asOf: '2027-01-01T00:00:00.000Z',
        filters: { status: 'all', owner: 'all', overdueOnly: false } });
}
const target = view => view.actions.find(action => action.completion);

test('a review keeps the original completion and records the reviewer, proof and next review date', () => {
    const before = completed(), state = step(before, 'complete', review, '2026-12-01T08:00:00.000Z');
    const action = target(getImprovementPlanView(state));
    expect(action.status).toBe('completed');
    expect(action.completion).toMatchObject({ completedAt: '2026-09-14T09:01:00.000Z', completedBy: ACTOR,
        note: done.note, evidenceReference: 'evidence:reviewed', nextReviewDate: '2027-03-01', evidenceVerification: 'not_verified',
        lastReview: { reviewedAt: '2026-12-01T08:00:00.000Z', reviewedBy: ACTOR, note: review.note } });
    // Replay of the stored history gives the same view.
    expect(getImprovementPlanView(clone(state))).toEqual(getImprovementPlanView(state));
    const row = target(list(state));
    expect(row.completion).toEqual({ at: '2026-09-14T09:01:00.000Z', note: done.note, nextReviewDate: '2027-03-01',
        lastReviewedAt: '2026-12-01T08:00:00.000Z', lastReviewNote: review.note });
    expect(row.evidence.completionReference).toBe('evidence:reviewed');
    expect(row.history.at(-1)).toMatchObject({ type: 'complete', details: { review: 'confirmed', nextReviewDate: '2027-03-01' } });
    const shown = target(projectImprovementActionPlanPresentation(list(state)));
    expect(shown.history.map(event => event.label)).toEqual(['Assigned', 'Started', 'Completed', 'Reviewed']);
});

test('reviews recur: each one moves the next review date and the latest is shown', () => {
    let state = step(completed(), 'complete', review, '2026-12-01T08:00:00.000Z');
    state = step(state, 'complete', { ...review, note: 'Second check.', nextReviewDate: '2027-06-01' }, '2027-03-01T08:00:00.000Z');
    const action = target(getImprovementPlanView(state));
    expect(action.completion.nextReviewDate).toBe('2027-06-01');
    expect(action.completion.lastReview).toEqual({ reviewedAt: '2027-03-01T08:00:00.000Z', reviewedBy: ACTOR, note: 'Second check.' });
});

test('the register dates the exact reference from its first recorded revision, even when reviewed again', () => {
    const { mount } = require('../api/shared/protectedAssets/evidenceRegister');
    const { validate } = require('../api/shared/protectedAssets/improvementActionPlanView');
    const { root } = require('./fixtures/dashboardDom').createDom();
    const changed = step(completed(), 'complete', review, '2026-12-01T08:00:00.000Z');
    const kept = step(changed, 'complete', review, '2026-12-30T23:00:00.000Z');
    const plan = validate(projectImprovementActionPlanPresentation(list(kept)));
    mount(root, { plan, now: plan.asOf });
    expect(root.textContent).toMatch(/evidence:reviewed.*Reference first recorded 31 days ago.*31 Dec 2026.*1 Mar 2027/);
    expect(root.textContent).not.toContain(done.evidenceReference);
    expect(root.textContent).not.toContain(review.note);
    expect(root.textContent).not.toContain(ACTOR);
    expect(target(plan).evidence).toMatchObject({ completionVerification: 'not_verified', scoreEffect: 'none' });
});

test('work that needs attention after a review is reopened with the existing reopen command', () => {
    const state = step(step(completed(), 'complete', review, '2026-12-01T08:00:00.000Z'), 'reopen',
        { reason: 'Backups stopped in November.' }, '2026-12-02T08:00:00.000Z');
    expect(target(getImprovementPlanView(state))).toBeUndefined();
    expect(getImprovementPlanView(state).actions[0].status).toBe('open');
});

test('a review applies only to completed work by an eligible owner', () => {
    const state = createImprovementPlan({ ...scope, createdAt: '2026-09-14T09:00:00.000Z', actorSubjectKey: ACTOR }, input, { registry });
    const running = step(step(state, 'assign', { ownerSubjectKey: ACTOR, dueDate: '2026-10-01' }), 'start', {});
    expect(() => step(running, 'complete', review)).toThrow('transition_invalid');
    expect(() => applyImprovementActionCommand(completed(), command(completed(), 'complete', review, '2026-12-01T08:00:00.000Z'),
        { ...context, eligibleOwnerSubjectKeys: [OTHER] })).toThrow('owner_ineligible');
});

test.each([
    ['without a next review date', { note: 'x', evidenceReference: 'evidence:x', review: 'confirmed' }],
    ['with another review value', { ...review, review: 'yes' }],
    ['with an extra field', { ...review, verified: true }],
    ['with a past next review date', { ...review, nextReviewDate: '2026-11-30' }]
])('rejects a review %s', (_, payload) => {
    expect(() => step(completed(), 'complete', payload, '2026-12-01T08:00:00.000Z')).toThrow();
});

test('the service accepts the review shape and rejects malformed ones before storage', () => {
    const wire = payload => ({ planId: 'synthetic-plan', type: 'complete', operationId: 'op-4', expectedRevision: 3,
        actionId: 'action-a', payload });
    expect(normaliseImprovementCommand(wire(review)).payload).toEqual(review);
    for (const payload of [{ ...review, review: 'confirmed ' }, { note: 'x', evidenceReference: 'evidence:x', review: 'confirmed' },
        { ...review, extra: 1 }]) expect(() => normaliseImprovementCommand(wire(payload))).toThrow('improvement_input_invalid');
});

test('the presentation refuses a review event or completion that lost its next review date', () => {
    const state = step(completed(), 'complete', review, '2026-12-01T08:00:00.000Z');
    for (const corrupt of [
        rows => { delete target(rows).history.at(-1).details.nextReviewDate; },
        rows => { delete target(rows).completion.lastReviewNote; },
        rows => { target(rows).completion.lastReviewedAt = '2026-09-01T00:00:00.000Z'; }
    ]) {
        const rows = clone(list(state)); corrupt(rows);
        expect(() => projectImprovementActionPlanPresentation(rows)).toThrow('improvement_presentation_unavailable');
    }
});

test('the browser plan view still renders a reviewed plan, with or without review controls offered', () => {
    const { mount } = require('../api/shared/protectedAssets/improvementActionPlanView');
    const { createDom } = require('./fixtures/dashboardDom');
    const model = projectImprovementActionPlanPresentation(list(step(completed(), 'complete',
        { ...review, nextReviewDate: '2026-12-01' }, '2026-12-01T08:00:00.000Z')));
    for (const options of [undefined, { reviews: true }]) {
        const dom = createDom(); mount(dom.root, model, options);
        expect(dom.root.textContent).not.toContain('Improvement action plan is unavailable');
        expect(dom.root.textContent).toContain('Last reviewed');
        expect(dom.root.textContent).toContain('Review recorded');
        if (options) expect(dom.root.textContent).toContain('Review Overdue');
        else expect(dom.root.textContent).not.toContain('Review Overdue');
    }
});
