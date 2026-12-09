'use strict';

// Signed webhooks (#1419, docs/webhooks.md). Secrets are derived, never stored: each
// endpoint's secret is HMAC-SHA256(NOFRIES_WEBHOOK_SIGNING_KEY, "endpointId:version"),
// shown to the admin once as whsec_<base64>. Deliveries follow Standard Webhooks:
// webhook-id, webhook-timestamp (seconds) and webhook-signature "v1,<base64>" over
// "id.timestamp.body".
const { createHmac, timingSafeEqual } = require('node:crypto');

const EVENT_TYPES = Object.freeze(['webhook.test', 'assessment.updated', 'evidence.updated', 'actions.updated',
    'registers.updated', 'obligations.reviewed', 'health.updated']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const MODULE = /^[a-z][a-z0-9_]{0,39}$/;
const KEY_TEXT = /^[A-Za-z0-9+/_-]+={0,2}$/;
const MIN_KEY_BYTES = 32;

const fail = code => { const error = new Error(code); error.code = code; throw error; };

// The deployment key, or null when webhooks are not configured.
function signingKey(env = process.env) {
    const text = typeof env.NOFRIES_WEBHOOK_SIGNING_KEY === 'string' ? env.NOFRIES_WEBHOOK_SIGNING_KEY.trim() : '';
    if (!text || text.length > 512 || !KEY_TEXT.test(text)) return null;
    const bytes = Buffer.from(text.replaceAll('-', '+').replaceAll('_', '/'), 'base64');
    return bytes.length >= MIN_KEY_BYTES ? bytes : null;
}

function secretBytes(key, endpointId, version) {
    if (!Buffer.isBuffer(key) || key.length < MIN_KEY_BYTES) fail('webhook_key_unavailable');
    if (typeof endpointId !== 'string' || !UUID.test(endpointId) || !Number.isSafeInteger(version) || version < 1 || version > 1000) {
        fail('webhook_secret_invalid');
    }
    return createHmac('sha256', key).update(endpointId + ':' + version).digest();
}

// The value shown once to the admin.
function endpointSecret(key, endpointId, version) {
    return 'whsec_' + secretBytes(key, endpointId, version).toString('base64');
}

function signature(secret, id, timestamp, body) {
    return 'v1,' + createHmac('sha256', secret).update(id + '.' + timestamp + '.').update(body).digest('base64');
}

// The exact bytes sent: what changed, never the content.
function eventBody({ type, occurredAt, organisationId, module }) {
    if (!EVENT_TYPES.includes(type) || !(occurredAt instanceof Date) || !Number.isFinite(occurredAt.getTime()) ||
        typeof organisationId !== 'string' || !IDENTIFIER.test(organisationId) || typeof module !== 'string' || !MODULE.test(module)) {
        fail('webhook_event_invalid');
    }
    return JSON.stringify({ type, timestamp: occurredAt.toISOString(), data: { organisationId, module } });
}

// Headers for one attempt of one event. A retry keeps the id and signs the new time.
function signedHeaders(key, { endpointId, secretVersion, eventId, body, now = new Date() }) {
    if (typeof eventId !== 'string' || !UUID.test(eventId) || typeof body !== 'string') fail('webhook_event_invalid');
    const timestamp = String(Math.floor(now.getTime() / 1000));
    return { 'webhook-id': eventId, 'webhook-timestamp': timestamp,
        'webhook-signature': signature(secretBytes(key, endpointId, secretVersion), eventId, timestamp, body) };
}

// Reference receiver check, used by tests and documentation examples.
function verify(secretText, headers, body, { now = new Date(), toleranceSeconds = 300 } = {}) {
    if (typeof secretText !== 'string' || !secretText.startsWith('whsec_')) return false;
    const secret = Buffer.from(secretText.slice(6), 'base64');
    const id = headers['webhook-id'], timestamp = headers['webhook-timestamp'], sent = headers['webhook-signature'];
    if (typeof id !== 'string' || typeof timestamp !== 'string' || !/^\d{1,12}$/.test(timestamp) || typeof sent !== 'string') return false;
    if (Math.abs(Math.floor(now.getTime() / 1000) - Number(timestamp)) > toleranceSeconds) return false;
    const expected = Buffer.from(signature(secret, id, timestamp, body));
    return sent.split(' ').some(candidate => {
        const value = Buffer.from(candidate);
        return value.length === expected.length && timingSafeEqual(value, expected);
    });
}

module.exports = { EVENT_TYPES, signingKey, endpointSecret, eventBody, signedHeaders, verify };
