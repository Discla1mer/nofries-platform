'use strict';

// #1551: Results, the board summary (and Board Reports) and the Improvement Plan name the
// same top five gaps, in the same order, for one submitted v2 check.
const questionnaire = require('../api/shared/protectedAssets/ncscQuestionnaire');
const planView = require('../api/shared/protectedAssets/improvementActionPlanView');
const boardReports = require('../api/shared/protectedAssets/boardReports');
const { createDom } = require('./fixtures/dashboardDom');
const { NCSC_V2_CONTEXT } = require('../api/shared/assessmentEngine/ncscProfileSet');
const { createNcscQuestionnaireMetadataV2: v2 } = require('../api/shared/ncscQuestionnaireMetadata');

const QUESTIONS = NCSC_V2_CONTEXT.profile.questions;
// 2 Yes, 8 part-way, 5 No, 1 "I don't know", with text codes as the login method.
const ANSWERS = {
    'NF-NCSC-MCSS-RM-01-Q1': 'yes', 'NF-NCSC-CC-SV-01-Q1': 'yes',
    'NF-NCSC-MCSS-SA-01-Q1': 'partly', 'NF-NCSC-MCSS-PA-01-Q1': 'partly', 'NF-NCSC-MCSS-MF-01-Q1': 'partly',
    'NF-NCSC-MCSS-MF-01-Q2': 'mfa_text_code', 'NF-NCSC-MCSS-LP-01-Q1': 'partly', 'NF-NCSC-MCSS-DR-01-Q1': 'ad_hoc',
    'NF-NCSC-MCSS-RP-01-Q1': 'partly', 'NF-NCSC-CC-SU-01-Q1': 'partly',
    'NF-NCSC-CC-PM-01-Q1': 'no', 'NF-NCSC-CC-EM-01-Q1': 'no', 'NF-NCSC-MCSS-AI-01-Q1': 'no', 'NF-NCSC-MCSS-DU-01-Q1': 'no',
    'NF-NCSC-CC-NS-01-Q1': 'no',
    'NF-NCSC-MCSS-DR-01-Q2': 'unknown'
};
// The plan keeps each answer's kind and credit band, not the exact option.
const band = option => option === 'yes' || option === 'mfa_key' ? 'yes' : option === 'no' ? 'no' : option === 'unknown' ? 'unknown' : 'partial';
const kind = option => option === 'yes' ? 'evidence' : option === 'unknown' ? 'assessment' : 'implementation';

const metadata = v2();
const result = { domains: [{ controls: [{ questions: QUESTIONS.map(question => ({ itemId: question.id, weight: question.weight,
    answer: ANSWERS[question.id], responseOptionId: ANSWERS[question.id] })) }] }] };
const actions = QUESTIONS.map(question => ({ itemId: question.id,
    rationale: { kind: kind(ANSWERS[question.id]), response: band(ANSWERS[question.id]) } }));

test('Results, the board summary and the Improvement Plan show the same top five', () => {
    // Results "Start with these checks" (and the board summary beside it).
    const results = questionnaire.topGaps(result, metadata);
    expect(results.map(gap => gap.itemId)).toEqual(['NF-NCSC-MCSS-DR-01-Q2', 'NF-NCSC-MCSS-DR-01-Q1',
        'NF-NCSC-CC-PM-01-Q1', 'NF-NCSC-CC-EM-01-Q1', 'NF-NCSC-MCSS-MF-01-Q2']);

    // The board summary's full list, as Board Reports reads it, printed as "Priority gaps from this check".
    const full = questionnaire.topGaps(result, metadata, metadata.questions.length);
    expect(full.slice(0, 5).map(gap => gap.itemId)).toEqual(results.map(gap => gap.itemId));
    const { root, window } = createDom();
    window.print = jest.fn();
    boardReports.mount(root, { organisationName: 'Example Ltd', reports: [], downloadReport: jest.fn(), openShare: jest.fn(), openCyber: jest.fn(),
        latest: { assessmentId: 'a1', submittedAt: '2026-12-01T00:00:00.000Z', framework: 'NCSC cyber check', score: null,
            gaps: full.map(gap => ({ title: gap.title, itemId: gap.itemId })) } });
    const heading = root.querySelectorAll('h3').find(node => node.textContent === 'Priority gaps from this check');
    expect(heading).toBeDefined();
    const list = root.querySelectorAll('ol').find(node => node.className === 'board-paper-gaps');
    const printed = list.querySelectorAll('li').map(item => item.textContent);
    expect(printed).toEqual(results.map(gap => gap.title));

    // The Improvement Plan, given the Results ranking for its submission. The "I don't know"
    // answer leads, as on Results, rather than moving to a later group.
    const plan = planView.gapOrder(actions, full.map(gap => gap.itemId));
    expect(plan.slice(0, 5).map(action => action.itemId)).toEqual(results.map(gap => gap.itemId));
    // Without the ranking the plan only has credit bands, which is what drifted (#1551).
    expect(planView.gapOrder(actions).slice(0, 5).map(action => action.itemId)).not.toEqual(results.map(gap => gap.itemId));
});
