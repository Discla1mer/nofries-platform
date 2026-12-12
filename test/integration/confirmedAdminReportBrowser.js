'use strict';

const request = require('supertest');
const { join } = require('node:path');
const { createProductionApplication } = require('../../lib/productionApplication');
const { customerProductionHarness } = require('../helpers/customerProductionHarness');
const { paidFrameworks } = require('../../api/shared/protectedAssets/dashboardRegistry');
const { ACCEPTED_PROFILE_REF } = require('../../api/shared/assessmentEngine/ncscAssessmentEvaluator');

module.exports = function register({ withLoopbackBrowser, resourceSetup, NCSC_SUBJECT, nextId, identity }) {
    test.each([[390, 'company', 2, true], [1280, 'company', 2, true], [1440, 'company', 2, true],
        [390, 'company', 1, false], [390, 'consultant', 2, false]])(
        'signed-in CSV confirmation at %i px for %s with %i paid profiles', async (width, type, count, allowed) => {
            await withLoopbackBrowser(async (server, origin, browser) => {
                const [tenant, oid] = NCSC_SUBJECT.split(':');
                const principal = { ...identity(), identityTenantId: tenant, oid, issuer: 'https://login.microsoftonline.com/' + tenant + '/v2.0', audience: nextId() };
                const f = await resourceSetup({ productionIdentity: principal, initialTime: '2026-11-19T00:01:00.000Z',
                    exampleOptions: { profileRefs: [ACCEPTED_PROFILE_REF, ...paidFrameworks.slice(0, count).map(ref => ({
                        profileId: ref.profileId, profileVersion: ref.version }))] },
                    prepareExample(example) {
                        const grant = example.state.entitlementState.grants[0];
                        grant.modules = [...new Set([...grant.modules, 'evidence', 'improvement_plan'])].sort();
                        Object.assign(example.state.flags.enabled, { improvement_plan: true, evidence: true });
                    } });
                const h = customerProductionHarness({ pool: f.restrictedPool, identity: principal, instanceId: f.instanceId,
                    restoreEpoch: f.state.restoreEpoch, now: Date.parse(f.state.now), applicationFactory: (env, deps) => createProductionApplication({
                        ...env, NOFRIES_PUBLIC_URL: origin, NOFRIES_PAID_FRAMEWORKS_ENABLED: 'true', NOFRIES_MORE_TOOLS_PAGES_ENABLED: 'true',
                        NOFRIES_DASHBOARD_IMPROVEMENT_ENABLED: 'true', NOFRIES_DASHBOARD_NCSC_ENABLED: 'true' }, deps) });
                h.env.NOFRIES_PUBLIC_URL = origin;
                const user = h.addUser({ ...f.scope, bindingId: f.publication.binding.bindingId });
                user.authority.accountType = type; user.save();
                const { cookie } = await h.login(user);
                await h.consent(cookie);
                await h.sameOrigin(request(h.app).post('/api/dashboard/session')).set('Cookie', cookie).send({ operationId: nextId() }).expect(200);
                server.on('request', h.app);
                const context = await browser.newContext({ viewport: { width, height: 900 }, ignoreHTTPSErrors: true });
                try {
                    const split = cookie.indexOf('=');
                    await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: origin, httpOnly: true, secure: true }]);
                    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
                    const page = await context.newPage(), commands = [], reads = [];
                    await page.clock.setFixedTime(new Date(f.state.now));
                    page.on('request', req => {
                        if (req.method() === 'GET') reads.push(new URL(req.url()).pathname);
                        if (new URL(req.url()).pathname === '/api/dashboard/evidence/admin-reports') commands.push(req.postDataJSON());
                    });
                    await page.goto(origin + '/dashboard#evidence');
                    await page.getByRole('button', { name: 'Open Improvement Plan' }).waitFor();
                    for (const path of ['session', 'ncsc/assessments', 'improvement/plans']) {
                        expect(reads.filter(value => value === '/api/dashboard/' + path)).toHaveLength(1);
                    }
                    expect(reads.filter(value => value === '/api/dashboard/organisations/paid-framework-status'))
                        .toHaveLength(type === 'consultant' ? 1 : 0);
                    const panel = page.getByRole('region', { name: 'Admin report preview' });
                    expect(await panel.count()).toBe(allowed ? 1 : 0);
                    const access = page.getByRole('region', { name: 'Microsoft 365 access review' });
                    expect(await access.count()).toBe(allowed ? 1 : 0);
                    if (allowed) {
                        const requests = [];
                        page.on('request', req => {
                            if (req.url().endsWith('/evidence/access-reviews')) requests.push(req.postDataJSON());
                        });
                        await access.getByText('Start access review').click();
                        const download = async label => {
                            const pending = page.waitForEvent('download');
                            await access.getByText(label).click();
                            return require('node:fs').readFileSync(await (await pending).path(), 'utf8');
                        };
                        const template = await download('Download CSV template');
                        const code = template.split('\n')[1].split(',')[0];
                        const upload = org => access.getByLabel(/Choose the completed CSV/).setInputFiles({
                            name: 'local.csv', mimeType: 'text/csv', buffer: Buffer.from(template.split('\n')[0] +
                                '\n' + org + ',A12,admin\n' + code + ',B24,user') });
                        await upload('org-other');
                        await access.getByText(/Check the organisation code/).waitFor();
                        await upload(code);
                        await access.getByLabel('Account list date').fill('2026-11-18');
                        await access.getByLabel('A12 · Admin').selectOption('Follow up');
                        await access.getByLabel('Next review date').fill('2027-01-31');
                        const repeat = access.getByLabel('Repeat in your calendar');
                        expect(await repeat.inputValue()).toBe('');
                        if (width !== 1440) {
                            await repeat.selectOption('quarterly');
                            await access.getByText(/31 Jan 2027 .* 30 Apr 2027 .* 31 Jul 2027/).waitFor();
                        }
                        expect(await access.getByText('Download calendar file').count()).toBe(0);
                        await access.getByText('Sign off and download').click();
                        expect(requests).toHaveLength(1);
                        await access.getByLabel('B24 · User').selectOption('Keep access');
                        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
                        const dir = process.env.NOFRIES_ACCESS_SCREENSHOTS;
                        if (dir) await access.screenshot({ path: join(dir, 'review-' + width + '.png') });
                        const result = JSON.parse(await download('Sign off and download'));
                        expect(result.record.decisions.map(d => d.decision)).toEqual(['Follow up', 'Keep access']);
                        expect(result.recordSha256).toBe(require('node:crypto').createHash('sha256')
                            .update(JSON.stringify(result.record)).digest('hex'));
                        expect(requests).toHaveLength(2);
                        expect(JSON.stringify(requests)).not.toMatch(/A12|B24|local\.csv|Follow up|Keep access/);
                        if (width === 1440) {
                            expect(result.record.cadence).toBeUndefined();
                            expect(await access.getByText('Download calendar file').count()).toBe(0);
                        } else {
                            expect(result.record.cadence).toBe('quarterly');
                            const file = await download('Download calendar file');
                            expect(file).toContain('DTSTART;VALUE=DATE:20270131');
                            expect(file).toContain('RRULE:FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=31,-1;BYSETPOS=1');
                            expect(file).not.toMatch(/A12|B24|local\.csv|Workshop|ATTENDEE|ORGANIZER|VALARM/i);
                            for (const id of [result.eventId, result.operationId, result.record.reviewerCode]) expect(file).not.toContain(id);
                            expect(await download('Download calendar file')).toEqual(file);
                            expect(requests).toHaveLength(2);
                        }
                        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
                        if (dir) await access.screenshot({ path: join(dir, 'signed-' + width + '.png') });
                        await access.getByText('Clear review').click();
                    }
                    if (!allowed) return;
                    const input = panel.getByLabel(/Choose an aggregate CSV/);
                    const choose = source => input.setInputFiles({ name: 'private-synthetic-name.csv', mimeType: 'text/csv',
                        buffer: Buffer.from('source,check,covered,total,observed_at\n' + source + ',mfa_registered,1,2,' + f.state.now) });
                    await choose('sample');
                    await panel.getByText(/Fictional sample CSV · Read/).waitFor();
                    expect(await panel.getByRole('button', { name: 'Review import' }).isVisible()).toBe(false);
                    await choose('admin_csv');
                    await panel.getByText(/Accounts registered for MFA — 1 of 2/).waitFor();
                    expect(commands).toEqual([]);
                    const review = panel.getByRole('button', { name: 'Review import' });
                    await review.dblclick({ delay: 60 });
                    await panel.getByRole('status').filter({ hasText: /Check the counts below/ }).waitFor();
                    const confirm = panel.getByRole('button', { name: 'Confirm and save counts' });
                    await confirm.waitFor();
                    expect(commands).toHaveLength(1);
                    expect(commands[0]).toEqual({ action: 'review', operationId: expect.any(String), rows: [
                        { source: 'admin_csv', check: 'mfa_registered', covered: 1, total: 2, observedAt: f.state.now }] });
                    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
                    if (process.env.NOFRIES_CSV_SCREENSHOTS) await panel.screenshot({ path: join(process.env.NOFRIES_CSV_SCREENSHOTS, 'review-' + width + '.png') });
                    await page.keyboard.press('Tab');
                    expect(await confirm.evaluate(el => document.activeElement === el)).toBe(true);
                    await page.keyboard.press('Enter');
                    await panel.getByRole('status').filter({ hasText: /Saved for .+ · Admin CSV · Accepted/ }).waitFor();
                    expect(commands[1]).toEqual({ ...commands[0], action: 'confirm', confirmed: true, reviewDigest: expect.stringMatching(/^[0-9a-f]{64}$/) });
                    if (process.env.NOFRIES_CSV_SCREENSHOTS) await panel.screenshot({ path: join(process.env.NOFRIES_CSV_SCREENSHOTS, 'saved-' + width + '.png') });
                    await panel.getByRole('button', { name: 'Clear preview' }).click();
                    expect(await panel.getByRole('listitem').count()).toBe(0);
                } finally { await context.close(); }
            });
        }, 45000);
};
