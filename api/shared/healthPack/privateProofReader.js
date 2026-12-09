'use strict';

const { requireTenantRequestContext } = require('../appLifecycle/tenantRequestContext');
const { fields, uuid } = require('../appLifecycle/dashboardRuntimeRecords');
const { dataStorage } = require('../appLifecycle/postgresDashboardBootstrap');
const { paidSnapshot } = require('../appLifecycle/paidFrameworkDecisions');
const { reviewPack, topics } = require('./proofPack');
const { FEATURE, healthCatalogue, BIND, HealthProofError, denied, access, applicableRule } = require('./proofPackAccess');
const READ = `SELECT d.obligation_id AS id, d.edition AS version, d.approved_at, d.lifetime_days,
    d.mfa,d.access,d.logging,d.backup,d.restore,d.offshore,d.breach,
    p.sector,p.activities,p.data_kinds AS "dataKinds",p.hosting,p.support,p.au_presence AS "auPresence",p.turnover
    FROM nofries.dashboard_health_documents d
    JOIN nofries.dashboard_obligation_profiles p USING (tenant_id,organisation_id)
    WHERE d.tenant_id=$1 AND d.organisation_id=$2 AND d.service_id=$3 AND d.document_id=$4 AND d.kind='pack'
      AND d.revoked_at IS NULL AND d.approved_at <= clock_timestamp()
      AND clock_timestamp() - d.approved_at < d.lifetime_days * interval '24 hours'
    FOR SHARE OF p`;

function projection(row, scope, catalogue, at) {
    applicableRule(row, catalogue, at);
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
    } catch { throw new HealthProofError('health_proof_selection_invalid', 400); }
    const { tenantId, organisationId } = context.scope, scope = { tenantId, organisationId, serviceId };
    const now = () => new Date(clock()).toISOString();
    try {
        return await database.withTenantTransaction(tenantId, async tx => {
            const raw = await dataStorage.loadSnapshotForShare(tx, context.scope);
            const start = now(), initial = await paidSnapshot(tx, context.scope, raw, start);
            const grant = access(initial, context, start, 'assessment.read');
            if (!(await tx.query(BIND, [tenantId,organisationId,serviceId,context.identity.subjectKey,'pack'])).rowCount) throw denied();
            const read = async () => (await tx.query(READ, [tenantId,organisationId,serviceId,documentId])).rows[0];
            projection(await read(), scope, catalogue, now());
            await audit.writeEvent(audit.createEvent(context, { action: 'assessment.read', module: 'cyber_security', result: 'succeeded' }));
            const current = await paidSnapshot(tx, context.scope, raw, now());
            const row = await read(), end = now();
            if (end < start || access(current, context, end, 'assessment.read') !== grant) throw denied();
            return projection(row, scope, catalogue, end);
        });
    } catch (error) {
        if (error instanceof HealthProofError) throw error;
        throw new HealthProofError('health_proof_unavailable', 503);
    }
}
module.exports = { readHealthProofPack, FEATURE };
