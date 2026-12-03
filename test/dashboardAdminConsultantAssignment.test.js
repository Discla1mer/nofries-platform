'use strict';

// /operator consultant assign and unassign (#765 B): the two-step action and the
// guarded repository. Synthetic values only.
jest.mock('../api/shared/appLifecycle/postgresDashboardRepository', () => ({ createPostgresDashboardRepository: jest.fn() }));
jest.mock('../api/shared/appLifecycle/postgresDashboardBootstrap', () => {
    const actual = jest.requireActual('../api/shared/appLifecycle/postgresDashboardBootstrap');
    return { ...actual, dataStorage: { ...actual.dataStorage, loadSnapshotForUpdate: jest.fn() } };
});
const { Readable } = require('node:stream');
const { createConsultantAssignmentAction } = require('../api/shared/dashboardAdmin/consultantAssignmentActions');
const { consultantAssignment, assignmentIds, CAPABILITY_SQL } = require('../api/shared/dashboardAdmin/consultantAssignmentRepository');
const { fixture, actor } = require('./fixtures/dashboardAdminMembershipActions');
const { subjectHash } = require('../api/shared/customerSignup/customerAuthority');
const { DashboardAdminError } = require('../api/shared/dashboardAdmin/service');
const bootstrap = require('../api/shared/appLifecycle/postgresDashboardBootstrap');

const uid = n => `76000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CONSULTANT_SUBJECT = fixture().selector.subjectKey.slice(0, 36) + ':' + uid(2), CONSULTANT_ACCOUNT = uid(3);
const CONSULTANT_SCOPE = { tenantId: 'consultant-tenant', organisationId: 'consultant-org' };

function staff() {
    const h = fixture();
    const { readApprovedAction, ...config } = h.config;
    const consultantRecord = { ...h.record, subjectKey: CONSULTANT_SUBJECT, email: 'adviser@example.invalid', ...CONSULTANT_SCOPE };
    const byName = new Map([['customer-subjects/' + subjectHash(h.selector.subjectKey) + '.json', h.record],
        ['customer-subjects/' + subjectHash(CONSULTANT_SUBJECT) + '.json', consultantRecord]]);
    config.authorityContainer = { url: config.authorityContainer.url, getBlockBlobClient: name => ({ async download() {
        if (!byName.has(name)) throw Object.assign(new Error(), { statusCode: 404, code: 'BlobNotFound' });
        const bytes = Buffer.from(JSON.stringify(byName.get(name)));
        return { contentLength: bytes.length, etag: '"authority"', readableStreamBody: Readable.from([bytes]) };
    } }) };
    const account = { accountId: CONSULTANT_ACCOUNT, accountType: 'consultant', email: 'adviser@example.invalid',
        activation: { subjectKey: CONSULTANT_SUBJECT }, organisations: [CONSULTANT_SCOPE] };
    const accountStore = { load: jest.fn(async () => ({ record: account })) };
    const witness = { membershipRevision: 2, live: null };
    const change = jest.fn(async (command, approved) => approved ? { assignmentId: uid(9), status: 'pending' } : witness);
    const run = createConsultantAssignmentAction({ ...config, accountStore, createRepository: guard => ({ async consultantAssignment(...args) {
        await guard(); return change(...args);
    } }) });
    const input = { selector: h.selector, confirmationEmail: h.record.email, expectedMembershipRevision: 2, consultantEmail: 'adviser@example.invalid',
        displayName: 'Synthetic Adviser', reasonCode: 'onboarding', action: 'assign', step: 'approve' };
    return { ...h, account, accountStore, change, call: patch => run(actor, { ...input, ...patch }, { request: {}, signal: new AbortController().signal }) };
}

describe('consultant assignment action', () => {
    test('approve then apply once, binding staff, scope, consultant and reason code; a second apply is refused', async () => {
        const h = staff(), { operationId, witness } = await h.call({});
        expect(witness).toEqual({ membershipRevision: 2, live: null });
        await expect(h.call({ step: 'apply', operationId })).resolves.toMatchObject({ outcome: 'succeeded', status: 'pending' });
        const records = [...h.state.rows.entries()].filter(([key]) => key.startsWith('dashboard-admin-consultant-assignment/' + operationId + '/'));
        expect(records.map(([key]) => key.split('/').pop()).sort()).toEqual(['approval.json', 'attempt.json', 'outcome.json']);
        for (const [, row] of records) {
            expect(row.command).toMatchObject({ actorSubjectKey: actor.subjectKey, action: 'assign', reasonCode: 'onboarding',
                operationId, consultant: { accountId: CONSULTANT_ACCOUNT, subjectKey: CONSULTANT_SUBJECT, displayNameLength: 17 } });
            // The staff-typed display name is kept as a digest only.
            expect(JSON.stringify(row)).not.toContain('Synthetic Adviser');
        }
        await expect(h.call({ step: 'apply', operationId })).rejects.toBeDefined();
        expect(h.change).toHaveBeenCalledTimes(2);
    });
    test('a different consultant or display name cannot use an approval', async () => {
        const h = staff(), { operationId } = await h.call({});
        await expect(h.call({ step: 'apply', operationId, displayName: 'Someone Else' })).rejects.toMatchObject({ statusCode: 403 });
        expect(h.change).toHaveBeenCalledTimes(1);
    });
    test.each([
        ['not a consultant', account => ({ ...account, accountType: 'company' })],
        ['not activated', account => ({ ...account, activation: null, identitySubjectKey: CONSULTANT_SUBJECT })],
        ['without organisations', account => ({ ...account, organisations: [] })],
        ['another email on the record', account => ({ ...account, email: 'other@example.invalid' })]
    ])('refuses a consultant account that is %s', async (_name, change) => {
        const h = staff();
        h.accountStore.load.mockResolvedValueOnce({ record: change(h.account) });
        await expect(h.call({})).rejects.toMatchObject({ statusCode: 409 });
        expect(h.change).not.toHaveBeenCalled();
    });
    test('unassign needs only the account to identify the live row, not a live sign-in', async () => {
        const h = staff();
        h.accountStore.load.mockResolvedValueOnce({ record: { ...h.account, activation: null, identitySubjectKey: CONSULTANT_SUBJECT, organisations: [] } });
        await expect(h.call({ action: 'unassign' })).resolves.toMatchObject({ action: 'unassign' });
        expect(h.change.mock.calls[0][0]).toMatchObject({ action: 'unassign', consultant: { accountId: CONSULTANT_ACCOUNT, subjectKey: CONSULTANT_SUBJECT } });
    });
    test.each([{ reasonCode: 'onboarding', action: 'unassign' }, { reasonCode: 'support' }])('an approval cannot be applied with a changed command %j', async patch => {
        const h = staff(), { operationId } = await h.call({});
        await expect(h.call({ step: 'apply', operationId, ...patch })).rejects.toMatchObject({ statusCode: 403 });
        expect(h.change).toHaveBeenCalledTimes(1);
    });
    test.each([{ reasonCode: 'because' }, { action: 'delete' }, { displayName: '' }, { displayName: ' padded' }, { consultantEmail: 'a b@example.invalid' },
        { confirmationEmail: 'wrong@example.invalid' }])('refuses invalid input %j before any repository call', async patch => {
        const h = staff();
        await expect(h.call(patch)).rejects.toBeDefined();
        expect(h.change).not.toHaveBeenCalled();
    });
    test('an unbound assigner capability is audited as not_applied', async () => {
        const h = staff(), { operationId } = await h.call({});
        h.change.mockImplementationOnce(async () => { throw Object.assign(new DashboardAdminError(503, 'dashboard_admin_unavailable'),
            { notApplied: 'operator_capability_unbound' }); });
        await expect(h.call({ step: 'apply', operationId })).rejects.toMatchObject({ statusCode: 503 });
        expect(h.state.rows.get('dashboard-admin-consultant-assignment/' + operationId + '/outcome.json'))
            .toMatchObject({ outcome: 'not_applied', code: 'operator_capability_unbound' });
    });
});

describe('consultant assignment repository', () => {
    const STAFF = uid(20) + ':' + uid(21), CUSTOMER = uid(22) + ':' + uid(23);
    const selector = { provider: 'external', subjectKey: CUSTOMER, tenantId: 't-1', organisationId: 'o-1' };
    const snapshot = () => ({ tenantAggregate: { tenant: { recordStatus: 'active', revision: 0 }, organisations: [{ recordStatus: 'active', revision: 0 }] }, usage: [],
        membershipState: { revision: 2, memberships: [{ subjectKey: CUSTOMER, status: 'active' }] } });
    const command = (patch = {}) => ({ selector, expectedMembershipRevision: 2, actorSubjectKey: STAFF, action: 'assign', reasonCode: 'onboarding',
        operationId: uid(30), consultant: { accountId: CONSULTANT_ACCOUNT, subjectKey: CONSULTANT_SUBJECT, displayName: 'Synthetic Adviser' }, ...patch });
    function tx({ live = [], capability = true } = {}) {
        const calls = [];
        return { calls, async query(sql, params) {
            calls.push(sql.replace(/\s+/g, ' ').trim());
            if (sql.includes('FOR UPDATE')) return { rows: live };
            if (sql === CAPABILITY_SQL) return { rows: [{ available: capability }] };
            if (sql.startsWith('INSERT')) { calls.params = params; return { rowCount: 1 }; }
            return { rows: [] };
        } };
    }
    beforeEach(() => { bootstrap.dataStorage.loadSnapshotForUpdate.mockImplementation(async () => snapshot()); });
    test('approve returns the witness and writes nothing', async () => {
        const t = tx();
        await expect(consultantAssignment(t, command(), null, () => '2026-12-03T08:00:00.000Z')).resolves.toEqual({ membershipRevision: 2, live: null });
        expect(t.calls.some(sql => /^(INSERT|UPDATE)|SET LOCAL ROLE/.test(sql))).toBe(false);
    });
    test('apply checks the SET-only capability, then inserts as the assigner with IDs derived from the operation', async () => {
        const t = tx();
        await expect(consultantAssignment(t, command(), { membershipRevision: 2, live: null }, () => '2026-12-03T08:00:00.000Z'))
            .resolves.toEqual({ assignmentId: assignmentIds(uid(30)).assignmentId, status: 'pending' });
        const order = t.calls.map(sql => sql.startsWith('SELECT pg_has_role') ? 'capability' : sql.startsWith('SET LOCAL ROLE') ? sql : sql.startsWith('INSERT') ? 'insert' : null).filter(Boolean);
        expect(order).toEqual(['capability', 'SET LOCAL ROLE nofries_consultant_assigner', 'insert']);
        const ids = assignmentIds(uid(30));
        expect(t.calls.params).toEqual([ids.assignmentId, 't-1', 'o-1', CONSULTANT_ACCOUNT, CONSULTANT_SUBJECT, 'Synthetic Adviser', STAFF, 'onboarding', uid(30),
            ids.authorityId, ids.bindingId, ids.membershipId, ids.invitationId, ids.grantId]);
    });
    test('an unbound capability is refused before any write', async () => {
        const t = tx({ capability: false });
        await expect(consultantAssignment(t, command(), { membershipRevision: 2, live: null }, () => '2026-12-03T08:00:00.000Z'))
            .rejects.toMatchObject({ statusCode: 503, notApplied: 'operator_capability_unbound' });
        expect(t.calls.some(sql => /^(INSERT|UPDATE)|SET LOCAL ROLE/.test(sql))).toBe(false);
    });
    test.each([
        ['a changed membership revision', { expectedMembershipRevision: 3 }],
        ['the consultant as the staff member', { actorSubjectKey: CONSULTANT_SUBJECT }]
    ])('refuses %s', async (_name, patch) => {
        await expect(consultantAssignment(tx(), command(patch), null, () => '2026-12-03T08:00:00.000Z')).rejects.toMatchObject({ statusCode: 409 });
    });
    test('unassign of an activated assignment ends access as the runtime, then revokes the row as the assigner', async () => {
        const { createPostgresDashboardRepository } = require('../api/shared/appLifecycle/postgresDashboardRepository');
        const executed = [];
        createPostgresDashboardRepository.mockImplementation(({ authoriseAdministration }) => ({ async executeAuthorityCommand(command) {
            if (!authoriseAdministration(command)) throw new Error('not allowed'); executed.push(command.type);
        } }));
        const ids = assignmentIds(uid(31));
        const row = { assignment_id: ids.assignmentId, tenant_id: 't-1', organisation_id: 'o-1', consultant_account_id: CONSULTANT_ACCOUNT,
            account_type: 'consultant', subject_key: CONSULTANT_SUBJECT, consultant_display_name: 'Synthetic Adviser', authority_id: ids.authorityId,
            binding_id: ids.bindingId, membership_id: ids.membershipId, invitation_id: ids.invitationId, grant_id: ids.grantId,
            created_at: '2026-12-03T07:00:00.000Z', activation: { activatedAt: '2026-12-03T07:30:00.000Z' }, revoked_at: null, revoked_by: null };
        bootstrap.dataStorage.loadSnapshotForUpdate.mockImplementation(async () => ({ ...snapshot(),
            membershipState: { revision: 2, memberships: [{ subjectKey: CUSTOMER, status: 'active' },
                { membershipId: ids.membershipId, subjectKey: CONSULTANT_SUBJECT, status: 'active' }] },
            advisorAssignments: [{ assignmentId: ids.assignmentId, status: 'active', revision: 0 }],
            entitlementState: { revision: 1, grants: [] }, flags: { revision: 1, enabled: {} } }));
        const t = tx({ live: [row] });
        const query = t.query.bind(t);
        t.query = async (sql, params) => sql.startsWith('UPDATE') ? (t.calls.push('UPDATE'), { rows: [{ assignment_id: ids.assignmentId }] })
            : sql.includes('clock_timestamp') ? { rows: [{ at: '2026-12-03T08:00:00.000Z' }] } : query(sql, params);
        const witness = { membershipRevision: 2, live: { assignmentId: ids.assignmentId, consultantAccountId: CONSULTANT_ACCOUNT, activated: true } };
        await expect(consultantAssignment(t, command({ action: 'unassign' }), witness, () => '2026-12-03T08:00:00.000Z'))
            .resolves.toEqual({ assignmentId: ids.assignmentId, status: 'revoked' });
        expect(executed).toEqual(expect.arrayContaining(['advisor.put', 'membership.command']));
        const role = t.calls.indexOf('SET LOCAL ROLE nofries_consultant_assigner');
        expect(role).toBeGreaterThan(-1);
        expect(t.calls.indexOf('UPDATE')).toBeGreaterThan(role);
    });
    test('unassign without a live assignment for that consultant is refused', async () => {
        await expect(consultantAssignment(tx(), command({ action: 'unassign' }), null, () => '2026-12-03T08:00:00.000Z')).rejects.toMatchObject({ statusCode: 409 });
    });
    test('a witness that changed since approval is refused before any write', async () => {
        const t = tx();
        await expect(consultantAssignment(t, command(), { membershipRevision: 1, live: null }, () => '2026-12-03T08:00:00.000Z')).rejects.toMatchObject({ statusCode: 409 });
        expect(t.calls.some(sql => /^(INSERT|UPDATE)|SET LOCAL ROLE/.test(sql))).toBe(false);
    });
});
