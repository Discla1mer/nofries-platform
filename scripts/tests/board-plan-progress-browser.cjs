'use strict';

// Run with an installed Playwright and Chromium. All page data is fictional.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const demo = require('../../demo/try/try-demo');

const root = path.resolve(__dirname, '../..');
const fixture = demo.createServer(() => '2026-12-04T00:00:00Z');
const { metadata } = fixture;
const detail = fixture.route('/api/dashboard/ncsc/assessments/' + demo.EARLIER_ID, {}).response.body.assessment;
const actions = detail.responses.filter(row => !['yes', 'unknown'].includes(row.optionId)).map((row, i) => ({
    itemId: row.itemId, controlId: metadata.questions.find(q => q.id === row.itemId).controlId, kind: 'implementation',
    status: row.itemId.includes('-PM-') ? 'completed' : i === 0 ? 'in_progress' : 'open',
    owner: i < 4 ? 'Workshop lead' : null, dueDate: i < 4 ? '2026-12-15' : null
}));
const out = process.env.NOFRIES_BOARD_SCREENSHOTS;
const liveAssessmentAvailable = process.env.NOFRIES_BOARD_LIVE === '1';
const baseline = process.env.NOFRIES_BOARD_BASELINE === '1';

async function run() {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium' });
    try {
        if (out) fs.mkdirSync(out, { recursive: true });
        for (const width of [375, 390, 1280]) {
            const page = await browser.newPage({ viewport: { width, height: width === 375 ? 812 : 844 } });
            const origin = 'https://workshop.test';
            const styles = ['style.css', 'home.css', 'board-paper.css', 'app/dashboard.css'];
            const assets = new Set([...styles, 'images/paper-texture.webp',
                'assets/fonts/fraunces-latin-opsz-normal.woff2', 'assets/fonts/fraunces-latin-opsz-italic.woff2']);
            await page.route('**/*', route => {
                const url = new URL(route.request().url());
                if (url.origin !== origin) return route.abort();
                const file = url.pathname.slice(1);
                if (assets.has(file)) return route.fulfill({ path: path.join(root, file) });
                if (file !== 'dashboard') return route.abort();
                return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="en-NZ"><meta charset="utf-8">' +
                    '<title>Board paper</title>' + styles.map(file => '<link rel="stylesheet" href="/' + file + '">').join('') +
                    '<body class="nofries-dashboard"><main class="dashboard-main"></main></body></html>' });
            });
            await page.goto(origin + '/dashboard#overview');
            for (const file of ['checkHeadlines', 'ncscQuestionnaire', 'organisationPicture']) {
                await page.addScriptTag({ path: path.join(root, 'api/shared/protectedAssets', file + '.js') });
            }
            await page.evaluate(({ metadata, detail, actions, organisationId, liveAssessmentAvailable }) => {
                Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.copied = value; } } });
                window.print = () => { window.printed = document.querySelector('.picture-print-only').outerHTML; };
                NoFriesOrganisationPicture.mount(document.querySelector('main'), {
                    metadata, organisationId, liveAssessmentAvailable, displayName: 'Fictional workshop',
                    client: { list: async () => ({ assessments: [detail], nextAfterAssessmentId: null }),
                        read: async () => ({ assessment: detail }) },
                    readBoardPlan: async () => actions, openAction: async () => false
                });
            }, { metadata, detail, actions, liveAssessmentAvailable, organisationId: demo.ORGANISATION_ID });
            await page.getByText('Copy or print a summary', { exact: true }).press('Enter');
            // #1097: the paper report is open by default.
            assert.equal(await page.locator('.board-paper-preview').evaluate(node => node.open), true);
            const paper = page.locator('.board-paper');
            const next = paper.getByRole('heading', { name: 'Next steps' });
            await page.evaluate(() => document.fonts.ready);
            await next.evaluate(node => window.scrollBy({ top: node.getBoundingClientRect().top - 32, behavior: 'instant' }));
            const y = (await next.boundingBox()).y;
            assert.ok(y >= -1 && y < 220, 'Next steps is visible at ' + y);
            if (out && liveAssessmentAvailable) await paper.locator('header').screenshot({ path: path.join(out, 'answers-as-at-' + width + '.png') });
            if (out && !liveAssessmentAvailable) await page.screenshot({ path: path.join(out, 'board-' + width + '.png') });
            await page.getByRole('button', { name: 'Copy board summary' }).press('Enter');
            await page.getByRole('button', { name: 'Print board summary' }).press('Enter');
            const time = paper.locator('time');
            assert.equal(await time.getAttribute('datetime'), detail.submission.submittedAt);
            const dateLabel = await time.innerText();
            assert.ok(dateLabel.startsWith(liveAssessmentAvailable ? 'Answers as at ' : 'Assessment date: '));
            assert.ok(await page.evaluate(label => window.printed.includes(label), dateLabel));
            assert.ok(await page.evaluate(label => window.copied.includes(label),
                liveAssessmentAvailable ? dateLabel : dateLabel.replace('Assessment date:', 'Assessed:')));
            if (baseline) {
                assert.equal(await paper.locator('p.board-paper-next').count(), 1);
                assert.match(await paper.locator('p.board-paper-next').innerText(), /12\./);
            } else {
                const groups = [['Completed (1)', 1], ['In progress (1)', 1], ['Open (10)', 10]];
                for (const [name, count] of groups) {
                    const list = paper.getByRole('list', { name, exact: true });
                    assert.deepEqual(await list.getByRole('listitem').first().getByRole('term').allTextContents(), ['Owner', 'Due']);
                    assert.equal(await list.getByRole('listitem').count(), count);
                    assert.ok(await page.evaluate(name => window.copied.includes(name) && window.printed.includes(name), name));
                }
                assert.match(await paper.getByRole('list', { name: 'Completed (1)', exact: true }).innerText(), /password/i);
            }
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            if (out && !liveAssessmentAvailable && width === 1280) {
                await page.evaluate(() => { document.body.innerHTML = window.printed; });
                await page.pdf({ path: path.join(out, 'board-paper.pdf'), preferCSSPageSize: true, tagged: true });
            }
            await page.close();
        }
    } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
