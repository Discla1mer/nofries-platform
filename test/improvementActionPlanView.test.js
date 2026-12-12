'use strict';

// The locked repository has no browser/JSDOM dependency. This existing DOM
// contract verifies element/text/control composition, not browser layout or an
// authenticated host. Native details/summary owns keyboard behavior in browsers.
const fs = require('node:fs');
const vm = require('node:vm');
const view = require('../api/shared/protectedAssets/improvementActionPlanView');
const { mount, mountLoading, nzDateTime, calendarDay } = view;
const { projectImprovementActionPlanPresentation } = require('../api/shared/improvementPlan/improvementActionPlanPresentation');
const { projectImprovementActionList } = require('../api/shared/improvementPlan/improvementActionListProjection');
const { createImprovementPlan, applyImprovementActionCommand } = require('../api/shared/improvementPlan/improvementPlanDomain');
const { acceptedRegistry } = require('../api/shared/assessmentLifecycle/ncscAssessmentSubmission');
const { createDom } = require('./fixtures/dashboardDom');
const fixture = require('./fixtures/ncscAcceptedEvaluation.json').input;
const clone = value => JSON.parse(JSON.stringify(value));
const ACTOR = '11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222';
const OWNER = '11111111-1111-4111-8111-111111111111:33333333-3333-4333-8333-333333333333';
const OTHER = '11111111-1111-4111-8111-111111111111:44444444-4444-4444-8444-444444444444';
const scope = { tenantId: 'synthetic-tenant', organisationId: fixture.organisationId, planId: 'synthetic-plan' };
const NOTE = '完成 <script>alert(1)</script><img src=x onerror=alert(2)> & "note"';
const REFERENCE = '證據:*<img onerror=alert(3)>';
const REASON = 'Recheck <svg onload=alert(4)> & Unicode 證據';
const UNAVAILABLE = 'Improvement action plan is unavailable. Refresh the page to try again. ' +
    'If the problem continues, email No Fries at hello@nofries.nz.';
function seed() {
    return createImprovementPlan({ ...scope, actorSubjectKey: ACTOR, createdAt: '2026-09-14T09:00:00.000Z' },
        clone(fixture), { registry: acceptedRegistry });
}
function step(state, index, type, payload) {
    return applyImprovementActionCommand(state, { ...scope, evaluationOutputSha256: state.source.evaluationOutputSha256,
        actionId: state.proposals[index].actionId, operationId: 'op-' + state.commands.length, expectedRevision: state.commands.length,
        actorSubjectKey: ACTOR, at: '2026-09-14T09:' + String(state.commands.length + 1).padStart(2, '0') + ':00.000Z', type, payload },
    { tenantId: scope.tenantId, organisationId: scope.organisationId, actorSubjectKey: ACTOR, eligibleOwnerSubjectKeys: [OWNER] });
}
const assign = (state, index) => step(state, index, 'assign', { ownerSubjectKey: OWNER, dueDate: '2026-10-01' });
const start = (state, index) => step(assign(state, index), index, 'start', {});
const complete = (state, index) => step(start(state, index), index, 'complete', { note: NOTE, evidenceReference: REFERENCE });
function mixed() {
    let state = assign(seed(), 0); state = start(state, 1);
    state = step(start(state, 2), 2, 'block', { reason: REASON });
    state = complete(state, 3); return step(complete(state, 4), 4, 'reopen', { reason: REASON });
}
function presentation(state = mixed(), settings = {}) {
    return projectImprovementActionPlanPresentation(projectImprovementActionList(state, {
        scope, asOf: settings.asOf || '2026-10-02T00:00:00.000Z',
        filters: { status: 'all', owner: 'all', overdueOnly: false, ...settings.filters }
    }));
}
function render(model = presentation()) {
    const dom = createDom(), original = dom.document.createElement;
    dom.document.createElement = tag => {
        const node = original(tag);
        Object.defineProperty(node, 'innerHTML', { set() { throw new Error('HTML sinks are forbidden'); } });
        return node;
    };
    return { ...dom, controller: mount(dom.root, model) };
}
function facts(element) {
    const terms = element.children.filter(child => child.tagName === 'DT');
    const values = element.children.filter(child => child.tagName === 'DD');
    return Object.fromEntries(terms.map((term, index) => [term.textContent, values[index].textContent]));
}
function cardFacts(card) {
    const disclosure = title => part(card, title);
    return { ...facts(card.children.find(child => child.tagName === 'DL')), ...Object.assign({}, ...disclosure('Assessment details').querySelectorAll('dl').map(facts)),
        ...facts(disclosure('Action identifiers').querySelector('dl')) };
}
// Each action has one drop-down; its parts are headed sections inside it.
const more = card => card.children.find(child => child.tagName === 'DETAILS');
const part = (card, title) => more(card).children.find(child => child.tagName === 'SECTION' && child.children[0].textContent.startsWith(title));
const history = card => part(card, 'Action history');
const evidence = card => part(card, 'Supporting evidence');
const cards = dom => dom.root.querySelectorAll('article');
const groupedOrder = actions => ['implementation', 'answers', 'evidence', 'completed'].flatMap(kind =>
    actions.filter(a => (a.status === 'completed' ? a.status : ['assessment', 'applicability'].includes(a.rationale.kind) ?
        'answers' : a.rationale.kind) === kind));
const card = (dom, actionId) => cards(dom).find(value => cardFacts(value)['Action ID'] === actionId);
// #1551: the only link is the fixed Managed IT contact link, one per open card; no retained text becomes a link.
const FIX_HREF = '/contact.html?service=managed_it';
function onlyFixLinks(dom) {
    for (const link of dom.root.querySelectorAll('a')) {
        expect(link.href).toBe(FIX_HREF); expect(link.textContent).toBe('Want us to fix this?');
        expect(link.parentElement.className).toBe('improvement-action-fix');
    }
}

test('real retained domain → list → presentation → DOM preserves order within groups and source identity', () => {
    const state = mixed(), model = presentation(state), before = clone(model), dom = render(model);
    expect(cards(dom).map(value => cardFacts(value)['Action ID'])).toEqual(groupedOrder(model.actions).map(action => action.actionId));
    expect(dom.root.querySelector('h2').textContent).toBe('Improvement action plan');
    const source = facts(dom.root.querySelector('dl'));
    expect(source).toEqual({ 'Plan ID': scope.planId, 'Plan revision': String(state.commands.length),
        'Plan last updated (UTC)': model.updatedAt, 'As of (UTC)': model.asOf, 'Assessment ID': fixture.assessmentId,
        'Assessment revision': fixture.assessmentRevision, 'Assessment scored at (UTC)': fixture.scoreAsOf,
        'Evaluation output SHA-256': state.source.evaluationOutputSha256 });
    model.actions.forEach(action => {
        const element = card(dom, action.actionId), values = cardFacts(element);
        expect(values).toMatchObject({ 'Control ID': action.controlId, 'Item ID': action.itemId, 'Domain ID': action.domainId,
            'Assessment response': action.labels.response,
            'Response origin': action.labels.responseOrigin, 'Assessment evidence': action.labels.evidenceState,
            'Owner ID': action.ownerSubjectKey || 'Unassigned' });
        expect(element.querySelector('.dashboard-badge').textContent).toBe(action.labels.status);
        expect(element.textContent).toContain(action.rationale.suggestedAction);
    });
    expect(model).toEqual(before);
    Object.values(model.notices).forEach(notice => expect(dom.root.textContent).toContain(notice));
    // A whole plan shows its progress strip instead of the filter line.
    expect(dom.root.querySelector('.improvement-progress').textContent).toContain('1 of 14 actions done');
    expect(dom.root.textContent).not.toContain('Showing 14 of 14 actions.');
});

test('exact action focus uses only current validated cards and retires with its mounted view', () => {
    const model = presentation(), dom = render(model), actionId = model.actions[3].actionId;
    expect(dom.controller.focusAction(actionId)).toBe(true);
    expect(dom.document.activeElement).toBe(card(dom, actionId));
    expect(dom.document.activeElement.getAttribute('tabindex')).toBe('-1');
    expect(dom.controller.focusAction('missing-action')).toBe(false);
    const current = mount(dom.root, presentation());
    expect(dom.controller.focusAction(actionId)).toBe(false);
    expect(current.focusAction(actionId)).toBe(true);
    current.destroy(); expect(current.focusAction(actionId)).toBe(false);
});

test('loading and invalid presentation views expose no focusable retained action', () => {
    const dom = createDom(), actionId = presentation().actions[0].actionId;
    expect(mountLoading(dom.root).focusAction(actionId)).toBe(false);
    expect(mount(dom.root, {}).focusAction(actionId)).toBe(false);
});

test('workflow completion, blocks and reopened history retain exact global revisions and inert notes/reference text', () => {
    const state = mixed(), model = presentation(state), dom = render(model);
    const completed = card(dom, state.proposals[3].actionId), reopened = card(dom, state.proposals[4].actionId);
    const completedModel = model.actions.find(value => value.actionId === state.proposals[3].actionId);
    expect(completedModel.completion.at < model.updatedAt).toBe(true);
    expect(cardFacts(completed)).toMatchObject({ 'Completed': nzDateTime(completedModel.completion.at), 'Completion note': NOTE,
        'Completion meaning': 'Workflow completed; control implementation has not been verified.' });
    expect(facts(evidence(completed).querySelector('dl'))['Completion evidence reference (unverified)']).toBe(REFERENCE);
    expect(cardFacts(card(dom, state.proposals[2].actionId))['Block reason']).toBe(REASON);
    expect(cardFacts(reopened)).not.toHaveProperty('Completion note');
    expect(cardFacts(reopened)).not.toHaveProperty('Completion evidence reference (unverified)');
    expect(history(reopened).textContent).toContain(NOTE);
    expect(history(reopened).textContent).toContain(REFERENCE);
    const action = model.actions.find(value => value.actionId === state.proposals[4].actionId);
    expect(history(reopened).querySelectorAll('h5').map(value => value.textContent)).toEqual(action.history.map(event => event.label + ' · ' + nzDateTime(event.at)));
    expect(action.history[0].revision).toBeGreaterThan(1); // Global revisions retain gaps from other actions.
    expect(history(reopened).textContent).not.toContain('Plan revision'); expect(history(reopened).textContent).not.toContain('(UTC)');
    for (const tag of ['img', 'script', 'svg', 'iframe', 'button', 'input', 'select', 'form']) expect(dom.root.querySelectorAll(tag)).toEqual([]);
    onlyFixLinks(dom);
});

test('native details/summary history controls preserve default browser keyboard semantics', () => {
    const dom = render();
    // One drop-down per action, holding its history, evidence, assessment details and identifiers.
    expect(dom.root.querySelectorAll('details').filter(element => element.children[0].textContent.startsWith('Details'))).toHaveLength(cards(dom).length);
    expect(dom.root.querySelectorAll('details')).toHaveLength(cards(dom).length + 5);
    dom.root.querySelectorAll('details').forEach(element => {
        expect(element.children[0].tagName).toBe('SUMMARY');
        expect(element.children[0].textContent).toMatch(/^(Details|Details and history \(\d+ updates?\)|About this plan|(?:Gaps to fix|Answers to check|Proof to add|Done) \(\d+\))$/);
        expect(element.getAttribute('role')).toBeNull(); expect(element.children[0].getAttribute('role')).toBeNull();
        expect(element.children[0].getAttribute('tabindex')).toBeNull(); expect(element.children[0].events).toEqual({});
    });
});

test('each action exposes retained evidence claims with separate assessment provenance and explicit unknown document facts', () => {
    const model = presentation(), before = clone(model), dom = render(model);
    model.actions.forEach(action => {
        const section = evidence(card(dom, action.actionId));
        expect(section.getAttribute('open')).toBeNull();
        expect(facts(section.querySelectorAll('dl')[0])).toEqual({
            'Assessment evidence claim': action.labels.evidenceState,
            ...(action.completion === null ? {} : {
                'Completion evidence reference (unverified)': action.evidence.completionReference,
                'Completion reference recorded': nzDateTime(action.completion.at)
            }),
            'Verification': action.completion === null ? 'No verification recorded' : 'Not verified'
        });
        expect(facts(section.querySelectorAll('dl')[1])).toEqual({
            'Assessment submitted': nzDateTime(model.source.scoreAsOf)
        });
        expect(section.textContent).toContain('No supporting document version is linked to this action');
        expect(section.textContent).toContain('its date and version are unknown.');
        expect(section.textContent).toContain('Completing an action does not verify a control or change scores.');
        if (action.completion === null) expect(section.textContent).toContain('No completion evidence reference is recorded for the current action.');
        expect(section.querySelectorAll('a')).toEqual([]);
    });
    expect(model).toEqual(before);
});

test('reopening removes the current evidence reference without presenting its historical date as current evidence', () => {
    const state = mixed(), model = presentation(state), dom = render(model);
    const action = card(dom, state.proposals[4].actionId), current = evidence(action);
    const values = facts(current.querySelector('dl'));
    expect(values.Verification).toBe('No verification recorded');
    expect(values).not.toHaveProperty('Completion evidence reference (unverified)');
    expect(values).not.toHaveProperty('Completion reference recorded');
    expect(current.textContent).toContain('its date and version are unknown.');
    expect(current.textContent).not.toContain(REFERENCE);
    expect(history(action).textContent).toContain(REFERENCE);
    expect(current.textContent).toContain('Review the assessment claim and Action history for earlier records.');
});

test.each([
    ['independently_reviewed_current', 'Independently reviewed as current'],
    ['tested_or_observed_current', 'Tested or observed as current'],
    ['stale', 'Stale'], ['unavailable', 'Unavailable'], ['not_provided', 'Not provided']
])('assessment claim %s does not become document verification or a fabricated version/date', (state, label) => {
    const model = clone(presentation()); model.actions[0].evidence.assessmentState = state; model.actions[0].labels.evidenceState = label;
    const section = evidence(card(render(model), model.actions[0].actionId)), values = facts(section.querySelector('dl'));
    expect(values).toMatchObject({ 'Assessment evidence claim': label, 'Verification': 'No verification recorded' });
    expect(section.textContent).toContain('The assessment claim and completion reference are self-reported.');
    expect(section.textContent).toContain('its date and version are unknown.');
});

test('compact heading leads with action summary while verbose source, counts and identifiers use native disclosures', () => {
    const model = presentation(), dom = render(model), panel = dom.root.children[0];
    expect(panel.children.slice(0, 4).map(child => child.tagName)).toEqual(['H2', 'P', 'SECTION', 'DETAILS']);
    expect(panel.children[1].textContent).toBe('From the assessment submitted ' + nzDateTime(model.source.scoreAsOf) +
        ' · Plan last updated ' + nzDateTime(model.updatedAt) + ' (NZ time)');
    expect(panel.children[1].textContent).not.toContain(model.source.assessmentId);
    expect(panel.children[2].className).toBe('improvement-progress');
    expect(panel.children[2].textContent).toContain(model.counts.all.overdue + ' overdue');
    expect(panel.children[2].querySelector('.improvement-progress-bar').getAttribute('aria-hidden')).toBe('true');
    const details = panel.children.filter(child => child.tagName === 'DETAILS' && !child.classList.contains('improvement-action-group'));
    // Source and counts sit inside About this plan: one drop-down for the plan, not three.
    expect(details.map(child => child.children[0].textContent)).toEqual(['About this plan']);
    expect(details[0].querySelectorAll('h4').map(heading => heading.textContent)).toEqual(['Technical details for support', 'Counts and filters']);
    details.forEach(element => expect(element.getAttribute('open')).toBeNull());
    const first = card(dom, model.actions[0].actionId);
    expect(first.children[0].textContent).not.toContain(model.actions[0].controlId);
    expect(first.querySelector('.improvement-action-work').textContent).toBe(model.actions[0].rationale.suggestedAction);
    expect(facts(first.children.find(child => child.tagName === 'DL'))).not.toHaveProperty('Owner ID');
    expect(cardFacts(first)).toMatchObject({ 'Owner ID': model.actions[0].ownerSubjectKey || 'Unassigned',
        'Owner eligibility': 'Current eligibility not checked' });
    expect(first.children.find(child => child.tagName === 'DETAILS').getAttribute('open')).toBeNull();
});

test('read-only next steps explain each current status without changing ownership, due dates or reopened history', () => {
    const state = mixed(), model = presentation(state), dom = render(model);
    expect(dom.root.textContent).toContain('Read-only plan. Review each action’s next step, owner and due date.');
    expect(dom.root.textContent).toContain('Open Action history for earlier updates. Changes cannot be made in this view.');
    const assigned = card(dom, state.proposals[0].actionId), active = card(dom, state.proposals[1].actionId);
    const blocked = card(dom, state.proposals[2].actionId), completed = card(dom, state.proposals[3].actionId);
    const reopened = card(dom, state.proposals[4].actionId), unassigned = card(dom, state.proposals[5].actionId);
    expect(cardFacts(assigned)).toMatchObject({ 'Next step': 'Confirm the owner and due date, then review the suggested work.',
        'Owner': 'Assigned to someone in your organisation', 'Due date': '1 Oct 2026' });
    // Without the signed-in person, owners read in plain words. The raw owner
    // reference stays only in the closed Action identifiers section.
    const assignedFacts = facts(assigned.children.find(child => child.tagName === 'DL'));
    expect(Object.values(assignedFacts).join(' ')).not.toMatch(/eligibility not checked/);
    const ownerRef = model.actions.find(action => action.actionId === state.proposals[0].actionId).ownerSubjectKey;
    expect(typeof ownerRef).toBe('string');
    expect(Object.values(assignedFacts).join(' ')).not.toContain(ownerRef);
    const assignEvent = history(assigned).querySelectorAll('li')[0].querySelector('dl');
    expect(facts(assignEvent)).toMatchObject({ 'Owner': 'Assigned to someone in your organisation', 'Due date': '1 Oct 2026' });
    expect(facts(assignEvent)).not.toHaveProperty('Owner ID (current eligibility not checked)');
    expect(cardFacts(active)['Next step']).toBe('Review progress with the action owner against the due date.');
    expect(cardFacts(blocked)).toMatchObject({ 'Next step': 'Review the block reason and agree how to move forward.', 'Block reason': REASON });
    expect(cardFacts(completed)['Next step']).toBe('Review the completion note and action history. If your answers have changed, submit a new assessment in Cyber Security. ' +
        'Then use Change over time on Overview to compare saved results. Completing this action does not change your saved score.');
    expect(cardFacts(reopened)['Next step']).toBe(cardFacts(assigned)['Next step']);
    expect(cardFacts(reopened)).not.toHaveProperty('Completion note');
    expect(history(reopened).textContent).toContain(NOTE);
    expect(cardFacts(unassigned)).toMatchObject({ 'Next step': 'Agree an owner and due date before starting this action.',
        'Owner': 'Unassigned', 'Due date': 'Not set' });
    expect(history(unassigned).textContent).toContain('No updates recorded for this action.');
    expect(cards(dom).map(value => cardFacts(value)['Action ID'])).toEqual(groupedOrder(model.actions).map(action => action.actionId));
    for (const tag of ['button', 'input', 'select', 'form']) expect(dom.root.querySelectorAll(tag)).toEqual([]);
    onlyFixLinks(dom);
});

const LABEL = '<b>Aroha</b> Ngata 證據';
function labelOwned() {
    return step(step(seed(), 0, 'assign', { ownerLabel: LABEL, dueDate: '2026-10-01' }), 0, 'start', {});
}
test('a label-owned action renders its named owner as inert text, including when filtered by that name', () => {
    const state = labelOwned();
    for (const filters of [{}, { owner: LABEL }]) {
        const model = presentation(state, { filters }), dom = render(model), named = card(dom, state.proposals[0].actionId);
        expect(cardFacts(named)).toMatchObject({ 'Owner': LABEL + ' (named owner)', 'Owner ID': 'Named owner without a platform account',
            'Due date': '1 Oct 2026', 'Next step': 'Review progress with the action owner against the due date.' });
        expect(facts(history(named).querySelector('li').querySelector('dl'))).toEqual({ 'Owner name': LABEL, 'Due date': '1 Oct 2026' });
        expect(dom.root.querySelectorAll('b')).toEqual([]);
    }
});
test.each([
    ['email address', action => { action.ownerLabel = 'aroha@example.nz'; }],
    ['reserved word', action => { action.ownerLabel = 'Unassigned'; }],
    ['unnormalised spacing', action => { action.ownerLabel = ' Aroha  Ngata'; }],
    ['label beside a subject', action => { action.ownerSubjectKey = OWNER; }],
    ['label without a due date', action => { action.dueDate = null; }],
    ['history label and subject', action => { action.history[0].details.ownerSubjectKey = OWNER; }]
])('a label-owned row with %s fails closed', (_name, corrupt) => {
    const state = labelOwned(), model = clone(presentation(state));
    corrupt(model.actions.find(action => action.actionId === state.proposals[0].actionId));
    expect(render(model).root.textContent).toBe(UNAVAILABLE);
});

test('filtered and empty selections show original all counts and plan-wide metadata', () => {
    const state = mixed(), all = presentation(state), selected = presentation(state, { filters: { status: 'completed' } }), dom = render(selected);
    expect(cards(dom)).toHaveLength(1); expect(dom.root.textContent).toContain('Showing 1 of 14 actions.');
    expect(dom.root.textContent).toContain('Filters: status Completed; owner all; overdue only No.');
    expect(selected.counts.all).toEqual(all.counts.all);
    expect(facts(dom.root.querySelector('dl'))['Plan last updated (UTC)']).toBe(all.updatedAt);
    const empty = render(presentation(state, { filters: { owner: OTHER } }));
    expect(cards(empty)).toEqual([]); expect(empty.root.textContent).toContain('Showing 0 of 14 actions.');
    expect(empty.root.textContent).toContain('No actions match these filters.');
    expect(empty.root.textContent).toContain('Review the selection under About this plan, in Counts and filters, to see what is included.');
    const noActions = clone(all); noActions.actions = [];
    const counts = { total: 0, overdue: 0, unassigned: 0, byStatus: { open: 0, in_progress: 0, blocked: 0, completed: 0 } };
    noActions.counts = { all: clone(counts), visible: clone(counts) };
    expect(render(noActions).root.textContent).toContain('No retained improvement actions. Check that this is the assessment version you intended to review.');
});

test.each([
    // Not overdue leaves the key facts to owner, due date and next step.
    ['2026-10-01T23:59:59.999Z', undefined], ['2026-10-02T00:00:00.000Z', 'Yes']
])('renders supplied UTC overdue decision at %s without reading the current clock', (asOf, expected) => {
    const state = assign(seed(), 0), model = presentation(state, { asOf });
    const now = jest.spyOn(Date, 'now').mockImplementation(() => { throw new Error('clock forbidden'); });
    try {
        expect(cardFacts(card(render(model), state.proposals[0].actionId))['Overdue']).toBe(expected);
    } finally { now.mockRestore(); }
});

test('HTML-looking IDs remain literal text without attribute, link or element interpolation', () => {
    const model = clone(presentation()); model.actions[0].actionId = '<script>alert(5)</script>';
    model.actions[0].controlId = '<img src=x>'; model.actions[0].itemId = '" onclick="alert(6)'; model.actions[0].domainId = '<svg onload=alert(7)>';
    const dom = render(model), values = cardFacts(card(dom, model.actions[0].actionId));
    expect(values['Action ID']).toBe(model.actions[0].actionId); expect(values['Control ID']).toBe('<img src=x>');
    expect(values['Item ID']).toBe(model.actions[0].itemId); expect(values['Domain ID']).toBe(model.actions[0].domainId);
    for (const tag of ['img', 'script', 'svg']) expect(dom.root.querySelectorAll(tag)).toEqual([]);
    onlyFixLinks(dom);
});

test.each([
    ['missing root', model => { delete model.source; }],
    ['unknown field', model => { model.permissions = ['write']; }],
    ['unknown vocabulary', model => { model.actions[0].status = 'verified'; }],
    ['misleading label', model => { model.actions[0].labels.status = 'Verified secure'; }],
    ['misleading notice', model => { model.notices.evidence = 'All evidence verified'; }],
    ['wrong counts', model => { model.counts.visible.total = 0; }],
    ['wrong revision type', model => { model.source.assessmentRevision = 2; }],
    ['noncanonical instant', model => { model.asOf = '2026-02-30T00:00:00.000Z'; }],
    ['extra history data', model => { model.actions.find(value => value.history.length).history[0].actor = 'private'; }],
    ['unsafe evidence capability', model => { model.actions[0].evidence.downloadAllowed = true; }],
    ['missing completion', model => { model.actions.find(value => value.status === 'completed').completion = null; }],
    ['excess actions', model => { model.actions = Array(4097).fill(model.actions[0]); }],
    ['excess string envelope', model => { model.actions[0].rationale.suggestedAction = 'x'.repeat(8388609); }]
])('malformed %s fails closed without partial retained details or raw errors', (_name, corrupt) => {
    const model = clone(presentation()); corrupt(model);
    const dom = render(model);
    expect(dom.root.textContent).toBe(UNAVAILABLE);
    expect(dom.root.querySelector('[role="status"]')).not.toBeNull(); expect(cards(dom)).toEqual([]);
    expect(dom.root.textContent).not.toContain(fixture.assessmentId); expect(dom.root.textContent).not.toContain(NOTE);
});

test('accessors, cycles, sparse arrays and custom JSON hooks are rejected without executing getters', () => {
    const models = [clone(presentation()), clone(presentation()), clone(presentation()), clone(presentation())]; let calls = 0;
    Object.defineProperty(models[0], 'source', { enumerable: true, get() { calls++; throw new Error('private getter detail'); } });
    models[1].scope = models[1]; delete models[2].actions[1]; models[3].toJSON = () => { calls++; return {}; };
    models.forEach(model => expect(render(model).root.textContent).toBe(UNAVAILABLE));
    expect(calls).toBe(0);
});

test('remount and idempotent destroy prevent an old handle from erasing the new view', () => {
    const dom = createDom(), first = mount(dom.root, presentation()), second = mount(dom.root, presentation(mixed(), { filters: { status: 'completed' } }));
    first.destroy(); expect(dom.root.textContent).toContain('Showing 1 of 14 actions.');
    second.destroy(); second.destroy(); expect(dom.root.textContent).toBe('');
    const current = mount(dom.root, presentation()); const denied = mount(dom.root, { source: 'private' });
    current.destroy(); expect(dom.root.textContent).toBe(UNAVAILABLE);
    denied.destroy(); expect(dom.root.textContent).toBe('');
    expect(() => mount(null, presentation())).toThrow('improvement_view_root_required');
});

test('host-controlled loading replaces stale details and shares safe remount and destroy behavior', () => {
    const dom = createDom(), first = mount(dom.root, presentation());
    const loading = mountLoading(dom.root);
    expect(dom.root.textContent).toBe('Loading improvement actions…');
    expect(dom.root.querySelector('[role="status"]')).not.toBeNull();
    expect(cards(dom)).toEqual([]); expect(dom.root.textContent).not.toContain(fixture.assessmentId);
    first.destroy(); expect(dom.root.textContent).toBe('Loading improvement actions…');
    const loaded = mount(dom.root, presentation());
    loading.destroy(); expect(cards(dom)).toHaveLength(14);
    expect(dom.root.querySelector('[aria-busy="true"]')).toBeNull();
    const pending = mountLoading(dom.root), denied = mount(dom.root, null);
    loaded.destroy(); pending.destroy(); expect(dom.root.textContent).toBe(UNAVAILABLE);
    denied.destroy(); expect(dom.root.textContent).toBe('');
    const last = mountLoading(dom.root); last.destroy(); last.destroy();
    expect(dom.root.textContent).toBe('');
    expect(() => mountLoading(null)).toThrow('improvement_view_root_required');
});

test('standalone browser global works without require, request, storage, clock or event ports', () => {
    const source = fs.readFileSync(require.resolve('../api/shared/protectedAssets/improvementActionPlanView'), 'utf8');
    const dom = createDom(), forbidden = jest.fn(() => { throw new Error('side effect forbidden'); });
    const context = vm.createContext({ root: dom.root, data: JSON.stringify(presentation()), fetch: forbidden,
        XMLHttpRequest: forbidden, localStorage: { getItem: forbidden, setItem: forbidden },
        sessionStorage: { getItem: forbidden, setItem: forbidden }, addEventListener: forbidden });
    vm.runInContext(source, context); vm.runInContext('NoFriesImprovementActionPlanView.mountLoading(root);', context);
    expect(dom.root.textContent).toBe('Loading improvement actions…');
    vm.runInContext('NoFriesImprovementActionPlanView.mount(root, JSON.parse(data));', context);
    expect(dom.root.textContent).toContain('1 of 14 actions done'); expect(forbidden).not.toHaveBeenCalled();
    expect(source).not.toMatch(/\binnerHTML\b|\bfetch\s*\(|addEventListener\s*\(/);
});

test('plan guidance points to the action editor only when the host supplies it', () => {
    const dom = createDom();
    mount(dom.root, presentation(), { updateButton: () => dom.document.createElement('button') });
    expect(dom.root.textContent).toContain('Choose Update to make changes, or Details and history to review the record.');
    expect(dom.root.textContent).not.toContain('Changes cannot be made in this view.');
});


test('reassessment guidance follows confirmed completion only and leaves the saved assessment source unchanged', () => {
    const state = mixed(), model = presentation(state), before = JSON.stringify(model), dom = render(model);
    const guidance = 'If your answers have changed, submit a new assessment in Cyber Security.';
    expect(cards(dom).filter(value => cardFacts(value)['Next step'].includes(guidance))).toHaveLength(1);
    expect(cardFacts(card(dom, state.proposals[4].actionId))['Next step']).not.toContain(guidance);
    expect(JSON.stringify(model)).toBe(before);
    const reopened = step(state, 3, 'reopen', { reason: REASON });
    const updated = presentation(reopened);
    mount(dom.root, updated);
    expect(dom.root.textContent).not.toContain(guidance);
    expect(updated.source).toEqual(model.source);
});

describe('plain action names, owners and plan summary', () => {
    test.each([
        ['Ask your IT provider to send high-risk alerts to a named person.', 'Send high-risk alerts to a named person.'],
        ['Ask your email or IT provider to switch on anti-spoofing and phishing filters.', 'Switch on anti-spoofing and phishing filters.']
    ])('show the direct instruction for %s without rewriting the retained plan', (stored, step) => {
        const model = clone(presentation());
        const action = model.actions.find(row => row.rationale.kind === 'implementation');
        action.rationale.suggestedAction = stored;
        for (const text of [stored, step, undefined]) {
            const itemFollowUps = { [action.itemId]: text };
            const dom = createDom();
            mount(dom.root, model, { itemFollowUps });
            expect(view.actionWork(action, itemFollowUps)).toBe(step);
            expect(card(dom, action.actionId).textContent).toContain(step);
            expect(dom.root.textContent).not.toContain(stored);
            expect(action.rationale.suggestedAction).toBe(stored);
        }
    });

    test('gap actions carry each topic\'s concrete follow-up; owner and due date lead the facts (F1-R10)', () => {
        const model = presentation(), followUps = Object.fromEntries(model.actions.map(action => [action.itemId, 'Do the work for ' + action.itemId + '.']));
        const dom = createDom(); mount(dom.root, model, { itemFollowUps: followUps });
        const gaps = model.actions.filter(action => action.rationale.kind === 'implementation');
        expect(gaps.length).toBeGreaterThan(1);
        model.actions.forEach(action => {
            const element = card(dom, action.actionId), work = element.querySelector('.improvement-action-work').textContent;
            const key = element.children.find(child => child.tagName === 'DL');
            expect(key.className).toBe('improvement-action-key');
            expect(key.children.filter(child => child.tagName === 'DT').slice(0, 2).map(child => child.textContent)).toEqual(['Owner', 'Due date']);
            const details = cardFacts(element);
            if (action.rationale.kind === 'implementation') {
                expect(work).toBe(followUps[action.itemId]);
                // The retained wording is kept, out of the way, rather than repeated on every card.
                expect(details['Plan record wording']).toBe(action.rationale.suggestedAction);
            } else {
                expect(work).toBe(action.rationale.suggestedAction);
                expect(details).not.toHaveProperty('Plan record wording');
            }
        });
        expect(new Set(gaps.map(action => card(dom, action.actionId).querySelector('.improvement-action-work').textContent)).size).toBe(gaps.length);
        expect(dom.root.textContent).toContain(model.notices.order);
    });

    test('two gaps under one control each show their own question\'s follow-up', () => {
        const [first, second] = presentation().actions.filter(action => action.rationale.kind === 'implementation')
            .slice(0, 2).map(action => ({ ...action }));
        second.controlId = first.controlId;
        const followUps = { [first.itemId]: 'First question work.', [second.itemId]: 'Second question work.' };
        expect(view.actionWork(first, followUps)).toBe('First question work.');
        expect(view.actionWork(second, followUps)).toBe('Second question work.');
    });

    test('missing or malformed follow-ups keep the retained wording', () => {
        const model = presentation();
        for (const followUps of [undefined, { [model.actions[0].itemId]: '   ' }, { [model.actions[0].itemId]: 'x'.repeat(1001) }]) {
            const dom = createDom(); mount(dom.root, model, followUps ? { itemFollowUps: followUps } : {});
            expect(card(dom, model.actions[0].actionId).querySelector('.improvement-action-work').textContent).toBe(model.actions[0].rationale.suggestedAction);
        }
    });

    test('actions are named by topic, with codes kept in Action identifiers', () => {
        const model = presentation(), titles = Object.fromEntries(model.actions.map(action => [action.controlId, 'Topic for ' + action.domainId]));
        const dom = createDom(); mount(dom.root, model, { controlTitles: titles });
        cards(dom).forEach((element, index) => {
            const action = groupedOrder(model.actions)[index];
            // A card in a "Gaps to fix" or "Answers to check" group carries only the topic; Done cards keep the kind.
            expect(element.querySelector('h3').textContent).toBe(action.rationale.kind === 'evidence' ? 'Add proof for ' + titles[action.controlId]
                : action.status !== 'completed' ? titles[action.controlId] : titles[action.controlId] + ' · ' +
                { implementation: 'Gap to fix', assessment: 'Answer to check', applicability: 'Answer to check', evidence: 'Evidence to add' }[action.rationale.kind]);
            expect(element.querySelector('h3').textContent).not.toContain(action.controlId);
            expect(cardFacts(element)['Control ID']).toBe(action.controlId);
        });
    });

    test('without titles, codes remain in details rather than the fallback heading', () => {
        const model = presentation(), dom = render(model);
        expect(cards(dom)[0].querySelector('h3').textContent).toBe('Control to review');
    });

    test('internal extension labels are removed only from display names', () => {
        const model = presentation(), action = model.actions[0];
        const titles = { [action.controlId]: 'No Fries Critical Control extension — Use a password manager' };
        expect(view.actionTitle(action, titles)).toMatch(/^Use a password manager · /);
        expect(titles[action.controlId]).toContain('No Fries Critical Control extension');
        expect(view.actionTitle(action, { [action.controlId]: 'No Fries Critical Control extension · ' })).toMatch(/^Control to review · /);
    });

    test('scoring v2 split controls give their two plan actions different titles (#441)', () => {
        const base = presentation().actions[0];
        const titles = { 'NF-NCSC-MCSS-DR-01': 'Data Recovery', 'NF-NCSC-MCSS-MF-01': 'Multi-factor Authentication' };
        const named = (controlId, itemId) => view.actionTitle({ ...base, controlId, itemId }, titles);
        expect(named('NF-NCSC-MCSS-DR-01', 'NF-NCSC-MCSS-DR-01-Q1')).toMatch(/^Data Recovery · /);
        expect(named('NF-NCSC-MCSS-DR-01', 'NF-NCSC-MCSS-DR-01-Q2')).toMatch(/^Data Recovery: restore tests · /);
        expect(named('NF-NCSC-MCSS-MF-01', 'NF-NCSC-MCSS-MF-01-Q2')).toMatch(/^Multi-factor Authentication: method · /);
        expect(named('NF-NCSC-MCSS-DR-01', 'NF-NCSC-MCSS-DR-01-Q3')).toMatch(/^Data Recovery: question 3 · /);
    });

    test('one short caveat is visible, with complete notices in a closed disclosure', () => {
        const model = presentation(), dom = render(model);
        const about = dom.root.querySelectorAll('details').find(detail => detail.querySelector('summary').textContent === 'About this plan');
        expect(about.getAttribute('open')).toBeNull();
        Object.values(model.notices).forEach(notice => expect(about.textContent).toContain(notice));
        expect(dom.root.textContent).toContain('Self-reported progress: completing actions does not verify controls or change your score.');
    });

    test('the current person sees "You" as owner; other people are not named by ID', () => {
        const mine = step(seed(), 0, 'assign', { ownerSubjectKey: OWNER, dueDate: '2026-10-01' }), model = presentation(mine);
        const self = createDom(); mount(self.root, model, { currentOwner: OWNER });
        expect(cardFacts(card(self, mine.proposals[0].actionId)).Owner).toBe('You');
        expect(cardFacts(card(self, mine.proposals[1].actionId)).Owner).toBe('Unassigned');
        const other = createDom(); mount(other.root, model, { currentOwner: OTHER });
        expect(cardFacts(card(other, mine.proposals[0].actionId)).Owner).toBe('Someone else in your organisation');
        expect(other.root.textContent).not.toContain('platform user');
    });

    test('the group headings carry the counts, so there is no separate summary sentence (declutter, 10 Dec 2026)', () => {
        const state = mixed(), all = render(presentation(state));
        expect(all.root.textContent).not.toContain('This plan has');
        const filtered = render(presentation(state, { filters: { status: 'completed' } }));
        expect(filtered.root.textContent).not.toContain('This plan has');
    });
});

describe('Managed IT link on each open action (#1551)', () => {
    const fixLinks = value => value.querySelectorAll('a').filter(link => link.href === FIX_HREF);
    test('every open card has one short link to the Managed IT contact form; done cards have none', () => {
        const dom = render(), model = presentation();
        for (const action of model.actions) {
            const links = fixLinks(card(dom, action.actionId));
            expect(links).toHaveLength(action.status === 'completed' ? 0 : 1);
            if (links.length) {
                expect(links[0].textContent).toBe('Want us to fix this?');
                expect(links[0].getAttribute('aria-label')).toMatch(/^Want us to fix this\? \S/);
                // Outside the Details disclosure, so it shows without opening anything.
                expect(links[0].parentElement.parentElement).toBe(card(dom, action.actionId));
            }
        }
        expect(fixLinks(dom.root).length).toBe(model.actions.filter(action => action.status !== 'completed').length);
    });
    test('a consultant sees no sales link', () => {
        const dom = createDom(); dom.document.body = { dataset: { dashboardAccountType: 'consultant' } };
        mount(dom.root, presentation());
        expect(dom.root.querySelectorAll('a')).toEqual([]);
        expect(cards(dom).length).toBeGreaterThan(0);
    });
});
