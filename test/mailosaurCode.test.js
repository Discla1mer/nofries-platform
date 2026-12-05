'use strict';
// No network and no key: the persona-test helper's parsing and inbox guard only.
const { checkAddress, newAddress, extractCode, waitForCode } = require('../scripts/persona/mailosaur-code.cjs');

const SERVER = 'abc123';

test('only addresses in the one test inbox are accepted', () => {
    expect(checkAddress('Persona-1.x@abc123.mailosaur.net', SERVER)).toBe('persona-1.x@abc123.mailosaur.net');
    for (const bad of ['someone@nofries.nz', 'p@other1.mailosaur.net', 'p@abc123.mailosaur.net.evil.test', '']) {
        expect(() => checkAddress(bad, SERVER)).toThrow(/test inbox/);
    }
    expect(() => checkAddress('p@abc123.mailosaur.net', '')).toThrow(/MAILOSAUR_SERVER_ID/);
});

test('new addresses are labelled, timestamped and inside the inbox', () => {
    const address = newAddress('Persona 3!', SERVER, new Date('2026-12-05T22:15:09Z'));
    expect(address).toBe('persona-3.20261205t221509@abc123.mailosaur.net');
    expect(checkAddress(address, SERVER)).toBe(address);
});

test('codes come from Mailosaur codes first, then the body', () => {
    expect(extractCode({ text: { codes: [{ value: '12345678' }], body: 'ignored 99999999' } }, 8)).toBe('12345678');
    expect(extractCode({ text: { body: 'Ref 2026. Your verification code is: 48213307. It expires in 10 minutes.' } }, 8)).toBe('48213307');
    expect(extractCode({ html: { body: '<p>Account verification code:</p><p><b>731 9</b></p><td>55120934</td>' } })).toBe('55120934');
    expect(extractCode({ text: { body: 'Code 123456' } }, 8)).toBeNull();
    expect(extractCode({}, 8)).toBeNull();
});

test('waits for the newest matching email and never sends the key anywhere but Mailosaur', async () => {
    const calls = [];
    const replies = [{ items: [] }, { items: [{ id: 'old', received: '2026-12-05T22:00:00Z' }, { id: 'new', received: '2026-12-05T22:01:00Z' }] },
        { subject: 'Your code', received: '2026-12-05T22:01:00Z', text: { body: 'Your code is 87654321' } }];
    const original = global.fetch;
    global.fetch = async (url, options) => { calls.push({ url, options }); return { ok: true, json: async () => replies.shift() }; };
    try {
        const code = await waitForCode({ to: 'p@abc123.mailosaur.net', since: '2026-12-05T21:59:00Z', digits: 8, apiKey: 'test-key', serverId: SERVER, sleep: async () => {} });
        expect(code).toBe('87654321');
    } finally { global.fetch = original; }
    expect(calls.map(call => call.url.split('?')[0])).toEqual(['https://mailosaur.com/api/messages/search', 'https://mailosaur.com/api/messages/search', 'https://mailosaur.com/api/messages/new']);
    expect(JSON.parse(calls[0].options.body)).toEqual({ sentTo: 'p@abc123.mailosaur.net' });
    expect(calls[0].url).toContain('receivedAfter=2026-12-05T21%3A59%3A00.000Z');
});
