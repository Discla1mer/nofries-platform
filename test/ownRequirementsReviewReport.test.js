'use strict';

const { buildReviewReport, renderReviewReport } = require('../api/shared/ownRequirements/requirementsReviewReport');
const { createDom } = require('./fixtures/dashboardDom');

const context = {
    organisationName: 'Example Organisation', preparedFor: 'Example Review Panel',
    reviewer: { name: 'Example Reviewer', organisation: 'No Fries Limited' },
    reviewedOn: '2026-11-30', scope: 'Recorded access controls', method: 'Read the listed records.'
};
const requirement = {
    requirementId: 'r1', displayOrder: 1, name: 'Review access', source: 'Example policy',
    owner: 'Example owner', status: 'met'
};
const evidence = kind => ({ kind, label: 'Sample access record', reviewedOn: '2026-11-29' });
const render = report => renderReviewReport(createDom().document, report);
const limitations = 'This is a documentary review of the organisation’s records. It is not a SOC 2 report, ' +
    'audit opinion or certification. It does not test operating effectiveness except where evidence is marked “System observed”.';

test('sorts the report by display order, keeping identifiers and leaving caller records untouched', () => {
    const requirements = Object.freeze([10, 2, 1].map((order, i) => Object.freeze({
        ...requirement, requirementId: 'r' + order, displayOrder: order, name: 'Requirement ' + order,
        status: ['in_progress', 'met', 'not_started'][i]
    })));
    const report = buildReviewReport({ ...context, requirements });
    expect(report.requirements.map(row => row.requirementId)).toEqual(['r1', 'r2', 'r10']);
    expect(requirements.map(row => row.displayOrder)).toEqual([10, 2, 1]);
    expect(report.counts).toEqual({ not_started: 1, in_progress: 1, met: 1 });
    const paper = render(report);
    expect(paper.querySelector('thead').querySelectorAll('th')).toHaveLength(3);
    const rows = paper.querySelector('tbody').querySelectorAll('tr');
    expect(rows.map(row => row.querySelector('strong').textContent)).toEqual(['Requirement 1', 'Requirement 2', 'Requirement 10']);
    expect(rows.map(row => row.querySelector('td').querySelector('strong').textContent))
        .toEqual(['Not started', 'Met (self-reported)', 'In progress']);
    expect(paper.textContent).toContain('Not started: 1 · In progress: 1 · Met: 1');
});

test.each([
    [undefined, 'Met (self-reported)'], [[], 'Met (self-reported)'],
    [[evidence('self_reported')], 'Met (self-reported)'],
    [[evidence('self_reported'), evidence('document_reviewed')], 'Met'],
    [[evidence('system_observed')], 'Met']
])('labels a recorded Met status according to the reviewed evidence (%j)', (items, expected) => {
    const report = buildReviewReport({ requirements: [{ ...requirement, evidence: items }] });
    expect(render(report).querySelector('td').querySelector('strong').textContent).toBe(expected);
    expect(report.counts.met).toBe(1);
});

test('records an absent evidence list explicitly and preserves the fixed limitations', () => {
    const paper = render(buildReviewReport({ ...context, limitations: 'Override', requirements: [requirement] }));
    expect(paper.textContent).toContain('No evidence reviewed');
    expect(paper.textContent).toContain(limitations);
    for (const value of [context.organisationName, context.preparedFor, context.reviewer.name, context.reviewer.organisation,
        '30 November 2026', context.scope, context.method, requirement.name, requirement.source, requirement.owner]) {
        expect(paper.textContent).toContain(value);
    }
    expect(paper.querySelector('h1').textContent).toBe('Independent review of security requirements');
});

test('renders literal markup in cover, requirement, evidence and note as text', () => {
    const literal = '<script>example()</script>';
    const report = buildReviewReport({
        ...context, preparedFor: literal, requirements: [{
            ...requirement, name: literal, reviewerNote: literal,
            evidence: [{ ...evidence('document_reviewed'), label: literal }]
        }]
    });
    const paper = render(report);
    expect(paper.textContent.split(literal)).toHaveLength(5);
    expect(paper.querySelector('li').textContent).toBe(literal + ' · Document reviewed · 29 November 2026');
    expect(paper.querySelectorAll('script')).toHaveLength(0);
});

test.each([
    ['2026-12-09', '9 December 2026'], ['2026-02-30', '2026-02-30'], ['next Tuesday', 'next Tuesday']
])('prints the review date %j as %j', (reviewedOn, expected) => {
    const paper = render(buildReviewReport({ ...context, reviewedOn, requirements: [requirement] }));
    const labels = [...paper.querySelectorAll('dt')].map(dt => dt.textContent);
    expect(paper.querySelectorAll('dd')[labels.indexOf('Review date')].textContent).toBe(expected);
});

test('bounds a reviewer note at 2000 characters without splitting a Unicode character', () => {
    const note = 'x'.repeat(1999) + '📄';
    const report = buildReviewReport({ requirements: [{ ...requirement, reviewerNote: note + 'end' }] });
    expect(report.requirements[0].reviewerNote).toBe(note);
});

test('keeps the summary and limitations visible for an empty register', () => {
    const paper = render(buildReviewReport({ ...context, requirements: [] }));
    expect(paper.textContent).toContain(limitations);
    expect(paper.textContent).toContain('No requirements to review.');
    expect(paper.textContent).toContain('Not started: 0 · In progress: 0 · Met: 0');
    expect(paper.querySelector('table')).toBeNull();
});
