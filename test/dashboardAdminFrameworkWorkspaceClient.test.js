'use strict';
const fs = require('node:fs'), vm = require('node:vm');
const { createDom } = require('./fixtures/dashboardDom');
const source = fs.readFileSync(require.resolve('../api/shared/protectedAssets/frameworkActions.js'), 'utf8');
const html = fs.readFileSync(require.resolve('../app/operator.html'), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
const own = { provider: 'external', subjectKey: 'synthetic-subject', tenantId: 'tenant-own', organisationId: 'org-own' };
const client = { ...own, tenantId: 'tenant-client', organisationId: 'org-client' };
const row = (extra = {}) => ({ email: 'consultant@example.invalid', organisation: 'Own practice', selector: own,
    workspaces: [{ name: 'Own practice', kind: 'own', selector: own }, { name: 'Synthetic Client', kind: 'client', selector: client }], ...extra });
const plan = { code: 'dashboard_score', status: 'active', validFrom: '2026-01-01T00:00:00.000Z' };
const found = (extra = {}) => ({ status: 'found', revisions: { membership: 3 }, memberships: [{ status: 'active' }], entitlements: [plan], ...extra });

function fixture(reads = {}) {
    const { document, window } = createDom(), elements = {};
    for (const id of ['frameworkAccessPanel', 'frameworkAccessForm', 'frameworkAccessApply', 'frameworkAccessTarget', 'frameworkAccessStatus',
        'frameworkAccessWorkspace', 'frameworkAccessWorkspaceLabel']) elements[id] = document.createElement('div');
    document.getElementById = id => elements[id];
    document.body = { dataset: { page: 'operator' } };
    const form = elements.frameworkAccessForm, field = value => ({ value, disabled: false });
    form.elements = { profile: field('plan'), action: field('grant'), email: field('consultant@example.invalid'), reason: field('Synthetic invoice paid') };
    form.elements[Symbol.iterator] = function* () { yield* Object.values(this); };
    form.reportValidity = () => true; form.reset = jest.fn();
    Object.assign(window, { nofriesAccountSelection: null });
    const fetch = jest.fn(async (url, options) => {
        const body = JSON.parse(options.body);
        if (!body.frameworkAccess) {
            const result = reads[body.organisationId] ?? found();
            return { ok: true, status: 200, json: async () => ({ result }) };
        }
        const input = body.frameworkAccess;
        return { ok: true, status: 200, json: async () => ({ operationId: 'synthetic-op', action: input.action, tuple: input.tuple,
            approvalExpiresAt: new Date(Date.now() + 900000).toISOString() }) };
    });
    vm.runInNewContext(source, { document, window, fetch, AbortController, Date, setTimeout: () => 1, clearTimeout: () => {} });
    const pick = async (selected, index = 0) => {
        window.nofriesAccountSelection = selected; window.dispatch('nofries-account-selection'); await flush();
        if (index) { elements.frameworkAccessWorkspace.value = String(index); for (const fn of elements.frameworkAccessWorkspace.events.change) fn(); await flush(); }
    };
    const submit = async () => { for (const fn of form.events.submit) fn({ preventDefault() {} }); await flush(); };
    return { elements, fetch, pick, submit };
}

test('the operator page carries the workspace picker the card binds', () => {
    expect(html).toContain('id="frameworkAccessWorkspace"');
    expect(html).toContain('id="frameworkAccessWorkspaceLabel"');
});
test('a consultant client workspace is read, then approved with its own selector and membership revision', async () => {
    const f = fixture({ 'org-client': found({ revisions: { membership: 9 } }) });
    await f.pick(row(), 1);
    expect(f.elements.frameworkAccessWorkspaceLabel.hidden).toBe(false);
    expect(f.elements.frameworkAccessWorkspace.children.map(option => option.textContent)).toEqual(['Own practice (own)', 'Synthetic Client (client)']);
    expect(f.elements.frameworkAccessForm.hidden).toBe(false);
    expect(f.elements.frameworkAccessTarget.textContent).toContain('Synthetic Client (client workspace)');
    await f.submit();
    const sent = JSON.parse(f.fetch.mock.calls.at(-1)[1].body).frameworkAccess;
    expect(sent).toMatchObject({ selector: client, expectedMembershipRevision: 9, step: 'approve', confirmationEmail: 'consultant@example.invalid' });
    expect(f.elements.frameworkAccessApply.disabled).toBe(false);
});
test('an account with one workspace hides the picker and targets its own organisation', async () => {
    const f = fixture();
    await f.pick(row({ workspaces: undefined }));
    expect(f.elements.frameworkAccessWorkspaceLabel.hidden).toBe(true);
    expect(JSON.parse(f.fetch.mock.calls[0][1].body)).toEqual(own);
    expect(f.elements.frameworkAccessForm.hidden).toBe(false);
});
test.each([
    ['no plan', found({ entitlements: [] }), /no active dashboard plan/],
    ['an expired-only plan', found({ entitlements: [{ ...plan, status: 'revoked' }] }), /no active dashboard plan/],
    ['no membership', { status: 'not_found' }, /not an active member/],
    ['a suspended membership', found({ memberships: [{ status: 'suspended' }] }), /not an active member/],
    ['an unreadable workspace', { status: 'unavailable' }, /Could not read/]
])('a workspace with %s keeps the form closed', async (_, result, text) => {
    const f = fixture({ 'org-client': result });
    await f.pick(row(), 1);
    expect(f.elements.frameworkAccessForm.hidden).toBe(true);
    expect(f.elements.frameworkAccessTarget.textContent).toMatch(text);
    const calls = f.fetch.mock.calls.length; await f.submit(); expect(f.fetch).toHaveBeenCalledTimes(calls);
});
test('switching workspace drops an approval made for the previous one', async () => {
    const f = fixture();
    await f.pick(row());
    await f.submit(); expect(f.elements.frameworkAccessApply.disabled).toBe(false);
    f.elements.frameworkAccessWorkspace.value = '1'; for (const fn of f.elements.frameworkAccessWorkspace.events.change) fn(); await flush();
    expect(f.elements.frameworkAccessApply.disabled).toBe(true);
    expect(JSON.parse(f.fetch.mock.calls.at(-1)[1].body)).toEqual(client);
});
test('re-selecting the same account re-reads the chosen workspace, so a failed read can be retried', async () => {
    const reads = { 'org-client': { status: 'unavailable' } }, f = fixture(reads), selected = row();
    await f.pick(selected, 1);
    expect(f.elements.frameworkAccessForm.hidden).toBe(true);
    reads['org-client'] = found({ revisions: { membership: 11 } });
    await f.pick(selected);
    expect(f.elements.frameworkAccessWorkspace.value).toBe('1');
    expect(JSON.parse(f.fetch.mock.calls.at(-1)[1].body)).toEqual(client);
    expect(f.elements.frameworkAccessForm.hidden).toBe(false);
    await f.submit();
    expect(JSON.parse(f.fetch.mock.calls.at(-1)[1].body).frameworkAccess).toMatchObject({ selector: client, expectedMembershipRevision: 11 });
});
