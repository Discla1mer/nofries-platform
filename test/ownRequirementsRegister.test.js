'use strict';
// "Your requirements" page component (#1056) against the minimal test DOM.
const register = require('../api/shared/protectedAssets/ownRequirementsRegister');
const { createDom } = require('./fixtures/dashboardDom');

const all = (root, tag) => Array.from(root.querySelectorAll(tag));
const button = (root, text) => all(root, 'button').find(el => el.textContent === text);
const flush = () => new Promise(resolve => setImmediate(resolve));
const row = (n, values = {}) => ({ requirementId: `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`, displayOrder: n,
    name: 'Requirement ' + n, source: 'Accenture contract', owner: '', status: 'not_started', ...values });
function mounted(options) {
    const { root } = createDom();
    root.isConnected = true;
    register.mount(root, options);
    return root;
}

test('lists requirements in order with status counts and literal text', () => {
    const root = mounted({ requirements: [row(1, { name: '<b>R01 MFA</b>', status: 'met', owner: 'DC' }), row(2)] });
    expect(all(root, 'h3').map(h => h.textContent)).toEqual(['<b>R01 MFA</b>', 'Requirement 2']);
    expect(root.textContent).toContain('2 requirements. Not started: 1, In progress: 0, Met: 1.');
    expect(root.textContent).toContain('Unassigned');
    // Read-only people see no editing controls.
    expect(button(root, 'Add requirements')).toBeUndefined();
    expect(button(root, 'Edit')).toBeUndefined();
});

test('a pasted list is checked before one confirmed import saves it', async () => {
    const importRequirements = jest.fn(async draft => ({ status: 'saved',
        requirements: draft.names.map((name, index) => row(index + 1, { name, source: draft.source, owner: draft.owner })) }));
    const root = mounted({ requirements: [], canWrite: true, importRequirements, update: jest.fn() });
    button(root, 'Add requirements').click();
    const [text] = all(root, 'textarea');
    const [source, owner] = all(root, 'input');
    text.value = '1. R01 Multi-factor authentication\n2. R02 Penetration test';
    button(root, 'Check the list').click();
    expect(root.textContent).toContain('Say where these requirements come from.');
    source.value = 'Accenture contract'; owner.value = 'DC';
    button(root, 'Check the list').click();
    expect(all(root, 'li').map(li => li.textContent)).toEqual(['R01 Multi-factor authentication', 'R02 Penetration test']);
    expect(importRequirements).not.toHaveBeenCalled();
    button(root, 'Save 2 requirements').click();
    await flush();
    expect(importRequirements).toHaveBeenCalledWith({ names: ['R01 Multi-factor authentication', 'R02 Penetration test'],
        source: 'Accenture contract', owner: 'DC' });
    expect(root.textContent).toContain('2 requirements saved.');
    expect(all(root, 'h3')).toHaveLength(2);
});

test('an edit sends what the person saw and what they changed; a conflict shows the latest list', async () => {
    const latest = [row(1, { status: 'in_progress', owner: 'Eric' })];
    const update = jest.fn(async () => ({ status: 'conflict', requirements: latest }));
    const root = mounted({ requirements: [row(1)], canWrite: true, importRequirements: jest.fn(), update });
    button(root, 'Edit').click();
    const status = all(root, 'select')[0];
    status.value = 'met';
    button(root, 'Save').click();
    await flush();
    expect(update).toHaveBeenCalledWith(row(1).requirementId,
        { name: 'Requirement 1', source: 'Accenture contract', owner: '', status: 'not_started' },
        { name: 'Requirement 1', source: 'Accenture contract', owner: '', status: 'met' });
    expect(root.textContent).toContain('Someone else changed this list just now');
    expect(root.textContent).toContain('Eric');
});

test('a failed save keeps the form open and says nothing was saved', async () => {
    const update = jest.fn(async () => { throw new Error('offline'); });
    const root = mounted({ requirements: [row(1)], canWrite: true, importRequirements: jest.fn(), update });
    button(root, 'Edit').click();
    button(root, 'Save').click();
    await flush();
    expect(root.textContent).toContain('The change was not saved.');
    expect(button(root, 'Save').disabled).toBe(false);
});

test('a requirement over 2,000 characters is named before anything can be saved', () => {
    const importRequirements = jest.fn();
    const root = mounted({ requirements: [], canWrite: true, importRequirements, update: jest.fn() });
    button(root, 'Add requirements').click();
    all(root, 'textarea')[0].value = 'R01 Short\n' + 'x'.repeat(2001);
    all(root, 'input')[0].value = 'Contract';
    button(root, 'Check the list').click();
    expect(root.textContent).toContain('Requirement 2 is over 2,000 characters.');
    expect(button(root, 'Save 2 requirements')).toBeUndefined();
});
