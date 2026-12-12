'use strict';

const { normaliseRecord, summariseRecord } = require('../api/shared/supplierReview/record');
function record() {
    const unknown = { result: 'unknown' };
    const fresh = { result: 'pass', basis: 'plan_guide', reviewedOn: '2026-09-01', reviewDue: '2027-01-01' };
    const layer = { identity: unknown, data: unknown, sharing: unknown, visibility: unknown, recovery: unknown };
    return {
        vendor: 'Harbour Example', product: 'Canvas', plan: 'Team', instance: 'Workshop',
        intendedUse: 'Fictional training materials', decision: 'needs_review',
        layers: { vendor: { ...layer, identity: fresh, data: fresh, sharing: { ...fresh, result: 'partial' } },
            settings: { ...layer }, outside: { ...layer } }
    };
}
test('only current evidence contributes, and the decision remains the reviewer’s choice', () => {
    const input = record();
    input.layers.settings.identity = { result: 'fail', basis: 'reviewed_settings', reviewedOn: '2026-04-05', reviewDue: '2026-12-09' };
    const { scores } = summariseRecord(input, '2026-12-09');
    expect(scores.vendor).toMatchObject({ coverage: 70, score: 86 });
    expect(scores.settings).toMatchObject({ evidence: { identity: 'stale', data: 'unknown' }, score: null, coverage: 0 });
    input.decision = 'not_approved_for_this_use';
    expect(summariseRecord(input, '2026-12-09').scores).toEqual(scores);
    expect(summariseRecord(input, '2026-08-01').scores.vendor.coverage).toBe(0);
});
test.each([
    input => { input.patient = 'disallowed'; },
    input => { input.layers.outside.identity = { ...input.layers.vendor.identity, basis: 'scan' }; },
    input => { input.layers.outside.identity = { result: 'unknown', message: 'disallowed' }; },
    input => { input.layers.vendor.sharing.result = ['pass']; },
    input => { input.layers.vendor.sharing.reviewDue = '2027-02-29'; },
    input => { input.decision = 'safe'; },
    input => { input.tenantId = 'browser supplied'; },
    input => { input.plan = ' '; }
])('rejects unsupported record metadata', change => {
    const input = record();
    change(input);
    expect(() => normaliseRecord(input)).toThrow('supplier_review_record_invalid');
});

test('optional risk fields leave legacy reviews, decisions and evidence unchanged', () => {
    const input = record();
    const risk = { tier: 'critical', ownerRole: 'privacy_officer', cadence: 'quarterly',
        dataShared: ['personal', 'health'], nextReview: '2028-02-29' };
    const asOf = '2026-09-03';
    expect(normaliseRecord(input)).toEqual(input);
    for (const fields of [risk, ...Object.entries(risk).map(pair => Object.fromEntries([pair]))]) {
        const enriched = { ...input, risk: fields };
        expect(summariseRecord(enriched, asOf)).toEqual({ record: enriched, scores: summariseRecord(input, asOf).scores });
    }
});

test.each([null, {}, [], { ownerRole: 'person@example.invalid' }, { tier: 'urgent' }, { cadence: 12 },
    { nextReview: '2027-02-29' }, { nextReview: null }, { tenantId: 'other' }, { dataShared: 'personal' },
    { dataShared: [] }, { dataShared: ['none', 'health'] }, { dataShared: ['internal', 'internal'] },
    { dataShared: ['free text'] }, { dataShared: [['personal']] }])('rejects unsupported risk fields %j', risk => {
    expect(() => normaliseRecord({ ...record(), risk })).toThrow('supplier_review_record_invalid');
});
