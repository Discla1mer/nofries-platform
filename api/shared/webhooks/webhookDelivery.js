'use strict';

// One signed webhook POST to a customer endpoint (#1419, docs/webhooks.md).
// The address must be HTTPS on the default port to a DNS name. Every DNS answer must
// be a public unicast address; the request then connects only to the checked address
// (no second lookup), with TLS verified against the name, no redirects, a 10 second
// limit for the lookup and request together, and at most 4 KB of the answer read. Only the status code is returned.
const dns = require('node:dns');
const https = require('node:https');
const net = require('node:net');

// Same shape as the 0057 CHECK constraint.
const URL_SHAPE = /^https:\/\/([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?(\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*)?(\?[A-Za-z0-9._~!$&'()*+,;=:@%/?-]*)?$/;
const MAX_URL = 500;
const TIMEOUT_MS = 10000;
const MAX_ANSWER_BYTES = 4096;

// Separate lists: a BlockList matches IPv4 addresses against ::ffff:0:0/96.
const BLOCKED = { ipv4: new net.BlockList(), ipv6: new net.BlockList() };
for (const [address, prefix] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
    ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
    ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
    // Azure platform endpoint (DNS, health probes, wire server): public-looking but internal.
    ['168.63.129.16', 32]
]) BLOCKED.ipv4.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [
    ['::', 128], ['::1', 128], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64],
    ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]
]) BLOCKED.ipv6.addSubnet(address, prefix, 'ipv6');

const fail = code => { const error = new Error(code); error.code = code; throw error; };

// The stored form of an admin's address, or a refusal.
function endpointUrl(input) {
    if (typeof input !== 'string' || input.length === 0 || input.length > MAX_URL) fail('webhook_url_invalid');
    let url;
    try { url = new URL(input.trim()); } catch { fail('webhook_url_invalid'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || input.includes('#') ||
        net.isIP(url.hostname.replace(/^\[|\]$/g, '')) !== 0) fail('webhook_url_invalid');
    const href = url.href;
    if (href.length > MAX_URL || !URL_SHAPE.test(href)) fail('webhook_url_invalid');
    return href;
}

function publicAddress(address, family) {
    const type = family === 6 ? 'ipv6' : family === 4 ? 'ipv4' : null;
    return !!type && net.isIP(address) === family && !BLOCKED[type].check(address, type);
}

function createWebhookDelivery({ lookup = dns.promises.lookup, request = https.request, timeoutMs = TIMEOUT_MS } = {}) {
    async function resolve(hostname) {
        let answers;
        try { answers = await lookup(hostname, { all: true, verbatim: true }); } catch { fail('webhook_dns_failed'); }
        if (!Array.isArray(answers) || answers.length === 0) fail('webhook_dns_failed');
        // One private answer refuses the whole name, so a mixed answer cannot be raced.
        if (!answers.every(answer => answer && publicAddress(answer.address, answer.family))) fail('webhook_address_refused');
        return answers[0];
    }

    return async function deliver({ url, headers, body }) {
        const href = endpointUrl(url);
        if (typeof body !== 'string' || !headers || typeof headers !== 'object') fail('webhook_event_invalid');
        const target = new URL(href);
        // One deadline for the whole attempt: the lookup spends from the same budget as the request.
        const started = performance.now();
        const timedOut = () => Object.assign(new Error('webhook_timeout'), { code: 'webhook_timeout' });
        let lookupTimer;
        const pinned = await Promise.race([resolve(target.hostname),
            new Promise((_, reject) => { lookupTimer = setTimeout(() => reject(timedOut()), timeoutMs); })])
            .finally(() => clearTimeout(lookupTimer));
        const remaining = timeoutMs - (performance.now() - started);
        if (remaining <= 0) throw timedOut();
        return new Promise((done, reject) => {
            let settled = false;
            const finish = (error, value) => {
                if (settled) return;
                settled = true; clearTimeout(timer);
                if (error) reject(error); else done(value);
            };
            const outgoing = request({
                protocol: 'https:', hostname: target.hostname, servername: target.hostname, port: 443,
                path: target.pathname + target.search, method: 'POST', agent: false,
                // The checked address only; the name still verifies the certificate.
                lookup: (_name, options, callback) => options && options.all
                    ? callback(null, [{ address: pinned.address, family: pinned.family }])
                    : callback(null, pinned.address, pinned.family),
                headers: { ...headers, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body),
                    'user-agent': 'NoFries-Webhooks/1' }
            }, response => {
                let read = 0;
                response.on('data', chunk => {
                    read += chunk.length;
                    if (read > MAX_ANSWER_BYTES) response.destroy();
                });
                response.on('error', () => finish(null, { status: response.statusCode }));
                response.on('close', () => finish(null, { status: response.statusCode }));
                response.on('end', () => finish(null, { status: response.statusCode }));
            });
            const timer = setTimeout(() => { outgoing.destroy(); finish(timedOut()); }, remaining);
            outgoing.on('error', () => finish(Object.assign(new Error('webhook_connection_failed'), { code: 'webhook_connection_failed' })));
            outgoing.end(body);
        });
    };
}

const delivered = status => Number.isInteger(status) && status >= 200 && status < 300;

module.exports = { endpointUrl, publicAddress, createWebhookDelivery, delivered, MAX_ANSWER_BYTES };
