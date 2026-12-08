'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { protectedDashboardApplication } = require('../../api/shared/protectedDashboardApplication');
const { buildDashboardDocument } = require('../../lib/dashboardDocument');

const read = name => fs.readFileSync(path.join(__dirname, '../..', name), 'utf8');
// Observe the options at the actual AU mount while preserving its normal free UI.
const app = protectedDashboardApplication() + `
;{
    const mount = NoFriesAuPrivacyCheck.mount;
    NoFriesAuPrivacyCheck.mount = function (holder, options) {
        window.testAuOptions = options;
        return mount(holder, options);
    };
}`;
const css = read('app/dashboard.css');
const doc = buildDashboardDocument({ template: read('app/dashboard.html'), customerLogin: true, customerTransport: 'auto',
    loaderSource: read('js/dashboard-loader.js'), protectedAppSource: app, protectedStyleSource: css });
const origin = 'http://127.0.0.1:3123';
const bindingId = '10000000-0000-4000-8000-000000000001';
const seed = require('../build-ncsc-questionnaire-preview').buildFixtures();
const model = seed.tenants[0].model;
model.modules.find(m => m.key === 'ai_governance').state = 'ready';
model.modules.push({ key: 'au_privacy', state: 'ready' });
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
    '/api/dashboard/tools/au-privacy': { schemaVersion: 1, module: 'au_privacy', records: [], answers: null }
};
async function main() {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium' });
    try {
        const page = await browser.newPage();
        page.setDefaultTimeout(5000);
        const unexpected = [];
        let access = 'paid';
        let generationChecks = 0, registerReads = 0;
        const all = ['au_privacy_breach_drill', 'au_privacy_decision_review', 'au_privacy_proof_review'];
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
                if (url.pathname === '/api/dashboard/tools/ai-governance') {
                    registerReads++;
                    return route.fulfill({ json: {schemaVersion:1, module:'ai_governance', answers:null, records:[
                        {kind:'ai_tool', archived:false, recordId:'example', payload:{name:'Fictional tool',owner:'Other metadata'}, updatedAt:'2026-12-08T00:00:00.000Z'},
                        {kind:'ai_tool', archived:true, recordId:'old', payload:{name:'Archived'}, updatedAt:'2026-12-07T00:00:00.000Z'}
                    ]} });
                }
                if (url.pathname === '/api/dashboard/modules/cyber_security') {
                    assert.equal(route.request().headers()['x-nofries-dashboard-generation'], 'a'.repeat(64));
                    generationChecks++;
                    if (access === 'stale') return route.fulfill({ status: 403, json: {} });
                    return route.fulfill({ json: { ...cyber,
                        context: access === 'wrong-org' ? { ...model.context, organisationId: 'different-org' } : model.context,
                        presentationMode: access === 'read-only' ? 'read-only' : 'editable',
                        ...(['free', 'single', 'read-only'].includes(access) ? {} : {
                            auPrivacyWorkflows: access === 'opted-out' ? ['au_privacy_breach_drill'] : all }),
                        paidFrameworks: access === 'single' ? paid.slice(0, 1) : access === 'free' ? [] : paid } });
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
            await page.goto('about:blank');
            await page.goto(origin + '/dashboard#services');
            const menu = page.locator('.dashboard-rail nav:visible, .dashboard-mobile-nav:visible');
            const entry = menu.locator('[data-module="au_privacy"]');
            await entry.waitFor({ state: 'attached' });
            if (!await entry.isVisible()) await menu.locator('details.dashboard-menu-other summary').click();
            await entry.click();
            await page.waitForFunction(() => window.testAuOptions);
            assert.equal(await page.evaluate(() => testAuOptions.confirmAuBreach()), true);
            assert.equal(await page.evaluate(() => testAuOptions.confirmAuProof()), true);
            assert.deepEqual(await page.evaluate(() => testAuOptions.readDecisionTools()), [
                {id:'example', name:'Fictional tool', revision:'2026-12-08T00:00:00.000Z'}
            ]);
            const reads = registerReads, before = generationChecks;
            access = width === 390 ? 'free' : width === 1280 ? 'wrong-org' : 'stale';
            assert.equal(await page.evaluate(async () => {
                try { await testAuOptions.readDecisionTools(); return true; } catch { return false; }
            }), false);
            assert.equal(registerReads, reads);
            assert.equal(generationChecks, before + 1);
            access = 'paid';
        }
        for (access of ['free', 'single', 'read-only', 'viewer', 'opted-out']) {
            await page.goto('about:blank');
            await page.goto(origin + '/dashboard#au-privacy');
            await page.waitForFunction(() => window.testAuOptions);
            const keys = await page.evaluate(() => ['confirmAuBreach','readDecisionTools','confirmAuProof']
                .filter(key => typeof testAuOptions[key] === 'function'));
            assert.deepEqual(keys, access === 'opted-out' ? ['confirmAuBreach'] : []);
        }
        console.log('Paid AU workflow boundaries passed at 390, 1280 and 1440px.');
        assert.deepEqual(unexpected, []);
    } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
