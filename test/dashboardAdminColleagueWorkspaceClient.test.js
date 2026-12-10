'use strict';
const fs = require('node:fs'), vm = require('node:vm');
const { createDom } = require('./fixtures/dashboardDom');
const source = fs.readFileSync(require.resolve('../api/shared/protectedAssets/colleagueInvitationActions.js'), 'utf8');
const html = fs.readFileSync(require.resolve('../app/operator.html'), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
const own = { provider: 'external', subjectKey: 'synthetic-subject', tenantId: 'tenant-own', organisationId: 'org-own' };
const client = { ...own, tenantId: 'tenant-client', organisationId: 'org-client' };
const row = (extra = {}) => ({ email: 'consultant@example.invalid', organisation: 'Own practice', selector: own, membershipRevision: 4,
    memberships: [{ status: 'active' }],
    workspaces: [{ name: 'Own practice', kind: 'own', selector: own }, { name: 'Synthetic Client', kind: 'client', selector: client }], ...extra });
const found = (extra = {}) => ({ status: 'found', revisions: { membership: 3 }, memberships: [{ status: 'active' }], ...extra });

function fixture(reads = {}) {
    const { document, window } = createDom(), elements = {};
    for (const id of ['colleaguePanel', 'colleagueForm', 'colleagueApply', 'colleagueTarget', 'colleagueStatus',
        'colleagueWorkspace', 'colleagueWorkspaceLabel']) elements[id] = document.createElement('div');
    document.getElementById = id => elements[id];
    document.body = { dataset: { page: 'operator' } };
    const form = elements.colleagueForm, field = value => ({ value, disabled: false, required: false });
    form.elements = { action: field('add'), colleagueEmail: field('colleague@example.invalid'), role: field('editor'),
        reasonCode: field('customer_request'), email: field('consultant@example.invalid') };
    form.elements[Symbol.iterator] = function* () { yield* Object.values(this); };
    form.reportValidity = () => true; form.reset = jest.fn();
    Object.assign(window, { nofriesAccountSelection: null });
    const fetch = jest.fn(async (url, options) => {
        const body = JSON.parse(options.body);
        if (!body.colleagueInvitation) {
            const result = reads[body.organisationId] ?? found();
            return { ok: true, status: 200, json: async () => ({ result }) };
        }
        const input = body.colleagueInvitation;
        return { ok: true, status: 200, json: async () => ({ operationId: 'synthetic-op', action: input.action, witness: { live: 0 },
            approvalExpiresAt: new Date(Date.now() + 900000).toISOString() }) };
    });
    vm.runInNewContext(source, { document, window, fetch, AbortController, Date, Number, setTimeout: () => 1, clearTimeout: () => {} });
    const pick = async (selected, index = 0) => {
        window.nofriesAccountSelection = selected; window.dispatch('nofries-account-selection'); await flush();
        if (index) { elements.colleagueWorkspace.value = String(index); for (const fn of elements.colleagueWorkspace.events.change) fn(); await flush(); }
    };
    const submit = async () => { for (const fn of form.events.submit) fn({ preventDefault() {} }); await flush(); };
    return { elements, fetch, pick, submit };
}

test('the operator page carries the company picker the Colleagues panel binds', () => {
    expect(html).toContain('id="colleagueWorkspace"');
    expect(html).toContain('id="colleagueWorkspaceLabel"');
});
test("a consultant's client company is read, then approved with its own selector and membership revision", async () => {
    const f = fixture({ 'org-client': found({ revisions: { membership: 9 } }) });
    await f.pick(row(), 1);
    expect(f.elements.colleagueWorkspaceLabel.hidden).toBe(false);
    expect(f.elements.colleagueWorkspace.children.map(option => option.textContent)).toEqual(['Own practice (own)', 'Synthetic Client (client)']);
    expect(JSON.parse(f.fetch.mock.calls[0][1].body)).toEqual(client);
    expect(f.elements.colleagueForm.hidden).toBe(false);
    expect(f.elements.colleagueTarget.textContent).toContain('Synthetic Client (client company) (org-client)');
    await f.submit();
    const sent = JSON.parse(f.fetch.mock.calls.at(-1)[1].body).colleagueInvitation;
    expect(sent).toMatchObject({ selector: client, expectedMembershipRevision: 9, step: 'approve', action: 'add', role: 'editor',
        confirmationEmail: 'consultant@example.invalid' });
    expect(f.elements.colleagueApply.disabled).toBe(false);
});
test('the own company needs no read and keeps the account membership revision', async () => {
    const f = fixture();
    await f.pick(row());
    expect(f.fetch).not.toHaveBeenCalled();
    expect(f.elements.colleagueForm.hidden).toBe(false);
    await f.submit();
    expect(JSON.parse(f.fetch.mock.calls.at(-1)[1].body).colleagueInvitation).toMatchObject({ selector: own, expectedMembershipRevision: 4 });
});
test('an account with one company hides the picker and targets its own organisation', async () => {
    const f = fixture();
    await f.pick(row({ workspaces: undefined }));
    expect(f.elements.colleagueWorkspaceLabel.hidden).toBe(true);
    expect(f.elements.colleagueTarget.textContent).toBe('Company: Own practice (org-own). Account: consultant@example.invalid');
    expect(f.elements.colleagueForm.hidden).toBe(false);
});
test.each([
    ['no membership', { status: 'not_found' }, /not an active member/],
    ['a suspended membership', found({ memberships: [{ status: 'suspended' }] }), /not an active member/],
    ['no membership revision', found({ revisions: {} }), /not an active member/],
    ['an unreadable company', { status: 'unavailable' }, /Could not read Synthetic Client/]
])('a client company with %s keeps the form closed', async (_, result, text) => {
    const f = fixture({ 'org-client': result });
    await f.pick(row(), 1);
    expect(f.elements.colleagueForm.hidden).toBe(true);
    expect(f.elements.colleagueTarget.textContent).toMatch(text);
    const calls = f.fetch.mock.calls.length; await f.submit(); expect(f.fetch).toHaveBeenCalledTimes(calls);
});
test('switching company drops an approval made for the previous one', async () => {
    const f = fixture();
    await f.pick(row());
    await f.submit(); expect(f.elements.colleagueApply.disabled).toBe(false);
    f.elements.colleagueWorkspace.value = '1'; for (const fn of f.elements.colleagueWorkspace.events.change) fn(); await flush();
    expect(f.elements.colleagueApply.disabled).toBe(true);
    expect(JSON.parse(f.fetch.mock.calls.at(-1)[1].body)).toEqual(client);
});
test('re-selecting the same account re-reads the chosen client company, so a failed read can be retried', async () => {
    const reads = { 'org-client': { status: 'unavailable' } }, f = fixture(reads), selected = row();
    await f.pick(selected, 1);
    expect(f.elements.colleagueForm.hidden).toBe(true);
    reads['org-client'] = found({ revisions: { membership: 11 } });
    await f.pick(selected);
    expect(f.elements.colleagueWorkspace.value).toBe('1');
    expect(f.elements.colleagueForm.hidden).toBe(false);
    await f.submit();
    expect(JSON.parse(f.fetch.mock.calls.at(-1)[1].body).colleagueInvitation).toMatchObject({ selector: client, expectedMembershipRevision: 11 });
});
