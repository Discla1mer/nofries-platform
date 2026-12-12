'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { buildFixtures } = require('../build-ncsc-questionnaire-preview');
const { buildDashboardDocument } = require('../../lib/dashboardDocument');
const { protectedDashboardApplication } = require('../../api/shared/protectedDashboardApplication');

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
    const page = await browser.newPage({ locale: 'en-NZ', viewport: { width, height: width === 390 ? 844 : 960 } });
    const errors = [], writes = [];
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(15000);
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
        if (p === '/api/dashboard/bootstrap') return json({ ...model,
            audience: persona === 'viewer' ? 'Executive / board' : model.audience });
        if (p === '/api/dashboard/modules/cyber_security') return json({ schemaVersion: 1,
            context: persona === 'wrong-org' ? { ...model.context, organisationId: 'other-synthetic' } : model.context,
            generatedAt: model.generatedAt, module: model.modules.find(m => m.key === 'cyber_security'), summary: model.summary,
            services: [], admissionGranted: false, providerAccessGranted: false, metadata: seed.metadata,
            presentationMode: persona === 'viewer' ? 'read-only' : 'editable',
            paidFrameworks: [] });
        if (p === '/api/dashboard/ncsc/assessments') return json({ schemaVersion: 1, assessments: [], nextAfterAssessmentId: null });
        if (/^\/(?:home\.css|style\.css|images\/[\w./-]+|assets\/fonts\/[\w.-]+)$/.test(p) && fs.existsSync(path.join(root, p))) {
            return route.fulfill({ path: path.join(root, p) });
        }
        return route.fulfill({ status: 404 });
    });
    await page.goto(origin + '/dashboard#evidence');
    if (persona === 'wrong-org') {
        await page.locator('#dashboardRetry:visible').waitFor();
    } else {
        await page.getByRole('button', { name: 'Open Improvement Plan' }).waitFor();
    }
    const checklist = page.locator('.staff-checklist');
    if (['viewer', 'wrong-org'].includes(persona)) assert.equal(await checklist.count(), 0);
    if (persona === 'free') {
        await checklist.getByText('Staff training and checklists').click();
        await checklist.getByLabel('Staff number').fill('007');
        await checklist.getByLabel('Due date').fill('2026-12-18');
        await checklist.getByLabel('Policy code and version').fill('ACCESS-v2');
        await checklist.getByText('Add checklist').click();
        const training = checklist.getByRole('group', { name: /Staff-007 · Security awareness training/ });
        await training.getByLabel(/Completed on/).fill('2026-08-01');
        await training.getByText('Mark complete').click();
        await checklist.getByLabel(/Completed on.*Policy/).fill('2026-08-02');
        await checklist.getByText('Record acknowledgement').click();
        await checklist.getByText('2 of 4 complete.').waitFor();
        const leave = page.waitForEvent('dialog').then(async dialog => {
            assert.match(dialog.message(), /staff checklist/);
            await dialog.dismiss();
        });
        await page.getByRole('button', { name: 'Open Improvement Plan' }).click();
        await leave;
        await checklist.getByText('2 of 4 complete.').waitFor();
        const pending = page.waitForEvent('download');
        await checklist.getByText('Download CSV').click();
        const csv = fs.readFileSync(await (await pending).path(), 'utf8');
        assert.match(csv, /Staff-007,Team lead,2026-12-18,Policy acknowledgement,ACCESS-v2,Acknowledged,2026-08-02/);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        if (process.env.NOFRIES_STAFF_SCREENSHOTS) {
            fs.mkdirSync(process.env.NOFRIES_STAFF_SCREENSHOTS, { recursive: true });
            await page.screenshot({ fullPage: true, path: path.join(process.env.NOFRIES_STAFF_SCREENSHOTS, 'staff-' + width + '.png') });
        }
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
    await page.close();
}
(async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium' });
    try {
        for (const width of [390, 1280]) await check(browser, width, 'free');
        for (const persona of ['viewer', 'wrong-org']) await check(browser, 390, persona);
        console.log('Staff checklist passed at 390 and 1280 px, hidden for viewer and mismatched organisation.');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
