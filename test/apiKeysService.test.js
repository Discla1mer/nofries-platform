'use strict';

const { normaliseApiKeyCommand, tokenDigest, TOKEN, EXPIRY_DAYS } = require('../api/shared/apiKeys/apiKeysService');

describe('API v1 key commands (#1409)', () => {
    test('list, create and revoke each have one fixed shape', () => {
        expect(normaliseApiKeyCommand(undefined)).toBeNull();
        expect(normaliseApiKeyCommand({ action: 'create', label: '  Power BI  ', expiresInDays: 90 }))
            .toEqual({ action: 'create', label: 'Power BI', expiresInDays: 90 });
        const keyId = '11111111-1111-4111-8111-111111111111';
        expect(normaliseApiKeyCommand({ action: 'revoke', keyId })).toEqual({ action: 'revoke', keyId });
        for (const input of [null, [], 'create', { action: 'create', label: 'x', expiresInDays: 400 }, { action: 'create', label: '', expiresInDays: 30 },
            { action: 'create', label: 'x'.repeat(61), expiresInDays: 30 }, { action: 'create', label: 'tab\there', expiresInDays: 30 },
            { action: 'create', label: 'x', expiresInDays: 30, scope: 'write' }, { action: 'revoke', keyId: 'nope' }, { action: 'rotate', keyId }]) {
            expect(() => normaliseApiKeyCommand(input)).toThrow(expect.objectContaining({ code: 'api_key_input_invalid', statusCode: 400 }));
        }
        expect(EXPIRY_DAYS.every(days => days <= 365)).toBe(true);
    });
    test('tokens are prefixed 256-bit secrets and only their digest is kept', () => {
        expect(TOKEN.test('nfk_' + 'A'.repeat(43))).toBe(true);
        expect(TOKEN.test('A'.repeat(43))).toBe(false);
        expect(tokenDigest('nfk_' + 'A'.repeat(43))).toMatch(/^[0-9a-f]{64}$/);
    });
});
