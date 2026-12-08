'use strict';
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const { startPreview } = require('../preview-obligations');
const { once } = require('node:events');

async function main() {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined });
    const server = startPreview();
    try {
        await once(server, 'listening');
        const origin = 'http://127.0.0.1:' + server.address().port;
        for (const width of [390, 1280, 1440]) {
            const page = await browser.newPage({ viewport: { width, height: 900 } });
            const unexpected = [];
            page.on('pageerror', error => unexpected.push(error.message));
            await page.route('**/*', route => {
                const req = route.request(), url = new URL(req.url());
                if (url.origin === origin && req.method() === 'GET' && !url.search &&
                    ['/', '/preview.css', '/catalogue.js', '/preview.js', '/applicability.js'].includes(url.pathname)) return route.continue();
                unexpected.push(req.url());
                return route.abort();
            });
            await page.goto(origin);
            const row = page.locator('article').filter({ has: page.getByRole('heading', { name: 'Review the supplier list' }) });
            const status = () => row.locator('strong').textContent();
            assert.equal(await status(), 'More information needed');
            await page.getByLabel('Manages suppliers').selectOption('yes');
            await row.locator('summary').click();
            assert.match(await row.innerText(), /Exception.*Australian presence.*unknown/);
            await page.getByLabel('Has an Australian presence').selectOption('yes');
            assert.equal(await status(), 'Matches scope');
            await page.getByLabel('Has an Australian presence').selectOption('no');
            assert.equal(await status(), 'Outside scope');
            await page.getByLabel('Keeps operational data').selectOption('yes');
            assert.equal(await page.getByRole('status').textContent(), '1 of 4 examples match.');
            await page.getByText('Decision and proof', { exact: true }).first().click();
            assert.match(await page.getByRole('link').getAttribute('href'), /^https:\/\/www\.ownyouronline\.govt\.nz\//);
            assert.equal(await page.locator('strong').allTextContents().then(x => x.slice(2).join('/')), 'Future edition/Draft edition');
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            if (process.env.OBLIGATION_SCREENSHOT_DIR) await page.screenshot({ fullPage: true,
                path: path.join(process.env.OBLIGATION_SCREENSHOT_DIR, 'scope-' + width + '.png') });
            await page.reload();
            assert.equal(await status(), 'More information needed');
            assert.deepEqual(unexpected, []);
            await page.close();
            console.log('Passed obligation preview at ' + width + 'px');
        }
    } finally { server.close(); await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
