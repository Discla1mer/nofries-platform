'use strict';
// Isolated fixture, not a dashboard route. All assets, including fonts, are local.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '../..');
const files = {
    '/style.css': 'text/css', '/app/dashboard.css': 'text/css',
    '/images/paper-texture.webp': 'image/webp',
    '/assets/fonts/fraunces-latin-opsz-normal.woff2': 'font/woff2',
    '/assets/fonts/fraunces-latin-opsz-italic.woff2': 'font/woff2',
    '/api/shared/ownRequirements/parseRequirements.js': 'application/javascript',
    '/api/shared/ownRequirements/reviewScreen.js': 'application/javascript',
    '/api/shared/ownRequirements/requirementsRegister.js': 'application/javascript',
    '/api/shared/ownRequirements/requirementsPage.js': 'application/javascript'
};
const html = '<!doctype html><html lang="en-NZ"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Your requirements</title>' +
    '<link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/app/dashboard.css"></head>' +
    '<body class="nofries-dashboard"><main id="preview" class="dashboard-main"></main>' +
    Object.keys(files).filter(p => p.endsWith('.js')).map(p => '<script src="' + p + '"></script>').join('') +
    '<script src="/mount.js"></script></body></html>';
async function run() {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined });
    try {
        for (const width of [390, 1280]) {
            const page = await browser.newPage({ viewport: { width, height: 850 } });
            const failures = [];
            page.on('pageerror', e => failures.push(e.message));
            await page.route('**/*', route => {
                const req = route.request(), url = new URL(req.url());
                const send = (contentType, body) => route.fulfill({ contentType, body, headers: {
                    'content-security-policy': "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self'; font-src 'self'; connect-src 'none'; form-action 'none'"
                } });
                if (url.origin === 'http://requirements.test' && req.method() === 'GET' && !url.search) {
                    if (url.pathname === '/' || url.pathname === '/import') return send('text/html', html);
                    if (url.pathname === '/mount.js') return send('application/javascript',
                        'NoFriesRequirementsPage.mountRequirementsPage(document.getElementById("preview"), {importEnabled: location.pathname === "/import"});');
                    if (Object.hasOwn(files, url.pathname)) return send(files[url.pathname], fs.readFileSync(path.join(root, url.pathname)));
                }
                failures.push(req.method() + ' ' + url.pathname);
                return route.abort();
            });
            const add = page.getByRole('button', { name: 'Add a requirement' });
            const input = k => page.getByLabel(k, { exact: true });
            const row = page.getByRole('listitem');
            const screenshot = async suffix => {
                await page.evaluate(() => document.fonts.ready);
                assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
                if (process.argv[2]) {
                    fs.mkdirSync(process.argv[2], { recursive: true });
                    await page.screenshot({ path: path.join(process.argv[2], suffix + '-' + width + '.png'), fullPage: true });
                }
            };
            await page.goto('http://requirements.test/');
            assert.deepEqual(failures, []);
            assert.equal(await add.count(), 1, await page.content());
            await add.press('Enter');
            assert.ok(await input('Requirement name').evaluate(e => e === document.activeElement));
            const submit = page.getByRole('button', { name: 'Add requirement', exact: true });
            await submit.click();
            assert.equal(await row.count(), 0);
            await input('Requirement name').fill('Review access to payroll');
            await input('Source').fill('Customer contract');
            await input('Owner (optional)').fill('Finance lead');
            await input('Status').selectOption('In progress');
            await screenshot('editor');
            await submit.press('Enter');
            const edit = page.getByRole('button', { name: 'Edit Review access to payroll' });
            assert.ok(await edit.evaluate(e => e === document.activeElement));
            await add.click();
            await input('Requirement name').fill('Test backup recovery');
            await input('Source').fill('Insurance renewal');
            await submit.click();
            assert.match(await row.nth(1).innerText(), /Unassigned/);
            await screenshot('list');
            await edit.click();
            await input('Status').selectOption('Met');
            await input('Requirement name').fill('<em>Private</em>');
            await page.getByRole('button', { name: 'Update requirement' }).click();
            assert.equal(await row.count(), 2);
            assert.match(await row.first().innerText(), /<em>Private<\/em>/);
            assert.equal(await row.locator('em').count(), 0);
            assert.equal(await row.first().getByText('Met', { exact: true }).count(), 1);
            await add.click();
            await input('Requirement name').fill('Discard me');
            await page.getByRole('button', { name: 'Cancel' }).click();
            assert.equal(await row.count(), 2);
            assert.ok(await add.evaluate(e => e === document.activeElement));
            assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
            await page.reload();
            assert.equal(await row.count(), 0);
            assert.deepEqual(failures, []);
            console.log(width + 'px: keyboard, validation, add/edit/cancel, literal text, memory isolation, reflow passed');
            const importButton = page.getByRole('button', { name: 'Import from text' });
            assert.equal(await importButton.count(), 0);
            await page.goto('http://requirements.test/import');
            await importButton.press('Enter');
            const paste = input('Requirements to review');
            assert.ok(await paste.evaluate(e => e === document.activeElement));
            const preview = page.getByRole('button', { name: 'Preview requirements' });
            const save = page.getByRole('button', { name: 'Add reviewed requirements' });
            await paste.fill('1) First check?\n2) Second check?');
            await preview.press('Enter');
            assert.ok(await input('Question 1 (source 1)').evaluate(e => e === document.activeElement));
            await paste.fill('1) Review access?\n2) Test backups?');
            assert.ok(!(await save.isVisible()));
            await preview.click();
            const first = input('Question 1 (source 1)');
            await first.fill('  ');
            await input('Source for these questions').fill('Insurance renewal');
            await save.click();
            assert.match(await page.getByRole('status').last().textContent(), /Fill in every reviewed question/);
            await first.fill('Who can access payroll?\nWho approves changes?');
            await input('Question 2 (source 2)').fill('Can we restore <em>backups</em>?');
            await screenshot('import-review');
            await save.press('Enter');
            assert.equal(await row.count(), 2);
            assert.equal(await row.nth(1).getByRole('heading').textContent(), 'Can we restore <em>backups</em>?');
            assert.equal(await row.locator('em').count(), 0);
            assert.match(await row.first().textContent(), /Insurance renewal.*Not started/);
            await row.first().getByRole('button', { name: /^Edit Who can access payroll/ }).click();
            assert.equal(await input('Requirement name').inputValue(), 'Who can access payroll? Who approves changes?');
            await input('Owner (optional)').fill('Finance lead');
            await page.getByRole('button', { name: 'Update requirement' }).click();
            assert.equal(await row.first().getByRole('heading').textContent(), 'Who can access payroll? Who approves changes?');
            await importButton.press('Enter');
            await paste.fill('Never added');
            await preview.press('Enter');
            await page.getByRole('button', { name: 'Cancel import' }).click();
            assert.equal(await row.count(), 2);
            assert.ok(await importButton.evaluate(e => e === document.activeElement));
            await page.reload();
            assert.equal(await row.count(), 0);
            assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
            assert.deepEqual(failures, []);
            console.log(width + 'px: default-off, paste, editable review, invalidation, atomic add and cancel passed');
            await page.close();
        }
    } finally { await browser.close(); }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
