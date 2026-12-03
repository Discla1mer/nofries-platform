'use strict';

// #872: wherever v2 asks someone to act on patching, it names the NCSC NZ targets.
const view = require('../api/shared/protectedAssets/ncscQuestionnaire');
const { createNcscQuestionnaireMetadata: v1, createNcscQuestionnaireMetadataV2: v2 } = require('../api/shared/ncscQuestionnaireMetadata');

const PATCHING = 'NF-NCSC-MCSS-PA-01-Q1';
const TARGETS = /within 2 days for anything reachable from the internet or already being attacked, and within 2 weeks for everything else/;
const result = (metadata, option) => ({ domains: [{ controls: [{ questions: metadata.questions.map(question => ({
    itemId: question.id, weight: 1, answer: question.id === PATCHING ? option : 'Yes',
    responseOptionId: question.id === PATCHING ? option : question.id === 'NF-NCSC-MCSS-MF-01-Q2' ? 'mfa_key' : 'yes' })) }] }] });
const assessment = (metadata, option) => ({ scopePopulation: { description: 'Synthetic scope.' },
    submission: { submittedAt: '2026-12-03T00:00:00.000Z' },
    responses: metadata.questions.map(question => ({ itemId: question.id,
        optionId: question.id === PATCHING ? option : question.id === 'NF-NCSC-MCSS-MF-01-Q2' ? 'mfa_key' : 'yes' })) });

test.each(['partly', 'no', 'unknown'])('v2 Patching %s: the Results card, follow-up and copy summary name the 2-day and 2-week targets', option => {
    const metadata = v2();
    const [gap] = view.topGaps(result(metadata, option), metadata);
    expect(gap.itemId).toBe(PATCHING);
    expect(gap.firstCheck).toMatch(TARGETS);
    const summary = view.providerSummary(assessment(metadata, option), metadata, [gap]);
    const step = summary.items.find(item => item.title.startsWith('Patching') || /patch|update/i.test(item.title));
    expect(step.action).toMatch(TARGETS);
    expect(summary.text).toMatch(TARGETS);
});

test('Not applicable patching and the accepted profile do not add the targets', () => {
    const metadata = v2();
    expect(view.providerSummary(assessment(metadata, 'not_applicable'), metadata, []).text).not.toMatch(TARGETS);
    const accepted = v1();
    const responses = assessment(accepted, 'no');
    expect(view.providerSummary(responses, accepted, []).text).not.toMatch(TARGETS);
});
