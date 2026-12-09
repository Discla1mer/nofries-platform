'use strict';

const { mount } = require('../api/shared/protectedAssets/deviceHealthCard');
const { createDom } = require('./fixtures/dashboardDom');
const { randomUUID } = require('node:crypto');

const flush = () => new Promise(resolve => setImmediate(resolve));
const reading = { observedAt: '2026-12-08T01:00:00.000Z', devicesTotal: 3,
    patch: { current: 1, attention: 1, unknown: 1 }, antivirus: { current: 2, attention: 0, unknown: 1 } };
const latest = { ...reading, acceptedAt: '2026-12-08T01:00:01.000Z' };
const digest = 'b'.repeat(64);

async function setup(send) {
    const { root } = createDom();
    let current = true;
    const handle = mount(root, () => current, { send, newId: randomUUID });
    const panel = root.querySelector('section');
    panel.isConnected = true;
    await flush();
    const button = name => panel.querySelectorAll('button').find(item => item.textContent === name);
    return { panel, handle, button, summary: panel.querySelector('[role="status"]'), revoke() { current = false; } };
}
function service(overrides = {}) {
    return jest.fn(async body => {
        if (overrides[body.action]) return overrides[body.action](body);
        if (body.action === 'status') return { status: 200, value: { state: 'connected', latest: null } };
        if (body.action === 'review') return { status: 200, value: { state: 'review', operationId: body.operationId, reviewDigest: digest, reading, latest: null } };
        return { status: 200, value: { state: 'confirmed', operationId: body.operationId, latest } };
    });
}

test('stays hidden unless the organisation is linked to a Datto site', async () => {
    for (const result of [{ status: 200, value: { state: 'not_connected', latest: null } }, { status: 403, value: { code: 'evidence_access_denied' } }, { status: 503 }]) {
        const send = jest.fn(async () => result);
        const h = await setup(send);
        expect(h.panel.hidden).toBe(true);
        expect(send).toHaveBeenCalledTimes(1);
        expect(Object.keys(send.mock.calls[0][0]).sort()).toEqual(['action', 'operationId']);
    }
});

test('check reads Datto, save sends only the review digest and shows the saved reading', async () => {
    const send = service();
    const h = await setup(send);
    expect(h.panel.hidden).toBe(false);
    expect(h.panel.textContent).toContain('No reading saved yet.');
    expect(h.button('Save as evidence').hidden).toBe(true);
    h.button('Check devices now').click(); await flush();
    expect(h.panel.textContent).toContain('Patches: 1 up to date, 1 need attention, 1 unknown');
    expect(h.button('Save as evidence').hidden).toBe(false);
    const review = send.mock.calls[1][0];
    h.button('Save as evidence').click(); await flush();
    const confirm = send.mock.calls[2][0];
    expect(confirm).toEqual({ action: 'confirm', operationId: review.operationId, confirmed: true, reviewDigest: digest });
    expect(h.summary.textContent).toBe('Saved as evidence.');
    expect(h.panel.textContent).toContain('Last saved reading:');
    expect(h.button('Save as evidence').hidden).toBe(true);
});

test('changed devices ask for a fresh check; malformed counts are not shown', async () => {
    const send = service({ confirm: async () => ({ status: 409, value: { code: 'evidence_import_conflict' } }) });
    const h = await setup(send);
    h.button('Check devices now').click(); await flush();
    h.button('Save as evidence').click(); await flush();
    expect(h.summary.textContent).toContain('Check again before saving.');
    expect(h.button('Save as evidence').hidden).toBe(true);
    const bad = await setup(service({ review: async body => ({ status: 200, value: { state: 'review', operationId: body.operationId, reviewDigest: digest,
        reading: { ...reading, devicesTotal: 4 } } }) }));
    bad.button('Check devices now').click(); await flush();
    expect(bad.button('Save as evidence').hidden).toBe(true);
    expect(bad.summary.textContent).toContain('could not be read');
});

test('lost access stops the card', async () => {
    const send = service({ review: async () => ({ status: 403, value: { code: 'evidence_access_denied' } }) });
    const h = await setup(send);
    h.button('Check devices now').click(); await flush();
    expect(h.summary.textContent).toContain('Access changed');
    expect(h.button('Check devices now').hidden).toBe(true);
});
