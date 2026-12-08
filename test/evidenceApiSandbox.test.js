'use strict';
const request = require('supertest');
const { createSandbox } = require('../examples/evidence-api-v1/sandbox');
const org = 'sandbox-workshop';
const path = id => '/api/v1/organisations/' + id + '/evidence';
const read = (s, key, id = org) => request(s.handler).get(path(id)).set('Authorization', 'Bearer ' + key.bearer);

test('HTTP sandbox returns only scoped aggregates with explicit synthetic provenance', async () => {
    const s = createSandbox(), key = s.issue(org);
    const res = await read(s, key).expect(200);
    expect(res.body).toEqual({ version: 1, organisationId: org, mode: 'synthetic', source: 'Sandbox fixture',
        lastReadAt: expect.any(String), mfaCapable: 18, total: 20 });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-ratelimit-remaining']).toBeUndefined();
    expect(res.text).not.toContain(key.bearer);
    expect(() => s.issue('sandbox-free')).toThrow('sandbox_key_unavailable');
    expect(() => s.issue('real-account')).toThrow('sandbox_key_unavailable');
    await read(s, key, 'sandbox-studio').expect(403);
    await read(s, key, 'sandbox-free').expect(403);
    await read(s, key, 'unknown').expect(404);
    const studio = s.issue('sandbox-studio');
    await read(s, studio, org).expect(403);
    expect((await read(s, studio, 'sandbox-studio')).body.mfaCapable).toBe(5);
});
test('revocation is organisation scoped, immediate and invisible to other keys', async () => {
    const s = createSandbox(), a = s.issue(org), b = s.issue(org);
    expect(s.revoke('sandbox-studio', a.keyId)).toBe(false);
    await read(s, a).expect(200);
    expect(s.revoke(org, a.keyId)).toBe(true);
    await read(s, a).expect(401);
    await read(s, b).expect(200);
});
test('rejects missing, altered, expired or query keys and write methods', async () => {
    let now = Date.now();
    const s = createSandbox(() => now), key = s.issue(org);
    await request(s.handler).get(path(org)).expect(401);
    await read(s, { bearer: key.bearer.slice(0, -1) + (key.bearer.endsWith('A') ? 'B' : 'A') }).expect(401);
    await request(s.handler).get(path(org) + '?key=synthetic').expect(404);
    for (const method of ['post', 'put', 'patch', 'delete']) {
        await request(s.handler)[method](path(org)).set('Authorization', 'Bearer ' + key.bearer).expect(405);
    }
    now += 3600000;
    await read(s, key).expect(401);
});
test('enforces key and shared organisation budgets through the HTTP entry point', async () => {
    const s = createSandbox(), a = s.issue(org), b = s.issue(org), c = s.issue(org);
    for (let i = 0; i < 10; i++) await read(s, a).expect(200);
    // A successful shared budget cannot advertise more capacity than remains on the key.
    const refused = await read(s, a).expect(429);
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    for (let i = 0; i < 10; i++) await read(s, b).expect(200);
    await read(s, c).expect(429);
    await read(s, s.issue('sandbox-studio'), 'sandbox-studio').expect(200);
});

test('a current organisation key reads an older sample as unknown at seven days', async () => {
    const now = Date.now(), observed = now - 7 * 86400000;
    const s = createSandbox(() => now, observed);
    const result = await read(s, s.issue(org)).expect(200);
    expect(result.body).toMatchObject({ lastReadAt: new Date(observed).toISOString(), mfaCapable: null, total: null });
});
