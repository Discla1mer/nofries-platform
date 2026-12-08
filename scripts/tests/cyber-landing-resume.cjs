'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { startFixture } = require('./paid-picker-fixture.cjs');
const { buildFixtures, createSyntheticTransport } = require('../build-ncsc-questionnaire-preview');

async function run() {
    const root = path.resolve(__dirname, '../..');
    const fixtures = buildFixtures();
    const tenant = fixtures.tenants[0];
    const draft = tenant.assessments[0];
    const saved = createSyntheticTransport({ ...tenant, assessments: [draft] }, fixtures.metadata, fixtures);
    const fixture = await startFixture(root, 'owner', true, false);
    const browser = await chromium.launch({ executablePath: '/usr/bin/chromium' });
    try {
        for (const width of [375, 390, 1280]) {
            const page = await browser.newPage({ viewport: { width, height: width === 1280 ? 800 : 844 } });
            let empty = false;
            await page.route('**/api/dashboard/ncsc/assessments**', async route => {
                assert.equal(route.request().method(), 'GET');
                const url = new URL(route.request().url());
                const reply = await saved.fetch(url.pathname + url.search);
                await route.fulfill({ contentType: 'application/json', status: reply.status,
                    body: empty ? JSON.stringify({ schemaVersion: 1, assessments: [], nextAfterAssessmentId: null }) : await reply.text() });
            });
            await page.goto(fixture.origin + '/dashboard#cyber-security');
            const resume = page.getByRole('button', { name: 'Continue — NCSC cyber security check' });
            await resume.waitFor();
            const card = resume.locator('..');
            assert.match(await card.innerText(), /In progress · 3 of 14/);
            assert.equal(await card.getByRole('heading').textContent(), 'NCSC cyber security check');
            assert.equal(await card.getByRole('button').count(), 1);
            await card.scrollIntoViewIfNeeded();
            if (process.env.SCREENSHOTS) {
                fs.mkdirSync(process.env.SCREENSHOTS, { recursive: true });
                await page.screenshot({ path: path.join(process.env.SCREENSHOTS, 'resume-' + width + '.png') });
            }
            await resume.click();
            const question = page.locator('#ncsc-question-text');
            await question.waitFor();
            assert.equal(await question.textContent(), fixtures.metadata.questions[3].smallBusiness.question);
            await page.getByRole('button', { name: 'Previous question', exact: true }).click();
            assert.equal(await page.locator('input[type=radio]:checked').inputValue(), draft.responses.find(row => row.itemId === fixtures.metadata.questions[2].id).optionId);
            empty = true;
            await page.goto('about:blank');
            await Promise.all([page.waitForResponse(r => r.url().includes('/ncsc/assessments?')), page.goto(fixture.origin + '/dashboard#cyber-security')]);
            await page.getByRole('button', { name: 'Start — NCSC cyber security check' }).waitFor();
            assert.equal(await resume.count(), 0);
            await page.close();
        }
    } finally { await browser.close(); await fixture.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
