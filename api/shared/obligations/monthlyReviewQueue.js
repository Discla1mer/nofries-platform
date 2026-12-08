'use strict';

const { requireTenantRequestContext } = require('../appLifecycle/tenantRequestContext');
const { resolveAssessmentAccess } = require('../appLifecycle/dashboardResourceAuthority');
const { dataStorage } = require('../appLifecycle/postgresDashboardBootstrap');
const { paidSnapshot, tuples, sameTuple } = require('../appLifecycle/paidFrameworkDecisions');
const FEATURE = 'monthly_obligation_review';
const PAGE_SIZE = 50;
const PROFILE = `SELECT sector, activities, data_kinds AS "dataKinds", hosting, support,
    au_presence AS "auPresence", turnover FROM nofries.dashboard_obligation_profiles
    WHERE tenant_id = $1 AND organisation_id = $2`;

// The calendar anniversary clamps to the last day of a shorter month. Calculate
// calendar dates in UTC, independently of PostgreSQL's session time zone.
const DUE = `SELECT l.requirement_id::text AS "requirementId", l.obligation_id AS id, l.edition AS version,
    r.proof_kind AS "proofKind", r.reviewed_by = $3 AS "reviewedByMe",
    to_char(r.observed_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS "observedOn",
    to_char(r.reviewed_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS "reviewedOn",
    $4::date - (r.observed_at AT TIME ZONE 'UTC')::date AS "proofAgeDays",
    to_char((r.reviewed_at AT TIME ZONE 'UTC')::date + interval '1 month','YYYY-MM-DD') AS "dueOn"
    FROM nofries.dashboard_obligation_links l
    LEFT JOIN LATERAL (
        SELECT proof_kind, reviewed_by, reviewed_at, observed_at FROM nofries.dashboard_obligation_reviews
        WHERE tenant_id = l.tenant_id AND organisation_id = l.organisation_id AND requirement_id = l.requirement_id
        AND obligation_id = l.obligation_id AND edition = l.edition
        ORDER BY reviewed_at DESC, review_id DESC LIMIT 1
    ) r ON true
    WHERE l.tenant_id = $1 AND l.organisation_id = $2
    AND (r.reviewed_at IS NULL OR (r.reviewed_at AT TIME ZONE 'UTC')::date + interval '1 month' <= $4::date)
    AND ($5::uuid IS NULL OR (l.requirement_id,l.obligation_id,l.edition) > ($5::uuid,$6::text,$7::text))
    ORDER BY l.requirement_id,l.obligation_id,l.edition LIMIT 51`;

class ReviewQueueError extends Error {
    constructor(code, statusCode) { super(code); this.code = code; this.statusCode = statusCode; }
}
const denied = () => new ReviewQueueError('obligation_review_denied', 403);
const unavailable = () => new ReviewQueueError('obligation_review_unavailable', 503);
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
function checkAccess(snapshot, context, at) {
    try {
        if (snapshot.flags.enabled[FEATURE] === false) throw denied();
        // Both plan profiles must be current. A legacy single-profile purchase or
        // a revoked decision does not qualify this organisation for the workflow.
        return resolveAssessmentAccess(snapshot, context, 'assessment.read', at,
            active => tuples.every(pin => active.some(row => sameTuple(pin, row))));
    } catch { throw denied(); }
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
            kind: row.proofKind, observedOn: row.observedOn, ageDays: row.proofAgeDays,
            reviewedOn: row.reviewedOn, reviewedBy: row.reviewedByMe ? 'you' : 'colleague'
        };
        items.push({ ...ref, applicability: status, dueOn: row.dueOn, proof });
    }
    // Advance over filtered links as well, including a page with zero visible items.
    return { schemaVersion: 1, asOf, items, next: rows.length > PAGE_SIZE ? key(scanned.at(-1)) : null };
}

async function readMonthlyQueue({ database, clock, audit, decide }, contextInput, cursor = null) {
    const context = requireTenantRequestContext(contextInput);
    const after = cursorParts(cursor), { tenantId, organisationId } = context.scope;
    try {
        return await database.withTenantTransaction(tenantId, async tx => {
            const raw = await dataStorage.loadSnapshotForShare(tx, context.scope);
            const at = new Date(clock()).toISOString();
            const snapshot = await paidSnapshot(tx, context.scope, raw, at);
            const initial = checkAccess(snapshot, context, at);
            const asOf = at.slice(0, 10);
            const { rows: profiles } = await tx.query(PROFILE, [tenantId, organisationId]);
            const profile = Object.fromEntries(Object.entries(profiles[0] || {}).filter(([, value]) => value !== null));
            const { rows } = await tx.query(DUE, [tenantId, organisationId, context.identity.subjectKey, asOf, ...after]);
            const result = project(rows, profile, asOf, decide);
            await audit.writeEvent(audit.createEvent(context, { action: 'assessment.read', module: 'cyber_security', result: 'succeeded' }));
            const end = new Date(clock()).toISOString();
            if (end < at || checkAccess(snapshot, context, end).product.grantId !== initial.product.grantId) throw denied();
            return result;
        });
    } catch (error) {
        if (error instanceof ReviewQueueError) throw error;
        throw unavailable();
    }
}
module.exports = { readMonthlyQueue, FEATURE };
