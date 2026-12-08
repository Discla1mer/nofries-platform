'use strict';
const { copy, fields, uuid, instant } = require('../appLifecycle/dashboardRuntimeRecords');
const { loadScopeProfile, withinReview, ReviewQueueError } = require('./reviewAccess');
const invalid = () => new ReviewQueueError('obligation_review_input_invalid', 400);
const conflict = () => new ReviewQueueError('obligation_review_conflict', 409);

function command(input) {
    try {
        const value = fields(copy(input, 2048), ['requirementId','id','version','reviewId','expectedReviewId','observedOn']);
        uuid(value.requirementId); uuid(value.reviewId);
        if (value.expectedReviewId !== null) uuid(value.expectedReviewId);
        if (typeof value.id !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,95}$/.test(value.id) ||
            typeof value.version !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,39}$/.test(value.version) ||
            typeof value.observedOn !== 'string') throw invalid();
        instant(value.observedOn + 'T00:00:00.000Z');
        return value;
    } catch { throw invalid(); }
}
// The input has no reviewer, time of review or proof-class selector. A document
// or system observation requires a different trusted source. All queries run
// under the same tenant write lock taken before loading paid-plan decisions.
async function recordSelfReportedReview(dependencies, context, input) {
    const op = command(input);
    return withinReview(dependencies, context, 'assessment.write', async (tx, at) => {
        if (op.observedOn > at.slice(0, 10)) throw invalid();
        const { tenantId, organisationId } = context.scope;
        const pair = [tenantId,organisationId,op.requirementId,op.id,op.version];
        const existing = await tx.query(`SELECT requirement_id::text, obligation_id, edition, proof_kind,
            reviewed_by, to_char(observed_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS observed_on
            FROM nofries.dashboard_obligation_reviews WHERE tenant_id=$1 AND organisation_id=$2 AND review_id=$3`,
        [tenantId,organisationId,op.reviewId]);
        const row = existing.rows[0];
        if (row) {
            if (row.requirement_id !== op.requirementId || row.obligation_id !== op.id || row.edition !== op.version ||
                row.proof_kind !== 'self_reported' || row.reviewed_by !== context.identity.subjectKey || row.observed_on !== op.observedOn) throw conflict();
            return { result: { reviewId: op.reviewId }, auditRequired: false };
        }
        const previous = await tx.query(`SELECT (SELECT r.review_id::text FROM nofries.dashboard_obligation_reviews r
            WHERE (r.tenant_id,r.organisation_id,r.requirement_id,r.obligation_id,r.edition) =
                  (l.tenant_id,l.organisation_id,l.requirement_id,l.obligation_id,l.edition)
            ORDER BY r.reviewed_at DESC,r.review_id DESC LIMIT 1) AS latest
            FROM nofries.dashboard_obligation_links l WHERE tenant_id=$1 AND organisation_id=$2 AND requirement_id=$3
            AND obligation_id=$4 AND edition=$5`, pair);
        if (!previous.rows.length) throw new ReviewQueueError('obligation_link_not_found', 404);
        if (previous.rows[0].latest !== op.expectedReviewId) throw conflict();
        const profile = await loadScopeProfile(tx, context.scope), asOf = at.slice(0, 10);
        const decision = dependencies.decide({ id: op.id, version: op.version }, profile, asOf);
        if (!decision || decision.id !== op.id || decision.version !== op.version || decision.asOf !== asOf || decision.status !== 'applies') {
            throw new ReviewQueueError('obligation_scope_unconfirmed', 409);
        }
        await tx.query(`INSERT INTO nofries.dashboard_obligation_reviews
            (tenant_id,organisation_id,requirement_id,obligation_id,edition,review_id,proof_kind,observed_at)
            VALUES ($1,$2,$3,$4,$5,$6,'self_reported',$7::timestamptz)`, [...pair,op.reviewId,op.observedOn + 'T00:00:00.000Z']);
        return { result: { reviewId: op.reviewId }, auditRequired: true };
    });
}
module.exports = { recordSelfReportedReview };
