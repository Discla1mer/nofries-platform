'use strict';
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { MemoryBrowserSessionStore, AzureBlobBrowserSessionStore } = require('../api/shared/browserSessionStore');

const id = Buffer.alloc(32, 31).toString('base64url');
const state = Buffer.alloc(32, 32).toString('base64url');
const record = purpose => ({ v: 1, kind: 'oidc_transaction', state,
    customerProviderKey: 'a'.repeat(64), customerTransport: 'external', ...(purpose ? { customerPurpose: purpose } : {}) });
function azure(initial) {
    const calls = []; let current = initial, locked = false, ambiguousDelete = false;
    const missing = () => Object.assign(new Error('synthetic missing'), { statusCode: 404 });
    const blob = {
        getBlobLeaseClient: leaseId => ({ async acquireLease() {
            calls.push('lease');
            if (!current) throw missing();
            if (locked) throw Object.assign(new Error('synthetic contention'), { statusCode: 409 });
            locked = true; return { leaseId };
        }, async releaseLease() { calls.push('release'); locked = false; } }),
        async download() {
            calls.push('read'); if (!current) throw missing();
            return { readableStreamBody: Readable.from([Buffer.from(JSON.stringify(current))]) };
        },
        async delete() {
            calls.push('delete'); current = null; locked = false;
            if (ambiguousDelete) throw new Error('synthetic response lost after delete');
        }
    };
    return { store: new AzureBlobBrowserSessionStore({ containerClient: {
        getProperties: async () => ({}), getBlockBlobClient: () => blob
    } }), calls, loseDeleteResponse() { ambiguousDelete = true; } };
}

for (const purpose of [undefined, 'retained_read']) {
    test(`memory consumption preserves a competing ${purpose || 'ordinary'} transaction`, async () => {
        const store = new MemoryBrowserSessionStore(), value = record(purpose);
        await store.createTransaction(id, value);
        assert.deepEqual(await store.consumeTransaction(id, state, purpose ? undefined : 'retained_read'), { matched: false, record: null });
        assert.equal(store.transactions.size, 1);
        assert.deepEqual(await store.consumeTransaction(id, state, purpose), { matched: true, record: value });
        assert.equal(await store.consumeTransaction(id, state, purpose), null);
    });
    test(`Azure purpose mismatch releases its lease; genuine ${purpose || 'ordinary'} consumption is one use`, async () => {
        const value = record(purpose), h = azure(value);
        assert.deepEqual(await h.store.consumeTransaction(id, state, purpose ? undefined : 'retained_read'), { matched: false, record: null });
        assert.deepEqual(h.calls, ['lease', 'read', 'release']);
        const results = await Promise.all([h.store.consumeTransaction(id, state, purpose), h.store.consumeTransaction(id, state, purpose)]);
        assert.deepEqual(results.filter(Boolean), [{ matched: true, record: value }]);
        assert.equal(results.filter(v => v === null).length, 1);
        assert.equal(h.calls.filter(v => v === 'delete').length, 1);
    });
}

test('setup cancellation does not lease or delete a retained transaction', async () => {
    const h = azure(record('retained_read'));
    assert.equal(await h.store.cancelTransaction(id, { customerTransport: 'external', customerProviderKey: 'a'.repeat(64) }), false);
    assert.deepEqual(h.calls, ['read']);
    assert.equal((await h.store.consumeTransaction(id, state, 'retained_read')).matched, true);
});

test('uncertain Azure deletion returns no transaction and cannot replay the provider exchange', async () => {
    const h = azure(record('retained_read')); h.loseDeleteResponse();
    await assert.rejects(h.store.consumeTransaction(id, state, 'retained_read'), { code: 'browser_auth_store_unavailable' });
    assert.equal(await h.store.consumeTransaction(id, state, 'retained_read'), null);
    assert.equal(h.calls.filter(v => v === 'delete').length, 1);
});

test('unknown consumption purposes are refused before storage effects', async () => {
    const h = azure(record('retained_read'));
    await assert.rejects(h.store.consumeTransaction(id, state, 'dashboard'), { code: 'browser_auth_store_record_invalid' });
    assert.deepEqual(h.calls, []);
});

// #734: sign-out epochs are written with ETag conditions and retried on a lost race.
test('Azure epoch updates are conditional, retry a lost race, and refuse a malformed record', async () => {
    let current = null, etag = 0, raceOnce = true; const uploads = [];
    const missing = Object.assign(new Error('synthetic missing'), { statusCode: 404, code: 'BlobNotFound' });
    const blob = {
        async download() { if (!current) throw missing; return { etag: 'e' + etag, readableStreamBody: Readable.from([Buffer.from(JSON.stringify(current))]) }; },
        async uploadData(body, options) {
            uploads.push(options.conditions);
            const ok = options.conditions.ifNoneMatch === '*' ? !current : options.conditions.ifMatch === 'e' + etag;
            if (raceOnce && current) { raceOnce = false; throw Object.assign(new Error('synthetic race'), { statusCode: 412 }); }
            if (!ok) throw Object.assign(new Error('synthetic condition'), { statusCode: 412 });
            current = JSON.parse(body.toString('utf8')); etag += 1;
        }
    };
    const store = new AzureBlobBrowserSessionStore({ containerClient: { getProperties: async () => ({}), getBlockBlobClient: () => blob } });
    const base = { v: 1, kind: 'sign_out_epoch', notBefore: 0, keepSessionDigest: null, lastSignInAt: 5, previousSignInAt: null };
    assert.equal(await store.loadSignOutEpoch(id), null);
    assert.deepEqual(await store.updateSignOutEpoch(id, existing => { assert.equal(existing, null); return base; }), base);
    assert.deepEqual(uploads.pop(), { ifNoneMatch: '*' });
    const next = await store.updateSignOutEpoch(id, existing => ({ ...existing, notBefore: 9, keepSessionDigest: id }));
    assert.equal(next.notBefore, 9);
    assert.deepEqual(uploads, [{ ifMatch: 'e1' }, { ifMatch: 'e1' }]);
    assert.deepEqual(await store.loadSignOutEpoch(id), next);
    await assert.rejects(store.updateSignOutEpoch(id, existing => ({ ...existing, extra: true })), { code: 'browser_auth_store_record_invalid' });
    current = { ...next, notBefore: -1 };
    await assert.rejects(store.loadSignOutEpoch(id), { code: 'browser_auth_store_record_invalid' });
});

test('memory epochs validate keys and records', async () => {
    const store = new MemoryBrowserSessionStore();
    await assert.rejects(store.loadSignOutEpoch('short'), { code: 'browser_auth_store_identifier_invalid' });
    await assert.rejects(store.updateSignOutEpoch(id, () => ({ v: 1 })), { code: 'browser_auth_store_record_invalid' });
    assert.equal(await store.loadSignOutEpoch(id), null);
});
