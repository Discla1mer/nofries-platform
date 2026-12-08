'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { buildFixtures, createSyntheticTransport } = require('../build-ncsc-questionnaire-preview');
async function run() {
    const fixtures = structuredClone(buildFixtures());
    const tenant = fixtures.tenants[0], draft = tenant.assessments[1];
    draft.responses.pop();
    draft.progress.unknown--; draft.progress.answered--; draft.progress.missing++;
    tenant.assessments = [draft];
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium' });
    try {
        for (const width of [375, 390, 1280]) {
            const page = await browser.newPage({ viewport: { width, height: 900 } });
            await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body:
                '<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fictional assessment</title><body class="nofries-dashboard"><main></main></body></html>' }));
            await page.goto('http://127.0.0.1/fixture');
            await page.addStyleTag({ path: 'app/dashboard.css' });
            for (const name of ['ncscAssessmentClient', 'checkHeadlines', 'ncscQuestionnaire']) {
                await page.addScriptTag({ path: 'api/shared/protectedAssets/' + name + '.js' });
            }
            await page.addScriptTag({ content: createSyntheticTransport.toString() });
            await page.evaluate(seed => {
                const tenant = seed.tenants[0], draft = tenant.assessments[0], root = document.querySelector('main');
                const transport = createSyntheticTransport(tenant, seed.metadata, seed);
                const client = NoFriesNcscAssessmentClient.createClient({ metadata: seed.metadata, fetch: transport.fetch });
                window.opens = 0;
                NoFriesNcscQuestionnaire.mount(root, { window, metadata: seed.metadata, client: { ...client,
                    live: async () => ({ current: null, draft: { assessmentId: draft.assessmentId, revision: draft.revision + 1 } }) },
                    initialAssessmentId: draft.assessmentId, organisationId: tenant.model.context.organisationId,
                    presentationMode: 'editable', firstSeal: { current: () => true, openOverview: () => { window.opens++; } } });
            }, fixtures);
            const choice = page.locator('.ncsc-answer input[value="yes"]');
            await choice.focus();
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            if (process.env.NOFRIES_FIRST_SEAL_SCREENSHOTS) await choice.locator('xpath=ancestor::fieldset[1]').screenshot({
                path: path.join(process.env.NOFRIES_FIRST_SEAL_SCREENSHOTS, 'last-question-' + width + '.png') });
            await choice.press('Space');
            // #1167: the last answer never submits; Review and submit is the way on.
            const review = page.locator('#ncsc-navigation-review');
            await review.waitFor();
            await page.waitForTimeout(1500);
            assert.equal(await page.evaluate(() => window.opens), 0);
            await review.click();
            await page.locator('#ncsc-review-submit').click();
            await page.locator('.ncsc-submit-dialog button', { hasText: /^Submit$/ }).click();
            await page.waitForFunction(() => window.opens === 1);
            await page.close();
        }
    } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
