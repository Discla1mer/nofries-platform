'use strict';

const panel = require('../api/shared/protectedAssets/liveCategoryPanel');
const { createDom } = require('./fixtures/dashboardDom');
const { buildFixtures } = require('../scripts/build-ncsc-questionnaire-preview');
const { allResponses } = require('./fixtures/ncscAssessmentFixture');
const { metadata, tenants } = buildFixtures(allResponses('no'));
const { assessments, model } = tenants[0], assessment = assessments.find(row => row.status === 'submitted');
const selection = { assessmentId: assessment.assessmentId, revision: assessment.revision, domainId: metadata.domains[0].id };
const options = { metadata, assessment, selection, organisationId: model.context.organisationId, isCurrent: () => true };
test.each([false, undefined, 'true'])('gate %p preserves existing content', liveAssessmentAvailable => {
    const { root } = createDom(); root.textContent = 'Overview';
    expect(panel.mount(root, { ...options, session: { liveAssessmentAvailable } })).toBeNull();
    expect(root.textContent).toBe('Overview');
});
test('a bound selection shows the category and only authorised attribution and actions', () => {
    const { root } = createDom();
    const input = { ...options, session: { liveAssessmentAvailable: true } };
    for (const override of [{ organisationId: 'other' }, { selection: { ...selection, revision: 77 } }]) {
        expect(panel.mount(root, { ...input, ...override })).toBeNull();
    }
    const controller = panel.mount(root, input);
    expect(root.textContent).toContain('Why it matters');
    expect(root.textContent).toContain('How to fix');
    expect(root.textContent).not.toMatch(/Last changed|Plan this|We can fix this for you/);
    expect(root.querySelectorAll('fieldset').every(fieldset => fieldset.disabled)).toBe(true);
    controller.destroy(); expect(root.children).toHaveLength(0);
});

test.each([true, false])('discard is possible only for a confirmed quota rejection: %p', async quota => {
    const { root, document } = createDom();
    document.defaultView.crypto = { randomUUID: () => 'test-identifier' };
    const onClose = jest.fn(), amend = jest.fn().mockRejectedValue(quota ? { code: 'ncsc_quota_exceeded', statusCode: 409 } : Error('unconfirmed'));
    const controller = panel.mount(root, { ...options, session: { liveAssessmentAvailable: true }, onClose,
        client: { amend, live: jest.fn() } });
    const button = name => root.querySelectorAll('button').find(el => el.textContent === name);
    button('Mark as fixed').click();
    expect(await controller.requestClose()).toBe(false);
    const discard = button('Discard changes and close');
    expect(discard.hidden).toBe(!quota);
    discard.click();
    expect(onClose).toHaveBeenCalledTimes(quota ? 1 : 0);
    expect(amend).toHaveBeenCalledTimes(1);
    expect(root.children.length === 0).toBe(quota);
    controller.destroy();
});

test('#948 extras: Still true names the assessment the panel shows after an autosave', async () => {
    const { liveOverviewFixture } = require('./fixtures/liveOverview');
    const live = liveOverviewFixture();
    jest.useFakeTimers();
    try {
        const { root, document } = createDom();
        let sequence = 0; document.defaultView.crypto = { randomUUID: () => 'next-' + ++sequence };
        const amend = jest.fn(async (id, packet) => {
            const next = live.sealed(packet.assessmentId, live.responses.map(row => packet.responses.find(edit => edit.itemId === row.itemId) || row));
            return { schemaVersion: 1, action: 'amend', supersedesAssessmentId: id, assessment: next };
        });
        const stillTrue = jest.fn(async () => true);
        const base = live.submitted;
        const controller = panel.mount(root, { metadata: live.metadata, organisationId: live.organisationId, assessment: base,
            selection: { assessmentId: base.assessmentId, revision: base.revision, domainId: live.metadata.domains[0].id },
            isCurrent: () => true, session: { liveAssessmentAvailable: true }, stillTrue, client: { amend, live: jest.fn() } });
        const button = name => root.querySelectorAll('button').find(el => el.textContent === name);
        button('Mark as fixed').click();
        await jest.advanceTimersByTimeAsync(3000);
        expect(amend).toHaveBeenCalledTimes(1);
        expect(button('Still true').disabled).toBe(false);
        button('Still true').click(); await jest.advanceTimersByTimeAsync(0);
        expect(stillTrue).toHaveBeenCalledWith(expect.any(Array), amend.mock.calls[0][1].assessmentId);
        expect(root.textContent).toContain('Confirmed as still true.');
        controller.destroy();
    } finally { jest.useRealTimers(); }
});

test('#948 extras: after a Still true conflict the panel shows the newer answers; the daily limit says so', async () => {
    const { liveOverviewFixture } = require('./fixtures/liveOverview');
    const live = liveOverviewFixture();
    const { root } = createDom();
    const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
    const base = live.submitted, domainId = live.metadata.domains[0].id;
    const controlIds = new Set(live.metadata.controls.filter(row => row.domainId === domainId).map(row => row.id));
    const firstId = live.metadata.questions.find(question => controlIds.has(question.controlId)).id;
    const before = base.responses.find(row => row.itemId === firstId).optionId;
    const changedTo = live.metadata.questions.find(question => question.id === firstId).responseOptionIds.find(option => option !== before && option !== 'not_applicable');
    const newer = live.sealed('newer-head', live.responses.map(row => row.itemId === firstId ? { ...row, optionId: changedTo } : row));
    const outcomes = ['conflict', 'limit', true];
    const stillTrue = jest.fn(async () => outcomes.shift());
    const liveRead = jest.fn(async () => ({ schemaVersion: 1, current: newer, draft: null, answeredAt: null }));
    const controller = panel.mount(root, { metadata: live.metadata, organisationId: live.organisationId, assessment: base,
        selection: { assessmentId: base.assessmentId, revision: base.revision, domainId },
        isCurrent: () => true, session: { liveAssessmentAvailable: true }, stillTrue, client: { amend: jest.fn(), live: liveRead } });
    const still = () => root.querySelectorAll('button').find(el => el.textContent === 'Still true');
    const checked = () => root.querySelectorAll('input').filter(input => input.type === 'radio' && input.checked).map(input => input.value)[0];
    expect(checked()).toBe(before);
    still().click(); await flush();
    expect(liveRead).toHaveBeenCalledWith({ view: 'current' });
    expect(root.textContent).toContain('These answers have changed. Check them and try again.');
    expect(checked()).toBe(changedTo);
    expect(still().disabled).toBe(false);
    still().click(); await flush();
    expect(stillTrue.mock.calls[1][1]).toBe('newer-head');
    expect(root.textContent).toContain('Daily confirmation limit reached. Try again tomorrow.');
    still().click(); await flush();
    expect(root.textContent).toContain('Confirmed as still true.');
    controller.destroy();
});
