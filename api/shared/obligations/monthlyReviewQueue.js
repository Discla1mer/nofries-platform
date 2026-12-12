'use strict';

const { loadScopeProfile, requireReviewBinding, FEATURE, ReviewQueueError, withinReview, unavailable } = require('./reviewAccess');
const PAGE_SIZE = 50;
// The calendar anniversary clamps to the last day of a shorter month. Calculate
// calendar dates in UTC, independently of PostgreSQL's session time zone.
const LATEST = `SELECT l.requirement_id::text AS "requirementId", l.obligation_id AS id, l.edition AS version,
    r.review_id::text AS "reviewId", r.proof_kind AS "proofKind", r.reviewed_by = $3 AS "reviewedByMe",
    to_char(r.observed_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS "observedOn",
    to_char(r.reviewed_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS "reviewedOn",
    $4::date - (r.observed_at AT TIME ZONE 'UTC')::date AS "proofAgeDays",
    to_char((r.reviewed_at AT TIME ZONE 'UTC')::date + interval '1 month','YYYY-MM-DD') AS "dueOn"
    FROM nofries.dashboard_obligation_links l
    LEFT JOIN LATERAL (
        SELECT review_id, proof_kind, reviewed_by, reviewed_at, observed_at FROM nofries.dashboard_obligation_reviews
        WHERE tenant_id = l.tenant_id AND organisation_id = l.organisation_id AND requirement_id = l.requirement_id
        AND obligation_id = l.obligation_id AND edition = l.edition
        ORDER BY reviewed_at DESC, review_id DESC LIMIT 1
    ) r ON true
    WHERE l.tenant_id = $1 AND l.organisation_id = $2`;
const DUE = LATEST + `
    AND (r.reviewed_at IS NULL OR (r.reviewed_at AT TIME ZONE 'UTC')::date + interval '1 month' <= $4::date)
    AND ($5::uuid IS NULL OR (l.requirement_id,l.obligation_id,l.edition) > ($5::uuid,$6::text,$7::text))
    ORDER BY l.requirement_id,l.obligation_id,l.edition LIMIT 51`;

function cursorParts(cursor) {
    if (cursor === null) return [null, null, null];
    if (!cursor || Object.keys(cursor).sort().join(',') !== 'id,requirementId,version' ||
        typeof cursor.requirementId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(cursor.requirementId) ||
        typeof cursor.id !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,95}$/.test(cursor.id) ||
        typeof cursor.version !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,39}$/.test(cursor.version)) {
        throw new ReviewQueueError('obligation_review_cursor_invalid', 400);
    }
    return [cursor.requirementId, cursor.id, cursor.version];
}
function key(row) { return { requirementId: row.requirementId, id: row.id, version: row.version }; }
function project(rows, profile, asOf, decide) {
    const items = [], scanned = rows.slice(0, PAGE_SIZE);
    for (const row of scanned) {
        const ref = key(row);
        const decision = decide({ id: row.id, version: row.version }, profile, asOf);
        const status = decision === null ? 'edition_unavailable' : decision.status;
        if (decision !== null && (decision.id !== row.id || decision.version !== row.version || decision.asOf !== asOf ||
            !['applies', 'unknown', 'excluded', 'draft', 'future'].includes(status))) throw unavailable();
        if (['excluded', 'draft', 'future'].includes(status)) continue;
        const proof = row.proofKind === null ? null : {
            reviewId: row.reviewId, kind: row.proofKind, observedOn: row.observedOn, ageDays: row.proofAgeDays,
            reviewedOn: row.reviewedOn, reviewedBy: row.reviewedByMe ? 'you' : 'colleague'
        };
        items.push({ ...ref, applicability: status, dueOn: row.dueOn, proof });
    }
    // Advance over filtered links as well, including a page with zero visible items.
    return { schemaVersion: 1, asOf, items, next: rows.length > PAGE_SIZE ? key(scanned.at(-1)) : null };
}

async function readMonthlyQueue(dependencies, context, cursor = null) {
    const after = cursorParts(cursor);
    return withinReview(dependencies, context, 'assessment.read', async (tx, at) => {
        const { tenantId, organisationId } = context.scope;
        const asOf = at.slice(0, 10);
        const profile = await loadScopeProfile(tx, context.scope);
        const { rows } = await tx.query(DUE, [tenantId, organisationId, context.identity.subjectKey, asOf, ...after]);
        return { result: project(rows, profile, asOf, dependencies.decide), auditRequired: true };
    });
}
// A single confirmed link can support a comparison between monthly due dates.
// Keep the same scoped join and pinned decision. Do not disclose reviewer IDs.
async function readLinkedReview(deps, context, ref) {
    const key = cursorParts(ref);
    if (ref.version === 'latest' || !deps.catalogue.controlsFor({ id: ref.id, version: ref.version }).length) {
        throw new ReviewQueueError('obligation_edition_missing', 404);
    }
    return withinReview(deps, context, 'assessment.read', async (tx, at) => {
        await requireReviewBinding(tx, context);
        const { tenantId, organisationId } = context.scope, asOf = at.slice(0, 10);
        const profile = await loadScopeProfile(tx, context.scope);
        const decision = deps.decide({ id: ref.id, version: ref.version }, profile, asOf);
        const { rows } = await tx.query(LATEST + `
            AND l.requirement_id = $5 AND l.obligation_id = $6 AND l.edition = $7`,
        [tenantId, organisationId, context.identity.subjectKey, asOf, ...key]);
        const row = rows[0];
        const proof = row?.proofKind && decision?.status === 'applies' ? {
            kind: row.proofKind, observedOn: row.observedOn, dueOn: row.dueOn
        } : null;
        return { result: { ...ref, asOf, linked: Boolean(row), proof,
            applicability: decision?.status || 'edition_unavailable' }, auditRequired: true };
    });
}
module.exports = { readMonthlyQueue, readLinkedReview, FEATURE };
