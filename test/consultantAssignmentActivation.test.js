'use strict';

// #765 B pure compilers: what a consultant's own session writes to activate a
// staff-made assignment, checked against the real domain validators.
const { fixture, NOW } = require('./fixtures/dashboardFixture');
const A = require('../api/shared/consultantAssignments/assignmentActivation');
const { normaliseEntitlementState, resolveEntitlements } = require('../api/shared/appLifecycle/entitlementDomain');
const { applyMembershipCommand } = require('../api/shared/appLifecycle/membershipDomain');
const { normaliseAdvisorAssignment, resolvePortalPermission } = require('../api/shared/appLifecycle/portalPermissions');

const SUBJECT = '74000000-0000-4000-8000-000000000001:74000000-0000-4000-8000-000000000002';
const IDENTITY = { policyId: 'synthetic-policy', policyRevision: 0,
    issuer: 'https://login.microsoftonline.com/74000000-0000-4000-8000-000000000001/v2.0',
    identityTenantId: '74000000-0000-4000-8000-000000000001', oid: '74000000-0000-4000-8000-000000000002', audience: 'synthetic-audience' };
const id = n => `7500000${n}-0000-4000-8000-000000000001`;
const AT = new Date(Date.parse(NOW) + 1000).toISOString();
function setup(overrides = {}) {
    const f = { ...fixture(), advisorAssignments: [] };
    const row = { assignment_id: id(1), tenant_id: f.scope.tenantId, organisation_id: f.scope.organisationId,
        consultant_account_id: id(2), account_type: 'consultant', subject_key: SUBJECT, consultant_display_name: 'Synthetic Consultant',
        authority_id: id(3), binding_id: id(4), membership_id: id(5), invitation_id: id(6), grant_id: id(7),
        created_at: new Date(NOW), activation: null, revoked_at: null, revoked_by: null, ...overrides };
    return { f, row, a: A.assignmentRecord(row) };
}
function apply(f, commands) {
    let membership = f.membershipState, entitlement = f.entitlementState, flags = f.flags, advisor = null;
    for (const command of commands) {
        if (command.type === 'entitlement.update') entitlement = normaliseEntitlementState(command.payload, f.tenantAggregate);
        else if (command.type === 'flags.update') flags = command.payload;
        else if (command.type === 'membership.command') membership = applyMembershipCommand(membership, f.tenantAggregate,
            { ...f.scope, expectedRevision: membership.revision, actorSubjectKey: command.actorSubjectKey, now: AT, ...command.payload });
        else if (command.type === 'advisor.put') advisor = normaliseAdvisorAssignment({ ...command.payload, updatedAt: AT });
        else throw new Error('unexpected command ' + command.type);
    }
    return { membership, entitlement, flags, advisor };
}
const revisions = f => ({ tenant: 0, organisation: 0, membership: f.membershipState.revision, entitlement: f.entitlementState.revision,
    flags: f.flags.revision, advisorAssignments: [], usage: [] });

test('the runtime row never carries the staff subject, reason or staff operation ID, and timestamps may be Dates', () => {
    const { a } = setup();
    expect(a.createdAt).toBe(new Date(NOW).toISOString());
    for (const key of ['staffSubject', 'staff_subject', 'reasonCode', 'operationId']) expect(a).not.toHaveProperty(key);
    expect(() => A.assignmentRecord({ ...setup().row, staff_subject: SUBJECT })).toThrow();
    expect(() => A.assignmentRecord({ ...setup().row, account_type: 'company' })).toThrow();
    expect(() => A.assignmentRecord({ ...setup().row, binding_id: id(3) })).toThrow();
    expect(A.derivedId(id(1), 'publication')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(A.derivedId(id(1), 'publication')).toBe(a.publicationOperationId);
    expect(a.publicationOperationId).not.toBe(a.admissionOperationId);
});

test('activation has exactly the keys the 0038 guard admits and replays only for the same identity', () => {
    const { a } = setup();
    const compiled = A.compileAssignmentAdmission({ assignment: a, identity: IDENTITY, occurredAt: AT });
    expect(Object.keys(compiled.activation).sort()).toEqual(['admission', 'assignmentId', 'bindingId', 'grantId', 'membershipId',
        'occurredAt', 'schemaVersion', 'scope', 'subjectKey']);
    expect(Object.keys(compiled.activation.admission).sort()).toEqual(['authorityId', 'decisionSha256', 'payload', 'revision', 'scope']);
    expect(compiled.activation.admission.payload).toMatchObject({ decision: 'eligible', actorSubjectKey: SUBJECT, validFrom: AT,
        target: a.scope, validUntil: A.ASSIGNMENT_VALID_UNTIL });
    expect(compiled.command).toMatchObject({ bindingId: a.bindingId, membershipId: a.membershipId, invitationId: a.invitationId,
        validFrom: AT, authorityRef: { authorityId: a.authorityId, revision: 0, sha256: compiled.record.decisionSha256 } });
    const stored = JSON.parse(JSON.stringify(compiled.activation));
    expect(A.retainedAssignmentActivation({ ...a, activation: stored }, IDENTITY).record).toEqual(compiled.record);
    expect(() => A.retainedAssignmentActivation({ ...a, activation: { ...stored, bindingId: id(8) } }, IDENTITY)).toThrow();
    expect(() => A.retainedAssignmentActivation({ ...a, activation: stored }, { ...IDENTITY, policyRevision: 1 })).toThrow();
    expect(() => A.compileAssignmentAdmission({ assignment: a, identity: { ...IDENTITY, oid: '76000000-0000-4000-8000-000000000002' }, occurredAt: AT })).toThrow();
    const revoked = setup({ revoked_at: new Date(AT), revoked_by: SUBJECT }).a;
    expect(() => A.compileAssignmentAdmission({ assignment: revoked, identity: IDENTITY, occurredAt: AT })).toThrow();
});

test('commands grant the advisory service, enable its flag once, invite and accept the advisor, and add the advisor row', () => {
    const { f, a } = setup();
    const commands = A.assignmentCommands(a, f, revisions(f), AT);
    expect(commands.map(c => c.type + (c.payload.action ? ':' + c.payload.action : ''))).toEqual(
        ['entitlement.update', 'flags.update', 'membership.command:invite', 'membership.command:accept', 'advisor.put']);
    expect(new Set(commands.map(c => c.operationId)).size).toBe(commands.length);
    for (const c of commands) expect(c.actorSubjectKey).toBe(SUBJECT);
    const state = apply(f, commands);
    const member = state.membership.memberships.find(m => m.membershipId === a.membershipId);
    expect(member).toMatchObject({ subjectKey: SUBJECT, roles: ['fractional_advisor'], status: 'active' });
    expect(resolveEntitlements(state.entitlement, f.tenantAggregate, f.scope, AT, state.flags).services.fractional_advisory)
        .toMatchObject({ entitled: true, enabled: true });
    const later = new Date(Date.parse(AT) + 5000).toISOString();
    const check = (permission, module) => resolvePortalPermission(state.membership, f.tenantAggregate,
        { ...f.scope, subjectKey: SUBJECT, permission, module }, state.advisor, later);
    expect(check('assessment.read', 'cyber_security').role).toBe('fractional_advisor');
    expect(check('evidence.review', 'evidence').role).toBe('fractional_advisor');
    for (const [permission, module] of [['membership.manage', 'overview'], ['advisor.manage', 'overview'],
        ['organisation.manage', 'overview'], ['contact.request', 'overview']]) expect(() => check(permission, module)).toThrow();
    // Each command expects the revisions its predecessors produce.
    expect(commands[1].expectedRevisions.entitlement).toBe(f.entitlementState.revision + 1);
    expect(commands[3].expectedRevisions.membership).toBe(f.membershipState.revision + 1);
    expect(commands[4].expectedRevisions.membership).toBe(f.membershipState.revision + 2);
});

test('an already enabled flag is not rewritten, and a reused grant or advisor ID is refused', () => {
    const { f, a } = setup();
    const enabled = { ...f, flags: { ...f.flags, enabled: { ...f.flags.enabled, [A.FLAG]: true } } };
    expect(A.assignmentCommands(a, enabled, revisions(enabled), AT).map(c => c.type)).not.toContain('flags.update');
    const taken = { ...f, entitlementState: { ...f.entitlementState, grants: [...f.entitlementState.grants, { grantId: a.grantId }] } };
    expect(() => A.assignmentCommands(a, taken, revisions(f), AT)).toThrow();
    const advised = { ...f, advisorAssignments: [{ assignmentId: a.assignmentId, revision: 0 }] };
    expect(() => A.assignmentCommands(a, advised, revisions(f), AT)).toThrow();
});
