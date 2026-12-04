'use strict';

// #661: a consultant's copy of the provider summary carries no No Fries help lines;
// a company account's copy keeps them.
const questionnaire = require('../api/shared/protectedAssets/ncscQuestionnaire');
const { createNcscQuestionnaireMetadataV2: v2 } = require('../api/shared/ncscQuestionnaireMetadata');

const metadata = v2();
const assessment = { scopePopulation: { description: 'Synthetic scope.' }, submission: { submittedAt: '2026-12-04T00:00:00.000Z' },
    responses: metadata.questions.map((question, index) => ({ itemId: question.id,
        optionId: question.id === 'NF-NCSC-MCSS-MF-01-Q2' ? 'mfa_key' : index % 3 === 0 ? 'unknown' : index % 3 === 1 ? 'not_applicable' : 'no' })) };

test('consultant copy has no No Fries help lines; company copy keeps them', () => {
    const company = questionnaire.providerSummary(assessment, metadata, []).text;
    const consultant = questionnaire.providerSummary(assessment, metadata, [], true).text;
    expect(company).toContain('Not sure? No Fries can check what is in place with you.');
    expect(company).toContain('Not sure this applies? No Fries can confirm it with you.');
    expect(consultant).not.toMatch(/No Fries/);
    expect(consultant).toContain('Not sure? Check what is in place.');
    expect(consultant).toContain('Not sure this applies? Confirm it before relying on it.');
});
