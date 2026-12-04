'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { buildPreview } = require('../build-ncsc-questionnaire-preview');
const openQuestion = require('./helpers/open-ncsc-question.cjs');
const button = (page, name) => page.getByRole('button', { name, exact: true });
const focusedId = page => page.evaluate(() => document.activeElement.id);
const press = async (page, locator, key = 'Enter') => { await locator.focus(); await page.keyboard.press(key); };

async function run() {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ncsc-skipped-'));
    const preview = buildPreview(path.join(directory, 'preview.html'));
    if (process.env.SCREENSHOTS) fs.mkdirSync(process.env.SCREENSHOTS, { recursive: true });
    const browser = await chromium.launch({ executablePath: '/usr/bin/chromium' });
    try {
        for (const width of [375, 390, 1280]) {
            const page = await browser.newPage({ viewport: { width, height: width === 1280 ? 800 : 844 } });
            await page.route('**/*', route => route.request().url() === 'http://127.0.0.1/check'
                ? route.fulfill({ path: preview.frameOutput, contentType: 'text/html' }) : route.abort());
            await page.goto('http://127.0.0.1/check');
            await page.locator('.dashboard-module-link[data-module="cyber_security"]:visible').first().click();
            await page.locator('.ncsc-assessment-list button').nth(1).click();
            // The full synthetic draft contains Unknown for every answer. Leave just Q7 blank.
            await openQuestion(page, 6);
            await button(page, 'Clear answer').click();
            await openQuestion(page, 13);
            const progressLink = page.locator('.ncsc-focus-progress a');
            assert.match(await progressLink.innerText(), /13 of 14 answered/);
            await press(page, progressLink);
            assert.equal(await focusedId(page), 'ncsc-skipped-questions');
            await page.keyboard.press('Tab');
            assert.match(await page.locator(':focus').innerText(), /^Question 7: /);
            await page.keyboard.press('Enter');
            assert.equal(await focusedId(page), 'ncsc-question-text');
            await press(page, button(page, 'Review and submit'));
            assert.equal(await focusedId(page), 'ncsc-review-readiness');
            const jump = page.locator('#ncsc-review-jumps button');
            assert.equal(await jump.count(), 1);
            assert.match(await jump.innerText(), /^Question 7: /);
            if (process.env.SCREENSHOTS) await page.screenshot({ path: path.join(process.env.SCREENSHOTS, 'skipped-' + width + '.png') });
            await page.keyboard.press('Tab');
            assert.ok(await jump.evaluate(el => el === document.activeElement));
            await page.keyboard.press('Enter');
            assert.equal(await focusedId(page), 'ncsc-question-text');
            await press(page, page.locator('.ncsc-answer input[value="unknown"]'), 'Space');
            await press(page, button(page, 'Return to review'));
            assert.equal(await page.locator('.ncsc-review-blocked').count(), 0);
            await page.close();
        }
    } finally { await browser.close(); fs.rmSync(directory, { recursive: true, force: true }); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
