'use strict';

// Acceptance driver for a disposable candidate with the two separately pinned
// questionnaire assets and the protected help CSS composed into its dashboard.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { startFixture } = require('./paid-picker-fixture.cjs');

async function check(browser, root, output, iso) {
    const fixture = await startFixture(root, 'owner', true, true);
    const page = await browser.newPage({ viewport: {width: 390, height: 844}, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const button = name => page.getByRole('button', { name, exact: true });
    try {
        await page.route('**/*', route => new URL(route.request().url()).origin === fixture.origin ? route.continue() : route.abort());
        await page.goto(fixture.origin + '/dashboard#cyber-security');
        const ref = fixture.paidFrameworks[iso ? 1 : 0];
        await button('Open ' + ref.label).press('Enter');
        await page.getByRole('textbox', { name: 'What part of your organisation will you assess?' }).fill('Fictional booking office');
        const delivered = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/assets/questionnaire.js'));
        await button('Start assessment').press('Enter');
        const asset = await delivered;
        assert.equal(asset.status(), 200);
        assert.match(asset.headers()['cache-control'], /private, no-store/);
        const id = iso ? 'C6.1.3-Q1' : 'GV.OC-04-Q1';
        if (iso) await page.getByRole('combobox', {name: 'Section', exact: true}).selectOption({index: 2});
        await page.getByText('Find a question', {exact: true}).press('Enter');
        const jump = page.getByRole('combobox', {name: 'Question in this section'});
        await jump.selectOption({ label: await jump.locator('option').filter({hasText: id}).textContent() });
        const help = page.locator('details.paid-question-help');
        const summary = help.locator(':scope > summary');
        const before = fixture.operations.length;
        for (const width of [390, 1280]) {
            await page.setViewportSize({width, height: width === 390 ? 844 : 900});
            assert.equal(await help.evaluate(el => el.open), false);
            await page.getByRole('radio').first().focus();
            // The ISO glossary can supply several native disclosures before the example.
            for (let i = 0; i < 8 && !await summary.evaluate(el => el === document.activeElement); i++) await page.keyboard.press('Tab');
            assert.ok(await summary.evaluate(el => el === document.activeElement));
            await page.keyboard.press('Space');
            const trail = help.locator('ol');
            await trail.waitFor({state: 'visible'});
            assert.deepEqual(await trail.locator('strong').allTextContents(), iso ? ['Scope', 'Risk', 'Safeguard', 'Proof', 'Review'] : ['Current practice', 'Chosen target', 'Proof to keep']);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            await summary.evaluate(el => el.scrollIntoView({block: 'start'}));
            await page.evaluate(() => document.fonts.ready);
            await page.screenshot({path: path.join(output, (iso ? 'iso-' : 'nist-') + width + '.png')});
            const extra = help.locator('.paid-help-extra > summary').first();
            await page.keyboard.press('Tab');
            assert.ok(await extra.evaluate(el => el === document.activeElement));
            await page.keyboard.press('Enter');
            assert.ok(await extra.evaluate(el => el.parentElement.open));
            await page.keyboard.press('Escape');
            assert.ok(await extra.evaluate(el => !el.parentElement.open && el === document.activeElement));
            await page.keyboard.press('Escape');
            assert.ok(await summary.evaluate(el => !el.parentElement.open && el === document.activeElement));
            assert.equal(await button('Save progress').isEnabled(), false);
        }
        assert.equal(fixture.operations.length, before);
        assert.deepEqual([...fixture.errors, ...errors], []);
    } finally {
        await page.close();
        await fixture.close();
    }
}

(async () => {
    const [root, output] = process.argv.slice(2);
    assert.ok(root && output, 'Supply a wired candidate directory and a screenshot directory.');
    fs.mkdirSync(output, {recursive: true});
    const browser = await chromium.launch({executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium'});
    try {
        await check(browser, path.resolve(root), output, false);
        await check(browser, path.resolve(root), output, true);
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
