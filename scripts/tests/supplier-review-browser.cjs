'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { chromium } = require('../accessibility/node_modules/playwright');
const app = require('../../server');

async function run() {
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
    try {
        for (const width of [390, 1280, 1440]) {
            const page = await browser.newPage({ viewport: { width, height: 900 } });
            const faults = [];
            page.on('pageerror', error => faults.push(error.message));
            await page.route('**/*', route => {
                const url = new URL(route.request().url());
                if (url.origin === origin && !url.pathname.startsWith('/api/')) return route.continue();
                if (route.request().frame().url().endsWith('/supplier-review.html')) faults.push(url.pathname);
                return route.abort();
            });
            await page.goto(origin + '/supplier-questionnaire.html');
            await page.getByRole('link', { name: 'Try a fictional app and supplier review' }).click();
            const scope = page.getByLabel('Plan and workspace');
            const outcome = page.getByLabel('Review outcome');
            const scores = page.locator('.review-score');
            await outcome.selectOption('Approved with restrictions');
            assert.deepEqual(await scores.allTextContents(), ['Score 93%', 'Score 62%', 'Score withheld']);
            assert.equal(await page.locator('#review summary').count(), 0);
            assert.equal(await page.locator('#layers dt:visible').count(), 15);
            assert.ok(await page.getByText('How the scores are calculated').isVisible());
            assert.ok(await page.getByText('Visibility (15%) · Stale').isVisible());
            assert.ok(await page.getByText('Identity (25%) · Unknown').isVisible());
            await scope.selectOption('Training');
            assert.equal(await outcome.inputValue(), '');
            assert.equal(await page.locator('#layers dd:visible').count(), 15);
            assert.ok(await page.getByText('Plan guide lists optional sign-in.').isVisible());
            await outcome.selectOption('Needs review');
            assert.deepEqual(await scores.allTextContents(), ['Score 68%', 'Score 100%', 'Score withheld']);
            await scope.selectOption('Workshop');
            assert.equal(await outcome.inputValue(), 'Approved with restrictions');
            await page.reload();
            assert.equal(await outcome.inputValue(), '');
            assert.equal(await page.getByRole('link', { name: /AI Governance/ }).getAttribute('href'), '/dashboard#ai-governance');
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
            assert.deepEqual(faults, []);
            await page.close();
            console.log(width + 'px supplier guide to review passed');
        }
    } finally {
        await browser.close();
        await new Promise(resolve => server.close(resolve));
    }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
