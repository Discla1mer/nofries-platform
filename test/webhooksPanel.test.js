'use strict';
// Settings > Webhooks (#1419) against the minimal test DOM.
const panel = require('../api/shared/protectedAssets/webhooksPanel');
const { createDom } = require('./fixtures/dashboardDom');

const all = (root, tag) => Array.from(root.querySelectorAll(tag));
const button = (root, text) => all(root, 'button').find(el => el.textContent === text);
const flush = () => new Promise(resolve => setImmediate(resolve));
const TYPES = ['assessment.updated', 'evidence.updated', 'actions.updated', 'registers.updated', 'obligations.reviewed', 'health.updated'];
const ID = '11111111-1111-4111-8111-111111111111';
const ENDPOINT = { endpointId: ID, url: 'https://hooks.example.test/nofries', label: 'Ticketing', events: ['assessment.updated', 'evidence.updated'],
    status: 'waiting', createdAt: '2026-12-09T00:00:00.000Z', verifiedAt: null, disabledAt: null, failures: 0, lastAttemptAt: null, lastStatus: null, createdByYou: true };
const SECRET = 'whsec_' + 'A'.repeat(43) + '=';
const listed = (endpoints = [], events = [], extra = {}) => ({ status: 'saved', value: { schemaVersion: 1, eventTypes: TYPES, maxLive: 3, endpoints, events, ...extra } });
async function mounted(port) {
    const { root } = createDom();
    const parent = root.ownerDocument.createElement('div');
    root.append(parent);
    panel.mount(parent, { read: jest.fn(async () => listed()), create: jest.fn(), test: jest.fn(), rotate: jest.fn(), disable: jest.fn(), ...port });
    await flush();
    return { root, parent };
}

test('a refused read removes the panel', async () => {
    const { root, parent } = await mounted({ read: jest.fn(async () => ({ status: 'refused', message: null })) });
    expect(root.contains(parent)).toBe(false);
});

test('adding checks the form, sends the chosen events and shows the secret once', async () => {
    const create = jest.fn(async () => listed([ENDPOINT], [], { created: ID, secret: SECRET }));
    const { parent } = await mounted({ create });
    expect(parent.textContent).toContain('No endpoints yet.');
    button(parent, 'Add endpoint').click();
    expect(parent.textContent).toContain('Give the endpoint a name');
    const [label, url, ...boxes] = all(parent, 'input');
    label.value = ' Ticketing ';
    url.value = 'http://hooks.example.test';
    button(parent, 'Add endpoint').click();
    expect(parent.textContent).toContain('starts with https://');
    url.value = 'https://hooks.example.test/nofries';
    boxes.forEach((box, i) => { box.checked = i < 2; });
    button(parent, 'Add endpoint').click();
    await flush();
    expect(create).toHaveBeenCalledWith('Ticketing', 'https://hooks.example.test/nofries', ['assessment.updated', 'evidence.updated']);
    expect(parent.textContent).toContain(SECRET);
    expect(parent.textContent).toContain('It will not be shown again.');
    expect(parent.textContent).toContain('Waiting for the first successful delivery.');
    expect(parent.textContent).toContain('Sends: Check answers saved, Evidence added or changed.');
});

test('no event chosen is refused before sending', async () => {
    const create = jest.fn();
    const { parent } = await mounted({ create });
    const [label, url, ...boxes] = all(parent, 'input');
    label.value = 'Ticketing'; url.value = 'https://hooks.example.test';
    boxes.forEach(box => { box.checked = false; });
    button(parent, 'Add endpoint').click();
    expect(create).not.toHaveBeenCalled();
    expect(parent.textContent).toContain('Choose at least one event.');
});

test('test and rotate act on the endpoint; rotate shows the new secret', async () => {
    const live = { ...ENDPOINT, status: 'live', verifiedAt: '2026-12-09T00:01:00.000Z', lastAttemptAt: '2026-12-09T00:01:00.000Z', lastStatus: 204 };
    const event = { eventId: '22222222-2222-4222-8222-222222222222', endpointId: ID, type: 'webhook.test', occurredAt: '2026-12-09T00:00:30.000Z', status: 'delivered', attempts: 1, lastStatus: 204 };
    const testCall = jest.fn(async () => listed([live], [event], { tested: ID }));
    const rotate = jest.fn(async () => listed([live], [event], { rotated: ID, secret: SECRET }));
    const { parent } = await mounted({ read: jest.fn(async () => listed([live], [event])), test: testCall, rotate });
    expect(parent.textContent).toContain('Live.');
    expect(parent.textContent).toContain('answer 204');
    expect(parent.textContent).toContain('Test event to Ticketing');
    expect(parent.textContent).toContain('delivered.');
    button(parent, 'Send test').click();
    await flush();
    expect(testCall).toHaveBeenCalledWith(ID);
    expect(parent.textContent).toContain('Test event queued.');
    expect(parent.textContent).not.toContain(SECRET);
    button(parent, 'Rotate secret').click();
    await flush();
    expect(rotate).toHaveBeenCalledWith(ID);
    expect(parent.textContent).toContain(SECRET);
    expect(parent.textContent).toContain('The old secret stops working now.');
});

test('switching off needs a confirm and a refusal keeps the controls', async () => {
    const disable = jest.fn()
        .mockResolvedValueOnce({ status: 'refused', message: 'That endpoint was already switched off.' })
        .mockResolvedValueOnce(listed([{ ...ENDPOINT, status: 'off', disabledAt: '2026-12-09T01:00:00.000Z' }], [], { disabled: ID }));
    const { parent } = await mounted({ read: jest.fn(async () => listed([ENDPOINT])), disable });
    button(parent, 'Switch off').click();
    expect(disable).not.toHaveBeenCalled();
    button(parent, 'Confirm switch off').click();
    await flush();
    expect(parent.textContent).toContain('That endpoint was already switched off.');
    expect(button(parent, 'Switch off')).toBeDefined();
    button(parent, 'Switch off').click();
    button(parent, 'Confirm switch off').click();
    await flush();
    expect(disable).toHaveBeenCalledTimes(2);
    expect(parent.textContent).toContain('Switched off.');
    expect(button(parent, 'Send test')).toBeUndefined();
});

test('switching off another endpoint keeps a new secret on screen', async () => {
    const OTHER = { ...ENDPOINT, endpointId: '33333333-3333-4333-8333-333333333333', label: 'Old desk' };
    const rotate = jest.fn(async () => listed([ENDPOINT, OTHER], [], { rotated: ID, secret: SECRET }));
    const disable = jest.fn(async () => listed([ENDPOINT, { ...OTHER, status: 'off', disabledAt: '2026-12-09T01:00:00.000Z' }], [], { disabled: OTHER.endpointId }));
    const { parent } = await mounted({ read: jest.fn(async () => listed([ENDPOINT, OTHER])), rotate, disable });
    all(parent, 'button').find(el => el.getAttribute('aria-label') === 'Rotate the signing secret for Ticketing').click();
    await flush();
    expect(parent.textContent).toContain(SECRET);
    all(parent, 'button').filter(el => el.textContent === 'Switch off')[1].click();
    button(parent, 'Confirm switch off').click();
    await flush();
    expect(disable).toHaveBeenCalledWith(OTHER.endpointId);
    expect(parent.textContent).toContain(SECRET);
});

test('a second click while a change is pending sends once', async () => {
    let answer;
    const testCall = jest.fn(() => new Promise(resolve => { answer = resolve; }));
    const { parent } = await mounted({ read: jest.fn(async () => listed([ENDPOINT])), test: testCall });
    button(parent, 'Send test').click();
    button(parent, 'Send test').click();
    answer(listed([ENDPOINT], [], { tested: ID }));
    await flush();
    expect(testCall).toHaveBeenCalledTimes(1);
});

test('at the limit the form is replaced by a note', async () => {
    const live = n => ({ ...ENDPOINT, endpointId: ID.slice(0, -1) + n, label: 'Hook ' + n, status: 'live' });
    const { parent } = await mounted({ read: jest.fn(async () => listed([live(1), live(2), live(3)])) });
    expect(button(parent, 'Add endpoint')).toBeUndefined();
    expect(parent.textContent).toContain('3 endpoints switched on, the most allowed');
});
