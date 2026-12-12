'use strict';

// #694: public 404 and error pages for someone who is still signed in.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const request = require('supertest');
const app = require('../server');
const { errorDocument } = require('../lib/errorDocument');
const root = path.resolve(__dirname, '..');
const script = fs.readFileSync(path.join(root, 'js/error-page.js'), 'utf8');

const session = { schemaVersion: 1, authenticated: true, purpose: 'customer', accountType: 'consultant',
    selectedBindingId: null, generation: 'a'.repeat(64), expiresAt: new Date(Date.now() + 60000).toISOString() };
const window = { addEventListener() {} };

function page(sessionResponse) {
    const separator = { nodeType: 3, nodeValue: ' · ' };
    const login = { hidden: false, previousSibling: separator };
    const navLogin = { hidden: false, previousSibling: null };
    const back = { className: 'panel-link' };
    const note = { hidden: true };
    const home = { hidden: false };
    const nav = { label: 'Main navigation', children: ['public'], setAttribute(name, value) { if (name === 'aria-label') this.label = value; },
        replaceChildren(...nodes) { this.children = nodes; } };
    const integrity = { content: 'sha256-' + 'a'.repeat(43) + '=' };
    const elements = { errorBackToDashboard: back, errorSignedIn: note, errorReturnHome: home,
        dashboardApplicationIntegrity: integrity, dashboardStyleIntegrity: integrity };
    const document = {
        body: { dataset: { page: 'public-error' }, cloneNode() { return {}; } }, head: { append() {} }, addEventListener() {},
        querySelectorAll: selector => selector === 'a[href^="/login"]' ? [navLogin, login] : [],
        getElementById: id => elements[id] || null,
        querySelector: selector => selector === 'nav[aria-label="Main navigation"]' ? nav : null,
        createElement: tag => ({ tagName: tag.toUpperCase(), href: '', textContent: '' })
    };
    const fetch = jest.fn(async () => sessionResponse);
    vm.runInNewContext(script, { document, fetch, window, clearTimeout() {}, setTimeout() {} });
    return { fetch, login, navLogin, separator, back, note, home, nav };
}
const flush = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };
const json = (status, value) => ({ status, headers: { get: () => 'application/json' }, json: async () => value });

test.each(['404.html', 'error.html'])('%s loads the session script and keeps Log in for signed-out visitors', file => {
    const html = fs.readFileSync(path.join(root, file), 'utf8');
    expect(html).toContain('<script src="/js/error-page.js" defer></script>');
    expect(html).toContain('id="errorSignedIn" hidden');
    expect(html).toContain('id="errorBackToDashboard" href="/dashboard"');
    expect(html).toContain('href="/login?intent=login">Log in</a>');
    expect(html).toContain('<p id="errorReturnHome"><a class="button" href="/">Return to No Fries</a></p>');
    expect(html).toMatch(/Error code: (page_not_found|website_request_unavailable)/);
    expect(require('../lib/publicAssets').PUBLIC_SCRIPT_FILES).toContain('error-page.js');
});

test('a signed-in visitor sees no Log in and a primary Back to your dashboard', async () => {
    const view = page(json(200, session));
    await flush();
    expect(view.fetch).toHaveBeenCalledWith('/api/dashboard/session', expect.objectContaining({ credentials: 'same-origin', cache: 'no-store', redirect: 'error' }));
    expect(view.login.hidden).toBe(true); expect(view.navLogin.hidden).toBe(true);
    expect(view.separator.nodeValue).toBe('');
    expect(view.back.className).toBe('button');
    expect(view.note.hidden).toBe(false);
    expect(view.home.hidden).toBe(true);
    expect(view.nav.label).toBe('Dashboard navigation');
    expect(view.nav.children.map(link => [link.href, link.textContent])).toEqual([['/dashboard', 'Your dashboard'], ['/contact.html', 'Contact']]);
});

test.each([
    ['signed out', json(401, { code: 'dashboard_session_required' })],
    ['not authenticated', json(200, { schemaVersion: 1, authenticated: false })],
    ['redirect', { ...json(200, session), redirected: true }],
    ['expired', json(200, { ...session, expiresAt: '2020-01-01T00:00:00.000Z' })],
    ['unverified selection', json(200, { ...session, selectedBindingId: 'unknown' })],
    ['unexpected body', json(200, { authenticated: true })]
])('%s: the page is unchanged', async (_name, response) => {
    const view = page(response);
    await flush();
    expect(view.login.hidden).toBe(false); expect(view.navLogin.hidden).toBe(false);
    expect(view.back.className).toBe('panel-link'); expect(view.note.hidden).toBe(true);
    expect(view.home.hidden).toBe(false); expect(view.nav.children).toEqual(['public']);
});

test('a failed read leaves the page unchanged', async () => {
    const separator = { nodeType: 3, nodeValue: ' · ' };
    const login = { hidden: false, previousSibling: separator };
    const document = { body: { dataset: { page: 'public-error' } }, addEventListener() {}, querySelectorAll: () => [login], getElementById: () => null };
    vm.runInNewContext(script, { document, window, clearTimeout() {}, fetch: async () => { throw new Error('offline'); } });
    await flush();
    expect(login.hidden).toBe(false);
});

test.each([404, 500])('the %i renderer supplies a report number without logging', status => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
        const html = errorDocument('<head></head>', { appIntegrity: 'app', styleIntegrity: 'style' }, status);
        expect(html).toMatch(/id="errorSupportReference" content="NF-[A-F0-9]{16}"/);
        expect(warn).not.toHaveBeenCalled();
    } finally { warn.mockRestore(); }
});

test('a missing document keeps its status, asset pins and report number without logging', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
        const response = await request(app).get('/dashboard/missing?example=private').set('Sec-Fetch-Dest', 'document');
        expect(response.status).toBe(404);
        expect(response.headers['cache-control']).toMatch(/private, no-store/);
        expect(response.text).toMatch(/id="errorSupportReference" content="NF-[A-F0-9]{16}"/);
        expect(warn).not.toHaveBeenCalled();
        const dashboard = await request(app).get('/dashboard');
        for (const tag of dashboard.text.match(/<meta id="dashboard(?:Application|Style)Integrity"[^>]*>/g)) {
            expect(response.text).toContain(tag);
        }
    } finally { warn.mockRestore(); }
});

test('an HTML failure keeps HTTP 500 and a receipt without exposing the failure', async () => {
    const read = fs.readFileSync;
    const file = jest.spyOn(fs, 'readFileSync').mockImplementation((name, ...args) => {
        if (name === path.join(root, 'privacy.html')) throw new Error('synthetic-failure');
        return read(name, ...args);
    });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
        const response = await request(app).get('/privacy.html').set('Sec-Fetch-Dest', 'document');
        expect(response.status).toBe(500);
        expect(response.text).toContain('website_request_unavailable');
        expect(response.text).not.toContain('synthetic-failure');
        expect(response.headers['cache-control']).toContain('no-store');
        expect(response.text).toMatch(/id="errorSupportReference" content="NF-[A-F0-9]{16}"/);
        expect(warn).not.toHaveBeenCalled();
    } finally { file.mockRestore(); warn.mockRestore(); }
});
