'use strict';

// #887: "Sometimes, but not written down or checked" (ad_hoc) is not reported as "Partly in place".
const view = require('../api/shared/protectedAssets/ncscQuestionnaire');
const { buildQuestionnaireAnswerPack } = require('../api/shared/reporting/questionnaireAnswerPack');
const { createNcscQuestionnaireMetadataV2: v2 } = require('../api/shared/ncscQuestionnaireMetadata');

const RESTORE = 'NF-NCSC-MCSS-DR-01-Q2', METHOD = 'NF-NCSC-MCSS-MF-01-Q2';
const assessment = (metadata, overrides) => ({ status: 'submitted', profileRef: metadata.profileRef,
    scopePopulation: { description: 'Synthetic scope.' }, submission: { submittedAt: '2026-12-04T00:00:00.000Z' },
    responses: metadata.questions.map(question => ({ itemId: question.id,
        optionId: overrides[question.id] || (question.id === METHOD ? 'mfa_key' : 'yes') })) });
const groupOf = (summary, title) => (summary.answerGroups.find(group => group.titles.some(item => item.includes(title))) || {}).label;

test('restore tests answered Sometimes sit in their own board group, not under Partly in place', () => {
    const metadata = v2();
    const summary = view.boardSummary(assessment(metadata, { [RESTORE]: 'ad_hoc' }), metadata, []);
    expect(groupOf(summary, 'restore tests')).toBe('Done sometimes, not written down or checked');
    expect(summary.text).toContain('Done sometimes, not written down or checked:\n- Data Recovery: restore tests');
    expect(summary.text).not.toContain('Partly in place:');
});

test('a true Partly answer, and a text-code login method, stay under Partly in place', () => {
    const metadata = v2();
    const summary = view.boardSummary(assessment(metadata, { [RESTORE]: 'partly', [METHOD]: 'mfa_text_code' }), metadata, []);
    expect(groupOf(summary, 'restore tests')).toBe('Partly in place');
    expect(groupOf(summary, 'method')).toBe('Partly in place');
    expect(summary.text).not.toContain('Done sometimes');
});

test('both restore rows in the insurer pack use the Sometimes wording for ad_hoc, and Partly keeps its own', () => {
    const metadata = v2();
    const pack = answer => buildQuestionnaireAnswerPack(assessment(metadata, { [RESTORE]: answer })).items
        .filter(item => item.sourceQuestionId === RESTORE).map(item => item.answer);
    const sometimes = pack('ad_hoc');
    expect(sometimes.length).toBeGreaterThan(0);
    sometimes.forEach(text => { expect(text).toMatch(/^Only sometimes\. We have not checked this consistently/); expect(text).not.toMatch(/partly/i); });
    pack('partly').forEach(text => expect(text).toMatch(/partly/i));
});
