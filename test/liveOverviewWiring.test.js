'use strict';

// #948 L13: the Overview category grid opens the live category panel in place,
// shows the Changes timeline, and shows the newer assessment after a change.
const { createDom } = require('./fixtures/dashboardDom');
const { liveOverviewFixture } = require('./fixtures/liveOverview');
const picture = require('../api/shared/protectedAssets/organisationPicture');
const { protectedDashboardApplication } = require('../api/shared/protectedDashboardApplication');

const { metadata, organisationId, draft, submitted, responses, sealed } = liveOverviewFixture();
const settle = () => new Promise(resolve => setImmediate(resolve));

async function mount(pages, opts = {}, liveClient = true) {
    const { root, window } = createDom();
    window.crypto = { randomUUID: () => 'amended' };
    let listed = pages;
    const client = {
        list: jest.fn(async () => ({ assessments: listed, nextAfterAssessmentId: null })),
        read: jest.fn(async id => ({ assessment: listed.find(row => row.assessmentId === id) })),
        ...(liveClient ? {
            amend: jest.fn(),
            live: jest.fn(async () => ({ changes: [], more: false }))
        } : {})
    };
    const controller = picture.mount(root, { metadata, organisationId, client, ...opts });
    await settle();
    return { root, client, controller, setList(rows) { listed = rows; },
        grid: () => root.querySelector('.picture-live-grid') };
}

test('the bundle loads the panel, its edits and the timeline before the picture', () => {
    const source = protectedDashboardApplication();
    const at = name => source.indexOf('root.' + name + ' = factory');
    expect(at('NoFriesCategoryEdits')).toBeGreaterThan(at('NoFriesNcscQuestionnaire'));
    expect(at('NoFriesCategoryPanel')).toBeGreaterThan(at('NoFriesCategoryEdits'));
    expect(at('NoFriesNcscChanges')).toBeGreaterThan(-1);
    expect(at('NoFriesOrganisationPicture')).toBeGreaterThan(Math.max(at('NoFriesCategoryPanel'), at('NoFriesNcscChanges')));
});

test('without the live session nothing live is shown or read', async () => {
    const { root, client } = await mount([submitted], { liveAssessmentAvailable: false });
    expect(root.querySelector('.picture-live-grid')).toBeNull();
    expect(root.querySelector('.picture-live-changes')).toBeNull();
    expect(client.live).not.toHaveBeenCalled();
});

test('a client without amend and live leaves Update disabled and no timeline', async () => {
    const { grid, root } = await mount([submitted], { liveAssessmentAvailable: true }, false);
    expect(grid().querySelectorAll('button').every(button => button.disabled)).toBe(true);
    expect(root.querySelector('.picture-live-changes')).toBeNull();
});

test('the current assessment shows the Changes timeline below the grid', async () => {
    const { root, client } = await mount([submitted], { liveAssessmentAvailable: true });
    expect(client.live).toHaveBeenCalledWith({ view: 'history' });
    const children = root.children;
    const grid = children.findIndex(child => child.classList.contains('picture-live-grid'));
    expect(children[grid + 1].classList.contains('picture-live-changes')).toBe(true);
    expect(root.querySelector('.picture-live-changes').textContent).toContain('Changes');
});

test('Update opens the category in place; closing without changes keeps the same assessment', async () => {
    const { grid, client } = await mount([submitted], { liveAssessmentAvailable: true });
    const update = grid().querySelector('button');
    expect(update.disabled).toBe(false);
    update.click(); await settle();
    const panel = grid().querySelector('.ncsc-live-panel');
    expect(panel).not.toBeNull();
    expect(panel.querySelector('h3').textContent).toBe(metadata.domains[0].title);
    const reads = client.read.mock.calls.length;
    panel.querySelectorAll('button').find(button => button.textContent === 'Close').click(); await settle();
    expect(grid().querySelector('.ncsc-live-panel')).toBeNull();
    expect(client.amend).not.toHaveBeenCalled();
    expect(client.read.mock.calls.length).toBe(reads);
});

test('a saved change shows the newer assessment when the panel closes', async () => {
    const view = await mount([submitted], { liveAssessmentAvailable: true });
    const question = metadata.questions.find(row => metadata.controls.find(control => control.id === row.controlId).domainId === metadata.domains[0].id);
    const before = responses.find(row => row.itemId === question.id).optionId;
    const next = question.responseOptionIds.find(option => option !== before && option !== 'not_applicable');
    const amended = sealed('amended', responses.map(row => row.itemId === question.id ? { ...row, optionId: next } : row));
    view.client.amend.mockImplementation(async (id, packet) => {
        view.setList([submitted, amended]);
        return { schemaVersion: 1, action: 'amend', supersedesAssessmentId: id, assessment: { ...amended, assessmentId: packet.assessmentId } };
    });
    view.grid().querySelector('button').click(); await settle();
    const panel = view.grid().querySelector('.ncsc-live-panel');
    const input = panel.querySelectorAll('input').find(row => row.name.endsWith('-' + question.id) && row.value === next);
    input.checked = true;
    for (const listener of input.events.change) listener();
    panel.querySelectorAll('button').find(button => button.textContent === 'Close').click();
    await settle(); await settle(); await settle();
    expect(view.client.amend).toHaveBeenCalledWith('submitted', expect.objectContaining({ expectedRevision: submitted.revision,
        responses: [expect.objectContaining({ itemId: question.id, optionId: next })] }));
    expect(view.client.read).toHaveBeenLastCalledWith('amended', expect.anything());
    expect(view.grid().querySelector('.ncsc-live-panel')).toBeNull();
});

test('a draft category opens the saved questionnaire instead of the panel', async () => {
    const openCyber = jest.fn();
    const { grid } = await mount([draft], { liveAssessmentAvailable: true, openCyber });
    grid().querySelector('button').click(); await settle();
    expect(openCyber).toHaveBeenCalledWith('draft');
    expect(grid().querySelector('.ncsc-live-panel')).toBeNull();
});

test('leaving Overview saves the open panel first, and stays when the save fails', async () => {
    const view = await mount([submitted], { liveAssessmentAvailable: true });
    const question = metadata.questions.find(row => metadata.controls.find(control => control.id === row.controlId).domainId === metadata.domains[0].id);
    const before = responses.find(row => row.itemId === question.id).optionId;
    const next = question.responseOptionIds.find(option => option !== before && option !== 'not_applicable');
    const amended = sealed('amended', responses.map(row => row.itemId === question.id ? { ...row, optionId: next } : row));
    const change = () => {
        const panel = view.grid().querySelector('.ncsc-live-panel');
        const input = panel.querySelectorAll('input').find(row => row.name.endsWith('-' + question.id) && row.value === next);
        input.checked = true;
        for (const listener of input.events.change) listener();
    };
    view.client.amend.mockRejectedValueOnce(Object.assign(new Error('unavailable'), { status: 503 }));
    view.grid().querySelector('button').click(); await settle();
    change();
    const commit = jest.fn();
    await expect(view.controller.requestLeave(commit)).resolves.toBe(false);
    expect(commit).not.toHaveBeenCalled();
    expect(view.grid().querySelector('.ncsc-live-panel')).not.toBeNull();
    view.client.amend.mockImplementation(async (id, packet) => {
        view.setList([submitted, amended]);
        return { schemaVersion: 1, action: 'amend', supersedesAssessmentId: id, assessment: { ...amended, assessmentId: packet.assessmentId } };
    });
    await expect(view.controller.requestLeave(commit)).resolves.toBe(true);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(view.client.amend).toHaveBeenCalledTimes(2);
});

test('refreshing or choosing another assessment saves the open panel first', async () => {
    const view = await mount([submitted], { liveAssessmentAvailable: true });
    const refresh = () => view.root.querySelectorAll('button').find(button => button.textContent === 'Refresh');
    expect(refresh()).toBeTruthy();
    const question = metadata.questions.find(row => metadata.controls.find(control => control.id === row.controlId).domainId === metadata.domains[0].id);
    const before = responses.find(row => row.itemId === question.id).optionId;
    const next = question.responseOptionIds.find(option => option !== before && option !== 'not_applicable');
    view.grid().querySelector('button').click(); await settle();
    const panel = view.grid().querySelector('.ncsc-live-panel');
    const input = panel.querySelectorAll('input').find(row => row.name.endsWith('-' + question.id) && row.value === next);
    input.checked = true;
    for (const listener of input.events.change) listener();
    view.client.amend.mockRejectedValueOnce(Object.assign(new Error('unavailable'), { status: 503 }));
    const lists = view.client.list.mock.calls.length;
    refresh().click(); await settle(); await settle();
    expect(view.client.amend).toHaveBeenCalledTimes(1);
    expect(view.client.list.mock.calls.length).toBe(lists);
    expect(view.grid().querySelector('.ncsc-live-panel')).not.toBeNull();
});

test('choosing another category after a change opens it on the newer assessment', async () => {
    const view = await mount([submitted], { liveAssessmentAvailable: true });
    const question = metadata.questions.find(row => metadata.controls.find(control => control.id === row.controlId).domainId === metadata.domains[0].id);
    const before = responses.find(row => row.itemId === question.id).optionId;
    const next = question.responseOptionIds.find(option => option !== before && option !== 'not_applicable');
    const amended = sealed('amended', responses.map(row => row.itemId === question.id ? { ...row, optionId: next } : row));
    view.client.amend.mockImplementation(async (id, packet) => {
        view.setList([submitted, amended]);
        return { schemaVersion: 1, action: 'amend', supersedesAssessmentId: id, assessment: { ...amended, assessmentId: packet.assessmentId } };
    });
    view.grid().querySelector('button').click(); await settle();
    const panel = view.grid().querySelector('.ncsc-live-panel');
    const input = panel.querySelectorAll('input').find(row => row.name.endsWith('-' + question.id) && row.value === next);
    input.checked = true;
    for (const listener of input.events.change) listener();
    view.grid().querySelectorAll('button').find(button => button.dataset.domainId === metadata.domains[1].id).click();
    for (let i = 0; i < 5; i++) await settle();
    expect(view.client.amend).toHaveBeenCalledTimes(1);
    expect(view.client.read).toHaveBeenLastCalledWith('amended', expect.anything());
    const opened = view.grid().querySelector('.ncsc-live-panel');
    expect(opened).not.toBeNull();
    expect(opened.querySelector('h3').textContent).toBe(metadata.domains[1].title);
});

test('a saved change offers related NIST outcomes beside the newer assessment only', async () => {
    const relatedOutcomes = jest.fn(async container => { container.append(container.ownerDocument.createElement('section')); });
    const view = await mount([submitted], { liveAssessmentAvailable: true, relatedOutcomes });
    expect(view.root.querySelector('.picture-live-related')).toBeNull();
    const question = metadata.questions.find(row => metadata.controls.find(control => control.id === row.controlId).domainId === metadata.domains[0].id);
    const before = responses.find(row => row.itemId === question.id).optionId;
    const next = question.responseOptionIds.find(option => option !== before && option !== 'not_applicable');
    const amended = sealed('amended', responses.map(row => row.itemId === question.id ? { ...row, optionId: next } : row));
    view.client.amend.mockImplementation(async (id, packet) => {
        view.setList([submitted, amended]);
        return { schemaVersion: 1, action: 'amend', supersedesAssessmentId: id, assessment: { ...amended, assessmentId: packet.assessmentId } };
    });
    view.grid().querySelector('button').click(); await settle();
    const panel = view.grid().querySelector('.ncsc-live-panel');
    const input = panel.querySelectorAll('input').find(row => row.name.endsWith('-' + question.id) && row.value === next);
    input.checked = true;
    for (const listener of input.events.change) listener();
    panel.querySelectorAll('button').find(button => button.textContent === 'Close').click();
    await settle(); await settle(); await settle();
    expect(relatedOutcomes).toHaveBeenCalledTimes(1);
    const [container, source, later, stillShown] = relatedOutcomes.mock.calls[0];
    expect([source.assessmentId, later.assessmentId]).toEqual(['submitted', 'amended']);
    const children = view.root.children;
    const grid = children.findIndex(child => child.classList.contains('picture-live-grid'));
    expect(children[grid + 1].children[0]).toBe(container);
    expect(container.children).toHaveLength(1);
    expect(stillShown()).toBe(true);
    view.controller.destroy();
    expect(stillShown()).toBe(false);
});

test('closing without a change offers no related outcomes', async () => {
    const relatedOutcomes = jest.fn();
    const { grid } = await mount([submitted], { liveAssessmentAvailable: true, relatedOutcomes });
    grid().querySelector('button').click(); await settle();
    grid().querySelector('.ncsc-live-panel').querySelectorAll('button').find(button => button.textContent === 'Close').click();
    await settle();
    expect(relatedOutcomes).not.toHaveBeenCalled();
});
