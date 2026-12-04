'use strict';
const { completedPlanAnswer } = require('../api/shared/protectedAssets/ncscQuestionnaire');
const { buildFixtures } = require('../scripts/build-ncsc-questionnaire-preview');
const { allResponses } = require('./fixtures/ncscAssessmentFixture');
const { metadata, tenants } = buildFixtures(allResponses('no'));
const tenant = tenants[0], org = tenant.model.context.organisationId;
const detail = tenant.assessments.find(row => row.status === 'submitted');
const source = { assessmentId: detail.assessmentId, assessmentRevision: 'rev-' + detail.revision,
    scoreAsOf: detail.submission.submittedAt, evaluationOutputSha256: detail.submission.evaluation.outputSha256 };
const question = metadata.questions[0];
const action = { itemId: question.id, controlId: question.controlId, status: 'completed', rationale: { kind: 'implementation' } };
test('a confirmed implementation action resolves the full-credit option on its own sealed source', () => {
    expect(completedPlanAnswer(detail, metadata, org, source, action)).toEqual({
        question: question.smallBusiness.question, label: 'Yes', response: { itemId: question.id, optionId: 'yes', rationale: null } });
});
test.each([[{ assessmentRevision: 'rev-99' }, {}], [{ assessmentId: 'older' }, {}], [{ evaluationOutputSha256: 'f'.repeat(64) }, {}],
    [{}, { status: 'open' }], [{}, { controlId: 'other' }], [{}, { rationale: { kind: 'evidence' } }]])('unmatched source or action stays silent', (s, a) => {
    expect(completedPlanAnswer(detail, metadata, org, { ...source, ...s }, { ...action, ...a })).toBeNull();
});
test('another organisation or metadata profile stays silent', () => {
    expect(completedPlanAnswer(detail, metadata, 'another-org', source, action)).toBeNull();
    expect(completedPlanAnswer(detail, { ...metadata, profileRef: { ...metadata.profileRef, catalogueSha256: 'f'.repeat(64) } }, org, source, action)).toBeNull();
});

test.each(['new head', 'org switch', 'conflict', 'uncertain', 'invalid receipt'])('explicit acceptance rechecks the source, sends at most once: %s', async scenario => {
    const { completedAnswerOffer } = require('../api/shared/protectedAssets/ncscQuestionnaire');
    let active = true;
    const live = jest.fn().mockResolvedValueOnce({ current: detail }).mockImplementationOnce(async () => {
        if (scenario === 'org switch') active = false;
        return { current: scenario === 'new head' ? { ...detail, assessmentId: 'successor' } : detail };
    });
    const amend = jest.fn(async () => {
        if (scenario === 'conflict' || scenario === 'uncertain') throw Error(scenario);
        return { schemaVersion: 1, action: 'amend', supersedesAssessmentId: 'wrong-source', assessment: detail };
    });
    let sequence = 0;
    const offer = await completedAnswerOffer({ live, amend }, [metadata], org, source, action, () => active, () => 'fixture-' + ++sequence);
    expect(amend).not.toHaveBeenCalled();
    const errorExpected = ['conflict', 'uncertain'].includes(scenario);
    if (errorExpected) await expect(offer.apply()).rejects.toThrow(scenario);
    else expect(await offer.apply()).toBe(false);
    expect(await offer.apply()).toBe(false);
    expect(live.mock.calls).toEqual([[{ view: 'current' }], [{ view: 'current' }]]);
    if (['new head', 'org switch'].includes(scenario)) expect(amend).not.toHaveBeenCalled();
    else expect(amend.mock.calls).toEqual([[detail.assessmentId, { assessmentId: 'fixture-1', idempotencyKey: 'fixture-2',
        expectedRevision: detail.revision, responses: [{ itemId: question.id, optionId: 'yes', rationale: null }] }]]);
});
