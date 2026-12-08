'use strict';
const { randomBytes } = require('node:crypto');
const { seal, open } = require('../api/shared/integrations/connectorTokenEnvelope');
const { example } = require('../scripts/preview-graph-mfa.cjs');
const token = Buffer.from('synthetic token, never an identity credential');

test('encrypted fixture token is scoped and randomized on each seal', () => {
    const key = randomBytes(32), scope = example().connection;
    const a = seal(key, scope, token), b = seal(key, scope, token);
    expect(a.equals(b)).toBe(false);
    expect(a.includes(token)).toBe(false);
    expect(open(key, scope, a)).toEqual(token);
    expect(open(key, scope, b)).toEqual(token);
    expect(() => open(randomBytes(32), scope, a)).toThrow('connector_token_unavailable');
});
test.each(['tenantId', 'organisationId', 'directoryId', 'applicationId', 'revision'])('rejects a different %s', property => {
    const scope = example().connection, key = randomBytes(32), envelope = seal(key, scope, token);
    scope[property] = property === 'revision' ? scope.revision + 1 : 'other';
    expect(() => open(key, scope, envelope)).toThrow('connector_token_unavailable');
});
test.each([0, 12, 28])('rejects altered envelope byte %s without returning plaintext', n => {
    const scope = example().connection, key = randomBytes(32), bytes = seal(key, scope, token);
    bytes[n] ^= 1;
    expect(() => open(key, scope, bytes)).toThrow('connector_token_unavailable');
});
