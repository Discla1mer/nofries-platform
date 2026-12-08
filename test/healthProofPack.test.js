'use strict';
const { createPack, reviewPack, revokePack } = require('../api/shared/healthPack/proofPack');
const scope = { tenantId: 'fixture-tenant', organisationId: 'fixture-org', serviceId: 'fixture-service' };
const now = Date.UTC(2026, 11, 9);
const evidence = { scope, statuses: { mfa: 'reviewed', restore: 'gap' },
    patient: 'fictional-private-marker', secret: 'fictional-secret-marker' };
const pack = () => createPack(scope, evidence, ['restore'], 1, now);

test('the reader receives exactly the opted-in topic, status and expiry', () => {
    const record = pack();
    record.rows[0].note = 'fictional-private-marker';
    record.rows[0].url = 'https://invalid.example';
    record.scope.raw = 'fictional-secret-marker';
    expect(reviewPack(scope, record, now)).toEqual({
        expiresAt: '2026-12-10T00:00:00.000Z', items: [{ topic: 'Restore test', status: 'Follow-up needed' }]
    });
    evidence.statuses.restore = 'reviewed';
    try { expect(reviewPack(scope, record, now).items[0].status).toBe('Follow-up needed'); }
    finally { evidence.statuses.restore = 'gap'; }
});

test('reject unsupported or missing proof instead of copying free text', () => {
    for (const selected of [[], ['private-note'], ['mfa', 'mfa'], ['__proto__'], ['logging'], new Array(1)]) {
        expect(() => createPack(scope, evidence, selected, 1, now)).toThrow();
    }
    expect(() => createPack(scope, {scope, statuses: {mfa: evidence.secret}}, ['mfa'], 1, now)).toThrow();
    expect(() => createPack(scope, evidence, ['mfa'], 365, now)).toThrow();
});

test.each(['tenantId', 'organisationId', 'serviceId'])('checks %s on creation, read and revocation', field => {
    const other = { ...scope, [field]: 'another-scope' };
    expect(() => createPack(other, evidence, ['mfa'], 1, now)).toThrow();
    expect(reviewPack(other, pack(), now)).toBeNull();
    expect(() => revokePack(other, pack(), now)).toThrow();
    expect(reviewPack({}, {...pack(), scope: {}}, now)).toBeNull();
});

test('a read just before expiry works, while the boundary and later reads are denied', () => {
    const record = pack();
    expect(reviewPack(scope, record, record.expiresAt - 1)).not.toBeNull();
    for (const at of [now - 1, record.expiresAt, record.expiresAt + 1, NaN]) {
        expect(reviewPack(scope, record, at)).toBeNull();
    }
});

test('revoking twice retains the first timestamp and read checks the current state', () => {
    const revoked = revokePack(scope, pack(), now);
    expect(revokePack(scope, revoked, now + 1000)).toBe(revoked);
    expect(reviewPack(scope, revoked, now)).toBeNull();
    expect(reviewPack(scope, revoked, now + 1)).toBeNull();
});

test('missing or invalid consent, dates, scope and status fail closed on rehydration', () => {
    for (const patch of [{ version: 2 }, { rows: [] }, { revokedAt: undefined }, { expiresAt: null },
        { expiresAt: now + 1 }, { rows: [{topic: 'restore', status: 'fictional-private-marker'}] }]) {
        expect(reviewPack(scope, {...pack(), ...patch}, now)).toBeNull();
    }
});
