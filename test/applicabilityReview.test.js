'use strict';

// #1008 review of not applicable answers: the pure rules, the service
// normaliser and the flagged route. The durable path runs in the native suite.
const review = require('../api/shared/assessmentLifecycle/applicabilityReview');
const { createNcscAssessmentHandlers } = require('../api/shared/ncscAssessmentHandlers');
const { normaliseNcscApplicabilityDecision } = require('../api/shared/ncscAssessmentService');

const ME = '11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333:44444444-4444-4444-8444-444444444444';
const QUESTIONS = ['NF-NCSC-MCSS-RM-01-Q1', 'NF-NCSC-MCSS-PA-01-Q1', 'NF-NCSC-CC-NS-01-Q1'];
const sha = digit => digit.repeat(64);
function envelope(status = 'submitted') {
    return { state: { status, responses: [
        { itemId: 'NF-NCSC-CC-NS-01-Q1', optionId: 'not_applicable', applicabilityRationaleSha256: sha('a') },
        { itemId: 'NF-NCSC-MCSS-RM-01-Q1', optionId: 'yes', applicabilityRationaleSha256: null },
        { itemId: 'NF-NCSC-MCSS-PA-01-Q1', optionId: 'not_applicable', applicabilityRationaleSha256: sha('b') }] },
    rationales: [{ itemId: 'NF-NCSC-CC-NS-01-Q1', sha256: sha('a'), body: { text: 'No office network.' } },
        { itemId: 'NF-NCSC-MCSS-PA-01-Q1', sha256: sha('b'), body: { text: 'We have no computers.' } }] };
}

describe('#1008 Not applicable review rules', () => {
    test('lists only Not applicable answers of a submitted assessment, in question order, with their reasons', () => {
        expect(review.claimedNotApplicable(envelope(), QUESTIONS)).toEqual([
            { itemId: 'NF-NCSC-MCSS-PA-01-Q1', rationaleSha256: sha('b'), rationale: 'We have no computers.' },
            { itemId: 'NF-NCSC-CC-NS-01-Q1', rationaleSha256: sha('a'), rationale: 'No office network.' }]);
        expect(() => review.claimedNotApplicable(envelope('in-progress'), QUESTIONS)).toThrow(expect.objectContaining({ code: 'ncsc_state_conflict', statusCode: 409 }));
        const broken = envelope(); broken.rationales[0].sha256 = sha('c');
        expect(() => review.claimedNotApplicable(broken, QUESTIONS)).toThrow(expect.objectContaining({ code: 'ncsc_state_conflict' }));
    });

    test('the latest decision applies while it names the same reason; critical questions are not approvable', () => {
        const claims = review.claimedNotApplicable(envelope(), QUESTIONS);
        const result = review.projectApplicabilityReview('assessment-1', claims, [
            { itemId: 'NF-NCSC-CC-NS-01-Q1', rationaleSha256: sha('a'), decision: 'rejected', decidedAt: '2026-12-05T01:00:00.000Z', decidedBy: OTHER },
            { itemId: 'NF-NCSC-CC-NS-01-Q1', rationaleSha256: sha('a'), decision: 'approved', decidedAt: '2026-12-05T02:00:00.000Z', decidedBy: ME },
            // A decision on an earlier reason no longer applies.
            { itemId: 'NF-NCSC-MCSS-PA-01-Q1', rationaleSha256: sha('9'), decision: 'rejected', decidedAt: '2026-12-05T03:00:00.000Z', decidedBy: ME }], ME);
        expect(result).toEqual({ schemaVersion: 1, assessmentId: 'assessment-1', items: [
            { itemId: 'NF-NCSC-MCSS-PA-01-Q1', rationale: { text: 'We have no computers.' }, approvable: false, review: null },
            { itemId: 'NF-NCSC-CC-NS-01-Q1', rationale: { text: 'No office network.' }, approvable: true,
                review: { decision: 'approved', decidedAt: '2026-12-05T02:00:00.000Z', decidedByYou: true } }] });
        expect(review.NOT_APPROVABLE_ITEM_IDS).toEqual(['NF-NCSC-MCSS-PA-01-Q1', 'NF-NCSC-MCSS-MF-01-Q1',
            'NF-NCSC-MCSS-DR-01-Q1', 'NF-NCSC-MCSS-DR-01-Q2', 'NF-NCSC-CC-SV-01-Q1']);
    });

    test('a decision needs a Not applicable answer, and a critical one can only be rejected', () => {
        const claims = review.claimedNotApplicable(envelope(), QUESTIONS);
        expect(review.selectDecisionClaim(claims, { itemId: 'NF-NCSC-CC-NS-01-Q1', decision: 'approved' }).rationaleSha256).toBe(sha('a'));
        expect(review.selectDecisionClaim(claims, { itemId: 'NF-NCSC-MCSS-PA-01-Q1', decision: 'rejected' }).rationaleSha256).toBe(sha('b'));
        expect(() => review.selectDecisionClaim(claims, { itemId: 'NF-NCSC-MCSS-PA-01-Q1', decision: 'approved' })).toThrow(expect.objectContaining({ code: 'ncsc_state_conflict' }));
        expect(() => review.selectDecisionClaim(claims, { itemId: 'NF-NCSC-MCSS-RM-01-Q1', decision: 'rejected' })).toThrow(expect.objectContaining({ code: 'ncsc_state_conflict' }));
        expect(() => normaliseNcscApplicabilityDecision({ assessmentId: 'a-1', itemId: 'q1', decision: 'maybe' })).toThrow(expect.objectContaining({ code: 'ncsc_input_invalid' }));
        expect(() => normaliseNcscApplicabilityDecision({ assessmentId: 'a-1', itemId: 'q1', decision: 'approved', extra: 1 })).toThrow(expect.objectContaining({ code: 'ncsc_input_invalid' }));
    });
});

describe('#1008 applicability route', () => {
    function harness(reviewEnabled, guard = true) {
        const service = { list: jest.fn(), read: jest.fn(), execute: jest.fn(),
            applicability: jest.fn(async (_request, selector) => ({ schemaVersion: 1, ...selector, items: [] })),
            decideApplicability: jest.fn(async (_request, command) => ({ schemaVersion: 1, action: 'applicability', ...command })) };
        const guardMutation = jest.fn(() => guard);
        return { service, guardMutation, handlers: createNcscAssessmentHandlers({ service, guardMutation, ...(reviewEnabled ? { reviewEnabled } : {}) }) };
    }
    const body = () => ({ schemaVersion: 1, itemId: 'NF-NCSC-CC-NS-01-Q1', decision: 'approved' });

    test('is a 404 while the flag is off, and never reaches the service', async () => {
        const h = harness(false);
        expect((await h.handlers.handleRequest({ method: 'GET' }, 'assessment-1/applicability')).status).toBe(404);
        expect((await h.handlers.handleRequest({ method: 'POST', body: body() }, 'assessment-1/applicability')).status).toBe(404);
        expect(h.service.applicability).not.toHaveBeenCalled(); expect(h.service.decideApplicability).not.toHaveBeenCalled();
        expect(h.guardMutation).not.toHaveBeenCalled();
    });

    test('lists with GET and decides with POST after the mutation guard', async () => {
        const h = harness(true);
        const listed = await h.handlers.handleRequest({ method: 'GET' }, 'assessment-1/applicability');
        expect(listed.status).toBe(200);
        expect(h.service.applicability).toHaveBeenCalledWith(expect.anything(), { assessmentId: 'assessment-1' });
        const decided = await h.handlers.handleRequest({ method: 'POST', body: body() }, 'assessment-1/applicability');
        expect(decided.status).toBe(200);
        expect(h.guardMutation).toHaveBeenCalledTimes(1);
        expect(h.service.decideApplicability).toHaveBeenCalledWith(expect.anything(),
            { assessmentId: 'assessment-1', itemId: 'NF-NCSC-CC-NS-01-Q1', decision: 'approved' });
    });

    test('refuses a denied guard, a bad body and other methods', async () => {
        const denied = harness(true, false);
        expect((await denied.handlers.handleRequest({ method: 'POST', body: body() }, 'assessment-1/applicability')).body).toEqual({ code: 'ncsc_access_denied' });
        expect(denied.service.decideApplicability).not.toHaveBeenCalled();
        const h = harness(true);
        for (const bad of [{ ...body(), schemaVersion: 2 }, { ...body(), decision: 'pending' }, { schemaVersion: 1, itemId: 'q1' }]) {
            expect((await h.handlers.handleRequest({ method: 'POST', body: bad }, 'assessment-1/applicability')).body).toEqual({ code: 'ncsc_input_invalid' });
        }
        expect((await h.handlers.handleRequest({ method: 'PUT', body: body() }, 'assessment-1/applicability')).status).toBe(405);
        expect((await h.handlers.handleRequest({ method: 'GET', query: { extra: '1' } }, 'assessment-1/applicability')).body).toEqual({ code: 'ncsc_input_invalid' });
        expect(h.service.decideApplicability).not.toHaveBeenCalled();
    });
});
