'use strict';

const fs = require('node:fs');
const vm = require('node:vm');
const { get } = require('../api/shared/protectedAssets/isoQuestionCoaching');
const { createIso27001FrameworkProfile } = require('../api/shared/assessmentEngine/iso27001FrameworkProfile');

const publication = createIso27001FrameworkProfile();
const coachedIds = [
    'C4.1', 'C4.2', 'C4.3', 'C6.1.2', 'C6.1.3', 'C7.2',
    'A.5.23', 'A.8.4', 'A.8.13', 'A.8.30'
].map(id => id + '-Q1');

test('the browser lookup selects only the ten reviewed question IDs and preserves the publication', () => {
    const before = JSON.stringify(publication);
    const browser = {};
    vm.runInNewContext(fs.readFileSync(require.resolve('../api/shared/protectedAssets/isoQuestionCoaching'), 'utf8'), browser);
    const covered = [];
    for (const question of publication.questions) {
        const entry = browser.NoFriesIsoQuestionCoaching.get(publication, question.id);
        expect(entry).toEqual(get(publication, question.id));
        if (entry) {
            covered.push(question.id);
            expect(entry.firstAction.trim()).toBeTruthy();
            expect(entry.limit.trim()).toBeTruthy();
            expect(entry.steps.length).toBeGreaterThan(1);
            for (const step of entry.steps) {
                expect(step.label.trim()).toBeTruthy();
                expect(step.text.trim()).toBeTruthy();
            }
        }
    }
    expect(covered).toEqual(coachedIds);
    expect(publication.questions).toHaveLength(116);
    expect(JSON.stringify(publication)).toBe(before);
});

test.each([
    null, {}, { ...publication, framework: { ...publication.framework, id: 'nist-csf' } },
    { ...publication, framework: { ...publication.framework, version: 'other' } },
    { ...publication, profile: { ...publication.profile, id: 'unknown' } },
    { ...publication, profile: { ...publication.profile, version: 'other' } },
    { ...publication, catalogueSha256: '58e37797ea4bf926ab0477522857cb9dd0ac2a84d3e1815829dee9b2390bd107' },
    { ...publication, sourceCatalogueSha256: '0221ff4667e5471a50711bd4e64ae56b5f253889cdcc9817ce3bfdfda4dc5654' }
])('other editions, earlier publications and incomplete references receive no coaching', candidate => {
    expect(get(candidate, 'C6.1.2-Q1')).toBeNull();
});

test('controls, unknown question IDs and object property names do not resolve', () => {
    for (const id of ['C6.1.2', 'C6.1.2-Q2', 'toString', 'constructor']) {
        expect(get(publication, id)).toBeNull();
    }
});

test('the two combined management samples distinguish what each item of evidence supports', () => {
    const ranking = get(publication, 'C6.1.2-Q1');
    expect(ranking.steps.map(s => s.label)).toEqual(['Risk ranking', 'Opportunity', 'Proof']);
    expect(ranking.limit).toMatch(/whether the action worked/);
    const competence = get(publication, 'C7.2-Q1');
    expect(competence.steps.map(s => s.label)).toEqual(['Skill', 'Awareness', 'Follow-up']);
    expect(competence.limit).toMatch(/rest of the team/);
});

test('the worked decision has a full review loop and returned steps cannot change future reads', () => {
    const id = 'C6.1.3-Q1';
    const expected = ['Scope', 'Risk', 'Safeguard', 'Proof', 'Review'];
    const coaching = get(publication, id);
    expect(coaching.steps.map(step => step.label)).toEqual(expected);
    coaching.steps[0].label = 'Other';
    expect(get(publication, id).steps.map(step => step.label)).toEqual(expected);
});
