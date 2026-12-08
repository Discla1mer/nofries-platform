'use strict';

// /operator Datto site link (#1286): the two-step action and the guarded repository.
// Synthetic values only.
jest.mock('../api/shared/appLifecycle/postgresDashboardBootstrap', () => {
    const actual = jest.requireActual('../api/shared/appLifecycle/postgresDashboardBootstrap');
    return { ...actual, dataStorage: { ...actual.dataStorage, loadSnapshotForUpdate: jest.fn() } };
});
const { createSiteLinkAction } = require('../api/shared/dashboardAdmin/siteLinkActions');
const { siteLink, CAPABILITY_SQL, LATEST_SQL } = require('../api/shared/dashboardAdmin/siteLinkRepository');
const { fixture, actor } = require('./fixtures/dashboardAdminMembershipActions');
const { DashboardAdminError } = require('../api/shared/dashboardAdmin/service');
const bootstrap = require('../api/shared/appLifecycle/postgresDashboardBootstrap');

const SITE = 'synthetic-site-0001';
const uid = n => `77000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function staff({ siteName = 'Synthetic Customer Ltd' } = {}) {
    const h = fixture();
    const { readApprovedAction, ...config } = h.config;
    const dattoClient = { status: () => ({ configured: true }),
        getSiteSnapshot: jest.fn(async siteUid => ({ site: { siteUid, name: siteName, deviceCount: 12 }, devices: [], openAlerts: [] })) };
    const witness = { membershipRevision: 2, current: { revision: 0, status: 'unlinked', siteUid: null }, site: { siteUid: SITE, name: siteName } };
    const change = jest.fn(async (command, approved) => approved ? { revision: 1, status: 'linked' } : witness);
    const run = createSiteLinkAction({ ...config, dattoClient, createRepository: guard => ({ async siteLink(...args) {
        await guard(); return change(...args);
    } }) });
    const input = { selector: h.selector, confirmationEmail: h.record.email, expectedMembershipRevision: 2, siteUid: SITE,
        reasonCode: 'managed_it_onboarding', action: 'link', step: 'approve' };
    return { ...h, dattoClient, change, call: patch => run(actor, Object.fromEntries(Object.entries({ ...input, ...patch }).filter(([, value]) => value !== undefined)),
        { request: {}, signal: new AbortController().signal }) };
}

describe('Datto site link action', () => {
    test('approve reads the site from Datto, then apply runs once; audit keeps only a digest of the site name', async () => {
        const h = staff(), approved = await h.call({});
        expect(approved).toMatchObject({ action: 'link', deviceCount: 12, witness: { site: { siteUid: SITE, name: 'Synthetic Customer Ltd' } } });
        await expect(h.call({ step: 'apply', operationId: approved.operationId })).resolves.toMatchObject({ outcome: 'succeeded', revision: 1, status: 'linked' });
        expect(h.change.mock.calls[1][1]).toEqual(h.change.mock.calls[0][0] && { membershipRevision: 2,
            current: { revision: 0, status: 'unlinked', siteUid: null }, site: { siteUid: SITE, name: 'Synthetic Customer Ltd' } });
        const records = [...h.state.rows.entries()].filter(([key]) => key.startsWith('dashboard-admin-provider-site-link/' + approved.operationId + '/'));
        expect(records.map(([key]) => key.split('/').pop()).sort()).toEqual(['approval.json', 'attempt.json', 'outcome.json']);
        for (const [, row] of records) {
            expect(row.command).toMatchObject({ actorSubjectKey: actor.subjectKey, action: 'link', reasonCode: 'managed_it_onboarding', site: { siteUid: SITE } });
            expect(JSON.stringify(row)).not.toContain('Synthetic Customer Ltd');
        }
        await expect(h.call({ step: 'apply', operationId: approved.operationId })).rejects.toBeDefined();
        expect(h.change).toHaveBeenCalledTimes(2);
    });
    test('a renamed Datto site or another site cannot use an approval', async () => {
        const h = staff(), { operationId } = await h.call({});
        h.dattoClient.getSiteSnapshot.mockImplementationOnce(async siteUid => ({ site: { siteUid, name: 'Someone Else Ltd', deviceCount: 3 } }));
        await expect(h.call({ step: 'apply', operationId })).rejects.toMatchObject({ statusCode: 403 });
        await expect(h.call({ step: 'apply', operationId, siteUid: 'synthetic-site-0002' })).rejects.toMatchObject({ statusCode: 403 });
        expect(h.change).toHaveBeenCalledTimes(1);
    });
    test('an unknown site, or no Datto settings, is refused before any repository call', async () => {
        const h = staff();
        h.dattoClient.getSiteSnapshot.mockRejectedValueOnce(Object.assign(new Error(), { statusCode: 404 }));
        await expect(h.call({})).rejects.toMatchObject({ statusCode: 409 });
        h.dattoClient.status = () => ({ configured: false });
        await expect(h.call({})).rejects.toMatchObject({ statusCode: 409 });
        expect(h.change).not.toHaveBeenCalled();
    });
    test('unlink needs no site and does not call Datto', async () => {
        const h = staff();
        h.change.mockResolvedValueOnce({ membershipRevision: 2, current: { revision: 1, status: 'linked', siteUid: SITE }, site: null });
        await expect(h.call({ action: 'unlink', siteUid: undefined, reasonCode: 'offboarding' })).resolves.toMatchObject({ action: 'unlink' });
        expect(h.dattoClient.getSiteSnapshot).not.toHaveBeenCalled();
        expect(h.change.mock.calls[0][0]).toMatchObject({ action: 'unlink', site: null });
    });
    test.each([{ reasonCode: 'because' }, { action: 'delete' }, { siteUid: 'short' }, { siteUid: '../site/abc' }, { siteUid: undefined },
        { action: 'unlink', siteUid: SITE }, { confirmationEmail: 'wrong@example.invalid' }])('refuses invalid input %j before any repository call', async patch => {
        const h = staff();
        await expect(h.call(patch)).rejects.toBeDefined();
        expect(h.change).not.toHaveBeenCalled();
    });
    test('an unbound binder capability is audited as not_applied', async () => {
        const h = staff(), { operationId } = await h.call({});
        h.change.mockImplementationOnce(async () => { throw Object.assign(new DashboardAdminError(503, 'dashboard_admin_unavailable'),
            { notApplied: 'operator_capability_unbound' }); });
        await expect(h.call({ step: 'apply', operationId })).rejects.toMatchObject({ statusCode: 503 });
        expect(h.state.rows.get('dashboard-admin-provider-site-link/' + operationId + '/outcome.json'))
            .toMatchObject({ outcome: 'not_applied', code: 'operator_capability_unbound' });
    });
});

describe('Datto site link repository', () => {
    const STAFF = uid(20) + ':' + uid(21), CUSTOMER = uid(22) + ':' + uid(23);
    const selector = { provider: 'external', subjectKey: CUSTOMER, tenantId: 't-1', organisationId: 'o-1' };
    const snapshot = () => ({ tenantAggregate: { tenant: { recordStatus: 'active' }, organisations: [{ recordStatus: 'active' }] },
        membershipState: { revision: 2, memberships: [{ subjectKey: CUSTOMER, status: 'active' }] } });
    const site = { siteUid: SITE, name: 'Synthetic Customer Ltd' };
    const command = (patch = {}) => ({ selector, expectedMembershipRevision: 2, actorSubjectKey: STAFF, action: 'link',
        reasonCode: 'managed_it_onboarding', operationId: uid(30), site, ...patch });
    const unlinked = { membershipRevision: 2, current: { revision: 0, status: 'unlinked', siteUid: null }, site };
    function tx({ latest = [], capability = true } = {}) {
        const calls = [];
        return { calls, async query(sql, params) {
            calls.push(sql.replace(/\s+/g, ' ').trim());
            if (sql === LATEST_SQL) return { rows: latest };
            if (sql === CAPABILITY_SQL) return { rows: [{ available: capability }] };
            if (sql.startsWith('INSERT')) { calls.params = params; return { rowCount: 1 }; }
            return { rows: [] };
        } };
    }
    const writes = t => t.calls.some(sql => /^INSERT|SET LOCAL ROLE/.test(sql));
    beforeEach(() => { bootstrap.dataStorage.loadSnapshotForUpdate.mockImplementation(async () => snapshot()); });
    test('approve returns the witness and writes nothing', async () => {
        const t = tx();
        await expect(siteLink(t, command(), null)).resolves.toEqual(unlinked);
        expect(writes(t)).toBe(false);
    });
    test('apply checks the SET-only capability, then appends the next revision as the binder', async () => {
        const t = tx({ latest: [{ revision: 3, status: 'unlinked', site_uid: null }] });
        const witness = { ...unlinked, current: { revision: 3, status: 'unlinked', siteUid: null } };
        await expect(siteLink(t, command(), witness)).resolves.toEqual({ revision: 4, status: 'linked' });
        const order = t.calls.map(sql => sql.startsWith('SELECT pg_has_role') ? 'capability' : sql.startsWith('SET LOCAL ROLE') ? sql : sql.startsWith('INSERT') ? 'insert' : null).filter(Boolean);
        expect(order).toEqual(['capability', 'SET LOCAL ROLE nofries_provider_binder', 'insert']);
        expect(t.calls.params).toEqual(['t-1', 'o-1', 4, 'linked', SITE, uid(30), STAFF, 'managed_it_onboarding']);
    });
    test('unlink appends an unlinked revision without a site', async () => {
        const t = tx({ latest: [{ revision: 1, status: 'linked', site_uid: SITE }] });
        const witness = { membershipRevision: 2, current: { revision: 1, status: 'linked', siteUid: SITE }, site: null };
        await expect(siteLink(t, command({ action: 'unlink', site: null, reasonCode: 'offboarding' }), witness)).resolves.toEqual({ revision: 2, status: 'unlinked' });
        expect(t.calls.params).toEqual(['t-1', 'o-1', 2, 'unlinked', null, uid(30), STAFF, 'offboarding']);
    });
    test('an unbound capability is refused before any write', async () => {
        const t = tx({ capability: false });
        await expect(siteLink(t, command(), unlinked)).rejects.toMatchObject({ statusCode: 503, notApplied: 'operator_capability_unbound' });
        expect(writes(t)).toBe(false);
    });
    test.each([
        ['a changed membership revision', {}, { expectedMembershipRevision: 3 }],
        ['linking the site already linked', { latest: [{ revision: 1, status: 'linked', site_uid: SITE }] }, {}],
        ['unlinking when nothing is linked', {}, { action: 'unlink', site: null }]
    ])('refuses %s', async (_name, state, patch) => {
        await expect(siteLink(tx(state), command(patch), null)).rejects.toMatchObject({ statusCode: 409 });
    });
    test('a witness that changed since approval is refused before any write', async () => {
        const t = tx({ latest: [{ revision: 1, status: 'linked', site_uid: 'synthetic-site-0009' }] });
        await expect(siteLink(t, command(), unlinked)).rejects.toMatchObject({ statusCode: 409 });
        expect(writes(t)).toBe(false);
    });
});
