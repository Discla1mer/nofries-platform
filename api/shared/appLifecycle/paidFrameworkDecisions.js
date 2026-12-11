'use strict';

const { currentProductGrant } = require('./entitlementDomain');
const { freeze } = require('./dashboardRuntimeRecords');

const tuples = freeze([
    { moduleId: 'cyber_security', profileId: 'nf-nist-csf-2-0-core', version: '2026-09-08.1' },
    { moduleId: 'cyber_security', profileId: 'nf-iso-27001-2022-readiness', version: '2026-11-19.1' }
]);
const sameTuple = (a, b) => a.moduleId === b.moduleId && a.profileId === b.profileId && a.version === b.version;
const health = freeze({ moduleId: 'cyber_security', profileId: 'nf-health-level-2-readiness', version: '2026-12-08.1' });
// Derive both the entitlement and activation independently. An old single-profile
// decision (including a revoke) cannot expand into the organisation plan.
function withHealth(rows) {
    const existing = rows.filter(row => !sameTuple(row, health));
    return tuples.every(tuple => existing.some(row => sameTuple(row, tuple))) ? [...existing, health] : existing;
}
const table = 'nofries.dashboard_paid_framework_access';

async function latestDecisions(tx, scope, grantId) {
    const result = await tx.query(`SELECT DISTINCT ON (module_id, profile_id, version)
        module_id AS "moduleId", profile_id AS "profileId", version, revision, granted
        FROM ${table} WHERE tenant_id=$1 AND organisation_id=$2 AND product_grant_id=$3
        ORDER BY module_id, profile_id, version, revision DESC`, [scope.tenantId, scope.organisationId, grantId]);
    return result.rows;
}

// Only paid operations and the Cyber Security picker use this request-local view.
// A decision is pinned to the active product. Never give its tuple to a successor.
async function paidSnapshot(tx, scope, snapshot, at, includeDecisionRevisions = false) {
    const product = currentProductGrant(snapshot.entitlementState.grants, at);
    if (!product || !product.modules.includes('cyber_security')) return snapshot;
    const rows = await latestDecisions(tx, scope, product.grantId);

    const frameworks = [...product.frameworks];
    let activation = snapshot.flags.frameworks;
    for (const row of rows) {
        const tuple = tuples.find(item => sameTuple(item, row));
        if (!tuple) throw new Error('paid_framework_decision_invalid');
        if (row.granted) {
            if (!frameworks.some(item => sameTuple(item, tuple))) frameworks.push(tuple);
        } else {
            activation = activation.filter(item => !sameTuple(item, tuple));
        }
    }
    return freeze({ ...snapshot,
        ...(includeDecisionRevisions ? { paidDecisionRevisions: tuples.map(pin => rows.find(row => sameTuple(row, pin))?.revision ?? 0) } : {}),
        flags: { ...snapshot.flags, frameworks: withHealth(activation) },
        entitlementState: { ...snapshot.entitlementState, grants: snapshot.entitlementState.grants.map(grant =>
            grant === product ? { ...grant, frameworks: withHealth(frameworks) } : grant) } });
}
// Read-only summary for the staff lookup, from the same facts the staff grant
// checks: the latest decision for the active product (or the product's own
// frameworks when none) and the switched-on frameworks. 'all' means a grant of
// every paid check would change nothing and be refused as already granted.
async function paidCheckState(tx, scope, snapshot, at) {
    const product = currentProductGrant(snapshot.entitlementState.grants, at);
    if (!product || !product.modules.includes('cyber_security')) return 'no_plan';
    const rows = await latestDecisions(tx, scope, product.grantId);
    const all = tuples.every(tuple => {
        const row = rows.find(item => sameTuple(item, tuple));
        return (row ? row.granted === true : product.frameworks.some(item => sameTuple(item, tuple))) &&
            snapshot.flags.frameworks.some(item => sameTuple(item, tuple));
    });
    return all ? 'all' : 'not_all';
}
module.exports = { health, withHealth, tuples, sameTuple, latestDecisions, paidSnapshot, paidCheckState, table };
