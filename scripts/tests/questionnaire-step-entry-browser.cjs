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
    const files = ['dashboardRegistry', 'dashboardShell', 'ncscAssessmentClient', 'checkHeadlines', 'ncscQuestionnaire', 'organisationPicture'];
    const documentHtml = fs.readFileSync(path.join(root, 'app/dashboard.html'), 'utf8')
        .replace('<body data-page="operator-dashboard">', '<body data-page="operator-dashboard" data-dashboard-gateway="true" data-dashboard-state="ready">')
        .replace('id="dashboardApp" hidden', 'id="dashboardApp"')
        .replace('id="dashboardStatusPanel"', 'id="dashboardStatusPanel" hidden');
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium', headless: true });
    try {
        for (const [width, height] of [[375, 660], [375, 812], [390, 844], [768, 1024], [1280, 800], [1440, 900]]) for (const keyboard of [false, true]) {
            const phone = width < 500;
            const context = await browser.newContext({ viewport: { width, height }, hasTouch: phone });
            const page = await context.newPage();
            await page.route('**/*', route => {
                const pathname = new URL(route.request().url()).pathname;
                if (route.request().method() === 'GET' && pathname === '/dashboard') return route.fulfill({
                    contentType: 'text/html', body: documentHtml
                });
                const asset = pathname.startsWith('/images/') || pathname.startsWith('/assets/fonts/') ||
                    ['/style.css', '/home.css', '/board-paper.css'].includes(pathname);
                if (asset && !pathname.includes('..') && fs.existsSync(path.join(root, pathname))) {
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
            if (phone) {
                const extra = page.locator('details.ncsc-scope-more');
                const toggle = extra.locator('summary');
                const phoneChoice = page.getByRole('button', { name: 'Company phones', exact: true });
                assert.equal(await extra.getAttribute('open'), null);
                assert.equal(await phoneChoice.isVisible(), false);
                await visible('#ncsc-scope-meter');
                await visible('.ncsc-scope-actions .dashboard-button');
                const toggleChoices = () => keyboard ? toggle.press('Enter') : toggle.tap();
                await toggleChoices();
                assert.equal(await phoneChoice.isVisible(), true);
                await activate('Company phones');
                await visible('.ncsc-scope-actions .dashboard-button');
                await toggleChoices();
                assert.equal(await phoneChoice.isVisible(), false);
                assert.match(await page.locator('#ncsc-scope').inputValue(), /company phones/);
            } else {
                assert.equal(await page.getByRole('button', { name: 'Company phones', exact: true }).isVisible(), true);
            }
            await shot('scope');
            await page.locator('#ncsc-scope').fill('Fictional test organisation, all staff and company devices.');
            await activate('Create assessment');
            await page.waitForFunction(() => document.activeElement.id === 'ncsc-question-text');
            if (width === 1440) {
                const navigation = await page.locator('.ncsc-focus-header').boundingBox();
                const answers = await page.locator('.ncsc-question-column').boundingBox();
                const help = await page.locator('.ncsc-focus-help').boundingBox();
                assert.ok(navigation.x + navigation.width <= answers.x && answers.x + answers.width <= help.x);
                assert.ok(Math.abs(navigation.y - answers.y) < 2 && Math.abs(answers.y - help.y) < 2);
            }
            await visible('#ncsc-question-text'); await visible('.ncsc-option:first-of-type input');
            assert.match(await page.locator('.ncsc-focus-header').innerText(), /16/);
            if (width === 390) {
                await visible('.ncsc-option:last-child');
                await visible('.ncsc-navigation-actions > button:nth-child(2)');
            }
            await shot('question');
            const next = page.getByRole('button', { name: 'Next question', exact: true });
            const firstNext = await next.boundingBox();
            const options = page.locator('.ncsc-option');
            for (let index = 0; index < v2.questions.length; index++) {
                const question = index + 1;
                assert.equal(await page.locator('.ncsc-focus-help details[open]').count(), 0);
                await visible('.ncsc-focus-progress');
                await visible('#ncsc-question-text');
                await visible('.ncsc-option:nth-child(2)');
                if (!phone) {
                    await visible('.ncsc-option:last-child');
                    if (question < v2.questions.length) {
                        assert.deepEqual(await next.boundingBox(), firstNext, 'Next stays in place on question ' + question);
                        await visible('.ncsc-navigation-actions > button:nth-child(2)');
                    }
                }
                if ([1, 4, 15].includes(question)) {
                    await shot('q' + question + '-' + height);
                    if (keyboard) {
                        await page.keyboard.press('Tab');
                        assert.equal(await options.first().locator('input').evaluate(el => el === document.activeElement), true);
                        await page.keyboard.press('ArrowDown');
                        assert.equal(await options.nth(1).locator('input').isChecked(), true);
                        await visible(':focus');
                        const stopsToNext = question === 1 ? 2 : 3;
                        for (let tab = 0; tab < stopsToNext; tab++) {
                            await page.keyboard.press('Tab');
                            await visible(':focus');
                        }
                        assert.equal(await next.evaluate(el => el === document.activeElement), true);
                    } else if (!phone) {
                        const summary = page.locator('.ncsc-question-help > summary');
                        await summary.click();
                        await visible('.ncsc-navigation-actions > button:nth-child(2)');
                        await summary.click();
                    }
                }
                if (!keyboard) {
                    const radio = options.nth(question === 6 ? 2 : 0).locator('input');
                    if (phone) await radio.tap();
                    else await radio.click();
                    assert.equal(await radio.isChecked(), true);
                    await visible(':focus');
                }
                if (question < v2.questions.length) await activate('Next question');
            }
            assert.equal(await next.isVisible(), false);
            await activate('Review and submit');
            await page.locator('.ncsc-review').waitFor();
            if (width === 390 && !keyboard) {
                assert.equal(await page.locator('.ncsc-review-question').count(), 16);
                assert.ok(await page.evaluate(() => document.documentElement.scrollHeight < 3000));
                await visible('#ncsc-review-submit');
                const edit = page.getByRole('button', { name: 'Edit question 13', exact: true });
                await edit.press('Enter');
                const examples = page.locator('.ncsc-focus-help details').filter({ has: page.getByText('See examples', { exact: true }) }).first();
                await examples.locator(':scope > summary').press('Enter');
                assert.match(await examples.innerText(), /call|phone/i);
                await page.getByRole('button', { name: 'Return to review' }).press('Enter');
                assert.equal(await edit.evaluate(el => el === document.activeElement), true);
                await page.locator('#ncsc-review-submit').press('Enter');
                await page.getByRole('dialog').waitFor();
                await page.keyboard.press('Escape');
                assert.equal(await page.getByRole('dialog').count(), 0);
            }
            await context.close();
        }
        console.log('Passed first-use scope and all 16 questions at six viewports, using pointer and keyboard.');
    } finally { await browser.close(); }
}
if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
