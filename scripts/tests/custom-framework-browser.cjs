'use strict';

// Generated dashboard, real bundle and stylesheet, synthetic records only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { startFixture } = require('./paid-picker-fixture.cjs');
const { buildDashboardDocument } = require('../../lib/dashboardDocument');
const { protectedDashboardApplication } = require('../../api/shared/protectedDashboardApplication');
const { readinessChecks } = require('../../api/shared/protectedAssets/dashboardRegistry');
const { projectDashboard } = require('../../api/shared/appLifecycle/dashboardProjection');
const { fixture } = require('../../test/fixtures/dashboardFixture');

async function run() {
    const root = path.resolve(__dirname, '../..');
    const host = await startFixture(root, 'owner', true, false);
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium' });
    try {
        const model = structuredClone(projectDashboard(fixture({ tier: 'dashboard_score', role: 'admin', empty: true })));
        Object.assign(model, { context: host.accounts[0].model.context, generatedAt: host.accounts[0].model.generatedAt });
        for (const row of model.modules) row.state = 'ready';
        model.modules.push(...readinessChecks.map(({ key }) => ({ key, state: 'ready' })), { key: 'own_requirements', state: 'ready' });
        const app = protectedDashboardApplication();
        const read = file => fs.readFileSync(path.join(root, file), 'utf8');
        const doc = buildDashboardDocument({ template: read('app/dashboard.html'), loaderSource: read('js/dashboard-loader.js'),
            protectedStyleSource: read('app/dashboard.css'), protectedAppSource: app, customerLogin: true, customerTransport: 'auto' });
        const requirements = ['Review access when someone leaves', 'Record exceptions', 'Unrelated agreement'].map((name, i) => ({
            name, source: i < 2 ? 'Service agreement v2' : 'Service agreement v20', owner: i ? 'Operations' : 'Office',
            status: i === 0 ? 'met' : 'in_progress', requirementId: 'aaaaaaaa-aaaa-4aaa-8aaa-00000000000' + (i + 1)
        }));
        for (const width of [390, 1280]) {
            const page = await browser.newPage({ viewport: { width, height: 900 } });
            const errors = [];
            page.on('pageerror', e => errors.push(e.message));
            await page.route('**/*', route => {
                const req = route.request(), url = new URL(req.url());
                assert.equal(url.origin, host.origin);
                if (url.pathname === '/dashboard') return route.fulfill({ contentType: 'text/html', body: doc.html,
                    headers: { 'Content-Security-Policy': doc.contentSecurityPolicy } });
                if (url.pathname === '/api/dashboard/app.js') return route.fulfill({ contentType: 'application/javascript', body: app });
                if (url.pathname === '/api/dashboard/bootstrap') return route.fulfill({ json: model });
                if (url.pathname === '/api/dashboard/tools/own-requirements') {
                    assert.equal(req.method(), 'GET');
                    assert.equal(req.headers()['x-nofries-dashboard-generation'], host.generation());
                    return route.fulfill({ json: { schemaVersion: 1, module: 'own_requirements', requirements, canWrite: true } });
                }
                if (url.pathname === '/api/dashboard/obligations') return route.fulfill({ status: 403, json: {} });
                return route.continue();
            });
            await page.goto(host.origin + '/dashboard#your-requirements');
            const action = name => page.getByRole('button', { name, exact: true });
            const capture = async (type, component) => {
                assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
                if (process.argv[2]) {
                    fs.mkdirSync(process.argv[2], { recursive: true });
                    await component.screenshot({ path: path.join(process.argv[2], type + '-' + width + '.png') });
                }
            };
            await action('Build a custom framework').press('Enter', { timeout: 6000 });
            await page.getByLabel('Framework name').fill('Service assurance');
            await page.getByLabel('Edition or date').fill('December 2026');
            await page.getByLabel('All from this source').press('Space');
            await capture('selection', page.locator('.custom-framework'));
            await action('Review selection').press('Enter');
            const paper = page.locator('article.custom-framework');
            assert.equal(await paper.locator('li').count(), 2);
            assert.doesNotMatch(await paper.innerText(), /Unrelated|v20/);
            await capture('framework', paper);
            await page.evaluate(() => {
                window.print = () => {
                    const sheet = document.querySelector('.picture-print-only');
                    window.printResult = { text: sheet.innerText, isolated: Array.from(document.body.children)
                        .every(el => el === sheet || el.classList.contains('picture-print-hide')) };
                };
            });
            await action('Print framework').click();
            const print = await page.evaluate(() => window.printResult);
            assert.ok(print.isolated);
            assert.match(print.text, /Met \(self-reported\)/);
            assert.doesNotMatch(print.text, /Unrelated|v20/);
            assert.equal(await page.locator('.picture-print-only').count(), 0);
            await action('Change selection').click();
            assert.equal(await page.locator('.custom-framework input:checked').count(), 3);
            await page.reload();
            await action('Build a custom framework').click();
            assert.equal(await page.locator('.custom-framework input:checked').count(), 0);
            assert.equal(await page.getByLabel('Framework name').inputValue(), '');
            assert.deepEqual(errors, []);
            await page.close();
            console.log(width + 'px passed the signed-in route, keyboard, source selection, print isolation, reset and reflow');
        }
    } finally { await browser.close(); await host.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
