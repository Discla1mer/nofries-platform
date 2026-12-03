'use strict';

// Settings > Security (#734 A) in the dashboard shell, with a scripted port.
const shell = require('../api/shared/protectedAssets/dashboardShell');
const { projectDashboard } = require('../api/shared/appLifecycle/dashboardProjection');
const { fixture } = require('./fixtures/dashboardFixture');
const { createDom } = require('./fixtures/dashboardDom');

const flush = () => new Promise(resolve => setImmediate(resolve));
function mount(port) {
    const dom = createDom();
    const controller = shell.mount(dom.root, projectDashboard(fixture()), { initialRoute: 'settings', settingsAccount: { name: 'Alex Example' },
        ...(port ? { accountSecurity: port } : {}) });
    const walk = node => [node, ...node.children.flatMap(walk)];
    const byId = id => walk(dom.root).find(node => node.id === id) || null;
    const buttonsNamed = text => walk(dom.root).filter(node => node.tagName === 'BUTTON' && node.textContent === text);
    return { dom, controller, byId, buttonsNamed };
}
const status = (values = {}) => ({ lastSignInAt: '2026-11-30T01:00:00.000Z', previousSignInAt: '2026-11-29T20:15:00.000Z', signedOutOthersAt: null, sessionHours: 4, signOutOthersAvailable: true, signInHistoryAvailable: true, ...values });

test('without the port, Security shows only the session limit', () => {
    const h = mount();
    expect(h.byId('account-sign-out-others')).toBeNull();
    expect(h.dom.root.textContent).toContain('You stay signed in for up to 4 hours');
    h.controller.destroy();
});

test('shows the previous sign-in and signs out other sessions only after confirming', async () => {
    const calls = [];
    const h = mount({ read: async () => status(), signOutOthers: async () => { calls.push('out'); return { signedOutOthers: true, at: '2026-11-30T02:00:00.000Z' }; } });
    await flush();
    expect(h.byId('account-previous-signin').textContent).toContain('Recent sign-ins to your account: 30 Nov 2026, 2:00 pm NZ time, and before that 30 Nov 2026, 9:15 am NZ time.');
    h.byId('account-sign-out-others').click(); await flush();
    expect(calls).toEqual([]);
    expect(h.dom.root.textContent).toContain('This browser stays signed in.');
    h.buttonsNamed('Cancel')[0].click(); await flush();
    expect(calls).toEqual([]); expect(h.byId('account-sign-out-others').hidden).toBe(false);
    h.byId('account-sign-out-others').click(); await flush();
    h.buttonsNamed('Yes, sign out other sessions')[0].click(); await flush(); await flush();
    expect(calls).toEqual(['out']);
    expect(h.byId('account-security-status').textContent).toBe('Other sessions are signed out. This browser stays signed in.');
    h.controller.destroy();
});

test('a first sign-in, an unavailable store and a failed request are all stated plainly', async () => {
    const first = mount({ read: async () => status({ lastSignInAt: null, previousSignInAt: null, signOutOthersAvailable: false }), signOutOthers: async () => ({}) });
    await flush();
    expect(first.byId('account-previous-signin').textContent).toBe('No recent sign-ins have been recorded for you.');
    expect(first.byId('account-sign-out-others')).toBeNull();
    first.controller.destroy();
    const failing = mount({ read: async () => status(), signOutOthers: async () => { throw new Error('nope'); } });
    await flush();
    failing.byId('account-sign-out-others').click(); await flush();
    failing.buttonsNamed('Yes, sign out other sessions')[0].click(); await flush(); await flush();
    expect(failing.byId('account-security-status').textContent).toContain('could not be signed out');
    failing.controller.destroy();
    const unread = mount({ read: async () => { throw new Error('down'); }, signOutOthers: async () => ({}) });
    await flush();
    expect(unread.byId('account-security-status').textContent).toBe('Your recent sign-ins could not be loaded just now.');
    unread.controller.destroy();
    let attempts = 0;
    const retried = mount({ read: async () => { attempts += 1; if (attempts === 1) throw new Error('down'); return status(); }, signOutOthers: async () => ({}) });
    await flush();
    retried.byId('account-security-retry').click(); await flush(); await flush();
    expect(attempts).toBe(2);
    expect(retried.byId('account-security-retry')).toBeNull();
    expect(retried.byId('account-previous-signin').hidden).toBe(false);
    retried.controller.destroy();
    // A storage failure on the server is not "no sign-ins".
    const blank = mount({ read: async () => status({ lastSignInAt: null, previousSignInAt: null, signOutOthersAvailable: false, signInHistoryAvailable: false }), signOutOthers: async () => ({}) });
    await flush();
    expect(blank.byId('account-previous-signin').textContent).toBe('Your recent sign-ins could not be loaded just now.');
    expect(blank.byId('account-sign-out-others')).toBeNull();
    blank.controller.destroy();
});
