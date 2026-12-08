'use strict';
// Run with playwright-core and Chromium installed. All requests are fulfilled locally.
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright-core');
const sample = require('./sample.json');

async function render() {
    const root = path.resolve(__dirname, '../../..');
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium' });
    const origin = 'https://board.test';
    const css = ['style.css', 'home.css', 'board-paper.css', 'app/dashboard.css'];
    const assets = new Set([...css, 'images/paper-texture.webp', 'assets/fonts/fraunces-latin-opsz-normal.woff2',
        'assets/fonts/fraunces-latin-opsz-italic.woff2']);
    try {
        for (const width of [390, 1280]) {
            const page = await browser.newPage({ viewport: { width, height: 844 } });
            await page.route('**/*', route => {
                const url = new URL(route.request().url()), file = url.pathname.slice(1);
                if (url.origin !== origin) return route.abort();
                if (assets.has(file)) return route.fulfill({ path: path.join(root, file) });
                if (file !== 'fixture') return route.abort();
                return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="en-NZ"><meta charset="utf-8">' +
                    '<meta name="viewport" content="width=device-width, initial-scale=1"><title>Board reports</title>' +
                    css.map(name => '<link rel="stylesheet" href="/' + name + '">').join('') +
                    '<body data-page="operator-dashboard" data-dashboard-state="ready"><div class="nofries-dashboard">' +
                    '<main class="dashboard-main"></main></div></body></html>' });
            });
            await page.goto(origin + '/fixture');
            // Mobile exercises the standalone UMD. Desktop exercises the shared Results print helper.
            const modules = width === 390 ? ['evidenceRegister', 'boardReports'] : ['checkHeadlines', 'ncscQuestionnaire', 'evidenceRegister', 'boardReports'];
            for (const name of modules) await page.addScriptTag({ path: path.join(root, 'api/shared/protectedAssets', name + '.js') });
            await page.evaluate(options => {
                window.calls = [];
                NoFriesBoardReports.mount(document.querySelector('main'), { ...options,
                    downloadSummary: html => { window.summaryFile = html; },
                    downloadReport: id => calls.push(id), openShare: id => calls.push(id) });
                window.print = () => { window.printState = document.body.cloneNode(true); };
            }, sample);
            await page.evaluate(() => document.fonts.ready);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            assert.ok(await page.locator('.dashboard-muted').evaluateAll(els => els.every(el => parseFloat(getComputedStyle(el).fontSize) >= 15)));
            await page.screenshot({ path: path.join(__dirname, 'board-reports-' + width + '.png'), fullPage: true });
            await page.getByRole('button', { name: 'Download board summary' }).click();
            const summaries = await page.evaluate(() => {
                const file = new DOMParser().parseFromString(window.summaryFile, 'text/html');
                const lines = article => Array.from(article.querySelectorAll('h2,h3,p,li'), el => el.textContent).join('\n');
                return [lines(file.querySelector('article')), lines(document.querySelector('.board-paper')),
                    document.querySelector('textarea').value];
            });
            assert.equal(summaries[0], summaries[1]);
            assert.equal(summaries[0], summaries[2]);
            await page.getByRole('button', { name: 'Print board summary' }).press('Enter');
            assert.ok(await page.evaluate(() => !calls.length && !document.querySelector('.picture-print-only,.picture-print-hide') &&
                printState.querySelectorAll('.picture-print-only').length === 1));
            if (width === 1280) {
                await page.evaluate(() => document.body.replaceWith(printState));
                const output = path.join(__dirname, 'board-summary-a4.pdf');
                await page.pdf({ path: output, preferCSSPageSize: true, tagged: true });
                const info = execFileSync('pdfinfo', [output], { encoding: 'utf8' });
                assert.match(info, /^Pages:\s+1$/m);
                assert.match(info, /^Page size:.*\(A4\)/m);
                const paper = execFileSync('pdftotext', [output, '-'], { encoding: 'utf8' });
                assert.match(paper, /has not been independently verified/);
                assert.doesNotMatch(paper, /Past reports|Download report|Share a read-only link/);
            }
            await page.close();
        }
        console.log('Chromium ' + browser.version() + ': both viewport captures and one A4 summary passed.');
    } finally { await browser.close(); }
}
render().catch(error => { console.error(error); process.exitCode = 1; });
