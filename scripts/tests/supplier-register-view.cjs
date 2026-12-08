'use strict';

// Component fixture only. The paid HTTP acceptance cases exercise generation, role and plan in PostgreSQL.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

async function run() {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
    try {
        for (const width of [390, 1280, 1440]) {
            const page = await browser.newPage({ viewport: { width, height: 900 } });
            await page.route('**/*', request => request.abort());
            await page.setContent('<main id="register"></main>');
            const root = path.resolve(__dirname, '../..');
            await page.addStyleTag({ content: fs.readFileSync(path.join(root, 'app/dashboard.css'), 'utf8') });
            for (const source of ['api/shared/supplierReview/record.js', 'api/shared/protectedAssets/supplierReviewRegister.js']) {
                await page.addScriptTag({ path: path.join(root, source) });
            }
            await page.evaluate(() => {
                window.NoFriesSupplierReviewRegister.mount(document.querySelector('#register'), {
                    asOf: '2026-12-09', canWrite: true, records: [], async save(id, payload) {
                        return { recordId: id || 'synthetic-' + payload.instance, payload, archived: false };
                    }
                });
            });
            await page.getByRole('button', { name: 'Add review' }).click();
            const values = { Vendor: 'Harbour Example', Product: 'Canvas', Plan: 'Team', Instance: 'Workshop',
                'Intended use': 'Drafting fictional instructions' };
            for (const [field, value] of Object.entries(values)) await page.getByRole('textbox', { name: field, exact: true }).fill(value);
            await page.getByText('Vendor evidence', { exact: true }).click();
            const identity = page.locator('details').first().getByRole('group', { name: 'Identity', exact: true });
            await identity.getByLabel('Evidence result').selectOption('pass');
            await identity.getByLabel('Reviewed on').fill('2026-10-01');
            await identity.getByLabel('Review due').fill('2026-12-01');
            await page.getByLabel('Reviewer decision').selectOption('approved_with_restrictions');
            await page.getByRole('button', { name: 'Save review' }).click();
            await page.getByText('Review saved.', { exact: true }).waitFor();
            await page.getByText('Vendor evidence · 0% coverage · Score withheld', { exact: true }).click();
            assert.ok(await page.getByText(/Identity \(25%\) · Stale/).isVisible());
            await page.getByRole('button', { name: 'Back to reviews' }).click();
            await page.getByRole('button', { name: 'Instance', exact: true }).click();
            assert.equal(await page.locator('[aria-sort]').innerText(), 'Instance');
            await page.getByRole('button', { name: 'Workshop' }).click();
            await page.getByRole('button', { name: 'Edit review' }).click();
            assert.equal(await page.getByLabel('Reviewer decision').inputValue(), 'approved_with_restrictions');
            await page.getByRole('button', { name: 'Cancel' }).click();
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
            await page.close();
            console.log(width + 'px local register view passed');
        }
    } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
