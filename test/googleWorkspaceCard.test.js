'use strict';

const { mount, returnStep } = require('../api/shared/protectedAssets/googleWorkspaceCard');
const { createDom } = require('./fixtures/dashboardDom');
const { randomUUID } = require('node:crypto');

const flush = async () => { for (let i = 0; i < 4; i += 1) await new Promise(resolve => setImmediate(resolve)); };
const SIGNED = 'a'.repeat(20) + '.' + 'b'.repeat(43);
const CODE = '4/0Synthetic-authorisation-code_value';
const reading = { observedAt: '2026-12-07T00:00:00.000Z', usersTotal: 12, mfaRegistered: 9, mfaCapable: 8, mfaEnforced: 7 };
const latest = { ...reading, acceptedAt: '2026-12-09T01:00:01.000Z' };

async function setup(send, returned) {
    const { root } = createDom();
    const navigate = jest.fn();
    const handle = mount(root, () => true, { send, newId: randomUUID, navigate, returned });
    const panel = root.querySelector('section');
    panel.isConnected = true;
    await flush();
    const button = name => panel.querySelectorAll('button').find(item => item.textContent === name);
    return { panel, handle, button, navigate, summary: panel.querySelector('[role="status"]') };
}
function service(overrides = {}) {
    return jest.fn(async body => {
        if (overrides[body.action]) return overrides[body.action](body);
        if (body.action === 'status') return { status: 200, value: { state: 'ready', latest: null } };
        if (body.action === 'start') return { status: 200, value: { state: 'consent', url: 'https://accounts.google.com/o/oauth2/v2/auth?state=x' } };
        if (body.action === 'review') return { status: 200, value: { state: 'review', operationId: body.operationId, review: SIGNED, reading, latest: null } };
        if (body.action === 'confirm') return { status: 200, value: { state: 'confirmed', operationId: body.operationId, latest } };
        throw new Error('unexpected ' + body.action);
    });
}

test('stays hidden without the Google client settings, access or a working route', async () => {
    for (const result of [{ status: 200, value: { state: 'not_available' } }, { status: 403, value: { code: 'evidence_access_denied' } }, { status: 503 }]) {
        const h = await setup(jest.fn(async () => result));
        expect(h.panel.hidden).toBe(true);
    }
});

test('Check with Google opens only a Google sign-in address', async () => {
    const send = service();
    const h = await setup(send);
    expect(h.panel.hidden).toBe(false);
    h.button('Check with Google').click();
    await flush();
    expect(h.navigate).toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/v2/auth?state=x');
    const evil = await setup(service({ start: async () => ({ status: 200, value: { state: 'consent', url: 'https://accounts.google.com.evil.example/' } }) }));
    evil.button('Check with Google').click();
    await flush();
    expect(evil.navigate).not.toHaveBeenCalled();
});

test('a Google return is reviewed, then saved with the same operation and signed review', async () => {
    const send = service();
    const h = await setup(send, { state: SIGNED, code: CODE, error: null });
    const review = send.mock.calls.map(c => c[0]).find(b => b.action === 'review');
    expect(review).toMatchObject({ state: SIGNED, code: CODE });
    expect(h.panel.querySelectorAll('li').map(li => li.textContent)).toEqual(['12 accounts in your domain', '9 enrolled in 2-Step Verification',
        '8 protected by 2-Step Verification', '7 with 2-Step Verification enforced']);
    h.button('Save as evidence').click();
    await flush();
    const confirm = send.mock.calls.map(c => c[0]).find(b => b.action === 'confirm');
    expect(confirm).toEqual({ action: 'confirm', operationId: review.operationId, confirmed: true, review: SIGNED });
    expect(h.summary.textContent).toBe('Saved as evidence.');
    expect(h.button('Save as evidence').hidden).toBe(true);
});

test.each([
    ['admin_required', 'super admin'], ['consent_declined', 'did not share'], ['not_ready', 'Try again tomorrow'], ['too_large', '10,000']
])('%s is explained without offering a save', async (state, text) => {
    const h = await setup(service({ review: async () => ({ status: 200, value: { state } }) }), { state: SIGNED, code: CODE });
    expect(h.summary.textContent).toContain(text);
    expect(h.button('Save as evidence').hidden).toBe(true);
});

test('a declined or broken return never calls review', async () => {
    expect(returnStep({ state: SIGNED, error: 'access_denied' })).toEqual({ failed: 'declined' });
    expect(returnStep({ state: 'bad', code: CODE })).toEqual({ failed: true });
    const send = service();
    const h = await setup(send, { state: SIGNED, error: 'access_denied' });
    expect(send.mock.calls.map(c => c[0].action)).toEqual(['status']);
    expect(h.summary.textContent).toContain('did not share');
});

test('an expired review clears the pending save', async () => {
    const h = await setup(service({ confirm: async () => ({ status: 409, value: { code: 'evidence_import_conflict' } }) }), { state: SIGNED, code: CODE });
    h.button('Save as evidence').click();
    await flush();
    expect(h.summary.textContent).toContain('expired');
    expect(h.button('Save as evidence').hidden).toBe(true);
});
