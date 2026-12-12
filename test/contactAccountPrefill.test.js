'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = name => fs.readFileSync(path.join(__dirname, '../js', name), 'utf8');
const customer = {
    schemaVersion: 1, authenticated: true, purpose: 'customer', accountType: 'company',
    accountName: 'Casey Example', accountLabel: 'casey@example.test',
    generation: 'a'.repeat(64), selectedBindingId: '10000000-0000-4000-8000-000000000001',
    expiresAt: new Date(Date.now() + 3600000).toISOString()
};
const dashboard = { schemaVersion: 1, context: { displayName: 'Fictional Harbour Studio' } };
const json = value => ({ ok: true, json: async () => value });
const flush = () => new Promise(resolve => setImmediate(resolve));

function openContact(session, bootstrap = json(dashboard), search = '?service=managed_it') {
    const fetch = jest.fn().mockResolvedValueOnce(session).mockResolvedValueOnce(bootstrap);
    const events = {};
    const listen = (type, fn) => (events[type] ||= []).push(fn);
    const form = { addEventListener: listen };
    const fields = { 'contact-form': form };
    const input = id => fields['contact-' + id];
    for (const id of ['name', 'email', 'organisation', 'message', 'status', 'send']) {
        fields['contact-' + id] = { value: '', maxLength: { name: 120, email: 254, organisation: 160 }[id] };
    }
    const document = { body: { dataset: { page: 'contact' } }, getElementById: id => fields[id] };
    const window = { fetch, addEventListener: listen, location: { search } };
    const context = { window, document, URLSearchParams, AbortController };
    vm.runInNewContext(script('enquiry-availability.js'), context);
    window.enquiryAvailability = async () => ({ available: true });
    vm.runInNewContext(script('contact.js'), context);
    return {
        fetch, input, window,
        values: () => ['name', 'email', 'organisation'].map(key => input(key).value),
        dispatch: (type, event) => events[type].forEach(fn => fn(event))
    };
}

test.each(['?service=managed_it', '?service=managed_security_90', ''])('contact page %s uses the current customer and selected organisation', async search => {
    const page = openContact(json(customer), json(dashboard), search);
    await flush();
    expect(page.values()).toEqual(['Casey Example', 'casey@example.test', 'Fictional Harbour Studio']);
    expect(page.input('message').value).toEqual(search ? expect.stringContaining('Managed IT') : '');
    expect(page.window.location).toEqual({ search });
    const options = { method: 'GET', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error' };
    expect(page.fetch.mock.calls).toEqual([
        ['/api/dashboard/session', expect.objectContaining({ ...options, headers: {
            Accept: 'application/json',
            'X-NoFries-Dashboard-Capabilities': 'work-queue-v1 account-label-v1 contact-request-v1 account-identity-v1'
        } })],
        ['/api/dashboard/bootstrap', expect.objectContaining({ ...options, headers: {
            Accept: 'application/json', 'X-NoFries-Dashboard-Generation': customer.generation
        } })]
    ]);
});

test.each([
    ['signed out', { ok: false }], ['unauthenticated', json({ ...customer, authenticated: false })],
    ['operator', json({ ...customer, purpose: 'operator_dashboard' })],
    ['expired', json({ ...customer, expiresAt: new Date(0).toISOString() })],
    ['invalid generation', json({ ...customer, generation: '' })],
    ['unreadable', { ok: true, json: async () => { throw new Error(); } }]
])('%s leaves the public form available without an organisation read', async (_, response) => {
    const page = openContact(response);
    await flush();
    expect(page.values()).toEqual(['', '', '']);
    expect(page.input('send').disabled).toBe(false);
    expect(page.fetch).toHaveBeenCalledTimes(1);
});

test('a rejected selection leaves no stale account data', async () => {
    const page = openContact(json(customer), { ok: false });
    await flush();
    expect(page.values()).toEqual(['', '', '']);
});

test('a customer without a selection or saved name gets only their email', async () => {
    const page = openContact(json({ ...customer, accountName: 'unknown', selectedBindingId: null }));
    await flush();
    expect(page.values()).toEqual(['', customer.accountLabel, '']);
    expect(page.fetch).toHaveBeenCalledTimes(1);
});

test('a late read respects existing values and fields edited then cleared', async () => {
    const page = openContact(json(customer));
    page.input('name').value = 'My draft';
    page.dispatch('input', { target: page.input('organisation') });
    await flush();
    expect(page.values()).toEqual(['My draft', customer.accountLabel, '']);
});

test('history navigation clears account values and checks the current session on return', async () => {
    const page = openContact(json(customer));
    await flush();
    page.input('name').value = 'My edit';
    page.dispatch('input', { target: page.input('name') });
    page.dispatch('pagehide');
    expect(page.values()).toEqual(['My edit', '', '']);
    page.fetch.mockResolvedValueOnce({ ok: false });
    page.dispatch('pageshow', { persisted: true });
    await flush();
    expect(page.fetch).toHaveBeenCalledTimes(3);
    expect(page.values()).toEqual(['My edit', '', '']);
});
