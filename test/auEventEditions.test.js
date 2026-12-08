'use strict';
const { publication, vocabulary } = require('../api/shared/obligations/packs/auEvents');
const { mount } = require('../api/shared/protectedAssets/auPrivacyCheck');
const { createDom } = require('./fixtures/dashboardDom');
const { eventEditions } = require('../api/shared/tools/auPrivacyContent');

test('four published editions require explicit event facts and exclude the exposure draft', () => {
    expect(publication.editions).toEqual(eventEditions);
    expect(new Set(eventEditions.map(rule => rule.id)).size).toBe(4);
    for (const rule of eventEditions) {
        expect(rule).toMatchObject({ sourceType: 'law', publication: 'published' });
        expect(rule.citation.url).toMatch(/^https:\/\/www\.legislation\.gov\.au\//);
        expect(rule.appliesWhen.length).toBeGreaterThan(1);
        for (const { field, value } of [...rule.appliesWhen, ...rule.exceptions]) expect(vocabulary[field]).toContain(value);
    }
    expect(eventEditions.find(rule => rule.id.endsWith('automated-decisions'))).toMatchObject({ effectiveOn: '2026-12-10' });
    expect(eventEditions.filter(rule => rule.id.includes('.ndb.')).map(rule => rule.appliesWhen[1].field)).toEqual([
        'suspectedWithoutBelief', 'beliefEligibleBreach'
    ]);
});
test('each law edition is readable on the free screen under Sources and dated changes', () => {
    const { root } = createDom();
    mount(root, { canWrite: false });
    const sources = root.querySelectorAll('details').find(item => item.textContent.includes('Sources and dated changes'));
    for (const rule of eventEditions) {
        expect(sources.textContent).toContain(rule.title);
        expect(sources.textContent).toContain(rule.effectiveOn);
        expect(sources.querySelectorAll('a').some(anchor => anchor.href === rule.citation.url)).toBe(true);
    }
    expect(root.querySelectorAll('button')).toHaveLength(0);
});
