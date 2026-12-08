'use strict';

// Run with the existing Playwright/Chromium installation. All requests are loopback GETs.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');
const { buildDashboardDocument } = require('../../lib/dashboardDocument');
const { buildFixtures, createSyntheticTransport } = require('../build-ncsc-questionnaire-preview');
const { resultModel } = require('../../api/shared/protectedAssets/ncscQuestionnaire');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const app = ['dashboardRegistry', 'dashboardShell', 'ncscAssessmentClient', 'checkHeadlines', 'ncscQuestionnaire', 'organisationPicture']
    .map(name => read('api/shared/protectedAssets/' + name + '.js')).join('\n');
const fixtures = buildFixtures();
const seed = fixtures.tenants[0];
const saved = seed.assessments.find(item => item.status === 'submitted');
const assessments = createSyntheticTransport({ ...seed, assessments: [saved] }, fixtures.metadata, fixtures);
const score = require('../../api/shared/protectedAssets/checkHeadlines').ncsc(resultModel(saved, fixtures.metadata, seed.model.context.organisationId)).headline;
const styles = [read('app/dashboard.css'), read('app/dashboard.css') + '\n/* next fixture build */'];
const documents = styles.map(css => buildDashboardDocument({ customerLogin: true, customerTransport: 'auto',
    template: read('app/dashboard.html'), loaderSource: read('js/dashboard-loader.js'),
    protectedAppSource: app, protectedStyleSource: css }));
const assetKey = bytes => crypto.createHash('sha256').update(bytes).digest('base64url');
const session = { schemaVersion: 1, authenticated: true, purpose: 'customer', accountType: 'company',
    accountLabel: 'owner@example.invalid', generation: 'a'.repeat(64),
    selectedBindingId: '10000000-0000-4000-8000-000000000001', expiresAt: new Date(Date.now() + 3600000).toISOString() };
const media = { '.css': 'text/css', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const staticFiles = new Set(['style.css', 'home.css', 'board-paper.css', 'images/nofrieslogo.png',
    'images/paper-texture.webp', 'assets/fonts/fraunces-latin-opsz-normal.woff2', 'assets/fonts/fraunces-latin-opsz-italic.woff2']);
const failures = [];
let build, fault, requests, closingWitness;
const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1'), pathname = url.pathname;
    requests.push(pathname);
    function send(status, value, type = 'application/json') {
        res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store',
            'Content-Security-Policy': documents[build].contentSecurityPolicy });
        res.end(type === 'application/json' ? JSON.stringify(value) : value);
    }
    if (req.method !== 'GET') { failures.push(req.method); return send(405, {}); }
    if (pathname === '/dashboard') return send(200, documents[build].html, 'text/html');
    if (pathname === '/api/dashboard/session') {
        if (fault === 'revoked') return send(403, { code: 'dashboard_access_denied' });
        if (closingWitness && requests.filter(p => p === pathname).length === 2) {
            await closingWitness.promise;
        }
        return send(200, session);
    }
    if (pathname === '/api/dashboard/app.js' || pathname === '/api/dashboard/dashboard.css') {
        const script = pathname.endsWith('.js'), bytes = script ? app : styles[build];
        return url.searchParams.get('v') === assetKey(bytes) ? send(200, bytes, script ? 'text/javascript' : 'text/css')
            : send(404, { code: 'dashboard_asset_version_not_found' });
    }
    if (staticFiles.has(pathname.slice(1))) return send(200, fs.readFileSync(path.join(root, pathname)), media[path.extname(pathname)]);
    if (pathname === '/api/dashboard/organisations') return send(200, { schemaVersion: 1,
        bindings: [{ bindingId: session.selectedBindingId, organisationLabel: seed.model.context.displayName }], nextAfterBindingId: null });
    if (req.headers['x-nofries-dashboard-generation'] !== session.generation) {
        failures.push('Missing current generation on ' + pathname); return send(403, { code: 'dashboard_access_denied' });
    }
    if (pathname === '/api/dashboard/bootstrap') return send(200, seed.model);
    if (pathname === '/api/dashboard/modules/cyber_security') return send(200, { schemaVersion: 1, context: seed.model.context,
        generatedAt: seed.model.generatedAt, module: seed.model.modules.find(m => m.key === 'cyber_security'),
        summary: seed.model.summary, services: seed.model.services, admissionGranted: false, providerAccessGranted: false,
        metadata: fixtures.metadata, presentationMode: 'editable', paidFrameworks: [] });
    if (pathname === '/api/dashboard/modules/overview') return send(404, { code: 'dashboard_not_found' });
    if (pathname.startsWith('/api/dashboard/ncsc/assessments')) {
        if (fault === 'interrupted') return send(403, '<h1>Service interrupted</h1>', 'text/html');
        if (fault === 'denied') return send(403, { code: 'ncsc_access_denied' });
        const result = await assessments.fetch(req.url);
        return send(result.status, JSON.parse(await result.text()));
    }
    failures.push(pathname); send(404, {});
});

async function check(browser, origin, width) {
    build = 0; fault = null; requests = [];
    session.generation = 'a'.repeat(64);
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 } });
    await context.route('**/*', route => {
        if (new URL(route.request().url()).origin === origin && route.request().method() === 'GET') return route.continue();
        failures.push('Non-fixture request'); return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', e => failures.push(e.message));
    const state = value => page.locator('body[data-dashboard-state="' + value + '"]').waitFor();
    const savedOverview = async () => {
        await state('ready');
        await page.locator('.overview-check-grid').getByText(score, { exact: true }).first().waitFor();
        assert.ok((await page.locator('#dashboardApp').innerText()).includes(seed.model.context.displayName));
    };
    const compareAndReturn = async nextFault => {
        await page.locator('a[data-module="cyber_security"]:visible').first().click();
        await page.getByRole('heading', { name: 'Choose an assessment' }).waitFor();
        fault = nextFault;
        await page.locator('a[data-module="overview"]:visible').first().click();
    };
    const cleared = async () => {
        assert.equal(await page.locator('#dashboardApp > *, #dashboardChoices > *, #dashboardAccountIdentity').count(), 0);
        assert.equal(await page.locator('#dashboardApp').isVisible(), false);
    };
    const capture = async label => {
        if (process.env.NOFRIES_RETRY_EVIDENCE) await page.screenshot({
            path: path.join(process.env.NOFRIES_RETRY_EVIDENCE, label + '-' + width + '.png') });
    };
    try {
        await page.goto(origin + '/dashboard#overview');
        await savedOverview();
        await compareAndReturn('interrupted');
        await state('unavailable');
        await cleared();
        await capture('interrupted');
        // The server now serves the next build. Its content-addressed style has changed.
        build = 1; fault = null; requests = [];
        session.generation = 'b'.repeat(64);
        closingWitness = Promise.withResolvers();
        let sessionReads = 0;
        await Promise.all([
            page.waitForRequest(req => new URL(req.url()).pathname === '/api/dashboard/session' && ++sessionReads === 2),
            page.getByRole('button', { name: 'Retry', exact: true }).click()
        ]);
        assert.equal(await page.locator('#dashboardApp').isVisible(), false);
        assert.equal(await page.locator('#dashboardApp > *').count(), 0);
        closingWitness.resolve();
        await savedOverview();
        assert.equal(requests[0], '/dashboard');
        assert.equal(requests.filter(p => p.startsWith('/api/'))[0], '/api/dashboard/session');
        assert.ok(requests.lastIndexOf('/api/dashboard/session') < requests.indexOf('/api/dashboard/modules/overview'));
        assert.ok((await page.locator('#dashboardAccountIdentity').innerText()).includes(session.accountLabel));
        assert.equal(requests.filter(p => p === '/api/dashboard/session').length, 2);
        assert.equal(new URL(page.url()).hash, '#overview');
        await capture('recovered');
        await compareAndReturn('denied');
        await state('denied'); await cleared();
        fault = 'revoked'; requests = [];
        await page.getByRole('button', { name: 'Retry', exact: true }).click();
        await state('denied'); await cleared();
        assert.deepEqual(requests, ['/api/dashboard/session']);
    } catch (error) {
        console.error('Fixture state', await page.locator('body').getAttribute('data-dashboard-state'), requests, failures);
        throw error;
    } finally {
        closingWitness?.resolve(); closingWitness = null;
        await context.close();
    }
}
(async () => {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    let browser;
    try {
        browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium', headless: true });
        for (const width of [1280, 390]) await check(browser, 'http://127.0.0.1:' + server.address().port, width);
        assert.deepEqual(failures, []);
        console.log('Overview recovery and confirmed denial passed at 1280 and 390 px.');
    } finally {
        await browser?.close(); await new Promise(resolve => server.close(resolve));
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
