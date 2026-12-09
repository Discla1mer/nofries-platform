'use strict';
// Settings > API access (#1409) against the minimal test DOM.
const panel = require('../api/shared/protectedAssets/apiKeysPanel');
const { createDom } = require('./fixtures/dashboardDom');

const all = (root, tag) => Array.from(root.querySelectorAll(tag));
const button = (root, text) => all(root, 'button').find(el => el.textContent === text);
const flush = () => new Promise(resolve => setImmediate(resolve));
const KEY = { keyId: '11111111-1111-4111-8111-111111111111', label: 'Power BI', status: 'live', createdAt: '2026-12-09T00:00:00.000Z',
    expiresAt: '2027-03-09T00:00:00.000Z', revokedAt: null, lastUsedAt: null, createdByYou: true };
const TOKEN = 'nfk_' + 'B'.repeat(43);
async function mounted(port) {
    const { root } = createDom();
    const parent = root.ownerDocument.createElement('div');
    root.append(parent);
    panel.mount(parent, { read: jest.fn(async () => ({ status: 'saved', value: { schemaVersion: 1, expiryDays: [30, 90, 365], keys: [] } })),
        create: jest.fn(), revoke: jest.fn(), ...port }, { origin: 'https://example.test' });
    await flush();
    return { root, parent };
}

test('a refused read removes the panel', async () => {
    const { root, parent } = await mounted({ read: jest.fn(async () => ({ status: 'refused', message: null })) });
    expect(root.contains(parent)).toBe(false);
});

test('creating shows the key once with the route, then revoking needs a confirm', async () => {
    const create = jest.fn(async () => ({ status: 'saved', value: { created: KEY.keyId, token: TOKEN, keys: [KEY] } }));
    const revoke = jest.fn(async () => ({ status: 'saved', value: { keys: [{ ...KEY, status: 'revoked', revokedAt: '2026-12-10T00:00:00.000Z' }] } }));
    const { parent } = await mounted({ create, revoke });
    expect(parent.textContent).toContain('https://example.test/api/v1/summary');
    button(parent, 'Create key').click();
    expect(create).not.toHaveBeenCalled();
    expect(parent.textContent).toContain('Give the key a name');
    all(parent, 'input')[0].value = '  Power BI ';
    button(parent, 'Create key').click();
    await flush();
    expect(create).toHaveBeenCalledWith('Power BI', 90);
    expect(parent.textContent).toContain(TOKEN);
    expect(parent.textContent).toContain('It will not be shown again.');
    button(parent, 'Revoke').click();
    expect(revoke).not.toHaveBeenCalled();
    button(parent, 'Confirm revoke').click();
    await flush();
    expect(revoke).toHaveBeenCalledWith(KEY.keyId);
    expect(parent.textContent).not.toContain(TOKEN);
    expect(parent.textContent).toContain('Key revoked.');
});

test('revoking an older key keeps the new key on screen', async () => {
    const OLD = { ...KEY, keyId: '22222222-2222-4222-8222-222222222222', label: 'Old export' };
    const NEW = { ...KEY, label: 'Replacement' };
    const create = jest.fn(async () => ({ status: 'saved', value: { created: NEW.keyId, token: TOKEN, keys: [NEW, OLD] } }));
    const revoke = jest.fn(async () => ({ status: 'saved', value: { keys: [NEW, { ...OLD, status: 'revoked', revokedAt: '2026-12-10T00:00:00.000Z' }] } }));
    const { parent } = await mounted({ create, revoke });
    all(parent, 'input')[0].value = 'Replacement';
    button(parent, 'Create key').click();
    await flush();
    all(parent, 'button').find(el => el.getAttribute('aria-label') === 'Revoke the key Old export').click();
    all(parent, 'button').find(el => el.getAttribute('aria-label') === 'Confirm revoke of the key Old export').click();
    await flush();
    expect(revoke).toHaveBeenCalledWith(OLD.keyId);
    expect(parent.textContent).toContain(TOKEN);
});

test('a refused create shows the reason and no key', async () => {
    const { parent } = await mounted({ create: jest.fn(async () => ({ status: 'refused', message: 'You already have five live keys. Revoke one first.' })) });
    all(parent, 'input')[0].value = 'Sixth';
    button(parent, 'Create key').click();
    await flush();
    expect(parent.textContent).toContain('five live keys');
    expect(all(parent, 'code')).toEqual([]);
});
