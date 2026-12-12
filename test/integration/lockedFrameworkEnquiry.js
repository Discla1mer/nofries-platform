'use strict';

const { join } = require('node:path');
const request = require('supertest');
const { customerProductionHarness } = require('../helpers/customerProductionHarness');
const { createProductionApplication } = require('../../lib/productionApplication');
const { paidFrameworks } = require('../../api/shared/protectedAssets/dashboardRegistry');
const { ACCEPTED_PROFILE_REF } = require('../../api/shared/assessmentEngine/ncscAssessmentEvaluator');

module.exports = ({ withLoopbackBrowser, resourceSetup, NCSC_SUBJECT, nextId, identity }) => {
    test.each(['consultant', 'company'])('editable locked enquiry, signed-in %s, no send', async accountType => {
        const [nist, iso] = paidFrameworks;
        const first = 'Fictional Harbour Studio', second = 'Fictional Kōwhai Theatre';
        await withLoopbackBrowser(async (server, origin, browser) => {
            const [tenant, oid] = NCSC_SUBJECT.split(':');
            const principal = { ...identity(), identityTenantId: tenant, oid, audience: nextId(),
                issuer: 'https://login.microsoftonline.com/' + tenant + '/v2.0' };
            const f = await resourceSetup({ productionIdentity: principal, exampleOptions: { profileRefs: [ACCEPTED_PROFILE_REF,
                { profileId: nist.profileId, profileVersion: nist.version }] }, prepareExample(example) {
                example.state.tenantAggregate.organisations[0].displayName = example.scope.tenantId.endsWith('-second') ? second : first;
            } });
            const h = customerProductionHarness({ pool: f.restrictedPool, identity: principal, instanceId: f.instanceId,
                restoreEpoch: f.state.restoreEpoch, now: Date.parse(f.state.now), applicationFactory: (env, deps) =>
                    createProductionApplication({ ...env, NOFRIES_PUBLIC_URL: origin, NOFRIES_PAID_FRAMEWORKS_ENABLED: 'true',
                        NOFRIES_DASHBOARD_NCSC_ENABLED: 'true' }, deps) });
            h.env.NOFRIES_PUBLIC_URL = origin;
            const user = h.addUser({ ...f.scope, bindingId: f.publication.binding.bindingId });
            user.authority.accountType = accountType; user.save();
            const { cookie } = await h.login(user); await h.consent(cookie);
            await h.sameOrigin(request(h.app).post('/api/dashboard/session')).set('Cookie', cookie)
                .send({ operationId: nextId() }).expect(200);
            server.on('request', h.app);
            const context = await browser.newContext({ viewport: { width: 375, height: 812 }, ignoreHTTPSErrors: true });
            try {
                const split = cookie.indexOf('=');
                await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: origin, secure: true, httpOnly: true }]);
                const traffic = [], forbidden = [], logs = [], writes = [];
                await context.route('**/*', route => {
                    const req = route.request(), url = new URL(req.url());
                    traffic.push([req.method(), req.url(), req.postData(), req.headers()]);
                    if (url.origin !== origin || (url.pathname === '/api/enquiry' && req.method() !== 'GET') ||
                        url.pathname === '/api/telemetry') {
                        forbidden.push([req.method(), url.pathname]); return route.abort();
                    }
                    return route.continue();
                });
                await context.exposeFunction('recordStorageWrite', (k, v) => writes.push([k, v]));
                await context.addInitScript(() => {
                    const original = Storage.prototype.setItem;
                    Storage.prototype.setItem = function (key, value) {
                        window.recordStorageWrite(key, value);
                        return original.call(this, key, value);
                    };
                    window.plausible = (...args) => window.recordStorageWrite('analytics event', args);
                });
                const page = await context.newPage();
                page.setDefaultTimeout(7000);
                page.on('console', msg => logs.push(msg.text()));
                await page.clock.setFixedTime(new Date(f.state.now));
                await page.goto(origin + '/dashboard#cyber-security');
                const dialog = page.getByRole('dialog', { name: 'Ask No Fries' });
                const planLabel = 'the organisation paid assessment plan';
                const requests = page.getByRole('link', { name: 'Request access', exact: true });
                const link = () => requests.first();
                const message = dialog.locator('[name=message]'), organisation = dialog.locator('[name=organisation]');
                async function open(name) {
                    const plan = 'monthly';
                    await link().focus(); await page.keyboard.press('Enter');
                    await message.waitFor();
                    expect(await message.inputValue()).toBe('I would like to ask about ' + planLabel + ' on the ' + plan + ' plan.');
                    expect(await organisation.inputValue()).toBe(accountType === 'consultant' ? name : '');
                    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth && window.innerWidth === 375)).toBe(true);
                    const emailLink = dialog.locator('#contact-unavailable a');
                    expect(await emailLink.evaluate(node => getComputedStyle(node).textDecorationLine)).toContain('underline');
                    expect(new URL(page.url()).pathname + new URL(page.url()).hash).toBe('/dashboard#cyber-security');
                }
                await link().waitFor();
                if (accountType === 'company') {
                    expect(await page.locator('#dashboardChooser').isVisible()).toBe(false);
                    await page.setViewportSize({ width: 900, height: 812 });
                    expect(await page.locator('#dashboardAccountToggle').isVisible()).toBe(true);
                    await page.setViewportSize({ width: 375, height: 812 });
                    const skip = page.locator('#dashboardSkipLink');
                    expect(await skip.evaluate(node => getComputedStyle(node).clipPath)).toBe('inset(50%)');
                    await page.keyboard.press('Tab');
                    await skip.focus();
                    expect(await skip.evaluate(node => getComputedStyle(node).clipPath)).toBe('none');
                    await page.keyboard.press('Enter');
                    expect(await page.evaluate(() => document.activeElement.id)).toBe('dashboard-content');
                }
                expect(await requests.count()).toBe(paidFrameworks.length - 1);
                await open(first);
                await message.fill('Synthetic unsent edit'); await organisation.fill('Synthetic unsent organisation');
                await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'detached' });
                await open(first);
                await page.reload(); await dialog.waitFor({ state: 'detached' });
                expect(await page.locator('textarea[name=message]').count()).toBe(0);
                if (accountType === 'consultant') {
                    await open(first);
                    const other = await f.addResource({ tenantId: f.scope.tenantId + '-second', organisationId: f.scope.organisationId },
                        { profileRefs: [ACCEPTED_PROFILE_REF] });
                    const session = await request(h.app).get('/api/dashboard/session').set('Cookie', cookie).expect(200);
                    await h.sameOrigin(request(h.app).post('/api/dashboard/selection')).set('Cookie', cookie)
                        .send({ operationId: nextId(), bindingId: other.publication.binding.bindingId, expectedGeneration: session.body.generation }).expect(200);
                    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
                    await dialog.waitFor({ state: 'detached' });
                    await open(second);
                    if (process.env.NOFRIES_TEST_ENQUIRY_EVIDENCE) {
                        await dialog.screenshot({ path: join(process.env.NOFRIES_TEST_ENQUIRY_EVIDENCE, 'consultant-375.png') });
                    }
                    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
                    await open(second);
                }
                await page.goto(origin + '/contact.html');
                // The public page reads the active account, never the unsent dialog draft.
                await page.waitForFunction(email => document.getElementById('contact-email').value === email, user.authority.email);
                expect(await page.locator('#contact-organisation').inputValue()).toBe(accountType === 'consultant' ? second : first);
                expect(await page.locator('#contact-message').inputValue()).toBe('');
                await page.route(origin + '/api/dashboard/session', route => route.fulfill({ status: 401, json: {} }));
                await page.reload({ waitUntil: 'networkidle' });
                await page.unroute(origin + '/api/dashboard/session');
                expect(await page.locator('#contact-email').inputValue()).toBe('');
                expect(await page.locator('#contact-message').inputValue()).toBe('');
                expect(await page.locator('#contact-organisation').inputValue()).toBe('');
                await page.goBack(); await link().waitFor(); expect(await dialog.count()).toBe(0);
                expect(forbidden).toEqual([]);
                const observed = JSON.stringify([traffic, writes, logs]);
                for (const value of [first, second, iso.label, nist.label, planLabel, 'Synthetic unsent']) expect(observed.includes(value)).toBe(false);
                expect(writes.some(([key]) => key === 'analytics event')).toBe(false);
                expect(traffic.filter(([,url]) => new URL(url).pathname.startsWith('/api/dashboard/frameworks/'))).toEqual([]);
            } finally { await context.close(); }
        });
    }, 75000);
};
