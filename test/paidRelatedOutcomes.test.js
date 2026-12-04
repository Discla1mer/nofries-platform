'use strict';
const { mount } = require('../api/shared/protectedAssets/paidRelatedOutcomes');
const results = require('../api/shared/protectedAssets/paidResults');
const { fixture } = require('./fixtures/paidResults');
const { createDom } = require('./fixtures/dashboardDom');
const { NCSC_V2_CONTEXT } = require('../api/shared/assessmentEngine/ncscProfileSet');

function setup() {
    const { root, document } = createDom(), { record, publication } = fixture(false);
    const source = { assessmentId: 'before', status: 'submitted', profileRef: NCSC_V2_CONTEXT.profileRef,
        submission: { evaluation: { provenance: { organisationId: 'fictional' } } },
        responses: [{ itemId: 'changed', optionId: 'no' }, { itemId: 'unchanged', optionId: 'yes' }] };
    const assessment = { ...source, assessmentId: 'after', responses: [{ itemId: 'changed', optionId: 'yes' }, source.responses[1]] };
    const receipt = { schemaVersion: 1, action: 'amend', supersedesAssessmentId: 'before', assessment };
    const [first, second, third] = publication.questions;
    const link = (ncscItemId, itemId, relationship = 'related') => ({ ncscItemId, itemId, relationship });
    const page = { schemaVersion: 1, current: record.assessment, ncscLinks: { ncscProfileRef: source.profileRef,
        links: [link('changed', first.id), link('changed', first.id), link('unchanged', second.id), link('changed', third.id, 'no_match')] } };
    const host = { live: jest.fn(() => true), request: jest.fn().mockResolvedValue(page) };
    return { root, document, page, host, first, options: { organisationId: 'fictional', publication, source, receipt, host,
        session: { liveAssessmentAvailable: true }, results } };
}

test('only a distinct outcome linked to a changed answer opens, using one paid read', async () => {
    const { root, document, host, options, first } = setup();
    await mount(root, options);
    const button = root.querySelector('button');
    expect(button.textContent).toBe('This also relates to 1 NIST outcome');
    button.click();
    expect(document.activeElement).toBe(root.querySelector('h4'));
    expect(root.querySelectorAll('li')).toHaveLength(1);
    expect(root.querySelector('li').textContent).toContain(first.controlId);
    expect(host.request.mock.calls).toEqual([['/assessments?view=current']]);
});

test.each(['flag', 'entitlement', 'organisation', 'source'])('%s mismatch makes no paid request', async reason => {
    const { root, options, host } = setup();
    if (reason === 'flag') options.session.liveAssessmentAvailable = 'true';
    if (reason === 'entitlement') host.live.mockReturnValue(false);
    if (reason === 'organisation') options.organisationId = 'other';
    if (reason === 'source') options.receipt.supersedesAssessmentId = 'older';
    expect(await mount(root, options)).toBeNull();
    expect(root.children).toHaveLength(0);
    expect(host.request).not.toHaveBeenCalled();
});

test('entitlement lost during the read prevents later disclosure', async () => {
    const { root, options, host, page } = setup();
    let resolve;
    host.request.mockReturnValue(new Promise(done => { resolve = done; }));
    const pending = mount(root, options);
    host.live.mockReturnValue(false);
    resolve(page);
    expect(await pending).toBeNull();
    expect(root.children).toHaveLength(0);
});
