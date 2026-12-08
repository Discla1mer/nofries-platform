'use strict';

const { requireTenantRequestContext } = require('../appLifecycle/tenantRequestContext');
const { resolveAssessmentAccess } = require('../appLifecycle/dashboardResourceAuthority');
const { dataStorage } = require('../appLifecycle/postgresDashboardBootstrap');
const { paidSnapshot, tuples, sameTuple } = require('../appLifecycle/paidFrameworkDecisions');
const FEATURE = 'monthly_obligation_review';

const PROFILE = `SELECT revision, sector, activities, data_kinds AS "dataKinds", hosting, support,
    au_presence AS "auPresence", turnover FROM nofries.dashboard_obligation_profiles
    WHERE tenant_id = $1 AND organisation_id = $2`;

async function loadScopeRecord(tx, scope) {
    const { rows } = await tx.query(PROFILE, [scope.tenantId, scope.organisationId]);
    const { revision = null, ...values } = rows[0] || {};
    return { revision, profile: Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null)) };
}
async function loadScopeProfile(tx, scope) {
    return (await loadScopeRecord(tx, scope)).profile;
}
class ReviewQueueError extends Error {
    constructor(code, statusCode) { super(code); this.code = code; this.statusCode = statusCode; }
}
const denied = () => new ReviewQueueError('obligation_review_denied', 403);
const unavailable = () => new ReviewQueueError('obligation_review_unavailable', 503);
function checkAccess(snapshot, context, at, permission) {
    try {
        if (snapshot.flags.enabled[FEATURE] === false) throw denied();
        // Both plan profiles must be current. A legacy single-profile purchase or
        // a revoked decision does not qualify this organisation for the workflow.
        return resolveAssessmentAccess(snapshot, context, permission, at,
            active => tuples.every(pin => active.some(row => sameTuple(pin, row))));
    } catch { throw denied(); }
}

async function withinReview({ database, clock, audit }, context, permission, work) {
    requireTenantRequestContext(context);
    const write = permission === 'assessment.write';
    if (!write && permission !== 'assessment.read') throw denied();
    try {
        return await database.withTenantTransaction(context.scope.tenantId, async tx => {
            const raw = await (write ? dataStorage.loadSnapshotForUpdate : dataStorage.loadSnapshotForShare)(tx, context.scope);
            const at = new Date(clock()).toISOString();
            const snapshot = await paidSnapshot(tx, context.scope, raw, at);
            const initial = checkAccess(snapshot, context, at, permission);
            if (write) {
                // 0049 stamps the subject from the transaction. Match it to the
                // actor whose authority was checked before recording any proof.
                const binding = await tx.query(`SELECT current_setting('nofries.tenant_id', true) = $1
                    AND current_setting('nofries.organisation_id', true) = $2
                    AND current_setting('nofries.subject_key', true) = $3 AS matches`,
                [context.scope.tenantId, context.scope.organisationId, context.identity.subjectKey]);
                if (binding.rows[0]?.matches !== true) throw denied();
            }
            const { result, auditRequired } = await work(tx, at);
            if (auditRequired) await audit.writeEvent(audit.createEvent(context, { action: permission, module: 'cyber_security', result: 'succeeded' }));
            const end = new Date(clock()).toISOString();
            if (end < at || checkAccess(snapshot, context, end, permission).product.grantId !== initial.product.grantId) throw denied();
            return result;
        });
    } catch (error) {
        if (error instanceof ReviewQueueError) throw error;
        throw unavailable();
    }
}
module.exports = { loadScopeRecord, loadScopeProfile, FEATURE, ReviewQueueError, withinReview, unavailable };
