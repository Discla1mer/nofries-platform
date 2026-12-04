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
    expect(root.textContent).not.toMatch(/Last changed|Add to plan|We can fix this for you/);
    expect(root.querySelectorAll('fieldset').every(fieldset => fieldset.disabled)).toBe(true);
    controller.destroy(); expect(root.children).toHaveLength(0);
});
