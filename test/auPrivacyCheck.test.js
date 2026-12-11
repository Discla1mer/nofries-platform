'use strict';
const c = require('../api/shared/tools/auPrivacyContent');
const { mount } = require('../api/shared/protectedAssets/auPrivacyCheck');
const { createDom } = require('./fixtures/dashboardDom');
const flush = () => new Promise(resolve => setImmediate(resolve));

test('covers each APP separately, the federal scope decision and eligible breaches with OAIC sources', () => {
    expect(c.questions.map(q => q.id)).toEqual([...Array.from({ length: 13 }, (_, i) => 'app' + (i + 1)), 'ndb', 'tfn']);
    expect(c.tfnNote).toContain('even one covered by the small business exemption');
    for (const term of ['related to a business', 'AML/CTF Act', 'credit reporting body', 'credit provider', 'Consumer Data Right']) {
        expect(c.exceptionList.some(item => item.includes(term))).toBe(true);
    }
    expect(c.turnoverChoices.small).toBe('A$3 million or less');
    expect(c.scopeNote).toContain('project a full year');
    expect(c.breachNote).toMatch(/assessment within 30 calendar days/);
    expect(c.breachNote).toContain('as soon as practicable');
    expect(c.automatedNote).toContain('From 10 December 2026');
    for (const [key, url] of Object.entries(c.sources)) {
        expect(new URL(url).hostname).toBe(key === 'act' ? 'www.legislation.gov.au' : 'www.oaic.gov.au');
    }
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
    mount(root, { answers: { answers: { scope: 'covered', app1: 'no' } }, canWrite: false, save: jest.fn() });
    expect(root.textContent).toContain('Next steps');
    expect(root.querySelectorAll('button')).toHaveLength(0);
    expect(root.textContent).toContain('Being accredited under the Consumer Data Right');
    expect(root.textContent).toContain(c.tfnNote);
    expect(root.querySelectorAll('summary').map(el => el.textContent)).toContain('Tax file numbers');
    const [turnover, exception, ...saved] = root.querySelectorAll('select');
    expect(turnover.disabled || exception.disabled).toBeFalsy();
    expect(saved.every(el => el.disabled)).toBe(true);
});
test('failed save preserves choices for retry, successful save updates the action list', async () => {
    const { root } = createDom();
    const save = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    mount(root, { canWrite: true, save });
    const [, , scope, first] = root.querySelectorAll('select');
    scope.value = 'covered'; first.value = 'partly';
    const button = root.querySelector('button');
    button.click(); await flush();
    expect(first.value).toBe('partly');
    expect(root.textContent).toContain('Could not save');
    button.click(); await flush();
    expect(save).toHaveBeenLastCalledWith({ answers: { scope: 'covered', app1: 'partly' } });
    expect(root.textContent).toContain(c.questions[0].action);
});

test.each([
    ['small', 'health', 'health-service exception applies'],
    ['unknown', 'health', 'health-service exception applies'],
    ['over', '', 'generally falls under'],
    ['small', 'none', 'exemption may apply'],
    ['unknown', 'none', 'before deciding'],
    ['small', 'other', 'before deciding'],
    ['small', 'unknown', 'before deciding'],
    ['small', '', 'before deciding'],
    ['', '', 'Choose a turnover']
])('scope guide for %s / %s gives a next step', (turnover, exception, expected) => {
    expect(c.coverageStep(turnover, exception)).toContain(expected);
});
test('exploring a different branch preserves a saved assessment and never submits guide inputs', async () => {
    const { root } = createDom();
    const save = jest.fn();
    const answers = { scope: 'potentially_exempt', app1: 'yes' };
    mount(root, { canWrite: true, answers: { answers }, save });
    const [turnover, exception, scope] = root.querySelectorAll('select');
    function choose(field, value) {
        field.value = value;
        for (const fn of field.events.change) fn();
    }
    choose(turnover, 'small');
    choose(exception, 'health');
    expect(root.textContent).toContain('Start with APP 5');
    expect(scope.value).toBe('potentially_exempt');
    choose(turnover, 'over');
    expect(exception.value).toBe('');
    choose(turnover, 'small');
    expect(exception.value).toBe('');
    expect(save).not.toHaveBeenCalled();
    root.querySelector('button').click(); await flush();
    expect(save).toHaveBeenCalledWith({ answers });
});
