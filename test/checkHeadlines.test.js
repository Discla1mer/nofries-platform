'use strict';

const { ncsc, practices, itReview } = require('../api/shared/protectedAssets/checkHeadlines');
const eight = require('../api/shared/tools/essentialEightMl1Content').groups.flatMap(group => group.questions);
const nz = require('../api/shared/tools/nzPrivacyContent').questions;
const au = require('../api/shared/tools/auPrivacyContent').questions;
const ai = require('../api/shared/tools/aiUseCheckContent').questions;

test('formats the validated submitted range and keeps uncertainty distinct from zero', () => {
    const result = { lowerDisplay: '85.7%', upperDisplay: '92.9%', total: 14, completed: 13, unknown: 1 };
    expect(ncsc(result)).toEqual({ headline: '86% in place', note: 'Up to 93% if your 1 Unknown answer is Yes' });
    expect(ncsc({ ...result, lowerDisplay: '0.0%', upperDisplay: '0.0%', completed: 14, unknown: 0 }))
        .toEqual({ headline: '0% in place', note: '' });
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
