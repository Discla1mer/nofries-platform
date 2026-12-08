'use strict';
const { makeDraft, prompts, supplierRule } = require('../api/shared/healthPack/supplierRequest');
const scenarios = require('../examples/health-supplier/scenarios.json');
const decision = scenarios[0].decision;
test('a draft includes only the selected prompts and fixed safety instructions', () => {
    expect(makeDraft({...decision, patient: 'private-fixture'}, ['mfa', 'restore'])).toEqual({
        instructions: expect.stringContaining('Omit names, patient information, credentials'),
        questions: [prompts.mfa, prompts.restore]
    });
    expect(Object.keys(prompts)).toEqual(['mfa', 'access', 'logging', 'backups', 'restore', 'offshore', 'breach']);
});
test('unknown, excluded, future, draft and different rule editions cannot produce a request', () => {
    for (const invalid of [null, ...scenarios.slice(1).map(s => s.decision), {...decision, status: 'future'},
        {...decision, status: 'draft'}, {...decision, id: 'other'}, {...decision, version: '2'}]) {
        expect(() => makeDraft(invalid, ['mfa'])).toThrow('health_supplier_scope_unconfirmed');
    }
});
test('the request rejects empty, duplicate, arbitrary text and sparse topic lists', () => {
    for (const invalid of [[], ['mfa', 'mfa'], ['raw-log'], [null], new Array(2), ['constructor']]) {
        expect(() => makeDraft(decision, invalid)).toThrow('health_supplier_topics_invalid');
    }
});
test('the synthetic review references the published source and pinned guidance edition', () => {
    expect(supplierRule.sourceType).toBe('guidance');
    expect(supplierRule.citation.url).toMatch(/^https:\/\/static\.info\.content\.health\.nz\//);
    expect(scenarios.map(s => s.decision.status)).toEqual(['applies', 'unknown', 'excluded']);
    expect(scenarios.every(s => s.decision.id === supplierRule.id && s.decision.version === supplierRule.version)).toBe(true);
});
