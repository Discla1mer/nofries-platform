'use strict';
// Give paid access: one confirmed step from the customer list that grants every
// paid check (the paid assessment plan) to an account's own organisation.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { createDom } = require('./fixtures/dashboardDom');
const frameworkSource = fs.readFileSync(require.resolve('../api/shared/protectedAssets/frameworkActions.js'), 'utf8');
const listSource = fs.readFileSync(path.join(__dirname, '../api/shared/dashboardAdmin/accountLookupClient.js'), 'utf8');
const html = fs.readFileSync(require.resolve('../app/operator.html'), 'utf8');
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); };

const selector = { provider: 'external', subjectKey: 'synthetic-subject', tenantId: 'tenant-own', organisationId: 'org-own' };
const target = { email: 'owner@example.invalid', selector, name: 'Synthetic Bakery' };
const plan = { code: 'dashboard_score', status: 'active', validFrom: '2026-01-01T00:00:00.000Z' };
const found = (extra = {}) => ({ status: 'found', revisions: { membership: 4 }, memberships: [{ status: 'active' }], entitlements: [plan], ...extra });
const reply = (status, value) => ({ status, ok: status === 200, json: async () => value });

function service({ read = found(), approve, apply } = {}) {
    const { document, window } = createDom(), elements = {};
    for (const id of ['frameworkAccessPanel', 'frameworkAccessForm', 'frameworkAccessApply', 'frameworkAccessTarget', 'frameworkAccessStatus',
        'frameworkAccessWorkspace', 'frameworkAccessWorkspaceLabel']) elements[id] = document.createElement('div');
    document.getElementById = id => elements[id];
    document.body = { dataset: { page: 'operator' } };
    const form = elements.frameworkAccessForm;
    form.elements = {}; form.elements[Symbol.iterator] = function* () { yield* Object.values(this); };
    form.reportValidity = () => true; form.reset = jest.fn();
    const fetch = jest.fn(async (_url, options) => {
        const body = JSON.parse(options.body);
        if (!body.frameworkAccess) return reply(200, { result: read });
        const input = body.frameworkAccess;
        if (input.step === 'approve') return approve ? approve(input) : reply(200, { operationId: 'synthetic-op', action: input.action, tuple: input.tuple,
            approvalExpiresAt: new Date(Date.now() + 900000).toISOString() });
        return apply ? apply(input) : reply(200, { operationId: input.operationId, outcome: 'succeeded', granted: true });
    });
    const events = [];
    window.dispatchEvent = event => events.push(event.type);
    vm.runInNewContext(frameworkSource, { document, window, fetch, AbortController, Date, Event: class { constructor(type) { this.type = type; } },
        setTimeout: () => 1, clearTimeout: () => {} });
    return { paid: window.nofriesPaidAccess, fetch, events, sent: () => fetch.mock.calls.map(call => JSON.parse(call[1].body)) };
}

describe('the paid access service', () => {
    test('is announced to the page with three fixed reasons', () => {
        const s = service();
        expect(s.events).toContain('nofries-paid-access');
        expect(Object.keys(s.paid.reasons)).toEqual(['customer_paid', 'test_organisation', 'complimentary']);
    });

    test('reads the organisation, then approves and applies the whole paid plan with the fixed reason text', async () => {
        const s = service();
        const result = await s.paid.grantAll(target, 'customer_paid');
        expect(result).toEqual({ done: true, text: 'Paid access given to Synthetic Bakery: NIST CSF 2.0, ISO 27001 and Health Level 2.' });
        const [read, approve, apply] = s.sent();
        expect(read).toEqual(selector);
        const base = { selector, expectedMembershipRevision: 4, action: 'grant', confirmationEmail: 'owner@example.invalid',
            tuple: { moduleId: 'cyber_security', profileId: 'nf-paid-assessment-plan', version: '1' },
            reason: 'Customer paid for all paid checks (NZ$9.90 a month)' };
        expect(approve).toEqual({ frameworkAccess: { ...base, step: 'approve' } });
        expect(apply).toEqual({ frameworkAccess: { ...base, step: 'apply', operationId: 'synthetic-op' } });
    });

    test('an unknown reason sends nothing', async () => {
        const s = service();
        expect((await s.paid.grantAll(target, 'because')).done).toBe(false);
        expect(s.fetch).not.toHaveBeenCalled();
    });

    test.each([
        ['no active membership', { read: found({ memberships: [{ status: 'suspended' }] }) }, 'is not an active member of Synthetic Bakery'],
        ['no dashboard plan', { read: found({ entitlements: [] }) }, 'has no active dashboard plan yet'],
        ['already granted', { approve: () => reply(409, { code: 'dashboard_admin_framework_already_granted' }) }, 'Synthetic Bakery already has all paid checks'],
        ['refused sign-in record', { approve: () => reply(403, { code: 'dashboard_admin_access_denied' }) }, 'Refresh the list and try again']
    ])('%s stops before anything is applied and says nothing was changed', async (_name, options, words) => {
        const s = service(options);
        const result = await s.paid.grantAll(target, 'test_organisation');
        expect(result.done).toBe(false);
        expect(result.text).toContain(words); expect(result.text).toContain('Nothing was changed');
        expect(s.sent().some(body => body.frameworkAccess?.step === 'apply')).toBe(false);
    });

    test('an organisation that already has every paid check is flagged so the list can stop offering it', async () => {
        const s = service({ approve: () => reply(409, { code: 'dashboard_admin_framework_already_granted' }) });
        expect(await s.paid.grantAll(target, 'customer_paid')).toMatchObject({ done: false, already: true });
        const other = service({ approve: () => reply(403, { code: 'dashboard_admin_access_denied' }) });
        expect((await other.paid.grantAll(target, 'customer_paid')).already).toBeUndefined();
    });

    test.each([
        ['all', found({ paidChecks: 'all' }), 'Synthetic Bakery already has all paid checks. Nothing was changed.'],
        ['not_all', found({ paidChecks: 'not_all' }), ''],
        ['no_plan', found({ paidChecks: 'no_plan' }), 'Synthetic Bakery has no active dashboard plan yet, so paid access cannot be given. Nothing was changed.'],
        ['not_member', found({ paidChecks: 'all', memberships: [] }), 'owner@example.invalid is not an active member of Synthetic Bakery, so paid access cannot be given there. Nothing was changed.'],
        ['unknown', found(), ''],
        ['unknown', { status: 'unavailable' }, '']
    ])('a check before asking reports %s from one staff read and changes nothing', async (state, read, text) => {
        const s = service({ read });
        expect(await s.paid.check(target)).toEqual({ state, text });
        expect(s.sent()).toEqual([selector]);
    });

    test('a grant to an organisation the read shows has every paid check stops before approval', async () => {
        const s = service({ read: found({ paidChecks: 'all' }) });
        expect(await s.paid.grantAll(target, 'customer_paid')).toEqual({ done: false, already: true,
            text: 'Synthetic Bakery already has all paid checks. Nothing was changed.' });
        expect(s.sent()).toEqual([selector]);
    });

    test('a failed apply is reported as unconfirmed, never as done', async () => {
        const s = service({ apply: () => reply(503, { code: 'dashboard_admin_unavailable' }) });
        expect(await s.paid.grantAll(target, 'complimentary')).toEqual({ done: false, text: 'Outcome unconfirmed. Check the staff record before retrying.' });
    });
});

describe('Give paid access on the customer list', () => {
    const account = (extra = {}) => ({ provider: 'external', readable: true, email: 'owner@example.invalid', accountType: 'company', plan: 'starter',
        createdAt: null, activatedAt: '2026-12-11T01:00:00.000Z', signup: 'activated', signIn: 'active', organisationsComplete: true,
        organisations: [{ name: 'Synthetic Bakery', kind: 'own' }], selector, ...extra });
    function list(rows, { paidOn = true, check = null, result = { done: true, text: 'Paid access given to Synthetic Bakery: NIST CSF 2.0, ISO 27001 and Health Level 2.' } } = {}) {
        const session = { status: 200, ok: true, redirected: false, headers: { get: () => 'application/json' }, json: async () => ({ authenticated: true, purpose: 'operator_dashboard' }) };
        const fetch = jest.fn(async url => url === '/api/dashboard/session' ? session
            : { status: 200, ok: true, redirected: false, headers: { get: () => 'application/json' }, json: async () => ({ rows, truncated: false }) });
        const timers = [], { document, window } = createDom(), nodes = new Map(), create = document.createElement;
        document.createElement = tag => {
            const node = create(tag);
            for (const [method, child] of Object.entries({ createCaption: 'caption', createTHead: 'thead', createTBody: 'tbody', insertRow: 'tr', insertCell: 'td' }))
                node[method] = () => { const item = document.createElement(child); node.append(item); return item; };
            if (tag === 'dialog') { node.open = false; node.showModal = jest.fn(() => { node.open = true; }); node.close = jest.fn(() => { node.open = false; }); }
            return node;
        };
        for (const match of html.matchAll(/<(\w+)\b[^>]*\bid="((?:accountL(?:ookup|ist)|adminStat-)[^"]+)"[^>]*>/g)) { const node = document.createElement(match[1]); node.value = ''; nodes.set(match[2], node); }
        document.getElementById = id => nodes.get(id);
        nodes.get('accountLookupForm').append(document.createElement('button'));
        window.dispatchEvent = event => window.dispatch(event.type);
        const grantAll = jest.fn(async () => result);
        window.nofriesAccountWipe = { perform: jest.fn(), available: () => true };
        const checked = check ? jest.fn(async () => check) : null;
        if (paidOn) window.nofriesPaidAccess = { reasons: { customer_paid: 'Customer paid', test_organisation: 'Test organisation', complimentary: 'Complimentary' }, grantAll,
            ...(checked ? { check: checked } : {}) };
        vm.runInNewContext(listSource, { document, window, Event: class { constructor(type) { this.type = type; } }, fetch, AbortController,
            setTimeout: (fn, ms) => { timers.push([fn, ms]); return timers.length; }, clearTimeout: jest.fn() });
        const dialog = nodes.get('accountListPanel').querySelector('dialog');
        const buttons = name => nodes.get('accountListResults').querySelectorAll('button').filter(item => item.textContent === name);
        const load = async () => { await timers.find(([, ms]) => ms === 0)[0](); };
        const reasons = () => dialog.querySelector('select').children.map(option => option.value);
        const pick = why => { const select = dialog.querySelector('select'); select.value = why; [...select.events.change].forEach(fn => fn({ currentTarget: select })); };
        const yes = label => dialog.querySelectorAll('button').find(item => item.textContent === label);
        return { nodes, dialog, buttons, load, grantAll, checked, reasons, pick, yes, window };
    }

    test('only activated accounts with a selector get the button, and only when the service is loaded', async () => {
        const h = list([account(), account({ email: 'new@example.invalid', signup: 'unfinished', activatedAt: null }), account({ email: 'x@example.invalid', selector: undefined })]);
        await h.load();
        expect(h.buttons('Give paid access')).toHaveLength(1);
        expect(h.buttons('Give paid access')[0].getAttribute('aria-label')).toBe('Give paid access to owner@example.invalid');
        expect(h.buttons('Give paid access')[0].hidden).toBe(false);
        const off = list([account()], { paidOn: false });
        await off.load();
        expect(off.buttons('Give paid access')[0].hidden).toBe(true);
    });

    test('one confirmation names the organisation and account, needs a paid access reason, then grants in one step', async () => {
        const h = list([account()]);
        await h.load();
        h.buttons('Give paid access')[0].click();
        expect(h.dialog.showModal).toHaveBeenCalled();
        expect(h.dialog.textContent).toContain('Give Synthetic Bakery all paid checks?');
        expect(h.dialog.textContent).toContain('organisation org-own');
        expect(h.dialog.textContent).toContain('owner@example.invalid');
        expect(h.reasons()).toEqual(['', 'customer_paid', 'test_organisation', 'complimentary']);
        expect(h.yes('Yes, give paid access').disabled).toBe(true);
        h.yes('Yes, give paid access').click(); await flush();
        expect(h.grantAll).not.toHaveBeenCalled();
        h.pick('customer_paid');
        h.yes('Yes, give paid access').click(); await flush();
        expect(h.grantAll).toHaveBeenCalledTimes(1);
        expect(h.grantAll).toHaveBeenCalledWith({ email: 'owner@example.invalid', selector, name: 'Synthetic Bakery' }, 'customer_paid');
        expect(h.nodes.get('accountListResults').textContent).toContain('Paid access given to Synthetic Bakery');
        const given = h.buttons('Paid access given')[0];
        expect(given.disabled).toBe(true);
    });

    test('a consultant is told it is their own practice; Cancel grants nothing; Delete afterwards offers the wipe reasons again', async () => {
        const h = list([account({ accountType: 'consultant', organisations: [{ name: 'Synthetic Advisory', kind: 'own' }, { name: 'Client Co', kind: 'client' }] })]);
        await h.load();
        h.buttons('Give paid access')[0].click();
        expect(h.dialog.textContent).toContain("consultant's own practice, not a client company");
        h.dialog.querySelectorAll('button').find(item => item.textContent === 'Cancel').click();
        expect(h.grantAll).not.toHaveBeenCalled();
        h.buttons('Delete')[0].click();
        expect(h.reasons()).toEqual(['', 'test_account', 'customer_request', 'retention_rule']);
    });

    test('a refusal is shown on the row and the button stays usable', async () => {
        const h = list([account()], { result: { done: false, text: 'Request refused. Refresh the list and try again. Nothing was changed.' } });
        await h.load();
        h.buttons('Give paid access')[0].click(); h.pick('test_organisation');
        h.yes('Yes, give paid access').click(); await flush();
        expect(h.nodes.get('accountListResults').textContent).toContain('Request refused');
        expect(h.buttons('Give paid access')[0].disabled).toBe(false);
    });

    test('an organisation that already has every paid check turns the button into a disabled "Has all paid checks"', async () => {
        const h = list([account()], { result: { done: false, already: true, text: 'Synthetic Bakery already has all paid checks. Nothing was changed.' } });
        await h.load();
        h.buttons('Give paid access')[0].click(); h.pick('test_organisation');
        h.yes('Yes, give paid access').click(); await flush();
        expect(h.nodes.get('accountListResults').textContent).toContain('already has all paid checks');
        expect(h.buttons('Give paid access')).toHaveLength(0);
        expect(h.buttons('Has all paid checks')[0].disabled).toBe(true);
    });

    test('pressing the button first checks the organisation: one with every paid check says so on the button, with no confirmation', async () => {
        const h = list([account()], { check: { state: 'all', text: 'Synthetic Bakery already has all paid checks. Nothing was changed.' } });
        await h.load();
        h.buttons('Give paid access')[0].click(); await flush();
        expect(h.checked).toHaveBeenCalledWith({ email: 'owner@example.invalid', selector, name: 'Synthetic Bakery' });
        expect(h.dialog.showModal).not.toHaveBeenCalled();
        expect(h.grantAll).not.toHaveBeenCalled();
        expect(h.nodes.get('accountListResults').textContent).toContain('already has all paid checks');
        expect(h.buttons('Give paid access')).toHaveLength(0);
        expect(h.buttons('Has all paid checks')[0].disabled).toBe(true);
    });

    test('an organisation without every paid check goes on to the confirmation', async () => {
        const h = list([account()], { check: { state: 'not_all', text: '' } });
        await h.load();
        h.buttons('Give paid access')[0].click(); await flush();
        expect(h.dialog.showModal).toHaveBeenCalled();
        expect(h.dialog.textContent).toContain('Give Synthetic Bakery all paid checks?');
        h.pick('customer_paid'); h.yes('Yes, give paid access').click(); await flush();
        expect(h.grantAll).toHaveBeenCalledTimes(1);
    });

    test('a check that finds no plan says so on the row, asks nothing and leaves the button usable', async () => {
        const h = list([account()], { check: { state: 'no_plan', text: 'Synthetic Bakery has no active dashboard plan yet, so paid access cannot be given. Nothing was changed.' } });
        await h.load();
        h.buttons('Give paid access')[0].click(); await flush();
        expect(h.dialog.showModal).not.toHaveBeenCalled();
        expect(h.nodes.get('accountListResults').textContent).toContain('has no active dashboard plan yet');
        expect(h.buttons('Give paid access')[0].disabled).toBe(false);
    });
});

test('the paid access card opens on all paid checks and Grant', () => {
    expect(html).toMatch(/<option value="plan" selected>All paid checks: NIST CSF 2.0, ISO 27001 and Health Level 2<\/option>/);
    expect(html).toMatch(/<option value="grant" selected>Grant<\/option>/);
});
