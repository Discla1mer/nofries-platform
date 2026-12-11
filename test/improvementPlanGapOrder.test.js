'use strict';

// #656: a scoring v2 plan lists gaps in the order Results ranks them.
const view = require('../api/shared/protectedAssets/improvementActionPlanView');
const questionnaire = require('../api/shared/protectedAssets/ncscQuestionnaire');
const { NCSC_V2_CONTEXT } = require('../api/shared/assessmentEngine/ncscProfileSet');
const { createNcscQuestionnaireMetadataV2: v2 } = require('../api/shared/ncscQuestionnaireMetadata');

const QUESTIONS = NCSC_V2_CONTEXT.profile.questions;
// The answer each question gets, the plan action kind and credit band it becomes.
const ANSWERS = {
    'NF-NCSC-MCSS-RM-01-Q1': ['yes', 'evidence', 'yes'], 'NF-NCSC-MCSS-SA-01-Q1': ['partly', 'implementation', 'partial'],
    'NF-NCSC-MCSS-AI-01-Q1': ['no', 'implementation', 'no'], 'NF-NCSC-MCSS-PA-01-Q1': ['no', 'implementation', 'no'],
    'NF-NCSC-MCSS-MF-01-Q1': ['partly', 'implementation', 'partial'], 'NF-NCSC-MCSS-MF-01-Q2': ['mfa_key', 'evidence', 'yes'],
    'NF-NCSC-MCSS-DU-01-Q1': ['unknown', 'assessment', 'unknown'], 'NF-NCSC-MCSS-LP-01-Q1': ['yes', 'evidence', 'yes'],
    'NF-NCSC-MCSS-DR-01-Q1': ['unknown', 'assessment', 'unknown'], 'NF-NCSC-MCSS-DR-01-Q2': ['no', 'implementation', 'no'],
    'NF-NCSC-MCSS-RP-01-Q1': ['partly', 'implementation', 'partial'], 'NF-NCSC-CC-PM-01-Q1': ['partly', 'implementation', 'partial'],
    'NF-NCSC-CC-SV-01-Q1': ['yes', 'evidence', 'yes'], 'NF-NCSC-CC-NS-01-Q1': ['not_applicable', 'applicability', 'not_applicable'],
    'NF-NCSC-CC-SU-01-Q1': ['yes', 'evidence', 'yes'], 'NF-NCSC-CC-EM-01-Q1': ['no', 'implementation', 'no']
};

test('the plan view\'s weights and order are the published v2 profile\'s', () => {
    // Every v2 item is ordered; an action from another profile turns the ordering off.
    const action = (itemId, kind = 'implementation', response = 'no') => ({ itemId, rationale: { kind, response } });
    QUESTIONS.forEach(question => expect(view.gapOrder([action(question.id)])).not.toBeNull());
    expect(view.gapOrder([action('NF-NCSC-CC-AC-01-Q1')])).toBeNull();
    // A No on each question alone ranks by weight, then critical control, then question order.
    const byWeight = QUESTIONS.slice().sort((a, b) => b.weight - a.weight ||
        Number(/^NF-NCSC-CC-(?:PM|SV|NS)-01-Q\d+$/.test(b.id)) - Number(/^NF-NCSC-CC-(?:PM|SV|NS)-01-Q\d+$/.test(a.id)) ||
        QUESTIONS.indexOf(a) - QUESTIONS.indexOf(b)).map(question => question.id);
    expect(view.gapOrder(QUESTIONS.map(question => action(question.id))).map(item => item.itemId)).toEqual(byWeight);
});

test('gaps come first in the Results top-gap order, then answers to check and records to keep', () => {
    const metadata = v2();
    const result = { domains: [{ controls: [{ questions: QUESTIONS.map(question => ({ itemId: question.id, weight: question.weight,
        answer: ANSWERS[question.id][0], responseOptionId: ANSWERS[question.id][0] })) }] }] };
    const results = questionnaire.topGaps(result, metadata, 99).map(gap => gap.itemId);
    // The plan's actions in framework order, as the server gives them.
    const actions = QUESTIONS.map(question => ({ itemId: question.id,
        rationale: { kind: ANSWERS[question.id][1], response: ANSWERS[question.id][2] } }));
    const plan = view.gapOrder(actions).map(item => item.itemId);
    // No Sometimes or method answers here, so the plan's gaps match Results exactly.
    expect(plan.slice(0, results.length)).toEqual(results);
    expect(plan.slice(0, 3)).toEqual(['NF-NCSC-MCSS-PA-01-Q1', 'NF-NCSC-MCSS-DR-01-Q2', 'NF-NCSC-MCSS-DR-01-Q1']);
    const kinds = view.gapOrder(actions).map(item => item.rationale.kind);
    expect(kinds.lastIndexOf('implementation')).toBeLessThan(kinds.indexOf('applicability'));
    expect(kinds.indexOf('applicability')).toBeLessThan(kinds.indexOf('evidence'));
});

test('a v2 plan renders its action cards in gap order and says so; a v1 plan keeps due-date order', () => {
    const { projectImprovementActionPlanPresentation } = require('../api/shared/improvementPlan/improvementActionPlanPresentation');
    const { projectImprovementActionList } = require('../api/shared/improvementPlan/improvementActionListProjection');
    const { createImprovementPlan } = require('../api/shared/improvementPlan/improvementPlanDomain');
    const { acceptedRegistry } = require('../api/shared/assessmentLifecycle/ncscAssessmentSubmission');
    const { createDom } = require('./fixtures/dashboardDom');
    const fixture = require('./fixtures/ncscAcceptedEvaluation.json').input;
    const scope = { tenantId: 'synthetic-tenant', organisationId: fixture.organisationId, planId: 'synthetic-plan' };
    const state = createImprovementPlan({ ...scope, actorSubjectKey: '11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222',
        createdAt: '2026-09-14T09:00:00.000Z' }, JSON.parse(JSON.stringify(fixture)), { registry: acceptedRegistry });
    const model = projectImprovementActionPlanPresentation(projectImprovementActionList(state, { scope, asOf: '2026-10-02T00:00:00.000Z',
        filters: { status: 'all', owner: 'all', overdueOnly: false } }));
    const titles = dom => dom.root.querySelectorAll('article').map(card => card.querySelector('h3').textContent);
    const v1 = createDom(); view.mount(v1.root, model);
    expect(v1.root.textContent).toContain('Ordered by due date, then action ID.');
    // The same plan with v2 questions (each action keeps its own kind and answer band).
    const v2Model = JSON.parse(JSON.stringify(model));
    v2Model.actions.forEach((action, index) => { action.itemId = QUESTIONS[index % QUESTIONS.length].id; });
    expect(new Set(v2Model.actions.map(action => action.rationale.kind)).size).toBeGreaterThan(1);
    const ranked = view.gapOrder(v2Model.actions);
    // #1551: "I don't know" answers count as gaps on v2 Results, so they sit with the gaps.
    const expected = [['implementation', 'assessment'], ['applicability'], ['evidence']].flatMap(kinds =>
        ranked.filter(a => kinds.includes(a.rationale.kind)).map(a => a.actionId));
    expect(expected).not.toEqual(v2Model.actions.map(action => action.actionId));
    const dom = createDom(); view.mount(dom.root, v2Model, { controlTitles: {}, itemFollowUps: {} });
    const shown = dom.root.querySelectorAll('article').map(card => [...card.querySelectorAll('dd')].map(dd => dd.textContent))
        .map(values => expected.find(id => values.includes(id)));
    expect(shown).toEqual(expected);
    expect(dom.root.textContent).toContain('Gaps come first, biggest first, then answers to confirm and records to keep.');
    expect(dom.root.textContent).not.toContain('Ordered by due date, then action ID.');
    expect(titles(dom)).toHaveLength(v2Model.actions.length);
    // #1551: given the Results ranking for its submission, the gaps follow it exactly, and an
    // "I don't know" answer among them keeps "Answer to check" in its title.
    const ranking = [...new Set(ranked.filter(a => ['implementation', 'assessment'].includes(a.rationale.kind)).map(a => a.itemId))].reverse();
    const byRanking = view.gapOrder(v2Model.actions, ranking).filter(a => ['implementation', 'assessment'].includes(a.rationale.kind));
    expect(byRanking.map(a => ranking.indexOf(a.itemId))).toEqual(byRanking.map(a => ranking.indexOf(a.itemId)).sort((a, b) => a - b));
    const again = createDom(); view.mount(again.root, v2Model, { controlTitles: {}, itemFollowUps: {}, gapRanking: ranking });
    const cards = again.root.querySelectorAll('article').map(card => [card.querySelector('h3').textContent, [...card.querySelectorAll('dd')].map(dd => dd.textContent)]);
    const gapCards = cards.filter(([, values]) => byRanking.some(a => values.includes(a.actionId)));
    expect(gapCards.map(([, values]) => byRanking.find(a => values.includes(a.actionId)).actionId)).toEqual(byRanking.map(a => a.actionId));
    const unknown = byRanking.find(a => a.rationale.kind === 'assessment' && a.status !== 'completed');
    expect(unknown).toBeDefined();
    expect(gapCards.find(([, values]) => values.includes(unknown.actionId))[0]).toMatch(/ · Answer to check$/);
});

test('a filtered view keeps the server order, so a filtered v1 plan never passes for v2', () => {
    const { projectImprovementActionPlanPresentation } = require('../api/shared/improvementPlan/improvementActionPlanPresentation');
    const { projectImprovementActionList } = require('../api/shared/improvementPlan/improvementActionListProjection');
    const { createImprovementPlan } = require('../api/shared/improvementPlan/improvementPlanDomain');
    const { acceptedRegistry } = require('../api/shared/assessmentLifecycle/ncscAssessmentSubmission');
    const { createDom } = require('./fixtures/dashboardDom');
    const fixture = require('./fixtures/ncscAcceptedEvaluation.json').input;
    const scope = { tenantId: 'synthetic-tenant', organisationId: fixture.organisationId, planId: 'synthetic-plan' };
    const state = createImprovementPlan({ ...scope, actorSubjectKey: '11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222',
        createdAt: '2026-09-14T09:00:00.000Z' }, JSON.parse(JSON.stringify(fixture)), { registry: acceptedRegistry });
    const model = projectImprovementActionPlanPresentation(projectImprovementActionList(state, { scope, asOf: '2026-10-02T00:00:00.000Z',
        filters: { status: 'open', owner: 'all', overdueOnly: false } }));
    const v2Like = JSON.parse(JSON.stringify(model));
    v2Like.actions.forEach((action, index) => { action.itemId = QUESTIONS[index % QUESTIONS.length].id; });
    const dom = createDom(); view.mount(dom.root, v2Like, { controlTitles: {}, itemFollowUps: {} });
    expect(dom.root.textContent).toContain('Ordered by due date, then action ID.');
    expect(dom.root.textContent).not.toContain('Gaps come first');
});
