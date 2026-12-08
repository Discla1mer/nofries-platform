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

test('an area with an unresolved answer labels it separately from open gaps', async () => {
    const rows = responses.map((row, index) => ({ ...row, optionId: index === 0 ? 'unknown' :
        metadata.questions[index].responseOptionIds.includes('yes') ? 'yes' : 'mfa_key' }));
    const { grid } = await mount([sealed('one-unknown', rows)], { liveAssessmentAvailable: true });
    expect(grid().querySelectorAll('.picture-gap-count').map(label => label.textContent)).toContain('1 to confirm');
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

describe('#948 extras: answer age, Still true and the score trend', () => {
    const OLD = '2024-01-01T00:00:00.000Z', RECENT = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const domainItems = domainId => metadata.questions.filter(row => metadata.controls.find(control => control.id === row.controlId).domainId === domainId).map(row => row.id);
    function liveBy(ages, points) {
        return jest.fn(async ({ view }) => view === 'current' ? { schemaVersion: 1, current: submitted, draft: null, answeredAt: ages() }
            : view === 'trend' ? { schemaVersion: 1, points } : { schemaVersion: 1, changes: [], more: false });
    }
    const allAt = at => Object.fromEntries(responses.map(row => [row.itemId, at]));

    test('the header draws the daily trend, and only categories with an answer older than a year say to check it', async () => {
        const stale = new Set(domainItems(metadata.domains[0].id).slice(0, 1));
        const ages = () => Object.fromEntries(responses.map(row => [row.itemId, stale.has(row.itemId) ? OLD : RECENT]));
        const view = await mount([submitted], { liveAssessmentAvailable: true });
        view.client.live = liveBy(ages, [{ assessmentId: 'a0', at: '2026-12-01T00:00:00.000Z', lower: 40, upper: 50 },
            { assessmentId: 'submitted', at: '2026-12-02T00:00:00.000Z', lower: 52.5, upper: 60 }]);
        view.controller.destroy();
        const fresh = picture.mount(view.root, { metadata, organisationId, client: view.client, liveAssessmentAvailable: true });
        for (let i = 0; i < 4; i++) await settle();
        const spark = view.root.querySelectorAll('svg').find(svg => (svg.getAttribute('aria-label') || '').startsWith('Score over time'));
        expect(spark.getAttribute('aria-label')).toBe('Score over time, 40% to 52.5%');
        const cards = view.grid().querySelectorAll('article');
        expect(cards[0].querySelector('.picture-stale').textContent).toBe('Check this still holds');
        expect(cards.slice(1).every(card => card.querySelector('.picture-stale') === null)).toBe(true);
        fresh.destroy();
    });

    test('no trend line from fewer than two points, and nothing extra without the live client', async () => {
        const view = await mount([submitted], { liveAssessmentAvailable: true });
        view.client.live = liveBy(() => allAt(OLD), [{ assessmentId: 'submitted', at: '2026-12-02T00:00:00.000Z', lower: 52.5, upper: 60 }]);
        view.controller.destroy();
        const fresh = picture.mount(view.root, { metadata, organisationId, client: view.client, liveAssessmentAvailable: true });
        for (let i = 0; i < 4; i++) await settle();
        expect(view.root.querySelectorAll('svg').some(svg => (svg.getAttribute('aria-label') || '').startsWith('Score over time'))).toBe(false);
        fresh.destroy();
        const plain = await mount([submitted], { liveAssessmentAvailable: true }, false);
        expect(plain.root.querySelector('.picture-stale')).toBeNull();
    });

    test('a failed extras read is tried again on Refresh, which also picks up newer answer dates', async () => {
        let ages = allAt(OLD), fail = true;
        const view = await mount([submitted], { liveAssessmentAvailable: true });
        const base = liveBy(() => ages, []);
        view.client.live = jest.fn(async selector => { if (selector.view === 'current' && fail) throw { statusCode: 503 }; return base(selector); });
        view.controller.destroy();
        const fresh = picture.mount(view.root, { metadata, organisationId, client: view.client, liveAssessmentAvailable: true });
        for (let i = 0; i < 4; i++) await settle();
        expect(view.grid().querySelector('.picture-stale')).toBeNull();
        fail = false;
        view.root.querySelectorAll('button').find(button => button.textContent === 'Refresh').click();
        for (let i = 0; i < 6; i++) await settle();
        expect(view.grid().querySelectorAll('article')[0].querySelector('.picture-stale')).not.toBeNull();
        ages = allAt(RECENT);
        view.root.querySelectorAll('button').find(button => button.textContent === 'Refresh').click();
        for (let i = 0; i < 6; i++) await settle();
        expect(view.grid().querySelector('.picture-stale')).toBeNull();
        fresh.destroy();
    });

    test('a confirmation refused for newer answers or the daily limit is told apart from a failure', async () => {
        const view = await mount([submitted], { liveAssessmentAvailable: true });
        const base = liveBy(() => allAt(OLD), []);
        view.client.live = jest.fn(base);
        const refusals = [{ code: 'ncsc_state_conflict', statusCode: 409 }, { code: 'ncsc_quota_exceeded', statusCode: 409 }, { code: 'ncsc_unavailable', statusCode: 503 }];
        view.client.confirm = jest.fn(async () => { throw refusals.shift(); });
        view.controller.destroy();
        const fresh = picture.mount(view.root, { metadata, organisationId, client: view.client, liveAssessmentAvailable: true });
        for (let i = 0; i < 4; i++) await settle();
        view.grid().querySelector('button').click(); await settle();
        const panel = view.grid().querySelector('.ncsc-live-panel');
        const still = () => panel.querySelectorAll('button').find(button => button.textContent === 'Still true');
        still().click(); for (let i = 0; i < 6; i++) await settle();
        expect(panel.textContent).toContain('These answers have changed. Check them and try again.');
        still().click(); for (let i = 0; i < 6; i++) await settle();
        expect(panel.textContent).toContain('Daily confirmation limit reached. Try again tomorrow.');
        still().click(); for (let i = 0; i < 6; i++) await settle();
        expect(panel.textContent).toContain('Could not confirm. Try again.');
        fresh.destroy();
    });

    test('a saved confirmation is reported as saved even when re-reading the dates fails', async () => {
        let reads = 0;
        const view = await mount([submitted], { liveAssessmentAvailable: true });
        const base = liveBy(() => allAt(OLD), []);
        view.client.live = jest.fn(async selector => { if (selector.view === 'current' && ++reads > 1) throw { statusCode: 503 }; return base(selector); });
        view.client.confirm = jest.fn(async (id, { itemIds }) => ({ schemaVersion: 1, action: 'confirm', assessmentId: id, confirmedAt: RECENT, itemIds }));
        view.controller.destroy();
        const fresh = picture.mount(view.root, { metadata, organisationId, client: view.client, liveAssessmentAvailable: true });
        for (let i = 0; i < 4; i++) await settle();
        view.grid().querySelector('button').click(); await settle();
        const panel = view.grid().querySelector('.ncsc-live-panel');
        panel.querySelectorAll('button').find(button => button.textContent === 'Still true').click();
        for (let i = 0; i < 4; i++) await settle();
        expect(view.client.confirm).toHaveBeenCalledTimes(1);
        expect(panel.textContent).toContain('Confirmed as still true.');
        fresh.destroy();
    });

    test('Still true confirms the category, shows each answer date and clears the check', async () => {
        const first = domainItems(metadata.domains[0].id);
        let ages = allAt(OLD);
        const view = await mount([submitted], { liveAssessmentAvailable: true });
        view.client.live = liveBy(() => ages, []);
        view.client.confirm = jest.fn(async (id, { itemIds }) => {
            ages = { ...ages, ...Object.fromEntries(itemIds.map(itemId => [itemId, RECENT])) };
            return { schemaVersion: 1, action: 'confirm', assessmentId: id, confirmedAt: RECENT, itemIds };
        });
        view.controller.destroy();
        const fresh = picture.mount(view.root, { metadata, organisationId, client: view.client, liveAssessmentAvailable: true });
        for (let i = 0; i < 4; i++) await settle();
        expect(view.grid().querySelectorAll('article')[0].querySelector('.picture-stale')).not.toBeNull();
        view.grid().querySelector('button').click(); await settle();
        const panel = view.grid().querySelector('.ncsc-live-panel');
        expect(panel.querySelectorAll('p').some(p => p.textContent.startsWith('Last changed 1 Jan 2024'))).toBe(true);
        panel.querySelectorAll('button').find(button => button.textContent === 'Still true').click();
        for (let i = 0; i < 4; i++) await settle();
        expect(view.client.confirm).toHaveBeenCalledWith('submitted', { itemIds: first });
        expect(panel.textContent).toContain('Confirmed as still true.');
        expect(view.grid().querySelectorAll('article')[0].querySelector('.picture-stale')).toBeNull();
        fresh.destroy();
    });
});
