'use strict';

// Who may manage signed webhooks (#1419): an organisation admin on the paid plan (both
// paid profiles current) whose organisation has not switched webhooks off. The same
// rule as API v1 keys, with its own switch.
const { resolveAssessmentAccess } = require('../appLifecycle/dashboardResourceAuthority');
const { resolvePortalPermission } = require('../appLifecycle/portalPermissions');
const { tuples, sameTuple } = require('../appLifecycle/paidFrameworkDecisions');

const FEATURE = 'webhooks';

class WebhookError extends Error {
    constructor(code = 'webhook_unavailable', statusCode = 503) { super(code); this.code = code; this.statusCode = statusCode; }
}
const denied = () => new WebhookError('webhook_denied', 403);

// snapshot: a paid snapshot (paidSnapshot) of the organisation. Returns the product grant id.
function webhookAccess(snapshot, context, at) {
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

module.exports = { FEATURE, WebhookError, webhookAccess };
