'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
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

async function check(browser, width, role) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const model = projectDashboard(fixture({ role, tier: 'dashboard_score', empty: true }));
    const bootstrap = { ...model, modules: [...model.modules, { key: 'au_privacy', state: 'ready' }] };
    const errors = [], writes = [];
    let answers = { payload: { answers: { scope: 'unsure', app1: 'partly' } }, updatedAt: '2026-12-08T00:00:00.000Z' };
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin !== origin) throw new Error('Unexpected external request');
        const files = { '/dashboard': ['text/html', doc.html], '/api/dashboard/app.js': ['text/javascript', app],
            '/api/dashboard/dashboard.css': ['text/css', css] };
        const file = files[url.pathname];
        if (file) return route.fulfill({ contentType: file[0], body: file[1], headers: { 'Content-Security-Policy': doc.contentSecurityPolicy } });
        if (/^\/(assets\/fonts\/|images\/|favicon\.|(?:style|home|board-paper)\.css$)/.test(url.pathname)) return route.fulfill({ path: path.join(root, url.pathname) });
        const session = { schemaVersion: 1, authenticated: true, purpose: 'customer', accountType: 'company',
            generation: 'a'.repeat(64), selectedBindingId: bindingId, expiresAt: new Date(Date.now() + 3600000).toISOString() };
        const json = { '/api/dashboard/session': session, '/api/dashboard/bootstrap': bootstrap,
            '/api/dashboard/organisations': { schemaVersion: 1, bindings: [{ bindingId, organisationLabel: model.context.displayName }], nextAfterBindingId: null } };
        if (url.pathname === '/api/dashboard/tools/au-privacy') {
            if (req.method() === 'POST') {
                const body = req.postDataJSON();
                writes.push(body);
                answers = { payload: body.payload, updatedAt: '2026-12-09T00:00:00.000Z' };
            }
            return route.fulfill({ json: { schemaVersion: 1, module: 'au_privacy', records: [], answers } });
        }
        if (json[url.pathname]) return route.fulfill({ json: json[url.pathname] });
        errors.push(req.method() + ' ' + url.pathname);
        return route.abort();
    });
    try {
        await page.goto(origin + '/dashboard');
        const link = page.locator('[data-module="au_privacy"]:visible');
        if (width === 390) {
            const menu = page.getByRole('button', { name: /Pages|Page menu|Workspace menu/i });
            if (await menu.isVisible()) await menu.click();
        }
        await link.click({ timeout: 6000 });
        const turnover = page.getByLabel('What was your highest annual turnover?');
        const exception = page.getByLabel('Does a small-business exception apply?');
        const scope = page.getByLabel('Your assessment of federal coverage');
        assert.equal(await scope.inputValue(), 'unsure');
        await turnover.selectOption('small');
        await exception.selectOption('health');
        await page.getByText(/Start with APP 5 below/).waitFor();
        assert.equal(await scope.inputValue(), 'unsure');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        assert.equal(new URL(page.url()).hash, '#au-privacy');
        if (process.env.NOFRIES_AU_SCREENSHOTS && role === 'admin') {
            const dir = process.env.NOFRIES_AU_SCREENSHOTS;
            fs.mkdirSync(dir, { recursive: true });
            await page.getByText(/Start with APP 5 below/).evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
            await page.screenshot({ path: path.join(dir, width + '.png') });
        }
        await turnover.selectOption('over');
        assert.equal(await exception.isVisible(), false);
        await page.getByText(/Start with APP 1 below/).waitFor();
        assert.deepEqual(writes, []);
        if (role === 'viewer') {
            assert.equal(await scope.isDisabled(), true);
            assert.equal(await page.getByRole('button', { name: 'Save answers' }).count(), 0);
        } else {
            await scope.selectOption('covered');
            await page.getByRole('button', { name: 'Save answers' }).click();
            await page.getByText(/Answers saved/).waitFor();
            assert.deepEqual(writes, [{ action: 'answers', expectedUpdatedAt: '2026-12-08T00:00:00.000Z',
                payload: { answers: { scope: 'covered', app1: 'partly' } } }]);
            await page.reload();
            assert.equal(await scope.inputValue(), 'covered');
            assert.equal(await turnover.inputValue(), '');
        }
        assert.deepEqual(errors, []);
        console.log(width, role, 'passed');
    } catch (error) {
        console.error(errors, (await page.locator('body').innerText()).slice(-1500));
        throw error;
    } finally { await page.close(); }
}

(async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined });
    try {
        for (const width of [390, 1280, 1440]) await check(browser, width, 'admin');
        await check(browser, 390, 'viewer');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
