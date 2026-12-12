'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { buildFixtures } = require('../build-ncsc-questionnaire-preview');
const { buildDashboardDocument } = require('../../lib/dashboardDocument');
const { protectedDashboardApplication } = require('../../api/shared/protectedDashboardApplication');
const { paidFrameworks } = require('../../api/shared/protectedAssets/dashboardRegistry');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file));
const app = protectedDashboardApplication(), css = read('app/dashboard.css').toString();
const doc = buildDashboardDocument({ template: read('app/dashboard.html').toString(),
    loaderSource: read('js/dashboard-loader.js').toString(), protectedAppSource: app, protectedStyleSource: css,
    customerLogin: true, customerTransport: 'auto' });
const seed = buildFixtures(), model = seed.tenants[0].model;
for (const item of model.modules) if (['evidence', 'improvement_plan'].includes(item.key)) item.state = 'ready';
const origin = 'http://127.0.0.1:3000', binding = '10000000-0000-4000-8000-000000000001';

async function check(browser, width, persona) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = [], writes = [], calls = [];
    const latest = { observedAt: new Date(Date.now() - 3 * 86400000).toISOString(),
        acceptedAt: new Date().toISOString(), usersTotal: 12, mfaRegistered: 10, mfaCapable: 9 };
    const reading = { observedAt: new Date().toISOString(), usersTotal: 13, mfaRegistered: 11, mfaCapable: 10 };
    const digest = 'c'.repeat(64);
    let reviewed = null;
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(5000);
    await page.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url()), p = url.pathname;
        if (url.origin === origin && req.method() === 'POST' && ['managed', 'paid'].includes(persona) &&
            /^\/api\/dashboard\/evidence\/(device-health|microsoft-365|google-workspace)$/.test(p)) {
            const body = req.postDataJSON();
            if (body.action === 'status' && Object.keys(body).sort().join() === 'action,operationId') {
                calls.push(p.split('/').pop());
                return route.fulfill({ json: p.endsWith('microsoft-365') ? { state: 'connected', latest } : { state: 'not_available' } });
            }
            if (p.endsWith('microsoft-365') && body.action === 'review' && Object.keys(body).sort().join() === 'action,operationId') {
                calls.push('review');
                reviewed = body.operationId;
                return route.fulfill({ json: { state: 'review', operationId: reviewed, reviewDigest: digest, reading, latest } });
            }
            if (p.endsWith('microsoft-365') && body.action === 'confirm' && body.confirmed === true && body.reviewDigest === digest &&
                body.operationId === reviewed && Object.keys(body).sort().join() === 'action,confirmed,operationId,reviewDigest') {
                calls.push('confirm');
                return route.fulfill({ json: { state: 'confirmed', operationId: reviewed, latest: { ...reading, acceptedAt: reading.observedAt } } });
            }
            if (p.endsWith('microsoft-365') && body.action === 'disconnect' && Object.keys(body).sort().join() === 'action,operationId') {
                calls.push('disconnect');
                return route.fulfill({ json: { state: 'not_connected' } });
            }
        }
        if (url.origin !== origin || req.method() !== 'GET') {
            writes.push(req.method() + ' ' + p); return route.abort();
        }
        const respond = (body, contentType, headers = {}) => route.fulfill({ body, contentType, headers });
        if (p === '/dashboard') return respond(doc.html, 'text/html', { 'Content-Security-Policy': doc.contentSecurityPolicy });
        if (p === '/api/dashboard/app.js') return respond(app, 'text/javascript');
        if (p === '/api/dashboard/dashboard.css') return respond(css, 'text/css');
        const json = body => respond(JSON.stringify(body), 'application/json');
        if (p === '/api/dashboard/session') return json({ schemaVersion: 1, authenticated: true, purpose: 'customer',
            accountType: 'company', generation: 'a'.repeat(64), selectedBindingId: binding, expiresAt: new Date(Date.now() + 3600000).toISOString() });
        if (p === '/api/dashboard/organisations') return json({ schemaVersion: 1, bindings: [{ bindingId: binding,
            organisationLabel: model.context.displayName }], nextAfterBindingId: null });
        if (p === '/api/dashboard/bootstrap') return json({ ...model,
            services: model.services.map(s => s.key === 'managed_endpoint' && persona === 'managed' ? { ...s, state: 'setup_required' } : s),
            audience: persona === 'viewer' ? 'Executive / board' : model.audience });
        if (p === '/api/dashboard/modules/cyber_security') return json({ schemaVersion: 1,
            context: persona === 'wrong-org' ? { ...model.context, organisationId: 'other-synthetic' } : model.context,
            generatedAt: model.generatedAt, module: model.modules.find(m => m.key === 'cyber_security'), summary: model.summary,
            services: [], admissionGranted: false, providerAccessGranted: false, metadata: seed.metadata,
            presentationMode: persona === 'viewer' ? 'read-only' : 'editable',
            paidFrameworks: (persona === 'free' ? [] : persona === 'nist' ? paidFrameworks.slice(0, 1) : persona === 'iso' ? paidFrameworks.slice(1, 2) : paidFrameworks).map(({ moduleId, profileId, version }) => ({ moduleId, profileId, version })) });
        if (p === '/api/dashboard/ncsc/assessments') return json({ schemaVersion: 1, assessments: [], nextAfterAssessmentId: null });
        if (/^\/(?:home\.css|style\.css|images\/[\w./-]+|assets\/fonts\/[\w.-]+)$/.test(p) && fs.existsSync(path.join(root, p))) {
            return route.fulfill({ path: path.join(root, p) });
        }
        return route.fulfill({ status: 404 });
    });
    await page.goto(origin + '/dashboard#evidence');
    const heading = page.getByRole('heading', { name: 'Evidence connections' });
    if (persona === 'wrong-org') {
        await page.locator('#dashboardRetry:visible').waitFor();
    } else {
        await page.getByRole('button', { name: 'Open Improvement Plan' }).waitFor();
    }
    if (!['paid', 'managed'].includes(persona)) assert.equal(await heading.count(), 0);
    else {
        const card = page.getByRole('heading', { name: 'Microsoft 365 MFA' }).locator('..');
        await card.getByText(/10 registered for MFA/).waitFor();
        const capture = async state => {
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            if (!process.env.NOFRIES_SOURCE_SCREENSHOTS) return;
            fs.mkdirSync(process.env.NOFRIES_SOURCE_SCREENSHOTS, { recursive: true });
            await card.screenshot({ path: path.join(process.env.NOFRIES_SOURCE_SCREENSHOTS, state + '-' + width + '.png') });
        };
        await capture('reading');
        assert.match(await card.innerText(), /3 days ago/);
        assert.match(await card.innerText(), /Microsoft Graph/);
        assert.match(await card.innerText(), /member accounts/);
        assert.match(await card.innerText(), /require MFA/);
        await card.getByRole('button', { name: 'Check MFA now' }).press('Enter');
        await card.getByText(/11 registered for MFA/).waitFor();
        assert.match(await card.innerText(), /New reading/);
        await card.getByRole('button', { name: 'Save as evidence' }).press('Enter');
        await card.getByText('Saved as evidence.').waitFor();
        assert.equal(await card.getByText(/10 registered for MFA/).count(), 0);
        const disconnect = card.getByRole('button', { name: 'Disconnect' });
        await disconnect.press('Enter');
        await card.getByRole('button', { name: 'Connect Microsoft 365' }).waitFor();
        await card.getByText('Write a manual note').press('Enter');
        await page.keyboard.press('Tab');
        const note = card.getByRole('textbox', { name: 'Manual MFA note' });
        assert.ok(await note.evaluate(el => document.activeElement === el));
        await note.fill('Fictional directory, 10 of 12 registered. Enforcement unknown.');
        assert.equal(await card.getByText(/11 registered for MFA/).count(), 0);
        await capture('manual');
        assert.deepEqual(calls.sort(), ['confirm', 'device-health', 'disconnect', 'google-workspace', 'microsoft-365', 'review']);
        await heading.waitFor();
        const panel = heading.locator('..');
        const graph = panel.locator('article').filter({ has: page.getByRole('heading', { name: 'Microsoft Graph' }) });
        await graph.getByText('Not connected', { exact: true }).waitFor();
        assert.equal(await graph.getByText('Never', { exact: true }).count(), 1);
        assert.equal(await graph.getByText('Unknown', { exact: true }).count(), 1);
        assert.equal(await panel.getByRole('heading', { name: 'Datto RMM' }).count(), persona === 'managed' ? 1 : 0);
        const sample = graph.getByText(/Fictional example only/);
        assert.equal(await sample.isVisible(), false);
        await graph.getByText('View fictional example').click();
        await sample.waitFor();
        assert.equal(await panel.locator('a,input,button').count(), 0);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        if (process.env.NOFRIES_SOURCE_SCREENSHOTS && persona === 'managed') {
            fs.mkdirSync(process.env.NOFRIES_SOURCE_SCREENSHOTS, { recursive: true });
            await panel.screenshot({ path: path.join(process.env.NOFRIES_SOURCE_SCREENSHOTS, 'sources-' + width + '.png') });
        }
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
    await page.close();
}
(async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium' });
    try {
        for (const width of [390, 1280, 1440]) await check(browser, width, 'managed');
        for (const persona of ['paid', 'free', 'nist', 'iso', 'viewer', 'wrong-org']) await check(browser, 390, persona);
        console.log('Passed three managed viewport journeys and six membership or plan contexts.');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
