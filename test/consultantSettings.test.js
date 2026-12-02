'use strict';

// Settings → Your No Fries consultant (#765 B) in the dashboard shell, with a
// scripted port. The loader port and the server route have their own tests.
const shell = require('../api/shared/protectedAssets/dashboardShell');
const { projectDashboard } = require('../api/shared/appLifecycle/dashboardProjection');
const { fixture } = require('./fixtures/dashboardFixture');
const { createDom } = require('./fixtures/dashboardDom');

const flush = () => new Promise(resolve => setImmediate(resolve));
const ID = '77777777-7777-4777-8777-777777777777';
const consultant = values => ({ assignmentId: ID, displayName: 'Joel Example', assignedAt: '2026-12-01T09:10:00.000Z', status: 'active', ...values });

function mount(port) {
    const dom = createDom();
    const controller = shell.mount(dom.root, projectDashboard(fixture()), { initialRoute: 'settings', settingsAccount: { name: 'Alex Example' },
        ...(port ? { consultants: port } : {}) });
    const walk = node => [node, ...node.children.flatMap(walk)];
    const byId = id => walk(dom.root).find(node => node.id === id) || null;
    const click = label => { const target = walk(dom.root).find(node => node.tagName === 'BUTTON' && node.textContent === label); for (const fn of target.events.click) fn({ preventDefault() {} }); };
    return { dom, controller, byId, click };
}

test('without the port, Settings has no consultant panel', () => {
    const h = mount();
    expect(h.byId('consultants')).toBeNull();
    h.controller.destroy();
});

test('with no assignment, the panel says so', async () => {
    const h = mount({ read: async () => [] }); await flush();
    expect(h.byId('consultants-status').textContent).toBe('No consultant is assigned.');
    h.controller.destroy();
});

test('an admin removes the consultant only after confirming', async () => {
    const calls = [];
    const h = mount({ read: async () => [consultant()], remove: async id => { calls.push(id); return { status: 'removed', consultants: [] }; } }); await flush();
    expect(h.byId('consultants-list').textContent).toContain('Joel Example. Assigned');
    h.click('Remove'); await flush();
    expect(calls).toEqual([]);
    expect(h.byId('consultants-status').textContent).toBe('Joel Example will lose access to this organisation.');
    h.click('Confirm removal'); await flush();
    expect(calls).toEqual([ID]);
    expect(h.byId('consultants-status').textContent).toBe('Joel Example no longer has access.');
    expect(h.byId('consultants-list').textContent).toBe('');
    h.controller.destroy();
});

test('a member who is not an admin is told, and a pending consultant is labelled', async () => {
    const h = mount({ read: async () => [consultant({ status: 'pending' })], remove: async () => ({ status: 'denied' }) }); await flush();
    expect(h.byId('consultants-list').textContent).toContain('(not signed in yet)');
    h.click('Remove'); h.click('Confirm removal'); await flush();
    expect(h.byId('consultants-status').textContent).toBe('Only an organisation admin can remove a consultant.');
    h.controller.destroy();
});

test('names render as text, never markup', async () => {
    const h = mount({ read: async () => [consultant({ displayName: '<img src=x onerror=alert(1)>' })] }); await flush();
    expect(h.byId('consultants-list').textContent).toContain('<img src=x onerror=alert(1)>');
    h.controller.destroy();
});
