'use strict';

const crypto = require('node:crypto');

// #1008 Review of not applicable answers (storage and API step). An authorised
// editor approves or rejects each Not applicable answer on a submitted NCSC
// assessment. A decision names the answer's stored reason (its record digest),
// so a changed reason needs a new decision. Step 2 (scoring): when an answer
// is carried into the next sealed assessment (amend), an approved decision is
// scored through the evaluator's approved Not applicable path, and a rejected
// one goes back to needing an answer: it is carried as "I don't know".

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

/** Off unless the environment says exactly `true`; the routes use the same flag. */
function applicabilityReviewEnabled(env = process.env) {
    return Boolean(env) && env.NOFRIES_NA_REVIEW_ENABLED === 'true';
}

function latestDecisions(rows, before = null) {
    const latest = new Map();
    rows.forEach(row => {
        if (!DECISIONS.includes(row.decision) || !SHA256.test(row.rationaleSha256)) conflict();
        if (before !== null && !(row.decidedAt < before)) return;
        const earlier = latest.get(row.itemId);
        if (!earlier || earlier.decidedAt < row.decidedAt) latest.set(row.itemId, row);
    });
    return latest;
}

/** The latest decision per answer, applied only while it names the same reason. */
function projectApplicabilityReview(assessmentId, claims, rows, subjectKey) {
    const latest = latestDecisions(rows);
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

/** Step 2: the reviews of a superseded assessment that carry into its successor's
 * seal at `submittedAt`. Per answer the successor keeps with the same reason
 * text, the latest decision made on the source before that time applies while it
 * names the source's reason; without one, an approval the source was itself
 * scored with (`sealed`, from an earlier amend) carries on. Returns the approvals
 * to score as approved Not applicable (never a critical question; none when
 * `approvals` is false), each with a decision id bound to the reviewed
 * assessment, reason and decision, and the rejected answers.
 */
function carriedReviews(sourceAssessmentId, claims, rows, answers, submittedAt, approvals, sealed = []) {
    const latest = latestDecisions(rows, submittedAt), earlier = new Map(sealed.map(row => [row.itemId, row]));
    const decisions = [], rejected = [];
    for (const claim of claims) {
        const row = latest.get(claim.itemId), answer = answers.get(claim.itemId);
        if (answer?.rationale?.text !== claim.rationale) continue;
        const current = row && row.rationaleSha256 === claim.rationaleSha256 ? row : null;
        if (current?.decision === 'rejected') { rejected.push(claim.itemId); continue; }
        if (!approvals || NOT_APPROVABLE_ITEM_IDS.includes(claim.itemId)) continue;
        if (current) {
            const decisionId = 'na-review-' + crypto.createHash('sha256').update(JSON.stringify(['nofries:na-review:v1',
                sourceAssessmentId, claim.itemId, claim.rationaleSha256, current.decidedBy, current.decidedAt])).digest('hex');
            decisions.push({ itemId: claim.itemId, decisionId, approvedBy: current.decidedBy, approvedAt: current.decidedAt });
        } else if (earlier.has(claim.itemId)) {
            const { itemId, decisionId, approvedBy, approvedAt } = earlier.get(claim.itemId);
            decisions.push({ itemId, decisionId, approvedBy, approvedAt });
        }
    }
    decisions.sort((a, b) => a.itemId < b.itemId ? -1 : 1);
    return { decisions, rejected };
}

module.exports = { ApplicabilityReviewError, DECISIONS, NOT_APPROVABLE_ITEM_IDS, applicabilityReviewEnabled,
    carriedReviews, claimedNotApplicable, projectApplicabilityReview, selectDecisionClaim };
