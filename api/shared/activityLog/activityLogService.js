'use strict';

// Settings > Activity (#734 B): the signed-in person's own recent changes in
// this organisation. Runs only inside the dashboard's locked, generation-bound
// tenant transaction, which sets nofries.tenant_id, organisation_id and
// subject_key; migration 0040's policy then returns only this person's
// dashboard.operation audit rows for this organisation. The query repeats the
// same filters so the result never depends on the policy alone.
const { requireTenantRequestContext } = require('../appLifecycle/tenantRequestContext');

const MAX_LISTED = 20;
const WINDOW_DAYS = 90;
// Changes only: reads (assessment.read, improvement.read, evidence.read) are not activity.
const LABELS = Object.freeze({
    'ncsc.create': 'Started an assessment',
    'ncsc.save': 'Saved assessment answers',
    'ncsc.submit': 'Submitted an assessment',
    'assessment.write': 'Changed assessment answers',
    'improvement.write': 'Changed the improvement plan',
    'organisation.manage': 'Changed organisation settings',
    'representative.record': 'Saved your contact details',
    'contact.request': 'Sent a request to No Fries'
});
const ACTIONS = Object.freeze(Object.keys(LABELS));
const AUDIT_ACTIONS = Object.freeze(ACTIONS.filter(action => !action.startsWith('ncsc.')));
// NCSC assessment changes are recorded as receipts (0004), not audit events;
// both sources use the same actor, organisation and time filters.
const LIST_SQL = `SELECT occurred_at, action, result FROM (
        SELECT occurred_at, payload->>'action' AS action, payload->>'result' AS result, event_id::text AS tiebreak
        FROM nofries.dashboard_runtime_audit
        WHERE event_type = 'dashboard.operation' AND tenant_id = $1 AND organisation_id = $2
            AND payload->>'actorSubjectKey' = $3 AND payload->>'action' = ANY($4::text[])
            AND payload->>'result' IN ('succeeded', 'denied', 'failed')
            AND occurred_at > now() - make_interval(days => ${WINDOW_DAYS})
        UNION ALL
        SELECT (payload->>'executionAt')::timestamptz, 'ncsc.' || (payload->>'action'), 'succeeded', idempotency_key
        FROM nofries.dashboard_ncsc_assessment_receipts
        WHERE tenant_id = $1 AND organisation_id = $2 AND payload->>'actorSubjectKey' = $3
            AND payload->>'action' IN ('create', 'save', 'submit')
            AND (payload->>'executionAt')::timestamptz > now() - make_interval(days => ${WINDOW_DAYS})
    ) activity ORDER BY occurred_at DESC, tiebreak DESC LIMIT ${MAX_LISTED}`;

class ActivityLogError extends Error {
    constructor(code = 'activity_unavailable', statusCode = 503) {
        super(code); this.name = 'ActivityLogError'; this.code = code; this.statusCode = statusCode;
    }
}

function entryFromRow(row) {
    const at = row && (row.occurred_at instanceof Date ? row.occurred_at : new Date(row.occurred_at));
    if (!row || !Object.prototype.hasOwnProperty.call(LABELS, row.action) || !at || !Number.isFinite(at.getTime()) ||
        !['succeeded', 'denied', 'failed'].includes(row.result)) throw new ActivityLogError();
    return Object.freeze({ at: at.toISOString(), action: row.action, result: row.result });
}

async function readActivity({ database, context: contextInput }) {
    const context = requireTenantRequestContext(contextInput);
    const { scope, identity } = context;
    return database.withTenantTransaction(scope.tenantId, async tx => {
        const { rows } = await tx.query(LIST_SQL, [scope.tenantId, scope.organisationId, identity.subjectKey, AUDIT_ACTIONS]);
        return Object.freeze({ schemaVersion: 1, windowDays: WINDOW_DAYS, entries: Object.freeze(rows.map(entryFromRow)) });
    });
}

module.exports = { ActivityLogError, LABELS, ACTIONS, MAX_LISTED, WINDOW_DAYS, LIST_SQL, readActivity };
