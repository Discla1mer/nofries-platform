'use strict';
const { evaluateObligation, fields } = require('../api/shared/obligations/applicability');
const date = '2026-12-09';
const rule = {
    id: 'example.contract.supplier-review', version: '1', publication: 'published',
    effectiveOn: date, reviewOn: '2027-01-01',
    appliesWhen: [{ field: 'activities', value: 'supplier-management' }],
    exceptions: [{ field: 'auPresence', value: 'no' }]
};
const profile = { activities: ['supplier-management'], auPresence: 'yes' };

test.each([
    [{}, 'unknown'], [{ activities: profile.activities }, 'unknown'], [{ auPresence: 'yes' }, 'unknown'],
    [profile, 'applies'], [{ activities: [] }, 'excluded'], [{ auPresence: 'no' }, 'excluded']
])('evaluates supplied scope and exceptions independently (%#)', (answers, status) => {
    expect(evaluateObligation(rule, answers, date).status).toBe(status);
});

test('explains every decision using the pinned edition and date', () => {
    expect(evaluateObligation(rule, { activities: profile.activities }, date)).toEqual({
        id: rule.id, version: '1', asOf: date, status: 'unknown', reasons: [
            { kind: 'scope', field: 'activities', value: 'supplier-management', match: 'yes' },
            { kind: 'exception', field: 'auPresence', value: 'no', match: 'unknown' }
        ]
    });
});

test('future and draft status take precedence even when scope matches', () => {
    expect(evaluateObligation(rule, profile, '2026-12-08').status).toBe('future');
    expect(evaluateObligation({ ...rule, publication: 'draft' }, profile, '2027-01-02').status).toBe('draft');
    expect(evaluateObligation(rule, profile, '2027-01-02').status).toBe('applies');
});

test.each([{ tenantId: 'other-tenant' }, { organisationId: 'other-org' }, { reviewer: 'synthetic' },
    { dataKinds: ['free text'] }, { activities: 'supplier-management' }, { hosting: ['nz'] },
    Object.create({ auPresence: 'yes' }), JSON.parse('{"__proto__":{}}')])(
    'rejects foreign scope, identifiers and free text without echoing them (%#)', input => {
        expect(() => evaluateObligation(rule, input, date)).toThrow(/^Invalid applicability profile$/);
    });

test('rejects malformed editions, dates and unknown condition names', () => {
    for (const patch of [{ publication: 'proposal' }, { effectiveOn: '2026-02-30' },
        { exceptions: [{ field: 'tenantId', value: 'other' }] }]) {
        expect(() => evaluateObligation({ ...rule, ...patch }, profile, date)).toThrow(TypeError);
    }
    expect(() => evaluateObligation(rule, profile, 'invalid')).toThrow(TypeError);
});

test('all seven scope attributes can be evaluated together', () => {
    const conditions = Object.entries(fields).map(([field, values]) => ({ field, value: values[0] }));
    const answers = Object.fromEntries(conditions.map(({ field, value }) =>
        [field, ['activities', 'dataKinds'].includes(field) ? [value] : value]));
    expect(evaluateObligation({ ...rule, appliesWhen: conditions, exceptions: [] }, answers, date).status).toBe('applies');
});
