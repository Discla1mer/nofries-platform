'use strict';

const { createCipheriv, createDecipheriv, randomBytes } = require('node:crypto');

function invalid() { throw Error('connector_token_unavailable'); }
function bindingKey(scope) {
    const fields = [scope?.tenantId, scope?.organisationId, scope?.directoryId, scope?.applicationId];
    if (!fields.every(value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,180}$/.test(value)) ||
        !Number.isSafeInteger(scope.revision) || scope.revision < 1) invalid();
    return Buffer.from(JSON.stringify(['nofries-graph-delegated-token', 1, ...fields, scope.revision]));
}
function seal(key, scope, token) {
    if (!Buffer.isBuffer(key) || key.length !== 32 || !Buffer.isBuffer(token) || !token.length || token.length > 16384) invalid();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(bindingKey(scope));
    const ciphertext = Buffer.concat([cipher.update(token), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}
function open(key, scope, envelope) {
    let partial;
    try {
        if (!Buffer.isBuffer(key) || key.length !== 32 || !Buffer.isBuffer(envelope) ||
            envelope.length < 29 || envelope.length > 16412) invalid();
        const decipher = createDecipheriv('aes-256-gcm', key, envelope.subarray(0, 12));
        decipher.setAAD(bindingKey(scope));
        decipher.setAuthTag(envelope.subarray(12, 28));
        partial = decipher.update(envelope.subarray(28));
        return Buffer.concat([partial, decipher.final()]);
    } catch { invalid(); } finally { partial?.fill(0); }
}
module.exports = { seal, open };
