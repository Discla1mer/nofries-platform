'use strict';

// #1397: pure compilers for a staff-added colleague (0057). The colleague's own
// session claims and activates the row: these functions decide every canonical
// write, the activation record the 0057 guard checks and the revision-0 admission.
// No I/O here; the runtime repository loads the row and snapshot and executes.
// Same shape as consultant assignments (assignmentActivation.js), without a grant,
// flag or advisor row: a colleague is an ordinary editor or viewer member.
const { fields, copy, freeze, uuid, subject, instant, hash, equal } = require('../appLifecycle/dashboardRuntimeRecords');
const { applyAdmissionCommand, normaliseStableIdentity } = require('../appLifecycle/dashboardOnboardingDomain');
const { derivedId, colleagueEmail, ROLES } = require('./colleagueIds');

// Membership lasts until removed; removal ends access on the next request.
const COLLEAGUE_VALID_UNTIL = '9999-12-31T00:00:00.000Z';
const INVITATION_WINDOW_MS = 60 * 60 * 1000;
const ROW_FIELDS = ['colleague_id', 'tenant_id', 'organisation_id', 'email', 'role', 'authority_id', 'binding_id', 'membership_id',
    'invitation_id', 'created_at', 'expires_at', 'subject_key', 'activation', 'revoked_at', 'revoked_by'];
const fail = () => { throw new Error('colleague_invitation_invalid'); };
const iso = value => value instanceof Date ? value.toISOString() : value;

// The runtime's view of one row: never the staff subject, reason or staff operation ID.
function colleagueRecord(row) {
    if (!row || typeof row !== 'object' || Object.keys(row).some(key => !ROW_FIELDS.includes(key))) fail();
    const plain = Object.fromEntries(ROW_FIELDS.map(key => [key, iso(row[key])]));
    const r = fields(copy(plain, 300000), ROW_FIELDS);
    for (const key of ['colleague_id', 'authority_id', 'binding_id', 'membership_id', 'invitation_id']) uuid(r[key]);
    if (r.subject_key !== null) subject(r.subject_key);
    if (typeof r.tenant_id !== 'string' || typeof r.organisation_id !== 'string' || colleagueEmail(r.email) !== r.email ||
        !ROLES.includes(r.role) || (r.subject_key === null) !== (r.activation === null)) fail();
    const ids = ['colleague_id', 'authority_id', 'binding_id', 'membership_id', 'invitation_id'].map(key => r[key]);
    if (new Set(ids).size !== ids.length) fail();
    return freeze({ colleagueId: r.colleague_id, scope: { tenantId: r.tenant_id, organisationId: r.organisation_id },
        email: r.email, role: r.role, subjectKey: r.subject_key, authorityId: r.authority_id, bindingId: r.binding_id,
        membershipId: r.membership_id, invitationId: r.invitation_id, createdAt: instant(r.created_at), expiresAt: instant(r.expires_at),
        activation: r.activation, revokedAt: r.revoked_at === null ? null : instant(r.revoked_at),
        publicationOperationId: derivedId(r.colleague_id, 'publication'), admissionOperationId: derivedId(r.colleague_id, 'admission') });
}

// Everything that depends only on the row, the claiming identity and the instant.
function compileColleagueAdmission({ colleague: c, identity: rawIdentity, occurredAt }) {
    const identity = normaliseStableIdentity(rawIdentity); instant(occurredAt);
    const subjectKey = `${identity.identityTenantId}:${identity.oid}`;
    if (c.subjectKey !== null && c.subjectKey !== subjectKey || c.revokedAt !== null) fail();
    const command = { operationId: c.publicationOperationId, bindingId: c.bindingId, scope: c.scope,
        membershipId: c.membershipId, invitationId: c.invitationId, grantEvidenceId: c.colleagueId, identity,
        validFrom: occurredAt, validUntil: COLLEAGUE_VALID_UNTIL };
    const effect = { schemaVersion: 1, operationType: 'publish_existing_membership',
        ...Object.fromEntries(Object.entries(command).filter(([key]) => key !== 'operationId')) };
    const approval = { schemaVersion: 1, colleagueId: c.colleagueId, scope: c.scope, role: c.role, emailSha256: hash(c.email),
        createdAt: c.createdAt };
    const record = applyAdmissionCommand({ predecessor: null, command: { schemaVersion: 1,
        operationType: 'publishAdmissionDecision', operationId: c.admissionOperationId, actorSubjectKey: subjectKey,
        authorityId: c.authorityId, expectedRevision: null, expectedHeadSha256: null,
        payload: { target: c.scope, identityPolicyRef: { policyId: identity.policyId, policyRevision: identity.policyRevision },
            approvedEffectSha256: hash(effect), evidenceRefs: [{ kind: 'approval', id: c.colleagueId, sha256: hash(approval) }],
            validFrom: occurredAt, validUntil: COLLEAGUE_VALID_UNTIL } }, facts: { occurredAt } }).record;
    // The 0057 guard admits exactly these keys; the full record is rebuilt from them.
    const activation = { schemaVersion: 1, colleagueId: c.colleagueId, subjectKey, role: c.role, bindingId: c.bindingId,
        membershipId: c.membershipId, scope: c.scope, occurredAt,
        admission: { authorityId: record.authorityId, revision: record.revision, scope: record.scope,
            decisionSha256: record.decisionSha256, payload: record.payload } };
    return freeze({ subjectKey, record, activation, effect,
        command: { ...command, authorityRef: { authorityId: record.authorityId, revision: record.revision, sha256: record.decisionSha256 } } });
}

// A stored activation must be exactly what this row and identity compile to at its instant.
function retainedColleagueActivation(colleague, identity) {
    const stored = colleague.activation;
    if (!stored || typeof stored !== 'object' || colleague.subjectKey === null) fail();
    const expected = compileColleagueAdmission({ colleague, identity, occurredAt: instant(stored.occurredAt) });
    if (!equal(stored, expected.activation)) fail();
    return expected;
}

// Canonical writes, in order, against the organisation's current snapshot: invite in
// the staff-chosen role, then accept. The colleague is the recorded actor; the staff
// subject stays on the row. A subject already in this organisation is refused.
function colleagueCommands(colleague, subjectKey, snapshot, revisions, occurredAt) {
    const c = colleague, at = instant(occurredAt); subject(subjectKey);
    if (snapshot.membershipState.memberships.some(row => row.subjectKey === subjectKey && row.status !== 'removed') ||
        snapshot.membershipState.invitations.some(row => row.invitationId === c.invitationId)) fail();
    const expiresAt = new Date(Date.parse(at) + INVITATION_WINDOW_MS).toISOString();
    let expected = copy(revisions, 65536);
    const commands = [];
    function add(suffix, type, payload, next) {
        commands.push({ ...c.scope, operationId: `colleague:${c.colleagueId}:${suffix}`, actorSubjectKey: subjectKey,
            type, expectedRevisions: expected, payload });
        expected = { ...expected, ...next };
    }
    const membership = snapshot.membershipState.revision;
    add('invite', 'membership.command', { action: 'invite', payload: { invitationId: c.invitationId, subjectKey,
        roles: [c.role], validFrom: at, validUntil: COLLEAGUE_VALID_UNTIL, grantEvidenceId: c.colleagueId, expiresAt } },
    { membership: membership + 1 });
    add('accept', 'membership.command', { action: 'accept', payload: { invitationId: c.invitationId, membershipId: c.membershipId } },
        { membership: membership + 2 });
    return freeze(commands);
}

module.exports = { COLLEAGUE_VALID_UNTIL, ROW_FIELDS, colleagueRecord, compileColleagueAdmission, retainedColleagueActivation,
    colleagueCommands };
