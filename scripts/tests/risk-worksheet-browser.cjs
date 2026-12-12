'use strict';

// Local, synthetic proof via the protected bundle and the mounted plan client.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { protectedDashboardApplication } = require('../../api/shared/protectedDashboardApplication');
const { plan } = require('../../test/fixtures/evidenceRegisterPlan');

(async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
    const dir = fs.mkdtempSync('/tmp/risk-sheet-');
    console.log(dir);
    try {
        for (const width of [390, 1280]) {
            const page = await browser.newPage({ locale: 'en-NZ', viewport: { width, height: 900 } });
            const failures = [];
            page.on('pageerror', error => failures.push(error.message));
            await page.route('**/*', route => route.abort());
            await page.setContent('<body><main class="nofries-dashboard"><div class="dashboard-improvement-workspace"></div></main></body>');
            await page.addStyleTag({ path: 'app/dashboard.css' });
            await page.addScriptTag({ content: protectedDashboardApplication() });
            await page.evaluate(async model => {
                const { scope, asOf, planRevision, actions } = model;
                window.calls = [];
                window.print = () => { window.paper = document.querySelector('.picture-print-only').innerText; };
                const client = window.NoFriesImprovementActionPlanClient;
                const host = document.querySelector('.dashboard-improvement-workspace');
                const controller = client.mount(host, {
                    organisationId: scope.organisationId, newId() { throw Error(); }, isCurrent: () => true,
                    riskWorksheet: { organisation: 'Harbour Services', open: window.NoFriesRiskWorksheet.open,
                        current: () => true, readLinks: async () => ({ items: ['Check supplier backups · Recovery guide (1)'] }) },
                    async request(path, body) {
                        window.calls.push([path, body]);
                        const value = path.includes('/plans?') ? { schemaVersion: 1, asOf, scope: { tenantId: scope.tenantId,
                            organisationId: scope.organisationId }, plans: [{ planId: scope.planId, planRevision }], nextAfterPlanId: null }
                            : path.includes('/view?') ? model : { schemaVersion: 1, scope, planRevision, asOf, canWrite: true,
                                ownerChoices: [], actions: actions.map(({ actionId }) => ({ actionId, commands: ['reopen'] })) };
                        return { status: 200, value };
                    }
                });
                if (!await controller.ready) throw Error(host.innerText);
            }, plan());
            page.setDefaultTimeout(3000);
            const click = name => page.getByRole('button', { name, exact: true }).click();
            const field = name => page.getByLabel(name);
            const review = async (on, treatment) => {
                await field('Reviewed by').fill('Ari');
                await field('Reviewed on').fill(on);
                await field('Next review').fill('2027-03-02');
                await field('Treatment decision').fill(treatment);
                await field('Why?').fill('Keep records available.');
            };
            await page.getByText('Prepare risk register').press('Enter');
            await field('What could go wrong?').fill('Work stops during recovery');
            await field('Plan action').selectOption('0');
            assert.equal(await field('Risk owner').inputValue(), 'Recovery lead');
            await field('Monthly review due').selectOption('0');
            await review('2026-11-01', 'Test a restore');
            const fits = () => page.locator('dialog').evaluate(el => el.scrollWidth <= el.clientWidth && document.body.scrollWidth <= innerWidth);
            assert.ok(await fits());
            await page.locator('dialog').evaluate(el => { el.scrollTop = 0; });
            await page.screenshot({ path: dir + '/' + width + '-entry.png' });
            await click('Add to register');
            await click('Review R1');
            await review('2026-10-29', 'Test next month');
            await click('Add review');
            assert.equal(await field('Reviewed on').evaluate(el => el.validity.rangeUnderflow), true);
            await field('Reviewed on').fill('2026-12-01');
            await field('Impact').fill('One day offline');
            await click('Add review');
            await click('Add another risk');
            await field('What could go wrong?').fill('Old accounts remain active');
            await field('Plan action').selectOption('1');
            await field('Risk owner').fill('Team lead');
            await field('Parent risk').selectOption('0');
            await review('2026-12-01', 'Review access');
            await click('Add to register');
            assert.ok(await fits());
            await page.screenshot({ path: dir + '/' + width + '-history.png' });
            await click('Print register');
            const paper = await page.evaluate(() => window.paper);
            assert.match(paper, /Likelihood · Not assessed.*Impact · One day offline/s);
            assert.match(paper, /Earlier review.*Test a restore.*Part of R1/s);
            assert.doesNotMatch(paper, /ev-111|synthetic-plan|Completion|Owner ID/);
            assert.equal(await page.evaluate(() => window.calls.length), 3);
            page.once('dialog', d => d.accept());
            await page.keyboard.press('Escape');
            await click('Prepare risk register');
            assert.equal(await field('What could go wrong?').inputValue(), '');
            assert.deepEqual(failures, []);
            await page.close();
        }
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
