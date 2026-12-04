'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { fixture } = require('../../test/fixtures/paidResults');
const { NCSC_V2_CONTEXT } = require('../../api/shared/assessmentEngine/ncscProfileSet');
const { createNistNcscCrosswalkV2 } = require('../../api/shared/assessmentEngine/nistNcscCrosswalkV2');

async function run() {
    const { record, publication } = fixture(false), profileRef = NCSC_V2_CONTEXT.profileRef;
    const links = createNistNcscCrosswalkV2().records.filter(row => row.target?.questionId && row.relationship !== 'no_match')
        .map(row => ({ ncscItemId: row.source.questionId, itemId: row.target.questionId, relationship: row.relationship }));
    const changed = links[0].ncscItemId;
    const expected = new Set(links.filter(row => row.ncscItemId === changed).map(row => row.itemId)).size;
    const source = { assessmentId: 'before', profileRef, status: 'submitted', responses: [{ itemId: changed, optionId: 'no' }],
        submission: { evaluation: { provenance: { organisationId: 'fictional-org' } } } };
    const receipt = { schemaVersion: 1, action: 'amend', supersedesAssessmentId: 'before',
        assessment: { ...source, assessmentId: 'after', responses: [{ itemId: changed, optionId: 'yes' }] } };
    const history = { schemaVersion: 1, current: record.assessment, ncscLinks: { ncscProfileRef: profileRef, links: [...links, links[0]] } };
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium' });
    try {
        for (const width of [375, 390, 1280]) {
            const page = await browser.newPage({ viewport: { width, height: 900 } });
            await page.setContent('<!doctype html><html lang="en"><title>Fictional outcomes</title><body class="nofries-dashboard"><main class="dashboard-main"></main></body></html>');
            await page.addStyleTag({ path: 'app/dashboard.css' });
            for (const name of ['paidResults','paidRelatedOutcomes']) await page.addScriptTag({ path: 'api/shared/protectedAssets/' + name + '.js' });
            await page.evaluate(async data => {
                const root = document.querySelector('main'), original = root.innerHTML;
                const calls = [];
                const settings = { ...data, results: NoFriesPaidResults, organisationId: 'fictional-org', session: {},
                    host: { live: () => true, request: async (...args) => { calls.push(args); return data.history; } } };
                for (const alternate of [{}, { session: { liveAssessmentAvailable: true }, organisationId: 'different' },
                    { session: { liveAssessmentAvailable: true }, host: { ...settings.host, live: () => false } }]) {
                    await NoFriesRelatedOutcomes.mount(root, { ...settings, ...alternate });
                    if (calls.length || root.innerHTML !== original) throw Error('Unexpected paid access');
                }
                settings.session.liveAssessmentAvailable = true;
                await NoFriesRelatedOutcomes.mount(root, settings);
                if (JSON.stringify(calls) !== JSON.stringify([['/assessments?view=current']])) throw Error('Unexpected request');
            }, { publication, history, source, next: receipt.assessment });
            await page.keyboard.press('Tab'); await page.keyboard.press('Enter');
            const heading = page.getByRole('heading', { name: 'Related NIST outcomes' });
            assert.ok(await heading.evaluate(el => document.activeElement === el));
            assert.equal(await page.getByRole('listitem').count(), expected);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            if (process.env.NOFRIES_RELATED_SCREENSHOTS) await page.screenshot({
                path: path.join(process.env.NOFRIES_RELATED_SCREENSHOTS, 'related-' + width + '.png') });
            await page.close();
        }
    } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
