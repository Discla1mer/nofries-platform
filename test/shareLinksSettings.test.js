'use strict';

// Settings → Share a read-only summary (#778) in the dashboard shell, with a
// scripted port. The loader port and the server route have their own tests.
const shell = require('../api/shared/protectedAssets/dashboardShell');
const { projectDashboard } = require('../api/shared/appLifecycle/dashboardProjection');
const { fixture } = require('./fixtures/dashboardFixture');
const { createDom } = require('./fixtures/dashboardDom');

const flush = () => new Promise(resolve => setImmediate(resolve));
const ID = '66666666-6666-4666-8666-666666666666';
const link = values => ({ shareId: ID, status: 'live', createdAt: '2026-11-30T09:10:00.000Z', expiresAt: '2027-02-28T09:10:00.000Z',
    revokedAt: null, viewCount: 1, lastViewedAt: null, createdByYou: true, ...values });
const listing = values => ({ schemaVersion: 1, resultsAvailable: true, expiryDays: [30, 90, 180, 365], defaultExpiryDays: 90, links: [], ...values });

function mount(port) {
    const dom = createDom();
    const controller = shell.mount(dom.root, projectDashboard(fixture()), { initialRoute: 'settings', settingsAccount: { name: 'Alex Example' },
        ...(port ? { shareLinks: port } : {}) });
    const walk = node => [node, ...node.children.flatMap(walk)];
    const byId = id => walk(dom.root).find(node => node.id === id) || null;
    const buttons = () => walk(dom.root).filter(node => node.tagName === 'BUTTON');
    const click = label => { const target = buttons().find(node => node.textContent === label); for (const fn of target.events.click) fn({ preventDefault() {} }); };
    const submit = () => { const form = walk(dom.root).find(node => node.tagName === 'FORM'); for (const fn of form.events.submit) fn({ preventDefault() {} }); };
    return { dom, controller, byId, click, submit, buttons };
}

test('without the port, Settings has no share panel', () => {
    const h = mount();
    expect(h.byId('share-links')).toBeNull();
    h.controller.destroy();
});

test('before any submitted result, the panel explains and offers no create form', async () => {
    const h = mount({ read: async () => listing({ resultsAvailable: false }) }); await flush();
    expect(h.byId('share-links-status').textContent).toBe('Submit an assessment first. The summary is built from your latest submitted result.');
    expect(h.byId('share-link-expiry')).toBeNull();
    h.controller.destroy();
});

test('an admin creates a link with the chosen expiry, sees it once and can revoke it', async () => {
    const calls = [];
    const port = {
        read: async () => listing(),
        create: async days => { calls.push(['create', days]); return { status: 'created', shareId: ID, url: 'https://nofries.nz/api/share/' + 'A'.repeat(43), links: [link()] }; },
        revoke: async id => { calls.push(['revoke', id]); return { status: 'revoked', links: [link({ status: 'revoked', revokedAt: '2026-11-30T10:00:00.000Z' })] }; }
    };
    const h = mount(port); await flush();
    expect(h.byId('share-link-expiry').value).toBe('90');
    expect(h.dom.root.textContent).toContain('not your answers or notes');
    expect(h.dom.root.textContent).toContain('Readers can work out which controls are not listed. Self-assessment, not certification.');
    h.byId('share-link-expiry').value = '30';
    h.submit(); await flush();
    expect(calls).toEqual([['create', 30]]);
    expect(h.byId('share-link-url').value).toBe('https://nofries.nz/api/share/' + 'A'.repeat(43));
    expect(h.byId('share-links-list').textContent).toContain('Opened once.');
    expect(h.byId('share-links-list').textContent).not.toContain('Last opened');
    h.click('Revoke'); await flush();
    expect(calls).toHaveLength(1);
    h.click('Cancel'); expect(calls).toHaveLength(1);
    expect(h.byId('share-link-url')).not.toBeNull();
    h.click('Revoke'); h.click('Confirm revoke'); await flush();
    expect(calls[1]).toEqual(['revoke', ID]);
    expect(h.byId('share-link-url')).toBeNull();
    expect(h.buttons().some(node => node.textContent === 'Copy link')).toBe(false);
    expect(h.byId('share-links-status').textContent).toBe('Link revoked. It no longer opens.');
    expect(h.byId('share-links-list').textContent).toContain('Revoked');
    expect(h.buttons().some(node => node.textContent === 'Revoke')).toBe(false);
    h.controller.destroy();
});

test.each([
    [{ status: 'denied' }, 'Only an organisation admin can create share links.'],
    [{ status: 'limit' }, 'You have 20 live links. Revoke one before creating another.'],
    [{ status: 'no_results' }, 'Submit an assessment first. The summary is built from your latest submitted result.']
])('create result %j shows a plain message', async (result, message) => {
    const h = mount({ read: async () => listing(), create: async () => result }); await flush();
    h.submit(); await flush();
    expect(h.byId('share-links-status').textContent).toBe(message);
    expect(h.byId('share-link-url')).toBeNull();
    h.controller.destroy();
});

test('a failed load says so', async () => {
    const h = mount({ read: async () => { throw new Error('x'); } }); await flush();
    expect(h.byId('share-links-status').textContent).toBe('Your share links could not be loaded. Refresh to try again.');
    h.controller.destroy();
});

test.each(['denied', 'error', 'other link'])('%s preserves the one-time URL and Copy action', async outcome => {
    const other = '77777777-7777-4777-8777-777777777777';
    const links = [link({ shareId: other }), link()];
    const url = 'https://example.invalid/api/share/' + 'A'.repeat(43);
    const h = mount({ read: async () => listing(),
        create: async () => ({ status: 'created', shareId: ID, url, links }),
        revoke: async id => {
            if (outcome === 'error') throw new Error('fixture');
            if (outcome === 'denied') return { status: 'denied' };
            expect(id).toBe(other);
            return { status: 'revoked', links: [link({ shareId: other, status: 'revoked' }), link()] };
        }
    });
    await flush(); h.submit(); await flush();
    const rows = h.byId('share-links-list').children;
    rows[outcome === 'other link' ? 0 : 1].querySelector('button').click();
    h.click('Confirm revoke'); await flush();
    expect(h.byId('share-link-url').value).toBe(url);
    expect(h.buttons().find(node => node.textContent === 'Copy link')).toBeTruthy();
    expect(h.buttons().filter(node => node.textContent === 'Revoke')).toHaveLength(outcome === 'other link' ? 1 : 2);
    h.controller.destroy();
});

test('rows say how often a link was opened and when it was last opened (#921)', async () => {
    const h = mount({ read: async () => listing({ links: [
        link({ viewCount: 0 }),
        link({ shareId: '77777777-7777-4777-8777-777777777777', viewCount: 4, lastViewedAt: '2026-12-03T20:00:00.000Z' }),
        link({ shareId: '88888888-8888-4888-8888-888888888888', status: 'revoked', revokedAt: '2026-12-06T01:00:00.000Z',
            lastViewedAt: '2026-12-05T01:00:00.000Z' })
    ] }) }); await flush();
    const list = h.byId('share-links-list');
    expect(list.children[0].textContent).toContain('Not opened yet.');
    expect(list.children[0].textContent).not.toContain('Last opened');
    expect(list.children[1].textContent).toContain('Opened 4 times. Last opened 4 Dec 2026.');
    expect(list.children[2].textContent).toContain('Opened once. Last opened 5 Dec 2026.');
    expect(list.textContent).not.toMatch(/\d views|link previews count too/);
    h.controller.destroy();
});
