'use strict';

// Run npm run build:static first. Exercise the published homepage and /try rewrite on loopback.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const express = require('express');
const { STORAGE_KEY } = require('../../demo/try/try-demo');

async function checkEntry(browser, origin, width, height) {
    const page = await browser.newPage({ viewport: { width, height }, isMobile: width < 600, hasTouch: width < 600 });
    try {
        page.setDefaultTimeout(8000);
        await page.goto(origin);
        const demo = page.getByRole('link', { name: 'Try the demo' });
        await demo.focus();
        await page.keyboard.press('Enter');
        await page.waitForURL(url => url.pathname === '/try');
        const example = page.getByRole('region', { name: 'Restore a job drawing from backup' });
        await example.waitFor();
        assert.match(await example.innerText(), /Brightwater Joinery · Fictional July check/);
        assert.match(await example.textContent(), /Example owner\s*Office manager/);
        assert.match(await example.textContent(), /Example proof\s*Test note, 20 October/);
        const bounds = await example.boundingBox();
        assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= height, 'whole example fits in the first viewport');
        const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
        assert.ok(await fits(), 'opening view reflows');
        const banner = page.getByRole('region', { name: 'About this demo' });
        assert.match(await banner.innerText(), /Demo answers stay in this browser and are not copied to a new account\./);
        const bannerBounds = await banner.boundingBox();
        assert.ok(bannerBounds.y + bannerBounds.height <= height, 'save guidance and account link fit in the first viewport');
        assert.equal(await page.getByRole('link', { name: 'Create your account' }).getAttribute('href'), '/login?intent=create');

        const find = example.getByRole('link', { name: 'Find the gap' });
        await find.focus();
        assert.ok(await find.evaluate(link => link === document.activeElement && link.matches(':focus-visible')));
        if (process.env.NOFRIES_TRY_DEMO_SCREENSHOTS) {
            fs.mkdirSync(process.env.NOFRIES_TRY_DEMO_SCREENSHOTS, { recursive: true });
            await page.screenshot({ path: path.join(process.env.NOFRIES_TRY_DEMO_SCREENSHOTS, width + '-after.png') });
        }
        await page.keyboard.press('Enter');
        const gap = page.locator('.picture-top-gap[data-gap-item="NF-NCSC-MCSS-DR-01-Q2"]:focus');
        await gap.waitFor();
        assert.match(await gap.innerText(), /Data Recovery: restore tests/);
        assert.equal(await page.getByRole('button', { name: 'View results' }).count(), 0);
        assert.ok(await fits());
        await gap.getByRole('link', { name: /completed action/ }).press('Enter');
        const done = page.locator('details[open] .try-demo-restore');
        assert.match(await done.innerText(), /Test the recovery of a backup[\s\S]*Office manager[\s\S]*20 Oct 2026/);
        assert.ok(await fits());
        await page.getByRole('link', { name: 'See the proof for the drawing' }).press('Enter');
        await page.locator('.evidence-table').waitFor();
        assert.match(await page.locator('.try-demo-restore').innerText(), /Test the recovery of a backup.*20 October 2026.*eight minutes/);
        assert.ok(await page.getByRole('button', { name: /Download file/ }).isDisabled());
        assert.ok(await fits());
        await page.getByRole('link', { name: 'See the December board report' }).press('Enter');
        await page.getByRole('heading', { name: 'Board summary', exact: true }).waitFor();
        assert.equal(await page.evaluate(() => location.hash), '#board-reports');
        assert.equal(await page.locator('h1:focus').innerText(), 'Board Reports');
        const paper = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Board summary', exact: true }) });
        assert.match(await paper.innerText(), /Brightwater Joinery \(fictional\) · NCSC cyber check · 1 December 2026/);
        assert.match(await paper.innerText(), /62–75%/);
        assert.ok(await fits(), 'sample report reflows');
        if (width === 390 && process.env.NOFRIES_TRY_DEMO_SCREENSHOTS) {
            await paper.screenshot({ path: path.join(process.env.NOFRIES_TRY_DEMO_SCREENSHOTS, '390-december-report.png') });
        }
        assert.ok(await example.isHidden());
        await page.goBack();
        await page.locator('.evidence-table').waitFor();
        await page.getByRole('link', { name: 'Back to the drawing example' }).press('Enter');
        await page.locator('#try-demo-find:focus').waitFor();
        await example.waitFor();
        assert.equal(await page.evaluate(key => localStorage.getItem(key), STORAGE_KEY), null, 'reading the example records no answers');
    } finally {
        await page.close();
    }
}

(async () => {
    const dist = path.resolve(__dirname, '../../dist');
    const config = JSON.parse(fs.readFileSync(path.join(dist, 'staticwebapp.config.json'), 'utf8'));
    const demo = config.routes.find(route => route.route === '/try');
    const app = express();
    app.use((_req, res, next) => { res.set(config.globalHeaders); next(); });
    app.get('/try', (_req, res) => res.set(demo.headers).sendFile(path.join(dist, demo.rewrite)));
    app.use(express.static(dist));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined });
    try {
        const origin = 'http://127.0.0.1:' + server.address().port;
        for (const [width, height] of [[390, 844], [1280, 900], [375, 812]]) {
            await checkEntry(browser, origin, width, height);
        }
        console.log('Homepage → finding → action → proof → sample board report → Back passed at 390px, 1280px and 375px.');
    } finally {
        await browser.close();
        server.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
