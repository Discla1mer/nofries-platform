'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { chromium } = require('playwright');
const { protectedDashboardApplication } = require('../../api/shared/protectedDashboardApplication');
const { buildDashboardDocument } = require('../../lib/dashboardDocument');
const { fixture } = require('../../test/fixtures/dashboardFixture');
const { projectDashboard } = require('../../api/shared/appLifecycle/dashboardProjection');
const { sampleWorkbook } = require('../../test/fixtures/questionnaireWorkbook');

const root = path.join(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const app = protectedDashboardApplication(), css = read('app/dashboard.css');
const doc = buildDashboardDocument({ template: read('app/dashboard.html'), customerLogin: true, customerTransport: 'auto',
    loaderSource: read('js/dashboard-loader.js'), protectedAppSource: app, protectedStyleSource: css });
const origin = 'http://127.0.0.1:3131';
const bindingId = '10000000-0000-4000-8000-000000000001';
const model = structuredClone(projectDashboard(fixture({ tier: 'dashboard_score', role: 'admin', empty: true })));
model.modules.push({ key: 'own_requirements', state: 'ready' });
const session = { schemaVersion: 1, authenticated: true, purpose: 'customer', accountType: 'company',
    generation: 'a'.repeat(64), selectedBindingId: bindingId, expiresAt: new Date(Date.now() + 3600000).toISOString(),
    representativeDetailsAvailable: true, questionnaireExportGateAvailable: true };
const assetQuery = content => '?v=' + createHash('sha256').update(content).digest('base64url');
const expected = {
    '/api/dashboard/app.js': assetQuery(app), '/api/dashboard/dashboard.css': assetQuery(css),
    '/api/dashboard/organisations': '?limit=50'
};
const responses = {
    '/api/dashboard/session': session,
    '/api/dashboard/organisations': { schemaVersion: 1, bindings: [{ bindingId, organisationLabel: 'Example organisation' }], nextAfterBindingId: null },
    '/api/dashboard/bootstrap': model,
    '/api/dashboard/representative-details': { schemaVersion: 1, status: 'ready' },
    '/api/dashboard/tools/own-requirements': { schemaVersion: 1, module: 'own_requirements', canWrite: true, requirements: [] }
};

async function exercise(browser, width) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, acceptDownloads: true });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin === origin && req.method() === 'GET' && !req.postData() && url.search === (expected[url.pathname] || '')) {
            switch (url.pathname) {
            case '/dashboard': return route.fulfill({ contentType: 'text/html', headers: { 'Content-Security-Policy': doc.contentSecurityPolicy }, body: doc.html });
            case '/api/dashboard/app.js': return route.fulfill({ contentType: 'application/javascript', body: app });
            case '/api/dashboard/dashboard.css': return route.fulfill({ contentType: 'text/css', body: css });
            case '/style.css': case '/home.css': case '/board-paper.css': case '/customer-review-report.css':
            case '/images/dashboard/art/highlight.webp':
            case '/images/dashboard/art/paper-card.webp': case '/images/dashboard/art/pencil-line.svg':
            case '/images/dashboard/art/tape-1.webp': case '/images/dashboard/art/tape-3.webp':
            case '/images/nofrieslogo.png': case '/images/paper-texture.webp':
            case '/assets/fonts/fraunces-latin-opsz-normal.woff2': case '/assets/fonts/fraunces-latin-opsz-italic.woff2':
                return route.fulfill({ path: path.join(root, url.pathname) });
            case '/api/dashboard/obligations': return route.fulfill({ status: 404, json: { code: 'not_found' } });
            case '/api/dashboard/tools/own-requirements':
                if (req.headers()['x-nofries-dashboard-generation'] !== session.generation) errors.push('Missing generation');
            }
            if (responses[url.pathname]) return route.fulfill({ json: responses[url.pathname] });
        }
        errors.push(req.method() + ' ' + url.pathname);
        return route.abort();
    });
    const button = name => page.getByRole('button', { name, exact: true });
    const choose = options => page.locator('input[type=file]').setInputFiles({
        name: 'internal.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: Buffer.from(sampleWorkbook(options))
    });
    try {
        await page.goto(origin + '/dashboard#services');
        if (width === 390) await button('All pages').click();
        const menu = width === 390 ? page.getByRole('dialog') : page;
        await menu.getByRole('link', { name: 'Your requirements', exact: true }).first().focus();
        await page.keyboard.press('Enter');
        await button('Answer a questionnaire').click();
        await choose({ hidden: true });
        await button('Site & scope').waitFor();
        assert.equal(await button('Internal').count(), 0);
        await button('Site & scope').click();
        await page.getByText(/Unhide the rows/).waitFor();
        await button('Choose another file').click();
        await choose({});
        await button('Site & scope').click();
        await button('Column 3 · Result').click();
        await page.getByText(/Use plain text for the question in row 3/).waitFor();
        await button('Column 2 · Question').click();
        await page.getByText('Site & scope · Row 3 · Draft').waitFor();
        const answer = page.getByLabel('Your answer', { exact: true });
        await answer.fill('For administrators only.');
        await button('Mark as reviewed').click();
        await page.getByText('Site & scope · Row 5 · Draft').waitFor();
        assert.equal(await page.locator('h3.ncsc-preserve-text').textContent(), '3. Kōwhai & backups?\nInclude exceptions.');
        assert.equal(await button('Download reviewed CSV').count(), 0);
        await answer.fill('One exception.');
        await button('Mark as reviewed').click();
        const [download] = await Promise.all([page.waitForEvent('download'), button('Download reviewed CSV').click()]);
        assert.equal(fs.readFileSync(await download.path(), 'utf8'), '"Source","Question","Answer","Status"\r\n' +
            '"Site & scope · Row 3","2. Is MFA required?","For administrators only.","Reviewed"\r\n' +
            '"Site & scope · Row 5","3. Kōwhai & backups?\nInclude exceptions.","One exception.","Reviewed"');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        assert.deepEqual(errors, []);
        console.log('Passed workbook review at ' + width + 'px');
    } catch (error) {
        console.error(errors);
        throw error;
    } finally { await page.close(); }
}
async function main() {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium' });
    try { for (const width of [390, 1280]) await exercise(browser, width); }
    finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
