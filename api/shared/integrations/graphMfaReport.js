'use strict';

const { resolveEvidenceAccess, resolveAssessmentAccess } = require('../appLifecycle/dashboardResourceAuthority');
const { resolvePortalPermission } = require('../appLifecycle/portalPermissions');
const { tuples, sameTuple } = require('../appLifecycle/paidFrameworkDecisions');

const endpoint = "/v1.0/reports/authenticationMethods/usersRegisteredByFeature(includedUserTypes='all',includedUserRoles='all')";
const permission = 'AuditLog.Read.All';
const week = 7 * 86400000;
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;
const disconnected = () => ({ source: 'Microsoft Graph', state: 'not_connected', lastReadAt: null, mfaCapable: null, total: null });
function fail() { throw new Error('graph_report_unavailable'); }
function time(value) {
    const n = typeof value === 'string' ? Date.parse(value) : NaN;
    return Number.isFinite(n) && new Date(n).toISOString() === value ? n : NaN;
}
function witness(snapshot, context, at) {
    const { authority, connection } = snapshot;
    if (context.purpose !== 'customer' || context.accountType !== 'company') fail();
    resolveAssessmentAccess(authority, context, 'assessment.write', at, refs => tuples.every(t => refs.some(r => sameTuple(t, r))));
    resolveEvidenceAccess(authority, context, at, 'evidence.link');
    resolvePortalPermission(authority.membershipState, authority.tenantAggregate,
        { ...context.scope, subjectKey: context.identity.subjectKey, permission: 'assessment.write', module: 'cyber_security' }, null, at);
    if (!connection) return null;
    const { tenantId, organisationId } = context.scope;
    if (connection.tenantId !== tenantId || connection.organisationId !== organisationId) fail();
    if (connection.state === 'disconnected') return null;
    if (connection.mode !== 'synthetic' || connection.state !== 'confirmed' ||
        !uuid.test(connection.directoryId || '') || !uuid.test(connection.applicationId || '') ||
        connection.permission !== permission || connection.tokenType !== 'delegated' ||
        !Number.isSafeInteger(connection.revision) || connection.revision < 1 ||
        !Number.isFinite(time(connection.confirmedAt)) || connection.confirmedAt > at ||
        !Number.isFinite(time(connection.expiresAt)) || connection.expiresAt <= at) fail();
    return { tenantId, organisationId, directoryId: connection.directoryId, applicationId: connection.applicationId,
        revision: connection.revision };
}

// An injected fixture handles the fixed aggregate request. There is no network,
// token cache, environment lookup or identity flow in this client.
function createGraphReportPreview({ loadSnapshot, readFixture, clock }) {
    let disposed = false;
    const abort = new AbortController();
    async function read(context) {
        try {
            if (disposed) return disconnected();
            const before = witness(await loadSnapshot(context), context, clock());
            if (disposed || !before) return disconnected();
            const report = await readFixture({ ...before, method: 'GET', origin: 'https://graph.microsoft.com',
                path: endpoint, permission, signal: abort.signal });
            if (disposed) return disconnected();
            const closing = await loadSnapshot(context);
            const at = clock(), after = witness(closing, context, at);
            if (disposed || !after) return disconnected();
            if (Object.keys(before).some(k => before[k] !== after[k] || report[k] !== after[k]) ||
                report.mode !== 'synthetic') fail();
            if (report.available === false) {
                if (report.body !== null || report.lastReadAt !== null) fail();
                return { ...disconnected(), state: 'synthetic' };
            }
            const body = report.body;
            if (body.userRoles !== 'all' || body.userTypes !== 'all' || !Number.isSafeInteger(body.totalUserCount) ||
                body.totalUserCount < 0 || !Array.isArray(body.userRegistrationFeatureCounts) ||
                body.userRegistrationFeatureCounts.length > 32) fail();
            const matches = body.userRegistrationFeatureCounts.filter(r => r?.feature === 'mfaCapable');
            if (matches.length > 1 || matches.some(r => !Number.isSafeInteger(r.userCount) || r.userCount < 0 || r.userCount > body.totalUserCount)) fail();
            const last = time(report.lastReadAt), now = time(at);
            if (!Number.isFinite(last) || !Number.isFinite(now) || last > now || report.lastReadAt < closing.connection.confirmedAt) fail();
            const known = now - last < week && matches.length === 1 && body.totalUserCount > 0;
            return { source: 'Microsoft Graph', state: 'synthetic', lastReadAt: report.lastReadAt,
                mfaCapable: known ? matches[0].userCount : null, total: known ? body.totalUserCount : null };
        } catch {
            if (disposed) return disconnected();
            fail();
        }
    }
    return { read, disconnect() { disposed = true; abort.abort(); } };
}
module.exports = { createGraphReportPreview, disconnected, permission, endpoint };
