'use strict';

const { mount, normaliseSystem, normaliseRequest, dueDate } = require('../api/shared/protectedAssets/nzPrivacyRegisters');
const { createDom } = require('./fixtures/dashboardDom');

const system = {
    name: 'Payroll', informationKinds: 'Pay and leave records', people: 'Staff',
    source: 'direct', storage: 'nz', overseasDisclosure: 'no', owner: 'Finance', reviewDate: '2027-02-10'
};
const request = { receivedOn: '2026-12-20', type: 'access', reference: 'PR-104', status: 'open' };
const invalid = 'privacy_register_fields_invalid';

test('cleans system records and keeps only the fixed payload keys', () => {
    expect(normaliseSystem({
        ...system, name: ' Payroll ', source: ' others ', noticeOrException: ' Staff handbook ',
        storage: 'other', storageCountry: ' Canada ', overseasDisclosure: 'yes', disclosureBasis: ' Comparable safeguards ',
        id: 'meta'
    })).toEqual({
        ...system, source: 'others', noticeOrException: 'Staff handbook', storage: 'other',
        storageCountry: 'Canada', overseasDisclosure: 'yes', disclosureBasis: 'Comparable safeguards'
    });
    expect(normaliseSystem({ ...system, storageCountry: 'Canada', disclosureBasis: 'Old basis' }))
        .toMatchObject({ storageCountry: null, disclosureBasis: null, noticeOrException: null });
});

test.each([
    { name: ' ' }, { owner: 'a'.repeat(121) }, { informationKinds: [] }, { reviewDate: '2027-02-29' },
    { storage: 'other' }, { overseasDisclosure: 'yes' }, { source: 'others' }, { source: '__proto__' }
])('rejects invalid system fields %j', patch => {
    expect(() => normaliseSystem({ ...system, ...patch })).toThrow(invalid);
});

test('cleans requests, defaults an extension to zero, and ignores supplied deadlines', () => {
    expect(normaliseRequest({ ...request, reference: ' PR-104 ', dueOn: '2027-01-01' }))
        .toEqual({ ...request, extensionDays: 0, extensionReason: null, closedOn: null });
    expect(normaliseRequest({
        ...request, type: 'correction', status: 'closed', closedOn: '2027-02-10',
        extensionDays: 2, extensionReason: ' Large search '
    })).toMatchObject({ type: 'correction', closedOn: '2027-02-10', extensionDays: 2, extensionReason: 'Large search' });
});

test.each([
    { reference: 'person@example.test' }, { reference: 'Example Person' }, { reference: '0211234567' },
    { type: 'other' }, { status: 'done' }, { receivedOn: '2027-6-25' }, { receivedOn: '2027-04-31' },
    { extensionDays: -1 }, { extensionDays: 0.5 }, { extensionDays: 2 }, { status: 'closed' },
    { status: 'closed', closedOn: '2026-12-19' }
])('rejects invalid request fields %j', patch => {
    expect(() => normaliseRequest({ ...request, ...patch })).toThrow(invalid);
});

test.each([
    ['2026-12-20', 0, '2027-02-09'], // Summer break and Mondayised Waitangi Day
    ['2026-12-20', 2, '2027-02-11'],
    ['2027-06-25', 0, '2027-07-23'], // Received on Matariki
    ['2027-06-24', 0, '2027-07-23'], // Matariki is excluded
    ['2027-04-23', 0, '2027-05-24'], // Mondayised Anzac Day
    ['2026-04-02', 0, '2026-05-05'], // Easter and Mondayised Anzac Day
    ['2027-12-24', 0, null] // A later holiday calendar is needed
])('counts from %s with %i extra working days', (date, extension, expected) => {
    expect(dueDate(date, extension)).toBe(expected);
});

// Like the evidence register, hosted CI uses the dashboard DOM fixture. For a
// browser DOM run, set PRIVACY_TEST_DOM=jsdom and provide jsdom on NODE_PATH.
function render(options = {}) {
    const { root, window } = process.env.PRIVACY_TEST_DOM === 'jsdom'
        ? (() => {
            const { window } = new (require('jsdom').JSDOM)('<main></main>');
            return { root: window.document.querySelector('main'), window };
        })()
        : createDom();
    root.ownerDocument.body ||= root;
    mount(root, { asOf: '2027-02-10', ...options });
    return { root, window, map: root.children[0], log: root.children[1] };
}

const button = (root, label) => Array.from(root.querySelectorAll('button')).find(control => control.textContent === label);
const setFields = (form, values) => {
    for (const control of Array.from(form.querySelectorAll('input')).concat(Array.from(form.querySelectorAll('select')))) {
        if (Object.hasOwn(values, control.name)) control.value = values[control.name];
    }
};
async function submit(form) {
    const win = form.ownerDocument.defaultView;
    if (win.Event) form.dispatchEvent(new win.Event('submit', { cancelable: true }));
    else for (const callback of form.events.submit) await callback({ preventDefault() {} });
    await Promise.resolve();
}

test('adds, edits and archives both kinds through their forms', async () => {
    const add = jest.fn((kind, payload) => ({ id: kind, payload }));
    const update = jest.fn();
    const { map, log } = render({ canWrite: true, add, update });
    for (const [section, label, kind, draft, changed, normalise] of [
        [map, 'system or supplier', 'privacy_system', system, { owner: 'People team' }, normaliseSystem],
        [log, 'request', 'privacy_request', request, { extensionDays: 2, extensionReason: 'Large search' }, normaliseRequest]
    ]) {
        button(section, 'Add ' + label).click();
        let form = section.querySelector('form');
        setFields(form, draft);
        await submit(form);
        expect(add).toHaveBeenLastCalledWith(kind, normalise(draft));
        button(section, 'Edit').click();
        form = section.querySelector('form');
        setFields(form, changed);
        await submit(form);
        const amended = normalise({ ...draft, ...changed });
        expect(update).toHaveBeenLastCalledWith(kind, amended, false);
        button(section, 'Archive').click();
        button(section, 'Cancel').click();
        expect(update).toHaveBeenCalledTimes(kind === 'privacy_system' ? 1 : 3);
        button(section, 'Archive').click();
        await submit(section.querySelector('form'));
        expect(update).toHaveBeenLastCalledWith(kind, amended, true);
        expect(section.querySelector('tbody')).toBeNull();
    }
});

test('keeps a failed save editable and rejects contact details before sending', async () => {
    const add = jest.fn().mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce({ id: 'request' });
    const { log } = render({ canWrite: true, add });
    button(log, 'Add request').click();
    const form = log.querySelector('form');
    setFields(form, { ...request, reference: 'person@example.test' });
    await submit(form);
    expect(add).not.toHaveBeenCalled();
    setFields(form, request);
    await submit(form);
    expect(log.textContent).toContain('Could not save the record');
    expect(log.querySelector('form')).toBe(form);
    await submit(form);
    expect(log.textContent).toContain('Record saved.');
});

test('sorts read-only records, shows due badges, exports CSV and prints', async () => {
    const { window, map, log } = render({
        systems: [
            { payload: { ...system, name: 'Zeta' } },
            { payload: { ...system, name: '=Example "quoted"' } },
            { archived: true, payload: { ...system, name: 'Hidden record' } }
        ],
        requests: [
            { payload: normaliseRequest(request) },
            { payload: normaliseRequest({ ...request, status: 'closed', closedOn: '2027-02-08' }) }
        ]
    });
    expect(button(map, 'Add system or supplier')).toBeUndefined();
    expect(button(log, 'Edit')).toBeUndefined();
    expect(map.textContent).toContain('Review due');
    expect(log.textContent.match(/Overdue/g)).toHaveLength(1);
    expect(log.textContent).toContain('9 Feb 2027');
    button(map, 'System or supplier').click();
    expect(map.querySelector('tbody').children[0].textContent).toContain('Zeta');
    let exported;
    window.Blob = Blob;
    window.URL = { createObjectURL: blob => { exported = blob; return '#csv'; }, revokeObjectURL: jest.fn() };
    window.setTimeout = callback => callback();
    if (window.HTMLAnchorElement) jest.spyOn(window.HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    button(map, 'Export CSV').click();
    const csv = await exported.text();
    expect(csv).toContain(`"'=Example ""quoted"""`);
    expect(csv.indexOf('Zeta')).toBeLessThan(csv.indexOf('=Example'));
    expect(csv).not.toContain('Hidden record');
    expect(window.URL.revokeObjectURL).toHaveBeenCalledWith('#csv');
    window.print = jest.fn(() => expect(map.ownerDocument.body.querySelector('article').textContent)
        .toContain('Personal information map'));
    button(map, 'Print').click();
    expect(window.print).toHaveBeenCalledTimes(1);
});
