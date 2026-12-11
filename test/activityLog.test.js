'use strict';

// #734 B: the signed-in person's own recent changes. Synthetic values only.
const { createTenantRequestContext } = require('../api/shared/appLifecycle/tenantRequestContext');
const { readActivity, ACTIONS, LIST_SQL, ActivityLogError } = require('../api/shared/activityLog/activityLogService');
const shell = require('../api/shared/protectedAssets/dashboardShell');
const { projectDashboard } = require('../api/shared/appLifecycle/dashboardProjection');
const { fixture } = require('./fixtures/dashboardFixture');
const { createDom } = require('./fixtures/dashboardDom');

const uid = n => `75000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SUBJECT = uid(1) + ':' + uid(2), SCOPE = Object.freeze({ tenantId: 'tenant-a', organisationId: 'organisation-a' });
const flush = () => new Promise(resolve => setImmediate(resolve));
async function contextFor() {
    return createTenantRequestContext({ authenticate: async () => ({ authenticated: true, subjectKey: SUBJECT }),
        resolveScope: async () => SCOPE, clock: () => '2026-12-03T06:00:00.000Z', createRequestId: () => uid(50) }).resolve({});
}
function database(rows) {
    const calls = [];
    return { calls, port: { withTenantTransaction: async (tenantId, work) => work({ async query(sql, params) { calls.push({ tenantId, sql, params }); return { rows }; } }) } };
}

describe('readActivity', () => {
    test('asks only for this person\'s change events in this organisation, newest first, and returns them', async () => {
        const d = database([{ occurred_at: new Date('2026-12-03T05:00:00.000Z'), action: 'assessment.write', result: 'succeeded' }]);
        await expect(readActivity({ database: d.port, context: await contextFor() })).resolves.toEqual({ schemaVersion: 1, windowDays: 90,
            entries: [{ at: '2026-12-03T05:00:00.000Z', action: 'assessment.write', result: 'succeeded' }] });
        expect(d.calls).toHaveLength(1);
        expect(d.calls[0].tenantId).toBe('tenant-a');
        expect(d.calls[0].params).toEqual(['tenant-a', 'organisation-a', SUBJECT, ACTIONS.filter(action => !action.startsWith('ncsc.'))]);
        expect(LIST_SQL).toContain('FROM nofries.dashboard_ncsc_assessment_receipts');
        expect(LIST_SQL).toContain("event_type = 'dashboard.operation'");
        expect(LIST_SQL).toContain("payload->>'actorSubjectKey' = $3");
        expect(LIST_SQL).toMatch(/ORDER BY occurred_at DESC, tiebreak DESC LIMIT 20/);
        expect(ACTIONS).not.toEqual(expect.arrayContaining(['assessment.read']));
    });
    test('an unexpected row fails closed', async () => {
        const d = database([{ occurred_at: new Date(), action: 'assessment.read', result: 'succeeded' }]);
        await expect(readActivity({ database: d.port, context: await contextFor() })).rejects.toBeInstanceOf(ActivityLogError);
    });
});

describe('Settings > Your recent activity', () => {
    function mount(activity) {
        const dom = createDom();
        const controller = shell.mount(dom.root, projectDashboard(fixture()), { initialRoute: 'settings', settingsAccount: { name: 'Alex Example' },
            ...(activity ? { activity } : {}) });
        const walk = node => [node, ...node.children.flatMap(walk)];
        return { controller, byId: id => walk(dom.root).find(node => node.id === id) || null };
    }
    test('is absent unless the session offers it', () => {
        const h = mount(); expect(h.byId('activity')).toBeNull(); h.controller.destroy();
    });
    test('lists changes in NZ time with plain labels, or says there are none', async () => {
        const h = mount({ read: async () => ({ schemaVersion: 1, windowDays: 90, entries: [
            { at: '2026-12-03T05:00:00.000Z', action: 'assessment.write', result: 'succeeded' },
            { at: '2026-12-02T05:00:00.000Z', action: 'organisation.manage', result: 'denied' },
            { at: '2026-12-01T05:00:00.000Z', action: 'ncsc.submit', result: 'succeeded' }] }) });
        await flush();
        const items = h.byId('activity-list').children.map(node => node.textContent);
        expect(items).toEqual(['3 Dec 2026, 6:00 pm: Changed assessment answers', '2 Dec 2026, 6:00 pm: Changed organisation settings (not allowed)', '1 Dec 2026, 6:00 pm: Submitted an assessment']);
        expect(h.byId('activity-status').textContent).toBe('Your changes in the last 90 days, newest first.');
        h.controller.destroy();
        const empty = mount({ read: async () => ({ schemaVersion: 1, windowDays: 90, entries: [] }) });
        await flush();
        expect(empty.byId('activity-status').textContent).toBe('You have made no changes in the last 90 days.');
        empty.controller.destroy();
        const down = mount({ read: async () => { throw new Error('down'); } });
        await flush();
        expect(down.byId('activity-status').textContent).toBe('Your recent activity could not be loaded just now.');
        down.controller.destroy();
    });
    test('a run of the same change on one NZ day is one line with a count (#1594)', async () => {
        const save = at => ({ at, action: 'ncsc.save', result: 'succeeded' });
        const h = mount({ read: async () => ({ schemaVersion: 1, windowDays: 90, entries: [
            save('2026-12-03T05:20:00.000Z'), save('2026-12-03T05:10:00.000Z'), save('2026-12-03T05:00:00.000Z'),
            { at: '2026-12-03T04:00:00.000Z', action: 'ncsc.create', result: 'succeeded' },
            save('2026-12-02T05:00:00.000Z')] }) });
        await flush();
        expect(h.byId('activity-list').children.map(node => node.textContent)).toEqual([
            '3 Dec 2026, 6:20 pm: Saved assessment answers (3 times since 6:00 pm)',
            '3 Dec 2026, 5:00 pm: Started an assessment',
            '2 Dec 2026, 6:00 pm: Saved assessment answers']);
        h.controller.destroy();
    });
});
