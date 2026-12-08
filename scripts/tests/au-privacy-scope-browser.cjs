'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { openCheck } = require('./readiness-check-page.cjs');

async function check(browser, width, role) {
    const { page, errors, writes } = await openCheck(browser, width, role, 'au_privacy', { scope: 'unsure', app1: 'partly' });
    try {
        const turnover = page.getByRole('group', { name: 'What was your highest annual turnover?' });
        const exception = page.getByRole('group', { name: 'Does a small-business exception apply?' });
        const scope = page.getByRole('group', { name: 'Your assessment of federal coverage' });
        const selectedScope = scope.locator('input:checked');
        assert.equal(await selectedScope.inputValue(), 'unsure');
        await turnover.getByRole('radio', { name: 'A$3 million or less' }).check();
        await exception.getByRole('radio', { name: 'Health-service exception' }).check();
        await page.getByText(/Start with APP 5 below/).waitFor();
        assert.equal(await selectedScope.inputValue(), 'unsure');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        assert.equal(new URL(page.url()).hash, '#au-privacy');
        if (process.env.NOFRIES_AU_SCREENSHOTS && role === 'admin') {
            const dir = process.env.NOFRIES_AU_SCREENSHOTS;
            fs.mkdirSync(dir, { recursive: true });
            await page.getByText(/Start with APP 5 below/).evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
            await page.screenshot({ path: path.join(dir, width + '.png') });
        }
        await turnover.getByRole('radio', { name: 'More than A$3 million' }).check();
        assert.equal(await exception.isVisible(), false);
        await page.getByText(/Start with APP 1 below/).waitFor();
        assert.deepEqual(writes, []);
        if (role === 'viewer') {
            assert.equal(await selectedScope.isDisabled(), true);
            assert.equal(await page.getByRole('button', { name: 'Save answers' }).count(), 0);
        } else {
            await scope.getByRole('radio', { name: 'The federal Act applies', exact: true }).check();
            await page.getByRole('button', { name: 'Save answers' }).click();
            await page.getByText(/Answers saved/).waitFor();
            assert.deepEqual(writes, [{ action: 'answers', expectedUpdatedAt: '2026-12-08T00:00:00.000Z',
                payload: { answers: { scope: 'covered', app1: 'partly' } } }]);
            await page.reload();
            assert.equal(await selectedScope.inputValue(), 'covered');
            assert.equal(await turnover.locator('input:checked').inputValue(), '');
        }
        assert.deepEqual(errors, []);
        console.log(width, role, 'passed');
    } catch (error) {
        console.error(errors, (await page.locator('body').innerText()).slice(-1500));
        throw error;
    } finally { await page.close(); }
}

(async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined });
    try {
        for (const width of [390, 1280, 1440]) await check(browser, width, 'admin');
        await check(browser, 390, 'viewer');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
