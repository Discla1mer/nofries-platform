'use strict';
const { randomUUID } = require('node:crypto');

const tables = ['dashboard_obligation_reviews', 'dashboard_obligation_links', 'dashboard_obligation_profiles'];
const reference = 'example.contract.supplier-review';
function link(db, scope, requirementId, obligationId = reference) {
    return db.query(`INSERT INTO nofries.dashboard_obligation_links
        (tenant_id,organisation_id,requirement_id,obligation_id,edition) VALUES ($1,$2,$3,$4,'1')`,
    [scope.tenantId, scope.organisationId, requirementId, obligationId]);
}
function review(db, scope, requirementId, proofKind = 'self_reported', at = '2026-01-01T00:00:00Z') {
    return db.query(`INSERT INTO nofries.dashboard_obligation_reviews
        (tenant_id,organisation_id,requirement_id,obligation_id,edition,review_id,proof_kind,observed_at)
        VALUES ($1,$2,$3,$4,'1',$5,$6,$7)`, [scope.tenantId, scope.organisationId, requirementId,
        reference, randomUUID(), proofKind, at]);
}
async function seed(db, scope, requirementId) {
    await db.query(`INSERT INTO nofries.dashboard_obligation_profiles (tenant_id, organisation_id, activities)
        VALUES ($1,$2,ARRAY['supplier-management'])`, [scope.tenantId, scope.organisationId]);
    await link(db, scope, requirementId);
    await review(db, scope, requirementId);
}
module.exports = { tables, reference, link, review, seed };
