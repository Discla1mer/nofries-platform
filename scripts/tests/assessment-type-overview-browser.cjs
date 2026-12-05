'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const base = path.resolve(__dirname, '../..');
const preview = '<!doctype html><html lang="en-NZ"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><title>Assessment types</title>' +
    '<link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/app/dashboard.css">' +
    '<body class="nofries-dashboard"><main class="dashboard-main"><h1>Cyber Security</h1><div id="guide"></div></main>' +
    '<script src="/api/shared/assessmentTypes/overview.js"></script><script src="/mount.js"></script></body></html>';
const assets = new Set(['/style.css', '/app/dashboard.css', '/api/shared/assessmentTypes/overview.js',
    '/assets/fonts/fraunces-latin-opsz-normal.woff2', '/assets/fonts/fraunces-latin-opsz-italic.woff2', '/images/paper-texture.webp']);
async function main() {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined });
    try {
        for (const width of [390, 1280]) {
            const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 800 } });
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.route('**/*', route => {
                const url = new URL(route.request().url());
                if (url.origin === 'http://preview.test' && route.request().method() === 'GET') {
                    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: preview });
                    if (url.pathname === '/mount.js') return route.fulfill({ contentType: 'application/javascript',
                        body: 'NoFriesAssessmentTypeOverview.render(document.getElementById("guide"));' });
                    if (assets.has(url.pathname)) return route.fulfill({ path: path.join(base, url.pathname) });
                }
                errors.push('Unexpected request: ' + url.pathname);
                return route.abort();
            });
            await page.goto('http://preview.test');
            await page.evaluate(() => document.fonts.ready);
            const items = page.getByRole('listitem');
            assert.equal(await items.count(), 3);
            const boxes = await items.evaluateAll(nodes => nodes.map(node => {
                const { x, y, right } = node.getBoundingClientRect();
                return { x, y, right };
            }));
            assert.ok(boxes.every(box => box.x >= 0 && box.right <= width));
            if (width === 390) assert.ok(boxes[0].y < boxes[1].y && boxes[1].y < boxes[2].y);
            else assert.ok(boxes.every(box => box.y === boxes[0].y));
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            assert.deepEqual(errors, []);
            if (process.argv[2]) {
                fs.mkdirSync(process.argv[2], { recursive: true });
                await page.screenshot({ path: path.join(process.argv[2], width + '.png'), fullPage: true });
            }
            console.log(width + 'px: three descriptions, responsive reading order and no horizontal overflow.');
            await page.close();
        }
    } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
