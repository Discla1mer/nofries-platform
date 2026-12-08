'use strict';

const { createHmac, randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const { resolveAssessmentAccess, resolveEvidenceAccess } = require('../../api/shared/appLifecycle/dashboardResourceAuthority');
const { tuples, sameTuple } = require('../../api/shared/appLifecycle/paidFrameworkDecisions');
const { evidenceFixture, SUBJECT } = require('../../test/fixtures/evidenceMetadataFixture');

const endpoint = 'https://receiver.invalid/nofries/events';
const types = Object.freeze(['action.overdue', 'evidence.expired', 'setting.changed']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const tolerance = 300;
function reject() { throw Error('sandbox_webhook_rejected'); }
function sign(key, id, timestamp, body) {
    return createHmac('sha256', key).update(id + '.' + timestamp + '.').update(body).digest();
}

function createSandbox({ organisationId = 'sandbox-workshop', clock = Date.now } = {}) {
    if (!['sandbox-workshop', 'sandbox-studio', 'sandbox-free'].includes(organisationId)) reject();
    const startedAt = new Date(clock()).toISOString();
    const tenantId = organisationId === 'sandbox-studio' ? 'synthetic-studio-tenant' : 'synthetic-workshop-tenant';
    const authority = evidenceFixture({ organisationId, now: startedAt, tenantId, modules: ['overview', 'cyber_security', 'evidence'] });
    if (organisationId !== 'sandbox-free') {
        authority.flags.frameworks.push(...tuples);
        authority.entitlementState.grants[0].frameworks.push(...tuples);
    }
    const context = { scope: authority.scope, identity: { subjectKey: SUBJECT }, resolvedAt: startedAt };
    let secret;
    const received = new Map();
    function authorize() {
        try {
            const at = new Date(clock()).toISOString();
            resolveAssessmentAccess(authority, context, 'assessment.write', at, rows =>
                tuples.every(t => rows.some(r => sameTuple(t, r))));
            resolveEvidenceAccess(authority, context, at, 'evidence.link');
        } catch { reject(); }
    }
    function confirm(destination, confirmed) {
        authorize();
        if (destination !== endpoint || confirmed !== true) reject();
        if (!secret) secret = randomBytes(32);
    }
    function disconnect() {
        if (secret) secret.fill(0);
        secret = null;
    }
    function event(type) {
        if (!types.includes(type)) reject();
        return { schemaVersion: 1, mode: 'synthetic', ...context.scope, id: randomUUID(), type,
            resourceId: randomUUID(), occurredAt: new Date(clock()).toISOString() };
    }
    function validate(value) {
        if (!value || Object.keys(value).length !== 8 || value.schemaVersion !== 1 || value.mode !== 'synthetic' ||
            value.tenantId !== context.scope.tenantId || value.organisationId !== organisationId ||
            typeof value.id !== 'string' || typeof value.resourceId !== 'string' || typeof value.occurredAt !== 'string' ||
            !types.includes(value.type) || !uuid.test(value.id) || !uuid.test(value.resourceId)) reject();
        const at = Date.parse(value.occurredAt);
        if (!Number.isFinite(at) || new Date(at).toISOString() !== value.occurredAt || at > clock() || clock() - at > tolerance * 1000) reject();
    }
    function prepare(value) {
        authorize();
        if (!secret) reject();
        validate(value);
        const timestamp = String(Math.floor(clock() / 1000));
        const body = Buffer.from(JSON.stringify({ schemaVersion: 1, mode: 'synthetic', ...context.scope,
            id: value.id, type: value.type, resourceId: value.resourceId, occurredAt: value.occurredAt }));
        return { method: 'POST', destination: endpoint, body, headers: { 'webhook-id': value.id,
            'webhook-timestamp': timestamp, 'webhook-signature': 'v1,' + sign(secret, value.id, timestamp, body).toString('base64') } };
    }
    function receive(delivery) {
        authorize();
        if (!secret || delivery?.destination !== endpoint || delivery.method !== 'POST' ||
            !Buffer.isBuffer(delivery.body) || delivery.body.length > 1024) reject();
        const id = delivery.headers?.['webhook-id'], timestamp = delivery.headers?.['webhook-timestamp'];
        const signature = delivery.headers?.['webhook-signature'];
        const now = Math.floor(clock() / 1000);
        if (typeof id !== 'string' || !uuid.test(id) || typeof timestamp !== 'string' || !/^\d{10}$/.test(timestamp) ||
            Math.abs(now - Number(timestamp)) > tolerance || typeof signature !== 'string' ||
            !/^v1,[A-Za-z0-9+/]{43}=$/.test(signature)) reject();
        const expected = sign(secret, id, timestamp, delivery.body);
        if (!timingSafeEqual(expected, Buffer.from(signature.slice(3), 'base64'))) reject();
        let value;
        try { value = JSON.parse(delivery.body.toString('utf8')); } catch { reject(); }
        validate(value);
        if (id !== value.id) reject();
        for (const [key, until] of received) if (until < now) received.delete(key);
        if (received.has(id)) return { result: 'duplicate', type: value.type };
        if (received.size >= 1000) reject();
        received.set(id, Math.max(now, Number(timestamp)) + tolerance + 1);
        return { result: 'accepted', type: value.type };
    }
    return { confirm, event, prepare, receive, disconnect };
}

if (require.main === module) {
    const sandbox = createSandbox();
    sandbox.confirm(endpoint, true);
    try {
        for (const type of types) {
            const delivery = sandbox.prepare(sandbox.event(type));
            console.log(JSON.stringify(sandbox.receive(delivery)));
            console.log(JSON.stringify(sandbox.receive(delivery)));
        }
    } finally { sandbox.disconnect(); }
}
module.exports = { endpoint, types, createSandbox };
