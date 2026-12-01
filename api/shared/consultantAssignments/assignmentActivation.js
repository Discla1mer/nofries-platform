'use strict';

// #765 B: pure compilers for a staff-made consultant assignment (0038). The
// consultant's own session activates it: these functions decide every canonical
// write, the activation record the 0038 guard checks and the revision-0 admission.
// No I/O here; the runtime repository loads the row and snapshot and executes.
const crypto = require('node:crypto');
const { fields, copy, freeze, uuid, subject, instant, hash, equal } = require('../appLifecycle/dashboardRuntimeRecords');
const { applyAdmissionCommand, normaliseStableIdentity } = require('../appLifecycle/dashboardOnboardingDomain');
const { PERMISSIONS, ADVISOR_PERMISSIONS } = require('../appLifecycle/portalPermissions');

// Access lasts until revoked (owner default, 1 Dec 2026); revoke removes the
// membership, grant, advisor row and binding, which every request re-checks.
const ASSIGNMENT_VALID_UNTIL = '9999-12-31T00:00:00.000Z';
const INVITATION_WINDOW_MS = 60 * 60 * 1000;
const SERVICE = 'fractional_advisory';
const FLAG = `service:${SERVICE}`;
const ADVISOR_MODULES = Object.freeze([...new Set(ADVISOR_PERMISSIONS.flatMap(permission => PERMISSIONS[permission]))].sort());
const ROW_FIELDS = ['assignment_id', 'tenant_id', 'organisation_id', 'consultant_account_id', 'account_type', 'subject_key',
    'consultant_display_name', 'authority_id', 'binding_id', 'membership_id', 'invitation_id', 'grant_id', 'created_at',
    'activation', 'revoked_at', 'revoked_by'];
const fail = () => { throw new Error('consultant_assignment_invalid'); };

const iso = value => value instanceof Date ? value.toISOString() : value;
// Deterministic operation IDs, so a retried activation reuses the same receipts.
function derivedId(assignmentId, label) {
    const h = crypto.createHash('sha256').update(`nofries:consultant-assignment:v1\0${assignmentId}\0${label}`).digest('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${(8 | parseInt(h[16], 16) & 3).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// The runtime's view of one row: never the staff subject, reason or staff operation ID.
function assignmentRecord(row) {
    if (!row || typeof row !== 'object' || Object.keys(row).some(key => !ROW_FIELDS.includes(key))) fail();
    const plain = Object.fromEntries(ROW_FIELDS.map(key => [key, iso(row[key])]));
    const r = fields(copy(plain, 300000), ROW_FIELDS);
    for (const key of ['assignment_id', 'consultant_account_id', 'authority_id', 'binding_id', 'membership_id', 'invitation_id', 'grant_id']) uuid(r[key]);
    subject(r.subject_key);
    if (r.account_type !== 'consultant' || typeof r.tenant_id !== 'string' || typeof r.organisation_id !== 'string' ||
        typeof r.consultant_display_name !== 'string') fail();
    const ids = ['assignment_id', 'authority_id', 'binding_id', 'membership_id', 'invitation_id', 'grant_id'].map(key => r[key]);
    if (new Set(ids).size !== ids.length) fail();
    return freeze({ assignmentId: r.assignment_id, scope: { tenantId: r.tenant_id, organisationId: r.organisation_id },
        accountId: r.consultant_account_id, subjectKey: r.subject_key, displayName: r.consultant_display_name,
        authorityId: r.authority_id, bindingId: r.binding_id, membershipId: r.membership_id, invitationId: r.invitation_id,
        grantId: r.grant_id, createdAt: instant(r.created_at), activation: r.activation, revokedAt: r.revoked_at === null ? null : instant(r.revoked_at),
        publicationOperationId: derivedId(r.assignment_id, 'publication'), admissionOperationId: derivedId(r.assignment_id, 'admission') });
}

// Everything that depends only on the row, the consultant's identity and the instant.
function compileAssignmentAdmission({ assignment: a, identity: rawIdentity, occurredAt }) {
    const identity = normaliseStableIdentity(rawIdentity); instant(occurredAt);
    if (`${identity.identityTenantId}:${identity.oid}` !== a.subjectKey || a.revokedAt !== null) fail();
    const command = { operationId: a.publicationOperationId, bindingId: a.bindingId, scope: a.scope,
        membershipId: a.membershipId, invitationId: a.invitationId, grantEvidenceId: a.assignmentId, identity,
        validFrom: occurredAt, validUntil: ASSIGNMENT_VALID_UNTIL };
    const effect = { schemaVersion: 1, operationType: 'publish_existing_membership',
        ...Object.fromEntries(Object.entries(command).filter(([key]) => key !== 'operationId')) };
    const approval = { schemaVersion: 1, assignmentId: a.assignmentId, scope: a.scope, accountId: a.accountId,
        subjectKey: a.subjectKey, createdAt: a.createdAt };
    const record = applyAdmissionCommand({ predecessor: null, command: { schemaVersion: 1,
        operationType: 'publishAdmissionDecision', operationId: a.admissionOperationId, actorSubjectKey: a.subjectKey,
        authorityId: a.authorityId, expectedRevision: null, expectedHeadSha256: null,
        payload: { target: a.scope, identityPolicyRef: { policyId: identity.policyId, policyRevision: identity.policyRevision },
            approvedEffectSha256: hash(effect), evidenceRefs: [{ kind: 'approval', id: a.assignmentId, sha256: hash(approval) }],
            validFrom: occurredAt, validUntil: ASSIGNMENT_VALID_UNTIL } }, facts: { occurredAt } }).record;
    // The 0038 guard admits exactly these keys; the full record is rebuilt from them.
    const activation = { schemaVersion: 1, assignmentId: a.assignmentId, subjectKey: a.subjectKey, bindingId: a.bindingId,
        membershipId: a.membershipId, grantId: a.grantId, scope: a.scope, occurredAt,
        admission: { authorityId: record.authorityId, revision: record.revision, scope: record.scope,
            decisionSha256: record.decisionSha256, payload: record.payload } };
    return freeze({ record, activation, effect,
        command: { ...command, authorityRef: { authorityId: record.authorityId, revision: record.revision, sha256: record.decisionSha256 } } });
}

// A stored activation must be exactly what this row and identity compile to at its instant.
function retainedAssignmentActivation(assignment, identity) {
    const stored = assignment.activation;
    if (!stored || typeof stored !== 'object') fail();
    const expected = compileAssignmentAdmission({ assignment, identity, occurredAt: instant(stored.occurredAt) });
    if (!equal(stored, expected.activation)) fail();
    return expected;
}

// The data repository's expected-revision vector for a loaded snapshot.
function revisionsOf(snapshot) {
    const order = (x, y) => x < y ? -1 : x > y ? 1 : 0;
    return freeze({ tenant: snapshot.tenantAggregate.tenant.revision, organisation: snapshot.tenantAggregate.organisations[0].revision,
        membership: snapshot.membershipState.revision, entitlement: snapshot.entitlementState.revision, flags: snapshot.flags.revision,
        advisorAssignments: snapshot.advisorAssignments.map(item => ({ assignmentId: item.assignmentId, revision: item.revision }))
            .sort((x, y) => order(x.assignmentId, y.assignmentId)),
        usage: snapshot.usage.map(item => ({ grantId: item.grantId, revision: item.revision })).sort((x, y) => order(x.grantId, y.grantId)) });
}

// Canonical writes, in order, against the organisation's current snapshot. The
// consultant is the recorded actor: the staff subject stays on the assignment row.
function assignmentCommands(assignment, snapshot, revisions, occurredAt) {
    const a = assignment, at = instant(occurredAt);
    const expiresAt = new Date(Date.parse(at) + INVITATION_WINDOW_MS).toISOString();
    let expected = copy(revisions, 65536);
    const commands = [];
    function add(suffix, type, payload, next) {
        commands.push({ ...a.scope, operationId: `assignment:${a.assignmentId}:${suffix}`, actorSubjectKey: a.subjectKey,
            type, expectedRevisions: expected, payload });
        expected = { ...expected, ...next };
    }
    const grant = { ...a.scope, grantId: a.grantId, code: SERVICE, status: 'active', validFrom: at,
        validUntil: ASSIGNMENT_VALID_UNTIL, agreementRef: a.assignmentId, modules: [], frameworks: [], limits: {},
        coverage: [], actions: [] };
    const entitlement = snapshot.entitlementState;
    if (entitlement.grants.some(row => row.grantId === a.grantId)) fail();
    add('grant', 'entitlement.update', { ...entitlement, revision: entitlement.revision + 1, grants: [...entitlement.grants, grant] },
        { entitlement: entitlement.revision + 1 });
    const flags = snapshot.flags;
    if (flags.enabled[FLAG] !== true) {
        add('flag', 'flags.update', { ...flags, revision: flags.revision + 1, enabled: { ...flags.enabled, [FLAG]: true } },
            { flags: flags.revision + 1 });
    }
    const membership = snapshot.membershipState.revision;
    add('invite', 'membership.command', { action: 'invite', payload: { invitationId: a.invitationId, subjectKey: a.subjectKey,
        roles: ['fractional_advisor'], validFrom: at, validUntil: ASSIGNMENT_VALID_UNTIL, grantEvidenceId: a.assignmentId,
        expiresAt } }, { membership: membership + 1 });
    add('accept', 'membership.command', { action: 'accept', payload: { invitationId: a.invitationId, membershipId: a.membershipId } },
        { membership: membership + 2 });
    if (snapshot.advisorAssignments.some(row => row.assignmentId === a.assignmentId)) fail();
    add('advisor', 'advisor.put', { schemaVersion: 1, assignmentId: a.assignmentId, ...a.scope, membershipId: a.membershipId,
        subjectKey: a.subjectKey, status: 'active', validFrom: at, validUntil: ASSIGNMENT_VALID_UNTIL,
        modules: ADVISOR_MODULES, permissions: [...ADVISOR_PERMISSIONS], grantEvidenceId: a.assignmentId, revision: 0, updatedAt: at },
    { advisorAssignments: [...expected.advisorAssignments, { assignmentId: a.assignmentId, revision: 0 }]
        .sort((x, y) => x.assignmentId < y.assignmentId ? -1 : x.assignmentId > y.assignmentId ? 1 : 0) });
    return freeze(commands);
}

// Revoke an activated assignment against the organisation's current snapshot:
// the advisor row and the service grant are revoked (status-only history), the
// organisation flag is cleared only when no other active advisory grant remains,
// and the membership is removed last, which ends access on the next request.
// Parts already gone are skipped, so a partly cleaned organisation still revokes.
function assignmentRevokeCommands(assignment, snapshot, revisions, occurredAt, actorSubjectKey) {
    const a = assignment, at = instant(occurredAt); subject(actorSubjectKey);
    let expected = copy(revisions, 65536);
    const commands = [];
    function add(suffix, type, payload, next) {
        commands.push({ ...a.scope, operationId: `assignment:${a.assignmentId}:revoke:${suffix}`, actorSubjectKey,
            type, expectedRevisions: expected, payload });
        expected = { ...expected, ...next };
    }
    const advisor = snapshot.advisorAssignments.find(row => row.assignmentId === a.assignmentId);
    if (advisor && advisor.status !== 'revoked') {
        add('advisor', 'advisor.put', { ...advisor, status: 'revoked', revision: advisor.revision + 1, updatedAt: at },
            { advisorAssignments: expected.advisorAssignments.map(row => row.assignmentId === a.assignmentId ? { ...row, revision: advisor.revision + 1 } : row) });
    }
    const entitlement = snapshot.entitlementState;
    const grant = entitlement.grants.find(row => row.grantId === a.grantId);
    if (grant && grant.status !== 'revoked') {
        add('grant', 'entitlement.update', { ...entitlement, revision: entitlement.revision + 1,
            grants: entitlement.grants.map(row => row.grantId === a.grantId ? { ...row, status: 'revoked' } : row) },
        { entitlement: entitlement.revision + 1 });
    }
    const others = entitlement.grants.some(row => row.grantId !== a.grantId && row.code === SERVICE && row.status === 'active');
    if (!others && snapshot.flags.enabled[FLAG] === true) {
        add('flag', 'flags.update', { ...snapshot.flags, revision: snapshot.flags.revision + 1,
            enabled: { ...snapshot.flags.enabled, [FLAG]: false } }, { flags: snapshot.flags.revision + 1 });
    }
    const member = snapshot.membershipState.memberships.find(row => row.membershipId === a.membershipId);
    if (member && member.status !== 'removed') {
        if (member.subjectKey !== a.subjectKey) fail();
        add('member', 'membership.command', { action: 'remove', payload: { membershipId: a.membershipId } },
            { membership: snapshot.membershipState.revision + 1 });
    }
    return freeze(commands);
}

module.exports = { ASSIGNMENT_VALID_UNTIL, ADVISOR_MODULES, SERVICE, FLAG, ROW_FIELDS, derivedId, assignmentRecord, revisionsOf,
    compileAssignmentAdmission, retainedAssignmentActivation, assignmentCommands, assignmentRevokeCommands };
