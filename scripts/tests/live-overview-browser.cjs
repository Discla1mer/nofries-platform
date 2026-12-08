'use strict';

// Isolated component review. The normal Overview mount gets fictional data and no transport.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const { liveOverviewFixture } = require('../../test/fixtures/liveOverview');

async function main() {
    const fixture = liveOverviewFixture();
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium' });
    try {
        const out = process.env.NOFRIES_LIVE_OVERVIEW_SCREENSHOTS;
        if (out) await fs.mkdir(out, { recursive: true });
        for (const width of [375, 390, 1280]) {
            const page = await browser.newPage({ viewport: { width, height: 900 } });
            const requests = [], errors = [];
            await page.route('**/*', route => { requests.push(route.request().url()); return route.abort(); });
            page.on('pageerror', error => errors.push(error.message));
            await page.setContent('<!doctype html><html lang="en-NZ"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Fictional NCSC Overview</title><body class="nofries-dashboard"><main></main></body></html>');
            await page.addStyleTag({ path: 'app/dashboard.css' });
            for (const name of ['checkHeadlines', 'ncscQuestionnaire', 'organisationPicture']) {
                await page.addScriptTag({ path: 'api/shared/protectedAssets/' + name + '.js' });
            }
            for (const source of ['draft', 'submitted']) {
                await page.evaluate(({ fixture, source }) => {
                    const detail = fixture[source];
                    window.selections = [];
                    window.mountGrid = openCategory => NoFriesOrganisationPicture.mount(document.querySelector('main'), {
                        metadata: fixture.metadata, organisationId: fixture.organisationId, liveAssessmentAvailable: true,
                        client: { list: async () => ({ assessments: [detail], nextAfterAssessmentId: null }),
                            read: async () => ({ assessment: detail }) }, openCategory
                    });
                    window.mountGrid();
                }, { fixture, source });
                const grid = page.getByRole('region', { name: 'NCSC categories' });
                await grid.waitFor();
                assert.equal(await grid.getByRole('article').count(), 5);
                assert.equal(await grid.locator('button:disabled').count(), 5);
                assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
                if (out) await grid.screenshot({ path: path.join(out, source + '-' + width + '.png') });
            }
            // A2's adapter is represented only by a spy. Native controls deliver Enter and Space in DOM order.
            await page.evaluate(() => window.mountGrid(selection => window.selections.push(selection)));
            const updates = page.locator('.picture-live-grid button');
            await updates.first().focus();
            for (let i = 0; i < 5; i++) {
                assert.equal(await updates.nth(i).evaluate(button => document.activeElement === button), true);
                await page.keyboard.press(i % 2 ? 'Space' : 'Enter');
                await page.keyboard.press('Tab');
            }
            assert.deepEqual(await page.evaluate(() => window.selections.map(row => row.domainId)), fixture.metadata.domains.map(d => d.id));
            assert.deepEqual(requests, []);
            assert.deepEqual(errors, []);
            console.log(width + 'px: draft and submitted views, keyboard and reflow passed');
            await page.close();
        }
    } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
