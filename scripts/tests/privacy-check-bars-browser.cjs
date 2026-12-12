'use strict';

const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { openCheck } = require('./readiness-check-page.cjs');

async function check(browser, width, key) {
    const { page, errors, writes } = await openCheck(browser, width, 'admin', key, {});
    try {
        const bar = page.locator(width === 390 ? '.answer-save-bar' : '.answer-dot-map, .answer-section-map');
        await bar.waitFor();
        // Scroll questions beneath the pinned control, as when reading the next answer.
        await page.locator('.answer-question:visible').nth(3).evaluate(field =>
            field.scrollIntoView({ block: 'start', behavior: 'instant' }));
        const { position, color, top, bottom, height } = await bar.evaluate(element => {
            const style = getComputedStyle(element);
            const { top, bottom } = element.getBoundingClientRect();
            return { position: style.position, color: style.backgroundColor, top, bottom, height: innerHeight };
        });
        assert.equal(position, 'sticky');
        assert.ok(top >= -1 && bottom <= height + 1, 'The active controls must be on screen');
        assert.ok(width === 390 ? bottom >= height - 2 : top <= 1,
            key + ' at ' + width + 'px must stay pinned while reading the questions');
        assert.match(color, /^rgb\(/, key + ' at ' + width + 'px must have opaque paper behind the controls');
        assert.deepEqual(writes, []);
        assert.deepEqual(errors, []);
    } finally {
        await page.close();
    }
}

(async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined });
    try {
        for (const key of ['nz_privacy', 'au_privacy', 'essential_eight_ml1']) {
            for (const width of [390, 1280]) await check(browser, width, key);
        }
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
