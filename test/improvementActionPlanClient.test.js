'use strict';

const { mount, readBoardPlan } = require('../api/shared/protectedAssets/improvementActionPlanClient');
const view = require('../api/shared/protectedAssets/improvementActionPlanView');
const { calendarDay } = view;
const { createDom } = require('./fixtures/dashboardDom');
const { createImprovementPlan, getImprovementPlanView, applyImprovementActionCommand } = require('../api/shared/improvementPlan/improvementPlanDomain');
const { projectImprovementActionList } = require('../api/shared/improvementPlan/improvementActionListProjection');
const { projectImprovementActionPlanPresentation } = require('../api/shared/improvementPlan/improvementActionPlanPresentation');
const { acceptedRegistry } = require('../api/shared/assessmentLifecycle/ncscAssessmentSubmission');
const input = require('./fixtures/ncscAcceptedEvaluation.json').input;
const clone = value => JSON.parse(JSON.stringify(value));
const ACTOR = '11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222';
const OTHER = '11111111-1111-4111-8111-111111111111:33333333-3333-4333-8333-333333333333';
const SCOPE = { tenantId: 'synthetic-tenant', organisationId: input.organisationId };
const AT = '2026-10-01T09:00:00.000Z';
function seed(planId = 'plan-a') {
    return createImprovementPlan({ ...SCOPE, planId, actorSubjectKey: ACTOR, createdAt: AT }, clone(input), { registry: acceptedRegistry });
}
function presentation(state) {
    return projectImprovementActionPlanPresentation(projectImprovementActionList(state, {
        scope: { ...SCOPE, planId: state.planId }, asOf: AT, filters: { status: 'all', owner: 'all', overdueOnly: false }
    }));
}
function page(rows = [{ planId: 'plan-a', planRevision: 0 }], nextAfterPlanId = null, scope = SCOPE) {
    return { schemaVersion: 1, scope: clone(scope), asOf: AT, plans: rows, nextAfterPlanId };
}
function source() {
    return { assessmentId: input.assessmentId, revision: 2, revisionSha256: 'a'.repeat(64), profileRef: clone(input.profileRef),
        outputSha256: seed().source.evaluationOutputSha256 };
}
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
function visible(node) { for (let at = node; at; at = at.parentElement) if (at.hidden) return false; return true; }
function button(h, label) { return h.root.querySelectorAll('button').find(node => node.textContent === label && visible(node)); }
function editorContext(state, planId = 'plan-a', canWrite = true) {
    const model = presentation(state.plans.get(planId));
    return { schemaVersion: 1, scope: { ...SCOPE, planId }, planRevision: model.planRevision, asOf: AT, canWrite,
        ownerChoices: canWrite ? [{ subjectKey: ACTOR, label: 'Assign to me' }] : [],
        actions: model.actions.map(action => ({ actionId: action.actionId, commands: !canWrite ? [] : action.status === 'completed' ? ['reopen'] :
            ['assign', ...['open', 'blocked'].includes(action.status) && (action.ownerSubjectKey || action.ownerLabel) ? ['start'] : [],
                ...action.status === 'in_progress' ? ['block'] : [],
                ...['in_progress', 'blocked'].includes(action.status) && (action.ownerSubjectKey || action.ownerLabel) ? ['complete'] : []] })) };
}
function append(state, type, payload, actionId = presentation(state).actions[0].actionId, operationId = 'seed-' + state.commands.length, expectedRevision = state.commands.length) {
    const owners = [...new Set([ACTOR, ...getImprovementPlanView(state).actions.map(action => action.ownerSubjectKey).filter(Boolean),
        ...type === 'assign' && payload.ownerSubjectKey ? [payload.ownerSubjectKey] : []])];
    return applyImprovementActionCommand(state, { ...SCOPE, planId: state.planId, evaluationOutputSha256: state.source.evaluationOutputSha256,
        actionId, operationId, expectedRevision, actorSubjectKey: ACTOR, at: AT, type, payload },
    { ...SCOPE, actorSubjectKey: ACTOR, eligibleOwnerSubjectKeys: owners });
}
async function settle() { for (let count = 0; count < 3; count++) await new Promise(resolve => setImmediate(resolve)); }
function form(h) { return h.root.querySelectorAll('form').find(visible); }
function field(h, label) {
    return form(h)?.querySelectorAll('input').concat(form(h)?.querySelectorAll('textarea') || [])
        .find(control => control.getAttribute('aria-label') === label || control.parentElement?.tagName === 'LABEL' && control.parentElement.textContent.includes(label));
}
function emit(node, event) { for (const callback of node.events[event] || []) callback({ currentTarget: node, target: node, preventDefault() {} }); }
function fill(h, label, value) { const control = field(h, label); expect(control).toBeDefined(); control.value = value; emit(control, 'input'); emit(control, 'change'); return control; }
function disabled(node) { for (let at = node; at; at = at.parentElement) if (at.disabled) return true; return false; }
function rowFor(h, id) {
    return h.root.querySelectorAll('article').find(row => row.querySelectorAll('dd').some(dd => dd.textContent === id));
}
function chooseAction(h, actionId = presentation(h.state.plans.get('plan-a')).actions[0].actionId) {
    const update = rowFor(h, actionId).querySelector('button');
    expect(update.hidden).toBe(false);
    if (update.getAttribute('aria-expanded') !== 'true') update.click();
    return actionId;
}
async function submitForm(h) {
    const editor = form(h); expect(editor).toBeDefined();
    expect(editor.events.submit.size).toBeGreaterThan(0);
    for (const callback of editor.events.submit || []) callback({ currentTarget: editor, preventDefault() {} });
    await settle();
}
function harness(settings = {}) {
    const dom = createDom(), state = { current: true, plans: new Map([['plan-a', settings.plan || seed()]]), ids: 0 };
    const request = jest.fn(async (path, body) => {
        if (path.startsWith('/api/dashboard/improvement/editor?planId=')) {
            const id = decodeURIComponent(path.split('=')[1]);
            return settings.editorRespond ? settings.editorRespond(path, body, state) : { status: 200, value: editorContext(state, id, settings.canWrite !== false) };
        }
        if (settings.respond) return settings.respond(path, body, state);
        if (path.startsWith('/api/dashboard/improvement/plans?')) return { status: 200, value: page([...state.plans].map(([planId, value]) => ({ planId, planRevision: value.commands.length }))) };
        if (path.startsWith('/api/dashboard/improvement/view?planId=')) {
            const id = decodeURIComponent(path.split('=')[1]); return { status: 200, value: presentation(state.plans.get(id)) };
        }
        if (path === '/api/dashboard/improvement/execute') {
            const before = state.plans.get(body.planId), after = append(before, body.type, body.payload, body.actionId, body.operationId, body.expectedRevision);
            state.plans.set(body.planId, after); return { status: 200, value: { schemaVersion: 1, plan: getImprovementPlanView(after) } };
        }
        throw new Error('unexpected fixture request');
    });
    const options = { request, isCurrent: () => state.current, newId: jest.fn(() => 'generated-' + ++state.ids),
        organisationId: SCOPE.organisationId, ...settings.options };
    return { ...dom, state, request, options, controller: mount(dom.root, options) };
}

test.each(['Results', 'fallback'])('#1527: unassigned Jobs follow the cards in %s order', async order => {
    const model = clone(presentation(seed()));
    const { questionIds } = require('../api/shared/assessmentEngine/ncscProfileSet').NCSC_V2_CONTEXT;
    // Use the plan fixture's mix of gaps, checks and proof with v2 question IDs.
    model.actions.forEach((action, index) => { action.itemId = questionIds[index]; });
    expect(model.counts.all.unassigned).toBe(model.actions.length);
    const titles = Object.fromEntries(model.actions.map((a, i) => [a.itemId, 'Question ' + (i + 1)]));
    const ranked = view.gapOrder(model.actions).filter(a => ['implementation', 'assessment'].includes(a.rationale.kind));
    const gapRanking = { outputSha256: model.source.evaluationOutputSha256, itemIds: ranked.map(a => a.itemId).reverse() };
    const h = harness({
        options: { planWording: async () => ({ controlTitles: titles, gapRanking: order === 'Results' ? gapRanking : null }) },
        respond: async path => ({ status: 200, value: path.includes('/plans?') ? page() : model })
    });
    expect(await h.controller.ready).toBe(true);
    const jobs = h.root.querySelector('.improvement-jobs');
    jobs.open = true;
    const cards = h.root.querySelectorAll('article').map(card => card.querySelector('h3').textContent.match(/Question \d+/)[0]);
    expect(cards[0]).toBe(titles[order === 'Results' ? gapRanking.itemIds[0] : ranked[0].itemId]);
    const lines = jobs.querySelectorAll('li').map(item => item.textContent);
    expect(lines.map(line => line.split(' · ')[0])).toEqual(cards);
    const clipboard = { writeText: jest.fn().mockResolvedValue() };
    h.document.defaultView.navigator = { clipboard };
    button(h, 'Copy jobs').click(); await settle();
    expect(clipboard.writeText).toHaveBeenCalledWith(['All owners', ...lines].join('\n'));
});

test('#689: named owner and due-week filters drive both copy and print without another read', async () => {
    let st = seed(); const ids = presentation(st).actions.slice(0,3).map(a => a.actionId);
    st = append(st, 'assign', { ownerLabel:'Casey', dueDate:'2026-10-02' }, ids[0]);
    st = append(st, 'assign', { ownerLabel:'Casey', dueDate:'2026-10-05' }, ids[1]);
    st = append(st, 'assign', { ownerLabel:'Robin', dueDate:'2026-10-02' }, ids[2]);
    const h = harness({ plan:st }); await h.controller.ready;
    const owner = h.root.querySelector('[aria-label="Filter jobs by owner"]'), jobs = owner.parentElement.parentElement;
    owner.value = owner.children.find(o => o.textContent === 'Casey').value; emit(owner,'change');
    expect(jobs.querySelectorAll('li')).toHaveLength(2); const week = jobs.querySelector('input'); week.checked=true; emit(week,'change');
    expect(jobs.querySelectorAll('li')).toHaveLength(1); const line = jobs.querySelector('li').textContent;
    const w = h.document.defaultView, clipboard = { writeText:jest.fn().mockResolvedValue() }; w.navigator={ clipboard };
    button(h,'Copy jobs').click(); await settle(); expect(clipboard.writeText).toHaveBeenCalledWith('Casey · Due this week\n'+line);
    const print=createDom(); print.document.body=print.root; const popup={document:print.document,addEventListener:jest.fn(),print:jest.fn()};
    w.open=jest.fn(()=>popup); button(h,'Print jobs').click(); expect(popup.print).toHaveBeenCalled(); expect(print.root.querySelectorAll('li')).toHaveLength(1);
    expect(print.root.querySelector('li').textContent).toBe(line); expect(print.root.textContent).not.toContain('Robin'); expect(h.request).toHaveBeenCalledTimes(3);
});

test('mount uses actual retained IDs and unchanged renderer through canonical read paths', async () => {
    const h = harness(); expect(await h.controller.ready).toBe(true);
    expect(h.request.mock.calls.map(args => args[0])).toEqual(['/api/dashboard/improvement/plans?limit=20', '/api/dashboard/improvement/view?planId=plan-a',
        '/api/dashboard/improvement/editor?planId=plan-a']);
    expect(h.root.textContent).toContain('Improvement action plan');
    expect(h.root.textContent).toContain('Choose Update to make changes, or Details and history to review the record.');
    expect(h.root.textContent).not.toContain('Changes cannot be made in this view.');
    expect(h.root.textContent).toContain('Risk priority has not been calculated.');
    expect(h.root.querySelector('select').getAttribute('aria-label')).toBe('Saved improvement plans');
    expect(button(h, 'Create improvement plan for this assessment')).toBeUndefined();
    expect(h.options.newId).not.toHaveBeenCalled();
});

test('queue handoff reads and focuses the exact action outside the loaded plan page without writes', async () => {
    const saved = seed('plan-z'), actionId = saved.proposals[3].actionId;
    const target = { planId: saved.planId, actionId, planRevision: 0 };
    const h = harness({ options: { initialTarget: target }, respond(path, body, state) {
        state.plans.set(saved.planId, saved);
        return { status: 200, value: path.includes('/plans?') ? page() : presentation(saved) };
    } });
    target.planId = 'mutated'; target.actionId = 'mutated';
    expect(await h.controller.ready).toBe(true);
    expect(h.request.mock.calls).toEqual([
        ['/api/dashboard/improvement/plans?limit=20'],
        ['/api/dashboard/improvement/view?planId=plan-z'],
        ['/api/dashboard/improvement/editor?planId=plan-z']
    ]);
    expect(h.root.querySelector('select').value).toBe('plan-z');
    expect(rowFor(h, actionId).querySelector('button').getAttribute('aria-expanded')).toBe('true');
    expect(h.document.activeElement.tagName).toBe('ARTICLE'); expect(h.document.activeElement.textContent).toContain(actionId);
    expect(h.root.textContent).toContain('Selected action and current options loaded.');
    expect(h.options.newId).not.toHaveBeenCalled();
});

test('queue handoff opens the fresh action state and reports a changed observed revision', async () => {
    const before = seed(), actionId = before.proposals[4].actionId;
    const after = append(before, 'assign', { ownerSubjectKey: ACTOR, dueDate: '2026-10-03' }, actionId);
    const h = harness({ plan: after, options: { initialTarget: { planId: 'plan-a', actionId, planRevision: 0 } } });
    expect(await h.controller.ready).toBe(true);
    expect(h.root.textContent).toContain('This plan changed since the work queue was checked.');
    expect(h.document.activeElement.textContent).toContain('3 Oct 2026');
    expect(h.root.querySelector('select').children.find(option => option.value === 'plan-a').textContent).toMatch(/^Plan: \d{1,2} \w+ \d{4}$/);
});

test('queue handoff focuses the exact retained card even when the current plan is read-only', async () => {
    const actionId = seed().proposals[5].actionId;
    const h = harness({ canWrite: false, options: { initialTarget: { planId: 'plan-a', actionId, planRevision: 0 } } });
    expect(await h.controller.ready).toBe(true);
    expect(h.document.activeElement.tagName).toBe('ARTICLE'); expect(h.document.activeElement.textContent).toContain(actionId);
    expect(button(h, 'Assign to me')).toBeUndefined();
});

test.each(['missing-plan', 'missing-action'])('a queue %s is not silently replaced by a different saved plan or action', async kind => {
    const target = { planId: 'plan-z', actionId: kind === 'missing-action' ? 'removed-action' : seed('plan-z').proposals[0].actionId, planRevision: 0 };
    const h = harness({ options: { initialTarget: target }, respond(path) {
        if (path.includes('/plans?')) return { status: 200, value: page() };
        return kind === 'missing-plan' ? { status: 404, value: { code: 'improvement_plan_not_found' } } :
            { status: 200, value: presentation(seed('plan-z')) };
    } });
    expect(await h.controller.ready).toBe(false);
    expect(h.root.querySelectorAll('article')).toEqual([]);
    expect(h.root.textContent).toContain('This action is no longer available');
    expect(h.request.mock.calls.some(([path]) => path.includes('/editor?'))).toBe(false);
    expect(await h.controller.refresh()).toBe(false);
    expect(h.request.mock.calls.filter(([path]) => path.includes('/view?')).map(([path]) => path))
        .toEqual(['/api/dashboard/improvement/view?planId=plan-z', '/api/dashboard/improvement/view?planId=plan-z']);
});

test('explicit target opening rechecks view and editor and respects unsaved action changes', async () => {
    const h = harness(); await h.controller.ready;
    const actionId = seed().proposals[2].actionId, target = { planId: 'plan-a', actionId, planRevision: 0 };
    expect(await h.controller.openTarget(target)).toBe(true);
    expect(h.request.mock.calls.slice(-2)).toEqual([
        ['/api/dashboard/improvement/view?planId=plan-a'], ['/api/dashboard/improvement/editor?planId=plan-a']
    ]);
    button(h, 'Assign to me').click(); const count = h.request.mock.calls.length;
    expect(await h.controller.openTarget({ ...target, actionId: seed().proposals[0].actionId })).toBe(false);
    expect(h.request).toHaveBeenCalledTimes(count); expect(form(h)).toBeDefined();
});

test('an uncertain action command blocks exact target navigation', async () => {
    const h = harness(); await h.controller.ready;
    h.request.mockResolvedValueOnce({ status: 503, value: { code: 'unavailable' } });
    const actionId = seed().proposals[0].actionId;
    expect(await h.controller.execute({ planId: 'plan-a', type: 'assign', operationId: 'queue-pending', expectedRevision: 0,
        actionId, payload: { ownerSubjectKey: ACTOR, dueDate: '2026-10-03' } })).toBe(false);
    const count = h.request.mock.calls.length;
    expect(await h.controller.openTarget({ planId: 'plan-a', actionId, planRevision: 0 })).toBe(false);
    expect(h.request).toHaveBeenCalledTimes(count);
});

test('invalid target inputs are rejected without reading accessors, sending requests or replacing current state', async () => {
    const h = harness(); await h.controller.ready; const count = h.request.mock.calls.length, before = h.root.textContent;
    const valid = { planId: 'plan-a', actionId: seed().proposals[0].actionId, planRevision: 0 }, getter = jest.fn();
    const accessor = { ...valid }; Object.defineProperty(accessor, 'planId', { enumerable: true, get: getter });
    for (const target of [null, accessor, { ...valid, tenantId: 'foreign' }, { ...valid, planRevision: -1 }, { ...valid, planId: '../other' }]) {
        expect(await h.controller.openTarget(target)).toBe(false);
    }
    expect(getter).not.toHaveBeenCalled(); expect(h.request).toHaveBeenCalledTimes(count); expect(h.root.textContent).toBe(before);
    expect(() => mount(h.root, { ...h.options, initialTarget: accessor })).toThrow('improvement_client_invalid');
    expect(getter).not.toHaveBeenCalled();
});

test.each(['destroy', 'scope'])('late queue target editor results cannot revive %s access or focus', async kind => {
    const waiting = deferred(), actionId = seed().proposals[4].actionId;
    const h = harness({ options: { initialTarget: { planId: 'plan-a', actionId, planRevision: 0 } }, editorRespond: () => waiting.promise });
    await settle(); expect(h.request.mock.calls.at(-1)[0]).toContain('/editor?');
    if (kind === 'destroy') h.controller.destroy(); else h.state.current = false;
    waiting.resolve({ status: 200, value: editorContext(h.state) });
    expect(await h.controller.ready).toBe(false); expect(h.root.textContent).toBe('');
    expect(h.document.activeElement?.tagName).not.toBe('ARTICLE');
});

test.each([401, 403])('a target editor denial %i clears the displayed plan and disables all further target reads', async status => {
    const actionId = seed().proposals[0].actionId;
    const h = harness({ options: { initialTarget: { planId: 'plan-a', actionId, planRevision: 0 } },
        editorRespond: () => ({ status, value: { code: 'access_denied' } }) });
    expect(await h.controller.ready).toBe(false); expect(h.root.querySelectorAll('article')).toEqual([]);
    const count = h.request.mock.calls.length;
    expect(await h.controller.openTarget({ planId: 'plan-a', actionId, planRevision: 0 })).toBe(false);
    expect(h.request).toHaveBeenCalledTimes(count);
});

test('a selected saved assessment is snapshotted but never automatically generates or guesses a plan ID', async () => {
    const selected = source(), expected = clone(selected), h = harness({ options: { sourceAssessment: selected } });
    selected.assessmentId = 'changed'; selected.profileRef.profileId = 'changed';
    expect(await h.controller.ready).toBe(true);
    expect(h.request).toHaveBeenCalledTimes(1); expect(h.options.newId).not.toHaveBeenCalled();
    expect(button(h, 'Create improvement plan for this assessment')).toBeDefined();
    // The assessment is named in plain words; its internal ID is not shown.
    expect(h.root.textContent).toContain('This plan covers all gaps, answers to check and proof jobs from your selected assessment.');
    expect(h.root.textContent).not.toContain(expected.assessmentId); expect(h.root.textContent).not.toContain('changed');
    expect(h.root.querySelectorAll('article')).toEqual([]);
    expect(await h.controller.select('guessed-plan')).toBe(false); expect(h.request).toHaveBeenCalledTimes(1);
});

test('explicit generation sends the exact submitted revision and independent IDs, then reads retained presentation', async () => {
    const selected = source(), h = harness({ options: { sourceAssessment: selected }, respond(path, body, state) {
        if (path.includes('/plans?')) return { status: 200, value: page([]) };
        if (path.endsWith('/execute')) { const plan = seed(body.planId); state.plans.set(body.planId, plan); return { status: 200, value: { schemaVersion: 1, plan: getImprovementPlanView(plan) } }; }
        return { status: 200, value: presentation(state.plans.get(decodeURIComponent(path.split('=')[1]))) };
    } });
    await h.controller.ready; expect(await h.controller.generate()).toBe(true);
    const planId = 'overview-plan-' + selected.revisionSha256;
    expect(h.request.mock.calls[1]).toEqual(['/api/dashboard/improvement/execute', { planId, type: 'generate',
        operationId: 'overview-plan-generate-' + selected.revisionSha256, expectedRevision: null, actionId: null,
        payload: { assessmentId: selected.assessmentId, assessmentRevision: selected.revision, assessmentRevisionSha256: selected.revisionSha256 } }]);
    expect(h.request.mock.calls[2]).toEqual(['/api/dashboard/improvement/view?planId=' + planId]);
    expect(h.root.textContent).toContain('Improvement action plan'); expect(h.options.newId).not.toHaveBeenCalled();
    // The person just created this plan, so the note confirms it instead of calling it existing.
    expect(h.root.textContent).toContain('Your plan has been created and is shown below.');
    expect(h.root.textContent).not.toContain('A plan already exists for this assessment');
});

test('a generate conflict opens the plan already saved for this revision instead of making another', async () => {
    const selected = source(), planId = 'overview-plan-' + selected.revisionSha256;
    const h = harness({ options: { sourceAssessment: selected }, respond(path, body, state) {
        if (path.includes('/plans?')) return { status: 200, value: page([]) };
        if (path.endsWith('/execute')) { state.plans.set(planId, seed(planId)); return { status: 409, value: { code: 'improvement_operation_conflict' } }; }
        return { status: 200, value: presentation(state.plans.get(decodeURIComponent(path.split('=')[1]))) };
    } });
    await h.controller.ready; expect(await h.controller.generate()).toBe(true);
    expect(h.request.mock.calls.filter(call => call[0].endsWith('/execute'))).toHaveLength(1);
    expect(h.request.mock.calls[2]).toEqual(['/api/dashboard/improvement/view?planId=' + planId]);
    expect(h.root.textContent).toContain('Improvement action plan');
    expect(h.root.textContent).toContain('A plan already exists for this assessment, so it is shown below.');
    expect(h.root.textContent).not.toContain('Your plan has been created');
});

test('uncertain writes retain their exact immutable command for explicit retry and hold shell leave', async () => {
    const selected = source(); let attempts = 0, seen;
    const h = harness({ options: { sourceAssessment: selected }, respond(path, body, state) {
        if (path.includes('/plans?')) return { status: 200, value: page([]) };
        if (path.endsWith('/execute')) {
            seen ||= body; expect(body).toBe(seen); expect(Object.isFrozen(body.payload)).toBe(true);
            if (++attempts === 1) throw new Error('PRIVATE synthetic transport loss');
            const plan = seed(body.planId); state.plans.set(body.planId, plan); return { status: 200, value: { schemaVersion: 1, plan: getImprovementPlanView(plan) } };
        }
        return { status: 200, value: presentation(state.plans.get(decodeURIComponent(path.split('=')[1]))) };
    } });
    await h.controller.ready; expect(await h.controller.generate()).toBe(false);
    expect(h.root.textContent).toContain('could not confirm your last change'); expect(h.root.textContent).not.toContain('PRIVATE');
    const leave = jest.fn(); expect(await h.controller.requestLeave(leave)).toBe(false); expect(leave).not.toHaveBeenCalled();
    expect(await h.controller.generate()).toBe(false); expect(h.options.newId).not.toHaveBeenCalled();
    expect(button(h, 'Try saving again')).toBeDefined();
    expect(await h.controller.retry()).toBe(true); expect(attempts).toBe(2); expect(h.options.newId).not.toHaveBeenCalled();
    expect(await h.controller.requestLeave(leave)).toBe(true); expect(leave).toHaveBeenCalledTimes(1);
});

test.each([408, 429])('an unexpected %i response after plan creation retains the operation identity for retry', async status => {
    let attempts = 0, captured;
    const h = harness({ options: { sourceAssessment: source() }, respond(path, body, state) {
        if (path.includes('/plans?')) return { status: 200, value: page([]) };
        if (path.endsWith('/execute')) {
            captured ||= body; expect(body).toBe(captured);
            if (++attempts === 1) {
                state.plans.set(body.planId, seed(body.planId));
                return { status, value: { code: 'intermediary_error' } };
            }
            return { status: 200, value: { schemaVersion: 1, plan: getImprovementPlanView(state.plans.get(body.planId)) } };
        }
        return { status: 200, value: presentation(state.plans.get(decodeURIComponent(path.split('=')[1]))) };
    } });
    await h.controller.ready;
    expect(await h.controller.generate()).toBe(false);
    expect(h.root.textContent).toContain(status === 429 ?
        'Too many requests in a short time. Wait about a minute, then select Try saving again.' : 'could not confirm your last change');
    expect(await h.controller.requestLeave(jest.fn())).toBe(false);
    expect(await h.controller.generate()).toBe(false);
    expect(await h.controller.retry()).toBe(true);
    expect(attempts).toBe(2); expect(h.options.newId).not.toHaveBeenCalled();
    expect(h.state.plans.size).toBe(2); // The fixture's existing plan plus the single created plan.
});

test.each([
    [{ error: 'Too many requests. Please try again later.', retryAfterSeconds: 95 }, 'Wait about 2 minutes, then select Refresh improvement plan.'],
    [{ error: 'Too many requests. Please try again later.', retryAfterSeconds: 20 }, 'Wait about 20 seconds, then select Refresh improvement plan.'],
    [{ code: 'intermediary_error' }, 'Wait about a minute, then select Refresh improvement plan.']
])('a rate-limited read says how long to wait in plain words', async (value, wait) => {
    const h = harness(); await h.controller.ready;
    h.request.mockResolvedValueOnce({ status: 429, value });
    expect(await h.controller.refresh()).toBe(false);
    expect(h.root.textContent).toContain('Too many requests in a short time. ' + wait);
    expect(h.root.textContent).not.toContain('Improvement Plan is unavailable');
    h.request.mockClear();
    expect(await h.controller.refresh()).toBe(true);
    expect(h.root.textContent).not.toContain('Too many requests');
});

test('a rate-limited editor read keeps the plan visible and says how long to wait', async () => {
    const h = harness({ editorRespond: () => ({ status: 429, value: { error: 'Too many requests. Please try again later.', retryAfterSeconds: 30 } }) });
    expect(await h.controller.ready).toBe(false);
    expect(h.root.textContent).toContain('Improvement action plan');
    expect(h.root.textContent).toContain('Too many requests in a short time, so action options are not loaded. Wait about 30 seconds');
});

test.each([401, 403])('denial %i clears presentation and prevents further reads/writes in the old mount', async status => {
    const h = harness(); await h.controller.ready; expect(h.root.querySelectorAll('article').length).toBeGreaterThan(0);
    h.request.mockResolvedValueOnce({ status, value: { code: 'access_denied' } });
    expect(await h.controller.refresh()).toBe(false); expect(h.root.querySelectorAll('article')).toEqual([]);
    expect(h.root.textContent).toContain('access is unavailable'); const count = h.request.mock.calls.length;
    expect(await h.controller.select('plan-a')).toBe(false); expect(await h.controller.refresh()).toBe(false);
    expect(h.request).toHaveBeenCalledTimes(count); expect(button(h, 'Refresh improvement plan')).toBeUndefined();
});

test('external owner operation uses the existing command contract and refreshes read-only retained state', async () => {
    const h = harness(); await h.controller.ready;
    h.request.mockImplementation(async (path, body) => {
        if (path.includes('/editor?')) return { status: 200, value: editorContext(h.state) };
        if (path.endsWith('/execute')) {
            const before = h.state.plans.get('plan-a');
            const after = applyImprovementActionCommand(before, { ...SCOPE, planId: 'plan-a', evaluationOutputSha256: before.source.evaluationOutputSha256,
                actionId: body.actionId, operationId: body.operationId, expectedRevision: body.expectedRevision, actorSubjectKey: ACTOR,
                at: AT, type: body.type, payload: body.payload },
            { ...SCOPE, actorSubjectKey: ACTOR, eligibleOwnerSubjectKeys: [ACTOR] });
            h.state.plans.set('plan-a', after); return { status: 200, value: { schemaVersion: 1, plan: getImprovementPlanView(after) } };
        }
        return { status: 200, value: presentation(h.state.plans.get('plan-a')) };
    });
    const command = { planId: 'plan-a', type: 'assign', operationId: 'assign-a', expectedRevision: 0,
        actionId: h.state.plans.get('plan-a').proposals[0].actionId, payload: { ownerSubjectKey: ACTOR, dueDate: '2026-10-02' } };
    expect(await h.controller.execute(command)).toBe(true);
    expect(h.request.mock.calls.filter(args => args[0].endsWith('/execute'))).toEqual([['/api/dashboard/improvement/execute', command]]);
    expect(h.request.mock.calls.at(-2)).toEqual(['/api/dashboard/improvement/view?planId=plan-a']);
    expect(h.request.mock.calls.at(-1)).toEqual(['/api/dashboard/improvement/editor?planId=plan-a']);
    expect(h.root.textContent).toContain('2 Oct 2026'); expect(h.root.textContent).toContain('Assigned');
    expect(h.root.textContent).toContain('scores are unchanged');
});

test('execute rejects unknown envelope keys and a different retained plan/revision before transport', async () => {
    const h = harness(); await h.controller.ready; const count = h.request.mock.calls.length;
    const base = { planId: 'plan-a', type: 'start', operationId: 'start-a', expectedRevision: 0,
        actionId: seed().proposals[0].actionId, payload: {} };
    for (const command of [{ ...base, tenantId: 'forged' }, { ...base, planId: 'other-plan' }, { ...base, expectedRevision: 1 }, { ...base, type: 'delete' }]) {
        expect(await h.controller.execute(command)).toBe(false);
    }
    expect(h.request).toHaveBeenCalledTimes(count);
});

test('pagination uses validated server cursor and does not accumulate an unbounded list or select another plan', async () => {
    const first = Array.from({ length: 20 }, (_, n) => ({ planId: 'plan-' + String(n).padStart(2, '0'), planRevision: 0 }));
    const h = harness({ options: { sourceAssessment: source() }, respond(path) {
        return { status: 200, value: path.includes('afterPlanId=') ? page([{ planId: 'plan-z', planRevision: 0 }]) : page(first, 'plan-19') };
    } });
    await h.controller.ready; button(h, 'More saved plans').click();
    await new Promise(resolve => setImmediate(resolve));
    expect(h.request.mock.calls[1]).toEqual(['/api/dashboard/improvement/plans?limit=20&afterPlanId=plan-19']);
    expect(h.root.querySelectorAll('option').map(option => option.value)).toEqual(['', 'plan-z']);
    expect(button(h, 'More saved plans')).toBeUndefined();
});

test.each([
    value => { value.scope.organisationId = 'foreign'; },
    value => { value.plans = [{ planId: 'plan-a', planRevision: -1 }]; },
    value => { value.plans = [{ planId: 'plan-a', planRevision: 0 }, { planId: 'plan-a', planRevision: 0 }]; },
    value => { value.plans = [{ planId: 'plan-z', planRevision: 0 }, { planId: 'plan-a', planRevision: 0 }]; },
    value => { value.nextAfterPlanId = 'plan-a'; },
    value => { value.extra = 'unknown'; }
])('malformed or foreign plan index is withheld', async change => {
    const value = page(); change(value); const h = harness({ respond: () => ({ status: 200, value }) });
    expect(await h.controller.ready).toBe(false); expect(h.root.querySelectorAll('article')).toEqual([]);
    expect(h.root.querySelectorAll('option').map(option => option.value)).toEqual(['']); expect(h.request).toHaveBeenCalledTimes(1);
});

test('a changed tenant on refresh cannot replace the pinned scope', async () => {
    const h = harness(); await h.controller.ready;
    h.request.mockResolvedValueOnce({ status: 200, value: page(undefined, null, { ...SCOPE, tenantId: 'other-tenant' }) });
    expect(await h.controller.refresh()).toBe(false); expect(h.root.querySelectorAll('article')).toEqual([]);
    expect(h.root.textContent).toContain('unavailable');
});

test.each(['destroy', 'scope'])('late %s results cannot render or initiate more work', async kind => {
    const waiting = deferred(), h = harness({ respond: () => waiting.promise });
    const retainedRefresh = button(h, 'Refresh improvement plan');
    if (kind === 'destroy') h.controller.destroy(); else h.state.current = false;
    waiting.resolve({ status: 200, value: page() }); expect(await h.controller.ready).toBe(false);
    expect(h.root.textContent).toBe(''); retainedRefresh.click(); expect(h.request).toHaveBeenCalledTimes(1);
    const leave = jest.fn(); expect(await h.controller.requestLeave(leave)).toBe(false); expect(leave).not.toHaveBeenCalled();
});

test('replacing a controller retires late reads without clearing the new owner', async () => {
    const first = deferred(), h = harness({ respond: () => first.promise });
    const second = mount(h.root, { ...h.options, request: async () => ({ status: 200, value: page([]) }) });
    expect(await second.ready).toBe(true); const rendered = h.root.textContent;
    first.resolve({ status: 200, value: page() }); expect(await h.controller.ready).toBe(false); expect(h.root.textContent).toBe(rendered);
});

test('hostile selected source accessors and invalid closed source fail before requests or disclosure', () => {
    const dom = createDom(), request = jest.fn(), selected = source(), getter = jest.fn();
    Object.defineProperty(selected, 'assessmentId', { enumerable: true, get: getter });
    const options = { request, isCurrent: () => true, newId: () => 'new-id', organisationId: SCOPE.organisationId, sourceAssessment: selected };
    expect(() => mount(dom.root, options)).toThrow('improvement_client_invalid'); expect(getter).not.toHaveBeenCalled(); expect(request).not.toHaveBeenCalled();
    expect(() => mount(dom.root, { ...options, sourceAssessment: { ...source(), extra: 'unsupported' } })).toThrow('improvement_client_invalid');
});

test('view identity and generated evaluation source are bound before rendering', async () => {
    const value = clone(presentation(seed())); value.scope.planId = 'other-plan';
    const h = harness({ respond: path => ({ status: 200, value: path.includes('/plans?') ? page() : value }) });
    expect(await h.controller.ready).toBe(false); expect(h.root.querySelectorAll('article')).toEqual([]);
});

test.each([503, 'malformed'])('unconfirmed %s acknowledgement retains the original command until explicit retry', async outcome => {
    let posted;
    const h = harness({ options: { sourceAssessment: source() }, respond(path, body) {
        if (path.includes('/plans?')) return { status: 200, value: page([]) };
        posted ||= body;
        return outcome === 'malformed' ? { status: 200, value: { schemaVersion: 1, plan: { planId: 'foreign-plan' } } } :
            { status: outcome, value: { code: 'improvement_outcome_ambiguous' } };
    } });
    await h.controller.ready; expect(await h.controller.generate()).toBe(false);
    const count = h.request.mock.calls.length; expect(count).toBe(2);
    expect(h.root.textContent).toContain('could not confirm your last change');
    expect(await h.controller.requestLeave(jest.fn())).toBe(false);
    expect(await h.controller.refresh()).toBe(false); expect(h.request).toHaveBeenCalledTimes(count);
    expect(await h.controller.retry()).toBe(false); expect(h.request.mock.calls.at(-1)[1]).toBe(posted);
    expect(h.options.newId).not.toHaveBeenCalled();
});

test('definite rejected generation releases its retry identity and shell leave without claiming a saved plan', async () => {
    const h = harness({ options: { sourceAssessment: source() }, respond(path) {
        return path.includes('/plans?') ? { status: 200, value: page([]) } : { status: 409, value: { code: 'improvement_source_conflict' } };
    } });
    await h.controller.ready; expect(await h.controller.generate()).toBe(false);
    expect(button(h, 'Try saving again')).toBeUndefined(); expect(h.root.querySelectorAll('article')).toEqual([]);
    const leave = jest.fn(); expect(await h.controller.requestLeave(leave)).toBe(true); expect(leave).toHaveBeenCalledTimes(1);
});

test('external command data is frozen before awaiting transport and late authority loss withholds its response', async () => {
    const h = harness(); await h.controller.ready; const pending = deferred();
    h.request.mockImplementationOnce(() => pending.promise);
    const command = { planId: 'plan-a', type: 'assign', operationId: 'assign-a', expectedRevision: 0,
        actionId: seed().proposals[0].actionId, payload: { ownerSubjectKey: ACTOR, dueDate: '2026-10-02' } };
    const result = h.controller.execute(command); command.payload.dueDate = '2030-01-01'; command.operationId = 'changed';
    const captured = h.request.mock.calls.at(-1)[1]; expect(captured.operationId).toBe('assign-a');
    expect(captured.payload.dueDate).toBe('2026-10-02'); expect(Object.isFrozen(captured.payload)).toBe(true);
    h.state.current = false; pending.resolve({ status: 200, value: { schemaVersion: 1, plan: getImprovementPlanView(seed()) } });
    expect(await result).toBe(false); expect(h.root.textContent).toBe('');
    expect(await h.controller.retry()).toBe(false);
});

test('a plan created from the selected source cannot render a different evaluation output', async () => {
    const h = harness({ options: { sourceAssessment: source() }, respond(path, body, state) {
        if (path.includes('/plans?')) return { status: 200, value: page([]) };
        if (path.endsWith('/execute')) { state.created = seed(body.planId); return { status: 200, value: { schemaVersion: 1, plan: getImprovementPlanView(state.created) } }; }
        const model = clone(presentation(state.created)); model.source.evaluationOutputSha256 = 'b'.repeat(64);
        return { status: 200, value: model };
    } });
    await h.controller.ready; expect(await h.controller.generate()).toBe(false); expect(h.root.querySelectorAll('article')).toEqual([]);
});

test('hostile response accessors and command payload getters are rejected without invoking hooks', async () => {
    const h = harness(); await h.controller.ready; const getter = jest.fn(), command = {
        planId: 'plan-a', type: 'start', operationId: 'start-a', expectedRevision: 0, actionId: seed().proposals[0].actionId
    };
    Object.defineProperty(command, 'payload', { enumerable: true, get: getter });
    const count = h.request.mock.calls.length; expect(await h.controller.execute(command)).toBe(false);
    expect(getter).not.toHaveBeenCalled(); expect(h.request).toHaveBeenCalledTimes(count);
    const result = { status: 200 }; Object.defineProperty(result, 'value', { enumerable: true, get: getter });
    h.request.mockResolvedValueOnce(result); expect(await h.controller.refresh()).toBe(false); expect(getter).not.toHaveBeenCalled();
});

test('toolbar controls keep their DOM identity and keyboard focus through a retained refresh', async () => {
    const h = harness(); await h.controller.ready; h.state.plans.set('plan-b', seed('plan-b')); await h.controller.refresh();
    const control = button(h, 'Refresh improvement plan'), picker = h.root.querySelector('select'); control.focus();
    const pending = deferred(); h.request.mockImplementationOnce(() => pending.promise);
    const done = h.controller.refresh(); expect(control.disabled).toBe(true);
    pending.resolve({ status: 200, value: page(['plan-a', 'plan-b'].map(planId => ({ planId, planRevision: 0 }))) }); expect(await done).toBe(true);
    expect(button(h, 'Refresh improvement plan')).toBe(control); expect(h.root.querySelector('select')).toBe(picker);
    expect(h.document.activeElement).toBe(control); expect(control.disabled).toBe(false);
    expect(picker.parentElement.classList.contains('picture-toolbar')).toBe(true);
});

describe('board summary reads the selected assessment plan', () => {
    const selected = { ...source(), revision: 1 };
    const planId = 'overview-plan-' + selected.revisionSha256;
    const named = append(seed(planId), 'assign', { ownerLabel: 'Moana', dueDate: '2026-11-24' });
    const plan = append(named, 'assign', { ownerSubjectKey: OTHER, dueDate: '2026-11-25' }, named.proposals.find(row => row.actionId !== named.commands[0].actionId).actionId);
    const saved = presentation(plan);
    const editor = canWrite => editorContext({ plans: new Map([[planId, plan]]) }, planId, canWrite);
    const reply = value => ({ status: 200, value });
    test.each([true, false])('uses only the current per-action assign options (write %s)', async canWrite => {
        const choices = editor(canWrite); choices.actions[0].commands = [];
        const read = jest.fn().mockResolvedValueOnce(reply(saved)).mockResolvedValueOnce(reply(choices));
        const actions = await readBoardPlan(read, SCOPE.organisationId, selected);
        expect(read.mock.calls).toEqual([['/api/dashboard/improvement/view?planId=' + planId], ['/api/dashboard/improvement/editor?planId=' + planId]]);
        for (const [index, row] of saved.actions.entries()) {
            const item = actions.find(action => action.itemId === row.itemId);
            expect(item.editTarget).toEqual(canWrite && index !== 0 ? { actionId: row.actionId, planId, planRevision: 2 } : null);
            expect(item.dueDate).toBe(row.dueDate);
            expect(item.status).toBe(row.status);
            expect(item.owner).toBe(row.ownerLabel || (row.ownerSubjectKey ? 'Assigned in Improvement Plan' : null));
        }
        expect(actions.map(item => item.owner)).toContain('Moana');
        expect(JSON.stringify(actions)).not.toContain(OTHER);
    });
    test('absent plan does not generate one; denied and failed reads do not publish assignments', async () => {
        const read = jest.fn().mockResolvedValue({ status: 404 });
        expect(await readBoardPlan(read, SCOPE.organisationId, selected)).toBeNull();
        expect(read.mock.calls).toEqual([['/api/dashboard/improvement/view?planId=' + planId]]);
        for (const status of [403, 503]) {
            read.mockResolvedValueOnce(reply(saved)).mockResolvedValueOnce({ status });
            await expect(readBoardPlan(read, SCOPE.organisationId, selected)).rejects.toThrow();
        }
    });
    test.each(['organisation', 'plan', 'assessment', 'revision', 'digest', 'editor tenant', 'editor revision', 'editor action'])(
        'withholds a mismatched %s', async key => {
            const value = clone(saved), options = editor(true);
            if (key === 'organisation') value.scope.organisationId = 'other-org';
            if (key === 'plan') value.scope.planId = 'other-plan';
            if (key === 'assessment') value.source.assessmentId = 'other-assessment';
            if (key === 'revision') value.source.assessmentRevision = 'rev-2';
            if (key === 'digest') value.source.evaluationOutputSha256 = 'b'.repeat(64);
            if (key === 'editor tenant') options.scope.tenantId = 'other-tenant';
            if (key === 'editor revision') options.planRevision++;
            if (key === 'editor action') options.actions[0].actionId = 'other-action';
            const read = jest.fn().mockResolvedValueOnce(reply(value)).mockResolvedValueOnce(reply(options));
            await expect(readBoardPlan(read, SCOPE.organisationId, selected)).rejects.toThrow();
        });
    test('only explicitly saved fields return in a fresh board read for that question', async () => {
        const initial = seed(planId), row = initial.proposals[2];
        const h = harness({ options: { initialTarget: { planId, planRevision: 0, actionId: row.actionId }, openOwnerForm: true } });
        h.state.plans.set(planId, initial);
        expect(await h.controller.ready).toBe(true);
        field(h, 'Owner name').value = 'Casey'; field(h, 'Due date').value = '2026-11-27';
        const boardRead = async () => (await readBoardPlan(h.request, SCOPE.organisationId, selected)).find(item => item.itemId === row.itemId);
        expect(await boardRead()).toMatchObject({ owner: null, dueDate: null });
        expect(h.request.mock.calls.some(([, body]) => body)).toBe(false);
        await submitForm(h);
        expect(await boardRead()).toMatchObject({ owner: 'Casey', dueDate: '2026-11-27' });
        const writes = h.request.mock.calls.filter(([, body]) => body);
        expect(writes).toHaveLength(1);
        expect(writes[0][1]).toMatchObject({ type: 'assign', planId, actionId: row.actionId, expectedRevision: 0 });
        h.controller.destroy();
    });
    test('Plan this shows the scope of the saved plan and keeps the selected action open through assignment and start', async () => {
        const plan = seed(planId), actionId = plan.proposals[2].actionId;
        const h = harness({ options: { sourceAssessment: selected, initialTarget: { planId, actionId, planRevision: 0 }, openOwnerForm: true } });
        h.state.plans.set(planId, plan);
        expect(await h.controller.ready).toBe(true);
        expect(form(h).textContent).toContain('Your plan includes 9 gaps to fix, 2 answers to check and 3 proof jobs. Start with this one.');
        expect(h.root.querySelectorAll('p').filter(visible).map(p => p.textContent).join(' ')).not.toMatch(/plan already exists|plan has been created/i);
        const groups = h.root.querySelectorAll('.improvement-action-group');
        expect(groups.filter(group => group.open)).toEqual([rowFor(h, actionId).parentElement]);
        expect(groups[0].children[0].textContent).toBe('Selected action');
        expect(groups[0].querySelectorAll('article')).toHaveLength(1);
        expect(h.root.querySelectorAll('article')).toHaveLength(14);
        expect(h.document.activeElement).toBe(field(h, 'Owner name'));
        field(h, 'Owner name').value = 'Workshop lead';
        field(h, 'Due date').value = '2026-11-27';
        await submitForm(h);
        button(h, 'Start action').click();
        expect(button(h, 'Save and start')).toBe(h.document.activeElement);
        await submitForm(h);
        expect(rowFor(h, actionId).textContent).toContain('In progress');
        expect(h.request.mock.calls.filter(([, body]) => body).map(([, body]) => [body.type, body.actionId]))
            .toEqual([['assign', actionId], ['start', actionId]]);
    });
    test.each([true, false])('the handoff rechecks assignment before opening a draft (write %s)', async canWrite => {
        const actionId = seed().proposals[2].actionId;
        const h = harness({ canWrite, options: { initialTarget: { planId: 'plan-a', planRevision: 0, actionId }, openOwnerForm: true } });
        expect(await h.controller.ready).toBe(true);
        expect(!!form(h)).toBe(canWrite);
        expect(h.request.mock.calls.every(call => call.length === 1)).toBe(true);
        if (canWrite) expect(field(h, 'Owner name')).toBe(h.document.activeElement);
    });
});

function assigned() { return append(seed(), 'assign', { ownerSubjectKey: ACTOR, dueDate: '2026-10-02' }); }
function started() { return append(assigned(), 'start', {}); }
function completed() { return append(started(), 'complete', { note: 'Recorded workflow completion.', evidenceReference: 'synthetic:evidence:original' }); }
const OPERATIONS = [
    { type: 'assign', label: 'Assign to me', state: seed, values: { 'Due date': '2026-10-02' }, payload: { ownerSubjectKey: ACTOR, dueDate: '2026-10-02' } },
    { type: 'start', label: 'Start action', state: assigned, values: {}, payload: {} },
    { type: 'block', label: 'Block action', state: started, values: { 'Block reason': 'Awaiting an agreed dependency.' }, payload: { reason: 'Awaiting an agreed dependency.' } },
    { type: 'complete', label: 'Complete action', state: started,
        values: { 'Completion note': 'Recorded workflow completion.', 'Where the proof is kept (required)': 'synthetic:evidence:completion' },
        payload: { note: 'Recorded workflow completion.', evidenceReference: 'synthetic:evidence:completion' } },
    { type: 'reopen', label: 'Reopen action', state: completed, values: { 'Reopen reason': 'Follow-up work remains.' }, payload: { reason: 'Follow-up work remains.' } },
    { type: 'assign', label: 'Set owner and due date', state: seed, values: { 'Owner name': '  Aroha   Ngata ', 'Due date': '2026-10-02' },
        payload: { ownerLabel: 'Aroha Ngata', dueDate: '2026-10-02' } }
];
const OWNER_LABEL_HELP = 'Enter the owner’s name in 1 to 80 characters. Use a name rather than an email address, and not the words “all” or “unassigned”.';
function labelOwned() { return append(seed(), 'assign', { ownerLabel: 'Aroha Ngata', dueDate: '2026-10-02' }); }

test('a label-owned action shows its named owner and can be started without a platform owner', async () => {
    const h = harness({ plan: labelOwned() }); expect(await h.controller.ready).toBe(true);
    const actionId = chooseAction(h);
    expect(h.root.textContent).toContain('Status: Open. Owner: Aroha Ngata. Due date: 2 Oct 2026.');
    expect(h.root.textContent).toContain('Aroha Ngata (named owner)');
    expect(button(h, 'Assign to me')).toBeDefined(); button(h, 'Set owner and due date').click();
    expect(field(h, 'Owner name').value).toBe('Aroha Ngata'); expect(field(h, 'Owner name').maxLength).toBe(80);
    expect(field(h, 'Owner name').parentElement.tagName).toBe('LABEL'); button(h, 'Cancel changes').click();
    button(h, 'Start action').click(); await submitForm(h);
    expect(h.request.mock.calls.filter(([path]) => path.endsWith('/execute'))[0][1]).toMatchObject({ type: 'start', actionId, payload: {} });
    const action = getImprovementPlanView(h.state.plans.get('plan-a')).actions.find(row => row.actionId === actionId);
    expect(action).toMatchObject({ status: 'in_progress', ownerSubjectKey: null, ownerLabel: 'Aroha Ngata' });
});

test.each(['', '   ', 'aroha@example.nz', 'Unassigned', 'ＡＬＬ', 'x'.repeat(81)])('owner name %j shows plain-English help without sending', async value => {
    const h = harness(); expect(await h.controller.ready).toBe(true); chooseAction(h);
    button(h, 'Set owner and due date').click();
    const owner = fill(h, 'Owner name', value); fill(h, 'Due date', '2026-10-02'); const count = h.request.mock.calls.length;
    await submitForm(h);
    expect(h.request).toHaveBeenCalledTimes(count); expect(h.options.newId).not.toHaveBeenCalled();
    expect(h.document.activeElement).toBe(owner); expect(owner.getAttribute('aria-invalid')).toBe('true');
    expect(owner.parentElement.querySelector('span').textContent).toBe(OWNER_LABEL_HELP);
});

test('a server owner_label_invalid keeps the draft and shows inline owner help', async () => {
    const h = harness({ respond(path, body, state) {
        if (path.endsWith('/execute')) return { status: 400, value: { code: 'owner_label_invalid' } };
        if (path.includes('/plans?')) return { status: 200, value: page() };
        return { status: 200, value: presentation(state.plans.get('plan-a')) };
    } });
    expect(await h.controller.ready).toBe(true); chooseAction(h); button(h, 'Set owner and due date').click();
    const retained = form(h), owner = fill(h, 'Owner name', 'Aroha Ngata'); fill(h, 'Due date', '2026-10-02');
    await submitForm(h);
    expect(h.request.mock.calls.filter(([path]) => path.endsWith('/execute'))[0][1].payload).toEqual({ ownerLabel: 'Aroha Ngata', dueDate: '2026-10-02' });
    expect(form(h)).toBe(retained); expect(owner.disabled).toBe(false); expect(h.document.activeElement).toBe(owner);
    expect(owner.getAttribute('aria-invalid')).toBe('true'); expect(owner.parentElement.querySelector('span').textContent).toBe(OWNER_LABEL_HELP);
    expect(h.root.textContent).toContain('Improvement action plan'); expect(button(h, 'Try saving again')).toBeUndefined();
});

test.each(OPERATIONS)('actual $type form sends the retained command and refreshes its resulting view/editor', async operation => {
    const h = harness({ plan: operation.state() }); expect(await h.controller.ready).toBe(true);
    const before = h.state.plans.get('plan-a'), actionId = chooseAction(h);
    const action = presentation(before).actions.find(row => row.actionId === actionId);
    const updateName = rowFor(h, actionId).querySelector('button').getAttribute('aria-label');
    expect(updateName).toContain('Control to review'); expect(updateName).not.toContain(actionId);
    const trigger = button(h, operation.label); expect(trigger).toBeDefined(); trigger.focus(); trigger.click();
    expect(form(h)).toBeDefined(); expect(button(h, 'Cancel changes')).toBeDefined();
    expect(h.document.activeElement.closest('form')).toBe(form(h));
    if (operation.type === 'assign') {
        expect(field(h, 'Due date').type).toBe('date'); expect(field(h, 'Due date').required).toBe(true);
    }
    for (const [label, value] of Object.entries(operation.values)) fill(h, label, value);
    await submitForm(h);
    const writes = h.request.mock.calls.filter(([path]) => path === '/api/dashboard/improvement/execute');
    expect(writes).toEqual([['/api/dashboard/improvement/execute', { planId: 'plan-a', type: operation.type, operationId: 'generated-1',
        expectedRevision: before.commands.length, actionId, payload: operation.payload }]]);
    expect(Object.isFrozen(writes[0][1].payload)).toBe(true); expect(h.options.newId).toHaveBeenCalledTimes(1);
    expect(h.state.plans.get('plan-a').commands).toHaveLength(before.commands.length + 1);
    expect(h.request.mock.calls.slice(-2).map(([path]) => path)).toEqual(['/api/dashboard/improvement/view?planId=plan-a',
        '/api/dashboard/improvement/editor?planId=plan-a']);
    expect(form(h)).toBeUndefined(); expect(h.root.textContent).toContain('scores are unchanged');
    expect(h.document.activeElement).toBe(rowFor(h, actionId).querySelector('button'));
    if (operation.type === 'complete') expect(h.root.textContent).toContain('unverified');
});

test('read-only editor context retains the read-only view without forms or action commands', async () => {
    const h = harness({ canWrite: false }); expect(await h.controller.ready).toBe(true);
    expect(h.root.textContent).toContain('Improvement action plan');
    expect(h.root.textContent).toContain('Choose Update to make changes, or Details and history to review the record.');
    expect(h.root.textContent).toContain('This plan is read-only for the current access.');
    for (const operation of OPERATIONS) expect(button(h, operation.label)).toBeUndefined();
    expect(form(h)).toBeUndefined(); expect(h.options.newId).not.toHaveBeenCalled();
    const before = h.request.mock.calls.length;
    expect(await h.controller.execute({ planId: 'plan-a', type: 'assign', operationId: 'forged-write', expectedRevision: 0,
        actionId: seed().proposals[0].actionId, payload: { ownerSubjectKey: ACTOR, dueDate: '2026-10-02' } })).toBe(false);
    expect(h.request).toHaveBeenCalledTimes(before);
});

test('available action controls follow server commands rather than guessing from a ready module or view status', async () => {
    const h = harness({ plan: assigned(), editorRespond(_path, _body, state) {
        const context = editorContext(state); context.actions.forEach(action => { action.commands = ['assign']; });
        return { status: 200, value: context };
    } });
    await h.controller.ready; chooseAction(h);
    expect(button(h, 'Assign to me')).toBeDefined(); expect(button(h, 'Start action')).toBeUndefined();
});

test('the public execute path cannot invent a different assignment owner than the current server choice', async () => {
    const h = harness(); await h.controller.ready; const before = h.request.mock.calls.length;
    expect(await h.controller.execute({ planId: 'plan-a', type: 'assign', operationId: 'assign-foreign-owner', expectedRevision: 0,
        actionId: presentation(h.state.plans.get('plan-a')).actions[0].actionId,
        payload: { ownerSubjectKey: OTHER, dueDate: '2026-10-02' } })).toBe(false);
    expect(h.request).toHaveBeenCalledTimes(before);
});

test('a server-permitted start can operate an action owned by another eligible member', async () => {
    const plan = append(seed(), 'assign', { ownerSubjectKey: OTHER, dueDate: '2026-10-02' });
    const h = harness({ plan }); await h.controller.ready; const actionId = chooseAction(h);
    expect(button(h, 'Start action')).toBeDefined(); button(h, 'Start action').click(); await submitForm(h);
    expect(h.request.mock.calls.filter(([path]) => path.endsWith('/execute'))).toEqual([['/api/dashboard/improvement/execute', {
        planId: 'plan-a', type: 'start', operationId: 'generated-1', expectedRevision: 1, actionId, payload: {}
    }]]);
    const action = getImprovementPlanView(h.state.plans.get('plan-a')).actions.find(row => row.actionId === actionId);
    expect(action.status).toBe('in_progress'); expect(action.ownerSubjectKey).toBe(OTHER);
});

test('a blocked action can be completed through the real form when the server permits it', async () => {
    const plan = append(started(), 'block', { reason: 'Recorded blocker awaiting review.' });
    const h = harness({ plan }); await h.controller.ready; const actionId = chooseAction(h);
    expect(button(h, 'Complete action')).toBeDefined(); button(h, 'Complete action').click();
    fill(h, 'Completion note', 'Recorded workflow completion after review.');
    fill(h, 'Where the proof is kept (required)', 'synthetic:evidence:blocked-completion'); await submitForm(h);
    const action = getImprovementPlanView(h.state.plans.get('plan-a')).actions.find(row => row.actionId === actionId);
    expect(action.status).toBe('completed'); expect(action.blockedReason).toBeNull();
    expect(action.completion.evidenceVerification).toBe('not_verified');
    expect(h.request.mock.calls.filter(([path]) => path.endsWith('/execute'))[0][1]).toMatchObject({
        type: 'complete', expectedRevision: 3, actionId,
        payload: { note: 'Recorded workflow completion after review.', evidenceReference: 'synthetic:evidence:blocked-completion' }
    });
});

test('editor action identity matches the complete view set independently of server row order', async () => {
    const h = harness({ editorRespond(_path, _body, state) {
        const context = editorContext(state); context.actions.reverse(); return { status: 200, value: context };
    } });
    expect(await h.controller.ready).toBe(true); chooseAction(h);
    expect(button(h, 'Assign to me')).toBeDefined();
});

test.each([
    context => { context.scope.tenantId = 'other-tenant'; },
    context => { context.scope.organisationId = 'other-organisation'; },
    context => { context.scope.planId = 'other-plan'; },
    context => { context.planRevision++; },
    context => { context.asOf = 'not-an-instant'; },
    context => { context.canWrite = 'true'; },
    context => { context.actions[0].actionId = 'other-action'; },
    context => { context.actions.pop(); },
    context => { context.actions.push(clone(context.actions[0])); },
    context => { context.ownerChoices[0].label = 'Invented person'; },
    context => { context.ownerChoices.push({ subjectKey: ACTOR.replace(/222222222222$/, '333333333333'), label: 'Assign to me' }); },
    context => { context.actions[0].commands = ['delete']; },
    context => { context.actions[0].commands = ['assign', 'assign']; },
    context => { context.extra = 'unsupported'; }
])('unmatched or malformed fresh editor context never enables a write form', async change => {
    const h = harness({ editorRespond(_path, _body, state) { const context = editorContext(state); change(context); return { status: 200, value: context }; } });
    await h.controller.ready;
    for (const operation of OPERATIONS) expect(button(h, operation.label)).toBeUndefined();
    expect(form(h)).toBeUndefined(); expect(h.request.mock.calls.filter(([path]) => path.endsWith('/execute'))).toEqual([]);
});

test('the retained history limit exposes no new action commands even for a current writer', async () => {
    const first = assigned(), template = first.commands[0];
    const limited = { ...seed(), commands: Array.from({ length: 1024 }, (_, revision) => ({ ...clone(template),
        operationId: 'history-' + revision, expectedRevision: revision })) };
    const h = harness({ plan: limited, editorRespond(_path, _body, state) {
        const context = editorContext(state); context.actions.forEach(action => { action.commands = []; });
        return { status: 200, value: context };
    } });
    expect(await h.controller.ready).toBe(true); expect(presentation(limited).planRevision).toBe(1024);
    for (const operation of OPERATIONS) expect(button(h, operation.label)).toBeUndefined();
    expect(form(h)).toBeUndefined(); expect(h.options.newId).not.toHaveBeenCalled();
});

test('cancel clears a local action draft without allocating an operation or sending a write', async () => {
    const h = harness(); await h.controller.ready; chooseAction(h); button(h, 'Assign to me').click();
    fill(h, 'Due date', '2026-10-02'); const before = h.request.mock.calls.length, leave = jest.fn();
    expect(await h.controller.requestLeave(leave)).toBe(false); expect(leave).not.toHaveBeenCalled();
    expect(await h.controller.refresh()).toBe(false); expect(await h.controller.select('plan-a')).toBe(false);
    expect(h.request).toHaveBeenCalledTimes(before); expect(h.options.newId).not.toHaveBeenCalled();
    button(h, 'Cancel changes').click(); expect(form(h)).toBeUndefined();
    expect(h.document.activeElement.textContent).toBe('Update');
    expect(h.request).toHaveBeenCalledTimes(before); expect(h.options.newId).not.toHaveBeenCalled();
    expect(await h.controller.requestLeave(leave)).toBe(true); expect(leave).toHaveBeenCalledTimes(1);
});

const FORM_VALIDATION_MESSAGES = {
    'Due date': 'Enter a valid due date, then save again.',
    'Block reason': 'Enter a block reason of up to 1000 characters using plain text, then save again.',
    'Reopen reason': 'Enter a reopen reason of up to 1000 characters using plain text, then save again.',
    'Completion note': 'Enter a completion note of up to 1000 characters using plain text, then save again.',
    'Where the proof is kept (required)': 'Use a short reference of up to 180 characters, with no spaces at the start or end. Web addresses and file paths cannot be used.'
};
const INVALID_ACTION_FIELDS = [
    ...[
        ['empty date', ''], ['non-calendar date', '2026-02-30'], ['invalid leap day', '2026-02-29'],
        ['wrong format', '02/10/2026'], ['timestamp instead of calendar day', '2026-10-02T00:00:00.000Z'],
        ['surrounding spaces', ' 2026-10-02 ']
    ].map(([description, value]) => ({ type: 'assign', field: 'Due date', description, value })),
    ...[
        ['block', 'Block reason'], ['reopen', 'Reopen reason'], ['complete', 'Completion note']
    ].flatMap(([type, field]) => [
        ['empty text', ''], ['whitespace-only text', ' \n\t '], ['overlong text', 'x'.repeat(1001)],
        ['control character', 'Recorded\u0000text'], ['lone high surrogate', 'Recorded\ud800text'],
        ['lone low surrogate', 'Recorded\udc00text']
    ].map(([description, value]) => ({ type, field, description, value }))),
    ...[
        ['empty reference', ''], ['whitespace-only reference', ' '], ['leading space', ' synthetic:evidence:completion'],
        ['trailing space', 'synthetic:evidence:completion '], ['overlong reference', 'x'.repeat(181)],
        ['control character', 'record\u0000id'], ['newline', 'record\nid'], ['lone high surrogate', 'record\ud800id'],
        ['lone low surrogate', 'record\udc00id'], ['HTTPS URL', 'https://forbidden.invalid/evidence'],
        ['scheme URL', 'custom://forbidden.invalid/evidence'], ['data URI', 'data:text/plain,unverified'],
        ['absolute file path', '/tmp/evidence'], ['relative file path', './evidence'],
        ['parent file path', '../evidence'], ['Windows file path', 'C:\\evidence'], ['UNC path', '\\\\host\\evidence']
    ].map(([description, value]) => ({ type: 'complete', field: 'Where the proof is kept (required)', description, value }))
];

test.each(INVALID_ACTION_FIELDS)('$type form identifies $description in $field and saves the corrected same draft once', async invalid => {
    const operation = OPERATIONS.find(item => item.type === invalid.type), before = operation.state();
    const h = harness({ plan: before }); expect(await h.controller.ready).toBe(true);
    const actionId = chooseAction(h); button(h, operation.label).click();
    const retainedForm = form(h), values = { ...operation.values, [invalid.field]: invalid.value };
    for (const [name, value] of Object.entries(values)) fill(h, name, value);
    const control = field(h, invalid.field), feedback = control.parentElement.querySelector('span'), requestCount = h.request.mock.calls.length;
    const message = invalid.field === 'Where the proof is kept (required)' && String(invalid.value).trim() === ''
        ? 'Enter where the proof is kept, for example ticket IT-204. This is required.'
        : FORM_VALIDATION_MESSAGES[invalid.field];
    expect(retainedForm.noValidate).toBe(true);
    expect(control.getAttribute('aria-describedby')).toBeNull(); expect(feedback.hidden).toBe(true); expect(feedback.textContent).toBe('');
    await submitForm(h);
    expect(form(h)).toBe(retainedForm); expect(h.state.plans.get('plan-a')).toBe(before);
    expect(h.request).toHaveBeenCalledTimes(requestCount); expect(h.options.newId).not.toHaveBeenCalled();
    expect(h.root.querySelector('[role="status"]').textContent).toBe(message);
    expect(h.document.activeElement).toBe(control); expect(control.getAttribute('aria-invalid')).toBe('true');
    const descriptionId = control.getAttribute('aria-describedby');
    expect(descriptionId).toMatch(/^improvement-action-field-feedback-\d+$/);
    expect(h.root.querySelectorAll('[id="' + descriptionId + '"]')).toEqual([feedback]);
    expect(feedback.hidden).toBe(false); expect(feedback.textContent).toBe(message);
    for (const [name, value] of Object.entries(values)) expect(field(h, name).value).toBe(value);

    fill(h, invalid.field, operation.values[invalid.field]); await submitForm(h);
    expect(h.request.mock.calls.filter(([path]) => path.endsWith('/execute'))).toEqual([['/api/dashboard/improvement/execute', {
        planId: 'plan-a', type: operation.type, operationId: 'generated-1', expectedRevision: before.commands.length,
        actionId, payload: operation.payload
    }]]);
    expect(h.options.newId).toHaveBeenCalledTimes(1); expect(form(h)).toBeUndefined();
    expect(h.state.plans.get('plan-a').commands).toHaveLength(before.commands.length + 1);
    expect(control.getAttribute('aria-invalid')).toBeNull(); expect(control.getAttribute('aria-describedby')).toBeNull();
    expect(feedback.hidden).toBe(true); expect(feedback.textContent).toBe('');
});

test('completion validation moves focus to the next invalid field without discarding either value or sending a command', async () => {
    const before = started(), h = harness({ plan: before }); expect(await h.controller.ready).toBe(true);
    const actionId = chooseAction(h); button(h, 'Complete action').click();
    const note = fill(h, 'Completion note', ' '), reference = fill(h, 'Where the proof is kept (required)', 'https://forbidden.invalid/evidence');
    const retainedForm = form(h), requestCount = h.request.mock.calls.length;
    const noteFeedback = note.parentElement.querySelector('span'), referenceFeedback = reference.parentElement.querySelector('span');
    await submitForm(h);
    expect(h.document.activeElement).toBe(note); expect(note.getAttribute('aria-invalid')).toBe('true');
    expect(h.root.querySelector('[role="status"]').textContent).toBe(FORM_VALIDATION_MESSAGES['Completion note']);
    expect(note.getAttribute('aria-describedby')).toBe(noteFeedback.getAttribute('id'));
    expect(noteFeedback.hidden).toBe(false); expect(noteFeedback.textContent).toBe(FORM_VALIDATION_MESSAGES['Completion note']);
    expect(reference.getAttribute('aria-describedby')).toBeNull(); expect(referenceFeedback.hidden).toBe(true);
    fill(h, 'Completion note', 'Recorded workflow completion.'); await submitForm(h);
    expect(form(h)).toBe(retainedForm); expect(note.getAttribute('aria-invalid')).toBeNull();
    expect(note.getAttribute('aria-describedby')).toBeNull(); expect(noteFeedback.hidden).toBe(true); expect(noteFeedback.textContent).toBe('');
    expect(h.document.activeElement).toBe(reference); expect(reference.getAttribute('aria-invalid')).toBe('true');
    expect(h.root.querySelector('[role="status"]').textContent).toBe(FORM_VALIDATION_MESSAGES['Where the proof is kept (required)']);
    expect(reference.getAttribute('aria-describedby')).toBe(referenceFeedback.getAttribute('id'));
    expect(referenceFeedback.hidden).toBe(false); expect(referenceFeedback.textContent).toBe(FORM_VALIDATION_MESSAGES['Where the proof is kept (required)']);
    expect(note.value).toBe('Recorded workflow completion.'); expect(reference.value).toBe('https://forbidden.invalid/evidence');
    expect(h.request).toHaveBeenCalledTimes(requestCount); expect(h.options.newId).not.toHaveBeenCalled();
    expect(h.state.plans.get('plan-a')).toBe(before);

    fill(h, 'Where the proof is kept (required)', 'synthetic:evidence:completion'); await submitForm(h);
    expect(h.request.mock.calls.filter(([path]) => path.endsWith('/execute'))).toEqual([['/api/dashboard/improvement/execute', {
        planId: 'plan-a', type: 'complete', operationId: 'generated-1', expectedRevision: before.commands.length, actionId,
        payload: { note: 'Recorded workflow completion.', evidenceReference: 'synthetic:evidence:completion' }
    }]]);
    expect(h.options.newId).toHaveBeenCalledTimes(1); expect(form(h)).toBeUndefined();
});

test('simultaneous mounts and a remount keep field descriptions unique without allocating command operations', async () => {
    const h = harness(); expect(await h.controller.ready).toBe(true);
    const otherRoot = h.document.createElement('div'), host = h.document.createElement('main'); host.append(h.root, otherRoot);
    const other = { ...h, root: otherRoot, controller: mount(otherRoot, h.options) }; expect(await other.controller.ready).toBe(true);
    const described = [];
    for (const current of [h, other]) {
        chooseAction(current); button(current, 'Assign to me').click();
        const control = fill(current, 'Due date', ''); await submitForm(current);
        const id = control.getAttribute('aria-describedby'), feedback = control.parentElement.querySelector('span');
        expect(id).toMatch(/^improvement-action-field-feedback-\d+$/);
        expect(host.querySelectorAll('[id="' + id + '"]')).toEqual([feedback]);
        expect(feedback.hidden).toBe(false); expect(feedback.textContent).toBe(FORM_VALIDATION_MESSAGES['Due date']);
        described.push({ id, feedback, root: current.root });
    }
    expect(new Set(described.map(item => item.id)).size).toBe(2);
    expect(h.root.querySelector('[id="' + described[1].id + '"]')).toBeNull();
    expect(other.root.querySelector('[id="' + described[0].id + '"]')).toBeNull();
    other.controller = mount(otherRoot, h.options); expect(await other.controller.ready).toBe(true);
    chooseAction(other); button(other, 'Assign to me').click(); const remountedControl = fill(other, 'Due date', ''); await submitForm(other);
    const remountedId = remountedControl.getAttribute('aria-describedby');
    expect(remountedId).toMatch(/^improvement-action-field-feedback-\d+$/);
    expect(described.some(item => item.id === remountedId)).toBe(false);
    expect(host.querySelector('[id="' + described[1].id + '"]')).toBeNull();
    expect(host.querySelectorAll('[id="' + remountedId + '"]')).toEqual([remountedControl.parentElement.querySelector('span')]);
    expect(h.options.newId).not.toHaveBeenCalled();
    expect(h.request.mock.calls.filter(([path]) => path.endsWith('/execute'))).toEqual([]);
    h.controller.destroy(); other.controller.destroy();
});

test('a 409 keeps the draft for review and requires cancel plus explicit refresh before a new intent', async () => {
    let writes = 0;
    const h = harness({ respond(path, body, state) {
        if (path.includes('/plans?')) return { status: 200, value: page([{ planId: 'plan-a', planRevision: state.plans.get('plan-a').commands.length }]) };
        if (path.includes('/view?')) return { status: 200, value: presentation(state.plans.get('plan-a')) };
        if (path.endsWith('/execute')) {
            writes++; state.plans.set('plan-a', append(state.plans.get('plan-a'), 'assign', { ownerSubjectKey: ACTOR, dueDate: '2026-10-03' }));
            return { status: 409, value: { code: 'improvement_revision_conflict' } };
        }
        throw new Error('unexpected fixture path');
    } });
    await h.controller.ready; chooseAction(h); button(h, 'Assign to me').click(); fill(h, 'Due date', '2026-10-02');
    const reads = h.request.mock.calls.length; await submitForm(h);
    expect(writes).toBe(1); expect(h.request.mock.calls).toHaveLength(reads + 1);
    expect(h.root.textContent).toContain('Plan changed'); expect(field(h, 'Due date').value).toBe('2026-10-02');
    const formSubmit = form(h).querySelectorAll('button').find(node => node.type === 'submit'); expect(disabled(formSubmit)).toBe(true);
    expect(button(h, 'Try saving again')).toBeUndefined();
    expect(await h.controller.requestLeave(jest.fn())).toBe(false); expect(await h.controller.refresh()).toBe(false);
    button(h, 'Cancel changes').click(); expect(form(h)).toBeUndefined(); expect(writes).toBe(1);
    expect(await h.controller.refresh()).toBe(true); expect(writes).toBe(1);
    expect(h.request.mock.calls.slice(-2).map(([path]) => path)).toEqual(['/api/dashboard/improvement/view?planId=plan-a',
        '/api/dashboard/improvement/editor?planId=plan-a']);
    expect(h.root.textContent).toContain('3 Oct 2026'); expect(h.options.newId).toHaveBeenCalledTimes(1);
});

test('uncertain action submission disables editing and cancel while retry reuses the exact captured identity', async () => {
    let attempts = 0, first;
    const h = harness({ respond(path, body, state) {
        if (path.includes('/plans?')) return { status: 200, value: page() };
        if (path.includes('/view?')) return { status: 200, value: presentation(state.plans.get('plan-a')) };
        if (path.endsWith('/execute')) {
            first ||= body; expect(body).toBe(first);
            if (++attempts === 1) return { status: 503, value: { code: 'improvement_outcome_ambiguous' } };
            const after = append(state.plans.get('plan-a'), body.type, body.payload, body.actionId, body.operationId, body.expectedRevision);
            state.plans.set('plan-a', after); return { status: 200, value: { schemaVersion: 1, plan: getImprovementPlanView(after) } };
        }
        throw new Error('unexpected fixture path');
    } });
    await h.controller.ready; chooseAction(h); button(h, 'Assign to me').click(); fill(h, 'Due date', '2026-10-02');
    await submitForm(h); expect(attempts).toBe(1); expect(disabled(field(h, 'Due date'))).toBe(true);
    expect(disabled(button(h, 'Cancel changes'))).toBe(true); expect(await h.controller.requestLeave(jest.fn())).toBe(false);
    field(h, 'Due date').value = '2030-01-01'; emit(field(h, 'Due date'), 'input');
    button(h, 'Try saving again').click(); await settle();
    expect(attempts).toBe(2); expect(first.payload.dueDate).toBe('2026-10-02'); expect(h.options.newId).toHaveBeenCalledTimes(1);
    expect(form(h)).toBeUndefined(); expect(h.root.textContent).toContain('2 Oct 2026');
});

test.each([401, 403])('editor-context %i clears all private action and plan content', async status => {
    const h = harness({ editorRespond: () => ({ status, value: { code: 'improvement_access_denied' } }) });
    await h.controller.ready; expect(h.root.querySelectorAll('article')).toEqual([]); expect(form(h)).toBeUndefined();
    expect(h.root.textContent).not.toContain(seed().proposals[0].suggestedAction); const count = h.request.mock.calls.length;
    expect(await h.controller.refresh()).toBe(false); expect(h.request).toHaveBeenCalledTimes(count);
});

test.each([401, 403])('action write %i clears the draft and makes retained submit callbacks inert', async status => {
    const h = harness({ plan: started(), respond(path, _body, state) {
        if (path.includes('/plans?')) return { status: 200, value: page([{ planId: 'plan-a', planRevision: state.plans.get('plan-a').commands.length }]) };
        if (path.includes('/view?')) return { status: 200, value: presentation(state.plans.get('plan-a')) };
        return { status, value: { code: 'improvement_access_denied' } };
    } });
    await h.controller.ready; chooseAction(h); button(h, 'Block action').click(); fill(h, 'Block reason', 'PRIVATE_DRAFT_DO_NOT_RETAIN');
    const retained = form(h); await submitForm(h);
    expect(form(h)).toBeUndefined(); expect(h.root.querySelectorAll('article')).toEqual([]);
    expect(h.root.textContent).not.toContain('PRIVATE_DRAFT_DO_NOT_RETAIN');
    const count = h.request.mock.calls.length; emit(retained, 'submit'); await settle();
    expect(h.request).toHaveBeenCalledTimes(count); expect(await h.controller.retry()).toBe(false);
});

test.each(['destroy', 'scope'])('late editor context after %s cannot enable a form or disclose retained content', async kind => {
    const waiting = deferred(), h = harness({ editorRespond: () => waiting.promise });
    await settle(); expect(h.request.mock.calls.at(-1)[0]).toBe('/api/dashboard/improvement/editor?planId=plan-a');
    if (kind === 'destroy') h.controller.destroy(); else h.state.current = false;
    waiting.resolve({ status: 200, value: editorContext(h.state) }); expect(await h.controller.ready).toBe(false);
    expect(h.root.textContent).toBe(''); expect(form(h)).toBeUndefined();
    expect(h.request.mock.calls.filter(([path]) => path.endsWith('/execute'))).toEqual([]);
});

test.each(['2026-10-01', '2026-12-01', ''])('completion form persists optional review date %p and reloads it', async nextReviewDate => {
    const h = harness({ plan: started() }); await h.controller.ready; chooseAction(h);
    button(h, 'Complete action').click();
    expect(field(h, 'Next review date').required).toBe(false);
    expect(form(h).noValidate).toBe(true);
    expect(field(h, 'Where the proof is kept (required)').required).toBe(true);
    expect(h.root.textContent).toContain('Say where you keep the proof, such as a screenshot, invoice or ticket.');
    expect(h.root.textContent).toContain('not a reminder or verification');
    fill(h, 'Completion note', 'Reviewed the completed work.'); fill(h, 'Where the proof is kept (required)', 'evidence:review');
    fill(h, 'Next review date', nextReviewDate); await submitForm(h);
    const posted = h.request.mock.calls.find(([path]) => path.endsWith('/execute'))[1];
    expect(posted.payload).toEqual({ note: 'Reviewed the completed work.', evidenceReference: 'evidence:review',
        ...(nextReviewDate ? { nextReviewDate } : {}) });
    expect(h.root.textContent).toContain('Next review date ' + calendarDay(nextReviewDate || null));
    expect(await h.controller.refresh()).toBe(true);
    expect(h.root.textContent).toContain('Next review date ' + calendarDay(nextReviewDate || null));
});

test('past review date is focused without a write; cancel discards it', async () => {
    const h = harness({ plan: started() }); await h.controller.ready; chooseAction(h); button(h, 'Complete action').click();
    fill(h, 'Completion note', 'Completed.'); fill(h, 'Where the proof is kept (required)', 'evidence:review');
    const date = fill(h, 'Next review date', '2026-09-30'); await submitForm(h);
    expect(date.getAttribute('aria-invalid')).toBe('true'); expect(h.document.activeElement).toBe(date);
    expect(h.request.mock.calls.some(([path]) => path.endsWith('/execute'))).toBe(false);
    button(h, 'Cancel changes').click(); button(h, 'Complete action').click();
    expect(field(h, 'Next review date').value).toBe('');
});

test('uncertain completion retry keeps its exact review date and operation identity', async () => {
    const h = harness({ plan: started() }); await h.controller.ready; chooseAction(h);
    const respond = h.request.getMockImplementation(); let attempts = 0;
    h.request.mockImplementation(async (path, body) => {
        const result = await respond(path, body);
        if (path.endsWith('/execute') && ++attempts === 1) throw new Error('Synthetic lost receipt');
        return result;
    });
    button(h, 'Complete action').click(); fill(h, 'Completion note', 'Completed.');
    fill(h, 'Where the proof is kept (required)', 'evidence:review'); fill(h, 'Next review date', '2026-12-01');
    await submitForm(h);
    const posted = h.request.mock.calls.find(([path]) => path.endsWith('/execute'))[1];
    expect(await h.controller.retry()).toBe(true);
    const writes = h.request.mock.calls.filter(([path]) => path.endsWith('/execute'));
    expect(writes).toHaveLength(2); expect(writes[1][1]).toBe(posted);
    expect(h.options.newId).toHaveBeenCalledTimes(1); expect(h.state.plans.get('plan-a').commands).toHaveLength(3);
    expect(h.root.textContent).toContain('Next review date 1 Dec 2026');
});


test('named-owner completion retains its owner and optional review date through reload', async () => {
    let plan = append(seed(), 'assign', { ownerLabel: 'Synthetic action owner', dueDate: '2026-10-03' });
    plan = append(plan, 'start', {});
    const h = harness({ plan }); await h.controller.ready; chooseAction(h);
    button(h, 'Complete action').click();
    fill(h, 'Completion note', 'Completed work to review.');
    fill(h, 'Where the proof is kept (required)', 'evidence:named-review');
    fill(h, 'Next review date', '2026-12-01'); await submitForm(h);
    expect(h.request.mock.calls.find(([path]) => path.endsWith('/execute'))[1].payload).toEqual({
        note: 'Completed work to review.', evidenceReference: 'evidence:named-review', nextReviewDate: '2026-12-01' });
    expect(await h.controller.refresh()).toBe(true);
    expect(h.root.textContent).toContain('Synthetic action owner');
    expect(h.root.textContent).toContain('Next review date 1 Dec 2026');
    expect(h.root.textContent).not.toContain('Improvement action plan is unavailable.');
    const completed = presentation(h.state.plans.get('plan-a')).actions.find(action => action.status === 'completed');
    expect(completed.ownerLabel).toBe('Synthetic action owner');
    expect(completed.completion.nextReviewDate).toBe('2026-12-01');
});

describe('plain action names and "You" as owner in the editor', () => {
    test('action choices and cards use topic titles from the host', async () => {
        const actions = presentation(seed()).actions, titles = Object.fromEntries(actions.map(action => [action.controlId, 'Title ' + action.controlId.slice(-5)]));
        const h = harness({ options: { controlTitles: titles } }); await h.controller.ready;
        for (const action of actions) {
            const row = rowFor(h, action.actionId), title = row.querySelector('h3').textContent;
            expect(title).toContain(titles[action.controlId]); expect(title).not.toMatch(/NF-NCSC/);
            expect(row.querySelector('button').getAttribute('aria-label')).toBe('Update: ' + title);
        }
    });

    test('topic follow-ups from the host reach the cards and the editor summary (F1-R10)', async () => {
        const actions = presentation(seed()).actions, followUps = Object.fromEntries(actions.map(action => [action.itemId, 'Follow-up for ' + action.itemId]));
        const h = harness({ options: { itemFollowUps: followUps } }); await h.controller.ready;
        const gap = actions.findIndex(action => action.rationale.kind === 'implementation');
        expect(rowFor(h, actions[gap].actionId).querySelector('.improvement-action-work').textContent).toBe(followUps[actions[gap].itemId]);
        expect(view.actionWork(actions[gap], followUps)).toBe(followUps[actions[gap].itemId]);
    });

    test('malformed follow-ups fall back to the retained wording without breaking the plan', async () => {
        const h = harness({ options: { itemFollowUps: { 'bad key with spaces': 'x' } } });
        expect(await h.controller.ready).toBe(true);
        const actions = presentation(seed()).actions;
        expect(rowFor(h, actions[0].actionId).querySelector('.improvement-action-work').textContent).toBe(actions[0].rationale.suggestedAction);
    });

    test('malformed titles use a plain fallback without breaking the plan', async () => {
        const h = harness({ options: { controlTitles: { 'bad key with spaces': 'x' } } });
        expect(await h.controller.ready).toBe(true);
        expect(h.root.querySelectorAll('article')[0].querySelector('h3').textContent).toContain('Control to review');
    });

    test('after Assign to me the owner reads "You", not a platform user', async () => {
        const h = harness(); await h.controller.ready;
        const actionId = chooseAction(h); button(h, 'Assign to me').click(); fill(h, 'Due date', '2026-10-02'); await submitForm(h);
        expect(h.root.textContent).toContain('Owner: You.');
        expect(h.root.textContent).not.toContain('a platform user');
        const assignedCard = h.root.querySelectorAll('article').find(card => card.textContent.includes(actionId));
        expect(assignedCard.textContent).toContain('Owner You');
        expect(assignedCard.textContent).not.toContain('eligibility not checked)');
    });
});

describe('empty Improvement Plan tab', () => {
    const SUBMITTED = '2026-11-13T04:51:10.202Z';
    function latest() {
        return { assessmentId: input.assessmentId, revision: 10, revisionSha256: 'b'.repeat(64), profileRef: clone(input.profileRef), submittedAt: SUBMITTED };
    }
    function empty(latestSource) {
        const writes = [];
        const h = harness({ options: { latestSource }, respond(path, body, state) {
            if (path.includes('/plans?')) return { status: 200, value: page([...state.plans.keys()].filter(id => id !== 'plan-a').map(planId => ({ planId, planRevision: 0 }))) };
            if (path.endsWith('/execute')) {
                writes.push(body); state.plans.set(body.planId, seed(body.planId));
                return { status: 200, value: { schemaVersion: 1, plan: getImprovementPlanView(state.plans.get(body.planId)) } };
            }
            return { status: 200, value: presentation(state.plans.get(decodeURIComponent(path.split('=')[1]))) };
        } });
        return { ...h, writes };
    }

    test('offers to create a plan from the latest submitted assessment and creates it there', async () => {
        const h = empty(jest.fn(async () => latest()));
        expect(await h.controller.ready).toBe(true);
        expect(h.options.latestSource).toHaveBeenCalledTimes(1);
        const illustration = h.root.querySelector('img');
        expect(illustration.src).toBe('/images/illustrations/plan-empty.webp');
        expect(illustration.alt).toBe('');
        expect(illustration.parentElement.children[0]).toBe(illustration);
        expect(h.root.textContent).toContain('No improvement plan yet');
        expect(h.root.textContent).toContain('From your check submitted 13 Nov 2026, 5:51 pm.');
        expect(h.root.textContent.match(/No improvement plan yet/g)).toHaveLength(1);
        expect(h.root.textContent).not.toContain('No saved improvement plans are available');
        const create = button(h, 'Create improvement plan from latest assessment');
        expect(create).toBeDefined();
        // #1096: with no plan there is nothing to choose or refresh, so Create is the one button.
        expect(button(h, 'Refresh improvement plan')).toBeUndefined();
        expect(visible(h.root.querySelector('select'))).toBe(false);
        emit(create, 'click'); await settle(); await settle();
        expect(button(h, 'Refresh improvement plan')).toBeUndefined();
        expect(h.writes).toEqual([expect.objectContaining({ type: 'generate', planId: 'overview-plan-' + 'b'.repeat(64),
            payload: { assessmentId: input.assessmentId, assessmentRevision: 10, assessmentRevisionSha256: 'b'.repeat(64) } })]);
        expect(h.root.textContent).toContain('Improvement action plan');
        expect(h.root.querySelector('img')).toBeNull();
        expect(h.root.textContent).not.toContain('No improvement plan yet');
        expect(h.options.newId).not.toHaveBeenCalled();
    });

    test('says to submit an assessment first when none is submitted', async () => {
        const h = empty(async () => null);
        expect(await h.controller.ready).toBe(true);
        expect(h.root.textContent).toContain('Finish a check first. Your plan is built from its results.');
        expect(h.root.textContent).not.toContain('Submit an assessment to create one.');
        expect(button(h, 'Create improvement plan from latest assessment')).toBeUndefined();
    });

    test('explains when submitted assessments could not be checked', async () => {
        const h = empty(async () => { throw new Error('synthetic outage'); });
        expect(await h.controller.ready).toBe(true);
        expect(h.root.textContent).toContain('We could not check your submitted assessments just now.');
        expect(h.root.textContent).not.toContain('synthetic outage');
        expect(button(h, 'Create improvement plan from latest assessment')).toBeUndefined();
        // The copy asks for Refresh, so it stays.
        expect(button(h, 'Refresh improvement plan')).toBeDefined();
    });

    test('rejects a malformed latest assessment without offering creation', async () => {
        const h = empty(async () => ({ ...latest(), revisionSha256: 'not-a-digest' }));
        expect(await h.controller.ready).toBe(true);
        expect(h.root.textContent).toContain('We could not check your submitted assessments just now.');
        expect(button(h, 'Create improvement plan from latest assessment')).toBeUndefined();
    });
});

test('one ready plan hides its picker and refresh, and jobs start collapsed', async () => {
    const h = harness(); await h.controller.ready;
    const text = h.root.textContent;
    expect(text.indexOf('Improvement action plan')).toBeLessThan(text.indexOf('Jobs by owner'));
    expect(text).not.toContain('Update an improvement action');
    expect(h.root.querySelector('select').hidden).toBe(true);
    expect(h.root.querySelector('.improvement-jobs').open).toBeFalsy();
    expect(button(h, 'Refresh improvement plan')).toBeUndefined();
});

test('Refresh says the plan is up to date, or that it was updated', async () => {
    const h = harness(); await h.controller.ready;
    expect(await h.controller.refresh()).toBe(true);
    expect(h.root.textContent).toContain('Up to date. Nothing has changed since you last looked. Checked at 10:00 pm.');
    h.state.plans.set('plan-a', append(h.state.plans.get('plan-a'), 'assign', { ownerSubjectKey: ACTOR, dueDate: '2026-10-03' }));
    expect(await h.controller.refresh()).toBe(true);
    expect(h.root.textContent).toContain('Updated with the latest saved changes. Checked at 10:00 pm.');
});

test('Refresh reports an update when another listed plan changed, not only the selected one', async () => {
    const h = harness(); await h.controller.ready;
    h.state.plans.set('plan-b', seed('plan-b'));
    expect(await h.controller.refresh()).toBe(true);
    expect(h.root.textContent).toContain('Updated with the latest saved changes.');
    expect(await h.controller.refresh()).toBe(true);
    expect(h.root.textContent).toContain('Up to date. Nothing has changed since you last looked.');
    h.state.plans.set('plan-b', append(h.state.plans.get('plan-b'), 'assign', { ownerSubjectKey: ACTOR, dueDate: '2026-10-03' }));
    expect(await h.controller.refresh()).toBe(true);
    expect(h.root.textContent).toContain('Updated with the latest saved changes.');
});

describe('plain words in the plan controls', () => {
    test('opening from Overview shows the existing plan for that assessment and hides the create button', async () => {
        const selected = source(), planId = 'overview-plan-' + selected.revisionSha256;
        const h = harness({ plan: seed(planId), options: { sourceAssessment: selected }, respond(path, body, state) {
            if (path.includes('/plans?')) return { status: 200, value: page([{ planId, planRevision: 0 }]) };
            return { status: 200, value: presentation(seed(planId)) };
        } });
        h.state.plans.set(planId, seed(planId));
        expect(await h.controller.ready).toBe(true);
        expect(h.request.mock.calls.map(args => args[0])).toEqual(['/api/dashboard/improvement/plans?limit=20',
            '/api/dashboard/improvement/view?planId=' + encodeURIComponent(planId), '/api/dashboard/improvement/editor?planId=' + encodeURIComponent(planId)]);
        expect(button(h, 'Create improvement plan for this assessment')).toBeUndefined();
        const note = h.root.querySelectorAll('p').find(item => item.textContent === 'A plan already exists for this assessment, so it is shown below.');
        expect(visible(note)).toBe(true);
        expect(h.options.newId).not.toHaveBeenCalled();
    });

    test('plan choices use plain names and never show plan IDs or revisions', async () => {
        const h = harness(); await h.controller.ready;
        const options = h.root.querySelector('select').children.map(option => option.textContent);
        expect(options).toEqual(['Choose a plan', expect.stringMatching(/^Plan: \d{1,2} \w+ \d{4}$/)]);
        expect(options.join(' ')).not.toMatch(/plan-a|revision/);
    });

    test('while action options load, the editor says it is checking instead of unavailable', async () => {
        const pending = deferred();
        const h = harness({ editorRespond: () => pending.promise });
        await settle(); await settle();
        expect(h.root.textContent).toContain('Checking current action options…');
        expect(h.root.textContent).not.toContain('Action updates are unavailable');
        pending.resolve({ status: 200, value: editorContext(h.state) });
        expect(await h.controller.ready).toBe(true);
        expect(h.root.textContent).not.toContain('Checking current action options…');
    });
});

describe('onAccepted reports only responses that pass validation', () => {
    test('a valid plan index and plan view are each reported once', async () => {
        const onAccepted = jest.fn(), h = harness({ options: { onAccepted } });
        expect(await h.controller.ready).toBe(true);
        expect(onAccepted).toHaveBeenCalledTimes(2);
    });
    test('a 200 plan index with an invalid schema is not reported', async () => {
        const onAccepted = jest.fn(), h = harness({ options: { onAccepted }, respond: () => ({ status: 200, value: { ...page(), schemaVersion: 2 } }) });
        expect(await h.controller.ready).toBe(false);
        expect(onAccepted).not.toHaveBeenCalled();
    });
    test('a 200 plan view with an invalid schema is not reported', async () => {
        const onAccepted = jest.fn(), h = harness({ options: { onAccepted }, respond(path, body, state) {
            if (path.includes('/plans?')) return { status: 200, value: page() };
            return { status: 200, value: { ...presentation(state.plans.get('plan-a')), schemaVersion: 2 } };
        } });
        await h.controller.ready;
        expect(onAccepted).toHaveBeenCalledTimes(1); // the plan index only
    });
    test('an invalid save acknowledgement is not reported and keeps the command pending', async () => {
        const selected = source(), onAccepted = jest.fn(), h = harness({ options: { sourceAssessment: selected, onAccepted }, respond(path, body) {
            if (path.includes('/plans?')) return { status: 200, value: page([]) };
            if (path.endsWith('/execute')) return { status: 200, value: { schemaVersion: 1, plan: { ...getImprovementPlanView(seed(body.planId)), revision: 7 } } };
            throw new Error('unexpected fixture request');
        } });
        await h.controller.ready;
        expect(onAccepted).toHaveBeenCalledTimes(1);
        expect(await h.controller.generate()).toBe(false);
        expect(onAccepted).toHaveBeenCalledTimes(1);
        expect(h.root.textContent).toContain('We could not confirm your last change was saved');
    });
    test('a non-function onAccepted is rejected at mount', () => {
        const dom = createDom();
        expect(() => mount(dom.root, { request: jest.fn(), isCurrent: () => true, newId: jest.fn(), organisationId: SCOPE.organisationId,
            onAccepted: 'yes' })).toThrow();
    });
});

test('after a plan is created its view and editor reads go out together, one round trip instead of two', async () => {
    // F1 / D-013: create plan -> loaded action controls took 9 to 10 seconds over three sequential requests.
    const selected = source(), planId = 'overview-plan-' + selected.revisionSha256, gates = [];
    const h = harness({ options: { sourceAssessment: selected }, respond(path, body, state) {
        if (path.includes('/plans?')) return { status: 200, value: page([]) };
        if (path.endsWith('/execute')) { const plan = seed(body.planId); state.plans.set(body.planId, plan); return { status: 200, value: { schemaVersion: 1, plan: getImprovementPlanView(plan) } }; }
        const gate = deferred(); gates.push(gate);
        return gate.promise.then(() => ({ status: 200, value: presentation(state.plans.get(decodeURIComponent(path.split('=')[1]))) }));
    }, editorRespond(path, body, state) {
        const gate = deferred(); gates.push(gate);
        return gate.promise.then(() => ({ status: 200, value: editorContext(state, planId) }));
    } });
    await h.controller.ready;
    const generated = h.controller.generate(); await settle();
    expect(h.request.mock.calls.slice(2).map(call => call[0])).toEqual(['/api/dashboard/improvement/view?planId=' + planId,
        '/api/dashboard/improvement/editor?planId=' + planId]);
    expect(gates).toHaveLength(2);
    gates[1].resolve(); await settle();
    expect(h.root.textContent).not.toContain('Saved plan and current action options loaded.');
    gates[0].resolve();
    expect(await generated).toBe(true);
    expect(h.root.textContent).toContain('Saved plan and current action options loaded.');
    expect(h.request).toHaveBeenCalledTimes(4);
});

test('an early editor answer stamped before the plan view is re-read in sequence instead of failing the plan', async () => {
    // Review of #343: the parallel editor read can be stamped before the view, which editorContext rejects.
    const selected = source(), planId = 'overview-plan-' + selected.revisionSha256; let editorCalls = 0;
    const h = harness({ options: { sourceAssessment: selected }, respond(path, body, state) {
        if (path.includes('/plans?')) return { status: 200, value: page([]) };
        if (path.endsWith('/execute')) { const plan = seed(body.planId); state.plans.set(body.planId, plan); return { status: 200, value: { schemaVersion: 1, plan: getImprovementPlanView(plan) } }; }
        return { status: 200, value: presentation(state.plans.get(decodeURIComponent(path.split('=')[1]))) };
    }, editorRespond(path, body, state) {
        editorCalls += 1;
        const value = editorContext(state, planId);
        return { status: 200, value: editorCalls === 1 ? Object.assign({}, value, { asOf: '2000-01-01T00:00:00.000Z' }) : value };
    } });
    await h.controller.ready;
    expect(await h.controller.generate()).toBe(true);
    expect(editorCalls).toBe(2);
    expect(h.root.textContent).toContain('Saved plan and current action options loaded.');
    expect(h.root.textContent).not.toContain('Improvement Plan is unavailable');
});

test('an editor answer is discarded when the plan view in the same round trip fails', async () => {
    const h = harness({ respond(path, body, state) {
        if (path.startsWith('/api/dashboard/improvement/plans?')) return { status: 200, value: page() };
        if (path.startsWith('/api/dashboard/improvement/view?')) return { status: 503, value: { code: 'improvement_unavailable' } };
        throw new Error('unexpected');
    } });
    expect(await h.controller.ready).toBe(false);
    expect(h.request.mock.calls.map(call => call[0])).toEqual(['/api/dashboard/improvement/plans?limit=20',
        '/api/dashboard/improvement/view?planId=plan-a', '/api/dashboard/improvement/editor?planId=plan-a']);
    expect(h.root.querySelectorAll('form').filter(visible)).toHaveLength(0);
    expect(h.root.textContent).not.toContain('Saved plan and current action options loaded.');
});

describe('scoring v2 (#399): plan wording from the plan\'s own profile', () => {
    test('the host\'s per-plan titles and follow-ups replace its general wording for that plan', async () => {
        const actions = presentation(seed()).actions, source = presentation(seed()).source.assessmentId;
        const general = Object.fromEntries(actions.map(action => [action.controlId, 'General ' + action.controlId.slice(-5)]));
        const own = Object.fromEntries(actions.map(action => [action.controlId, 'Own ' + action.controlId.slice(-5)]));
        const followUps = Object.fromEntries(actions.map(action => [action.itemId, 'Own follow-up for ' + action.itemId]));
        const planWording = jest.fn(async () => ({ controlTitles: own, itemFollowUps: followUps }));
        const h = harness({ options: { controlTitles: general, planWording } }); expect(await h.controller.ready).toBe(true);
        expect(planWording.mock.calls).toEqual([[source]]);
        expect(rowFor(h, actions.find(a => a.rationale.kind === 'implementation').actionId).querySelector('h3').textContent).toBe(view.actionTitle(actions.find(a => a.rationale.kind === 'implementation'), own).split(' · ')[0]);
        expect(h.root.textContent).not.toContain('General ');
        const gap = actions.findIndex(action => action.rationale.kind === 'implementation');
        expect(rowFor(h, actions[gap].actionId).querySelector('.improvement-action-work').textContent).toBe(followUps[actions[gap].itemId]);
    });

    test.each([['rejects', () => Promise.reject(new Error('synthetic'))], ['gives none', async () => null], ['throws', () => { throw new Error('synthetic'); }]])
    ('when the host %s, the general wording stands and the plan still shows', async (_, planWording) => {
        const actions = presentation(seed()).actions;
        const general = Object.fromEntries(actions.map(action => [action.controlId, 'General ' + action.controlId.slice(-5)]));
        const h = harness({ options: { controlTitles: general, planWording } }); expect(await h.controller.ready).toBe(true);
        expect(rowFor(h, actions.find(a => a.rationale.kind === 'implementation').actionId).querySelector('h3').textContent).toBe(view.actionTitle(actions.find(a => a.rationale.kind === 'implementation'), general).split(' · ')[0]);
    });

    test('malformed per-plan wording falls back to plain names, never the general titles', async () => {
        const actions = presentation(seed()).actions;
        const general = Object.fromEntries(actions.map(action => [action.controlId, 'General ' + action.controlId.slice(-5)]));
        const h = harness({ options: { controlTitles: general, planWording: async () => ({ controlTitles: { 'bad key': 'x' }, itemFollowUps: {} }) } });
        expect(await h.controller.ready).toBe(true);
        expect(h.root.querySelectorAll('article')[0].querySelector('h3').textContent).toContain('Control to review');
    });
});

test('Update opens the existing editor inside its row and assigns only that action', async () => {
    const h = harness(); await h.controller.ready;
    const id = presentation(seed()).actions.find(a => a.rationale.kind === 'evidence').actionId;
    const row = rowFor(h, id);
    expect(row.parentElement.open).toBe(false);
    chooseAction(h, id);
    expect(row.parentElement.open).toBe(true);
    expect(row.contains(h.document.activeElement)).toBe(true);
    button(h, 'Set owner and due date').click();
    expect(row.contains(form(h))).toBe(true); expect(h.request.mock.calls.some(([, body]) => body)).toBe(false);
    fill(h, 'Owner name', 'Test owner'); fill(h, 'Due date', '2026-10-06'); await submitForm(h);
    expect(h.request.mock.calls.find(([path, body]) => path.endsWith('/execute') && body)?.[1].actionId).toBe(id);
});

describe('#878 a newer submitted assessment', () => {
    const newer = (overrides = {}) => ({ assessmentId: 'assessment-correction', revision: 1, revisionSha256: 'c'.repeat(64),
        profileRef: clone(input.profileRef), submittedAt: '2026-09-08T10:00:00.000Z', ...overrides });
    const notice = h => h.root.querySelectorAll('section').find(node => node.getAttribute('aria-label') === 'Newer assessment available');
    async function shown(latestSource, settings = {}) {
        const h = harness({ ...settings, options: { latestSource, ...settings.options } });
        expect(await h.controller.ready).toBe(true); await settle(); await settle();
        return h;
    }

    test('says the plan may be out of date before the actions, and creates a plan from the newer assessment', async () => {
        const writes = [];
        const h = await shown(jest.fn(async () => newer()), { respond(path, body, state) {
            if (path.includes('/plans?')) return { status: 200, value: page([...state.plans.keys()].map(planId => ({ planId, planRevision: 0 }))) };
            if (path.endsWith('/execute')) {
                writes.push(body); state.plans.set(body.planId, seed(body.planId));
                return { status: 200, value: { schemaVersion: 1, plan: getImprovementPlanView(state.plans.get(body.planId)) } };
            }
            return { status: 200, value: presentation(state.plans.get(decodeURIComponent(path.split('=')[1]))) };
        } });
        const section = notice(h);
        expect(section.hidden).toBe(false);
        expect(section.textContent).toContain('A newer check exists');
        expect(section.textContent).toContain('This plan is from your check on 7 Sept 2026, 10:00 pm. Your latest check is from 8 Sept 2026, 10:00 pm.');
        expect(section.textContent).toContain('Gaps you have fixed since can still show here as open.');
        expect(section.textContent).toContain('This plan stays as it is, and its owners and due dates are not copied.');
        const children = h.root.children;
        const region = section.parentElement;
        expect(region.getAttribute('role')).toBe('status');
        expect(children).toContain(region);
        expect(children.indexOf(region)).toBeLessThan(children.indexOf(h.root.querySelector('.improvement-plan-content')));
        emit(button(h, 'Create improvement plan from newer assessment'), 'click'); await settle(); await settle();
        expect(writes).toEqual([expect.objectContaining({ type: 'generate', planId: 'overview-plan-' + 'c'.repeat(64),
            payload: { assessmentId: 'assessment-correction', assessmentRevision: 1, assessmentRevisionSha256: 'c'.repeat(64) } })]);
    });

    test('opens an existing plan for the newer assessment instead of offering to create one', async () => {
        const planId = 'overview-plan-' + 'c'.repeat(64);
        const h = await shown(async () => newer(), { respond(path, body, state) {
            if (path.includes('/plans?')) return { status: 200, value: page([...state.plans.keys()].sort().map(id => ({ planId: id, planRevision: 0 }))) };
            return { status: 200, value: presentation(state.plans.get(decodeURIComponent(path.split('=')[1]))) };
        } });
        h.state.plans.set(planId, seed(planId));
        expect(await h.controller.refresh()).toBe(true); await settle(); await settle();
        const open = button(h, 'Open the plan for the newer assessment');
        expect(open).toBeDefined();
        emit(open, 'click'); await settle(); await settle();
        expect(h.request).toHaveBeenCalledWith('/api/dashboard/improvement/view?planId=' + planId);
    });

    test.each([
        ['the only assessment is the plan source', async () => newer({ assessmentId: input.assessmentId })],
        ['the other assessment is older than the plan', async () => newer({ submittedAt: '2026-09-01T10:00:00.000Z' })],
        ['no assessment is submitted', async () => null],
        ['assessments cannot be checked', async () => { throw new Error('synthetic outage'); }],
        ['the reply is malformed', async () => newer({ revisionSha256: 'bad' })]
    ])('shows no prompt when %s', async (_, latestSource) => {
        const h = await shown(latestSource);
        expect(notice(h).hidden).toBe(true);
        expect(h.root.textContent).not.toContain('A newer check exists');
        expect(h.root.textContent).toContain('Improvement action plan');
    });

    test('a plan opened from a chosen assessment points to Overview rather than creating from another one', async () => {
        const planId = 'overview-plan-' + 'a'.repeat(64);
        const h = await shown(async () => newer(), { plan: seed(planId), options: { sourceAssessment: source() },
            editorRespond: (path, body, state) => ({ status: 200, value: editorContext({ plans: new Map([[planId, state.plans.get('plan-a')]]) }, planId) }),
            respond(path, body, state) {
            if (path.includes('/plans?')) return { status: 200, value: page([{ planId, planRevision: 0 }]) };
            return { status: 200, value: presentation(state.plans.get('plan-a')) };
        } });
        expect(notice(h).hidden).toBe(false);
        expect(button(h, 'Create improvement plan from newer assessment')).toBeUndefined();
        expect(notice(h).textContent).toContain('open Overview, choose the newer assessment');
    });
});

test.each(['apply', 'dismiss', 'unproven', 'stale'])('confirmed completion offers a separate answer decision: %s', async mode => {
    const apply = jest.fn(async () => true);
    const completedAnswer = jest.fn(async () => mode === 'unproven' ? null : { question: 'Are backups tested?', label: 'Yes', apply });
    const h = harness({ plan: started(), options: { completedAnswer } });
    await h.controller.ready;
    const actionId = chooseAction(h);
    button(h, 'Complete action').click();
    fill(h, 'Completion note', 'Reviewed the test record.');
    fill(h, 'Where the proof is kept (required)', 'synthetic:record');
    await submitForm(h);
    expect(completedAnswer).toHaveBeenCalledWith(presentation(h.state.plans.get('plan-a')).source,
        expect.objectContaining({ actionId, status: 'completed' }), expect.any(Function));
    expect(apply).not.toHaveBeenCalled();
    if (mode === 'unproven') expect(button(h, 'Update answer')).toBeUndefined();
    else if (mode === 'dismiss') button(h, 'Keep current answer').click();
    else {
        if (mode === 'stale') h.state.current = false;
        button(h, 'Update answer').click(); await settle();
    }
    expect(apply).toHaveBeenCalledTimes(mode === 'apply' ? 1 : 0);
});

describe('#1000 evidence file uploads', () => {
    const PDF = { name: 'proof.pdf', size: 2048, type: 'application/pdf' };
    function evidenceView(artefactId, state) {
        return { status: 200, value: { schemaVersion: 1, evidence: { artefactId, revision: 0, currentVersionId: 'v1',
            versions: [{ versionId: 'v1', declaredContent: { contentType: 'application/pdf', sizeBytes: 2048 }, quarantine: { state, reason: 'content-unverified' } }] } } };
    }
    function uploads(extra = {}) {
        return { evidenceUploads: true,
            uploadEvidence: jest.fn(async () => ({ status: 201, value: { schemaVersion: 1, evidence: { artefactId: 'evidence-0001',
                versionId: 'v1', sha256: 'a'.repeat(64), contentType: 'application/pdf', sizeBytes: 2048, state: 'quarantined' } } })),
            readEvidence: jest.fn(async id => evidenceView(id, 'quarantined')), downloadEvidence: jest.fn(async () => true), ...extra };
    }
    const radio = (h, value) => form(h).querySelectorAll('input').find(node => node.type === 'radio' && node.value === value);
    const fileInput = h => field(h, 'File to attach');
    async function openComplete(h) { await h.controller.ready; chooseAction(h); button(h, 'Complete action').click(); }

    test('off: the complete form and completed actions are unchanged and no evidence is read', async () => {
        const h = harness({ plan: completed(), options: { evidenceUploads: false, ...{ readEvidence: jest.fn(), uploadEvidence: jest.fn(), downloadEvidence: jest.fn() } } });
        await h.controller.ready; await settle();
        expect(h.options.readEvidence).not.toHaveBeenCalled();
        expect(h.root.textContent).not.toContain('Attached file');
        const g = harness({ plan: started() }); await openComplete(g);
        expect(fileInput(g)).toBeUndefined(); expect(g.root.textContent).not.toContain('Or attach the proof as a file');
        expect(field(g, 'Where the proof is kept (required)')).toBeDefined();
    });

    test('on: an uploaded file becomes the completion reference', async () => {
        const options = uploads(), h = harness({ plan: started(), options }); await openComplete(h);
        expect(h.root.textContent).toContain('Does this file contain personal information?');
        fileInput(h).files = [PDF]; radio(h, 'personal').checked = true;
        button(h, 'Upload file').click(); await settle();
        expect(options.uploadEvidence).toHaveBeenCalledWith('/api/dashboard/evidence/upload?level=Confidential&tags=personal', PDF, 'application/pdf');
        expect(h.root.textContent).toContain('Attached: proof.pdf (2 KB).');
        expect(field(h, 'Where the proof is kept (required)').value).toBe('evidence-0001');
        fill(h, 'Completion note', 'Recorded workflow completion.'); await submitForm(h);
        expect(h.request.mock.calls.filter(([path]) => path.endsWith('/execute'))[0][1]).toMatchObject({
            type: 'complete', payload: { note: 'Recorded workflow completion.', evidenceReference: 'evidence-0001' } });
    });

    test.each([
        ['none', 'level=Internal'], ['sensitive', 'level=Restricted&tags=personal%2Chigh-risk-personal']
    ])('classification %s is sent as %s', async (choice, query) => {
        const options = uploads(), h = harness({ plan: started(), options }); await openComplete(h);
        fileInput(h).files = [PDF]; radio(h, choice).checked = true; button(h, 'Upload file').click(); await settle();
        expect(options.uploadEvidence.mock.calls[0][0]).toBe('/api/dashboard/evidence/upload?' + query);
    });

    test.each([
        [null, 'yes', 'Choose a file to attach first.'],
        [{ name: 'run.exe', size: 10, type: '' }, 'none', 'That type of file cannot be attached.'],
        [{ name: 'proof.pdf', size: 10, type: 'text/html' }, 'none', 'That type of file cannot be attached.'],
        [{ name: 'big.pdf', size: 10485761, type: 'application/pdf' }, 'none', 'That file is larger than 10 MB.'],
        [{ name: 'empty.txt', size: 0, type: 'text/plain' }, 'none', 'That file is empty.'],
        [PDF, null, 'Say whether the file contains personal information']
    ])('a rejected choice is explained without uploading (%#)', async (file, choice, message) => {
        const options = uploads(), h = harness({ plan: started(), options }); await openComplete(h);
        if (file) fileInput(h).files = [file]; if (choice && radio(h, choice)) radio(h, choice).checked = true;
        button(h, 'Upload file').click(); await settle();
        expect(options.uploadEvidence).not.toHaveBeenCalled(); expect(h.root.textContent).toContain(message);
        expect(field(h, 'Where the proof is kept (required)').value).toBe('');
    });

    test.each([
        [413, 'evidence_upload_too_large', 'That file is larger than 10 MB.'],
        [415, 'evidence_upload_type_invalid', 'That type of file cannot be attached.'],
        [403, 'evidence_access_denied', 'You do not have access to attach files'],
        [503, 'evidence_unavailable', 'The file could not be uploaded.']
    ])('server %i keeps the form and explains', async (status, code, message) => {
        const options = uploads({ uploadEvidence: jest.fn(async () => ({ status, value: { code } })) });
        const h = harness({ plan: started(), options }); await openComplete(h);
        fileInput(h).files = [PDF]; radio(h, 'none').checked = true; button(h, 'Upload file').click(); await settle();
        expect(h.root.textContent).toContain(message); expect(field(h, 'Where the proof is kept (required)').value).toBe('');
        expect(form(h)).toBeDefined();
    });

    test('remove file returns to the free-text reference', async () => {
        const h = harness({ plan: started(), options: uploads() }); await openComplete(h);
        fileInput(h).files = [PDF]; radio(h, 'none').checked = true; button(h, 'Upload file').click(); await settle();
        button(h, 'Remove file').click();
        const reference = field(h, 'Where the proof is kept (required)');
        expect(reference.value).toBe(''); expect(reference.readOnly).toBe(false); expect(visible(reference)).toBe(true);
        expect(button(h, 'Upload file')).toBeDefined();
    });

    test.each([
        ['quarantined', 'Attached file: being checked for malware.'],
        ['malicious', 'Attached file: blocked. Our malware scan flagged this file']
    ])('a completed action shows a %s file', async (state, message) => {
        const options = uploads({ readEvidence: jest.fn(async id => evidenceView(id, state)) });
        const h = harness({ plan: completed(), options }); await h.controller.ready; await settle();
        expect(options.readEvidence).toHaveBeenCalledWith('synthetic:evidence:original');
        expect(h.root.textContent).toContain(message); expect(button(h, 'Download file')).toBeUndefined();
    });

    test('a clean file can be downloaded; a missing one stays a plain reference', async () => {
        const options = uploads({ readEvidence: jest.fn(async id => evidenceView(id, 'clean')) });
        const h = harness({ plan: completed(), options }); await h.controller.ready; await settle();
        expect(h.root.textContent).toContain('Attached file: checked, no malware found.');
        button(h, 'Download file').click(); await settle();
        expect(options.downloadEvidence).toHaveBeenCalledWith('synthetic:evidence:original');
        const missing = uploads({ readEvidence: jest.fn(async () => ({ status: 404, value: { code: 'evidence_not_found' } })) });
        const g = harness({ plan: completed(), options: missing }); await g.controller.ready; await settle();
        expect(g.root.textContent).not.toContain('Attached file'); expect(g.root.textContent).toContain('synthetic:evidence:original');
    });
});

describe('recurring evidence reviews', () => {
    const withReview = (path, body, state) => {
        const value = editorContext(state);
        const ids = new Set(presentation(state.plans.get('plan-a')).actions.filter(a => a.status === 'completed').map(a => a.actionId));
        value.actions.forEach(row => { if (ids.has(row.actionId)) row.commands.push('review'); });
        return { status: 200, value };
    };
    const reviewed = () => append(completed(), 'complete', { note: 'Old review.', evidenceReference: 'synthetic:evidence:original',
        nextReviewDate: '2026-10-01', review: 'confirmed' }, presentation(completed()).actions.find(a => a.status === 'completed').actionId);

    test('without the editor offering a review, a completed action shows no review button or due state', async () => {
        const plan = append(started(), 'complete', { note: 'Done.', evidenceReference: 'synthetic:evidence:original', nextReviewDate: '2026-10-01' });
        const h = harness({ plan }); await h.controller.ready;
        chooseAction(h, presentation(plan).actions.find(a => a.status === 'completed').actionId);
        expect(button(h, 'Record review')).toBeUndefined();
        expect(h.root.textContent).not.toContain('Due today');
    });

    test('the owner records a review that keeps the work completed and sets the next review date', async () => {
        const plan = completed(), actionId = presentation(plan).actions.find(a => a.status === 'completed').actionId;
        const h = harness({ plan, editorRespond: withReview }); await h.controller.ready;
        chooseAction(h, actionId); button(h, 'Record review').click();
        expect(field(h, 'Where the proof is kept (required)').value).toBe('synthetic:evidence:original');
        fill(h, 'Review note', 'Backups still run nightly.');
        await submitForm(h);
        expect(form(h)).toBeDefined(); expect(h.root.textContent).toContain('Choose today or a later date for the next review.');
        fill(h, 'Next review date', '2027-01-01'); await submitForm(h);
        const sent = h.request.mock.calls.find(([path]) => path.endsWith('/execute'))[1];
        expect(sent.type).toBe('complete');
        expect(sent.payload).toEqual({ note: 'Backups still run nightly.', evidenceReference: 'synthetic:evidence:original',
            nextReviewDate: '2027-01-01', review: 'confirmed' });
        const action = presentation(h.state.plans.get('plan-a')).actions.find(a => a.actionId === actionId);
        expect(action.status).toBe('completed'); expect(action.completion.lastReviewNote).toBe('Backups still run nightly.');
        expect(h.root.textContent).toContain('Last reviewed'); expect(h.root.textContent).toContain('Review note');
        expect(h.root.textContent).not.toContain('Improvement action plan is unavailable.');
    });

    test('a reviewed action renders its history, and a due review is flagged where reviews are offered', async () => {
        const plan = reviewed();
        const h = harness({ plan, editorRespond: withReview }); await h.controller.ready;
        expect(h.root.textContent).toContain('Review recorded');
        expect(h.root.textContent).toContain('Review Due today');
        const plain = harness({ plan }); await plain.controller.ready;
        expect(plain.root.textContent).toContain('Last reviewed'); expect(plain.root.textContent).not.toContain('Due today');
    });

    test('the client refuses a review the editor did not offer', async () => {
        const plan = completed(), actionId = presentation(plan).actions.find(a => a.status === 'completed').actionId;
        const h = harness({ plan }); await h.controller.ready;
        chooseAction(h, actionId);
        expect(button(h, 'Record review')).toBeUndefined();
        expect(h.request.mock.calls.some(([path]) => path.endsWith('/execute'))).toBe(false);
    });
});

test('action groups show as a row of buttons with one group open at a time (no arrow drop-downs, Joel 10 Dec 2026)', async () => {
    const h = harness(); expect(await h.controller.ready).toBe(true);
    const groups = h.root.querySelectorAll('details').filter(node => node.classList.contains('improvement-action-group'));
    expect(groups.length).toBeGreaterThan(1);
    const row = groups[0].parentElement.children.find(node => node.className === 'panel-tabs');
    expect(row).toBeDefined();
    expect(row.children.map(tab => tab.textContent)).toEqual(groups.map(group => group.children[0].textContent));
    expect(row.children.map(tab => tab.getAttribute('aria-pressed'))).toEqual(groups.map(group => String(group.open)));
    row.children[1].click();
    expect(groups.map(group => group.open)).toEqual(groups.map((_, index) => index === 1));
    expect(row.children[1].getAttribute('aria-pressed')).toBe('true');
    expect(row.children[0].getAttribute('aria-pressed')).toBe('false');
});

describe('policy handoff from the current written reference', () => {
    function policyPlan(reference = 'Staff policy POL-04', named = true) {
        const assigned = named ? { ownerLabel: 'Casey' } : { ownerSubjectKey: ACTOR };
        let plan = append(seed(), 'assign', { ...assigned, dueDate: '2026-10-02' });
        plan = append(plan, 'start', {});
        return append(plan, 'complete', { note: 'Private workflow note', evidenceReference: reference,
            ...(named ? { nextReviewDate: '2027-02-05' } : {}) });
    }
    async function slip(plan) {
        const h = harness({ plan });
        await h.controller.ready;
        const page = createDom();
        page.document.body = page.root;
        page.document.documentElement = {};
        const sheet = { document: page.document, addEventListener: jest.fn(), print: jest.fn() };
        h.window.open = jest.fn(() => sheet);
        const print = button(h, 'Print policy handoff');
        const inputs = print?.parentElement.querySelectorAll('input');
        return { ...h, print, inputs, sheet, paper: page.root };
    }
    test('prints one unverified reference and independent records, without a write or history', async () => {
        const h = await slip(policyPlan());
        const [owner, version, location, date, approval, staff] = h.inputs;
        expect([owner.value, date.value]).toEqual(['Casey', '2027-02-05']);
        expect([approval.value, staff.value]).toEqual(['', '']);
        version.value = '2.1';
        location.value = 'Handbook <staff>';
        approval.value = 'Minutes 18';
        h.print.click();
        expect(h.sheet.print).toHaveBeenCalledTimes(1);
        expect(h.sheet.opener).toBeNull();
        expect(h.paper.querySelectorAll('strong').map(el => el.textContent)).toEqual([
            'Staff policy POL-04', 'Casey', '2.1', 'Handbook <staff>', '5 Feb 2027', 'Minutes 18', 'Unknown'
        ]);
        expect(h.paper.querySelector('staff')).toBeNull();
        expect(h.paper.textContent).not.toMatch(/Private workflow note|synthetic-tenant|Action history/);
        staff.value = 'Team register 4';
        version.value = '3';
        emit(version, 'input');
        expect([approval.value, staff.value]).toEqual(['', '']);
        expect(h.request).toHaveBeenCalledTimes(3);
    });
    test('unnamed owners and missing details stay unknown, with no account identifiers', async () => {
        const h = await slip(policyPlan('Security policies', false));
        h.print.click();
        expect(h.paper.querySelectorAll('strong').slice(1).map(el => el.textContent)).toEqual(Array(6).fill('Unknown'));
        expect(h.paper.textContent).not.toContain(ACTOR);
        h.controller.destroy();
        h.print.click();
        expect(h.window.open).toHaveBeenCalledTimes(1);
    });
    test('handles blocked print windows and stops on a change of organisation', async () => {
        const h = await slip(policyPlan());
        h.window.open.mockReturnValueOnce(null);
        h.print.click();
        expect(h.root.textContent).toContain('Allow the print window');
        h.state.current = false;
        h.print.click();
        expect(h.window.open).toHaveBeenCalledTimes(1);
    });
    test('does not treat a ticket, upload or reopened action as a current policy', async () => {
        for (const plan of [policyPlan('Ticket 123'), policyPlan('ev-11111111-1111-4111-8111-111111111111'),
            append(policyPlan(), 'reopen', { reason: 'Check the version again' })]) {
            expect((await slip(plan)).print).toBeUndefined();
        }
    });
});

test.each([true, false])('G6 opens scoped history from the saved plan, canWrite=%s', async canWrite => {
    const h = harness({ canWrite, options: { savedRisks: { organisation: 'Harbour' } } });
    await h.controller.ready;
    const create = h.document.createElement.bind(h.document);
    h.document.createElement = tag => {
        const el = create(tag);
        if (tag === 'dialog') el.showModal = () => { el.open = el.isConnected = true; };
        return el;
    };
    const record = { riskId: 'risk', description: 'Restore fails', owner: 'Lee', reviewer: 'Ari',
        nextReview: '2027-03-02', reviewedOn: '2026-08-01', treatment: 'Practise', reason: 'Confirm time',
        likelihood: null, impact: null, revision: 1, planId: 'plan-a', planRevision: 0 };
    h.request.mockResolvedValue({ status: 200, value: { items: [record], next: null } });
    button(h, 'Saved risks').click(); await settle();
    expect(h.request).toHaveBeenLastCalledWith('/api/dashboard/improvement/risks', { action: 'list', after: null, links: false });
    expect(Boolean(button(h, 'Add risk'))).toBe(canWrite);
    expect(Boolean(button(h, 'Add review'))).toBe(canWrite);
    expect(h.root.textContent).toContain('Likelihood: Not assessed');
    button(h, 'Review history').click(); await settle();
    expect(h.request).toHaveBeenLastCalledWith('/api/dashboard/improvement/risks', { action: 'history', riskId: 'risk', before: null });
    expect(h.root.textContent).toContain('Review history · Restore fails');
});
