'use strict';

// Two local, synthetic captures of the Services presentation. No login or external requests.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fixture } = require('../../test/fixtures/dashboardFixture');
const { projectDashboard } = require('../../api/shared/appLifecycle/dashboardProjection');
const root = path.resolve(__dirname, '../..');
const out = process.argv[2];
if (!out) throw new Error('Pass an output directory for the 390px and 1280px captures.');
const read = file => fs.readFileSync(path.join(root, file));
const model = projectDashboard(fixture({ name: 'Harbour Workshop Test', service: 'managed_endpoint' }));
const template = read('app/dashboard.html').toString();
const files = new Map(['/home.css', '/style.css', '/board-paper.css', '/app/dashboard.css',
    '/assets/fonts/fraunces-latin-opsz-normal.woff2', '/assets/fonts/fraunces-latin-opsz-italic.woff2',
    '/images/paper-texture.webp', '/images/nofrieslogo.png', '/images/nofries-mark-large.webp'
].map(name => [name, name.slice(1)]));
async function run() {
    fs.mkdirSync(out, { recursive: true });
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined });
    try {
        for (const width of [390, 1280]) {
            const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 850 } });
            const api = [], errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.route('**/*', async route => {
                const url = new URL(route.request().url());
                if (url.origin !== 'http://fixture.test') return route.abort();
                if (url.pathname.startsWith('/api/')) api.push(url.pathname);
                if (url.pathname === '/dashboard') return route.fulfill({ contentType: 'text/html',
                    body: template.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
                        .replace('</head>', '<link rel="stylesheet" href="/app/dashboard.css"></head>') });
                if (!files.has(url.pathname)) return route.abort();
                const type = { css: 'text/css', woff2: 'font/woff2', png: 'image/png', webp: 'image/webp' }[url.pathname.split('.').pop()];
                return route.fulfill({ contentType: type, body: read(files.get(url.pathname)) });
            });
            await page.goto('http://fixture.test/dashboard');
            await page.addScriptTag({ path: path.join(root, 'api/shared/protectedAssets/dashboardRegistry.js') });
            await page.addScriptTag({ path: path.join(root, 'api/shared/protectedAssets/dashboardShell.js') });
            await page.evaluate(input => {
                document.body.dataset.dashboardState = 'ready';
                document.querySelector('#dashboardStatusPanel').hidden = true;
                const app = document.querySelector('#dashboardApp'); app.hidden = false;
                window.NoFriesDashboard.mount(app, input, { initialRoute: 'services', onOpenOrganisations() {} });
            }, model);
            await page.evaluate(() => document.fonts.ready);
            const summary = page.getByRole('heading', { name: 'Client service overview' });
            assert(await summary.isVisible());
            const disclosure = page.locator('summary').filter({ hasText: 'Service catalogue and enquiries' });
            await disclosure.focus(); await page.keyboard.press('Enter');
            assert(await page.getByRole('heading', { name: 'No Fries can run it for you' }).isVisible());
            await page.keyboard.press('Escape'); assert(await disclosure.evaluate(node => document.activeElement === node && !node.parentElement.open));
            await disclosure.evaluate(node => node.blur());
            await summary.scrollIntoViewIfNeeded();
            assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            assert.deepEqual(errors, []); assert.deepEqual(api, []);
            await page.screenshot({ path: path.join(out, width + '.png') });
            console.log(width + 'px: overview, current-client status, keyboard disclosure, no horizontal overflow or API traffic');
            await page.close();
        }
    } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
