'use strict';
// Generated signed-in dashboard with synthetic, scoped answers. No external requests.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { openCheck } = require('./readiness-check-page.cjs');

async function run() {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium' });
    try {
        const answers = { 'ml1-admin-approve': 'yes', 'ml1-admin-dedicated': 'unknown',
            'ml1-admin-online': 'partial', 'ml1-admin-separate': 'no' };
        for (const width of [390, 1280]) {
            const { page, errors, writes } = await openCheck(browser, width, 'admin', 'essential_eight_ml1', answers);
            const view = page.locator('.admin-comparison');
            const open = view.locator('summary');
            await open.press('Enter', { timeout: 5000 });
            const boxes = view.getByRole('checkbox');
            assert.equal(await boxes.count(), 3);
            assert.equal(await view.locator('li').count(), 0);
            for (const [i, count] of [7, 2, 1].entries()) {
                await boxes.nth(i).press('Space');
                assert.equal(await view.locator('li').count(), count);
                assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
                const ref = view.locator('li a').first();
                await ref.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
                assert.ok(await ref.evaluate(el => {
                    const box = el.getClientRects()[0];
                    return el.contains(document.elementFromPoint(box.left + 4, box.top + 5));
                }));
                if (process.argv[2]) {
                    fs.mkdirSync(process.argv[2], { recursive: true });
                    await page.screenshot({ path: path.join(process.argv[2], ['ism', 'essentials', 'buyer'][i] + '-' + width + '.png') });
                }
                await boxes.nth(i).press('Space');
            }
            assert.deepEqual(writes, []);
            await boxes.first().check();
            const first = view.locator('li strong').first();
            assert.equal(await first.innerText(), 'Yes');
            await page.locator('.answer-section-map button').nth(3).click();
            const approve = page.getByRole('group', { name: /^Does someone check the need/ });
            await approve.getByRole('radio', { name: 'No', exact: true }).check();
            assert.equal(await first.innerText(), 'Yes');
            await page.getByRole('button', { name: 'Save answers', exact: true }).click();
            await page.getByText('Answers saved.', { exact: true }).waitFor();
            assert.deepEqual(writes.map(row => row.payload), [{ answers: { ...answers, 'ml1-admin-approve': 'no' } }]);
            assert.equal(await view.locator('li').count(), 0);
            await open.click();
            await boxes.first().check();
            assert.equal(await first.innerText(), 'No');
            assert.deepEqual(errors, []);
            console.log(width + 'px passed all three references, keyboard, reflow, saved answers and unchanged payload');
            await page.close();
        }
    } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
