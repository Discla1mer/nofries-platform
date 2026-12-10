'use strict';

// /operator staff-added colleagues (#1397): the two-step action and the guarded repository.
// Synthetic values only.
jest.mock('../api/shared/appLifecycle/postgresDashboardBootstrap', () => {
    const actual = jest.requireActual('../api/shared/appLifecycle/postgresDashboardBootstrap');
    return { ...actual, dataStorage: { ...actual.dataStorage, loadSnapshotForUpdate: jest.fn() } };
});
const executed = [];
jest.mock('../api/shared/appLifecycle/postgresDashboardRepository', () => ({
    createPostgresDashboardRepository: ({ authoriseAdministration }) => ({ async executeAuthorityCommand(command) {
        if (authoriseAdministration(command) !== true) throw new Error('not authorised');
        executed.push(command);
    } })
}));
const { createColleagueInvitationAction } = require('../api/shared/dashboardAdmin/colleagueInvitationActions');
const { colleagueInvitation, CAPABILITY_SQL, LIVE_SQL, INSERT_SQL, CANCEL_SQL, REMOVE_SQL } = require('../api/shared/dashboardAdmin/colleagueInvitationRepository');
const { colleagueIds, colleagueEmail } = require('../api/shared/colleagueInvitations/colleagueIds');
const { fixture, actor } = require('./fixtures/dashboardAdminMembershipActions');
const { DashboardAdminError } = require('../api/shared/dashboardAdmin/service');
const bootstrap = require('../api/shared/appLifecycle/postgresDashboardBootstrap');

const EMAIL = 'colleague@example.test';
const uid = n => `78000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function staff() {
    const h = fixture();
    const { readApprovedAction, ...config } = h.config;
    const witness = { membershipRevision: 2, live: 0, target: null };
    const change = jest.fn(async (command, approved) => approved ? { colleagueId: uid(1), status: 'invited', expiresAt: '2026-12-23T00:00:00.000Z' } : witness);
    const run = createColleagueInvitationAction({ ...config, createRepository: guard => ({ async colleagueInvitation(...args) {
        await guard(); return change(...args);
    } }) });
    const input = { selector: h.selector, confirmationEmail: h.record.email, expectedMembershipRevision: 2, colleagueEmail: EMAIL,
        role: 'editor', reasonCode: 'customer_request', action: 'add', step: 'approve' };
    return { ...h, change, call: patch => run(actor, Object.fromEntries(Object.entries({ ...input, ...patch }).filter(([, value]) => value !== undefined)),
        { request: {}, signal: new AbortController().signal }) };
}

describe('colleague invitation action', () => {
    test('approve then apply once; audit keeps only a digest of the colleague email', async () => {
        const h = staff(), approved = await h.call({ colleagueEmail: ' Colleague@Example.test ' });
        expect(approved).toMatchObject({ action: 'add', witness: { live: 0, target: null } });
        expect(h.change.mock.calls[0][0].colleague).toEqual({ email: EMAIL, role: 'editor' });
        await expect(h.call({ step: 'apply', operationId: approved.operationId })).resolves.toMatchObject({ outcome: 'succeeded', status: 'invited' });
        const records = [...h.state.rows.entries()].filter(([key]) => key.startsWith('dashboard-admin-colleague-invitation/' + approved.operationId + '/'));
        expect(records.map(([key]) => key.split('/').pop()).sort()).toEqual(['approval.json', 'attempt.json', 'outcome.json']);
        for (const [, row] of records) {
            expect(row.command).toMatchObject({ actorSubjectKey: actor.subjectKey, action: 'add', colleague: { role: 'editor' } });
            expect(JSON.stringify(row).toLowerCase()).not.toContain(EMAIL);
        }
        await expect(h.call({ step: 'apply', operationId: approved.operationId })).rejects.toBeDefined();
        expect(h.change).toHaveBeenCalledTimes(2);
    });
    test('another email or role cannot use an approval', async () => {
        const h = staff(), { operationId } = await h.call({});
        await expect(h.call({ step: 'apply', operationId, colleagueEmail: 'other@example.test' })).rejects.toMatchObject({ statusCode: 403 });
        await expect(h.call({ step: 'apply', operationId, role: 'viewer' })).rejects.toMatchObject({ statusCode: 403 });
        expect(h.change).toHaveBeenCalledTimes(1);
    });
    test.each(['cancel', 'remove'])('%s takes no role', async action => {
        const h = staff();
        h.change.mockResolvedValueOnce({ membershipRevision: 2, live: 1, target: { colleagueId: uid(1), role: 'editor' } });
        await expect(h.call({ action, role: undefined })).resolves.toMatchObject({ action });
        expect(h.change.mock.calls[0][0]).toMatchObject({ action, colleague: { email: EMAIL } });
        expect(h.change.mock.calls[0][0].colleague).not.toHaveProperty('role');
    });
    test('the company account email itself cannot be added as a colleague', async () => {
        const h = staff();
        await expect(h.call({ colleagueEmail: h.record.email.toUpperCase() })).rejects.toMatchObject({ statusCode: 409 });
        expect(h.change).not.toHaveBeenCalled();
    });
    test.each([{ reasonCode: 'because' }, { action: 'invite' }, { role: 'admin' }, { role: 'fractional_advisor' }, { role: undefined },
        { colleagueEmail: 'not-an-email' }, { colleagueEmail: 'a@b@c' }, { action: 'cancel', role: 'editor' },
        { confirmationEmail: 'wrong@example.invalid' }])('refuses invalid input %j before any repository call', async patch => {
        const h = staff();
        await expect(h.call(patch)).rejects.toBeDefined();
        expect(h.change).not.toHaveBeenCalled();
    });
    test('a consultant\'s client company of the same sign-in subject is a valid target (Inkstone set-up)', async () => {
        const h = staff(), client = { ...h.selector, tenantId: '92000000-0000-4000-8000-000000000001', organisationId: '92000000-0000-4000-8000-000000000002' };
        const { operationId } = await h.call({ selector: client });
        await expect(h.call({ selector: client, step: 'apply', operationId })).resolves.toMatchObject({ outcome: 'succeeded', status: 'invited' });
        for (const [command] of h.change.mock.calls) expect(command.selector).toEqual(client);
        // The approval binds the company: it cannot be applied to the account's own organisation.
        const other = staff(), second = await other.call({ selector: client });
        await expect(other.call({ step: 'apply', operationId: second.operationId })).rejects.toMatchObject({ statusCode: 403 });
        expect(other.change).toHaveBeenCalledTimes(1);
    });
    test.each([['another subject', { subjectKey: '93000000-0000-4000-8000-000000000001:93000000-0000-4000-8000-000000000002' }],
        ['the wrong provider', { provider: 'legacy' }]])('a client company target for %s is refused before the repository', async (_, patch) => {
        const h = staff();
        await expect(h.call({ selector: { ...h.selector, organisationId: '92000000-0000-4000-8000-000000000002', ...patch } })).rejects.toBeDefined();
        expect(h.change).not.toHaveBeenCalled();
    });
    test('an unbound inviter capability is audited as not_applied', async () => {
        const h = staff(), { operationId } = await h.call({});
        h.change.mockImplementationOnce(async () => { throw Object.assign(new DashboardAdminError(503, 'dashboard_admin_unavailable'),
            { notApplied: 'operator_capability_unbound' }); });
        await expect(h.call({ step: 'apply', operationId })).rejects.toMatchObject({ statusCode: 503 });
        expect(h.state.rows.get('dashboard-admin-colleague-invitation/' + operationId + '/outcome.json'))
            .toMatchObject({ outcome: 'not_applied', code: 'operator_capability_unbound' });
    });
});

describe('colleague invitation repository', () => {
    const STAFF = uid(20) + ':' + uid(21), CUSTOMER = uid(22) + ':' + uid(23);
    const selector = { provider: 'external', subjectKey: CUSTOMER, tenantId: 't-1', organisationId: 'o-1' };
    const snapshot = () => ({ tenantAggregate: { tenant: { recordStatus: 'active' }, organisations: [{ recordStatus: 'active' }] },
        membershipState: { revision: 2, memberships: [{ subjectKey: CUSTOMER, status: 'active' }] } });
    const command = (patch = {}) => ({ selector, expectedMembershipRevision: 2, actorSubjectKey: STAFF, action: 'add',
        reasonCode: 'customer_request', operationId: uid(30), colleague: { email: EMAIL, role: 'editor' }, ...patch });
    const row = (n, patch = {}) => ({ colleague_id: uid(100 + n), email: `c${n}@example.test`, role: 'viewer', joined: false, current: true, ...patch });
    function tx({ live = [], capability = true } = {}) {
        const calls = [];
        return { calls, async query(sql, params) {
            calls.push(sql.replace(/\s+/g, ' ').trim());
            if (sql === LIVE_SQL) return { rows: live };
            if (sql === CAPABILITY_SQL) return { rows: [{ available: capability }] };
            if (sql === INSERT_SQL) { calls.params = params; return { rowCount: 1, rows: [{ expires_at: new Date('2026-12-23T01:02:03.004Z') }] }; }
            if (sql === CANCEL_SQL || sql === REMOVE_SQL) { calls.params = params; return { rows: [{ colleague_id: params[0] }] }; }
            if (sql.includes('clock_timestamp()')) return { rows: [{ at: '2026-12-09T01:00:00.000Z' }] };
            return { rows: [] };
        } };
    }
    const writes = t => t.calls.some(sql => /^(INSERT|UPDATE)|SET LOCAL ROLE/.test(sql));
    beforeEach(() => { bootstrap.dataStorage.loadSnapshotForUpdate.mockImplementation(async () => snapshot()); });
    test('approve returns the witness and writes nothing; expired unused rows do not count', async () => {
        const t = tx({ live: [row(1), row(2, { current: false }), row(3, { joined: true, current: false })] });
        await expect(colleagueInvitation(t, command(), null)).resolves.toEqual({ membershipRevision: 2, live: 2, target: null });
        expect(writes(t)).toBe(false);
    });
    test('add checks the SET-only capability, then inserts as the inviter with IDs derived from the operation', async () => {
        const t = tx(), witness = { membershipRevision: 2, live: 0, target: null }, ids = colleagueIds(uid(30));
        await expect(colleagueInvitation(t, command(), witness)).resolves.toEqual({ colleagueId: ids.colleagueId, status: 'invited',
            expiresAt: '2026-12-23T01:02:03.004Z' });
        const order = t.calls.map(sql => sql.startsWith('SELECT pg_has_role') ? 'capability' : sql.startsWith('SET LOCAL ROLE') ? sql : sql.startsWith('INSERT') ? 'insert' : null).filter(Boolean);
        expect(order).toEqual(['capability', 'SET LOCAL ROLE nofries_colleague_inviter', 'insert']);
        expect(t.calls.params).toEqual([ids.colleagueId, 't-1', 'o-1', EMAIL, 'editor', STAFF, 'customer_request', uid(30),
            ids.authorityId, ids.bindingId, ids.membershipId, ids.invitationId]);
    });
    test('cancel revokes the unused row for that email as the inviter', async () => {
        const t = tx({ live: [row(1, { email: EMAIL })] });
        const witness = { membershipRevision: 2, live: 1, target: { colleagueId: uid(101), role: 'viewer' } };
        await expect(colleagueInvitation(t, command({ action: 'cancel', colleague: { email: EMAIL } }), witness))
            .resolves.toEqual({ colleagueId: uid(101), status: 'cancelled' });
        expect(t.calls.params).toEqual([uid(101), STAFF]);
    });
    test('remove ends the joined colleague\'s membership as the runtime, then revokes the row as the inviter', async () => {
        executed.length = 0;
        const MEMBER = uid(40);
        bootstrap.dataStorage.loadSnapshotForUpdate.mockImplementation(async () => ({ ...snapshot(), membershipState: { revision: 2,
            memberships: [{ subjectKey: CUSTOMER, status: 'active' }, { membershipId: MEMBER, subjectKey: uid(41) + ':' + uid(42), status: 'active' }] },
        tenantAggregate: { tenant: { recordStatus: 'active', revision: 0 }, organisations: [{ recordStatus: 'active', revision: 0 }] },
        entitlementState: { revision: 1 }, flags: { revision: 1 }, advisorAssignments: [], usage: [] }));
        const t = tx({ live: [row(1, { email: EMAIL, joined: true, membership_id: MEMBER })] });
        const witness = { membershipRevision: 2, live: 1, target: { colleagueId: uid(101), role: 'viewer' } };
        await expect(colleagueInvitation(t, command({ action: 'remove', colleague: { email: EMAIL } }), witness, () => '2026-12-09T00:00:00.000Z'))
            .resolves.toEqual({ colleagueId: uid(101), status: 'removed' });
        expect(executed).toHaveLength(1);
        expect(executed[0]).toMatchObject({ type: 'membership.command', actorSubjectKey: STAFF, payload: { action: 'remove', payload: { membershipId: MEMBER } } });
        const order = t.calls.map(sql => sql.startsWith('SET LOCAL ROLE') ? sql : sql.startsWith('UPDATE') ? 'revoke' : null).filter(Boolean);
        expect(order).toEqual(['SET LOCAL ROLE nofries_colleague_inviter', 'revoke']);
        expect(t.calls.params).toEqual([uid(101), STAFF]);
    });
    test('remove refuses a colleague who has not joined, and cancel refuses one who has', async () => {
        await expect(colleagueInvitation(tx({ live: [row(1, { email: EMAIL })] }), command({ action: 'remove', colleague: { email: EMAIL } }), null))
            .rejects.toMatchObject({ statusCode: 409 });
        await expect(colleagueInvitation(tx({ live: [row(1, { email: EMAIL, joined: true })] }), command({ action: 'cancel', colleague: { email: EMAIL } }), null))
            .rejects.toMatchObject({ statusCode: 409 });
    });
    test('an unbound capability is refused before any write', async () => {
        const t = tx({ capability: false });
        await expect(colleagueInvitation(t, command(), { membershipRevision: 2, live: 0, target: null }))
            .rejects.toMatchObject({ statusCode: 503, notApplied: 'operator_capability_unbound' });
        expect(writes(t)).toBe(false);
    });
    test.each([
        ['a changed membership revision', {}, { expectedMembershipRevision: 3 }],
        ['an email already added', { live: [row(1, { email: EMAIL, current: false })] }, {}],
        ['a tenth live colleague', { live: Array.from({ length: 9 }, (_, n) => row(n)) }, {}],
        ['cancelling an email with no row', {}, { action: 'cancel', colleague: { email: EMAIL } }],
        ['cancelling a colleague who has joined', { live: [row(1, { email: EMAIL, joined: true })] }, { action: 'cancel', colleague: { email: EMAIL } }]
    ])('refuses %s', async (_name, state, patch) => {
        await expect(colleagueInvitation(tx(state), command(patch), null)).rejects.toMatchObject({ statusCode: 409 });
    });
    test('a witness that changed since approval is refused before any write', async () => {
        const t = tx({ live: [row(1)] });
        await expect(colleagueInvitation(t, command(), { membershipRevision: 2, live: 0, target: null })).rejects.toMatchObject({ statusCode: 409 });
        expect(writes(t)).toBe(false);
    });
});

describe('colleague email rule', () => {
    test.each([[' A.Person@Example.TEST ', 'a.person@example.test'], ['x@y', 'x@y'], ['no-at', null], ['a b@c.test', null],
        ['a@b@c', null], [42, null], ['@', null]])('%p -> %p', (raw, expected) => expect(colleagueEmail(raw)).toBe(expected));
});
