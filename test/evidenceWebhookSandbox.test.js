'use strict';
const { endpoint, types, createSandbox } = require('../examples/evidence-webhooks/sandbox');
const now = Date.parse('2026-12-08T00:00:00.000Z');
function fixture(organisationId = 'sandbox-workshop') {
    let time = now;
    const port = createSandbox({ organisationId, clock: () => time });
    return { port, advance(ms) { time += ms; }, confirm: () => port.confirm(endpoint, true) };
}

test.each(types)('%s sends one bounded synthetic event and suppresses repeats', type => {
    const f = fixture(); f.confirm();
    const value = f.port.event(type), delivery = f.port.prepare(value);
    expect(delivery.method).toBe('POST');
    expect(delivery.headers['webhook-id']).toBe(value.id);
    expect(delivery.headers['webhook-signature']).toMatch(/^v1,/);
    expect(Object.keys(JSON.parse(delivery.body)).sort()).toEqual(['id','mode','occurredAt','organisationId','resourceId','schemaVersion','tenantId','type']);
    expect(f.port.receive(delivery)).toEqual({ result: 'accepted', type });
    expect(f.port.receive(delivery)).toEqual({ result: 'duplicate', type });
});
test('rejects other endpoints, free plans and missing confirmation without sending', () => {
    const f = fixture();
    expect(() => f.port.confirm('https://other.invalid/', true)).toThrow();
    expect(() => f.port.confirm(endpoint, false)).toThrow();
    expect(() => f.port.prepare(f.port.event(types[0]))).toThrow();
    expect(() => fixture('sandbox-free').confirm()).toThrow();
});
test('authenticates the exact body, timestamp and event id before accepting', () => {
    const f = fixture(); f.confirm();
    const make = () => f.port.prepare(f.port.event(types[0]));
    const body = make(); body.body = Buffer.concat([body.body, Buffer.from(' ')]);
    const time = make(); time.headers['webhook-timestamp'] = String(now / 1000 - 1);
    const id = make(); id.headers['webhook-id'] = make().headers['webhook-id'];
    for (const delivery of [body, time, id]) expect(() => f.port.receive(delivery)).toThrow('sandbox_webhook_rejected');
    const old = make(); f.advance(301000);
    expect(() => f.port.receive(old)).toThrow('sandbox_webhook_rejected');
});
test('scope, destination and stop/reconnect isolate synthetic subscriptions', () => {
    const a = fixture(), b = fixture('sandbox-studio'); a.confirm(); b.confirm();
    const value = a.port.event(types[2]), delivery = a.port.prepare(value);
    expect(b.port.event(types[2]).tenantId).not.toBe(value.tenantId);
    expect(() => b.port.prepare(value)).toThrow();
    expect(() => b.port.receive(delivery)).toThrow();
    expect(() => a.port.receive({ ...delivery, destination: endpoint + '?other' })).toThrow();
    expect(() => a.port.prepare({ ...value, notes: 'unused synthetic text' })).toThrow();
    expect(() => a.port.prepare({ ...value, tenantId: 'different-tenant' })).toThrow();
    expect(a.port.receive(delivery).result).toBe('accepted');
    a.port.disconnect();
    expect(() => a.port.receive(delivery)).toThrow();
    expect(() => a.port.prepare(value)).toThrow();
    a.confirm();
    expect(() => a.port.receive(delivery)).toThrow();
    expect(a.port.receive(a.port.prepare(value)).result).toBe('duplicate');
});
