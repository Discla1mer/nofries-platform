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
        const existing = await tx.query(`SELECT r.requirement_id::text, r.obligation_id, r.edition, r.proof_kind,
            r.reviewed_by, to_char(r.observed_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS observed_on,
            (SELECT prev.review_id::text FROM nofries.dashboard_obligation_reviews prev
             WHERE (prev.tenant_id, prev.organisation_id, prev.requirement_id, prev.obligation_id, prev.edition)
                 = (r.tenant_id, r.organisation_id, r.requirement_id, r.obligation_id, r.edition)
               AND (prev.reviewed_at, prev.review_id) < (r.reviewed_at, r.review_id)
             ORDER BY prev.reviewed_at DESC, prev.review_id DESC LIMIT 1) AS predecessor
            FROM nofries.dashboard_obligation_reviews r WHERE r.tenant_id=$1 AND r.organisation_id=$2 AND r.review_id=$3`,
        [tenantId, organisationId, op.reviewId]);
        const row = existing.rows[0];
        if (row) {
            if (row.requirement_id !== op.requirementId || row.obligation_id !== op.id || row.edition !== op.version ||
                row.proof_kind !== 'self_reported' || row.reviewed_by !== context.identity.subjectKey ||
                row.observed_on !== op.observedOn || row.predecessor !== op.expectedReviewId) throw conflict();
            return { result: { reviewId: op.reviewId }, auditRequired: false };
        }

        const previous = await tx.query(`SELECT last.review_id::text AS latest, last.reviewed_at::text AS stamp
            FROM nofries.dashboard_obligation_links l
            LEFT JOIN LATERAL (SELECT r.review_id, r.reviewed_at FROM nofries.dashboard_obligation_reviews r
                WHERE (r.tenant_id,r.organisation_id,r.requirement_id,r.obligation_id,r.edition) =
                      (l.tenant_id,l.organisation_id,l.requirement_id,l.obligation_id,l.edition)
                ORDER BY r.reviewed_at DESC,r.review_id DESC LIMIT 1) last ON true
            WHERE l.tenant_id=$1 AND l.organisation_id=$2 AND l.requirement_id=$3
              AND l.obligation_id=$4 AND l.edition=$5`, pair);
        if (!previous.rows.length) throw new ReviewQueueError('obligation_link_not_found', 404);
        const { latest, stamp } = previous.rows[0];
        if (latest !== op.expectedReviewId) throw conflict();
        const profile = await loadScopeProfile(tx, context.scope), asOf = at.slice(0, 10);
        const decision = dependencies.decide({ id: op.id, version: op.version }, profile, asOf);
        if (!decision || decision.id !== op.id || decision.version !== op.version || decision.asOf !== asOf || decision.status !== 'applies') {
            throw new ReviewQueueError('obligation_scope_unconfirmed', 409);
        }
        // Preserve the append order even if the database clock moves backwards.
        // The tenant lock serializes writers; a failed check rolls back the insert.
        const inserted = await tx.query(`INSERT INTO nofries.dashboard_obligation_reviews
            (tenant_id,organisation_id,requirement_id,obligation_id,edition,review_id,proof_kind,observed_at)
            VALUES ($1,$2,$3,$4,$5,$6,'self_reported',$7::timestamptz)
            RETURNING $8::timestamptz IS NULL OR (reviewed_at,review_id) > ($8::timestamptz,$9::uuid) AS appended`,
        [...pair, op.reviewId, op.observedOn + 'T00:00:00.000Z', stamp, latest]);
        if (!inserted.rows[0].appended) throw conflict();
        return { result: { reviewId: op.reviewId }, auditRequired: true };
    });
}
module.exports = { recordSelfReportedReview };
