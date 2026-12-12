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
const { PUBLISHED, guides } = require('../../api/shared/obligations/reviewHost');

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
        const requirementId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
        const requirement = { requirementId, name: 'Check access and correction requests', source: 'Service agreement', owner: 'Office', status: 'in_progress' };
        const asOf = '2026-12-12', answers = { nz_privacy: { ipp6: 'yes', ipp7: 'no' }, au_privacy: { app12: 'partly', app13: 'unknown' } };
        for (const width of [390, 1280]) {
            const page = await browser.newPage({ viewport: { width, height: 900 } });
            const reads = [], errors = [];
            page.on('pageerror', e => errors.push(e.message));
            await page.route('**/*', route => {
                const req = route.request(), url = new URL(req.url());
                assert.equal(url.origin, host.origin);
                if (url.pathname === '/dashboard') return route.fulfill({ contentType: 'text/html', body: doc.html,
                    headers: { 'Content-Security-Policy': doc.contentSecurityPolicy } });
                if (url.pathname === '/api/dashboard/app.js') return route.fulfill({ contentType: 'application/javascript', body: app });
                if (url.pathname === '/api/dashboard/bootstrap') return route.fulfill({ json: model });
                if (url.pathname === '/api/dashboard/tools/own-requirements') return route.fulfill({ json: {
                    schemaVersion: 1, module: 'own_requirements', requirements: [requirement], canWrite: true } });
                if (url.pathname === '/api/dashboard/obligations') {
                    if (req.method() === 'GET') return route.fulfill({ json: { schemaVersion: 1, editions: PUBLISHED, commonGuides: guides,
                        scope: { revision: 1, profile: { dataKinds: ['personal'] } }, queue: { asOf, items: [], next: null } } });
                    const body = req.postDataJSON();
                    assert.deepEqual(body, { action: 'compare', requirementId, id: 'nz.privacy.review.requests', version: '1' });
                    return route.fulfill({ json: { schemaVersion: 1, comparison: { ...body, asOf, applicability: 'applies', linked: true,
                        proof: { kind: 'self_reported', observedOn: '2026-12-10', dueOn: '2027-01-10' } } } });
                }
                if (url.pathname.startsWith('/api/dashboard/tools/')) {
                    const key = url.pathname.split('/').pop().replaceAll('-', '_');
                    assert.equal(req.method(), 'GET');
                    assert.equal(req.headers()['x-nofries-dashboard-generation'], host.generation());
                    reads.push(key);
                    return route.fulfill({ json: { schemaVersion: 1, module: key, records: [],
                        answers: { updatedAt: '2026-12-10T00:00:00.000Z', payload: { answers: answers[key] } } } });
                }
                return route.continue();
            });
            await page.goto(host.origin + '/dashboard#your-requirements');
            const panel = page.locator('.common-controls');
            await panel.locator('summary').press('Enter', { timeout: 6000 });
            assert.deepEqual(reads, []);
            await panel.getByRole('button', { name: 'Compare saved answers' }).press('Enter');
            await panel.getByText(/One shared review/).waitFor({ timeout: 5000 });
            assert.deepEqual(reads.sort(), ['au_privacy', 'nz_privacy']);
            assert.deepEqual(await panel.locator('strong').allTextContents(), ['Yes', 'No', 'Partly', 'Not sure'].map(a => a + ' · 10 Dec 2026'));
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            if (process.argv[2]) {
                fs.mkdirSync(process.argv[2], { recursive: true });
                await panel.screenshot({ path: path.join(process.argv[2], 'common-' + width + '.png') });
            }
            assert.deepEqual(errors, []);
            await page.close();
            console.log(width + 'px passed the signed-in route, keyboard, scoped reads and reflow');
        }
    } finally { await browser.close(); await host.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
