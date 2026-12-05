'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '../..');
const scripts = ['requirementsRegister', 'requirementsResults'];
const html = '<!doctype html><html lang="en-NZ"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Your requirements</title>' +
    '<link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/app/dashboard.css"></head>' +
    '<body class="nofries-dashboard"><main class="dashboard-main"><h1>Your requirements</h1><div id="results"></div></main>' +
    scripts.map(key => '<script src="/' + key + '.js"></script>').join('') + '<script src="/fixture.js"></script></body></html>';
const rows = [
    { name: 'Test backup recovery?', source: 'Insurance renewal', status: 'In progress' },
    { name: 'Who can approve bank detail changes?', source: 'Customer contract', owner: 'Finance lead', status: 'Not started' },
    { name: 'Do staff use <MFA>?', source: 'Insurance renewal', owner: 'IT lead', status: 'Met' }
];

async function run() {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined });
    try {
        for (const width of [390, 1280]) {
            const page = await browser.newPage({ viewport: { width, height: 850 } });
            const failures = [];
            page.on('pageerror', e => failures.push(e.message));
            await page.route('**/*', route => {
                const req = route.request(), url = new URL(req.url()), file = url.pathname;
                const send = (contentType, body) => route.fulfill({ contentType, body, headers: {
                    'content-security-policy': "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self'; font-src 'self'; connect-src 'none'"
                } });
                if (url.origin === 'http://requirements-results.test' && req.method() === 'GET' && !url.search) {
                    if (['/', '/empty', '/disabled'].includes(file)) return send('text/html', html);
                    if (file === '/fixture.js') return send('application/javascript',
                        'NoFriesRequirementsResults.mountRequirementsResults(document.querySelector("#results"), ' +
                        JSON.stringify(rows) + '.slice(0, location.pathname === "/empty" ? 0 : undefined), ' +
                        '{enabled: location.pathname !== "/disabled"});');
                    const script = scripts.find(key => '/' + key + '.js' === file);
                    if (script) return send('application/javascript', fs.readFileSync(path.join(root, 'api/shared/ownRequirements', script + '.js')));
                    const type = ({ '.css': 'text/css', '.woff2': 'font/woff2', '.webp': 'image/webp' })[path.extname(file)];
                    if (type && (['/style.css', '/app/dashboard.css', '/images/paper-texture.webp'].includes(file) ||
                        /^\/assets\/fonts\/fraunces-latin-opsz-(normal|italic)\.woff2$/.test(file))) {
                        return send(type, fs.readFileSync(path.join(root, file)));
                    }
                }
                failures.push(req.method() + ' ' + file);
                return route.abort();
            });
            const go = suffix => page.goto('http://requirements-results.test/' + suffix);
            await go('disabled');
            const heading = page.getByRole('heading', { name: 'Your requirements results' });
            assert.equal(await heading.count(), 0);
            await go('empty');
            assert.equal(await page.getByText('No requirements to show yet.').count(), 1);
            await go('');
            assert.equal(await heading.count(), 1);
            assert.equal(await page.getByRole('list', { name: 'Needs attention' }).getByRole('listitem').count(), 2);
            assert.equal(await page.getByRole('list', { name: 'Met', exact: true }).getByRole('listitem').count(), 1);
            assert.equal(await page.getByRole('heading', { name: 'Do staff use <MFA>?' }).count(), 1);
            assert.equal(await page.locator('mfa').count(), 0);
            await page.evaluate(() => document.fonts.ready);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            if (process.argv[2]) {
                fs.mkdirSync(process.argv[2], { recursive: true });
                await page.screenshot({ path: path.join(process.argv[2], 'requirements-results-' + width + '.png'), fullPage: true });
            }
            assert.deepEqual(failures, []);
            console.log(width + 'px: isolated results, literal labels, flag-off, empty and reflow passed');
            await page.close();
        }
    } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
