'use strict';

// Synthetic browser check: no API, accounts or external resources are used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '../..');
const types = { '.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.woff2':'font/woff2', '.webp':'image/webp', '.png':'image/png' };

(async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH, headless: true });
    try {
        for (const width of [375, 390, 1280]) {
            const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
            await page.route('**/*', async route => {
                const url = new URL(route.request().url()), file = path.resolve(root, '.' + url.pathname);
                const type = types[path.extname(file)];
                if (url.origin !== 'https://nofries.test' || !file.startsWith(root + path.sep) || !type || !fs.existsSync(file)) return route.abort();
                await route.fulfill({ body: fs.readFileSync(file), contentType: type });
            });
            await page.goto('https://nofries.test/managed-it.html');
            const estimate = page.getByRole('link', { name: 'Estimate your monthly cost' });
            assert.match(await estimate.locator('..').innerText(), /One-off set-up from NZ\$750 \+ GST/);
            await estimate.click();
            const form = page.locator('.it-estimate'), users = form.getByLabel('People'), sites = form.getByLabel('Total sites');
            const extras = form.getByLabel('Extra computers');
            const values = form.locator('.it-estimate-value');
            assert.deepEqual(await values.allTextContents(), ['472','792','1,112'].map(n => 'NZ$' + n + ' + GST a month'));
            await users.fill('22');
            await sites.fill('3');
            assert.deepEqual(await values.allTextContents(), ['1,548','2,428','3,308'].map(n => 'NZ$' + n + ' + GST a month'));
            await extras.fill('1');
            assert.deepEqual(await values.allTextContents(), ['1,568','2,448','3,328'].map(n => 'NZ$' + n + ' + GST a month'));
            assert.equal(await form.locator('.it-estimate-setup').innerText(), 'One-off set-up: from NZ$750 + GST.');
            assert.equal(await page.getByRole('heading', {name: 'Price outside the 90-day engagement'}).count(), 1);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            await page.evaluate(() => document.fonts.ready);
            if (process.env.SCREENSHOT_DIR) {
                fs.mkdirSync(process.env.SCREENSHOT_DIR, { recursive: true });
                await form.evaluate(el => el.scrollIntoView({block:'center'}));
                await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR, 'estimate-' + width + '.png')});
            }
            await sites.fill('22');
            assert.equal(await sites.inputValue(), '21');
            assert.equal(await form.locator('.it-estimate-cap').isVisible(), true);
            await sites.fill('1');
            assert.equal(await form.locator('.it-estimate-cap').isVisible(), false);
            await page.close();
        }
        console.log('Multi-site pricing: 375, 390 and 1280 px passed');
    } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
