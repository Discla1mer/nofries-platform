'use strict';

// #1551 item 9: Overview "Do these next" lists the top three gaps after a check is
// submitted, and leads with a large start button before one is.
const picture = require('../api/shared/protectedAssets/organisationPicture');
const questionnaire = require('../api/shared/protectedAssets/ncscQuestionnaire');
const { createDom } = require('./fixtures/dashboardDom');
const { buildFixtures } = require('../scripts/build-ncsc-questionnaire-preview');
const { ncscFixture, allResponses, createCommand, saveCommand, submitCommand, SUBJECT, NOW } = require('./fixtures/ncscAssessmentFixture');
const { makeVersion } = require('../api/shared/assessmentLifecycle/postgresNcscAssessmentStore');
const { projectNcscDetail } = require('../api/shared/ncscAssessmentService');
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)); };
const clone = value => JSON.parse(JSON.stringify(value));

function record(assessmentId, submit) {
    const tenant = ncscFixture({ tenantId: 'synthetic-preview-a', organisationId: 'shared-preview-organisation' });
    const responses = allResponses().map((row, index) => ({ ...row, optionId: index < 4 ? 'no' : index < 7 ? 'partial' : 'yes' }));
    const commands = [createCommand(assessmentId, 'create-' + assessmentId, 'Synthetic scope.'),
        saveCommand(assessmentId, 0, 'save-' + assessmentId, responses)];
    if (submit) commands.push(submitCommand(assessmentId, 1, 'submit-' + assessmentId));
    let version = null;
    for (const command of commands) {
        version = makeVersion({ ...tenant.scope, actorSubjectKey: SUBJECT, assessmentId, action: command.action,
            expectedRevision: command.expectedRevision, payload: command.payload }, command.idempotencyKey,
        version, tenant.state.tenantAggregate, NOW);
    }
    return projectNcscDetail(version);
}
function setup(records, settings = {}) {
    const dom = createDom(), fixtures = buildFixtures();
    const priorities = dom.document.createElement('section'), shown = [];
    const summary = { report() {}, priorities, editable: settings.editable !== false,
        showPriorities: (value, empty) => shown.push([value, empty]),
        link(label, route, open) { const a = dom.document.createElement('a'); a.textContent = label; a.href = '#' + route; a.addEventListener('click', open); return a; } };
    const client = { list: jest.fn(async () => ({ assessments: records.map(clone), nextAfterAssessmentId: null })),
        read: jest.fn(async id => ({ assessment: clone(records.find(row => row.assessmentId === id)) })),
        create: jest.fn(), save: jest.fn(), submit: jest.fn() };
    const openCyber = jest.fn(), openImprovement = jest.fn();
    picture.mount(dom.root, { metadata: fixtures.metadata, organisationId: 'shared-preview-organisation', client, summary,
        openCyber, openImprovement, readActions: async () => ({ lists: [], more: false }), planGap: jest.fn(), ...settings.options });
    return { dom, fixtures, priorities, shown, openCyber, openImprovement };
}
const buttons = slot => slot.querySelectorAll('button');

test('after a submitted check, Do these next lists the top three gaps in Results order, then the plan button', async () => {
    const saved = record('assessment-done', true);
    const view = setup([saved]); await flush();
    const slot = view.priorities, list = slot.querySelector('.picture-next-gaps');
    const model = questionnaire.resultModel(saved, view.fixtures.metadata, 'shared-preview-organisation');
    const expected = picture.topGaps(model, view.fixtures.metadata).slice(0, 3);
    expect(expected).toHaveLength(3);
    expect(list.children.map(item => item.querySelector('strong').textContent)).toEqual(expected.map(gap => gap.title));
    expect(list.children.map(item => item.querySelector('p').textContent)).toEqual(expected.map(gap => gap.firstCheck));
    expect(slot.textContent).not.toContain('No open plan actions');
    const plan = buttons(slot).find(item => item.textContent === 'Make your improvement plan');
    expect(slot.children.indexOf(plan)).toBeGreaterThan(slot.children.indexOf(list));
    expect(slot.querySelector('.picture-start-check')).toBeNull();
});

test('saved plan actions still take the place of the gap list', async () => {
    const lists = [{ asOf: NOW, actions: [{ actionId: 'a1', status: 'open', dueDate: null, isOverdue: false,
        rationale: { suggestedAction: 'Synthetic saved action' } }] }];
    const view = setup([record('assessment-done', true)], { options: { readActions: async () => ({ lists, more: false }) } });
    await flush();
    expect(view.priorities.textContent).toContain('Synthetic saved action');
    expect(view.priorities.querySelector('.picture-next-gaps')).toBeNull();
});

test('a new organisation gets a large Start your free check button that opens a new check', async () => {
    const view = setup([]); await flush();
    expect(view.shown.at(-1)[0]).toBe(true);
    const start = view.priorities.querySelector('.picture-start-check');
    expect(start.textContent).toBe('Start your free check');
    expect(start.classList.contains('picture-first-use-action')).toBe(true);
    expect(view.priorities.children.indexOf(start)).toBe(1);
    expect(view.priorities.textContent).not.toContain('No open plan actions');
    start.click();
    expect(view.openCyber).toHaveBeenCalledWith(undefined, { startNew: true });
});

test('a saved draft makes the button continue that check', async () => {
    const view = setup([record('assessment-draft', false)]); await flush();
    const start = view.priorities.querySelector('.picture-start-check');
    expect(start.textContent).toBe('Continue your free check');
    start.click();
    expect(view.openCyber).toHaveBeenCalledWith('assessment-draft');
});

test('without permission to start a check there is no start button', async () => {
    const view = setup([], { editable: false }); await flush();
    expect(view.priorities.querySelector('.picture-start-check')).toBeNull();
});

test('the start button shows even when the plan cannot be read', async () => {
    const view = setup([], { options: { openImprovement: undefined, readActions: undefined } }); await flush();
    expect(view.priorities.querySelector('.picture-start-check')).not.toBeNull();
    expect(view.priorities.textContent).not.toContain('Open the plan');
});

// Usability review 12 Dec (#1594 item 2): the plan's source and missing owners are said once.
test('actions from an earlier check carry one source line and a review link, not a warning on every row', async () => {
    const action = (id, title) => ({ actionId: id, status: 'open', dueDate: null, isOverdue: false, rationale: { suggestedAction: title } });
    const lists = [{ asOf: '2026-01-01T00:00:00.000Z', source: { assessmentId: 'assessment-old', scoreAsOf: '2026-01-01T00:00:00.000Z' },
        actions: [action('a1', 'Synthetic first action'), action('a2', 'Synthetic second action')] }];
    const view = setup([record('assessment-done', true)], { options: { readActions: async () => ({ lists, more: false }) } });
    await flush();
    const text = view.priorities.textContent;
    expect(text.match(/From an earlier check/g)).toHaveLength(1);
    expect(text.match(/No owners or due dates yet/g)).toHaveLength(1);
    expect(text).not.toContain('Unassigned');
    expect(text).not.toContain('Check this action against your latest result');
    const review = view.priorities.querySelectorAll('a').find(link => link.textContent === 'Review actions against your latest check');
    expect(review).toBeTruthy();
    expect(text).not.toContain('Open the plan');
});

test('a current plan with an owner keeps owner and due date beside each action and the plain Open the plan link', async () => {
    const lists = [{ asOf: '2099-01-01T00:00:00.000Z', actions: [{ actionId: 'a1', status: 'open', ownerLabel: 'Synthetic owner', dueDate: null,
        isOverdue: false, rationale: { suggestedAction: 'Synthetic owned action' } }] }];
    const view = setup([record('assessment-done', true)], { options: { readActions: async () => ({ lists, more: false }) } });
    await flush();
    const text = view.priorities.textContent;
    expect(text).toContain('Synthetic owned action');
    expect(text).not.toContain('From an earlier check');
    expect(text).not.toContain('No owners or due dates yet');
    expect(text).toContain('Open the plan');
});

test('the saved-check picker names each check by short NZ date, marks the latest, and shows no scope or record ID (#1594)', async () => {
    const first = record('assessment-one', true), second = { ...record('assessment-two', true), updatedAt: '2026-12-06T20:25:00.000Z' };
    const view = setup([first, second]); await flush();
    const labels = view.dom.root.querySelectorAll('option').map(option => option.textContent);
    expect(labels).toHaveLength(2);
    expect(labels).toContain('7 Dec, 9:25 am · latest');
    expect(labels.join(' ')).not.toMatch(/assessment-|Synthetic scope/);
});
