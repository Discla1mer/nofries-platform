'use strict';
const c = require('../api/shared/tools/auPrivacyContent');
const { mount } = require('../api/shared/protectedAssets/auPrivacyCheck');
const { createDom } = require('./fixtures/dashboardDom');
const flush = () => new Promise(resolve => setImmediate(resolve));

test('covers each APP separately, the federal scope decision and eligible breaches with OAIC sources', () => {
    expect(c.questions.map(q => q.id)).toEqual([...Array.from({ length: 13 }, (_, i) => 'app' + (i + 1)), 'ndb']);
    expect(c.scopeNote).toContain('A$3 million or less');
    expect(c.scopeNote).toContain('health services');
    expect(c.breachNote).toMatch(/assessment within 30 calendar days/);
    expect(c.breachNote).toContain('as soon as practicable');
    expect(c.automatedNote).toContain('From 10 December 2026');
    for (const url of Object.values(c.sources)) expect(new URL(url).hostname).toBe('www.oaic.gov.au');
});
test('only accepts plain records with predefined answers; no free text or invented scope', () => {
    for (const invalid of [null, [], 1, 'x', { app14: 'yes' }, { scope: 'exempt' }, { app1: 'covered' },
        { app2: 'toString' }, { app3: ['yes'] }, { ndb: 'incident details' }]) expect(c.isValidAnswers(invalid)).toBe(false);
    expect(c.isValidAnswers({})).toBe(true);
    expect(c.isValidAnswers({ scope: 'potentially_exempt', app4: 'unknown' })).toBe(true);
});
test('prioritises checking scope, breach readiness and security without treating blank as a gap', () => {
    expect(c.nextActions({ scope: 'covered' })).toEqual([]);
    const actions = c.nextActions({ scope: 'potentially_exempt', app1: 'no', app11: 'partly', ndb: 'unknown' });
    expect(actions).toHaveLength(3);
    expect(actions[0]).toContain('confirm');
    expect(actions[1]).toContain('lost-device');
    expect(actions[2]).toContain('folder');
});
test('read-only user can see results and sources without any save control', () => {
    const { root } = createDom();
    mount(root, { answers: { answers: { scope: 'covered', app1: 'yes' } }, canWrite: false, save: jest.fn() });
    expect(root.textContent).toContain('1 of 14');
    expect(root.querySelectorAll('button')).toHaveLength(0);
    expect(Array.from(root.querySelectorAll('select')).every(el => el.disabled)).toBe(true);
});
test('failed save preserves choices for retry, successful save updates the action list', async () => {
    const { root } = createDom();
    const save = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    mount(root, { canWrite: true, save });
    const [scope, first] = root.querySelectorAll('select');
    scope.value = 'covered'; first.value = 'partly';
    const button = root.querySelector('button');
    button.click(); await flush();
    expect(first.value).toBe('partly');
    expect(root.textContent).toContain('Could not save');
    button.click(); await flush();
    expect(save).toHaveBeenLastCalledWith({ answers: { scope: 'covered', app1: 'partly' } });
    expect(root.textContent).toContain(c.questions[0].action);
});
