'use strict';

// #1008 Review of not applicable answers (storage and API step). An authorised
// editor approves or rejects each Not applicable answer on a submitted NCSC
// assessment. A decision names the answer's stored reason (its record digest),
// so a changed reason needs a new decision. Decisions are records only in this
// step: scoring and the review screen follow in later steps of #1008.

// #873: the five critical questions. Not applicable on these cannot be approved,
// because no profile explicitly allows it; they can only be rejected.
const NOT_APPROVABLE_ITEM_IDS = Object.freeze(['NF-NCSC-MCSS-PA-01-Q1', 'NF-NCSC-MCSS-MF-01-Q1',
    'NF-NCSC-MCSS-DR-01-Q1', 'NF-NCSC-MCSS-DR-01-Q2', 'NF-NCSC-CC-SV-01-Q1']);
const DECISIONS = Object.freeze(['approved', 'rejected']);
const SHA256 = /^[a-f0-9]{64}$/;

class ApplicabilityReviewError extends Error {
    constructor(code, statusCode) {
        super(code); this.name = 'ApplicabilityReviewError'; this.code = code; this.statusCode = statusCode;
    }
}
function conflict() { throw new ApplicabilityReviewError('ncsc_state_conflict', 409); }
function invalid() { throw new ApplicabilityReviewError('ncsc_input_invalid', 400); }

/** The Not applicable answers of a submitted assessment, from its validated
 * envelope: `{ itemId, rationaleSha256, rationale }` in question order.
 */
function claimedNotApplicable(envelope, questionIds) {
    if (!envelope || envelope.state.status !== 'submitted') conflict();
    const rationales = new Map(envelope.rationales.map(row => [row.itemId, row]));
    const order = new Map(questionIds.map((id, index) => [id, index]));
    return envelope.state.responses.filter(row => row.applicabilityRationaleSha256 !== null).map(row => {
        const rationale = rationales.get(row.itemId);
        if (!rationale || rationale.sha256 !== row.applicabilityRationaleSha256 || !order.has(row.itemId)) conflict();
        return { itemId: row.itemId, rationaleSha256: row.applicabilityRationaleSha256, rationale: rationale.body.text };
    }).sort((left, right) => order.get(left.itemId) - order.get(right.itemId));
}

/** The latest decision per answer, applied only while it names the same reason. */
function projectApplicabilityReview(assessmentId, claims, rows, subjectKey) {
    const latest = new Map();
    rows.forEach(row => {
        if (!DECISIONS.includes(row.decision) || !SHA256.test(row.rationaleSha256)) conflict();
        const before = latest.get(row.itemId);
        if (!before || before.decidedAt < row.decidedAt) latest.set(row.itemId, row);
    });
    return Object.freeze({ schemaVersion: 1, assessmentId, items: Object.freeze(claims.map(claim => {
        const decided = latest.get(claim.itemId);
        const current = decided && decided.rationaleSha256 === claim.rationaleSha256 ? decided : null;
        return Object.freeze({ itemId: claim.itemId, rationale: Object.freeze({ text: claim.rationale }),
            approvable: !NOT_APPROVABLE_ITEM_IDS.includes(claim.itemId),
            review: current ? Object.freeze({ decision: current.decision, decidedAt: current.decidedAt,
                decidedByYou: current.decidedBy === subjectKey }) : null });
    })) });
}

/** The claim a decision applies to; refuses an answer that is not Not applicable
 * and the approval of a critical question.
 */
function selectDecisionClaim(claims, command) {
    if (!DECISIONS.includes(command.decision)) invalid();
    const claim = claims.find(row => row.itemId === command.itemId);
    if (!claim) conflict();
    if (command.decision === 'approved' && NOT_APPROVABLE_ITEM_IDS.includes(claim.itemId)) conflict();
    return claim;
}

module.exports = { ApplicabilityReviewError, DECISIONS, NOT_APPROVABLE_ITEM_IDS, claimedNotApplicable,
    projectApplicabilityReview, selectDecisionClaim };
