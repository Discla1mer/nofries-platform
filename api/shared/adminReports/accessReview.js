'use strict';

const { fields, hash, uuid, digest } = require('../appLifecycle/dashboardRuntimeRecords');
const { reviewScope } = require('./confirmedImport');
const { EvidenceMetadataError } = require('../evidenceMetadataService');

const operation = 'access_review.sign';
const validated = new WeakSet();
const nzDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Pacific/Auckland' });

function command(input) {
    const sign = input.action === 'sign';
    fields(input, ['action', 'operationId', ...(sign ? ['confirmed', 'reviewDigest', 'recordSha256'] : [])]);
    uuid(input.operationId);
    if (sign) {
        digest(input.reviewDigest);
        digest(input.recordSha256);
        if (input.confirmed !== true) throw new Error('invalid_review');
    } else if (input.action !== 'start') throw new Error('invalid_review');
    const result = Object.freeze({ ...input });
    validated.add(result);
    return result;
}

// The audit ID binds the private JSON record to the existing evidence event.
// No account reference, filename or decision is stored in the activity log.
function auditEventId(scope, key) {
    const hex = hash({ purpose: 'access-review-event-v1', ...scope, ...key });
    return [hex.slice(0, 8), hex.slice(8, 12), '8' + hex.slice(13, 16), 'a' + hex.slice(17, 20), hex.slice(20, 32)].join('-');
}
function auditKey(context, input) {
    return { subjectKey: context.identity.subjectKey, operationId: input.operationId, recordSha256: input.recordSha256 };
}

async function review(pair, context, input) {
    if (!validated.has(input)) throw new EvidenceMetadataError('evidence_input_invalid', 400);
    const { tenantId, organisationId } = context.scope;
    const { operationId } = input;
    return pair.database.withTenantTransaction(tenantId, async (tx, scopeDigest) => {
        const today = nzDay.format(new Date(pair.clock()));
        const reviewDigest = hash({ purpose: 'access-review-start-v1', scopeDigest, operationId, today });
        if (input.action === 'start') return {
            operationId, reviewDigest, today,
            organisationCode: hash(['access-review-org-v1', tenantId, organisationId]).slice(0, 24),
            reviewerCode: hash(['access-review-actor-v1', tenantId, organisationId, context.identity.subjectKey]).slice(0, 16)
        };
        if (reviewDigest !== input.reviewDigest) throw new EvidenceMetadataError('evidence_import_conflict', 409);
        const event = pair.audit.createEvent(context, { action: 'evidence.link', module: 'evidence', result: 'succeeded' });
        // Recover an uncertain response only for this actor and this exact record.
        const previous = (await tx.query(`SELECT occurred_at FROM nofries.dashboard_runtime_audit
            WHERE tenant_id=$1 AND organisation_id=$2 AND event_id=$3 AND payload->>'actorSubjectKey'=$4
            AND event_type='dashboard.operation' AND payload->>'action'='evidence.link'
            AND payload->>'module'='evidence' AND payload->>'result'='succeeded'`,
        [tenantId, organisationId, event.eventId, context.identity.subjectKey])).rows[0];
        if (!previous) await pair.audit.writeEvent(event);
        return { operationId, recordSha256: input.recordSha256, eventId: event.eventId,
            signedAt: previous ? previous.occurred_at.toISOString() : event.occurredAt };
    });
}

module.exports = { operation, command, reviewScope, auditEventId, auditKey, review };
