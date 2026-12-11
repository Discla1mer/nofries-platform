'use strict';

const { ncsc, practices, itReview, wholePercent, scoreBand, card } = require('../api/shared/protectedAssets/checkHeadlines');
const eight = require('../api/shared/tools/essentialEightMl1Content').groups.flatMap(group => group.questions);
const nz = require('../api/shared/tools/nzPrivacyContent').questions;
const au = require('../api/shared/tools/auPrivacyContent').questions;
const ai = require('../api/shared/tools/aiUseCheckContent').questions;

test('formats the validated submitted range and keeps uncertainty distinct from zero', () => {
    const result = { lowerDisplay: '85.7%', upperDisplay: '92.9%', total: 14, completed: 13, unknown: 1 };
    expect(ncsc(result)).toEqual({ headline: '86% in place', band: { key: 'good', label: 'In good shape', percent: 86 }, note: 'Up to 93% if your 1 Unknown answer is Yes' });
    expect(ncsc({ ...result, lowerDisplay: '0.0%', upperDisplay: '0.0%', completed: 14, unknown: 0 }))
        .toEqual({ headline: '0% in place', band: { key: 'low', label: 'Needs work', percent: 0 }, note: '' });
    expect(ncsc({ ...result, completed: 0, unknown: 14 }).headline).toMatch(/Not enough answers/);
    expect(ncsc(null)).toBeNull();
    expect(ncsc({ status: 'in-progress' })).toBeNull();
});

test.each([['essential_eight_ml1', eight, 'partial'], ['nz_privacy', nz, 'partly'],
    ['au_privacy', au, 'partly'], ['ai_governance', ai, 'partly']])('%s counts only published practice answers', (key, questions, partial) => {
    const [yes, part, no, unknown] = questions.map(q => q.id);
    const unsure = key === 'ai_governance' ? 'not_sure' : 'unknown';
    const result = practices(key, questions, { [yes]: 'yes', [part]: partial, [no]: 'no', [unknown]: unsure, scope: 'yes' });
    expect(result.headline).toBe('1 of ' + questions.length + (key === 'ai_governance' ? ' in place' : ' practices in place'));
    expect(result.note).toContain('1 partly in place · 1 unknown · ' + (questions.length - 4) + ' unanswered');
    if (key === 'essential_eight_ml1') expect(result.note).toContain('Not a maturity rating');
    expect(practices(key, questions, { [unknown]: unsure }).headline).toBe('Still to confirm');
    expect(practices(key, questions, { [no]: 'no' }).headline).toMatch(/^0 of /);
    expect(practices(key, questions, { scope: 'covered' })).toBeNull();
    expect(practices(key, questions, null)).toBeNull();
});

test('review findings require a result and pluralise the existing count', () => {
    expect(itReview(null)).toBeNull();
    expect(itReview([]).headline).toBe('0 things to review');
    expect(itReview([{}]).headline).toBe('1 thing to review');
    expect(itReview([{}, {}]).headline).toBe('2 things to review');
});

// #1551: one rounding and one verdict for the headline NCSC score.
test.each([[0, 'low', 'Needs work'], [39, 'low', 'Needs work'], [39.4, 'low', 'Needs work'], [39.5, 'fair', 'Getting there'],
    [40, 'fair', 'Getting there'], [69.4, 'fair', 'Getting there'], [69.5, 'good', 'In good shape'], [70, 'good', 'In good shape'],
    [100, 'good', 'In good shape'], ['10.7%', 'low', 'Needs work'], ['53.6%', 'fair', 'Getting there']])('%s is banded as %s', (value, key, label) => {
    expect(scoreBand(value)).toEqual({ key, label, percent: wholePercent(value) });
});

test('the band follows the shown whole number, and bad input has no band', () => {
    for (const value of [-1, 101, NaN, '', '39.4', '39.4 %', null, undefined, {}]) {
        expect(wholePercent(value)).toBeNull();
        expect(scoreBand(value)).toBeNull();
    }
    // Text and number forms of the same figure round the same way, as the gauge, headline and board report do.
    for (let tenths = 0; tenths <= 1000; tenths++) {
        const number = tenths / 10, text = number.toFixed(1) + '%';
        expect(wholePercent(text)).toBe(wholePercent(number));
        expect(wholePercent(number)).toBe(Math.round(number));
        expect(scoreBand(text).percent).toBe(wholePercent(number));
    }
    expect(ncsc({ lowerDisplay: '39.4%', upperDisplay: '53.6%', total: 14, completed: 12, unknown: 2 }))
        .toEqual({ headline: '39% in place', band: { key: 'low', label: 'Needs work', percent: 39 }, note: 'Up to 54% if your 2 Unknown answers are Yes' });
});

test('the headline card shows the verdict under the figure', () => {
    const doc = { createElement: tag => { const el = { tagName: tag, children: [], append: (...nodes) => el.children.push(...nodes) }; return el; } };
    const section = card(doc, ncsc({ lowerDisplay: '72.0%', upperDisplay: '72.0%', total: 14, completed: 14, unknown: 0 }));
    expect(section.children.map(child => [child.className, child.textContent])).toEqual([['ncsc-result-value', '72% in place'], ['score-band score-band-good', 'In good shape']]);
    expect(card(doc, practices('nz_privacy', nz, { [nz[0].id]: 'yes' })).children).toHaveLength(2);
});
