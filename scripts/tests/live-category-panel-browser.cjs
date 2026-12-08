'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const { buildFixtures } = require('../build-ncsc-questionnaire-preview');
const { allResponses } = require('../../test/fixtures/ncscAssessmentFixture');

async function main() {
    const answers = allResponses('yes'); answers[0].optionId = 'no';
    const { metadata, tenants } = buildFixtures(answers);
    const { assessments, model } = tenants[0], assessment = assessments.find(a => a.status === 'submitted');
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium' });
    try {
        const out = process.env.NOFRIES_LIVE_PANEL_SCREENSHOTS;
        if (out) await fs.mkdir(out, { recursive: true });
        for (const width of [375, 390, 1280]) {
            const page = await browser.newPage({ viewport: { width, height: 900 } });
            // A fictional loopback document gives Chromium its normal secure-context UUID generator.
            await page.route('**/*', route => {
                assert.equal(route.request().url(), 'http://127.0.0.1/fixture');
                return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="en-NZ"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fictional category</title><body class="nofries-dashboard"><main><button id="update">Update Guide and Govern</button></main></body></html>' });
            });
            await page.goto('http://127.0.0.1/fixture');
            await page.addStyleTag({ path: 'app/dashboard.css' });
            for (const name of ['dashboardShell', 'checkHeadlines', 'ncscQuestionnaire', 'liveCategoryEdits', 'liveCategoryPanel']) {
                await page.addScriptTag({ path: 'api/shared/protectedAssets/' + name + '.js' });
            }
            await page.evaluate(({ assessment, metadata, organisationId }) => {
                window.calls = { amend: [], contact: [], plan: [] };
                const opener = document.querySelector('#update');
                opener.onclick = () => NoFriesCategoryPanel.mount(document.querySelector('main'), {
                    assessment, metadata, organisationId, opener, isCurrent: () => true, session: { liveAssessmentAvailable: true },
                    selection: { assessmentId: assessment.assessmentId, revision: assessment.revision, domainId: metadata.domains[0].id },
                    contactControl: (_gate, title, label) => NoFriesDashboard.contactControl(document, 'results',
                        topic => calls.contact.push(topic), title, label),
                    planGap: (...args) => { calls.plan.push(args[1]); return true; },
                    readCurrent: async () => assessment,
                    amendNcscAssessment: (...args) => { calls.amend.push(args); return new Promise(() => {}); }
                });
            }, { assessment, metadata, organisationId: model.context.organisationId });
            await page.keyboard.press('Tab'); await page.keyboard.press('Enter');
            const panel = page.getByRole('region', { name: metadata.domains[0].title });
            assert.ok(await panel.getByRole('heading', { name: metadata.domains[0].title }).evaluate(el => document.activeElement === el));
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            if (out) await panel.screenshot({ path: path.join(out, 'category-' + width + '.png') });
            await panel.getByRole('button', { name: 'Close' }).press('Enter');
            assert.ok(await page.locator('#update').evaluate(el => el === document.activeElement));
            await page.keyboard.press('Enter');
            await panel.getByRole('button', { name: /We can fix this for you/ }).press('Enter');
            const confirm = panel.locator('.dashboard-contact-confirm:visible');
            assert.ok((await confirm.innerText()).includes(metadata.controls.find(c => c.id === metadata.questions[0].controlId).title));
            await confirm.getByRole('button', { name: 'Cancel' }).press('Enter');
            await panel.getByRole('button', { name: 'Plan this' }).press('Enter');
            await panel.getByRole('button', { name: 'Mark as fixed' }).press('Space');
            assert.equal(await panel.getByRole('radio', { checked: true }).first().inputValue(), 'yes');
            await panel.getByRole('button', { name: 'Close' }).press('Enter');
            await page.waitForFunction(() => calls.amend.length === 1);
            const calls = await page.evaluate(() => window.calls);
            assert.deepEqual(calls.contact, []); assert.deepEqual(calls.plan, [metadata.questions[0].id]);
            assert.equal(calls.amend[0][0], assessment.assessmentId);
            assert.equal(calls.amend[0][1].responses[0].optionId, 'yes');
            console.log(width + 'px: keyboard, contact consent, plan selection and close flush passed');
            await page.close();
        }
    } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
