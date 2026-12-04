'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
async function run() {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium' });
    try {
        for (const width of [375, 390, 1280]) {
            const page = await browser.newPage({ viewport: { width, height: 900 } });
            await page.setContent('<!doctype html><html lang="en"><title>Fictional changes</title><body class="nofries-dashboard"><main class="dashboard-main"></main></body></html>');
            await page.addStyleTag({ path: 'app/dashboard.css' });
            await page.addScriptTag({ path: 'api/shared/protectedAssets/ncscChanges.js' });
            await page.evaluate(() => {
                window.calls = [];
                const main = document.querySelector('main');
                window.context = { session: {}, isCurrent: () => true, metadata: {
                    questions: [{ id: 'q', prompt: 'Do you test your backups?' }],
                    responseOptions: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }]
                }, client: { async live(query) {
                    calls.push(query);
                    return { changes: [{ changedAt: '2026-01-02T10:00:00Z', byYou: !query.before,
                        supersedesAssessmentId: 'prior', answers: [{ itemId: 'q', from: 'no', to: 'yes' }] }], more: !query.before };
                } } };
                const original = main.outerHTML;
                NoFriesNcscChanges.mount(main, context);
                if (original !== main.outerHTML || calls.length) throw Error('Flag-off parity');
                context.session.liveAssessmentAvailable = true;
                NoFriesNcscChanges.mount(main, context);
            });
            await page.keyboard.press('Tab');
            await page.keyboard.press('Enter');
            await page.getByRole('heading', { name: /Someone in your organisation/ }).waitFor();
            assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H4');
            assert.deepEqual(await page.evaluate(() => calls), [{ view: 'history' }, { view: 'history', before: 'prior' }]);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            if (process.env.NOFRIES_CHANGES_SCREENSHOTS) await page.screenshot({
                path: path.join(process.env.NOFRIES_CHANGES_SCREENSHOTS, 'changes-' + width + '.png') });
            await page.evaluate(async () => {
                let resolve;
                context.client.live = () => new Promise(r => { resolve = r; });
                NoFriesNcscChanges.mount(document.querySelector('main'), context);
                context.isCurrent = () => false;
                context.session.liveAssessmentAvailable = false;
                resolve({ changes: [], more: false });
                await Promise.resolve();
                if (document.querySelector('main').children.length) throw Error('Stale response');
            });
            await page.close();
        }
    } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
