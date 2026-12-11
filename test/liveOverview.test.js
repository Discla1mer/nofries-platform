'use strict';

const { createDom } = require('./fixtures/dashboardDom');
const { serialise } = require('./fixtures/overviewParity');
const { liveOverviewFixture } = require('./fixtures/liveOverview');
const picture = require('../api/shared/protectedAssets/organisationPicture');
const questionnaire = require('../api/shared/protectedAssets/ncscQuestionnaire');

const { metadata, organisationId, draft, submitted } = liveOverviewFixture();
async function mount(pages, opts = {}) {
    const { root } = createDom();
    let pageIndex = 0;
    const client = {
        list: jest.fn(async () => ({ assessments: pages[pageIndex++], nextAfterAssessmentId:
            pageIndex < pages.length ? pages[pageIndex - 1].at(-1).assessmentId : null })),
        read: jest.fn(async id => ({ assessment: pages.flat().find(row => row.assessmentId === id) }))
    };
    const controller = picture.mount(root, { metadata, organisationId, client, ...opts });
    await new Promise(resolve => setImmediate(resolve));
    return { root, client, controller, grid: root.querySelector('.picture-live-grid') };
}

test.each([false, undefined, 'true', 1])('non-boolean or absent capability (%p) preserves Overview DOM and reads', async value => {
    const base = await mount([[submitted]]);
    const candidate = await mount([[submitted]], { liveAssessmentAvailable: value });
    const normal = root => JSON.stringify(serialise(root)).replace(/picture-assessment-\d+/g, 'picture-assessment-N');
    expect(normal(candidate.root)).toEqual(normal(base.root));
    expect(candidate.client.read.mock.calls).toEqual(base.client.read.mock.calls);
    expect(candidate.client.list.mock.calls).toEqual(base.client.list.mock.calls);
});

test('latest submission across list pages wins over the draft and reuses the validated evaluation', async () => {
    const { grid, root, client } = await mount([[draft], [submitted]], { liveAssessmentAvailable: true });
    expect(client.read.mock.calls.map(([id]) => id)).toEqual(['submitted']);
    const model = questionnaire.resultModel(submitted, metadata, organisationId);
    expect(root.querySelectorAll('[class="nf-chart nf-chart-gauge"]')).toHaveLength(1);
    // #1551: the lead is the whole in-place figure and its verdict; the range is a quieter line.
    expect(grid.querySelector('strong').textContent).toBe(Math.round(parseFloat(model.lowerDisplay)) + '% in place');
    expect(grid.querySelector('.score-band').textContent).toBe('Needs work');
    expect(grid.querySelector('.picture-metric-upper').textContent).toBe('Up to ' + Math.round(parseFloat(model.upperDisplay)) + '% once answers are confirmed.');
    expect(grid.querySelectorAll('h4').map(h => h.textContent)).toEqual(metadata.domains.map(row => row.title));
    expect(grid.querySelectorAll('[class="nf-chart nf-chart-ring"]')).toHaveLength(5);
    expect(grid.textContent).toContain('Latest submitted assessment');
    expect(grid.textContent).not.toContain('Browser preview');
    expect(grid.querySelectorAll('button').every(button => button.disabled)).toBe(true);
});

test('first answer gives a browser preview, with empty categories and a bound Update hook', async () => {
    const openCategory = jest.fn();
    const { grid, controller } = await mount([[draft]], { liveAssessmentAvailable: true, openCategory });
    expect(grid.textContent).toContain('Browser preview');
    expect(grid.textContent).toContain('1 of 16 answered');
    expect(grid.textContent).toContain('1 open gap');
    expect(grid.textContent).toContain('List your top five risks');
    expect(grid.querySelectorAll('article').filter(card => card.textContent.includes('No answers yet'))).toHaveLength(4);
    expect(grid.querySelectorAll('[class="nf-chart nf-chart-ring"]')).toHaveLength(1);
    const update = grid.querySelector('button');
    update.click();
    expect(openCategory).toHaveBeenCalledWith({ domainId: metadata.domains[0].id, assessmentId: 'draft', revision: draft.revision });
    controller.destroy();
    update.click();
    expect(openCategory).toHaveBeenCalledTimes(1);
});

test('a rejected submitted evaluation cannot fall back to draft projections', async () => {
    const altered = structuredClone(submitted);
    altered.submission.evaluation.provenance.organisationId = 'other-fictional-office';
    const { grid, root } = await mount([[draft, altered]], { liveAssessmentAvailable: true });
    expect(grid).toBeNull();
    expect(root.textContent).toContain('Results are unavailable');
});

test('submitted and draft views agree on the same answers, including method-specific weights', () => {
    const projection = questionnaire.draftOverview({ ...draft, responses: submitted.responses }, metadata);
    const sealed = questionnaire.resultModel(submitted, metadata, organisationId);
    expect(projection.lowerPercentTenths / 10).toBe(parseFloat(sealed.lowerDisplay));
    expect(projection.upperPercentTenths / 10).toBe(parseFloat(sealed.upperDisplay));
    expect(projection.domains.map(d => [d.lowerPercentTenths, d.upperPercentTenths]))
        .toEqual(sealed.domains.map(d => [d.lowerPercentTenths, d.upperPercentTenths]));
});
