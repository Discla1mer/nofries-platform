'use strict';

const { randomUUID } = require('node:crypto');
const { copy, fields, uuid, digest, hash, equal } = require('../appLifecycle/dashboardRuntimeRecords');
const { requireTenantRequestContext } = require('../appLifecycle/tenantRequestContext');
const { healthCatalogue, HealthProofError, lockHealthReview, uuidFromDigest } = require('./proofPackAccess');
const { supplierRule, prompts, makeDraft } = require('./supplierRequest');

const topics = Object.keys(prompts);
// The composer uses "backups"; the 0052 column is "backup".
const columns = topics.map(topic => topic === 'backups' ? 'backup' : topic);
const stored = `SELECT approved_by, requirement_id, obligation_id, edition, ${columns.join(',')}
    FROM nofries.dashboard_health_documents
    WHERE tenant_id=$1 AND organisation_id=$2 AND service_id=$3 AND document_id=$4 AND kind='request'`;
const insert = `INSERT INTO nofries.dashboard_health_documents
    (tenant_id, organisation_id, service_id, document_id, kind, requirement_id, obligation_id, edition, ${columns.join(',')})
    VALUES ($1,$2,$3,$4,'request',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT DO NOTHING`;
const conflict = () => new HealthProofError('health_supplier_review_changed', 409);

function selection(input, confirm) {
    try {
        const op = copy(input, 2048);
        fields(op, ['serviceId', 'requirementId', 'id', 'version', 'topics', ...(confirm ? ['confirmed', 'review'] : [])]);
        uuid(op.serviceId);
        uuid(op.requirementId);
        if (op.id !== supplierRule.id || op.version !== supplierRule.version || !Array.isArray(op.topics) ||
            !op.topics.length || op.topics.length > topics.length || new Set(op.topics).size !== op.topics.length ||
            !op.topics.every(topic => typeof topic === 'string' && Object.hasOwn(prompts, topic))) throw new Error();
        op.topics = topics.filter(topic => op.topics.includes(topic));
        if (confirm) {
            if (op.confirmed !== true) throw new Error();
            fields(op.review, ['nonce', 'stamp', 'documentId']);
            uuid(op.review.nonce);
            digest(op.review.stamp);
            uuid(op.review.documentId);
        }
        return op;
    } catch { throw new HealthProofError('health_supplier_selection_invalid', 400); }
}

async function run({ database, audit, clock, catalogue = healthCatalogue }, inputContext, input, confirm) {
    const context = requireTenantRequestContext(inputContext), op = selection(input, confirm);
    const { tenantId, organisationId } = context.scope;
    const subject = context.identity.subjectKey, scope = [tenantId, organisationId, op.serviceId];
    const pin = { requirementId: op.requirementId, id: op.id, version: op.version };
    const now = () => new Date(clock()).toISOString();
    try {
        return await database.withTenantTransaction(tenantId, async (tx, binding) => {
            digest(binding);
            const { grant, link, rule, service, revisions, recheck } =
                await lockHealthReview(tx, context, op, 'request', confirm, catalogue, now);
            const draft = makeDraft({ id: rule.id, version: rule.version, status: 'applies' }, op.topics);
            const source = { id: rule.id, version: rule.version, sourceType: rule.sourceType, citation: rule.citation };
            const nonce = confirm ? op.review.nonce : randomUUID();
            const intent = { purpose: 'health-supplier-request-v1', binding, nonce, subject, scope, grant, pin, topics: op.topics };
            const stamp = hash({ intent, draft, rule, link, serviceRevision: service.service_revision,
                supplierDecision: service.supplier_decision, revisions });
            const documentId = uuidFromDigest(hash({ intent, stamp: confirm ? op.review.stamp : stamp }));
            if (confirm && documentId !== op.review.documentId) throw conflict();
            const key = [...scope, documentId];
            const read = async () => (await tx.query(stored, key)).rows[0];
            const prior = confirm && await read();
            const values = topics.map(topic => op.topics.includes(topic) ? 'requested' : null);
            if (confirm && !prior) {
                if (stamp !== op.review.stamp) throw conflict();
                const result = await tx.query(insert, [...key, pin.requirementId, pin.id, pin.version, ...values]);
                if (result.rowCount !== 1) throw conflict();
            }
            await audit.writeEvent(audit.createEvent(context, {
                action: confirm && !prior ? 'assessment.write' : 'assessment.read', module: 'cyber_security', result: 'succeeded'
            }));
            const { row } = await recheck(() => confirm && read());
            if (!confirm) return { draft, source, review: { nonce, stamp, documentId } };
            if (!row || row.approved_by !== subject || row.requirement_id !== pin.requirementId ||
                row.obligation_id !== pin.id || row.edition !== pin.version || !equal(columns.map(key => row[key]), values)) throw conflict();
            return { documentId };
        });
    } catch (error) {
        if (error instanceof HealthProofError) throw error;
        throw new HealthProofError('health_supplier_request_unavailable', 503);
    }
}
const prepareSupplierRequest = (deps, context, input) => run(deps, context, input, false);
const confirmSupplierRequest = (deps, context, input) => run(deps, context, input, true);
module.exports = { prepareSupplierRequest, confirmSupplierRequest };
