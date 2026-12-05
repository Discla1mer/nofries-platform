'use strict';

// #1041: the Overview offers "Download report" only when the host supplies
// downloadReport, and reports the outcome without opening anything.
const { createDom } = require('./fixtures/dashboardDom');
const { liveOverviewFixture } = require('./fixtures/liveOverview');
const picture = require('../api/shared/protectedAssets/organisationPicture');

const { metadata, organisationId, submitted } = liveOverviewFixture();
const settle = () => new Promise(resolve => setImmediate(resolve));

// The status line follows the button inside the same summary.
const statusText = button => button.parentElement.querySelector('[role="status"]').textContent;

async function mount(opts = {}) {
    const { root } = createDom();
    const client = { list: jest.fn(async () => ({ assessments: [submitted], nextAfterAssessmentId: null })),
        read: jest.fn(async () => ({ assessment: submitted })) };
    picture.mount(root, { metadata, organisationId, client, ...opts });
    await settle();
    const find = () => Array.from(root.querySelectorAll('button')).find(item => item.textContent === 'Download report');
    return { root, find };
}

test('without the host option there is no download button', async () => {
    const { find } = await mount();
    expect(find()).toBeUndefined();
});

test('the button asks the host for the shown assessment and reports success', async () => {
    const downloadReport = jest.fn(async () => true);
    const { find } = await mount({ downloadReport });
    const button = find();
    expect(button).toBeDefined();
    button.click(); await settle();
    expect(downloadReport).toHaveBeenCalledWith(submitted.assessmentId);
    expect(button.disabled).toBe(false);
    expect(statusText(button)).toBe('Report downloaded. It is a self-assessment that No Fries has not reviewed.');
});

test.each([[async () => false], [async () => { throw new Error('offline'); }]])('a failed download says so', async impl => {
    const { find } = await mount({ downloadReport: jest.fn(impl) });
    const button = find(); button.click(); await settle();
    expect(statusText(button)).toBe('The report could not be downloaded. Try again in a moment.');
});
