'use strict';
// Health supplier request panel on Supplier reviews (#1279) against the minimal test DOM.
const panel = require('../api/shared/protectedAssets/healthSupplierRequestPanel');
const { prompts } = require('../api/shared/healthPack/supplierRequest');
const { createDom } = require('./fixtures/dashboardDom');

const all = (root, tag) => Array.from(root.querySelectorAll(tag));
const button = (root, text) => all(root, 'button').find(el => el.textContent === text);
const flush = () => new Promise(resolve => setImmediate(resolve));
const S = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001', R = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const base = { suppliers: [{ recordId: S, label: 'Harbour · Practice Cloud (Main clinic)' }],
    requirements: [{ requirementId: R, name: 'Ask our practice software supplier' }],
    profile: { sector: 'health', activities: ['supplier-management'] } };
const review = { nonce: 'n', stamp: 's', documentId: 'd' };
const request = { draft: { instructions: 'Omit names.', questions: ['Which roles require MFA?'] }, review,
    source: { citation: { label: 'HISO 10029.2:2023', url: 'https://example.test/hiso' } } };
function mounted(options) {
    const { root } = createDom();
    root.isConnected = true;
    panel.mount(root, { ...base, link: jest.fn(), prepare: jest.fn(), confirm: jest.fn(), ...options });
    return root;
}

test('every topic the server accepts has a label, and nothing else', () => {
    expect(Object.keys(panel.TOPICS)).toEqual(Object.keys(prompts));
});

test('out of scope the panel is hidden, with no text or controls', () => {
    const root = mounted({ profile: { sector: 'health', activities: [] } });
    expect(root.textContent.trim()).toBe('');
    expect(all(root, 'section').every(section => section.hidden)).toBe(true);
    expect(all(root, 'button')).toEqual([]);
});

test('preparing shows the server questions; confirming sends the receipt back and keeps them to print', async () => {
    const link = jest.fn(async () => ({ status: 'saved', value: {} }));
    const prepare = jest.fn(async () => ({ status: 'saved', value: { request } }));
    const confirm = jest.fn(async () => ({ status: 'saved', value: { receipt: { documentId: 'd' } } }));
    const root = mounted({ link, prepare, confirm });
    const boxes = all(root, 'input').filter(el => el.type === 'checkbox');
    boxes.forEach(box => { box.checked = box.value === 'mfa' || box.value === 'backups'; });
    button(root, 'Prepare the questions').click();
    await flush(); await flush();
    expect(link).toHaveBeenCalledWith(R);
    const selection = { serviceId: S, requirementId: R, id: 'nz.health.supplier-proof-review', version: '1', topics: ['mfa', 'backups'] };
    expect(prepare).toHaveBeenCalledWith(selection);
    expect(root.textContent).toContain('Which roles require MFA?');
    button(root, 'Confirm the request').click();
    await flush();
    expect(confirm).toHaveBeenCalledWith({ ...selection, confirmed: true, review });
    expect(root.textContent).toContain('Reference d.');
    expect(root.textContent).toContain('Which roles require MFA?');
});

test('a refused request shows the reason and offers no confirm', async () => {
    const root = mounted({ link: jest.fn(async () => ({ status: 'saved', value: {} })),
        prepare: jest.fn(async () => ({ status: 'refused', message: 'Check the choices and try again.' })) });
    button(root, 'Prepare the questions').click();
    await flush(); await flush();
    expect(root.textContent).toContain('Check the choices and try again.');
    expect(button(root, 'Confirm the request')).toBeUndefined();
});

test('the questions name the supplier, service and requirement before and after confirming', async () => {
    const confirm = jest.fn(async () => ({ status: 'saved', value: { receipt: { documentId: 'd' } } }));
    const root = mounted({ link: jest.fn(async () => ({ status: 'saved', value: {} })),
        prepare: jest.fn(async () => ({ status: 'saved', value: { request } })), confirm });
    button(root, 'Prepare the questions').click();
    await flush(); await flush();
    for (const text of ['Supplier and service: Harbour · Practice Cloud (Main clinic)', 'Requirement it supports: Ask our practice software supplier']) {
        expect(root.textContent).toContain(text);
    }
    button(root, 'Confirm the request').click();
    await flush();
    expect(root.textContent).toContain('Supplier and service: Harbour · Practice Cloud (Main clinic)');
    expect(root.textContent).toContain('Reference d.');
});

test('an unanswered confirmation keeps the questions so the same request can be confirmed again', async () => {
    const confirm = jest.fn().mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({ status: 'refused', message: null })
        .mockResolvedValueOnce({ status: 'saved', value: { receipt: { documentId: 'd' } } });
    const root = mounted({ link: jest.fn(async () => ({ status: 'saved', value: {} })),
        prepare: jest.fn(async () => ({ status: 'saved', value: { request } })), confirm });
    button(root, 'Prepare the questions').click();
    await flush(); await flush();
    for (let attempt = 0; attempt < 2; attempt += 1) {
        button(root, 'Confirm the request').click();
        await flush();
        expect(root.textContent).toContain('We could not tell if the request was recorded.');
    }
    button(root, 'Confirm the request').click();
    await flush();
    expect(confirm.mock.calls.every(([body]) => body.review === review)).toBe(true);
    expect(root.textContent).toContain('Recorded as asked. Reference d.');
});
