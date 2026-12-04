'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { createImprovementPlan, getImprovementPlanView, applyImprovementActionCommand } = require('../../api/shared/improvementPlan/improvementPlanDomain');
const { projectImprovementActionList } = require('../../api/shared/improvementPlan/improvementActionListProjection');
const { projectImprovementActionPlanPresentation } = require('../../api/shared/improvementPlan/improvementActionPlanPresentation');
const { acceptedRegistry } = require('../../api/shared/assessmentLifecycle/ncscAssessmentSubmission');
const input = require('../../test/fixtures/ncscAcceptedEvaluation.json').input;

function fixtures() {
    const scope = { tenantId: 'synthetic-tenant', organisationId: input.organisationId }, planId = 'plan-a';
    const at = '2026-10-01T09:00:00.000Z', actor = '11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222';
    let plan = createImprovementPlan({ ...scope, planId, actorSubjectKey: actor, createdAt: at }, input, { registry: acceptedRegistry });
    const actionId = getImprovementPlanView(plan).actions[0].actionId;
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
                commands: a.actionId === actionId && a.status === 'in_progress' ? ['complete'] : [] })) };
        return { view, editor };
    }
    advance('assign', { ownerSubjectKey: actor, dueDate: '2026-10-02' }); advance('start', {});
    const before = snapshot();
    advance('complete', { note: 'Fixture completion.', evidenceReference: 'synthetic:record' });
    return { actionId, before, after: snapshot(), receipt: { schemaVersion: 1, plan: getImprovementPlanView(plan) },
        list: { schemaVersion: 1, scope, asOf: at, plans: [{ planId, planRevision: 2 }], nextAfterPlanId: null } };
}
async function run() {
    const data = fixtures();
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium' });
    try {
        for (const width of [375, 390, 1280]) {
            const page = await browser.newPage({ viewport: { width, height: 900 } });
            await page.setContent('<!doctype html><html lang="en"><title>Fictional plan</title><body class="nofries-dashboard"><main class="dashboard-main"></main></body></html>');
            await page.addStyleTag({ path: 'app/dashboard.css' });
            for (const name of ['improvementActionPlanView', 'improvementActionPlanClient'])
                await page.addScriptTag({ path: 'api/shared/protectedAssets/' + name + '.js' });
            await page.evaluate(async data => {
                let current = data.before;
                window.writes = [];
                const controller = NoFriesImprovementActionPlanClient.mount(document.querySelector('main'), {
                    organisationId: data.list.scope.organisationId, isCurrent: () => true, newId: () => 'fixture-op',
                    completedAnswer: async () => ({ question: 'Do you test your backups?', label: 'Yes',
                        apply: async () => { writes.push('answer'); return true; } }),
                    request: async (path, body) => {
                        if (body) { writes.push(body.type); current = data.after; return { status: 200, value: data.receipt }; }
                        return { status: 200, value: path.includes('/plans?') ? data.list : path.includes('/editor?') ? current.editor : current.view };
                    }
                });
                await controller.ready;
                await controller.execute({ planId: 'plan-a', actionId: data.actionId, type: 'complete', expectedRevision: 2,
                    operationId: 'fixture-completion', payload: { note: 'Fixture completion.', evidenceReference: 'synthetic:record' } });
            }, data);
            const apply = page.getByRole('button', { name: 'Update answer', exact: true });
            await apply.focus();
            assert.deepEqual(await page.evaluate(() => writes), ['complete']);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            if (process.env.NOFRIES_PLAN_ANSWER_SCREENSHOTS) await apply.locator('..').screenshot({
                path: path.join(process.env.NOFRIES_PLAN_ANSWER_SCREENSHOTS, 'decision-' + width + '.png') });
            await apply.press('Enter');
            await page.getByText('Answer updated.', { exact: true }).waitFor();
            assert.deepEqual(await page.evaluate(() => writes), ['complete', 'answer']);
            await page.close();
        }
    } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
