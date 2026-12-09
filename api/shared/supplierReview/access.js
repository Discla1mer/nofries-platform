'use strict';

const { requireTenantRequestContext } = require('../appLifecycle/tenantRequestContext');
const { resolveAssessmentAccess } = require('../appLifecycle/dashboardResourceAuthority');
const { tuples, sameTuple } = require('../appLifecycle/paidFrameworkDecisions');

// Call with the request transaction's fresh paidSnapshot. The normal assessment
// decision validates the selected scope, role/assignment, product and active profiles.
// flagKey names the paid workflow's organisation switch (#1055 reuses this rule).
function requireReviewAccess(authority, contextInput, permission, at, flagKey = 'supplier_review') {
    const context = requireTenantRequestContext(contextInput);
    if (!['assessment.read', 'assessment.write'].includes(permission)) throw new Error('supplier_review_access_denied');
    const decision = resolveAssessmentAccess(authority, context, permission, at,
        profiles => tuples.every(required => profiles.some(profile => sameTuple(profile, required))));
    // Existing paid organisations inherit the feature. One organisation-level switch may revoke it.
    if (!['supplier_review', 'own_requirements', 'nz_privacy_register'].includes(flagKey) || authority.flags.enabled[flagKey] === false) throw new Error('supplier_review_access_denied');
    return decision;
}

module.exports = { requireReviewAccess };
