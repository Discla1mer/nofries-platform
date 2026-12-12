'use strict';

// Run with a local Playwright/Chromium installation. All requests are handled
// in the test process. No live sign-in, grant, delivery or database.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { auditorFixture } = require('../../test/fixtures/auditorViewFixture');
const { auditorRequestView } = require('../../api/shared/auditor/requestView');

async function check() {
    const root = path.resolve(__dirname, '../..');
    const output = path.join(root, '.github/pr-evidence/g12-named');
    fs.mkdirSync(output, { recursive: true });
    const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
    try {
        for (const width of [390, 1280]) {
            const f = auditorFixture();
            const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
            await page.route('**/*', async route => {
                const request = route.request(), url = new URL(request.url());
                if (url.origin !== 'https://fictional.invalid') return route.abort();
                if (/^\/(?:style\.css|board-paper\.css|assets\/fonts\/[a-zA-Z0-9_-]+\.woff2|images\/paper-texture\.webp)$/.test(url.pathname)) {
                    return route.fulfill({ path: path.join(root, url.pathname) });
                }
                return route.fulfill(await auditorRequestView({ method: request.method(), originalUrl: url.pathname + url.search }, f.host));
            });
            const address = 'https://fictional.invalid/api/auditor/requests';
            assert.equal((await page.goto(address)).status(), 200);
            await page.evaluate(() => document.fonts.ready);
            assert.equal(await page.locator('dd').count(), 4);
            assert.equal(await page.locator('button, form, input, a, script').count(), 0);
            assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            await page.screenshot({ path: path.join(output, 'requests-' + width + '.jpg'), fullPage: true, quality: 85 });
            f.snapshot.list.requests[0].status = 'closed'; f.snapshot.list.revision++;
            await page.reload();
            assert.equal(await page.locator('dd').first().textContent(), 'Closed');
            f.snapshot.assignment.revokedAt = f.clock.now();
            assert.equal((await page.reload()).status(), 404);
            assert.equal(await page.locator('dd').count(), 0);
            await page.close();
            console.log('Auditor view passed at ' + width + ' px');
        }
    } finally { await browser.close(); }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
