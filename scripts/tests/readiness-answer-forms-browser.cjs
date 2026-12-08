'use strict';
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { openCheck } = require('./readiness-check-page.cjs');
const checks = [
    ['essential_eight_ml1', require('../../api/shared/tools/essentialEightMl1Content').groups.flatMap(group => group.questions), 29, 8],
    ['nz_privacy', require('../../api/shared/tools/nzPrivacyContent').questions, 16, 0],
    ['au_privacy', require('../../api/shared/tools/auPrivacyContent').questions, 14, 3]
];
async function check(browser, width, role, [key, questions, total, groups]) {
    const first = questions[0];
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
                return Math.abs(footer.bottom - innerHeight) <= 1 && getComputedStyle(el).position === 'sticky';
            }), 'save bar is visible at the bottom of the viewport');
        }
        await save.click();
        const expectedResult = { essential_eight_ml1: '1 of 29 answered', nz_privacy: 'Suggested next steps', au_privacy: 'Next steps' };
        await page.waitForFunction(text => document.activeElement.matches('.check-headline') ||
            document.activeElement.textContent === text, expectedResult[key]);
        assert.deepEqual(writes[0].payload, { answers: { [first.id]: 'no' } });
        await page.reload();
        assert.equal(await choice.inputValue(), 'no');
        await question.getByRole('radio', { name: 'Unanswered' }).check();
        assert.match(await bar.innerText(), new RegExp('0 of ' + total + ' answered'));
        await save.click();
        await page.getByText(/^Answers saved\./).waitFor({ state: 'attached' });
        assert.deepEqual(writes[1].payload, { answers: {} });
    } finally {
        await page.close();
        assert.deepEqual(errors, []);
    }
}
async function checkDocumentScroll(browser, width, [key, questions, total]) {
    const { page, writes, errors } = await openCheck(browser, width, 'admin', key, {});
    await page.emulateMedia({ reducedMotion: 'reduce' });
    if (width === 390) await page.setViewportSize({ width, height: 844 });
    try {
        const rows = page.locator('.answer-scroll-region');
        const first = page.getByRole('group', { name: questions[0].prompt, exact: true });
        const last = page.getByRole('group', { name: questions.at(-1).prompt, exact: true });
        const bar = page.locator('.answer-save-bar');
        assert(await rows.evaluate(el => el.scrollHeight <= el.clientHeight + 1));
        assert.equal(await bar.evaluate(el => getComputedStyle(el).position), width === 390 ? 'sticky' : 'static');
        await first.getByRole('radio', { name: 'Unanswered' }).focus();
        if (width === 390) {
            const pinned = await bar.boundingBox();
            assert(Math.abs(pinned.y + pinned.height - page.viewportSize().height) <= 1, 'Save sticks to the phone viewport');
        }
        const initialY = await page.evaluate(() => scrollY);
        const limit = await rows.locator('input, a, summary, button').count();
        const lastFocused = last.locator('input:focus');
        for (let i = 0; i < limit && !await lastFocused.count(); i++) await page.keyboard.press('Tab');
        assert.equal(await lastFocused.count(), 1, 'Tab reaches the last question');
        await page.keyboard.press('ArrowRight');
        assert.equal(await lastFocused.inputValue(), 'yes');
        assert(await page.evaluate(start => scrollY > start, initialY), 'the document scrolled');
        assert.equal(await rows.evaluate(el => el.scrollTop), 0);
        const label = await lastFocused.locator('..').boundingBox();
        const footer = await bar.boundingBox();
        assert(label.y >= 0 && label.y + label.height <= Math.min(footer.y, page.viewportSize().height),
            'the entire last answer is visible above Save: ' + JSON.stringify({ width, label, footer }));
        if (width === 390) assert(footer.y + footer.height <= page.viewportSize().height + 1);
        assert.match(await bar.innerText(), new RegExp('1 of ' + total + ' answered'));
        await bar.getByRole('button', { name: 'Save answers' }).click();
        await page.getByText(/^Answers saved\./).waitFor({ state: 'attached' });
        assert.deepEqual(writes.at(-1).payload, { answers: { [questions.at(-1).id]: 'yes' } });
        assert.deepEqual(errors, []);
    } finally { await page.close(); }
}

(async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined });
    try {
        for (const spec of checks) {
            for (const width of [390, 1280]) {
                await check(browser, width, 'admin', spec);
                await checkDocumentScroll(browser, width, spec);
            }
            await check(browser, 390, 'viewer', spec);
            console.log('Passed segmented answers for ' + spec[0]);
        }
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
