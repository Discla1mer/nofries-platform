'use strict';

// Internal storage only, never an HTTP handler. The host owns one transaction
// and must verify the current signed-in session at entry and through commit.
// For reads, selection comes from the locked non-member session, never a URL,
// browser payload or dashboard selection. No session adapter is installed.
const { randomUUID } = require('node:crypto');
const { requireTenantRequestContext } = require('../appLifecycle/tenantRequestContext');
const { dataStorage } = require('../appLifecycle/postgresDashboardBootstrap');
const { resolvePortalPermission } = require('../appLifecycle/portalPermissions');
const { resolveEntitlements } = require('../appLifecycle/entitlementDomain');
const { listsNcscProfile, ncscProfileContext, readableNcscProfileContext } = require('../assessmentEngine/ncscProfileSet');
const { copy, equal, fields, freeze, instant, revision, subject, uuid } = require('../appLifecycle/dashboardRuntimeRecords');

function deny() { throw new Error('auditor_assignment_unavailable'); }
function one(result) {
    if (result.rowCount !== 1 || result.rows.length !== 1) deny();
    return result.rows[0];
}
const iso = date => instant(date.toISOString());
const commands = {
    issue: ['action', 'subjectKey', 'profileRef', 'validUntil', 'requests'],
    replace: ['action', 'assignmentId', 'profileRef', 'revision', 'requests'],
    revoke: ['action', 'assignmentId', 'profileRef', 'revision']
};

function requestMap(profile, requests) {
    if (!Array.isArray(requests) || requests.length > profile.controls.length) deny();
    const remaining = new Set(profile.controls.map(c => c.id)), result = {};
    for (const row of requests) {
        fields(row, ['controlId', 'status']);
        if (!remaining.delete(row.controlId) || !['requested', 'supplied', 'followUp', 'closed'].includes(row.status)) deny();
        result[row.controlId] = row.status;
    }
    return result;
}

async function lock(client, context, write) {
    const { scope, identity } = requireTenantRequestContext(context);
    const params = [scope.tenantId, scope.organisationId, identity.subjectKey];
    one(await client.query(`SELECT 1 WHERE current_user = 'nofries_runtime'
        AND current_setting('nofries.tenant_id', true) = $1 AND current_setting('nofries.organisation_id', true) = $2
        AND current_setting('nofries.subject_key', true) = $3`, params));
    const load = write ? dataStorage.loadSnapshotForUpdate : dataStorage.loadSnapshotForShare;
    const { tenantAggregate, membershipState, entitlementState, flags } = await load(client, scope);
    return { tenantAggregate, membershipState, entitlementState, flags };
}

function admin(authority, scope, subjectKey, at) {
    const decision = resolvePortalPermission(authority.membershipState, authority.tenantAggregate,
        { ...scope, subjectKey, permission: 'organisation.manage', module: 'overview' }, null, at);
    if (decision.role !== 'admin') deny();
    return decision.membershipId;
}

function entitled(authority, scope, profileRef, at) {
    const pinned = readableNcscProfileContext(profileRef);
    const access = resolveEntitlements(authority.entitlementState, authority.tenantAggregate, scope, at, authority.flags);
    if (!pinned || !access.product || !listsNcscProfile(access.frameworks, pinned.profileRef)) deny();
    return pinned.profile;
}

async function now(client, context) {
    const at = iso(one(await client.query('SELECT clock_timestamp() AS at')).at);
    if (at < context.resolvedAt) deny();
    return at;
}

// Administration requires a separate, generation-checked organisation.manage
// operation. The subject is resolved by the host. Never send an invitation.
async function changeAssignment(client, context, input) {
    try {
        const command = copy(input, 16384);
        if (typeof command.action !== 'string' || !Object.hasOwn(commands, command.action)) deny();
        fields(command, commands[command.action]);
        const authority = await lock(client, context, true);
        const { scope, identity } = context;
        const at = await now(client, context);
        const issuer = admin(authority, scope, identity.subjectKey, at);
        const base = [scope.tenantId, scope.organisationId, identity.subjectKey, issuer, command.profileRef];
        // Losing entitlement must not prevent withdrawal.
        const revoke = command.action === 'revoke';
        if (revoke && !ncscProfileContext(command.profileRef)) deny();
        const requests = revoke ? null : requestMap(entitled(authority, scope, command.profileRef, at), command.requests);
        if (command.action === 'issue') {
            if (subject(command.subjectKey) === identity.subjectKey || instant(command.validUntil) <= at) deny();
            const assignmentId = randomUUID();
            one(await client.query(`INSERT INTO nofries.dashboard_auditor_assignments
                (tenant_id,organisation_id,issued_by,issuer_membership_id,profile_ref,assignment_id,subject_key,valid_until,requests)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING revision`,
            [...base, assignmentId, command.subjectKey, command.validUntil, requests]));
            return { assignmentId, revision: 1 };
        }
        const assignmentId = uuid(command.assignmentId);
        const row = one(await client.query(`UPDATE nofries.dashboard_auditor_assignments
            SET revision=revision+1, requests=coalesce($8::jsonb,requests),
                revoked_at=CASE WHEN $8::jsonb IS NULL THEN clock_timestamp() END
            WHERE tenant_id=$1 AND organisation_id=$2 AND issued_by=$3 AND issuer_membership_id=$4
                AND profile_ref=$5 AND assignment_id=$6 AND revision=$7 AND revoked_at IS NULL
                AND ($8::jsonb IS NULL OR clock_timestamp() < valid_until)
            RETURNING revision`, [...base, assignmentId, revision(command.revision), requests]));
        return { assignmentId, revision: row.revision };
    } catch { return deny(); }
}

// Server-side records for the scoped reader. The session host supplies its
// own current session facts to the reader, checks the generation again and
// aborts the entire transaction if any step fails. No client receives these rows.
async function withAuditorRecords(client, context, selection, work) {
    try {
        const pin = copy(selection, 4096);
        fields(pin, ['assignmentId', 'profileRef']);
        const assignmentId = uuid(pin.assignmentId);
        const authority = await lock(client, context, false);
        const { scope, identity } = context;
        if (authority.membershipState.memberships.some(m => m.subjectKey === identity.subjectKey && m.status !== 'removed')) deny();
        const profile = entitled(authority, scope, pin.profileRef, await now(client, context));
        await client.query(`SELECT set_config('nofries.auditor_assignment_id',$1,true),
            set_config('nofries.auditor_catalogue',$2,true)`, [assignmentId, pin.profileRef.catalogueSha256]);
        const key = [scope.tenantId, scope.organisationId, assignmentId];
        let first, audited = false, checked = false;
        async function loadCurrent() {
            const row = one(await client.query(`SELECT issued_by,issuer_membership_id,valid_from,valid_until,revision,requests
                FROM nofries.dashboard_auditor_assignments WHERE tenant_id=$1 AND organisation_id=$2 AND assignment_id=$3
                AND subject_key=$4 AND profile_ref=$5 AND revoked_at IS NULL`, [...key, identity.subjectKey, pin.profileRef]));
            const at = await now(client, context);
            if (admin(authority, scope, row.issued_by, at) !== row.issuer_membership_id ||
                at < iso(row.valid_from) || at >= iso(row.valid_until)) deny();
            entitled(authority, scope, pin.profileRef, at);
            const base = { ...scope, ...pin, revision: row.revision };
            const requests = profile.controls.filter(c => Object.hasOwn(row.requests, c.id))
                .map(c => ({ controlId: c.id, status: row.requests[c.id] }));
            if (!equal(requestMap(profile, requests), row.requests)) deny();
            const current = freeze({ authority, assignment: { ...base, role: 'auditor', subjectKey: identity.subjectKey,
                issuedBy: row.issued_by, issuerMembershipId: row.issuer_membership_id, validFrom: iso(row.valid_from),
                validUntil: iso(row.valid_until), revokedAt: null }, list: { ...base, requests } });
            if (!first) first = current;
            else if (!audited || !equal(first, current)) deny();
            else checked = true;
            return current;
        }
        async function recordRead(actor, id, version) {
            if (actor !== context || id !== assignmentId || !first || first.list.revision !== version || audited) deny();
            const result = await client.query(`INSERT INTO nofries.dashboard_auditor_reads
                (tenant_id,organisation_id,assignment_id,request_id,revision) VALUES ($1,$2,$3,$4,$5)`,
            [...key, context.requestId, version]);
            if (result.rowCount !== 1) deny();
            audited = true;
        }
        const output = await work(Object.freeze({ loadCurrent, recordRead }));
        if (!checked || await now(client, context) >= first.assignment.validUntil) deny();
        return output;
    } catch { return deny(); }
}

module.exports = Object.freeze({ changeAssignment, withAuditorRecords });
