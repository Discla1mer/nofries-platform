'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { protectedDashboardApplication } = require('../../api/shared/protectedDashboardApplication');
const { buildDashboardDocument } = require('../../lib/dashboardDocument');
const { fixture } = require('../../test/fixtures/dashboardFixture');
const { projectDashboard } = require('../../api/shared/appLifecycle/dashboardProjection');

const read = name => fs.readFileSync(path.join(__dirname, '../..', name), 'utf8');
const app = protectedDashboardApplication();
const css = read('app/dashboard.css');
const doc = buildDashboardDocument({ template: read('app/dashboard.html'), customerLogin: true, customerTransport: 'auto',
    loaderSource: read('js/dashboard-loader.js'), protectedAppSource: app, protectedStyleSource: css });
const origin = 'http://127.0.0.1:3123';
const bindingId = '10000000-0000-4000-8000-000000000001';
const model = JSON.parse(JSON.stringify(projectDashboard(fixture({ tier: 'dashboard_score', role: 'admin', empty: true }))));
model.modules.push({ key: 'nz_privacy', state: 'ready' });
const responses = {
    '/api/dashboard/session': { schemaVersion: 1, authenticated: true, purpose: 'customer', accountType: 'company',
        generation: 'a'.repeat(64), selectedBindingId: bindingId, expiresAt: new Date(Date.now() + 3600000).toISOString() },
    '/api/dashboard/organisations': { schemaVersion: 1, bindings: [{ bindingId, organisationLabel: 'Example organisation' }], nextAfterBindingId: null },
    '/api/dashboard/bootstrap': model,
    '/api/dashboard/tools/nz-privacy': { schemaVersion: 1, module: 'nz_privacy', records: [], answers: null }
};
async function main() {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium' });
    try {
        const page = await browser.newPage();
        page.setDefaultTimeout(5000);
        const unexpected = [];
        page.on('pageerror', error => unexpected.push(error.message));
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.origin === origin && route.request().method() === 'GET') {
                switch (url.pathname) {
                case '/dashboard': return route.fulfill({ contentType: 'text/html', headers: { 'content-security-policy': doc.contentSecurityPolicy }, body: doc.html });
                case '/api/dashboard/app.js': return route.fulfill({ contentType: 'application/javascript', body: app });
                case '/api/dashboard/dashboard.css': return route.fulfill({ contentType: 'text/css', body: css });
                case '/style.css': case '/home.css': case '/board-paper.css':
                case '/images/nofrieslogo.png': case '/images/paper-texture.webp':
                case '/assets/fonts/fraunces-latin-opsz-normal.woff2': case '/assets/fonts/fraunces-latin-opsz-italic.woff2':
                    return route.fulfill({ path: path.join(__dirname, '../..', url.pathname) });
                }
                if (responses[url.pathname]) return route.fulfill({ json: responses[url.pathname] });
            }
            unexpected.push(route.request().method() + ' ' + url.pathname);
            return route.abort();
        });
        for (const width of [390, 1280, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            await page.goto(origin + '/dashboard');
            const menu = page.locator('.dashboard-rail nav:visible, .dashboard-mobile-nav:visible');
            const entry = menu.locator('[data-module="nz_privacy"]');
            await entry.waitFor({ state: 'attached' });
            if (!await entry.isVisible()) await menu.locator('details.dashboard-menu-other summary').click();
            await entry.click();
            const guide = page.locator('details').filter({ has: page.getByText('Privacy officer guide: map a system', { exact: true }) });
            await guide.locator('summary').focus();
            await page.keyboard.press('Enter');
            await guide.getByRole('heading', { name: 'AI meeting summary tool' }).waitFor();
            assert.equal(await guide.locator('dl').count(), 2);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
            assert.equal(await guide.locator('input, textarea, select, button').count(), 0);
            await page.keyboard.press('Enter');
            assert.equal(await guide.getAttribute('open'), null);
            console.log('Passed NZ dashboard data map at ' + width + 'px');
        }
        assert.deepEqual(unexpected, []);
    } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
