'use strict';

// Real Chromium, production renderer/CSS and the existing synthetic saved result.
// Run with installed Playwright/Chromium; artifacts stay outside runtime packages.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');
const { buildFixtures, createSyntheticTransport } = require('../build-ncsc-questionnaire-preview');
const { buildDashboardDocument } = require('../../lib/dashboardDocument');
const { protectedDashboardApplication } = require('../../api/shared/protectedDashboardApplication');
const { buildQuestionnaireAnswerPack } = require('../../api/shared/reporting/questionnaireAnswerPack');

const { allResponses } = require('../../test/fixtures/ncscAssessmentFixture');

async function checkSharedDetails(browser, origin, artifacts) {
    for (const [width, campaign, account] of [[375, 'board', 'company'], [390, 'insurance', 'company'],
        [1280, 'board', 'company'], [1440, 'board', 'company'], [390, 'board', 'advisor'], [1280, 'insurance', 'historical']]) {
        const context = await browser.newContext({ viewport: { width, height: width === 1280 ? 800 : 844 } });
        let saved = false, writes = 0, reads = 0, refuseRead = false;
        const page = await context.newPage();
        await page.addInitScript(tag => sessionStorage.setItem('nofries-enquiry-campaign', 'meta/paid/' + tag), campaign);
        await page.route('**/*', async route => {
            const url = new URL(route.request().url());
            assert.equal(url.origin, origin);
            if (url.pathname === '/api/dashboard/representative-details') {
                if (route.request().method() === 'POST') {
                    writes++;
                    assert.deepEqual(route.request().postDataJSON(), { name: 'Synthetic Person', role: 'Fixture role', address: 'Fixture address' });
                    saved = true;
                } else { reads++; if (refuseRead) { refuseRead = false; return route.fulfill({ status: 503 }); } }
                return route.fulfill({ json: { schemaVersion: 1, status: saved ? 'ready' : 'details_required' } });
            }
            assert.equal(route.request().method(), 'GET');
            if (account === 'historical' && url.pathname === '/api/dashboard/session' ||
                account === 'advisor' && url.pathname === '/api/dashboard/bootstrap') {
                const response = await route.fetch(), json = await response.json();
                if (account === 'historical') delete json.questionnaireExportGateAvailable;
                else json.audience = 'Scoped advisor';
                return route.fulfill({ response, json });
            }
            return route.continue();
        });
        try {
            await page.goto(origin + '/dashboard#cyber-security');
            await page.getByRole('button', { name: 'Load more assessments', exact: true }).click();
            await page.getByRole('button', { name: 'View results', exact: true }).click();
            const scorecard = page.locator('.ncsc-scorecard'), detail = page.locator('.ncsc-result-detail');
            const left = await scorecard.boundingBox(), right = await detail.boundingBox();
            if (width >= 1220) {
                assert.ok(left.x + left.width <= right.x + 1, 'the scorecard and reports have separate columns');
                await scorecard.evaluate(el => window.scrollBy(0, el.getBoundingClientRect().top + 180));
                assert.ok(Math.abs((await scorecard.boundingBox()).y - 16) < 2, 'summary stays in view');
            } else assert.ok(left.y + left.height <= right.y + 1, 'read the scorecard before reports on phones');
            const button = name => page.getByRole('button', { name, exact: true });
            // #1551: secondary results sit in closed drop-downs; the board summary comes first and holds the details prompt.
            const openFold = async selector => {
                await page.locator(selector).waitFor({ state: 'attached' });
                const fold = page.locator('details.ncsc-results-fold').filter({ has: page.locator(selector) });
                if (await fold.count() && !await fold.evaluate(el => el.open)) await fold.locator('summary').click();
            };
            const openAnswerPack = () => openFold('.ncsc-questionnaire-answers');
            await openFold('.ncsc-board-next-step');
            const prompt = button('Add your details to share reports');
            if (account === 'company') {
                await prompt.waitFor();
                assert.equal(await prompt.count(), 1);
                const section = '.ncsc-board-next-step';
                assert.equal(await page.locator(section).getByRole('button', { name: 'Add your details to share reports' }).count(), 1);
                assert.equal(await page.locator('.picture-ranked-gaps .dashboard-details-gate').count(), 0);
                assert.equal(await button('Copy board summary').count() + await button('Copy all').count(), 0);
                await page.locator(section + ' h3').first().evaluate(el => el.scrollIntoView({ block: 'start' }));
                await page.evaluate(() => document.fonts.ready);
                assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
                await page.screenshot({ path: path.join(artifacts, 'details-' + width + '.png') });
                await prompt.click();
                await page.getByLabel('Your name', { exact: true }).fill('Discard on leaving');
                await button('Back to assessments').click();
                const more = button('Load more assessments');
                await more.or(button('View results')).first().waitFor();
                if (await more.isVisible()) await more.click();
                await button('View results').click();
                await openFold('.ncsc-board-next-step');
                await prompt.click();
                assert.equal(await page.getByLabel('Your name', { exact: true }).inputValue(), '');
                await page.getByLabel('Your name', { exact: true }).fill('Synthetic Person');
                await page.getByLabel('Your role', { exact: true }).fill('Fixture role');
                await page.getByLabel('Business address', { exact: true }).fill('Fixture address');
                const before = reads;
                refuseRead = width === 375;
                await button('Save details and continue').click();
                if (width === 375) {
                    await page.getByText('Your details could not be confirmed.', { exact: false }).waitFor();
                    assert.equal(await button('Copy board summary').count() + await button('Copy all').count(), 0);
                    await button('Cancel').click();
                }
                await openAnswerPack();
                await button('Copy all').waitFor();
                assert.equal(writes, 1); assert.ok(reads >= before + (width === 375 ? 4 : 2));
            }
            await openAnswerPack();
            for (const name of ['Copy board summary', 'Print board summary', 'Copy all', 'Print answers']) await button(name).waitFor();
            await page.getByRole('link', { name: 'Download CSV' }).waitFor();
            assert.equal(await prompt.count(), 0);
            if (account !== 'company') assert.equal(writes + reads, 0);
            else {
                await page.locator('.ncsc-questionnaire-answers h3').first().evaluate(el => el.scrollIntoView({ block: 'start' }));
                await page.screenshot({ path: path.join(artifacts, 'exports-' + width + '.png') });
            }
            if (account === 'company') {
                saved = false;
                await page.goto(origin + '/dashboard#overview');
                await prompt.waitFor();
                const next = page.locator('.picture-next-steps');
                assert.equal(await next.locator('.dashboard-button:not(.dashboard-button-secondary)').count(), 1);
                await next.getByRole('button', { name: 'Get your board or insurer summary' }).click();
                assert.ok(await prompt.evaluate(el => el === document.activeElement));
                await prompt.click();
                await page.getByLabel('Your name', { exact: true }).fill('Synthetic Person');
                await page.getByLabel('Your role', { exact: true }).fill('Fixture role');
                await page.getByLabel('Business address', { exact: true }).fill('Fixture address');
                await button('Save details and continue').click();
                await button('Copy board summary').waitFor();
                await button('Ask No Fries to contact me').waitFor();
                assert.equal(await prompt.count(), 0);
                assert.equal(await next.locator('.dashboard-button:not(.dashboard-button-secondary):visible').count(), 1);
            }
            console.log('Shared details checked', width, campaign, account);
        } finally { await context.close(); }
    }
}

async function main() {
    const artifacts = process.env.NOFRIES_ANSWER_ARTIFACTS || '/tmp/nofries-questionnaire-answers';
    fs.mkdirSync(artifacts, { recursive: true });
    const submitted = allResponses('no');
    submitted.find(row => row.itemId === 'NF-NCSC-MCSS-MF-01-Q1').optionId = 'yes';
    submitted.find(row => row.itemId === 'NF-NCSC-MCSS-LP-01-Q1').optionId = 'partial';
    submitted.find(row => row.itemId === 'NF-NCSC-CC-SV-01-Q1').optionId = 'yes';
    const fixture = buildFixtures(submitted), tenant = fixture.tenants[0], model = tenant.model;
    const transport = createSyntheticTransport(tenant, fixture.metadata, fixture);
    const pack = buildQuestionnaireAnswerPack(tenant.assessments.find(row => row.status === 'submitted'));
    const read = file => fs.readFileSync(path.join(__dirname, '../..', file));
    const app = protectedDashboardApplication(), css = read('app/dashboard.css').toString();
    const dashboard = buildDashboardDocument({ template: read('app/dashboard.html').toString(), customerLogin: true,
        loaderSource: read('js/dashboard-loader.js').toString(), protectedAppSource: app, protectedStyleSource: css });
    const binding = '10000000-0000-4000-8000-000000000001', requests = [], errors = [], missing = [];
    const server = http.createServer(async (req, res) => {
        const url = new URL(req.url, 'http://localhost'), route = url.pathname;
        requests.push([req.method, route]); let body, type = 'application/json';
        if (req.method !== 'GET') res.statusCode = 405;
        else if (route === '/dashboard') { body = dashboard.html; type = 'text/html'; res.setHeader('Content-Security-Policy', dashboard.contentSecurityPolicy); }
        else if (route === '/api/dashboard/app.js') { body = app; type = 'text/javascript'; }
        else if (route === '/api/dashboard/dashboard.css') { body = css; type = 'text/css'; }
        else if (route === '/api/dashboard/session') body = { schemaVersion: 1, authenticated: true, purpose: 'customer',
            accountType: 'company', generation: 'a'.repeat(64), selectedBindingId: binding, representativeDetailsAvailable: true,
            questionnaireExportGateAvailable: true, contactRequestsAvailable: true, expiresAt: new Date(Date.now() + 3600000).toISOString() };
        else if (route === '/api/dashboard/representative-details') body = { schemaVersion: 1, status: 'ready' };
        else if (route === '/api/dashboard/organisations') body = { schemaVersion: 1,
            bindings: [{ bindingId: binding, organisationLabel: 'Synthetic organisation' }], nextAfterBindingId: null };
        else if (route === '/api/dashboard/bootstrap') body = model;
        else if (route === '/api/dashboard/modules/overview' && url.searchParams.get('view') === 'first-paint') {
            const assessment = tenant.assessments.find(row => row.status === 'submitted');
            const onlySubmitted = createSyntheticTransport({ ...tenant, assessments: [assessment] }, fixture.metadata, fixture);
            const page = JSON.parse(await (await onlySubmitted.fetch('/api/dashboard/ncsc/assessments?limit=50')).text());
            body = { page, detail: { schemaVersion: 1, assessment }, actions: null };
        }
        else if (route.startsWith('/api/dashboard/modules/')) body = { schemaVersion: 1, context: model.context, generatedAt: model.generatedAt,
            module: model.modules.find(row => row.key === route.split('/').pop()), summary: model.summary, services: model.services,
            admissionGranted: false, providerAccessGranted: false, metadata: fixture.metadata, presentationMode: 'editable' };
        else if (route.startsWith('/api/dashboard/ncsc/assessments')) {
            const result = await transport.fetch(req.url); res.statusCode = result.status; body = JSON.parse(await result.text());
        } else if (route === '/api/enquiry') body = { available: true };
        else if (/^\/(?:style\.css|home\.css|board-paper\.css|images\/illustrations\/overview-empty\.webp|favicon\.svg|images\/[\w.-]+|assets\/fonts\/[\w.-]+)$/.test(route)) {
            type = route.endsWith('.css') ? 'text/css' : route.endsWith('.woff2') ? 'font/woff2' : 'image/' + path.extname(route).slice(1);
            body = read(route);
        } else { res.statusCode = 404; missing.push(route); }
        res.setHeader('Content-Type', type); res.end(type === 'application/json' ? JSON.stringify(body) : body);
    });
    let browser;
    try {
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const origin = `http://127.0.0.1:${server.address().port}`;
        browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
        await checkSharedDetails(browser, origin, artifacts);
        const context = await browser.newContext({ viewport: { width: 375, height: 812 }, permissions: ['clipboard-read', 'clipboard-write'] });
        await context.route('**/*', route => {
            assert.equal(new URL(route.request().url()).origin, origin);
            assert.equal(route.request().method(), 'GET'); return route.continue();
        });
        const page = await context.newPage(); page.setDefaultTimeout(15000);
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(() => {
            window.answerCspErrors = [];
            document.addEventListener('securitypolicyviolation', event => window.answerCspErrors.push(event.effectiveDirective));
        });
        await page.goto(origin + '/dashboard#cyber-security');
        await page.getByRole('button', { name: 'Load more assessments', exact: true }).click();
        await page.getByRole('button', { name: 'View results', exact: true }).click();
        await page.getByRole('button', { name: 'Insurer answers', exact: true }).click();
        const section = page.locator('.ncsc-questionnaire-answers'); await section.waitFor();
        assert.equal(await section.count(), 1);
        assert.deepEqual(await section.locator('li h4').allTextContents(), pack.items.map(item => item.question));
        assert.deepEqual(await section.locator('li > p:first-of-type').allTextContents(), pack.items.map(item => item.answer));
        assert.equal(await section.locator('li a').count(), pack.items.filter(item => item.followUp).length);
        const input = section.getByLabel('Answers to copy'), expected = await input.inputValue();
        assert.equal(await input.isVisible(), false);
        for (const width of [375, 390, 1280]) {
            await page.setViewportSize({ width, height: width === 1280 ? 800 : 844 });
            await section.locator('h3').evaluate(title => title.scrollIntoView({ block: 'start' }));
            await page.evaluate(() => document.fonts.ready);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
            for (const control of await section.locator('.picture-toolbar > *').all()) {
                const box = await control.boundingBox();
                assert.ok(box.height < 65 && box.x >= 0 && box.x + box.width <= width, 'Readable export control at ' + width);
            }
            await page.screenshot({ path: path.join(artifacts, 'viewport-' + width + '.png') });
        }
        const before = requests.length;
        const mapped = section.locator('[data-answer-id="backups"] a');
        await mapped.click();
        assert.equal(await page.evaluate(() => document.activeElement.id), 'ncsc-improvement-NF-NCSC-MCSS-DR-01-Q1');
        assert.equal(await page.locator('#ncsc-improvement-NF-NCSC-MCSS-DR-01-Q1').isVisible(), true);
        // Questions the check never asked (such as EDR) are left out of the list.
        assert.equal(await section.locator('[data-answer-id="endpoint"]').count(), 0);
        const downloadPromise = page.waitForEvent('download');
        await section.getByRole('link', { name: 'Download CSV' }).click();
        const download = await downloadPromise;
        assert.equal(download.suggestedFilename(), 'questionnaire-answers.csv');
        const downloaded = fs.readFileSync(await download.path(), 'utf8').split('\r\n');
        const quote = value => '"' + value.replaceAll('"', '""') + '"';
        assert.deepEqual(downloaded.slice(1), pack.items.map(row => [row.question, row.answer, row.followUp || ''].map(quote).join(',')));
        await section.getByRole('button', { name: 'Copy all', exact: true }).click();
        await section.getByRole('status').filter({ hasText: 'Summary copied.' }).waitFor();
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), expected);
        for (const item of pack.items) assert.ok(expected.includes(item.question + '\n' + item.answer));
        await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error('Synthetic clipboard denial')); });
        await section.getByRole('button', { name: 'Copy all', exact: true }).click();
        await section.getByRole('status').filter({ hasText: 'Summary selected.' }).waitFor();
        assert.equal(await input.evaluate(el => document.activeElement === el && el.selectionStart === 0 && el.selectionEnd === el.value.length), true);
        await page.evaluate(() => {
            window.answerPrints = 0; window.answerBeforePrint = 0;
            addEventListener('beforeprint', () => { window.answerBeforePrint++; });
            const original = window.print.bind(window); window.print = () => { window.answerPrints++; original(); };
        });
        await section.getByRole('button', { name: 'Print answers', exact: true }).click();
        assert.equal(await page.evaluate(() => window.answerPrints), 1);
        assert.ok(await page.evaluate(() => window.answerBeforePrint > 0));
        await page.emulateMedia({ media: 'print' });
        assert.equal(await section.locator('.ncsc-questionnaire-answer-controls').isVisible(), false);
        assert.equal(await section.locator('footer').isVisible(), true);
        const pdf = path.join(artifacts, 'results-print.pdf');
        await page.pdf({ path: pdf, format: 'A4', printBackground: true, margin: { top: '12mm', right: '12mm', bottom: '12mm', left: '12mm' } });
        const pages = execFileSync('pdftotext', ['-layout', pdf, '-'], { encoding: 'utf8' }).split('\f');
        const first = pages.findIndex(text => text.includes('Answers for your insurer or customer questionnaire'));
        assert.ok(first >= 0); let last = first;
        while (last < pages.length && !pages[last].includes('No NCSC endorsement')) last++;
        assert.ok(last < pages.length, 'Printed footer is present');
        const printed = pages.slice(first, last + 1).join(' ').replace(/-\s*\n\s*/g, '-').replace(/\s+/g, ' ');
        for (const question of await section.locator('h4').allTextContents()) assert.ok(printed.includes(question), question);
        for (const item of pack.items) assert.ok(printed.includes(item.answer), item.id);
        assert.equal(requests.length, before);
        assert.ok(requests.every(([method]) => method === 'GET'));
        assert.deepEqual(missing, []); assert.deepEqual(errors, []); assert.deepEqual(await page.evaluate(() => window.answerCspErrors), []);
        console.log(JSON.stringify({ questions: pack.items.length, csvRows: downloaded.length - 1, widths: [375, 390, 1280],
            clipboard: 'copied and selected on denial', nativePrint: true, writes: 0, browser: browser.version(), artifacts }));
    } finally {
        if (browser) await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
