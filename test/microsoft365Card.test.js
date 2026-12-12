'use strict';

const { mount, returnStep } = require('../api/shared/protectedAssets/microsoft365Card');
const { createDom } = require('./fixtures/dashboardDom');
const { randomUUID } = require('node:crypto');

const flush = async () => { for (let i = 0; i < 4; i += 1) await new Promise(resolve => setImmediate(resolve)); };
const DIRECTORY = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const STATE = 'a'.repeat(20) + '.' + 'b'.repeat(43);
const reading = { observedAt: '2026-12-09T01:00:00.000Z', usersTotal: 12, mfaRegistered: 10, mfaCapable: 11 };
const latest = { ...reading, acceptedAt: '2026-12-09T01:00:01.000Z' };
const digest = 'c'.repeat(64);

async function setup(send, returned) {
    const { root } = createDom();
    const navigate = jest.fn();
    let current = true;
    const handle = mount(root, () => current, { send, newId: randomUUID, navigate, returned });
    const panel = root.querySelector('section');
    panel.isConnected = true;
    await flush();
    const button = name => panel.querySelectorAll('button').find(item => item.textContent === name);
    return { panel, handle, button, navigate, summary: panel.querySelector('[role="status"]'), revoke() { current = false; } };
}
function service(overrides = {}) {
    return jest.fn(async body => {
        if (overrides[body.action]) return overrides[body.action](body);
        if (body.action === 'status') return { status: 200, value: { state: 'connected', latest: null } };
        if (body.action === 'review') return { status: 200, value: { state: 'review', operationId: body.operationId, reviewDigest: digest, reading, latest: null } };
        if (body.action === 'confirm') return { status: 200, value: { state: 'confirmed', operationId: body.operationId, latest } };
        if (body.action === 'disconnect') return { status: 200, value: { state: 'not_connected' } };
        throw new Error('unexpected ' + body.action);
    });
}

test('stays hidden without app settings, access or a working route', async () => {
    for (const result of [{ status: 200, value: { state: 'not_available' } }, { status: 403, value: { code: 'evidence_access_denied' } }, { status: 503 }]) {
        const send = jest.fn(async () => result);
        const h = await setup(send);
        expect(h.panel.hidden).toBe(true);
        expect(send).toHaveBeenCalledTimes(1);
        expect(Object.keys(send.mock.calls[0][0]).sort()).toEqual(['action', 'operationId']);
    }
});

test('additional checks are opt-in, transient and cleared on failure or access loss', async () => {
    const button = 'Run Microsoft 365 checks';
    expect((await setup(service())).button(button)).toBeUndefined();
    const reading = { observedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 100000).toISOString(),
        adminMfa: null, adminCapable: null, legacy: null, inactive: null, guests: null,
        defaults: false, encryption: { matched: 2, total: 3 }, compliance: null };
    let status = 200;
    const send = service({ status: async () => ({ status, value: { state: 'connected', latest: null, checksAvailable: true } }),
        checks: async ({ operationId }) => ({ status, value: { state: 'checks', operationId, reading } }) });
    const h = await setup(send);
    expect(send).toHaveBeenCalledTimes(1);
    h.button(button).click(); await flush();
    expect(h.panel.textContent).toContain('2 of 3 managed devices report encryption.');
    expect(h.panel.textContent).toMatch(/Intune compliance\s+Unavailable/);
    expect(h.panel.textContent).not.toContain('0 of');
    expect(h.button('Save as evidence').hidden).toBe(true);
    status = 503;
    h.button(button).click(); await flush();
    expect(h.panel.textContent).not.toContain('2 of 3');
    status = 403;
    h.button(button).click(); await flush();
    expect(h.button(button)).toBeUndefined();
    expect(send.mock.calls.map(([body]) => body.action)).toEqual(['status', 'checks', 'checks', 'checks']);
});

test('the earliest source expiry removes counts without another request', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
        const reading = { observedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 1000).toISOString(),
            defaults: true, adminMfa: { matched: 1, total: 2 }, adminCapable: null, legacy: null, inactive: null,
            guests: null, encryption: null, compliance: null };
        const send = service({ status: async () => ({ status: 200, value: { state: 'connected', latest: null, checksAvailable: true } }),
            checks: async ({ operationId }) => ({ status: 200, value: { state: 'checks', operationId, reading } }) });
        const h = await setup(send);
        h.button('Run Microsoft 365 checks').click(); await flush();
        expect(h.panel.textContent).toContain('1 of 2 reported admins');
        jest.advanceTimersByTime(1000);
        expect(h.panel.textContent).not.toContain('1 of 2 reported admins');
        expect(h.panel.textContent).toContain('Reading out of date');
        expect(send).toHaveBeenCalledTimes(2);
        h.handle.destroy();
    } finally { jest.useRealTimers(); }
});

test('connect opens only a Microsoft sign-in address', async () => {
    for (const [url, opened] of [['https://login.microsoftonline.com/organizations/v2.0/adminconsent?state=x', true],
        ['https://login.microsoftonline.com.evil.example/x', false], ['https://evil.example/', false]]) {
        const h = await setup(service({ status: async () => ({ status: 200, value: { state: 'not_connected' } }),
            start: async () => ({ status: 200, value: { state: 'consent', url } }) }));
        expect(h.panel.hidden).toBe(false);
        expect(h.button('Check MFA now').hidden).toBe(true);
        h.button('Connect Microsoft 365').click(); await flush();
        expect(h.navigate.mock.calls).toEqual(opened ? [[url]] : []);
        if (!opened) expect(h.summary.textContent).toContain('could not be opened');
    }
});

test('the consent return asks for sign-in, and the sign-in return connects', async () => {
    const signIn = 'https://login.microsoftonline.com/' + DIRECTORY + '/oauth2/v2.0/authorize?state=y';
    const send = service({ status: async () => ({ status: 200, value: { state: 'not_connected' } }),
        verify: async () => ({ status: 200, value: { state: 'sign_in', url: signIn } }) });
    const h = await setup(send, { state: STATE, tenant: DIRECTORY, code: null, error: null });
    expect(send.mock.calls[1][0]).toMatchObject({ action: 'verify', state: STATE, directoryId: DIRECTORY });
    expect(h.navigate).toHaveBeenCalledWith(signIn);

    const send2 = service({ status: async () => ({ status: 200, value: { state: 'not_connected' } }),
        connect: async () => ({ status: 200, value: { state: 'connected' } }) });
    const h2 = await setup(send2, { state: STATE, tenant: null, code: 'd'.repeat(40), error: null });
    expect(send2.mock.calls[1][0]).toMatchObject({ action: 'connect', state: STATE, code: 'd'.repeat(40) });
    expect(h2.summary.textContent).toContain('Microsoft 365 connected');
    expect(h2.button('Check MFA now').hidden).toBe(false);
    expect(h2.button('Connect Microsoft 365').hidden).toBe(true);
});

test('a refused or damaged return sends nothing further', async () => {
    for (const returned of [{ state: STATE, error: 'access_denied' }, { state: 'short', tenant: DIRECTORY }, { state: STATE, tenant: DIRECTORY, code: 'd'.repeat(40) }]) {
        const send = service({ status: async () => ({ status: 200, value: { state: 'not_connected' } }) });
        const h = await setup(send, returned);
        expect(send).toHaveBeenCalledTimes(1);
        expect(h.summary.textContent).toContain('was not connected');
    }
    expect(returnStep(null)).toBe(null);
});

test('check reads Microsoft, save sends only the review digest and shows the saved reading', async () => {
    const send = service();
    const h = await setup(send);
    expect(h.panel.textContent).toContain('No reading saved yet.');
    h.button('Check MFA now').click(); await flush();
    expect(h.panel.textContent).toContain('10 registered for MFA');
    expect(h.button('Save as evidence').hidden).toBe(false);
    h.button('Save as evidence').click(); await flush();
    const confirm = send.mock.calls.find(([body]) => body.action === 'confirm')[0];
    expect(Object.keys(confirm).sort()).toEqual(['action', 'confirmed', 'operationId', 'reviewDigest']);
    expect(confirm.reviewDigest).toBe(digest);
    expect(h.summary.textContent).toBe('Saved as evidence.');
    expect(h.panel.textContent).toContain('Last saved reading');
    expect(h.button('Save as evidence').hidden).toBe(true);
});

test('licence, consent and changed counts each get their own message', async () => {
    const licence = await setup(service({ review: async () => ({ status: 200, value: { state: 'licence_required' } }) }));
    licence.button('Check MFA now').click(); await flush();
    expect(licence.summary.textContent).toContain('Entra ID P1 or P2');
    const consent = await setup(service({ review: async () => ({ status: 200, value: { state: 'consent_removed' } }) }));
    consent.button('Check MFA now').click(); await flush();
    expect(consent.summary.textContent).toContain('no longer has access');
    const changed = await setup(service({ confirm: async () => ({ status: 409 }) }));
    changed.button('Check MFA now').click(); await flush();
    changed.button('Save as evidence').click(); await flush();
    expect(changed.summary.textContent).toContain('changed since you checked');
    expect(changed.button('Save as evidence').hidden).toBe(true);
});

test('disconnect returns to the connect button; lost access stops the card', async () => {
    const h = await setup(service());
    h.button('Disconnect').click(); await flush();
    expect(h.button('Connect Microsoft 365').hidden).toBe(false);
    expect(h.button('Check MFA now').hidden).toBe(true);
    const lost = await setup(service({ review: async () => ({ status: 403, value: {} }) }));
    lost.button('Check MFA now').click(); await flush();
    expect(lost.summary.textContent).toContain('Access changed');
    expect(lost.panel.querySelectorAll('button').every(item => item.hidden)).toBe(true);
});

test('a failed save keeps the same confirmation, so trying again reuses its operation id', async () => {
    let fails = 1;
    const send = service({ confirm: async body => (fails-- > 0 ? { status: 503 }
        : { status: 200, value: { state: 'confirmed', operationId: body.operationId, latest } }) });
    const h = await setup(send);
    h.button('Check MFA now').click(); await flush();
    h.button('Save as evidence').click(); await flush();
    expect(h.summary.textContent).toBe('The save could not be confirmed. Try again.');
    expect(h.button('Save as evidence').hidden).toBe(false);
    h.button('Save as evidence').click(); await flush();
    const confirms = send.mock.calls.filter(([body]) => body.action === 'confirm').map(([body]) => body);
    expect(confirms).toHaveLength(2);
    expect(confirms[1]).toEqual(confirms[0]);
    expect(h.summary.textContent).toBe('Saved as evidence.');
    expect(h.button('Save as evidence').hidden).toBe(true);
});

test('the saved reading shows member scope, source and age at observation, independently of acceptance', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-12T01:00:00.000Z'));
    try {
        const h = await setup(service({ status: async () => ({ status: 200, value: { state: 'connected',
            latest: { ...latest, acceptedAt: new Date(Date.now()).toISOString() } } }) }));
        expect(h.panel.textContent).toMatch(/Microsoft Graph.*Guests are excluded/);
        expect(h.panel.textContent).toMatch(/Last saved reading.*3 days ago.*12 member accounts/);
        expect(h.panel.textContent).toContain('Do your sign-in rules require MFA');
        expect(h.panel.querySelector('details').hidden).toBe(true);
        h.button('Check MFA now').click(); await flush();
        expect(h.panel.textContent).toMatch(/New reading.*3 days ago.*10 registered for MFA/);
    } finally { now.mockRestore(); }
});

test('disconnect clears displayed counts and offers a local manual note without writing it', async () => {
    const send = service({ status: async () => ({ status: 200, value: { state: 'connected', latest } }) });
    const h = await setup(send);
    h.button('Disconnect').click(); await flush();
    expect(h.panel.textContent).not.toContain('10 registered');
    expect(h.panel.querySelector('details').hidden).toBe(false);
    h.panel.querySelector('textarea').value = 'Fictional manual note';
    expect(h.panel.textContent).toContain('completion note');
    expect(h.button('Save as evidence').hidden).toBe(true);
    expect(send.mock.calls.map(([body]) => body.action)).toEqual(['status', 'disconnect']);
});

test('invalid times withhold readings and future observations do not imply freshness', async () => {
    const saved = observedAt => setup(service({ status: async () => ({ status: 200,
        value: { state: 'connected', latest: { ...latest, observedAt } } }) }));
    expect((await saved('2026-02-31T00:00:00.000Z')).panel.hidden).toBe(true);
    expect((await saved(new Date(Date.now() + 60000).toISOString())).panel.textContent).toContain('age unknown');
});
