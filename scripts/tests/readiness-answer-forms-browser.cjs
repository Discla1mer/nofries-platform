'use strict';
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { openCheck } = require('./readiness-check-page.cjs');
const checks = [
    ['essential_eight_ml1', require('../../api/shared/tools/essentialEightMl1Content').groups[0].questions[0], 36, 8],
    ['nz_privacy', require('../../api/shared/tools/nzPrivacyContent').questions[0], 16, 0],
    ['au_privacy', require('../../api/shared/tools/auPrivacyContent').questions[0], 14, 3]
];
async function check(browser, width, role, [key, first, total, groups]) {
    const { page, writes, errors } = await openCheck(browser, width, role, key, { [first.id]: 'unknown' });
    try {
        const question = page.getByRole('group', { name: first.prompt, exact: true });
        const choice = question.locator('input:checked');
        const save = page.getByRole('button', { name: 'Save answers', exact: true });
        const bar = page.locator('.answer-save-bar');
        assert.equal(await choice.inputValue(), 'unknown');
        assert.match(await bar.innerText(), new RegExp('1 of ' + total + ' answered'));
        assert.equal(await page.locator('details[open] > summary > .answer-section-count').count(), groups);
        if (role === 'viewer') {
            assert(await choice.isDisabled());
            assert.equal(await save.count(), 0);
            return;
        }
        await choice.focus();
        await page.keyboard.press('ArrowLeft');
        assert.equal(await choice.inputValue(), 'no');
        const target = await choice.locator('..').boundingBox();
        assert(target.width >= 44 && target.height >= 44);
        if (width === 390) {
            assert(await bar.evaluate(el => {
                const footer = el.getBoundingClientRect();
                const form = el.previousElementSibling.getBoundingClientRect();
                return form.bottom <= footer.top + 1 && footer.bottom <= innerHeight + 1;
            }), 'save bar is visible and has its own row');
        }
        await save.focus();
        await page.keyboard.press('Enter');
        const headline = page.locator('.check-headline');
        await page.waitForFunction(() => document.activeElement.matches('.check-headline'));
        assert.equal(await headline.getByRole('heading').innerText(), '0 of ' + total + ' practices in place');
        assert(await headline.evaluate(el => el.matches(':focus-visible') && parseFloat(getComputedStyle(el).outlineWidth) >= 2));
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        assert.deepEqual(writes[0].payload, { answers: { [first.id]: 'no' } });
        await page.reload();
        assert.equal(await choice.inputValue(), 'no');
        await question.getByRole('radio', { name: 'Unanswered' }).check();
        assert.match(await bar.innerText(), new RegExp('0 of ' + total + ' answered'));
        await save.click();
        await page.getByText(/^Answers saved\./).waitFor({ state: 'attached' });
        assert.deepEqual(writes[1].payload, { answers: {} });
        assert.equal(await headline.count(), 0);
    } finally {
        await page.close();
        assert.deepEqual(errors, []);
    }
}
(async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined });
    try {
        for (const spec of checks) {
            for (const width of [390, 1280]) await check(browser, width, 'admin', spec);
            await check(browser, 390, 'viewer', spec);
            console.log('Passed segmented answers for ' + spec[0]);
        }
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
