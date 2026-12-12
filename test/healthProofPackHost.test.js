'use strict';

const { normaliseHealthCommand, isWrite, operationName } = require('../api/shared/healthPack/reviewHost');
const { CATEGORY, statusFor, loadSupplierEvidence } = require('../api/shared/healthPack/supplierEvidence');
const { topics } = require('../api/shared/healthPack/proofPack');

describe('Health proof pack host (#1273)', () => {
    test('every pack topic maps to one supplier review category', () => {
        expect(Object.keys(CATEGORY).sort()).toEqual(Object.keys(topics).sort());
    });
    test('a current fail or partial is a gap, a pass is reviewed, anything else is unknown', () => {
        const scores = (vendor, settings) => ({ vendor: { evidence: { identity: vendor } }, settings: { evidence: { identity: settings } } });
        expect(statusFor(scores('pass', 'unknown'), 'mfa')).toBe('reviewed');
        expect(statusFor(scores('pass', 'partial'), 'mfa')).toBe('gap');
        expect(statusFor(scores('fail', 'pass'), 'access')).toBe('gap');
        expect(statusFor(scores('stale', 'unknown'), 'mfa')).toBe('unknown');
    });
    test('the adapter reads only the scoped record and returns no record text', async () => {
        const unknown = { result: 'unknown' }, layer = { identity: { result: 'pass', basis: 'plan_guide', reviewedOn: '2026-01-01', reviewDue: '2099-01-01' },
            data: unknown, sharing: unknown, visibility: unknown, recovery: unknown };
        const payload = { vendor: 'V', product: 'P', plan: 'L', instance: 'I', intendedUse: 'U', decision: 'needs_review',
            layers: { vendor: layer, settings: { ...layer, identity: unknown }, outside: { identity: unknown, data: unknown, sharing: unknown, visibility: unknown, recovery: unknown } } };
        const tx = { query: jest.fn(async () => ({ rows: [{ payload, stamp: '2026-12-01 00:00:00+00', today: '2026-12-10' }] })) };
        const scope = { tenantId: 't', organisationId: 'o', serviceId: 's' }, pin = { requirementId: 'r', id: 'x', version: '1' };
        const evidence = await loadSupplierEvidence(tx, scope, pin, ['mfa', 'restore']);
        expect(evidence).toEqual({ scope, pin, revision: expect.stringMatching(/^[0-9a-f]{64}$/), statuses: { mfa: 'reviewed', restore: 'unknown' } });
        expect(tx.query.mock.calls[0][1]).toEqual(['t', 'o', 's']);
        expect(tx.query.mock.calls[0][0]).toContain('FOR SHARE');
        payload.risk = { tier: 'critical', dataShared: ['health'], ownerRole: 'clinical_lead' };
        const changed = await loadSupplierEvidence(tx, scope, pin, ['mfa', 'restore']);
        expect(changed.revision).not.toBe(evidence.revision);
        expect(changed).toEqual({ ...evidence, revision: changed.revision });
        tx.query.mockResolvedValueOnce({ rows: [] });
        expect(await loadSupplierEvidence(tx, scope, pin, ['mfa'])).toBeNull();
    });
    test('commands have one fixed shape each, and only confirm writes', () => {
        const read = normaliseHealthCommand({ action: 'read', serviceId: 's', documentId: 'd' });
        expect(isWrite(read)).toBe(false);
        const prepare = { action: 'prepare', serviceId: 's', requirementId: 'r', id: 'x', version: '1', days: 7, topics: ['mfa'] };
        expect(isWrite(normaliseHealthCommand(prepare))).toBe(false);
        expect(isWrite(normaliseHealthCommand({ ...prepare, action: 'confirm', confirmed: true, review: {} }))).toBe(true);
        for (const input of [undefined, null, [], { action: 'revoke' }, { ...prepare, statuses: {} }, { action: 'read', serviceId: 's' }]) {
            expect(() => normaliseHealthCommand(input)).toThrow(expect.objectContaining({ code: 'health_proof_selection_invalid', statusCode: 400 }));
        }
    });
    test('supplier requests (#1279) have their own operations', () => {
        const prepare = { action: 'prepareRequest', serviceId: 's', requirementId: 'r', id: 'x', version: '1', topics: ['mfa'] };
        expect(operationName(normaliseHealthCommand(prepare))).toBe('health.request.read');
        expect(operationName(normaliseHealthCommand({ ...prepare, action: 'confirmRequest', confirmed: true, review: {} }))).toBe('health.request.write');
        expect(operationName(normaliseHealthCommand({ action: 'read', serviceId: 's', documentId: 'd' }))).toBe('health.pack.read');
        expect(() => normaliseHealthCommand({ ...prepare, days: 7 })).toThrow(expect.objectContaining({ code: 'health_proof_selection_invalid' }));
    });
});
