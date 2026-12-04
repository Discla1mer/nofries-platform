'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const { fixture } = require('../../test/fixtures/paidResults');
const { createIso27001FrameworkProfile } = require('../../api/shared/assessmentEngine/iso27001FrameworkProfile');
async function run() {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium' });
    try {
        const dir = process.env.NOFRIES_PAID_CATEGORY_SCREENSHOTS;
        if (dir) await fs.mkdir(dir, { recursive: true });
        for (const width of [375, 390, 1280]) for (const iso of [false, true]) {
            const page = await browser.newPage({ viewport: { width, height: 860 } });
            const requests = []; await page.route('**/*', route => { requests.push(route.request().url()); return route.abort(); });
            await page.setContent('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fictional category review</title><body class="nofries-dashboard"><main class="dashboard-main"></main></body></html>');
            await page.addStyleTag({ path: 'app/dashboard.css' });
            for (const name of ['paidResults', 'paidCategoryGrid']) await page.addScriptTag({ path: 'api/shared/protectedAssets/' + name + '.js' });
            await page.evaluate(data => NoFriesPaidCategoryGrid.mount(document.querySelector('main'), {
                ...data, host: { live: () => true, editable: true, newId: () => crypto.randomUUID(),
                    request: () => { throw Error("Unexpected fixture write"); } }, results: NoFriesPaidResults, session: { liveAssessmentAvailable: true }, isCurrent: () => true
            }), iso ? fixture(true, createIso27001FrameworkProfile()) : fixture(false));
            const id = iso ? 'iso' : 'nist';
            const buttons = page.getByRole('button', { name: /^View answers for / });
            assert.equal(await buttons.count(), iso ? 11 : 6);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            if (dir) await page.screenshot({ path: path.join(dir, id + '-grid-' + width + '.png') });
            await page.keyboard.press('Tab'); await page.keyboard.press('Enter');
            assert.ok(await page.getByRole('heading', { level: 4 }).evaluate(el => el === document.activeElement));
            await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Space');
            assert.equal(await page.locator('details[open]').count(), 1);
            await page.locator('details[open] select').focus();
            assert.ok(await page.locator('details[open] select').evaluate(el => el === document.activeElement));
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            if (dir) await page.screenshot({ path: path.join(dir, id + '-panel-' + width + '.png') });
            await page.getByRole('button', { name: 'Back to categories' }).press('Enter');
            assert.ok(await buttons.first().evaluate(el => el === document.activeElement));
            assert.deepEqual(requests, []);
            console.log(id, width, 'group values, keyboard and reflow passed');
            await page.close();
        }
    } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
