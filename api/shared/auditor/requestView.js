'use strict';

// Server-only reader. No public or dashboard route installs it. The host must
// resolve the current signed-in recipient and assigned scope on each request.
// withLockedReview must bind that exact request, session generation and context,
// lock the assignment and its parent authority through commit, and recheck the
// session before returning. Never use a share link or membership as this grant.
const { requireTenantRequestContext } = require('../appLifecycle/tenantRequestContext');
const { resolvePortalPermission } = require('../appLifecycle/portalPermissions');
const { resolveEntitlements } = require('../appLifecycle/entitlementDomain');
const { resolveOrganisation } = require('../appLifecycle/tenantDomain');
const { copy, digest, equal, fields, freeze, instant, revision, subject, uuid } = require('../appLifecycle/dashboardRuntimeRecords');
const { readableNcscProfileContext } = require('../assessmentEngine/ncscProfileSet');
const { apiSecurityHeaders } = require('../securityHeaders');

const STATUS = Object.freeze({ requested: 'Requested', supplied: 'Supplied', followUp: 'Follow-up needed', closed: 'Closed' });
const escape = text => text.replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const date = new Intl.DateTimeFormat('en-NZ', { timeZone: 'Pacific/Auckland', dateStyle: 'long', timeStyle: 'short' });
function deny() { throw new Error('auditor_view_unavailable'); }

function project(context, snapshot, at) {
    const { scope, identity } = context;
    // Reduced, server-verified session facts. A dashboard binding would require
    // a membership, so a host cannot use dashboard admission for this reader.
    const session = copy(snapshot.session, 2048);
    fields(session, ['requestId', 'subjectKey', 'sessionSha256', 'generationToken', 'active', 'issuedAt', 'expiresAt']);
    digest(session.sessionSha256); digest(session.generationToken);
    if (session.active !== true || session.requestId !== context.requestId || session.subjectKey !== identity.subjectKey ||
        instant(session.issuedAt) > context.resolvedAt || at >= instant(session.expiresAt)) deny();
    const { tenantAggregate, membershipState, entitlementState, flags } = snapshot.authority;
    const grant = copy(snapshot.assignment, 4096);
    fields(grant, ['assignmentId', 'tenantId', 'organisationId', 'role', 'subjectKey', 'profileRef',
        'issuedBy', 'issuerMembershipId', 'validFrom', 'validUntil', 'revokedAt', 'revision']);
    uuid(grant.assignmentId); revision(grant.revision);
    if (grant.role !== 'auditor' || subject(grant.subjectKey) !== identity.subjectKey ||
        grant.tenantId !== scope.tenantId || grant.organisationId !== scope.organisationId ||
        grant.revokedAt !== null || at < context.resolvedAt || at < instant(grant.validFrom) ||
        at >= instant(grant.validUntil)) deny();

    // An ordinary dashboard membership would independently allow other reads
    // or writes. Require a separate principal, and a still-authorised issuer.
    const issuer = resolvePortalPermission(membershipState, tenantAggregate, { ...scope,
        subjectKey: subject(grant.issuedBy), permission: 'organisation.manage', module: 'overview' }, null, at);
    if (issuer.role !== 'admin' || issuer.membershipId !== grant.issuerMembershipId ||
        membershipState.memberships.some(member => member.subjectKey === identity.subjectKey && member.status !== 'removed')) deny();

    const pinned = readableNcscProfileContext(grant.profileRef);
    const access = resolveEntitlements(entitlementState, tenantAggregate, scope, at, flags);
    if (!pinned || !access.product || !access.frameworks.some(row => row.moduleId === 'cyber_security' &&
        row.profileId === pinned.profileRef.profileId && row.version === pinned.profileRef.profileVersion)) deny();

    // The list is independently bound to the assignment, including the
    // catalogue hashes. Only fixed titles and statuses reach the page.
    const list = copy(snapshot.list, 16384);
    fields(list, ['assignmentId', 'tenantId', 'organisationId', 'profileRef', 'revision', 'requests']);
    revision(list.revision);
    if (list.assignmentId !== grant.assignmentId || list.tenantId !== scope.tenantId ||
        list.organisationId !== scope.organisationId || !equal(list.profileRef, pinned.profileRef) ||
        !Array.isArray(list.requests) || list.requests.length > pinned.profile.controls.length) deny();
    const controls = new Map(pinned.profile.controls.map(control => [control.id, control.title]));
    const rows = list.requests.map(item => {
        fields(item, ['controlId', 'status']);
        const title = controls.get(item.controlId);
        if (!title || typeof item.status !== 'string' || !Object.hasOwn(STATUS, item.status)) deny();
        controls.delete(item.controlId);
        return { title, status: STATUS[item.status] };
    });
    const organisation = resolveOrganisation(tenantAggregate, scope);
    return freeze({ session, grant, list, product: access.product.grantId, organisation: organisation.displayName,
        framework: pinned.profile.framework.title, rows });
}

function page(model) {
    const rows = model.rows.map(({ title, status }) => '<dt>' + escape(title) + '</dt><dd>' + escape(status) + '</dd>').join('\n');
    return `<!doctype html>
<html lang="en-NZ"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Evidence requests | No Fries</title>
<link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/board-paper.css"></head>
<body><main class="shell"><article class="board-paper">
<header><p>Auditor view · Read only</p><h1>${escape(model.organisation)}</h1>
<p>${escape(model.framework)}</p></header>
<h2>Evidence requests</h2>
${rows ? '<p>The organisation recorded these statuses. Reload for the latest list.</p><dl>' + rows + '</dl>'
        : '<p>The organisation has no requests for you yet.</p>'}
<footer><p>Ask the organisation directly for evidence. This view gives no access to files or assessment answers.</p>
<p>Access ends ${date.format(new Date(model.grant.validUntil))} (NZ time) unless revoked earlier.</p>
<p>This self-assessment does not provide certification.</p></footer>
</article></main></body></html>`;
}

async function auditorRequestView(request, host) {
    const headers = apiSecurityHeaders({ 'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" });
    try {
        if (request.method !== 'GET' || request.originalUrl !== '/api/auditor/requests' || request.body !== undefined) deny();
        const context = requireTenantRequestContext(await host.resolveContext(request));
        let last = context.resolvedAt;
        const now = () => {
            const at = instant(host.clock());
            if (at < last) deny();
            last = at;
            return at;
        };
        let prepared;
        const result = await host.withLockedReview(request, context, async tx => {
            const initial = project(context, await tx.loadCurrent(), now());
            await tx.recordRead(context, initial.grant.assignmentId, initial.list.revision);
            const final = project(context, await tx.loadCurrent(), now());
            if (!equal(initial, final)) deny();
            prepared = Object.freeze({ body: page(final), expiresAt: final.session.expiresAt, validUntil: final.grant.validUntil });
            return prepared;
        });
        const at = now();
        if (!prepared || result !== prepared || at >= prepared.validUntil || at >= prepared.expiresAt) deny();
        return { status: 200, headers, body: prepared.body };
    } catch {
        return { status: 404, headers, body: 'This review is unavailable.' };
    }
}

module.exports = Object.freeze({ auditorRequestView });
