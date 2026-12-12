'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { buildDashboardDocument } = require('../../lib/dashboardDocument');
const { protectedDashboardApplication } = require('../../api/shared/protectedDashboardApplication');
const { projectDashboard } = require('../../api/shared/appLifecycle/dashboardProjection');
const { fixture } = require('../../test/fixtures/dashboardFixture');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const app = protectedDashboardApplication();
const css = read('app/dashboard.css');
const doc = buildDashboardDocument({ template: read('app/dashboard.html'), loaderSource: read('js/dashboard-loader.js'),
    protectedAppSource: app, protectedStyleSource: css, customerLogin: true, customerTransport: 'auto' });
const origin = 'http://127.0.0.1:3456';
const bindingId = '10000000-0000-4000-8000-000000000001';

async function openCheck(browser, width, role, key, initial) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const model = projectDashboard(fixture({ role, tier: 'dashboard_score', empty: true }));
    const bootstrap = { ...model, modules: [...model.modules, { key, state: 'ready' }] };
    const errors = [], writes = [];
    let answers = { payload: { answers: initial }, updatedAt: '2026-12-08T00:00:00.000Z' };
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin !== origin) throw new Error('Unexpected external request');
        const files = { '/dashboard': ['text/html', doc.html], '/api/dashboard/app.js': ['text/javascript', app],
            '/api/dashboard/dashboard.css': ['text/css', css] };
        const file = files[url.pathname];
        if (file) return route.fulfill({ contentType: file[0], body: file[1], headers: { 'Content-Security-Policy': doc.contentSecurityPolicy } });
        if (/^\/(assets\/fonts\/|images\/|favicon\.|(?:style|home|board-paper|customer-review-report)\.css$)/.test(url.pathname)) return route.fulfill({ path: path.join(root, url.pathname) });
        const session = { schemaVersion: 1, authenticated: true, purpose: 'customer', accountType: 'company',
            generation: 'a'.repeat(64), selectedBindingId: bindingId, expiresAt: new Date(Date.now() + 3600000).toISOString() };
        const json = { '/api/dashboard/session': session, '/api/dashboard/bootstrap': bootstrap,
            '/api/dashboard/organisations': { schemaVersion: 1, bindings: [{ bindingId, organisationLabel: model.context.displayName }], nextAfterBindingId: null } };
        if (url.pathname === '/api/dashboard/tools/' + key.replaceAll('_', '-')) {
            if (req.method() === 'POST') {
                const body = req.postDataJSON();
                writes.push(body);
                answers = { payload: body.payload, updatedAt: '2026-12-09T00:00:00.000Z' };
            }
            return route.fulfill({ json: { schemaVersion: 1, module: key, records: [], answers } });
        }
        if (json[url.pathname]) return route.fulfill({ json: json[url.pathname] });
        errors.push(req.method() + ' ' + url.pathname);
        return route.abort();
    });
    await page.goto(origin + '/dashboard');
    const menu = page.locator('.dashboard-rail nav:visible, .dashboard-mobile-nav:visible');
    const link = menu.locator('[data-module="' + key + '"]');
    await link.waitFor({ state: 'attached' });
    if (!await link.isVisible()) await menu.locator('details.dashboard-menu-other summary').click();
    await link.click();
    return { page, errors, writes };
}
module.exports = { openCheck };
