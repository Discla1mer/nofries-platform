'use strict';

// Who may hold a read-only API v1 key (#1409): an organisation admin on the paid plan
// (both paid profiles current) whose organisation has not switched api_access off.
// Issuance checks the signed-in admin; the read route checks the key's creator again
// on every request, so removing or demoting the creator stops their keys.
const { resolveAssessmentAccess } = require('../appLifecycle/dashboardResourceAuthority');
const { resolvePortalPermission } = require('../appLifecycle/portalPermissions');
const { tuples, sameTuple } = require('../appLifecycle/paidFrameworkDecisions');

const FEATURE = 'api_access';

class ApiKeyError extends Error {
    constructor(code = 'api_key_unavailable', statusCode = 503) { super(code); this.code = code; this.statusCode = statusCode; }
}
const denied = () => new ApiKeyError('api_key_denied', 403);

// snapshot: a paid snapshot (paidSnapshot) of the organisation. Returns the product grant id.
function apiKeyAccess(snapshot, context, at) {
    try {
        if (snapshot.flags.enabled[FEATURE] === false) throw denied();
        const decision = resolveAssessmentAccess(snapshot, context, 'assessment.read', at,
            active => tuples.every(pin => active.some(row => sameTuple(pin, row))));
        resolvePortalPermission(snapshot.membershipState, snapshot.tenantAggregate, { ...context.scope,
            subjectKey: context.identity.subjectKey, permission: 'organisation.manage', module: 'overview' }, null, at);
        if (!decision.product || typeof decision.product.grantId !== 'string') throw denied();
        return decision.product.grantId;
    } catch { throw denied(); }
}

module.exports = { FEATURE, ApiKeyError, apiKeyAccess };
