'use strict';

const { reviews, scoreLayer } = require('../js/supplier-review');

test('a score uses only the covered weight, including failed evidence at zero', () => {
    expect(scoreLayer([['Pass'], ['Partial'], ['Fail'], ['Unknown'], ['Stale']]))
        .toEqual({ coverage: 70, score: 54 });
    expect(scoreLayer([['Fail'], ['Fail'], ['Fail']])).toEqual({ coverage: 70, score: 0 });
});

test('unknown and overdue evidence cannot open the coverage gate', () => {
    expect(scoreLayer([['Pass'], ['Pass'], ['Stale'], ['Pass'], ['Unknown']]))
        .toEqual({ coverage: 65, score: null });
    expect(scoreLayer([])).toEqual({ coverage: 0, score: null });
});

test('two uses of Boardroom Canvas keep distinct plans, scopes and conflicting layers', () => {
    expect(reviews.map(row => [row.plan, row.instance])).toEqual([['Team', 'Workshop'], ['Starter', 'Training']]);
    expect(reviews.map(row => row.layers.map(scoreLayer))).toEqual([
        [{ coverage: 100, score: 93 }, { coverage: 85, score: 62 }, { coverage: 20, score: null }],
        [{ coverage: 70, score: 68 }, { coverage: 70, score: 100 }, { coverage: 20, score: null }]
    ]);
});
