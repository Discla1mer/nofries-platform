'use strict';

// Optional Chromium check using an existing Playwright/browser installation.
// CHROMIUM_EXECUTABLE_PATH=/path/to/chromium node scripts/tests/question-answer-footer-browser.cjs
// NOFRIES_USABILITY_SCREENSHOTS optionally saves synthetic review images.
// Serves the dashboard document and questionnaire with a synthetic session and in-memory records.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');
const { buildDashboardDocument } = require('../../lib/dashboardDocument');
const { buildFixtures, createSyntheticTransport } = require('../build-ncsc-questionnaire-preview');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file));
const fixtures = buildFixtures(), seed = fixtures.tenants[0], model = seed.model;
const transport = createSyntheticTransport(seed, fixtures.metadata, fixtures);
const bindingId = '10000000-0000-4000-8000-000000000001';
const bundle = ['dashboardRegistry', 'dashboardShell', 'ncscAssessmentClient', 'ncscQuestionnaire',
    'assessmentExplanation', 'organisationPicture'].map(name => read('api/shared/protectedAssets/' + name + '.js')).join('\n');
const css = read('app/dashboard.css').toString();
const document = buildDashboardDocument({ customerLogin: true, customerTransport: 'auto', template: read('app/dashboard.html').toString(),
    loaderSource: read('js/dashboard-loader.js').toString(), protectedAppSource: bundle, protectedStyleSource: css });
const imageDirectory = process.env.NOFRIES_USABILITY_SCREENSHOTS;
const unexpected = [], results = [];
const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    let body, type = 'application/json';
    if (request.method !== 'GET') { unexpected.push(request.method); response.writeHead(405); return response.end(); }
    if (url.pathname === '/dashboard') {
        body = document.html; type = 'text/html'; response.setHeader('Content-Security-Policy', document.contentSecurityPolicy);
    } else if (url.pathname === '/api/dashboard/app.js') { body = bundle; type = 'text/javascript'; }
    else if (url.pathname === '/api/dashboard/dashboard.css') { body = css; type = 'text/css'; }
    else if (url.pathname === '/api/dashboard/session') body = { schemaVersion: 1, authenticated: true,
        purpose: 'customer', accountType: 'company', generation: 'a'.repeat(64), selectedBindingId: bindingId,
        expiresAt: new Date(Date.now() + 3600000).toISOString() };
    else if (url.pathname === '/api/dashboard/organisations') body = { schemaVersion: 1,
        bindings: [{ bindingId, organisationLabel: 'Synthetic footer organisation' }], nextAfterBindingId: null };
    else if (url.pathname === '/api/dashboard/bootstrap') body = model;
    else if (url.pathname === '/api/dashboard/modules/cyber_security') body = { schemaVersion: 1, context: model.context,
        generatedAt: model.generatedAt, module: model.modules.find(row => row.key === 'cyber_security'),
        summary: { state: 'empty', attention: [], metrics: [] }, services: [], admissionGranted: false,
        providerAccessGranted: false, metadata: fixtures.metadata, presentationMode: 'editable' };
    else if (url.pathname.startsWith('/api/dashboard/ncsc/assessments')) {
        const reply = await transport.fetch(request.url, { method: 'GET' });
        response.writeHead(reply.status, { 'Content-Type': type }); return response.end(await reply.text());
    } else if (['/board-paper.css', '/style.css', '/home.css', '/favicon.svg', '/images/nofrieslogo.png',
        '/images/paper-texture.webp', '/images/nofries-mark-large.webp',
        '/assets/fonts/fraunces-latin-opsz-normal.woff2', '/assets/fonts/fraunces-latin-opsz-italic.woff2'].includes(url.pathname)) {
        body = read(url.pathname.slice(1));
        type = { '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp',
            '.woff2': 'font/woff2' }[path.extname(url.pathname)];
    } else { unexpected.push(request.url); response.writeHead(404); return response.end(); }
    response.writeHead(200, { 'Content-Type': type });
    response.end(type === 'application/json' ? JSON.stringify(body) : body);
});
async function checkAnswerFooter(browser, origin, width) {
    const page = await browser.newPage({ viewport: { width, height: width === 1280 ? 768 : 844 },
        hasTouch: width < 500, reducedMotion: 'reduce' });
    try {
        await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
        await page.goto(origin + '/dashboard#cyber-security');
        await page.locator('.ncsc-assessment-list li button').first().click();
        await page.getByRole('button', { name: 'Previous question', exact: true }).waitFor();
        const previous = page.getByRole('button', { name: 'Previous question', exact: true });
        while (await previous.isEnabled()) await previous.click();
        const count = fixtures.metadata.questions.length;
        assert.ok(count > 0);
        const nav = page.locator('.ncsc-question-navigation');
        let checked = 0;
        for (let question = 0; question < count; question++) {
            if (question) await nav.getByRole('button', { name: 'Next question', exact: true }).click();
            const last = page.locator('.ncsc-question .ncsc-option').last();
            const edgeGap = await last.evaluate(label => {
                label.scrollIntoView({ block: 'end', behavior: 'instant' });
                return document.querySelector('.ncsc-question-navigation').getBoundingClientRect().top -
                    label.getBoundingClientRect().bottom;
            });
            assert.ok(edgeGap > 0, width + 'px question ' + (question + 1) + ': footer overlaps last answer');
            const options = page.locator('.ncsc-question .ncsc-option');
            assert.ok(await options.count() > 0);
            for (const option of await options.all()) {
                const geometry = await option.evaluate(label => {
                    label.scrollIntoView({ block: 'center', behavior: 'instant' });
                    const box = label.getBoundingClientRect();
                    const footer = document.querySelector('.ncsc-question-navigation').getBoundingClientRect();
                    const hittable = [box.left + 8, box.right - 8].every(x =>
                        [box.top + 8, box.bottom - 8].every(y => label.contains(document.elementFromPoint(x, y))));
                    return { gap: footer.top - box.bottom, hittable };
                });
                assert.ok(geometry.gap > 0, width + 'px question ' + (question + 1) + ': footer overlaps answer');
                assert.ok(geometry.hittable, width + 'px question ' + (question + 1) + ': obscured answer');
                checked++;
            }
        }
        const review = nav.getByRole('button', { name: 'Review and submit', exact: true });
        assert.ok(await review.isVisible());
        if (imageDirectory) {
            fs.mkdirSync(imageDirectory, { recursive: true });
            await nav.evaluate(node => {
                node.scrollIntoView({ block: 'end', behavior: 'instant' });
                window.scrollBy({ top: 64, behavior: 'instant' });
            });
            await page.screenshot({ path: path.join(imageDirectory, 'question-footer-' + width + '.png') });
        }
        if (width < 500) await review.tap();
        else await review.click();
        await page.locator('.ncsc-review').waitFor();
        results.push({ width, questions: count, clearAnswers: checked, reviewOpened: true });
    } finally {
        await page.close();
    }
}

(async () => {
    let browser;
    try {
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const origin = 'http://127.0.0.1:' + server.address().port;
        browser = await chromium.launch({ headless: true,
            executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
        for (const width of [390, 375, 1280]) await checkAnswerFooter(browser, origin, width);
        assert.deepEqual(unexpected, []);
        console.log(JSON.stringify(results));
    } finally {
        if (browser) await browser.close();
        server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
