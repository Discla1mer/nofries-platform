'use strict';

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
        const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
        const model = structuredClone(projectDashboard(fixture({ tier: 'dashboard_score', role: 'admin', empty: true })));
        Object.assign(model, { context: host.accounts[0].model.context, generatedAt: host.accounts[0].model.generatedAt });
        for (const row of model.modules) row.state = 'ready';
        model.modules.push(...readinessChecks.map(({ key }) => ({ key, state: 'ready' })));
        const app = protectedDashboardApplication();
        const read = file => fs.readFileSync(path.join(root, file), 'utf8');
        const document = buildDashboardDocument({ template: read('app/dashboard.html'), loaderSource: read('js/dashboard-loader.js'),
            protectedStyleSource: read('app/dashboard.css'), protectedAppSource: app, customerLogin: true, customerTransport: 'auto' });
        await page.route('**/*', async route => {
            const url = new URL(route.request().url());
            assert.equal(url.origin, host.origin);
            if (url.pathname === '/dashboard') return route.fulfill({ contentType: 'text/html', body: document.html,
                headers: { 'Content-Security-Policy': document.contentSecurityPolicy } });
            if (url.pathname === '/api/dashboard/app.js') return route.fulfill({ contentType: 'application/javascript', body: app });
            if (url.pathname === '/api/dashboard/session') {
                const response = await route.fetch();
                return route.fulfill({ response, json: { ...await response.json(), accountLabel: 'owner@example.test' } });
            }
            if (url.pathname === '/api/dashboard/bootstrap') return route.fulfill({ json: model });
            if (url.pathname.startsWith('/api/dashboard/tools/')) return route.fulfill({ json: { schemaVersion: 1,
                module: url.pathname.split('/').pop().replaceAll('-', '_'), records: [], answers: null } });
            return route.continue();
        });
        const tabs = page.locator('.dashboard-mobile-nav');
        const open = page.getByRole('button', { name: 'All pages', exact: true });
        const sheet = page.getByRole('dialog', { name: 'All pages' });
        const keys = links => links.evaluateAll(nodes => nodes.map(link => link.dataset.module));
        await page.goto(host.origin + '/dashboard#overview');
        await open.waitFor();
        await page.locator('#dashboardAccountToggle').tap();
        const settings = page.getByRole('link', { name: 'Settings', exact: true });
        assert.ok(await settings.evaluate(link => {
            const { x, y, width, height } = link.getBoundingClientRect();
            return [0.15, 0.5, 0.85].every(fraction =>
                link.contains(document.elementFromPoint(x + width * fraction, y + height / 2)));
        }), 'Dashboard tabs must leave the Settings link tappable across the account menu');
        await settings.tap();
        await page.waitForURL('**/dashboard#settings');
        for (const slug of ['nz-privacy', 'au-privacy', 'evidence', 'board-reports']) {
            await page.goto(host.origin + '/dashboard#overview');
            await open.waitFor();
            assert.equal(await page.locator('.dashboard-pages-sheet').count(), 0);
            assert.equal(await tabs.evaluate(row => row.scrollLeft), 0);
            await open.tap();
            assert.deepEqual(await keys(sheet.locator('a')), await keys(page.locator('.dashboard-rail nav a')));
            await sheet.locator('a[href="#' + slug + '"]').tap();
            await page.waitForURL('**/dashboard#' + slug);
            assert.equal(await sheet.isVisible(), false);
            const current = tabs.locator('[aria-current="page"]');
            assert.equal(await current.getAttribute('href'), '#' + slug);
            const box = await current.boundingBox(), row = await tabs.boundingBox();
            assert.ok(box.x >= row.x && box.x + box.width <= row.x + row.width);
        }
        await open.focus();
        await page.keyboard.press('Enter');
        await sheet.waitFor();
        await page.keyboard.press('Tab');
        assert.equal(await sheet.locator('a:focus-visible').count(), 1);
        await page.keyboard.press('Escape');
        assert.equal(await open.evaluate(node => node === document.activeElement), true);
        await page.keyboard.press('Space');
        await sheet.locator('a[href="#overview"]').focus();
        await page.keyboard.press('Enter');
        await page.waitForURL('**/dashboard#overview');
        assert.equal(await page.locator('main h1:focus').count(), 1);
        await open.click();
        await page.setViewportSize({ width: 1280, height: 900 });
        await sheet.waitFor({ state: 'hidden' });
        assert.equal(await open.isVisible(), false);
    } finally {
        await browser.close();
        await host.close();
    }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
