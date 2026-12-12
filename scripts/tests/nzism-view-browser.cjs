'use strict';
// Run with NOFRIES_NCSC_PROFILE_V2=true for this local fixture process.
// Submitted V2 result in the generated signed-in dashboard. All records are synthetic.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { buildDashboardDocument } = require('../../lib/dashboardDocument');
const { protectedDashboardApplication } = require('../../api/shared/protectedDashboardApplication');
const { buildFixtures, createSyntheticTransport } = require('../build-ncsc-questionnaire-preview');
const { createNcscQuestionnaireMetadataV2 } = require('../../api/shared/ncscQuestionnaireMetadata');
const { NCSC_V2_CONTEXT } = require('../../api/shared/assessmentEngine/ncscProfileSet');
const { makeVersion } = require('../../api/shared/assessmentLifecycle/postgresNcscAssessmentStore');
const { projectNcscDetail } = require('../../api/shared/ncscAssessmentService');
const { ncscFixture, createCommand, saveCommand, submitCommand, SUBJECT } = require('../../test/fixtures/ncscAssessmentFixture');

function submitted(organisationId) {
    const now = '2026-12-09T10:00:00.000Z', tenant = ncscFixture({ organisationId, now });
    const answers = NCSC_V2_CONTEXT.questionIds.map((itemId, i) => ({
        itemId, optionId: i === 5 ? 'mfa_key' : i === 6 ? 'unknown' : i % 2 ? 'yes' : 'partly', rationale: null
    }));
    const id = 'assessment-submitted';
    let record = null;
    for (const command of [createCommand(id), saveCommand(id, 0, 'save-test', answers), submitCommand(id, 1, 'submit-test')]) {
        record = makeVersion({ ...tenant.scope, actorSubjectKey: SUBJECT, assessmentId: id, action: command.action,
            expectedRevision: command.expectedRevision, payload: command.payload },
        command.idempotencyKey, record, tenant.state.tenantAggregate, now, command.action === 'create' ? NCSC_V2_CONTEXT : undefined);
    }
    return projectNcscDetail(record);
}

async function run() {
    const base = buildFixtures(), v2 = createNcscQuestionnaireMetadataV2(), model = base.tenants[0].model;
    const assessment = submitted(model.context.organisationId);
    const transport = createSyntheticTransport({ assessments: [assessment] }, v2, base);
    const root = path.resolve(__dirname, '../..');
    const read = name => fs.readFileSync(path.join(root, name), 'utf8');
    const app = protectedDashboardApplication(), css = read('app/dashboard.css');
    const dashboard = buildDashboardDocument({ template: read('app/dashboard.html'), customerLogin: true,
        loaderSource: read('js/dashboard-loader.js'), protectedAppSource: app, protectedStyleSource: css });
    const bindingId = '10000000-0000-4000-8000-000000000001', origin = 'http://127.0.0.1:3456';
    const generation = 'a'.repeat(64);
    const session = { schemaVersion: 1, authenticated: true, purpose: 'customer', accountType: 'company',
        generation, selectedBindingId: bindingId, expiresAt: new Date(Date.now() + 3600000).toISOString() };
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium' });
    try {
        for (const width of [390, 1280]) {
            const page = await browser.newPage({ viewport: { width, height: 900 } });
            page.setDefaultTimeout(7000);
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.route('**/*', async route => {
                const request = route.request(), url = new URL(request.url()), file = url.pathname;
                assert.equal(url.origin, origin);
                assert.equal(request.method(), 'GET');
                if (file === '/dashboard') return route.fulfill({ contentType: 'text/html', body: dashboard.html,
                    headers: { 'Content-Security-Policy': dashboard.contentSecurityPolicy } });
                if (file === '/api/dashboard/app.js') return route.fulfill({ contentType: 'text/javascript', body: app });
                if (file === '/api/dashboard/dashboard.css') return route.fulfill({ contentType: 'text/css', body: css });
                if (/^\/(assets\/fonts\/|images\/|favicon\.|(?:style|home|board-paper|customer-review-report)\.css$)/.test(file)) {
                    return route.fulfill({ path: path.join(root, file) });
                }
                if (file === '/api/enquiry') return route.fulfill({ json: { available: false } });
                if (file === '/api/dashboard/session') return route.fulfill({ json: session });
                if (file === '/api/dashboard/organisations') return route.fulfill({ json: { schemaVersion: 1,
                    bindings: [{ bindingId, organisationLabel: model.context.displayName }], nextAfterBindingId: null } });
                if (file === '/api/dashboard/bootstrap') return route.fulfill({ json: model });
                if (file === '/api/dashboard/modules/cyber_security') return route.fulfill({ json: {
                    schemaVersion: 1, context: model.context, generatedAt: model.generatedAt,
                    module: model.modules.find(row => row.key === 'cyber_security'), summary: model.summary, services: model.services,
                    admissionGranted: false, providerAccessGranted: false, metadata: base.metadata, profileMetadata: [v2], presentationMode: 'editable'
                } });
                if (file.startsWith('/api/dashboard/ncsc/assessments')) {
                    assert.equal(request.headers()['x-nofries-dashboard-generation'], generation);
                    const result = await transport.fetch(file + url.search);
                    return route.fulfill({ status: result.status, json: JSON.parse(await result.text()) });
                }
                errors.push(file);
                return route.abort();
            });
            await page.goto(origin + '/dashboard#cyber-security');
            try {
                await page.getByRole('button', { name: 'View results', exact: true }).click();
                await page.locator('.ncsc-scorecard').waitFor();
                const score = await page.locator('.ncsc-scorecard').innerText();
                const view = page.locator('.ncsc-nzism-view');
                assert.equal(await view.isVisible(), false);
                await page.getByText('NZISM references', { exact: true }).press('Enter');
                const search = page.getByLabel('Find a topic, control or CID');
                assert.equal(await view.locator('li').count(), 14);
                await search.fill('16.7.42.C.06');
                assert.equal(await view.locator('li').count(), 1);
                assert.match(await view.innerText(), /Security key or passkey/);
                await search.fill('2013');
                assert.match(await view.innerText(), /I don't know/);
                assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
                await search.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
                if (process.argv[2]) {
                    fs.mkdirSync(process.argv[2], { recursive: true });
                    await page.screenshot({ path: path.join(process.argv[2], 'nzism-' + width + '.png') });
                }
                await view.getByRole('button', { name: /^View NCSC answer/ }).press('Enter');
                const destination = 'ncsc-source-NF-NCSC-MCSS-DU-01-Q1';
                assert.equal(await page.evaluate(() => document.activeElement.id), destination);
                assert.ok(await page.locator('#' + destination).isVisible());
                await page.getByRole('button', { name: 'Back to NZISM references' }).press('Enter');
                assert.ok(await view.locator('li button').evaluate(el => el === document.activeElement));
                assert.equal(await search.inputValue(), '2013');
                assert.equal(await page.locator('.ncsc-scorecard').innerText(), score);
                assert.deepEqual(errors, []);
                console.log(width + 'px passed the signed-in results route, control range, CID, saved answer jump, score and reflow');
            } catch (error) {
                console.error(errors, (await page.locator('main').first().innerText()).slice(-500));
                throw error;
            }
            await page.close();
        }
    } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
