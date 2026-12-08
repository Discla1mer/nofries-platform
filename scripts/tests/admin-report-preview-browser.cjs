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
    const errors = [], writes = [];
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(5000);
    await page.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url()), p = url.pathname;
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
        if (p === '/api/dashboard/bootstrap') return json({ ...model, audience: persona === 'viewer' ? 'Executive / board' : model.audience });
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
    const panel = page.getByRole('region', { name: 'Admin report preview' });
    if (persona === 'wrong-org') {
        await page.locator('#dashboardRetry:visible').waitFor();
    } else {
        await page.getByRole('button', { name: 'Open Improvement Plan' }).waitFor();
    }
    if (persona !== 'paid') assert.equal(await panel.count(), 0);
    else {
        const [download] = await Promise.all([page.waitForEvent('download'), panel.getByText('Download sample CSV').click()]);
        const sample = fs.readFileSync(await download.path(), 'utf8');
        const input = panel.getByLabel(/Choose an aggregate CSV/);
        const select = content => input.setInputFiles({ name: 'synthetic.csv', mimeType: 'text/csv', buffer: Buffer.from(content) });
        await select(sample);
        await panel.getByText(/Accounts registered for MFA — 18 of 20/).waitFor();
        assert.match(await panel.getByRole('status').innerText(), /Fictional sample CSV · Read/);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        if (process.env.NOFRIES_CSV_SCREENSHOTS) {
            fs.mkdirSync(process.env.NOFRIES_CSV_SCREENSHOTS, { recursive: true });
            await panel.screenshot({ path: path.join(process.env.NOFRIES_CSV_SCREENSHOTS, 'preview-' + width + '.png') });
        }
        const stale = sample.split('\n').slice(0, 2).join('\n').replace('sample,', 'admin_csv,').replace(/\d{4}-[^\n]+Z/, '2020-01-01T00:00:00.000Z');
        await select(stale);
        await panel.getByText(/Unknown \(stale\)/).waitFor();
        await panel.getByText(/Unknown \(missing row\)/).waitFor();
        await select('x'.repeat(2049));
        await panel.getByText(/exceeds the 2 KB/).waitFor();
        assert.equal(await panel.getByText(/Unknown \(stale\)/).count(), 0);
        await select(sample);
        await panel.getByText('Clear preview').click();
        assert.equal(await panel.getByRole('listitem').count(), 0);
        await select(sample);
        await panel.getByText(/Managed devices — 12 of 15/).waitFor();
        await page.getByRole('button', { name: 'Open Improvement Plan' }).click();
        await panel.waitFor({ state: 'detached' });
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
    await page.close();
}
(async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium' });
    try {
        for (const width of [390, 1280, 1440]) await check(browser, width, 'paid');
        for (const persona of ['free', 'nist', 'iso', 'viewer', 'wrong-org']) await check(browser, 390, persona);
        console.log('Passed three paid viewport journeys and five denied contexts.');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
