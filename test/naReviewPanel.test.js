'use strict';

// #1008 step 3: the Not applicable review panel on Overview, its client calls
// and its wiring. The routes themselves are covered in liveAssessmentHttp.test.js.
const { mount } = require('../api/shared/protectedAssets/naReviewPanel');
const { createClient } = require('../api/shared/protectedAssets/ncscAssessmentClient');
const { createNcscQuestionnaireMetadata } = require('../api/shared/ncscQuestionnaireMetadata');
const { createDom } = require('./fixtures/dashboardDom');
const { liveOverviewFixture } = require('./fixtures/liveOverview');
const picture = require('../api/shared/protectedAssets/organisationPicture');
const { protectedDashboardApplication } = require('../api/shared/protectedDashboardApplication');

const settle = () => new Promise(resolve => setImmediate(resolve));
const metadata = { questions: [{ id: 'q-backups', prompt: 'Do you test backups?' },
    { id: 'NF-NCSC-MCSS-PA-01-Q1', prompt: 'Raw prompt', smallBusiness: { question: 'Do you install updates quickly?' } }] };
const AT = '2026-12-05T01:00:00.000Z';
const items = () => [
    { itemId: 'q-backups', rationale: { text: 'We keep no data on site.' }, approvable: true, review: null },
    { itemId: 'NF-NCSC-MCSS-PA-01-Q1', rationale: { text: 'Our supplier patches for us.' }, approvable: false, review: null }];

function setup(overrides = {}) {
    const { root, document } = createDom();
    const client = { applicability: jest.fn(async () => ({ schemaVersion: 1, assessmentId: 'a-1', items: items() })),
        decideApplicability: jest.fn() };
    const options = { session: { naReviewAvailable: true }, client, metadata, assessmentId: 'a-1', editable: true,
        isCurrent: () => true, ...overrides };
    return { root, document, client, options };
}
const rows = root => root.querySelectorAll('li');
const button = (row, name) => row.querySelectorAll('button').find(el => el.textContent === name);

test.each([undefined, false, 'true'])('flag %p renders nothing and makes no request', flag => {
    const { root, client, options } = setup();
    root.textContent = 'Overview';
    expect(mount(root, { ...options, session: { naReviewAvailable: flag } })).toBeNull();
    expect(root.textContent).toBe('Overview');
    expect(client.applicability).not.toHaveBeenCalled();
});

test('lists each answer with its question, reason and review state', async () => {
    const { root, client, options } = setup();
    client.applicability.mockResolvedValueOnce({ schemaVersion: 1, assessmentId: 'a-1', items: [
        { ...items()[0], review: { decision: 'approved', decidedAt: AT, decidedByYou: true } },
        { ...items()[1], review: { decision: 'rejected', decidedAt: AT, decidedByYou: false } }] });
    mount(root, options);
    await settle();
    expect(client.applicability).toHaveBeenCalledWith('a-1');
    const [first, second] = rows(root);
    expect(root.querySelector('h3').textContent).toBe('Not applicable answers');
    expect(first.textContent).toContain('Do you test backups?');
    expect(first.textContent).toContain('Reason given: We keep no data on site.');
    expect(first.querySelector('.na-review-state').textContent).toBe('Confirmed by you on 5 December 2026');
    expect(second.textContent).toContain('Do you install updates quickly?');
    expect(second.querySelector('.na-review-state').textContent).toBe('Needs an answer, marked by a colleague on 5 December 2026');
    expect(button(first, 'Confirm').getAttribute('aria-pressed')).toBe('true');
    expect(button(second, 'Needs an answer').getAttribute('aria-pressed')).toBe('true');
});

test('a read-only user sees states but no buttons', async () => {
    const { root, options } = setup({ editable: false });
    mount(root, options);
    await settle();
    expect(root.querySelectorAll('button').filter(el => !el.hidden)).toHaveLength(0);
    expect(rows(root)[0].querySelector('.na-review-state').textContent).toBe('Not reviewed');
    expect(root.textContent).toContain('An editor or admin in your organisation can review them.');
});

test('a critical question offers only Needs an answer, with the reason why', async () => {
    const { root, options } = setup();
    mount(root, options);
    await settle();
    const critical = rows(root)[1];
    expect(button(critical, 'Confirm')).toBeUndefined();
    expect(button(critical, 'Needs an answer')).toBeDefined();
    expect(critical.textContent).toContain('This is one of the five critical questions, so it cannot be confirmed as not applicable.');
    expect(critical.querySelector('[role="group"]').getAttribute('aria-labelledby')).toBe(critical.querySelector('h4').id);
    expect(button(rows(root)[0], 'Confirm')).toBeDefined();
});

test('confirming saves the decision and shows the new state', async () => {
    const { root, client, options } = setup();
    client.decideApplicability.mockResolvedValue({ schemaVersion: 1, action: 'applicability', assessmentId: 'a-1',
        itemId: 'q-backups', decision: 'approved', decidedAt: AT });
    mount(root, options);
    await settle();
    const row = rows(root)[0];
    button(row, 'Confirm').click();
    expect(row.querySelector('.na-review-state').textContent).toBe('Saving…');
    await settle();
    expect(client.decideApplicability).toHaveBeenCalledWith('a-1', { itemId: 'q-backups', decision: 'approved' });
    expect(row.querySelector('.na-review-state').textContent).toBe('Confirmed by you on 5 December 2026');
    expect(button(row, 'Confirm').getAttribute('aria-pressed')).toBe('true');
    expect(button(row, 'Needs an answer').getAttribute('aria-pressed')).toBe('false');
});

test.each([
    [{ code: 'ncsc_quota_exceeded', statusCode: 409 }, 'reached today\'s limit for reviews', false],
    [{ code: 'ncsc_state_conflict', statusCode: 409 }, 'changed since the list was loaded', true],
    [{ code: 'ncsc_unavailable', statusCode: 503, ambiguous: true }, 'could not tell whether your choice was saved', true],
    [Error('network'), 'Check your connection and try again.', false]
])('a failed decision %p explains itself inline and keeps the earlier state', async (failure, text, offerReload) => {
    const { root, client, options } = setup();
    client.decideApplicability.mockRejectedValue(failure);
    mount(root, options);
    await settle();
    const row = rows(root)[0];
    button(row, 'Needs an answer').click();
    await settle();
    const message = row.querySelector('.na-review-error');
    expect(message.getAttribute('role')).toBe('alert');
    expect(message.textContent).toContain(text);
    expect(row.querySelector('.na-review-state').textContent).toBe('Not reviewed');
    expect(root.querySelectorAll('button').find(el => el.textContent === 'Reload the list').hidden).toBe(!offerReload);
});

test('a failed list read can be retried; an empty list shows nothing', async () => {
    const { root, client, options } = setup();
    client.applicability.mockRejectedValueOnce(Error('down')).mockResolvedValueOnce({ schemaVersion: 1, assessmentId: 'a-1', items: [] });
    mount(root, options);
    await settle();
    expect(root.querySelector('[role="status"]').textContent).toBe('Not applicable answers could not be loaded.');
    root.querySelectorAll('button').find(el => el.textContent === 'Reload the list').click();
    await settle();
    expect(root.children).toHaveLength(0);
});

test('a response after the context changes removes the panel', async () => {
    let current = true, resolve;
    const { root, client, options } = setup({ isCurrent: () => current });
    client.applicability.mockReturnValue(new Promise(done => { resolve = done; }));
    mount(root, options);
    current = false;
    resolve({ schemaVersion: 1, assessmentId: 'a-1', items: items() });
    await settle();
    expect(root.children).toHaveLength(0);
});

describe('client', () => {
    const real = createNcscQuestionnaireMetadata();
    function clientReturning(body, status = 200) {
        const calls = [];
        const client = createClient({ metadata: real, fetch: async (url, init) => {
            calls.push({ url, init });
            return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
        } });
        return { client, calls };
    }
    test('reads and decides on the applicability route', async () => {
        const list = clientReturning({ schemaVersion: 1, assessmentId: 'a-1', items: items() });
        expect((await list.client.applicability('a-1')).items).toHaveLength(2);
        expect(list.calls[0]).toMatchObject({ url: '/api/dashboard/ncsc/assessments/a-1/applicability', init: { method: 'GET' } });
        const decided = clientReturning({ schemaVersion: 1, action: 'applicability', assessmentId: 'a-1', itemId: 'q-backups', decision: 'rejected', decidedAt: AT });
        expect((await decided.client.decideApplicability('a-1', { itemId: 'q-backups', decision: 'rejected' })).decidedAt).toBe(AT);
        expect(decided.calls[0].init.method).toBe('POST');
        expect(JSON.parse(decided.calls[0].init.body)).toEqual({ schemaVersion: 1, itemId: 'q-backups', decision: 'rejected' });
    });
    test('refuses bad input and invalid responses, and reports the quota code', async () => {
        const { client } = clientReturning({});
        await expect(client.decideApplicability('a-1', { itemId: 'q', decision: 'maybe' })).rejects.toMatchObject({ code: 'ncsc_input_invalid' });
        const approvedCritical = { schemaVersion: 1, assessmentId: 'a-1', items: [{ ...items()[1], review: { decision: 'approved', decidedAt: AT, decidedByYou: true } }] };
        for (const body of [approvedCritical, { schemaVersion: 1, assessmentId: 'other', items: [] }, { schemaVersion: 1, assessmentId: 'a-1', items: [], extra: 1 }]) {
            await expect(clientReturning(body).client.applicability('a-1')).rejects.toMatchObject({ code: 'ncsc_unavailable' });
        }
        await expect(clientReturning({ code: 'ncsc_quota_exceeded' }, 409).client.decideApplicability('a-1', { itemId: 'q', decision: 'approved' }))
            .rejects.toMatchObject({ code: 'ncsc_quota_exceeded' });
    });
});

describe('Overview wiring', () => {
    const live = liveOverviewFixture();
    async function overview(opts) {
        const { root } = createDom();
        const client = { list: jest.fn(async () => ({ assessments: [live.submitted], nextAfterAssessmentId: null })),
            read: jest.fn(async () => ({ assessment: live.submitted })),
            applicability: jest.fn(async () => ({ schemaVersion: 1, assessmentId: live.submitted.assessmentId,
                items: [{ itemId: live.metadata.questions[0].id, rationale: { text: 'Not used here.' }, approvable: true, review: null }] })),
            decideApplicability: jest.fn() };
        picture.mount(root, { metadata: live.metadata, organisationId: live.organisationId, client, ...opts });
        await settle(); await settle();
        return { root, client };
    }
    test('the bundle loads the panel before the picture', () => {
        const source = protectedDashboardApplication(), at = name => source.indexOf('root.' + name + ' = factory');
        expect(at('NoFriesNaReview')).toBeGreaterThan(-1);
        expect(at('NoFriesOrganisationPicture')).toBeGreaterThan(at('NoFriesNaReview'));
    });
    test('without the session flag Overview makes no applicability request', async () => {
        const { root, client } = await overview({});
        expect(client.applicability).not.toHaveBeenCalled();
        expect(root.querySelector('.na-review')).toBeNull();
    });
    test('with it, the submitted result shows the review, with buttons only when editable', async () => {
        const editable = await overview({ naReview: { editable: true, current: () => true } });
        expect(editable.client.applicability).toHaveBeenCalledWith(live.submitted.assessmentId);
        expect(editable.root.querySelector('.na-review').textContent).toContain('Reason given: Not used here.');
        expect(editable.root.querySelector('.na-review').querySelectorAll('button').some(el => el.textContent === 'Confirm')).toBe(true);
        const readOnly = await overview({ naReview: { editable: false, current: () => true } });
        expect(readOnly.root.querySelector('.na-review').querySelectorAll('button').some(el => el.textContent === 'Confirm')).toBe(false);
    });
});
