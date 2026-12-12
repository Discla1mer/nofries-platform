'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { buildFixtures } = require('../build-ncsc-questionnaire-preview');
const { buildDashboardDocument } = require('../../lib/dashboardDocument');
const { protectedDashboardApplication } = require('../../api/shared/protectedDashboardApplication');
const { createImprovementPlan, getImprovementPlanView, applyImprovementActionCommand } = require('../../api/shared/improvementPlan/improvementPlanDomain');
const { projectImprovementActionList } = require('../../api/shared/improvementPlan/improvementActionListProjection');
const { projectImprovementActionPlanPresentation } = require('../../api/shared/improvementPlan/improvementActionPlanPresentation');
const { acceptedRegistry } = require('../../api/shared/assessmentLifecycle/ncscAssessmentSubmission');
const input = require('../../test/fixtures/ncscAcceptedEvaluation.json').input;

function fixtures() {
    const scope = { tenantId: 'synthetic-tenant', organisationId: input.organisationId }, planId = 'plan-a';
    const at = '2026-10-01T09:00:00.000Z', actor = '11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222';
    let plan = createImprovementPlan({ ...scope, planId, actorSubjectKey: actor, createdAt: at }, input, { registry: acceptedRegistry });
    const actionId = getImprovementPlanView(plan).actions.find(a => a.controlId === 'NF-NCSC-MCSS-SA-01').actionId;
    function advance(type, payload) {
        plan = applyImprovementActionCommand(plan, { ...scope, planId, actionId, operationId: 'fixture-' + type, at, type, payload,
            expectedRevision: plan.commands.length, evaluationOutputSha256: plan.source.evaluationOutputSha256, actorSubjectKey: actor },
        { ...scope, actorSubjectKey: actor, eligibleOwnerSubjectKeys: [actor] });
    }
    function snapshot() {
        const view = projectImprovementActionPlanPresentation(projectImprovementActionList(plan,
            { scope: { ...scope, planId }, asOf: at, filters: { status: 'all', owner: 'all', overdueOnly: false } }));
        const editor = { schemaVersion: 1, scope: { ...scope, planId }, asOf: at, planRevision: view.planRevision, canWrite: true,
            ownerChoices: [{ subjectKey: actor, label: 'Assign to me' }], actions: view.actions.map(a => ({ actionId: a.actionId,
                commands: a.actionId === actionId ? ['reopen'] : [] })) };
        return { view, editor };
    }
    advance('assign', { ownerLabel: 'Casey', dueDate: '2026-10-02' }); advance('start', {});
    advance('complete', { note: 'Fixture completion.', evidenceReference: 'Staff security policy POL-04', nextReviewDate: '2027-02-05' });
    return { ...snapshot(),
        list: { schemaVersion: 1, scope, asOf: at, plans: [{ planId, planRevision: 3 }], nextAfterPlanId: null } };
}

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file));
const app = protectedDashboardApplication(), css = read('app/dashboard.css').toString();
const doc = buildDashboardDocument({ template: read('app/dashboard.html').toString(),
    loaderSource: read('js/dashboard-loader.js').toString(), protectedAppSource: app, protectedStyleSource: css,
    customerLogin: true, customerTransport: 'auto' });
const seed = buildFixtures(), model = seed.tenants[0].model;
for (const item of model.modules) if (['evidence', 'improvement_plan'].includes(item.key)) item.state = 'ready';
const origin = 'http://127.0.0.1:3000', binding = '10000000-0000-4000-8000-000000000001';

const data = fixtures();
model.context.organisationId = data.list.scope.organisationId;

async function check(browser, width) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, locale: 'en-NZ', hasTouch: width === 390 });
    const errors = [], writes = [];
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(12000);
    await page.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url()), p = url.pathname;
        if (url.origin !== origin || req.method() !== 'GET') {
            writes.push(req.method() + ' ' + p); return route.abort();
        }
        const respond = (body, contentType, headers = {}) => route.fulfill({ body, contentType, headers });
        if (p === '/dashboard') return respond(doc.html, 'text/html', { 'Content-Security-Policy': doc.contentSecurityPolicy });
        if (p === '/api/dashboard/app.js') return respond(app, 'text/javascript');
        if (p === '/api/dashboard/dashboard.css') return respond(css, 'text/css');
        const json = body => respond(JSON.stringify(body), 'application/json');
        if (p === '/api/dashboard/session') return json({ schemaVersion: 1, authenticated: true, purpose: 'customer',
            accountType: 'company', generation: 'a'.repeat(64), selectedBindingId: binding, expiresAt: new Date(Date.now() + 3600000).toISOString() });
        if (p === '/api/dashboard/organisations') return json({ schemaVersion: 1, bindings: [{ bindingId: binding,
            organisationLabel: model.context.displayName }], nextAfterBindingId: null });
        if (p === '/api/dashboard/bootstrap') return json(model);
        if (p === '/api/dashboard/improvement/plans') return json(data.list);
        if (p === '/api/dashboard/improvement/view') return json(data.view);
        if (p === '/api/dashboard/improvement/editor') return json(data.editor);
        if (p === '/api/dashboard/modules/cyber_security') return json({ schemaVersion: 1,
            context: model.context, generatedAt: model.generatedAt, module: model.modules.find(m => m.key === 'cyber_security'),
            summary: model.summary, services: [], admissionGranted: false, providerAccessGranted: false, metadata: seed.metadata,
            presentationMode: 'editable', paidFrameworks: [] });
        if (p === '/api/dashboard/ncsc/assessments') return json({ schemaVersion: 1, assessments: [], nextAfterAssessmentId: null });
        if (/^\/(?:home\.css|style\.css|images\/[\w./-]+|assets\/fonts\/[\w.-]+)$/.test(p) && fs.existsSync(path.join(root, p))) {
            return route.fulfill({ path: path.join(root, p) });
        }
        return route.fulfill({ status: 404 });
    });
    await page.goto(origin + '/dashboard#improvement-plan');
    const done = page.getByRole('button', { name: /^Done \(1\)/ });
    await done.press('Enter');
    const card = page.locator('.improvement-status-completed');
    await card.locator('summary').first().press('Enter');
    await card.getByText('Staff security policy POL-04', { exact: true }).first().waitFor();
    const capture = async (el, name) => {
        if (!process.env.NOFRIES_POLICY_SCREENSHOTS) return;
        fs.mkdirSync(process.env.NOFRIES_POLICY_SCREENSHOTS, { recursive: true });
        await el.screenshot({ path: path.join(process.env.NOFRIES_POLICY_SCREENSHOTS, name + '-' + width + '.png') });
    };
    const evidence = card.locator('section').filter({ has: page.getByRole('heading', { name: 'Supporting evidence' }) });
    await evidence.getByText('Policy handoff', { exact: true }).press('Enter');
    await page.keyboard.press('Tab');
    const owner = evidence.getByLabel('Policy owner');
    assert.ok(await owner.evaluate(el => document.activeElement === el));
    assert.equal(await owner.inputValue(), 'Casey');
    assert.equal(await evidence.getByLabel('Next review date').inputValue(), '2027-02-05');
    await evidence.getByLabel('Current version').fill('2.1');
    await evidence.getByLabel('Where staff find it').fill('Staff handbook, chapter 3');
    await capture(evidence, 'policy');
    // Keep the real print window open long enough to check its contents in headless Chromium.
    await page.evaluate(() => {
        const open = window.open.bind(window);
        window.open = (...args) => {
            const sheet = open(...args);
            sheet.addEventListener('beforeprint', () => { sheet.document.body.dataset.printed = 'yes'; });
            sheet.addEventListener('afterprint', e => e.stopImmediatePropagation());
            return sheet;
        };
    });
    const [sheet] = await Promise.all([page.waitForEvent('popup'),
        evidence.getByRole('button', { name: 'Print policy handoff' }).press('Enter')]);
    await sheet.locator('body[data-printed="yes"]').waitFor({ timeout: 5000 });
    const text = await sheet.locator('body').innerText();
    assert.match(text, /Staff security policy POL-04[\s\S]*Casey[\s\S]*2\.1[\s\S]*Staff handbook, chapter 3[\s\S]*5 Feb 2027/);
    assert.match(text, /Approval record\s+Unknown\s+Staff acknowledgement record\s+Unknown/);
    assert.doesNotMatch(text, /Fixture completion|Action history|synthetic-tenant|Improvement action plan/);
    assert.equal(await sheet.evaluate(() => window.opener === null), true);
    await sheet.setViewportSize({ width, height: 900 });
    await sheet.emulateMedia({ media: 'print' });
    await capture(sheet.locator('main'), 'slip');
    assert.ok(await sheet.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.NOFRIES_POLICY_SCREENSHOTS) await sheet.pdf({ format: 'A4',
        path: path.join(process.env.NOFRIES_POLICY_SCREENSHOTS, 'slip-' + width + '.pdf') });
    await sheet.close();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
    await page.close();
}
(async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium' });
    try {
        for (const width of [390, 1280]) await check(browser, width);
        console.log('Passed both policy handoff journeys.');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
