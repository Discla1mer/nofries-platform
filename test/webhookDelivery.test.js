'use strict';

const { EventEmitter } = require('node:events');
const { randomUUID, randomBytes } = require('node:crypto');
const { endpointUrl, publicAddress, createWebhookDelivery, delivered } = require('../api/shared/webhooks/webhookDelivery');
const { signingKey, endpointSecret, eventBody, signedHeaders, verify } = require('../api/shared/webhooks/webhookSigning');

describe('webhook endpoint addresses', () => {
    test('keeps HTTPS addresses to DNS names in their stored form', () => {
        expect(endpointUrl('https://Hooks.Example.test/nofries?x=1')).toBe('https://hooks.example.test/nofries?x=1');
        expect(endpointUrl(' https://hooks.example.test ')).toBe('https://hooks.example.test/');
    });
    test.each(['http://hooks.example.test/', 'https://user:pw@hooks.example.test/', 'https://hooks.example.test:8443/',
        'https://10.0.0.1/', 'https://0x7f.1/', 'https://[::1]/', 'https://localhost/', 'https://hooks.example.test/#x',
        'ftp://hooks.example.test/', 'https://hooks.example.test/' + 'a'.repeat(500), '', 42, null])('refuses %p', value => {
        expect(() => endpointUrl(value)).toThrow('webhook_url_invalid');
    });
    test.each([['8.8.8.8', 4], ['2606:4700::1111', 6]])('allows public %s', (address, family) => expect(publicAddress(address, family)).toBe(true));
    test.each([['127.0.0.1', 4], ['10.1.2.3', 4], ['172.20.0.1', 4], ['192.168.1.1', 4], ['169.254.169.254', 4], ['100.64.0.1', 4],
        ['168.63.129.16', 4], ['0.0.0.0', 4], ['224.0.0.1', 4], ['255.255.255.255', 4], ['198.18.0.1', 4],
        ['::1', 6], ['::ffff:127.0.0.1', 6], ['fe80::1', 6], ['fd00::1', 6], ['64:ff9b::a00:1', 6], ['2002:a00:1::', 6],
        ['2001:db8::1', 6], ['ff02::1', 6], ['8.8.8.8', 6], ['2606:4700::1111', 4]])('refuses %s (family %s)', (address, family) => {
        expect(publicAddress(address, family)).toBe(false);
    });
});

describe('webhook delivery', () => {
    function fakeRequest({ status = 204, answer = Buffer.alloc(0), hang = false, error = null } = {}) {
        const calls = [];
        const request = (options, onResponse) => {
            const outgoing = new EventEmitter();
            calls.push({ options, outgoing });
            outgoing.destroy = () => { outgoing.destroyed = true; };
            outgoing.end = body => {
                outgoing.body = body;
                if (error) return setImmediate(() => outgoing.emit('error', new Error(error)));
                if (hang) return;
                const response = new EventEmitter();
                response.statusCode = status;
                response.destroy = () => { response.destroyed = true; response.emit('close'); };
                onResponse(response);
                setImmediate(() => {
                    for (let at = 0; at < answer.length && !response.destroyed; at += 1024) response.emit('data', answer.subarray(at, at + 1024));
                    if (!response.destroyed) response.emit('end');
                });
            };
            return outgoing;
        };
        return { calls, request };
    }
    const lookupTo = answers => async () => answers;
    const send = deliver => deliver({ url: 'https://hooks.example.test/in?a=1', headers: { 'webhook-id': 'x' }, body: '{"type":"webhook.test"}' });

    test('posts once to the checked address with TLS bound to the name', async () => {
        const fake = fakeRequest();
        const deliver = createWebhookDelivery({ lookup: lookupTo([{ address: '93.184.216.34', family: 4 }]), request: fake.request });
        await expect(send(deliver)).resolves.toEqual({ status: 204 });
        const [{ options, outgoing }] = fake.calls;
        expect(options).toMatchObject({ hostname: 'hooks.example.test', servername: 'hooks.example.test', port: 443, path: '/in?a=1', method: 'POST', agent: false });
        expect(options.headers).toMatchObject({ 'webhook-id': 'x', 'content-type': 'application/json', 'content-length': 23 });
        expect(outgoing.body).toBe('{"type":"webhook.test"}');
        const pinned = [];
        options.lookup('rebound.example.test', {}, (error, address, family) => pinned.push([error, address, family]));
        options.lookup('rebound.example.test', { all: true }, (error, list) => pinned.push([error, list]));
        expect(pinned).toEqual([[null, '93.184.216.34', 4], [null, [{ address: '93.184.216.34', family: 4 }]]]);
    });
    test('refuses a name with any private answer, and failed lookups', async () => {
        const fake = fakeRequest();
        for (const answers of [[{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }], [{ address: '::1', family: 6 }], []]) {
            await expect(send(createWebhookDelivery({ lookup: lookupTo(answers), request: fake.request })))
                .rejects.toMatchObject({ code: answers.length ? 'webhook_address_refused' : 'webhook_dns_failed' });
        }
        await expect(send(createWebhookDelivery({ lookup: async () => { throw new Error('ENOTFOUND'); }, request: fake.request })))
            .rejects.toMatchObject({ code: 'webhook_dns_failed' });
        expect(fake.calls).toEqual([]);
    });
    test('stops reading large answers, times out and reports connection failures by code only', async () => {
        const lookup = lookupTo([{ address: '93.184.216.34', family: 4 }]);
        const big = fakeRequest({ status: 200, answer: Buffer.alloc(64 * 1024) });
        await expect(send(createWebhookDelivery({ lookup, request: big.request }))).resolves.toEqual({ status: 200 });
        const slow = fakeRequest({ hang: true });
        await expect(send(createWebhookDelivery({ lookup, request: slow.request, timeoutMs: 20 }))).rejects.toMatchObject({ code: 'webhook_timeout' });
        expect(slow.calls[0].outgoing.destroyed).toBe(true);
        // A lookup that stalls spends the same deadline, and nothing is sent.
        const stalled = fakeRequest({ status: 200 });
        await expect(send(createWebhookDelivery({ lookup: () => new Promise(() => {}), request: stalled.request, timeoutMs: 20 })))
            .rejects.toMatchObject({ code: 'webhook_timeout' });
        expect(stalled.calls).toEqual([]);
        const broken = fakeRequest({ error: 'connect ECONNREFUSED 93.184.216.34:443' });
        await expect(send(createWebhookDelivery({ lookup, request: broken.request }))).rejects.toThrow(/^webhook_connection_failed$/);
    });
    test('only 2xx counts as delivered', () => {
        expect([200, 204, 299].every(delivered)).toBe(true);
        expect([undefined, 199, 301, 302, 404, 500].some(delivered)).toBe(false);
    });
});

describe('webhook signing', () => {
    const key = randomBytes(32);
    const env = { NOFRIES_WEBHOOK_SIGNING_KEY: key.toString('base64') };
    test('reads the deployment key only when it has at least 32 bytes', () => {
        expect(signingKey(env).equals(key)).toBe(true);
        expect(signingKey({ NOFRIES_WEBHOOK_SIGNING_KEY: key.toString('base64url') }).equals(key)).toBe(true);
        for (const value of [undefined, '', randomBytes(16).toString('base64'), 'not base64!', 'a'.repeat(600)]) {
            expect(signingKey({ NOFRIES_WEBHOOK_SIGNING_KEY: value })).toBeNull();
        }
    });
    test('derives a stable secret per endpoint and version, and receivers can verify', () => {
        const endpointId = randomUUID(), eventId = randomUUID(), now = new Date('2026-12-09T05:00:00Z');
        const secret = endpointSecret(key, endpointId, 1);
        expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
        expect(endpointSecret(key, endpointId, 1)).toBe(secret);
        expect(endpointSecret(key, endpointId, 2)).not.toBe(secret);
        expect(endpointSecret(randomBytes(32), endpointId, 1)).not.toBe(secret);
        const body = eventBody({ type: 'assessment.updated', occurredAt: now, organisationId: 'org-1', module: 'cyber_security' });
        expect(JSON.parse(body)).toEqual({ type: 'assessment.updated', timestamp: '2026-12-09T05:00:00.000Z', data: { organisationId: 'org-1', module: 'cyber_security' } });
        const headers = signedHeaders(key, { endpointId, secretVersion: 1, eventId, body, now });
        expect(headers).toMatchObject({ 'webhook-id': eventId, 'webhook-timestamp': String(now.getTime() / 1000) });
        expect(verify(secret, headers, body, { now })).toBe(true);
        expect(verify(secret, headers, body + ' ', { now })).toBe(false);
        expect(verify(endpointSecret(key, endpointId, 2), headers, body, { now })).toBe(false);
        expect(verify(secret, headers, body, { now: new Date(now.getTime() + 301000) })).toBe(false);
        expect(verify(secret, { ...headers, 'webhook-signature': 'v1,old ' + headers['webhook-signature'] }, body, { now })).toBe(true);
    });
    test('refuses malformed events and secrets', () => {
        const now = new Date();
        for (const event of [{ type: 'secrets.read' }, { occurredAt: new Date('x') }, { organisationId: 'bad id' }, { module: 'Bad-Module' }]) {
            expect(() => eventBody({ type: 'webhook.test', occurredAt: now, organisationId: 'org-1', module: 'overview', ...event })).toThrow('webhook_event_invalid');
        }
        expect(() => endpointSecret(key, 'not-a-uuid', 1)).toThrow('webhook_secret_invalid');
        expect(() => endpointSecret(key, randomUUID(), 0)).toThrow('webhook_secret_invalid');
        expect(() => endpointSecret(Buffer.alloc(8), randomUUID(), 1)).toThrow('webhook_key_unavailable');
        expect(() => signedHeaders(key, { endpointId: randomUUID(), secretVersion: 1, eventId: 'x', body: '{}' })).toThrow('webhook_event_invalid');
    });
});
