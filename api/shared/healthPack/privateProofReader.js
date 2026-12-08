'use strict';

const { requireTenantRequestContext } = require('../appLifecycle/tenantRequestContext');
const { fields, uuid } = require('../appLifecycle/dashboardRuntimeRecords');
const { dataStorage } = require('../appLifecycle/postgresDashboardBootstrap');
const { resolveAssessmentAccess } = require('../appLifecycle/dashboardResourceAuthority');
const { paidSnapshot, tuples, sameTuple } = require('../appLifecycle/paidFrameworkDecisions');
const { createObligationCatalogue } = require('../obligations/catalogue');
const applicability = require('../obligations/applicability');
const { supplierRule } = require('./supplierRequest');
const { reviewPack, topics } = require('./proofPack');

const FEATURE = 'health_proof_pack';
const healthCatalogue = createObligationCatalogue({ editions: [supplierRule], controls: [], mappings: [] }, applicability.fields);
const BIND = `SELECT set_config('nofries.health_service_id', s.record_id::text, true),
    set_config('nofries.health_document_kind','pack',true), set_config('nofries.health_revoke_document_id','',true)
    FROM nofries.dashboard_tool_records s
    WHERE s.tenant_id=$1 AND s.organisation_id=$2 AND s.record_id=$3
      AND s.module_key='supplier_review' AND s.record_kind='supplier_review' AND NOT s.archived
      AND current_setting('nofries.tenant_id',true)=$1 AND current_setting('nofries.organisation_id',true)=$2
      AND current_setting('nofries.subject_key',true)=$4 FOR SHARE OF s`;
const READ = `SELECT d.obligation_id AS id, d.edition AS version, d.approved_at, d.lifetime_days,
    d.mfa,d.access,d.logging,d.backup,d.restore,d.offshore,d.breach,
    p.sector,p.activities,p.data_kinds AS "dataKinds",p.hosting,p.support,p.au_presence AS "auPresence",p.turnover
    FROM nofries.dashboard_health_documents d
    JOIN nofries.dashboard_obligation_profiles p USING (tenant_id,organisation_id)
    WHERE d.tenant_id=$1 AND d.organisation_id=$2 AND d.service_id=$3 AND d.document_id=$4 AND d.kind='pack'
      AND d.revoked_at IS NULL AND d.approved_at <= clock_timestamp()
      AND clock_timestamp() - d.approved_at < d.lifetime_days * interval '24 hours'
    FOR SHARE OF p`;

class HealthProofReadError extends Error {
    constructor(code, statusCode) { super(code); this.code = code; this.statusCode = statusCode; }
}
const denied = () => new HealthProofReadError('health_proof_denied', 403);
function access(snapshot, context, at) {
    try {
        if (snapshot.flags.enabled[FEATURE] === false) throw denied();
        return resolveAssessmentAccess(snapshot, context, 'assessment.read', at,
            active => tuples.every(pin => active.some(row => sameTuple(pin, row)))).product.grantId;
    } catch { throw denied(); }
}
function projection(row, scope, catalogue, at) {
    if (!row || row.version === 'latest') throw denied();
    const pin = { id: row.id, version: row.version };
    const rule = catalogue.edition(pin);
    if (!rule || rule.id !== pin.id || rule.version !== pin.version) throw denied();
    const profile = Object.fromEntries(Object.keys(applicability.fields)
        .filter(key => row[key] != null).map(key => [key, row[key]]));
    if (applicability.evaluateObligation(rule, profile, at.slice(0,10)).status !== 'applies') throw denied();
    const createdAt = row.approved_at.getTime();
    const pack = { version: 1, scope, createdAt, expiresAt: createdAt + row.lifetime_days * 86400000, revokedAt: null,
        rows: Object.keys(topics).filter(key => row[key] !== null).map(topic => ({ topic, status: row[topic] })) };
    const safe = reviewPack(scope, pack, Date.parse(at));
    if (!safe) throw denied();
    return safe;
}

// The host pairs the generation-bound transaction and its success-audit sink.
// Only the two UUID selectors come from the caller. 0052 hides expired/revoked rows.
async function readHealthProofPack({ database, audit, clock, catalogue = healthCatalogue }, inputContext, selection) {
    const context = requireTenantRequestContext(inputContext);
    let serviceId, documentId;
    try {
        fields(selection, ['serviceId','documentId']);
        serviceId = uuid(selection.serviceId); documentId = uuid(selection.documentId);
    } catch { throw new HealthProofReadError('health_proof_selection_invalid', 400); }
    const { tenantId, organisationId } = context.scope, scope = { tenantId, organisationId, serviceId };
    const now = () => new Date(clock()).toISOString();
    try {
        return await database.withTenantTransaction(tenantId, async tx => {
            const raw = await dataStorage.loadSnapshotForShare(tx, context.scope);
            const start = now(), initial = await paidSnapshot(tx, context.scope, raw, start);
            const grant = access(initial, context, start);
            if (!(await tx.query(BIND, [tenantId,organisationId,serviceId,context.identity.subjectKey])).rowCount) throw denied();
            const read = async () => (await tx.query(READ, [tenantId,organisationId,serviceId,documentId])).rows[0];
            projection(await read(), scope, catalogue, now());
            await audit.writeEvent(audit.createEvent(context, { action: 'assessment.read', module: 'cyber_security', result: 'succeeded' }));
            const current = await paidSnapshot(tx, context.scope, raw, now());
            const row = await read(), end = now();
            if (end < start || access(current, context, end) !== grant) throw denied();
            return projection(row, scope, catalogue, end);
        });
    } catch (error) {
        if (error instanceof HealthProofReadError) throw error;
        throw new HealthProofReadError('health_proof_unavailable', 503);
    }
}
module.exports = { readHealthProofPack, FEATURE };
