'use strict';

const host = require('../api/shared/obligations/reviewHost');

describe('monthly obligation review host (#1290)', () => {
    test('the server catalogue holds only published review editions in the profile vocabulary', () => {
        expect(host.PUBLISHED.map(edition => edition.id)).toEqual(expect.arrayContaining([
            'nz.privacy.review.indirect', 'nz.privacy.review.offshore', 'nz.privacy.review.requests',
            'nz.privacy.review.breach', 'nz.health.supplier-proof-review']));
        for (const edition of host.PUBLISHED) {
            expect(Object.keys(edition).sort()).toEqual(['citation', 'effectiveOn', 'id', 'requiredProof', 'sourceType', 'title', 'version']);
            expect(Object.isFrozen(edition)).toBe(true);
        }
    });
    test('decisions come from the pinned edition and the saved scope', () => {
        const ref = { id: 'nz.privacy.review.requests', version: '1' };
        expect(host.decide(ref, {}, '2026-12-10').status).toBe('unknown');
        expect(host.decide(ref, { dataKinds: ['personal'] }, '2026-12-10').status).toBe('applies');
        expect(host.decide(ref, { dataKinds: ['operational'] }, '2026-12-10').status).toBe('excluded');
        expect(host.decide({ id: 'nz.privacy.review.requests', version: '2' }, {}, '2026-12-10')).toBeNull();
    });
    test('commands have one fixed shape each, and only queue is a read', () => {
        expect(host.normaliseObligationCommand(undefined)).toBeNull();
        const queue = host.normaliseObligationCommand({ action: 'queue', cursor: { requirementId: 'a', id: 'b', version: 'c' } });
        expect(host.isWrite(queue)).toBe(false);
        expect(host.isWrite(null)).toBe(false);
        for (const input of [
            { action: 'scope', profile: {}, expectedRevision: null },
            { action: 'link', id: 'x', version: '1', requirementId: 'r' },
            { action: 'review', requirementId: 'r', id: 'x', version: '1', reviewId: 'n', expectedReviewId: null, observedOn: '2026-12-01' }
        ]) expect(host.isWrite(host.normaliseObligationCommand(input))).toBe(true);
        for (const input of [null, [], 'scope', { action: 'rules' }, { action: 'scope', profile: {} },
            { action: 'link', id: 'x', version: '1', requirementId: 'r', reviewer: 'someone' },
            { action: 'queue', cursor: null }, { action: 'queue', cursor: [] }]) {
            expect(() => host.normaliseObligationCommand(input)).toThrow(expect.objectContaining({ code: 'obligation_review_input_invalid', statusCode: 400 }));
        }
    });
});
