'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const origin = 'https://nofries.invalid';

function fixtureTls() {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'supplier-review-test-'));
    const key = path.join(directory, 'key.pem');
    const cert = path.join(directory, 'cert.pem');
    try {
        execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=nofries.invalid',
            '-keyout', key, '-out', cert, '-days', '1', '-addext', 'subjectAltName=DNS:nofries.invalid'], { stdio: 'ignore' });
        return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
}

async function checkWidth(browser, fixture, width, revoke) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, ignoreHTTPSErrors: true });
    try {
        const split = fixture.cookie.indexOf('=');
        await context.addCookies([{ name: fixture.cookie.slice(0, split), value: fixture.cookie.slice(split + 1),
            url: origin, secure: true, httpOnly: true, sameSite: 'Lax' }]);
        await context.route('**/*', route => {
            const request = route.request();
            const url = new URL(request.url());
            const read = request.method() === 'GET';
            const save = request.method() === 'POST' && url.pathname === '/api/dashboard/tools/supplier-review';
            return url.origin === origin && (read || save) ? route.continue() : route.abort();
        });
        const page = await context.newPage();
        await page.clock.install({ time: new Date(fixture.state.now) });
        await page.goto(origin + '/dashboard#overview');
        await page.waitForFunction(() => document.body.dataset.dashboardState === 'ready');
        const link = page.locator('a[href="#supplier-review"]:visible').first();
        if (width === 390) await page.getByRole('button', { name: 'All pages' }).click();
        if (width === 390) await page.getByRole('dialog').getByRole('link', { name: 'App and supplier reviews', exact: true }).click();
        else await link.click();
        if (!revoke) {
            await page.getByRole('button', { name: 'Download register' }).waitFor();
            assert.equal(await page.getByRole('button', { name: 'Add review' }).count(), 0);
            assert.equal(await page.getByRole('link', { name: 'Open AI tool register' }).count(), 0);
            return;
        }
        await page.getByRole('button', { name: 'Add review' }).click();
        const scope = { Vendor: 'Harbour Example', Product: 'Canvas', Plan: 'Team', Instance: 'Lab ' + width,
            'Intended use': 'Fictional workshop equipment' };
        for (const [name, value] of Object.entries(scope)) await page.getByRole('textbox', { name, exact: true }).fill(value);
        const risk = { tier: 'high', ownerRole: 'privacy_officer', cadence: 'quarterly',
            dataShared: ['personal', 'health'], nextReview: '2026-09-02' };
        await page.getByLabel('Risk tier').selectOption(risk.tier);
        await page.getByLabel('Owner role').selectOption(risk.ownerRole);
        await page.getByLabel('Review frequency').selectOption(risk.cadence);
        await page.getByLabel('Next review').fill(risk.nextReview);
        const data = page.getByRole('group', { name: 'Data shared', exact: true });
        await data.getByLabel('None').check();
        await data.getByLabel('Personal').check();
        await data.getByLabel('Health').check();
        assert.equal(await data.getByLabel('None').isChecked(), false);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (process.env.NOFRIES_SUPPLIER_REVIEW_SCREENSHOTS) {
            await page.screenshot({ path: path.join(process.env.NOFRIES_SUPPLIER_REVIEW_SCREENSHOTS, 'risk-form-' + width + '.png'), fullPage: true });
        }
        await page.getByText('Vendor evidence', { exact: true }).click();
        const identity = page.locator('details').filter({ has: page.getByText('Vendor evidence', { exact: true }) }).getByRole('group', { name: 'Identity', exact: true });
        await identity.getByLabel('Evidence result').selectOption('pass');
        await identity.getByLabel('Reviewed on').fill('2026-08-01');
        await identity.getByLabel('Review due').fill('2026-09-01');
        await page.getByLabel('Reviewer decision').selectOption('needs_review');
        await page.getByRole('button', { name: 'Save review' }).click();
        await page.getByText('Review saved.', { exact: true }).waitFor();
        await page.reload();
        await page.getByRole('button', { name: 'Next review', exact: true }).click();
        await page.getByLabel('Filter reviews').fill('Not a real role');
        await page.getByText('No matching reviews.', { exact: true }).waitFor();
        await page.getByLabel('Filter reviews').fill('Overdue');
        const caption = page.getByText('Reviews by vendor, product, plan and instance', { exact: true });
        assert.ok(await caption.evaluate(element => element.clientWidth > 180));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (process.env.NOFRIES_SUPPLIER_REVIEW_SCREENSHOTS) {
            await page.screenshot({ path: path.join(process.env.NOFRIES_SUPPLIER_REVIEW_SCREENSHOTS, 'risk-list-' + width + '.png'), fullPage: true });
        }
        await page.getByRole('button', { name: 'Lab ' + width }).click();
        assert.ok(await page.getByText('Next review · 2026-09-02 · Overdue · Quarterly').isVisible());
        assert.ok(await page.getByText('Data shared · Personal, Health').isVisible());
        if (process.env.NOFRIES_SUPPLIER_REVIEW_SCREENSHOTS) {
            await page.screenshot({ path: path.join(process.env.NOFRIES_SUPPLIER_REVIEW_SCREENSHOTS, 'risk-review-' + width + '.png'), fullPage: true });
        }
        assert.ok(await page.getByText('Reviewer decision: Needs review').isVisible());
        await page.getByText('Vendor evidence · 0% coverage · Score withheld', { exact: true }).click();
        assert.ok(await page.getByText(/Identity \(25%\) · Stale/).isVisible());
        assert.ok(await page.locator('details[open]').getByText(/Recovery \(15%\) · Unknown/).isVisible());
        if (process.env.NOFRIES_SUPPLIER_REVIEW_SCREENSHOTS) {
            await page.screenshot({ path: path.join(process.env.NOFRIES_SUPPLIER_REVIEW_SCREENSHOTS, 'paid-review-' + width + '.png') });
        }
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        const questions = page.getByText('Prepare supplier questions', { exact: true });
        await questions.click();
        const draft = page.getByRole('textbox', { name: 'Questions for the supplier' });
        const topics = page.getByRole('group', { name: 'Topics', exact: true }).getByRole('checkbox');
        assert.equal(await topics.count(), 5);
        assert.ok(await topics.first().isChecked());
        const original = await draft.inputValue();
        assert.match(original, /multi-factor authentication/);
        for (const detail of [risk.tier, risk.cadence, risk.ownerRole, 'privacy officer', risk.nextReview, 'health']) {
            assert.ok(!original.toLowerCase().includes(detail));
        }
        for (const value of [...Object.values(scope), 'Needs review', '2026-09-01']) assert.ok(!original.includes(value));
        const selectDraft = page.getByRole('button', { name: 'Select questions', exact: true });
        await selectDraft.click();
        assert.equal(await draft.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), original);
        for (const topic of await topics.all()) await topic.uncheck();
        assert.equal(await draft.inputValue(), '');
        assert.ok(await selectDraft.isDisabled());
        await topics.last().check();
        assert.match(await draft.inputValue(), /1\. When did you last test a restore/);
        assert.doesNotMatch(await draft.inputValue(), /multi-factor authentication/);
        await questions.scrollIntoViewIfNeeded();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (process.env.NOFRIES_SUPPLIER_REVIEW_SCREENSHOTS) {
            await page.screenshot({ path: path.join(process.env.NOFRIES_SUPPLIER_REVIEW_SCREENSHOTS, 'questions-' + width + '.png'), fullPage: true });
        }
        await questions.click();
        await page.getByRole('button', { name: 'Edit review' }).click();
        assert.equal(await page.getByRole('textbox', { name: 'Plan', exact: true }).evaluate(el => el.readOnly), true);
        await page.getByLabel('Reviewer decision').selectOption('approved_with_restrictions');
        await page.getByRole('button', { name: 'Save review' }).click();
        await page.getByText('Reviewer decision: Approved with restrictions').waitFor();
        await page.getByRole('button', { name: 'Archive review' }).click();
        if (width === 390) {
            const gate = Promise.withResolvers();
            await page.route(origin + '/api/dashboard/tools/supplier-review', async route => {
                await gate.promise; await route.continue();
            }, { times: 1 });
            try {
                await page.getByRole('button', { name: 'Confirm archive' }).click();
                assert.equal(await page.getByRole('button', { name: 'Cancel', exact: true }).isDisabled(), true);
                assert.equal(await page.getByRole('button', { name: 'Confirm archive' }).isDisabled(), true);
            } finally { gate.resolve(); }
        } else await page.getByRole('button', { name: 'Confirm archive' }).click();
        await page.getByText('Review archived.').waitFor();
        await page.reload();
        await page.getByText('No recorded reviews for this organisation.').waitFor();
        const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download register' }).click()]);
        const exported = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
        assert.equal(exported.organisationId, fixture.binding.scope.organisationId);
        assert.deepEqual(exported.records.find(item => item.review.instance === scope.Instance).review.risk, risk);
        assert.ok(exported.records.some(item => item.archived && item.review.instance === scope.Instance));
        if (width === 1440) {
            let unexpectedDownload = false;
            page.on('download', () => { unexpectedDownload = true; });
            const endpoint = origin + '/api/dashboard/tools/supplier-review';
            await page.route(endpoint, async route => {
                await revoke();
                await route.continue();
            }, { times: 1 });
            const [denied] = await Promise.all([page.waitForResponse(endpoint),
                page.getByRole('button', { name: 'Download register' }).click()]);
            assert.equal(denied.status(), 403);
            await page.getByRole('button', { name: 'Download register' }).waitFor({ state: 'detached' });
            assert.equal(unexpectedDownload, false);
        }
        console.log(width + 'px paid dashboard menu, save, reload, edit, archive and scoped export passed');
    } finally {
        await context.close();
    }
}

module.exports = async function checkDashboard(fixture, revoke) {
    const server = https.createServer(fixtureTls(), fixture.app).listen(443, '127.0.0.1');
    await once(server, 'listening');
    try {
        const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
            args: ['--no-proxy-server', '--host-resolver-rules=MAP nofries.invalid 127.0.0.1'] });
        try {
            for (const width of (revoke ? [390, 1280, 1440] : [1280])) await checkWidth(browser, fixture, width, revoke);
        } finally { await browser.close(); }
    } finally { await new Promise(resolve => server.close(resolve)); }
};
