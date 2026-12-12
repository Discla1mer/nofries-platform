'use strict';

// Run with Playwright on NODE_PATH and CHROMIUM_EXECUTABLE_PATH set if needed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { startFixture } = require('./paid-picker-fixture.cjs');
const { protectedDashboardApplication } = require('../../api/shared/protectedDashboardApplication');
const app = require('../../server');

async function run() {
    const fixture = await startFixture(process.cwd(), 'consultant', true, false);
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium' });
    const server = app.listen(0, '127.0.0.1');
    try {
        await require('node:events').once(server, 'listening');
        const origin = 'http://127.0.0.1:' + server.address().port;
        const customer = fixture.accounts[0];
        const bundle = protectedDashboardApplication();
        for (const width of [375, 1280]) {
            const page = await browser.newPage({ viewport: { width, height: 830 } });
            page.setDefaultTimeout(5000);
            const errors = [];
            page.on('pageerror', error => errors.push(error));

            let mode = 'consultant', reads = 0;
            await page.route('**/*', async route => {
                const request = route.request();
                const url = new URL(request.url());
                assert.equal(url.origin, origin);
                assert.equal(request.method(), 'GET');
                if (url.pathname === '/api/dashboard/session') {
                    reads++;
                    if (mode === 'signed-out') return route.fulfill({ status: 401, json: { code: 'dashboard_session_required' } });
                    return route.fulfill({ json: { schemaVersion: 1, authenticated: true, purpose: 'customer',
                        accountType: mode === 'company' ? 'company' : 'consultant', accountLabel: 'fixture@example.test',
                        ...(mode === 'consultant' ? { workQueueAvailable: true } : {}),
                        generation: (mode === 'changed' && reads > 1 ? '2' : '1').repeat(64),
                        selectedBindingId: customer.bindingId, expiresAt: new Date(Date.now() + 600000).toISOString() } });
                }
                if (url.pathname === '/api/dashboard/bootstrap') {
                    assert.equal(request.headers()['x-nofries-dashboard-generation'], '1'.repeat(64));
                    return route.fulfill({ json: customer.model });
                }
                if (url.pathname === '/api/dashboard/app.js') return route.fulfill({ contentType: 'application/javascript', body: bundle });
                if (url.pathname === '/api/dashboard/dashboard.css') return route.fulfill({ contentType: 'text/css', path: 'app/dashboard.css' });
                if (url.pathname.startsWith('/api/dashboard/')) return route.fulfill({ response: await route.fetch({ url: fixture.origin + url.pathname + url.search }) });
                if (url.pathname === '/fixture-error') return route.fulfill({ status: 500, contentType: 'text/html', body: fs.readFileSync('dist/error.html', 'utf8') });
                return route.continue();
            });
            for (const path of ['/dashboard/does-not-exist', '/page-missing', '/fixture-error']) {
                mode = path === '/page-missing' ? 'company' : 'consultant';
                const response = await page.goto(origin + path);
                assert.equal(response.status(), path === '/fixture-error' ? 500 : 404);
                await page.locator('#dashboardAccountToggle').waitFor();
                assert.equal(await page.locator('.dashboard-topbar strong').innerText(), customer.model.context.displayName);
                assert.equal(await page.locator('.dashboard-rail').isVisible(), width === 1280);
                assert.equal(await page.locator('.dashboard-mobile-nav').isVisible(), width === 375);
                assert.equal(await page.locator('.consultant-navigation').isVisible(), mode === 'consultant');
                assert.equal(await page.getByText('Log in', { exact: true }).count(), 0);
                assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
                for (const selector of ['.dashboard-topbar strong', '.consultant-navigation a', '#dashboardAccountToggle']) {
                    for (const node of await page.locator(selector).all()) {
                        assert.ok(await node.evaluate(el => {
                            const box = el.getBoundingClientRect();
                            return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
                        }), selector);
                    }
                }
                const text = await page.locator('main').innerText();
                const reference = text.match(/NF-[A-F0-9]{16}/)[0];
                assert.ok((await page.locator('main a[href^="/report.html"]').getAttribute('href')).endsWith('&reportReference=' + reference));
                assert.equal(await page.locator('.dashboard-rail [data-module="overview"]').getAttribute('href'), '/dashboard#overview');
                await page.getByText('Back to your dashboard').click();
                await page.locator('.dashboard-topbar strong').waitFor();
                assert.equal(await page.locator('.dashboard-topbar strong').innerText(), customer.model.context.displayName);
                assert.equal(new URL(page.url()).pathname, '/dashboard');
            }
            for (mode of ['changed', 'signed-out']) {
                reads = 0;
                const response = await page.goto(origin + '/dashboard/missing');
                assert.equal(response.status(), 404);
                await page.waitForLoadState('networkidle');
                assert.equal(reads, mode === 'changed' ? 2 : 1);
                assert.equal(await page.locator('#dashboardAccountToggle').count(), 0);
                const text = await page.locator('body').innerText();
                assert.ok(!text.includes(customer.model.context.displayName) && !text.includes('fixture@example.test'));
                assert.match(text, /Log in/);
                assert.doesNotMatch(text, /NF-/);
            }
            assert.deepEqual(errors, []);
            await page.close();
        }
    } finally {
        server.close();
        await browser.close();
        await fixture.close();
    }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
