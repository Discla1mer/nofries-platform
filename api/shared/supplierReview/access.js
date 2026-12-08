'use strict';

const { requireTenantRequestContext } = require('../appLifecycle/tenantRequestContext');
const { resolveAssessmentAccess } = require('../appLifecycle/dashboardResourceAuthority');
const { tuples, sameTuple } = require('../appLifecycle/paidFrameworkDecisions');

// Call with the request transaction's fresh paidSnapshot. The normal assessment
// decision validates the selected scope, role/assignment, product and active profiles.
function requireReviewAccess(authority, contextInput, permission, at) {
    const context = requireTenantRequestContext(contextInput);
    if (!['assessment.read', 'assessment.write'].includes(permission)) throw new Error('supplier_review_access_denied');
    const decision = resolveAssessmentAccess(authority, context, permission, at,
        profiles => tuples.every(required => profiles.some(profile => sameTuple(profile, required))));
    // Existing paid organisations inherit the feature. One organisation-level switch may revoke it.
    if (authority.flags.enabled.supplier_review === false) throw new Error('supplier_review_access_denied');
    return decision;
}

module.exports = { requireReviewAccess };
