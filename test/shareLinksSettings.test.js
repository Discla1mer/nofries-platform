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

const summary = organisationName => ({
    schemaVersion: 1, organisationName, submittedAt: '2026-12-12T12:00:00.000Z',
    assessment: 'Fictional check', framework: 'NCSC Cyber Security Framework', overall: { lower: '23.0%', upper: '45.0%' },
    functions: [{ title: 'Guide and Govern', status: 'not_scored' }], controlsInPlace: ['Data Recovery'], controlsAssessed: 14
});

function mount(port) {
    const dom = createDom();
    const controller = shell.mount(dom.root, projectDashboard(fixture()), { initialRoute: 'settings', settingsAccount: { name: 'Alex Example' },
        ...(port ? { shareLinks: { preview: async name => summary(name), ...port } } : {}) });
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
    h.click('Create a share link'); await flush();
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
    [{ status: 'changed' }, 'The summary or expiry date changed. No link was created. Preview the summary again.'],
    [{ status: 'limit' }, 'You have 20 live links. Revoke one before creating another.'],
    [{ status: 'no_results' }, 'Submit an assessment first. The summary is built from your latest submitted result.']
])('create result %j shows a plain message', async (result, message) => {
    const h = mount({ read: async () => listing(), create: async () => result }); await flush();
    h.submit(); await flush();
    h.click('Create a share link'); await flush();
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
    h.click('Create a share link'); await flush();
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

test('preview shows only the recipient fields and confirms audience and NZ expiry before creating', async () => {
    const create = jest.fn();
    const h = mount({ read: async () => listing(), create,
        preview: async name => ({ ...summary(name), notes: 'Private detail', answers: ['Private answer'] }) });
    await flush();
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-12T12:00:00Z'));
    try {
        h.byId('share-link-expiry').value = '30';
        h.submit(); await flush();
        const paper = h.byId('share-links').querySelector('article');
        expect(paper.textContent).toContain('Harbour Workshop (synthetic)');
        expect(paper.textContent).toContain('Answers as at 13 December 2026');
        expect(paper.textContent).toContain('23.0% to 45.0%');
        expect(paper.textContent).toContain('Not scored');
        expect(paper.textContent).toContain('Data Recovery');
        expect(paper.textContent).not.toMatch(/Private detail|Private answer|Alex Example/);
        expect(h.byId('share-link-audience').textContent).toContain('Anyone with the link');
        expect(h.byId('share-link-audience').textContent).toContain('12 January 2027');
        expect(h.byId('share-links').textContent).toContain('evidence files and improvement plan stay private');
        h.submit(); await flush();
        expect(create).not.toHaveBeenCalled();
        now.mockReturnValue(Date.parse('2026-12-13T12:00:00Z'));
        h.click('Create a share link'); await flush();
        expect(h.byId('share-link-audience').textContent).toContain('13 January 2027');
        expect(create).not.toHaveBeenCalled();
        h.click('Cancel');
        expect(h.dom.document.activeElement).toBe(h.byId('share-link-expiry'));
        expect(h.byId('share-links').querySelector('article')).toBeNull();
        expect(create).not.toHaveBeenCalled();
    } finally { now.mockRestore(); h.controller.destroy(); }
});

test('a different result requires fresh confirmation, a failed read leaves revocation available', async () => {
    const create = jest.fn();
    let current = summary('Fictional');
    const h = mount({ read: async () => listing({ links: [link()] }), create,
        preview: async () => { if (!current) throw new Error('Unavailable'); return current; } });
    await flush(); h.submit(); await flush();
    current = { ...current, controlsInPlace: [] };
    h.click('Create a share link'); await flush();
    expect(h.dom.document.activeElement.textContent).toContain('Check it again');
    expect(h.byId('share-links').querySelector('article').textContent).toContain('None of the assessed controls');
    current = null;
    h.click('Create a share link'); await flush();
    expect(h.byId('share-links-status').textContent).toContain('No link was created');
    expect(h.byId('share-links').querySelector('article')).toBeNull();
    expect(create).not.toHaveBeenCalled();
    expect(h.buttons().find(button => button.textContent === 'Revoke').disabled).toBe(false);
    h.controller.destroy();
});
