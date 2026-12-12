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
    const page = await browser.newPage({ locale: 'en-NZ', viewport: { width, height: 900 } });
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
    const panel = page.locator('.policy-draft');
    if (persona === 'editor') {
        const summary = page.getByText('Draft a policy', { exact: true });
        await summary.focus();
        await page.keyboard.press('Enter');
        const choose = panel.getByLabel('Starting point');
        assert.equal(await choose.locator('option').count(), 8);
        const own = width === 390;
        if (!own) await choose.selectOption({ label: 'Backup' });
        await panel.getByText('Start draft').click();
        const title = panel.getByLabel('Policy title'), text = panel.getByLabel(/Policy text/);
        assert.equal(await title.inputValue(), own ? '' : 'Backup');
        if (own) {
            await title.fill('Backup');
            await text.fill('Restore a test copy each month.\nCheck the <example> folder.');
        } else assert.match(await text.inputValue(), /practise restoring/);
        await panel.getByLabel('Owner role').fill('Operations lead');
        await panel.getByLabel('Proposed approver role').fill('Director');
        await panel.getByLabel('Review due').fill('2027-06-01');
        await panel.getByText(/Link to NCSC/).click();
        const control = seed.metadata.controls.find(row => row.id === 'NF-NCSC-MCSS-DR-01');
        await panel.getByLabel(control.title).check();
        await panel.getByText(/Link to NCSC/).click();
        async function capture(stage) {
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            if (process.env.POLICY_SHOTS) await panel.screenshot({ path: path.join(process.env.POLICY_SHOTS, stage + '-' + width + '.png') });
        }
        await capture('editor');
        if (own) {
            const original = await text.inputValue();
            await text.fill('x'.repeat(20001));
            await panel.getByText('Preview draft').click();
            assert.equal(await text.evaluate(el => el.validity.customError), true);
            await text.fill(original);
        }
        await panel.getByText('Preview draft').click();
        await panel.getByRole('heading', { name: 'Draft for review' }).waitFor();
        assert.equal(await panel.locator('example').count(), 0);
        await capture('preview');
        const guarded = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
        assert.equal(await guarded(), true);
        const download = page.waitForEvent('download');
        await panel.getByText('Download draft (.txt)').click();
        const file = await download;
        assert.equal(file.suggestedFilename(), 'policy-draft.txt');
        const copy = fs.readFileSync(await file.path(), 'utf8');
        assert.match(copy, /DRAFT · Backup\nVersion 1/);
        assert.ok(copy.includes(control.id) && copy.includes(await text.inputValue()));
        await panel.getByText('Edit draft').click();
        const plan = page.getByRole('button', { name: 'Open Improvement Plan' });
        const edited = 'Additional unsaved policy text';
        await text.fill(edited);
        async function cancelExit(action, type) {
            const dialogs = [];
            const cancel = dialog => { dialogs.push(dialog.type()); return dialog.dismiss(); };
            page.on('dialog', cancel);
            try {
                await action();
                await page.waitForURL('**/dashboard#evidence');
                assert.deepEqual(dialogs, [type]);
                assert.equal(await text.inputValue(), edited);
                assert.equal(await guarded(), true);
            } finally { page.off('dialog', cancel); }
        }
        await cancelExit(() => plan.click(), 'confirm');
        await cancelExit(() => page.evaluate(() => location.reload()), 'beforeunload');
        await cancelExit(() => page.evaluate(() => { location.hash = '#overview'; }), 'confirm');
        page.once('dialog', dialog => dialog.accept());
        await panel.getByText('Start again').click();
        assert.equal(await guarded(), false);
        await choose.selectOption({ index: 0 });
        await panel.getByText('Start draft').click();
        assert.equal(await text.inputValue(), '');
        assert.equal(await panel.getByLabel(control.title).isChecked(), false);
        await text.fill(edited);
        page.once('dialog', dialog => dialog.accept());
        await plan.click();
        await page.waitForURL('**/dashboard#improvement-plan');
        assert.equal(await panel.count(), 0);
        assert.equal(await guarded(), false);
    } else assert.equal(await panel.count(), 0);
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
    await page.close();
}
(async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium' });
    try {
        for (const width of [390, 1280]) await check(browser, width, 'editor');
        for (const persona of ['viewer', 'wrong-org']) await check(browser, 390, persona);
        console.log('Checked Evidence at 390 and 1280 px, read-only and wrong organisation.');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
