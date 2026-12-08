'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { protectedDashboardApplication } = require('../../api/shared/protectedDashboardApplication');
const { buildDashboardDocument } = require('../../lib/dashboardDocument');

const read = name => fs.readFileSync(path.join(__dirname, '../..', name), 'utf8');
const app = protectedDashboardApplication();
const css = read('app/dashboard.css');
const doc = buildDashboardDocument({ template: read('app/dashboard.html'), customerLogin: true, customerTransport: 'auto',
    loaderSource: read('js/dashboard-loader.js'), protectedAppSource: app, protectedStyleSource: css });
const origin = 'http://127.0.0.1:3123';
const bindingId = '10000000-0000-4000-8000-000000000001';
const seed = require('../build-ncsc-questionnaire-preview').buildFixtures();
const model = seed.tenants[0].model;
model.modules.push({ key: 'nz_privacy', state: 'ready' });
const paid = require('../../api/shared/protectedAssets/dashboardRegistry').paidFrameworks
    .map(({ moduleId, profileId, version }) => ({ moduleId, profileId, version }));
const cyber = { schemaVersion: 1, context: model.context, generatedAt: model.generatedAt,
    module: model.modules.find(m => m.key === 'cyber_security'), summary: model.summary, services: [],
    admissionGranted: false, providerAccessGranted: false, metadata: seed.metadata, presentationMode: 'editable' };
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
        let access = 'paid';
        let generationChecks = 0;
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
                if (url.pathname === '/api/dashboard/modules/cyber_security') {
                    assert.equal(route.request().headers()['x-nofries-dashboard-generation'], 'a'.repeat(64));
                    generationChecks++;
                    if (access === 'stale') return route.fulfill({ status: 403, json: {} });
                    return route.fulfill({ json: { ...cyber,
                        context: access === 'wrong-org' ? { ...model.context, organisationId: 'different-org' } : model.context,
                        presentationMode: access === 'read-only' ? 'read-only' : 'editable',
                        ...(['paid','wrong-org'].includes(access) ? {nzPrivacyBreachDrill: true} : {}),
                        ...(['paid','wrong-org','feature-disabled'].includes(access) ?
                            {auPrivacyWorkflows: ['au_privacy_breach_drill', 'au_privacy_decision_review', 'au_privacy_proof_review']} : {}),
                        paidFrameworks: access === 'free' ? [] : paid } });
                }
                if (url.pathname === '/api/dashboard/ncsc/assessments') return route.fulfill({ json: {schemaVersion: 1, assessments: [], nextAfterAssessmentId: null} });
                if (url.pathname === '/api/dashboard/bootstrap' && access === 'viewer') {
                    return route.fulfill({json: { ...model, audience: 'Executive / board' }});
                }
                if (responses[url.pathname]) return route.fulfill({ json: responses[url.pathname] });
            }
            unexpected.push(route.request().method() + ' ' + url.pathname);
            return route.abort();
        });
        for (const width of [390, 1280, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            await page.goto(origin + '/dashboard#services');
            const menu = page.locator('.dashboard-rail nav:visible, .dashboard-mobile-nav:visible');
            const entry = menu.locator('[data-module="nz_privacy"]');
            await entry.waitFor({ state: 'attached' });
            if (!await entry.isVisible()) await menu.locator('details.dashboard-menu-other summary').click();
            await entry.click();
            const start = page.getByRole('button', { name: 'Start fictional breach drill' });
            const decisions = page.getByLabel('What should the privacy officer do next?');
            const review = page.getByRole('button', { name: 'Review decision' });
            const draft = page.getByRole('heading', {name: 'Draft notice to an affected person'});
            await start.click();
            await page.getByRole('heading', {name: 'Fictional exercise: exposed payroll file'}).waitFor();
            assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Fictional exercise: exposed payroll file');
            await decisions.selectOption('wait');
            await review.click();
            await page.getByText(/Reconsider the remaining harm/).waitFor();
            await decisions.selectOption('notify');
            await review.click();
            await draft.waitFor();
            assert.equal(await draft.evaluate(node => node.parentElement === document.activeElement), true);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
            const before = generationChecks;
            access = width === 390 ? 'free' : width === 1280 ? 'wrong-org' : 'stale';
            await review.click();
            await page.getByText(/Access could not be confirmed/).waitFor();
            assert.equal(await draft.count(), 0);
            assert.equal(await start.evaluate(node => node === document.activeElement), true);
            assert.equal(generationChecks, before + 1);
            access = 'paid';
            console.log('Passed paid drill and access recheck at ' + width + 'px');
        }
        for (access of ['free', 'read-only', 'viewer', 'feature-disabled']) {
            await page.goto('about:blank');
            await page.goto(origin + '/dashboard#nz-privacy');
            await page.getByRole('heading', {name: 'IPP 1 · Purpose', exact: true}).waitFor();
            assert.equal(await page.getByRole('button', {name: 'Start fictional breach drill'}).count(), 0);
        }
        assert.deepEqual(unexpected, []);
    } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
