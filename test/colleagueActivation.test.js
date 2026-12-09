'use strict';

// #1397 pure compilers: what a staff-added colleague's own session writes to join the
// company, checked against the real domain validators. Synthetic values only.
const { fixture, NOW } = require('./fixtures/dashboardFixture');
const C = require('../api/shared/colleagueInvitations/colleagueActivation');
const { colleagueIds } = require('../api/shared/colleagueInvitations/colleagueIds');
const { applyMembershipCommand } = require('../api/shared/appLifecycle/membershipDomain');
const { resolvePortalPermission } = require('../api/shared/appLifecycle/portalPermissions');

const SUBJECT = '74000000-0000-4000-8000-000000000001:74000000-0000-4000-8000-000000000002';
const IDENTITY = { policyId: 'synthetic-policy', policyRevision: 0,
    issuer: 'https://login.microsoftonline.com/74000000-0000-4000-8000-000000000001/v2.0',
    identityTenantId: '74000000-0000-4000-8000-000000000001', oid: '74000000-0000-4000-8000-000000000002', audience: 'synthetic-audience' };
const AT = new Date(Date.parse(NOW) + 1000).toISOString();
const ids = colleagueIds('76000000-0000-4000-8000-000000000001');
function setup(overrides = {}) {
    const f = { ...fixture(), advisorAssignments: [] };
    const row = { colleague_id: ids.colleagueId, tenant_id: f.scope.tenantId, organisation_id: f.scope.organisationId,
        email: 'colleague@example.test', role: 'editor', authority_id: ids.authorityId, binding_id: ids.bindingId,
        membership_id: ids.membershipId, invitation_id: ids.invitationId, created_at: new Date(NOW),
        expires_at: new Date(Date.parse(NOW) + 14 * 86400000), subject_key: null, activation: null, revoked_at: null, revoked_by: null, ...overrides };
    return { f, row, c: C.colleagueRecord(row) };
}
const revisions = f => ({ tenant: 0, organisation: 0, membership: f.membershipState.revision, entitlement: f.entitlementState.revision,
    flags: f.flags.revision, advisorAssignments: [], usage: [] });
function apply(f, commands, at = AT) {
    let membership = f.membershipState;
    for (const command of commands) {
        if (command.type !== 'membership.command') throw new Error('unexpected command ' + command.type);
        membership = applyMembershipCommand(membership, f.tenantAggregate,
            { ...f.scope, expectedRevision: membership.revision, actorSubjectKey: command.actorSubjectKey, now: at, ...command.payload });
    }
    return membership;
}

test('the runtime row never carries the staff subject, reason or staff operation ID, and timestamps may be Dates', () => {
    const { c, row } = setup();
    expect(c.createdAt).toBe(new Date(NOW).toISOString());
    expect(c.subjectKey).toBeNull();
    for (const key of ['staffSubject', 'reasonCode', 'operationId']) expect(c).not.toHaveProperty(key);
    expect(() => C.colleagueRecord({ ...row, staff_subject: SUBJECT })).toThrow();
    expect(() => C.colleagueRecord({ ...row, role: 'admin' })).toThrow();
    expect(() => C.colleagueRecord({ ...row, email: 'Colleague@Example.test' })).toThrow();
    expect(() => C.colleagueRecord({ ...row, binding_id: ids.authorityId })).toThrow();
    expect(() => C.colleagueRecord({ ...row, subject_key: SUBJECT })).toThrow();
    expect(c.publicationOperationId).not.toBe(c.admissionOperationId);
});

test('activation has exactly the keys the 0057 guard admits and replays only for the same identity', () => {
    const { c } = setup();
    const compiled = C.compileColleagueAdmission({ colleague: c, identity: IDENTITY, occurredAt: AT });
    expect(compiled.subjectKey).toBe(SUBJECT);
    expect(Object.keys(compiled.activation).sort()).toEqual(['admission', 'bindingId', 'colleagueId', 'membershipId', 'occurredAt',
        'role', 'schemaVersion', 'scope', 'subjectKey']);
    expect(Object.keys(compiled.activation.admission).sort()).toEqual(['authorityId', 'decisionSha256', 'payload', 'revision', 'scope']);
    expect(compiled.activation.admission.payload).toMatchObject({ decision: 'eligible', actorSubjectKey: SUBJECT, validFrom: AT,
        target: c.scope, validUntil: C.COLLEAGUE_VALID_UNTIL });
    expect(compiled.activation.admission.revision).toBe(0);
    expect(compiled.command).toMatchObject({ bindingId: c.bindingId, membershipId: c.membershipId, invitationId: c.invitationId,
        validFrom: AT, authorityRef: { authorityId: c.authorityId, revision: 0, sha256: compiled.record.decisionSha256 } });
    expect(JSON.stringify(compiled)).not.toContain('colleague@example.test');
    const stored = JSON.parse(JSON.stringify(compiled.activation));
    const claimed = { ...c, subjectKey: SUBJECT, activation: stored };
    expect(C.retainedColleagueActivation(claimed, IDENTITY).record).toEqual(compiled.record);
    expect(() => C.retainedColleagueActivation({ ...claimed, activation: { ...stored, role: 'viewer' } }, IDENTITY)).toThrow();
    expect(() => C.retainedColleagueActivation(claimed, { ...IDENTITY, policyRevision: 1 })).toThrow();
    expect(() => C.retainedColleagueActivation(claimed, { ...IDENTITY, oid: '76000000-0000-4000-8000-000000000002' })).toThrow();
    expect(() => C.retainedColleagueActivation(c, IDENTITY)).toThrow();
    const revoked = setup({ revoked_at: new Date(AT), revoked_by: SUBJECT }).c;
    expect(() => C.compileColleagueAdmission({ colleague: revoked, identity: IDENTITY, occurredAt: AT })).toThrow();
});

test.each(['editor', 'viewer'])('commands invite then accept the colleague as %s, with no grant, flag or advisor row', role => {
    const { f, c } = setup({ role });
    const commands = C.colleagueCommands(c, SUBJECT, f, revisions(f), AT);
    expect(commands.map(x => x.type + ':' + x.payload.action)).toEqual(['membership.command:invite', 'membership.command:accept']);
    for (const x of commands) expect(x.actorSubjectKey).toBe(SUBJECT);
    expect(commands[1].expectedRevisions.membership).toBe(f.membershipState.revision + 1);
    const membership = apply(f, commands);
    expect(membership.memberships.find(m => m.membershipId === c.membershipId)).toMatchObject({ subjectKey: SUBJECT, roles: [role], status: 'active' });
    const later = new Date(Date.parse(AT) + 5000).toISOString();
    const check = (permission, module) => resolvePortalPermission(membership, f.tenantAggregate, { ...f.scope, subjectKey: SUBJECT, permission, module }, null, later);
    expect(check('overview.read', 'overview').role).toBe(role);
    // A viewer sees the overview and issued reports; an editor also works on assessments.
    if (role === 'viewer') expect(() => check('assessment.read', 'cyber_security')).toThrow();
    else expect(check('assessment.write', 'cyber_security').role).toBe('editor');
    expect(() => resolvePortalPermission(membership, f.tenantAggregate, { ...f.scope, subjectKey: SUBJECT, permission: 'membership.manage', module: 'overview' }, null, later)).toThrow();
});

test('a subject already in the organisation, or a reused invitation ID, is refused', () => {
    const { f, c } = setup();
    const OWNER = f.membershipState.memberships[0].subjectKey;
    expect(() => C.colleagueCommands(c, OWNER, f, revisions(f), AT)).toThrow();
    const joined = { ...f, membershipState: apply(f, C.colleagueCommands(c, SUBJECT, f, revisions(f), AT)) };
    expect(() => C.colleagueCommands(c, SUBJECT, joined, revisions(joined), AT)).toThrow();
});
