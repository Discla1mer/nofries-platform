'use strict';
// Replays the first-use CTA, real shell and question renderer with in-memory v2 answers.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { chromium } = require('playwright');
const { buildFixtures, createSyntheticTransport } = require('../build-ncsc-questionnaire-preview');
const { createNcscQuestionnaireMetadataV2 } = require('../../api/shared/ncscQuestionnaireMetadata');
const root = path.resolve(__dirname, '../..');
async function run() {
    const fixtures = buildFixtures(), tenant = { ...fixtures.tenants[0], assessments: [] };
    const metadata = fixtures.metadata, v2 = createNcscQuestionnaireMetadataV2();
    const files = ['dashboardRegistry', 'dashboardShell', 'ncscAssessmentClient', 'ncscQuestionnaire', 'organisationPicture'];
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium', headless: true });
    try {
        for (const width of [375, 390, 1280]) for (const keyboard of [false, true]) {
            const phone = width < 500;
            const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 800 }, hasTouch: phone });
            const page = await context.newPage();
            await page.route('**/*', route => {
                const pathname = new URL(route.request().url()).pathname;
                if (route.request().method() === 'GET' && pathname === '/dashboard') return route.fulfill({
                    contentType: 'text/html', body: '<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body data-dashboard-gateway="true" data-dashboard-state="ready"><div id="dashboardApp"></div></body></html>'
                });
                if (pathname.startsWith('/images/') && !pathname.includes('..') && fs.existsSync(path.join(root, pathname))) {
                    return route.fulfill({ path: path.join(root, pathname) });
                }
                return route.abort();
            });
            await page.goto('http://127.0.0.1/dashboard');
            await page.addStyleTag({ path: path.join(root, 'app/dashboard.css') });
            for (const file of files) await page.addScriptTag({ path: path.join(root, 'api/shared/protectedAssets', file + '.js') });
            await page.addScriptTag({ content: 'window.makeFixtureTransport = ' + createSyntheticTransport.toString() });
            await page.evaluate(({ tenant, metadata, v2, now, digests }) => {
                const transport = window.makeFixtureTransport(tenant, v2, { now, digests });
                const client = NoFriesNcscAssessmentClient.createClient({ metadata, profileMetadata: [v2], fetch: transport.fetch });
                const shared = { metadata, profileMetadata: [v2], client, organisationId: tenant.model.context.organisationId };
                NoFriesDashboard.mount(document.getElementById('dashboardApp'), tenant.model, { window, initialRoute: 'overview', generation: 1,
                    mountPicture: (root, host) => NoFriesOrganisationPicture.mount(root, { ...shared, ...host }),
                    mountCyber: (root, host) => NoFriesNcscQuestionnaire.mount(root, { ...shared, ...host, window, presentationMode: 'editable' })
                });
            }, { tenant, metadata, v2, now: fixtures.now, digests: fixtures.digests });
            const activate = async name => {
                const button = page.getByRole('button', { name, exact: true });
                if (keyboard) { await button.focus(); await button.press('Enter'); }
                else if (phone) await button.tap();
                else await button.click();
            };
            const visible = async selector => assert.ok(await page.locator(selector).evaluate(el => {
                const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                return r.top >= 0 && r.bottom <= innerHeight && el.contains(hit);
            }), selector + ' is visible and unobscured at ' + width);
            const shot = async step => {
                if (keyboard || !process.env.NOFRIES_STEP_ENTRY_SCREENSHOTS) return;
                const out = path.resolve(process.env.NOFRIES_STEP_ENTRY_SCREENSHOTS); fs.mkdirSync(out, { recursive: true });
                await page.screenshot({ path: path.join(out, step + '-' + width + '.png') });
            };
            await activate('Start your cyber check');
            await page.waitForFunction(() => document.activeElement.id === 'ncsc-scope-headcount');
            await visible('#ncsc-title'); await visible('#ncsc-scope-headcount'); await visible('#ncsc-scope-sites');
            await shot('scope');
            await page.locator('#ncsc-scope').fill('Fictional test organisation, all staff and company devices.');
            await activate('Create assessment');
            await page.waitForFunction(() => document.activeElement.id === 'ncsc-question-text');
            await visible('#ncsc-question-text'); await visible('.ncsc-option:first-of-type input');
            assert.match(await page.locator('.ncsc-focus-header').innerText(), /16/);
            await shot('question');
            await context.close();
        }
        console.log('Passed: first-use scope and question focus, at 375, 390 and 1280px, pointer and keyboard.');
    } finally { await browser.close(); }
}
if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
