'use strict';

// #694: public 404 and error pages for someone who is still signed in.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const script = fs.readFileSync(path.join(root, 'js/error-page.js'), 'utf8');

function page(sessionResponse) {
    const separator = { nodeType: 3, nodeValue: ' · ' };
    const login = { hidden: false, previousSibling: separator };
    const navLogin = { hidden: false, previousSibling: null };
    const back = { className: 'panel-link' };
    const note = { hidden: true };
    const document = {
        body: { dataset: { page: 'public-error' } },
        querySelectorAll: selector => selector === 'a[href^="/login"]' ? [navLogin, login] : [],
        getElementById: id => id === 'errorBackToDashboard' ? back : id === 'errorSignedIn' ? note : null
    };
    const fetch = jest.fn(async () => sessionResponse);
    vm.runInNewContext(script, { document, fetch });
    return { fetch, login, navLogin, separator, back, note };
}
const flush = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };
const json = (status, value) => ({ ok: status >= 200 && status < 300, json: async () => value });

test.each(['404.html', 'error.html'])('%s loads the session script and keeps Log in for signed-out visitors', file => {
    const html = fs.readFileSync(path.join(root, file), 'utf8');
    expect(html).toContain('<script src="/js/error-page.js" defer></script>');
    expect(html).toContain('id="errorSignedIn" hidden');
    expect(html).toContain('id="errorBackToDashboard" href="/dashboard"');
    expect(html).toContain('href="/login?intent=login">Log in</a>');
    expect(require('../lib/publicAssets').PUBLIC_SCRIPT_FILES).toContain('error-page.js');
});

test('a signed-in visitor sees no Log in and a primary Back to your dashboard', async () => {
    const view = page(json(200, { schemaVersion: 1, authenticated: true }));
    await flush();
    expect(view.fetch).toHaveBeenCalledWith('/api/dashboard/session', expect.objectContaining({ credentials: 'same-origin' }));
    expect(view.login.hidden).toBe(true); expect(view.navLogin.hidden).toBe(true);
    expect(view.separator.nodeValue).toBe('');
    expect(view.back.className).toBe('button');
    expect(view.note.hidden).toBe(false);
});

test.each([
    ['signed out', json(401, { code: 'dashboard_session_required' })],
    ['not authenticated', json(200, { schemaVersion: 1, authenticated: false })],
    ['unexpected body', json(200, { authenticated: true })]
])('%s: the page is unchanged', async (_name, response) => {
    const view = page(response);
    await flush();
    expect(view.login.hidden).toBe(false); expect(view.navLogin.hidden).toBe(false);
    expect(view.back.className).toBe('panel-link'); expect(view.note.hidden).toBe(true);
});

test('a failed read leaves the page unchanged', async () => {
    const separator = { nodeType: 3, nodeValue: ' · ' };
    const login = { hidden: false, previousSibling: separator };
    const document = { body: { dataset: { page: 'public-error' } }, querySelectorAll: () => [login], getElementById: () => null };
    vm.runInNewContext(script, { document, fetch: async () => { throw new Error('offline'); } });
    await flush();
    expect(login.hidden).toBe(false);
});
