'use strict';

// #1008 step 2: reviewed Not applicable answers in the next sealed assessment.
// The pure carry rule, the sealed envelope (store transitions and the real v2
// evaluator, no database) and the browser result model. The durable amend path
// runs in test/integration/ncscAssessmentPostgres.js.
const review = require('../api/shared/assessmentLifecycle/applicabilityReview');
const { validateNcscSupportingRecords, sealedApprovals, sealedDecisionRegistry } = require('../api/shared/assessmentLifecycle/ncscAssessmentSubmission');
const { makeVersion, stableIntent } = require('../api/shared/assessmentLifecycle/postgresNcscAssessmentStore');
const { ACCEPTED_NCSC_CONTEXT, NCSC_V2_CONTEXT } = require('../api/shared/assessmentEngine/ncscProfileSet');
const { normaliseNcscCommand, projectNcscDetail } = require('../api/shared/ncscAssessmentService');
const { createNcscQuestionnaireMetadataV2 } = require('../api/shared/ncscQuestionnaireMetadata');
const questionnaire = require('../api/shared/protectedAssets/ncscQuestionnaire');
const { ncscFixture, createClock, createContext, createCommand, saveCommand, submitCommand, clone, SUBJECT } = require('./fixtures/ncscAssessmentFixture');

const NETWORK = 'NF-NCSC-CC-NS-01-Q1', SUPPORT = 'NF-NCSC-CC-SU-01-Q1', PATCHING = 'NF-NCSC-MCSS-PA-01-Q1';
const REASON = 'Synthetic: outside the declared scope.';
const sha = digit => digit.repeat(64);
const AT = '2026-12-05T10:00:00.000Z';

let flag;
beforeEach(() => { flag = process.env.NOFRIES_NCSC_PROFILE_V2; process.env.NOFRIES_NCSC_PROFILE_V2 = 'true'; });
afterEach(() => { if (flag === undefined) delete process.env.NOFRIES_NCSC_PROFILE_V2; else process.env.NOFRIES_NCSC_PROFILE_V2 = flag; });

describe('#1008 step 2: which reviews carry into the next seal', () => {
    const claims = [{ itemId: PATCHING, rationaleSha256: sha('a'), rationale: REASON },
        { itemId: NETWORK, rationaleSha256: sha('b'), rationale: REASON },
        { itemId: SUPPORT, rationaleSha256: sha('c'), rationale: REASON }];
    const kept = new Map(claims.map(claim => [claim.itemId, { itemId: claim.itemId, optionId: 'not_applicable', rationale: { text: REASON } }]));
    const row = (itemId, decision, rationaleSha256, decidedAt = '2026-12-05T09:00:00.000Z') => ({ itemId, decision, rationaleSha256, decidedAt, decidedBy: SUBJECT });

    test('an approved non-critical answer becomes a decision; a critical one never does; a rejected one blocks', () => {
        const result = review.carriedReviews('source', claims, [row(PATCHING, 'approved', sha('a')), row(NETWORK, 'approved', sha('b')),
            row(SUPPORT, 'rejected', sha('c'))], kept, AT, true);
        expect(result).toEqual({ rejected: [SUPPORT], decisions: [{ itemId: NETWORK, decisionId: expect.stringMatching(/^na-review-[a-f0-9]{64}$/),
            approvedBy: SUBJECT, approvedAt: '2026-12-05T09:00:00.000Z' }] });
        // The id names the reviewed assessment, reason and decision.
        const again = review.carriedReviews('other-source', claims, [row(NETWORK, 'approved', sha('b'))], kept, AT, true);
        expect(again.decisions[0].decisionId).not.toBe(result.decisions[0].decisionId);
        expect(review.carriedReviews('source', claims, [row(PATCHING, 'rejected', sha('a'))], kept, AT, true).rejected).toEqual([PATCHING]);
    });

    test('a decision on an earlier reason, or for an answer whose reason changed, is ignored', () => {
        const changed = new Map(kept); changed.set(SUPPORT, { itemId: SUPPORT, optionId: 'not_applicable', rationale: { text: 'A new reason.' } });
        changed.set(NETWORK, { itemId: NETWORK, optionId: 'yes', rationale: null });
        expect(review.carriedReviews('source', claims, [row(PATCHING, 'rejected', sha('9')), row(NETWORK, 'approved', sha('b')),
            row(SUPPORT, 'rejected', sha('c'))], changed, AT, true)).toEqual({ decisions: [], rejected: [] });
    });

    test('only decisions made before the seal count; the latest of those wins', () => {
        const rows = [row(NETWORK, 'rejected', sha('b'), '2026-12-05T08:00:00.000Z'), row(NETWORK, 'approved', sha('b'), '2026-12-05T09:00:00.000Z'),
            row(NETWORK, 'rejected', sha('b'), AT), row(SUPPORT, 'approved', sha('c'), '2026-12-05T11:00:00.000Z')];
        const result = review.carriedReviews('source', claims, rows, kept, AT, true);
        expect(result.rejected).toEqual([]);
        expect(result.decisions.map(decision => [decision.itemId, decision.approvedAt])).toEqual([[NETWORK, '2026-12-05T09:00:00.000Z']]);
    });

    test('an approval the source was scored with carries on until a newer review on the source or a new reason', () => {
        const sealed = [{ itemId: NETWORK, decisionId: 'na-review-' + sha('e'), approvedBy: SUBJECT, approvedAt: '2026-12-01T09:00:00.000Z' },
            { itemId: PATCHING, decisionId: 'na-review-' + sha('f'), approvedBy: SUBJECT, approvedAt: '2026-12-01T09:00:00.000Z' }];
        expect(review.carriedReviews('source', claims, [], kept, AT, true, sealed).decisions).toEqual([sealed[0]]);
        expect(review.carriedReviews('source', claims, [row(NETWORK, 'rejected', sha('b'))], kept, AT, true, sealed))
            .toEqual({ decisions: [], rejected: [NETWORK] });
        const changed = new Map(kept); changed.set(NETWORK, { itemId: NETWORK, optionId: 'not_applicable', rationale: { text: 'A new reason.' } });
        expect(review.carriedReviews('source', claims, [], changed, AT, true, sealed).decisions).toEqual([]);
        expect(review.carriedReviews('source', claims, [], kept, AT, false, sealed).decisions).toEqual([]);
    });

    test('a profile that does not score approvals still reports a rejection; the flag is exactly true', () => {
        expect(review.carriedReviews('source', claims, [row(NETWORK, 'approved', sha('b')), row(SUPPORT, 'rejected', sha('c'))], kept, AT, false))
            .toEqual({ decisions: [], rejected: [SUPPORT] });
        expect(review.applicabilityReviewEnabled({ NOFRIES_NA_REVIEW_ENABLED: 'true' })).toBe(true);
        for (const value of [undefined, '', 'TRUE', '1', 'yes']) expect(review.applicabilityReviewEnabled({ NOFRIES_NA_REVIEW_ENABLED: value })).toBe(false);
        expect(ACCEPTED_NCSC_CONTEXT.approvesNotApplicable).toBe(false);
        expect(NCSC_V2_CONTEXT.approvesNotApplicable).toBe(true);
    });
});

describe('#1008 step 2: the sealed envelope names the approvals it was scored with', () => {
    const fixture = ncscFixture({ now: AT });
    const answers = (profile = NCSC_V2_CONTEXT) => profile.questionIds.map(itemId => [NETWORK, SUPPORT, PATCHING].includes(itemId)
        ? { itemId, optionId: 'not_applicable', rationale: { text: REASON } } : { itemId, optionId: itemId === 'NF-NCSC-MCSS-MF-01-Q2' ? 'mfa_key' : profile === NCSC_V2_CONTEXT ? 'partly' : 'partial', rationale: null });
    async function seal(decisions = [], assessmentId = 'successor', profile = NCSC_V2_CONTEXT) {
        const clock = createClock(AT), context = await createContext(fixture.scope, clock);
        let version = null;
        for (const input of [createCommand(assessmentId), saveCommand(assessmentId, 0, 'save-a', answers(profile)), submitCommand(assessmentId, 1)]) {
            const command = normaliseNcscCommand(input);
            version = makeVersion(stableIntent(context, command), command.idempotencyKey, version, fixture.state.tenantAggregate, clock.now(),
                profile, command.action === 'submit' ? decisions : []);
            clock.advance(1000);
        }
        return version;
    }
    const approval = (itemId = NETWORK, approvedAt = '2026-12-05T09:00:00.000Z') => ({ itemId, decisionId: 'na-review-' + sha('d'),
        approvedBy: SUBJECT, approvedAt });
    const atom = (version, itemId) => version.envelope.submission.evaluation.atoms.find(row => row.itemId === itemId);

    test('without approvals the version is exactly as before: a claimed answer and no decision input', async () => {
        const plain = await seal();
        expect(sealedApprovals(plain.envelope)).toEqual([]);
        expect(atom(plain, NETWORK)).toMatchObject({ responseOrigin: 'claimed_not_applicable', applicable: true, applicabilityDecisionId: null });
        expect(plain.envelope.submission.input.atomInputs.some(row => row.applicabilityDecision)).toBe(false);
    });

    test('an approved answer leaves the denominators; the critical and unreviewed ones do not change', async () => {
        const plain = await seal(), approved = await seal([approval()]);
        expect(sealedApprovals(approved.envelope)).toEqual([approval()]);
        expect(approved.envelope.submission.input.atomInputs.find(row => row.itemId === NETWORK).applicabilityDecision)
            .toMatchObject({ status: 'approved', assessmentId: 'successor', assessmentRevision: 'rev-2', approvedBy: SUBJECT });
        expect(atom(approved, NETWORK)).toMatchObject({ responseOrigin: 'approved_not_applicable', applicable: false,
            response: 'approved_not_applicable', lowerCreditUnits: 0, upperCreditUnits: 0, applicabilityDecisionId: expect.stringMatching(/^na-review-[a-f0-9]{64}$/) });
        for (const itemId of [SUPPORT, PATCHING]) expect(atom(approved, itemId)).toEqual(atom(plain, itemId));
        const before = plain.envelope.submission.evaluation.countsCompletion, after = approved.envelope.submission.evaluation.countsCompletion;
        expect(after).toMatchObject({ approvedNotApplicableAtoms: 1, applicableAtoms: before.applicableAtoms - 1,
            claimedNotApplicableAtoms: before.claimedNotApplicableAtoms - 1, completionDenominator: before.completionDenominator });
        expect(approved.envelope.submission.evaluation.evidence.denominator).toBe(plain.envelope.submission.evaluation.evidence.denominator - 1);
        expect(approved.envelope.submission.evaluation.provenance.applicabilityBasisSha256)
            .not.toBe(plain.envelope.submission.evaluation.provenance.applicabilityBasisSha256);
        // The result is reproducible from the stored envelope alone.
        expect(validateNcscSupportingRecords(clone(approved.envelope))).toEqual(approved.envelope);
    });

    test('a critical question, a decision after the seal, an unclaimed answer or the accepted profile are refused', async () => {
        await expect(seal([approval(PATCHING)])).rejects.toMatchObject({ code: 'ncsc_record_invalid' });
        await expect(seal([approval(NETWORK, '2026-12-05T10:00:02.000Z')])).rejects.toMatchObject({ code: 'ncsc_record_invalid' });
        await expect(seal([approval('NF-NCSC-MCSS-RM-01-Q1')])).rejects.toMatchObject({ code: 'ncsc_record_invalid' });
        await expect(seal([{ ...approval(), decisionId: 'other' }])).rejects.toMatchObject({ code: 'ncsc_record_invalid' });
        await expect(seal([approval()], 'accepted', ACCEPTED_NCSC_CONTEXT)).rejects.toMatchObject({ code: 'ncsc_record_invalid' });
        // A stored version cannot gain, lose or change an approval and still verify.
        const approved = await seal([approval()]);
        const stripped = clone(approved.envelope);
        delete stripped.submission.input.atomInputs.find(row => row.itemId === NETWORK).applicabilityDecision;
        expect(() => validateNcscSupportingRecords(stripped)).toThrow(expect.objectContaining({ code: 'ncsc_record_invalid' }));
        const moved = clone(approved.envelope);
        moved.submission.input.atomInputs.find(row => row.itemId === NETWORK).applicabilityDecision.approvedAt = '2026-12-05T09:00:01.000Z';
        expect(() => validateNcscSupportingRecords(moved)).toThrow(expect.objectContaining({ code: 'ncsc_record_invalid' }));
        const critical = clone(approved.envelope), decision = critical.submission.input.atomInputs.find(row => row.itemId === NETWORK).applicabilityDecision;
        critical.submission.input.atomInputs.find(row => row.itemId === PATCHING).applicabilityDecision = { ...decision, itemId: PATCHING };
        expect(() => validateNcscSupportingRecords(critical)).toThrow(expect.objectContaining({ code: 'ncsc_record_invalid' }));
    });

    test('an improvement plan made from the sealed input trusts exactly its approvals', async () => {
        const { createImprovementPlan } = require('../api/shared/improvementPlan/improvementPlanDomain');
        const approved = await seal([approval()]), input = clone(approved.envelope.submission.input);
        const scope = { tenantId: fixture.scope.tenantId, organisationId: fixture.scope.organisationId, planId: 'plan-1',
            actorSubjectKey: SUBJECT, createdAt: '2026-12-05T11:00:00.000Z' };
        const plan = () => createImprovementPlan(scope, input, { registry: NCSC_V2_CONTEXT.registry,
            applicabilityDecisionRegistry: sealedDecisionRegistry(input) }, NCSC_V2_CONTEXT.scoreContractVersion);
        expect(plan().proposals.some(row => row.itemId === NETWORK)).toBe(false);
        expect(() => createImprovementPlan(scope, input, { registry: NCSC_V2_CONTEXT.registry }, NCSC_V2_CONTEXT.scoreContractVersion)).toThrow();
        expect(sealedDecisionRegistry(clone((await seal()).envelope.submission.input))).toBeUndefined();
    });

    test('results say how many Not applicable answers a reviewer confirmed', async () => {
        const plain = await seal(), approved = await seal([approval()]);
        const base = questionnaire.resultModel(projectNcscDetail(plain), createNcscQuestionnaireMetadataV2(), fixture.scope.organisationId);
        const model = questionnaire.resultModel(projectNcscDetail(approved), createNcscQuestionnaireMetadataV2(), fixture.scope.organisationId);
        expect(base).toMatchObject({ notApplicable: 2, notApplicableConfirmed: 0, notApplicableConfirmedText: '' });
        expect(model).toMatchObject({ notApplicable: 2, notApplicableConfirmed: 1, unknown: base.unknown,
            notApplicableConfirmedText: '1 of them was confirmed by a reviewer.' });
        expect(model.attainment).toBe(base.attainment);
        expect(questionnaire.notApplicableLeftOut(2, 1)).toBe('2 questions marked not applicable, with your reason, are left out. 1 of them was confirmed by a reviewer.');
        expect(questionnaire.notApplicableLeftOut(1, 1)).toBe('1 question marked not applicable, with your reason, is left out. A reviewer confirmed it.');
        expect(questionnaire.notApplicableLeftOut(3)).toBe('3 questions marked not applicable, with your reason, are left out.');
        // An approval on a critical question is never shown as a result.
        const forged = clone(projectNcscDetail(approved)), critical = forged.submission.evaluation.atoms.find(row => row.itemId === PATCHING);
        Object.assign(critical, { responseOrigin: 'approved_not_applicable', applicable: false, response: 'approved_not_applicable' });
        expect(questionnaire.resultModel(forged, createNcscQuestionnaireMetadataV2(), fixture.scope.organisationId)).toBeNull();
    });
});
