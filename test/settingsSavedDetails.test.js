'use strict';

// #922: Settings → Your account shows the name and role saved under
// "Add your details" (the board summary's "Prepared by"). Changes are made in
// Organisation profile (test/organisationProfileSettings.test.js).
const shell = require('../api/shared/protectedAssets/dashboardShell');
const { projectDashboard } = require('../api/shared/appLifecycle/dashboardProjection');
const { fixture } = require('./fixtures/dashboardFixture');
const { createDom } = require('./fixtures/dashboardDom');

const flush = () => new Promise(resolve => setImmediate(resolve));

function mount(port) {
    const dom = createDom();
    const controller = shell.mount(dom.root, projectDashboard(fixture()), { initialRoute: 'settings', settingsAccount: { name: 'Alex Example' },
        ...(port ? { representativeDetails: port } : {}) });
    const walk = node => [node, ...node.children.flatMap(walk)];
    const byId = id => walk(dom.root).find(node => node.id === id) || null;
    return { dom, controller, byId };
}

test('without the port, Your account has no saved-details block', () => {
    const h = mount();
    expect(h.byId('settings-saved-details')).toBeNull();
    h.controller.destroy();
});

test('saved details show the board summary name and role, with no "ask No Fries" step', async () => {
    const h = mount({ read: async () => ({ schemaVersion: 1, status: 'ready', details: { name: 'Sam Test', role: 'Director' } }) });
    await flush();
    const block = h.byId('settings-saved-details');
    expect(block.hidden).toBe(false);
    expect(block.textContent).toBe('On your board summary: Sam Test, Director.');
    expect(block.children.find(node => node.tagName === 'A')).toBeUndefined();
    expect(h.dom.root.textContent).not.toContain('locked');
    h.controller.destroy();
});

test.each([
    [{ schemaVersion: 1, status: 'details_required' }],
    [{ schemaVersion: 1, status: 'ready' }]
])('nothing saved (%j) keeps the block hidden', async value => {
    const h = mount({ read: async () => value }); await flush();
    expect(h.byId('settings-saved-details').hidden).toBe(true);
    expect(h.byId('settings-saved-details').textContent).toBe('');
    h.controller.destroy();
});

test('a failed read keeps the block hidden', async () => {
    const h = mount({ read: async () => { throw new Error('offline'); } }); await flush();
    expect(h.byId('settings-saved-details').hidden).toBe(true);
    h.controller.destroy();
});
