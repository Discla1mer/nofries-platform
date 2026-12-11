'use strict';
// Health proof pack panel on Supplier reviews (#1273) against the minimal test DOM.
const panel = require('../api/shared/protectedAssets/healthProofPackPanel');
const { createDom } = require('./fixtures/dashboardDom');

const all = (root, tag) => Array.from(root.querySelectorAll(tag));
const button = (root, text) => all(root, 'button').find(el => el.textContent === text);
const flush = () => new Promise(resolve => setImmediate(resolve));
const S = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001', R = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const base = { suppliers: [{ recordId: S, label: 'Harbour · Practice Cloud (Main clinic)' }],
    requirements: [{ requirementId: R, name: 'Review practice software evidence' }],
    profile: { sector: 'health', activities: ['supplier-management'] } };
const review = { nonce: 'n', stamp: 's', documentId: 'd' };
function mounted(options) {
    const { root } = createDom();
    root.isConnected = true;
    panel.mount(root, { ...base, link: jest.fn(), prepare: jest.fn(), confirm: jest.fn(), ...options });
    return root;
}

test('out of scope the panel is hidden, with no text or controls', () => {
    const root = mounted({ profile: { sector: 'retail' } });
    expect(root.textContent.trim()).toBe('');
    expect(all(root, 'section').every(section => section.hidden)).toBe(true);
    expect(all(root, 'button')).toEqual([]);
});

test('preview links the requirement, sends only the selection, then confirm sends the receipt back', async () => {
    const link = jest.fn(async () => ({ status: 'saved', value: {} }));
    const prepare = jest.fn(async () => ({ status: 'saved', value: { preview: { days: 7, review,
        items: [{ topic: 'Multi-factor authentication', status: 'Evidence reviewed' }] } } }));
    const confirm = jest.fn(async () => ({ status: 'saved', value: { receipt: { documentId: 'd', expiresAt: '2026-12-17T01:00:00.000Z',
        items: [{ topic: 'Multi-factor authentication', status: 'Evidence reviewed' }] } } }));
    const root = mounted({ link, prepare, confirm });
    const boxes = all(root, 'input').filter(el => el.type === 'checkbox');
    boxes.slice(1).forEach(box => { box.checked = false; });
    all(root, 'select')[2].value = '7';
    button(root, 'Preview the pack').click();
    await flush(); await flush();
    expect(link).toHaveBeenCalledWith(R);
    const selection = { serviceId: S, requirementId: R, id: 'nz.health.supplier-proof-review', version: '1', days: 7, topics: ['mfa'] };
    expect(prepare).toHaveBeenCalledWith(selection);
    expect(root.textContent).toContain('Multi-factor authentication: Evidence reviewed');
    button(root, 'Confirm the pack').click();
    await flush();
    expect(confirm).toHaveBeenCalledWith({ ...selection, confirmed: true, review });
    // #1551: the printed pack keeps one short basis line.
    expect(root.textContent).toContain('Based on your own review of this supplier. Expires 17 Dec 2026. Reference d.');
    expect(root.textContent).toContain('Supplier: Harbour · Practice Cloud (Main clinic)');
    expect(root.textContent).toContain('Requirement: Review practice software evidence');
});

test('a refused preview or changed review shows the reason and keeps nothing', async () => {
    const root = mounted({ link: jest.fn(async () => ({ status: 'saved', value: {} })),
        prepare: jest.fn(async () => ({ status: 'refused', message: 'Check your Monthly review answers.' })) });
    button(root, 'Preview the pack').click();
    await flush(); await flush();
    expect(root.textContent).toContain('Check your Monthly review answers.');
    expect(button(root, 'Confirm the pack')).toBeUndefined();
});

test('Print shows only the confirmed pack, then restores the page', async () => {
    const { root, document } = createDom();
    root.isConnected = true;
    const register = document.createElement('div');
    const host = document.createElement('div');
    host.append(register, root);
    let hiddenDuringPrint = null;
    document.defaultView = { print: jest.fn(() => { hiddenDuringPrint = register.getAttribute('data-print-hidden'); }) };
    root.ownerDocument = document;
    panel.mount(root, { ...base, link: jest.fn(async () => ({ status: 'saved', value: {} })),
        prepare: jest.fn(async () => ({ status: 'saved', value: { preview: { days: 1, review, items: [] } } })),
        confirm: jest.fn(async () => ({ status: 'saved', value: { receipt: { documentId: 'd', expiresAt: '2026-12-11T01:00:00.000Z', items: [] } } })) });
    button(root, 'Preview the pack').click();
    await flush(); await flush();
    button(root, 'Confirm the pack').click();
    await flush();
    button(root, 'Print').click();
    expect(document.defaultView.print).toHaveBeenCalled();
    expect(hiddenDuringPrint).toBe('');
    expect(register.getAttribute('data-print-hidden')).toBeNull();
});

test('an unanswered confirmation keeps the preview so the same pack can be confirmed again', async () => {
    const receipt = { documentId: 'd', expiresAt: '2026-12-11T01:00:00.000Z', items: [] };
    const confirm = jest.fn().mockResolvedValueOnce({ status: 'refused', message: null }).mockRejectedValueOnce(new Error('network'))
        .mockResolvedValueOnce({ status: 'saved', value: { receipt } });
    const root = mounted({ link: jest.fn(async () => ({ status: 'saved', value: {} })),
        prepare: jest.fn(async () => ({ status: 'saved', value: { preview: { days: 1, review, items: [] } } })), confirm });
    button(root, 'Preview the pack').click();
    await flush(); await flush();
    for (let attempt = 0; attempt < 2; attempt += 1) {
        button(root, 'Confirm the pack').click();
        await flush();
        expect(root.textContent).toContain('We could not tell if the pack was confirmed.');
    }
    button(root, 'Confirm the pack').click();
    await flush();
    expect(confirm).toHaveBeenCalledTimes(3);
    expect(new Set(confirm.mock.calls.map(([body]) => body.review))).toEqual(new Set([review]));
    expect(root.textContent).toContain('Reference d.');
});

test('a known refusal at confirmation goes back to the choices with the reason', async () => {
    const root = mounted({ link: jest.fn(async () => ({ status: 'saved', value: {} })),
        prepare: jest.fn(async () => ({ status: 'saved', value: { preview: { days: 1, review, items: [] } } })),
        confirm: jest.fn(async () => ({ status: 'refused', message: 'Something changed since the preview. Prepare it again.' })) });
    button(root, 'Preview the pack').click();
    await flush(); await flush();
    button(root, 'Confirm the pack').click();
    await flush();
    expect(root.textContent).toContain('Prepare it again.');
    expect(button(root, 'Preview the pack')).toBeDefined();
});
