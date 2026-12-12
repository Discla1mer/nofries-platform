'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { createDom } = require('./fixtures/dashboardDom');
const shell = require('../api/shared/protectedAssets/dashboardShell');
const { fixture } = require('./fixtures/dashboardFixture');
const { projectDashboard } = require('../api/shared/appLifecycle/dashboardProjection');

const SOURCE = fs.readFileSync(path.join(__dirname, '../js/dashboard-loader.js'), 'utf8');
const A = '10000000-0000-4000-8000-000000000001';
const B = '10000000-0000-4000-8000-000000000002';
const C = '10000000-0000-4000-8000-000000000003';
const D = '10000000-0000-4000-8000-000000000004';
const GA = 'a'.repeat(64);
const GB = 'b'.repeat(64);
const ids = ['dashboardEntry', 'dashboardStatusPanel', 'dashboardHeading', 'dashboardMessage', 'dashboardStatus',
    'dashboardRetry', 'dashboardSignIn', 'dashboardSignOut', 'dashboardChooser', 'dashboardChoices',
    'dashboardMore', 'dashboardApp', 'dashboardApplicationIntegrity', 'dashboardStyleIntegrity', 'dashboardSkipLink',
    'dashboardOrganisationSearch', 'dashboardOrganisationStatus', 'dashboardOrganisationSearchControls', 'dashboardOrganisationClear',
    'dashboardOrganisationCount', 'dashboardOrganisationEmpty'];
const csrfToken = 'c'.repeat(43);
const state = (selectedBindingId = null, generation = GA, extra = {}) => ({ schemaVersion: 1, authenticated: true,
    purpose: 'customer', accountType: 'consultant', expiresAt: '2026-09-09T00:30:00.000Z', generation, selectedBindingId, ...extra });
const listing = (bindings, nextAfterBindingId = null) => ({ schemaVersion: 1, bindings, nextAfterBindingId });
const row = (bindingId, organisationLabel) => ({ bindingId, organisationLabel });
const client = (requestId, organisationName, status) => ({ requestId, organisationName, status });
const clients = (records, remaining = 1) => ({ csrfToken, state: { status: 'clients', clients: records, remaining } });
const projection = name => projectDashboard(fixture({ now: '2026-09-08T23:30:00.000Z', name }));
const response = (status, value) => ({ status, ok: status >= 200 && status < 300, redirected: false, type: 'basic',
    headers: { get: () => 'application/json; charset=utf-8' }, json: async () => value });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
async function flush() { for (let i = 0; i < 35; i += 1) await Promise.resolve(); }

// Actual loader and dashboard shell, with controlled DOM and transport. This
// proves navigation and request identity, not browser layout or live access.
function harness(hash = '#organisations', localStorage, provider = 'staff', search) {
    const { document, window } = createDom();
    if (search !== undefined) {
        window.location.search = search; window.location.pathname = '/dashboard';
        window.history.replaceState = (_state, _title, url) => { const at = url.indexOf('#'); window.location.hash = at >= 0 ? url.slice(at) : ''; window.location.search = ''; };
    }
    if (localStorage) window.localStorage = localStorage;
    const createElement = document.createElement;
    document.createElement = tag => {
        const node = createElement(tag);
        Object.defineProperty(node, 'id', { get: () => node.getAttribute('id') || '', set: value => node.setAttribute('id', value) });
        node.contains = child => node === child || node.children.some(item => item.contains(child));
        return node;
    };
    const elements = Object.fromEntries(ids.map(id => [id, document.createElement('div')]));
    Object.entries(elements).forEach(([id, node]) => { node.id = id; });
    const findId = (node, id) => !node ? null : node.id === id ? node : node.children.map(child => findId(child, id)).find(Boolean) || null;
    document.body = document.createElement('body'); document.body.dataset.page = 'operator-dashboard';
    document.body.dataset.customerProvider = provider; document.body.append(elements.dashboardEntry);
    document.getElementById = id => elements[id] || findId(document.body, id);
    document.querySelectorAll = selector => document.body.querySelectorAll(selector);
    document.querySelector = selector => document.body.querySelector(selector);
    const leaveLink = document.createElement('a'); leaveLink.dataset.dashboardLeave = '';
    leaveLink.setAttribute('href', '/roadmap.html'); document.body.append(leaveLink);
    const switchAccount = document.createElement('a'); switchAccount.id = 'dashboardSwitchAccount'; switchAccount.dataset.dashboardLeave = '';
    switchAccount.setAttribute('href', '/login?account=choose'); document.body.append(switchAccount);
    elements.dashboardEntry.append(elements.dashboardStatusPanel, elements.dashboardChooser, elements.dashboardApp);
    document.head = document.createElement('head'); const native = [];
    document.head.append = node => { native.push(node); document.head.children.push(node); };
    document.head.removeChild = node => { document.head.children = document.head.children.filter(item => item !== node); };
    const sri = 'sha256-' + crypto.createHash('sha256').update('approved bytes').digest('base64');
    elements.dashboardApplicationIntegrity.setAttribute('content', sri);
    elements.dashboardStyleIntegrity.setAttribute('content', sri);
    window.location.hash = hash; window.crypto = { randomUUID: crypto.randomUUID }; window.setTimeout = setTimeout;
    window.clearTimeout = clearTimeout;
    window.confirm = jest.fn(() => false); window.location.assign = jest.fn();
    const unload = [];
    const listen = window.addEventListener;
    window.addEventListener = (name, handler) => { if (name === 'beforeunload') unload.push(handler); listen(name, handler); };
    const requests = []; const fetch = (url, init) => { const work = deferred(); requests.push({ url, init, ...work }); return work.promise; };
    vm.runInContext(SOURCE, vm.createContext({ document, window, fetch, AbortController, Date, console }), { filename: 'dashboard-loader.js' });
    async function reply(index, status, value) {
        expect(requests[index]).toBeDefined(); requests[index].resolve(response(status, value)); await flush();
    }
    async function mount(index, value, name) {
        await reply(index, 200, projection(name));
        window.NoFriesDashboard = shell;
        native.slice(-2).forEach(node => node.onload()); await flush();
        await reply(index + 1, 200, value);
    }
    return { document, window, elements, requests, reply, mount, leaveLink, switchAccount, unload,
        get status() { return document.body.dataset.dashboardState; },
        get back() { return document.getElementById('consultantPortfolioControls'); } };
}

beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(new Date('2026-09-08T23:30:00.000Z')); });
afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); });

function search(h, value) {
    const input = h.elements.dashboardOrganisationSearch; input.value = value;
    for (const handler of input.events.input || []) handler();
}

function filterStatus(h, value) {
    const select = h.elements.dashboardOrganisationStatus; select.value = value;
    for (const handler of select.events.change || []) handler();
}

// #1449: one organisation needs no search box or status filter.
test('search and status filter show only once there is more than one organisation', async () => {
    const one = harness(); await flush();
    await one.reply(0, 200, state()); await one.reply(1, 200, listing([row(A, 'Own consultancy')]));
    expect(one.elements.dashboardChoices.children).toHaveLength(1);
    expect(one.elements.dashboardOrganisationSearchControls.hidden).toBe(true);
    const two = harness(); await flush();
    await two.reply(0, 200, state()); await two.reply(1, 200, listing([row(A, 'Own consultancy'), row(B, 'Client')]));
    expect(two.elements.dashboardOrganisationSearchControls.hidden).toBe(false);
    expect(two.elements.dashboardOrganisationCount.textContent).toBe('2 organisations loaded');
});

test('combined name and status filters cover loaded rows without requests and keep exact selection', async () => {
    const h = harness(); await flush();
    await h.reply(0, 200, state(null, GA, { clientSetupAvailable: true }));
    await h.reply(1, 200, listing([row(A, 'Own consultancy'), row(B, 'Māori client')]));
    await h.reply(2, 200, clients([client(C, 'Draft client', 'pending')]));
    const input = h.elements.dashboardOrganisationSearch; input.focus(); search(h, ' CLIENT ');
    expect(h.elements.dashboardChoices.children.map(node => node.hidden)).toEqual([true, false, false]);
    expect(h.elements.dashboardOrganisationCount.textContent).toBe('2 of 3 loaded organisations shown');
    expect(h.document.activeElement).toBe(input); expect(h.requests).toHaveLength(3);
    const status = h.elements.dashboardOrganisationStatus; status.focus(); filterStatus(h, 'ready');
    expect(h.elements.dashboardChoices.children.map(node => node.hidden)).toEqual([true, false, true]);
    expect(h.elements.dashboardOrganisationCount.textContent).toBe('1 of 3 loaded organisations shown');
    expect(h.document.activeElement).toBe(status); expect(h.requests).toHaveLength(3);
    filterStatus(h, 'setup');
    expect(h.elements.dashboardChoices.children.map(node => node.hidden)).toEqual([true, true, false]);
    search(h, 'no match'); expect(h.elements.dashboardOrganisationEmpty.hidden).toBe(false);
    h.elements.dashboardOrganisationClear.click();
    expect(input.value).toBe(''); expect(h.document.activeElement).toBe(input);
    expect(status.value).toBe('all'); expect(h.elements.dashboardOrganisationClear.hidden).toBe(true);
    expect(h.elements.dashboardChoices.children.every(node => !node.hidden)).toBe(true);
    search(h, 'MĀORI'); filterStatus(h, 'ready'); h.elements.dashboardChoices.children[1].click(); await flush();
    expect(JSON.parse(h.requests[3].init.body).bindingId).toBe(B);
    await h.reply(3, 403, { code: 'dashboard_binding_denied' });
    expect(input.value).toBe(''); expect(h.elements.dashboardOrganisationCount.textContent).toBe('');
    expect(status.value).toBe('all');
    expect(h.elements.dashboardOrganisationSearchControls.hidden).toBe(true);
    expect(h.elements.dashboardChoices.children).toHaveLength(0);
});

test('a filtered unfinished organisation resumes its own request ID', async () => {
    const h = harness(); await flush();
    await h.reply(0, 200, state(null, GA, { clientSetupAvailable: true }));
    await h.reply(1, 200, listing([row(A, 'Own consultancy')]));
    await h.reply(2, 200, clients([client(B, 'Pending client', 'pending')]));
    search(h, 'Pending'); filterStatus(h, 'setup'); h.elements.dashboardChoices.children[1].querySelector('button').click(); await flush();
    expect(JSON.parse(h.requests[3].init.body)).toEqual({ action: 'resume', requestId: B });
});

test('combined filters survive ready pagination and focus a matching loaded row', async () => {
    const h = harness(); await flush();
    await h.reply(0, 200, state()); await h.reply(1, 200, listing([row(A, 'First organisation')], A));
    search(h, 'Second'); filterStatus(h, 'ready');
    expect(h.elements.dashboardOrganisationEmpty.textContent).toContain('load more organisations');
    h.elements.dashboardMore.focus(); h.elements.dashboardMore.onclick(); await flush();
    expect(h.requests[2].url).toBe('/api/dashboard/organisations?limit=50&afterBindingId=' + A);
    await h.reply(2, 200, listing([row(B, 'Second organisation')]));
    expect(h.elements.dashboardOrganisationSearch.value).toBe('Second');
    expect(h.elements.dashboardOrganisationStatus.value).toBe('ready');
    expect(h.elements.dashboardChoices.children.map(node => node.hidden)).toEqual([true, false]);
    expect(h.elements.dashboardOrganisationCount.textContent).toBe('1 of 2 loaded organisations shown');
    expect(h.elements.dashboardMore.hidden).toBe(true);
    expect(h.document.activeElement).toBe(h.elements.dashboardChoices.children[1]);
    expect(h.requests.every(request => request.init.method === 'GET')).toBe(true);
});

test.each(['clients', 'clients_read_only'])('combined filters and visible focus survive %s saved-setup paging without writes', async status => {
    const h = harness(); await flush();
    await h.reply(0, 200, state(null, GA, { clientSetupAvailable: true }));
    await h.reply(1, 200, listing([row(A, 'Own consultancy')]));
    const page = (records, nextCursor) => ({ csrfToken, state: { status, remaining: null, nextCursor, clients: records } });
    await h.reply(2, 200, page([client(B, 'Earlier setup', 'pending')], 'next_page'));
    search(h, 'Matching'); filterStatus(h, 'setup');
    expect(h.elements.dashboardOrganisationEmpty.textContent).toContain('load more saved setups');
    const controls = h.document.getElementById('clientSetupControls');
    controls.querySelectorAll('button').find(button => button.textContent === 'More saved setups').click(); await flush();
    expect(h.requests[3].url).toBe('/api/customer-signup/clients?cursor=next_page');
    await h.reply(3, 200, page([client(C, 'Other setup', 'pending'), client(D, 'Matching setup', 'pending')], 'last_page'));
    expect(h.elements.dashboardOrganisationSearch.value).toBe('Matching');
    expect(h.elements.dashboardOrganisationStatus.value).toBe('setup');
    expect(h.elements.dashboardChoices.children.map(row => row.hidden)).toEqual([true, true, false]);
    expect(h.document.activeElement).toBe(status === 'clients_read_only' ? h.elements.dashboardOrganisationSearch
        : h.elements.dashboardChoices.children[2].querySelector('button'));
    controls.querySelectorAll('button').find(button => button.textContent === 'More saved setups').click(); await flush();
    await h.reply(4, 200, page([client(B, 'Unmatched setup', 'pending')], null));
    expect(h.elements.dashboardOrganisationEmpty.hidden).toBe(false);
    expect(h.document.activeElement).toBe(h.elements.dashboardOrganisationSearch);
    if (status === 'clients_read_only') expect(controls.querySelectorAll('button').map(button => button.textContent)).toEqual(['First saved setups']);
    expect(h.requests.every(request => request.init.method === 'GET')).toBe(true);
});

test('fresh directory removes a matching row while retaining both filters and select focus', async () => {
    const h = harness(); await flush(); const account = state();
    await h.reply(0, 200, account); await h.reply(1, 200, listing([row(A, 'First organisation'), row(B, 'Former client')]));
    const input = h.elements.dashboardOrganisationSearch; search(h, 'Former');
    const status = h.elements.dashboardOrganisationStatus; status.focus(); filterStatus(h, 'ready');
    h.window.dispatch('focus'); await flush();
    await h.reply(2, 200, account); await h.reply(3, 200, listing([row(A, 'First organisation')]));
    await h.reply(4, 200, account);
    expect(input.value).toBe('Former'); expect(status.value).toBe('ready'); expect(h.document.activeElement).toBe(status);
    expect(h.elements.dashboardChoices.textContent).not.toContain('Former client');
    expect(h.elements.dashboardOrganisationCount.textContent).toBe('0 of 1 loaded organisations shown');
    expect(h.elements.dashboardOrganisationEmpty.hidden).toBe(false);
    expect(h.requests.every(request => request.init.method === 'GET')).toBe(true);
});

test.each([
    ['Former client renamed', false],
    ['Renamed client', true]
])('fresh directory keeps keyboard focus visible after a retained organisation becomes %s', async (label, hidden) => {
    const h = harness(); await flush(); const account = state();
    await h.reply(0, 200, account); await h.reply(1, 200, listing([row(A, 'First organisation'), row(B, 'Former client')]));
    search(h, 'Former');
    const focused = h.elements.dashboardChoices.children[1]; focused.focus();
    h.window.dispatch('focus'); await flush();
    await h.reply(2, 200, account); await h.reply(3, 200, listing([row(A, 'First organisation'), row(B, label)]));
    await h.reply(4, 200, account);
    expect(h.elements.dashboardChoices.children[1]).toBe(focused);
    expect(focused.hidden).toBe(hidden);
    expect(h.elements.dashboardOrganisationSearch.value).toBe('Former');
    expect(h.document.activeElement).toBe(hidden ? h.elements.dashboardOrganisationSearch : focused);
    expect(h.requests.every(request => request.init.method === 'GET')).toBe(true);
});

test('consultant sees both distinct ready binding IDs, pending setup once, and no ready setup duplicate', async () => {
    const h = harness(); await flush();
    await h.reply(0, 200, state(null, GA, { clientSetupAvailable: true }));
    await h.reply(1, 200, listing([row(A, 'Shared name'), row(B, 'Shared name')]));
    await h.reply(2, 200, clients([client(C, 'Shared name', 'ready'), client(D, 'Draft client', 'pending')]));
    const choices = h.elements.dashboardChoices.children;
    expect(choices).toHaveLength(3);
    expect(choices.slice(0, 2).map(item => item.textContent)).toEqual(['Shared name', 'Shared name']);
    expect(choices.slice(0, 2).map(item => item.getAttribute('aria-label'))).toEqual([
        'Shared name · Open organisation', 'Shared name · Open organisation']);
    expect(choices[2].textContent).toContain('Draft client');
    expect(h.document.getElementById('clientSetupControls').textContent).toContain('Add organisation');
    choices[1].click(); await flush();
    expect(JSON.parse(h.requests[3].init.body).bindingId).toBe(B);
});

test('status-only filtering includes saved pending and details rows but never grants a saved ready record access', async () => {
    const h = harness(); await flush();
    await h.reply(0, 200, state(null, GA, { clientSetupAvailable: true }));
    await h.reply(1, 200, listing([row(A, 'Authorised dashboard')]));
    await h.reply(2, 200, clients([client(B, 'Saved ready record', 'ready'),
        client(C, 'Pending setup', 'pending'), client(D, 'Details setup', 'details_required')]));
    filterStatus(h, 'setup');
    expect(h.elements.dashboardChoices.children.map(node => node.hidden)).toEqual([true, false, false]);
    expect(h.elements.dashboardOrganisationCount.textContent).toBe('2 of 3 loaded organisations shown');
    expect(h.elements.dashboardOrganisationClear.hidden).toBe(false);
    expect(h.elements.dashboardChoices.textContent).not.toContain('Saved ready record');
    filterStatus(h, 'ready');
    expect(h.elements.dashboardChoices.children.filter(node => !node.hidden).map(node => node.getAttribute('data-binding-id'))).toEqual([A]);
    expect(h.elements.dashboardOrganisationCount.textContent).toBe('1 of 3 loaded organisations shown');
    expect(h.requests).toHaveLength(3);
});

test('setup filter survives ready pagination without focusing a hidden dashboard or promising setup results from it', async () => {
    const h = harness(); await flush();
    await h.reply(0, 200, state()); await h.reply(1, 200, listing([row(A, 'First organisation')], A));
    filterStatus(h, 'setup');
    expect(h.elements.dashboardOrganisationEmpty.hidden).toBe(false);
    expect(h.elements.dashboardOrganisationEmpty.textContent).not.toContain('load more organisations');
    h.elements.dashboardMore.focus(); h.elements.dashboardMore.onclick(); await flush();
    await h.reply(2, 200, listing([row(B, 'Second organisation')]));
    expect(h.elements.dashboardOrganisationStatus.value).toBe('setup');
    expect(h.elements.dashboardChoices.children.every(node => node.hidden)).toBe(true);
    expect(h.elements.dashboardOrganisationCount.textContent).toBe('0 of 2 loaded organisations shown');
    expect(h.document.activeElement).toBe(h.elements.dashboardOrganisationSearch);
    expect(h.requests.every(request => request.init.method === 'GET')).toBe(true);
});

test('ready filter does not promise dashboard matches from saved-setup pagination', async () => {
    const h = harness(); await flush();
    await h.reply(0, 200, state(null, GA, { clientSetupAvailable: true }));
    await h.reply(1, 200, listing([row(A, 'Authorised dashboard')]));
    await h.reply(2, 200, { csrfToken, state: { status: 'clients_read_only', remaining: null,
        nextCursor: 'next_page', clients: [client(B, 'Saved setup', 'pending')] } });
    search(h, 'Saved'); filterStatus(h, 'ready');
    expect(h.elements.dashboardOrganisationEmpty.hidden).toBe(false);
    expect(h.elements.dashboardOrganisationEmpty.textContent).not.toContain('load more saved setups');
    expect(h.elements.dashboardOrganisationCount.textContent).toBe('0 of 2 loaded organisations shown');
    expect(h.requests).toHaveLength(3);
});

test('changed access generation resets both filters before a new directory can render', async () => {
    const h = harness(); await flush();
    await h.reply(0, 200, state()); await h.reply(1, 200, listing([row(A, 'First organisation')]));
    search(h, 'First'); filterStatus(h, 'setup');
    h.window.dispatch('focus'); await flush();
    await h.reply(2, 200, state(null, GB));
    expect(h.elements.dashboardOrganisationSearch.value).toBe('');
    expect(h.elements.dashboardOrganisationStatus.value).toBe('all');
    expect(h.elements.dashboardChoices.children).toHaveLength(0);
    expect(h.elements.dashboardOrganisationSearchControls.hidden).toBe(true);
    await h.reply(3, 200, state(null, GB)); await h.reply(4, 200, listing([row(B, 'New organisation')]));
    expect(h.elements.dashboardChoices.children.map(node => node.hidden)).toEqual([false]);
    expect(h.elements.dashboardOrganisationCount.textContent).toBe('1 organisation loaded');
});

test('expiry clears both filters and a late quiet refresh cannot restore stale rows', async () => {
    const h = harness(); await flush();
    await h.reply(0, 200, state()); await h.reply(1, 200, listing([row(A, 'First organisation')]));
    search(h, 'First'); filterStatus(h, 'ready');
    h.window.dispatch('focus'); await flush(); await h.reply(2, 200, state());
    expect(h.requests[3].url).toBe('/api/dashboard/organisations?limit=50');
    jest.advanceTimersByTime(60 * 60 * 1000); await flush();
    expect(h.status).toBe('expired');
    expect(h.elements.dashboardOrganisationSearch.value).toBe('');
    expect(h.elements.dashboardOrganisationStatus.value).toBe('all');
    expect(h.elements.dashboardOrganisationSearchControls.hidden).toBe(true);
    await h.reply(3, 200, listing([row(A, 'Stale organisation')]));
    expect(h.elements.dashboardChoices.children).toHaveLength(0);
    expect(h.elements.dashboardOrganisationCount.textContent).toBe('');
    expect(h.requests).toHaveLength(4);
});

test.each([null, A])('discovery does not claim access for a retained suspended binding (selected %s)', async selected => {
    const h = harness(); await flush();
    await h.reply(0, 200, state(selected));
    await h.reply(1, 200, listing([row(A, 'Retained client')]));
    const choice = h.elements.dashboardChoices.children[0];
    expect(choice.getAttribute('aria-label')).toBe('Retained client · Open organisation');
    expect(choice.getAttribute('aria-pressed')).toBe(String(selected === A));
    const css = fs.readFileSync(path.join(__dirname, '../home.css'), 'utf8');
    expect(css).toMatch(/\.consultant-organisation-ready::after\s*\{\s*content: 'Open organisation'/);
    expect(h.requests).toHaveLength(2);
    choice.click(); await flush();
    expect(h.requests[2].url).toBe('/api/dashboard/selection');
    expect(JSON.parse(h.requests[2].init.body).bindingId).toBe(A);
    await h.reply(2, 403, { code: 'dashboard_access_denied' });
    expect(h.status).toBe('denied');
    expect(h.elements.dashboardChoices.children).toHaveLength(0);
    expect(h.elements.dashboardApp.hidden).toBe(true);
    expect(h.requests).toHaveLength(3);
});

test('empty message follows validated reads, and Company has no client setup', async () => {
    const h = harness(); await flush();
    await h.reply(0, 200, state(null, GA, { clientSetupAvailable: true }));
    await h.reply(1, 200, listing([]));
    expect(h.elements.dashboardChoices.textContent).not.toContain('No organisations');
    await h.reply(2, 200, clients([]));
    expect(h.elements.dashboardChoices.textContent).toContain('No organisations available yet.');
    const company = harness(); await flush();
    await company.reply(0, 200, state(null, GA, { accountType: 'company' }));
    await company.reply(1, 200, listing([row(A, 'Own company')]));
    expect(company.elements.dashboardChoices.children.map(item => item.textContent)).toEqual(['Own company']);
    expect(company.document.getElementById('clientSetupControls')).toBeNull();
});

test('incomplete rows resume by request ID and current zero capacity remains visible', async () => {
    const h = harness(); await flush();
    await h.reply(0, 200, state(null, GA, { clientSetupAvailable: true }));
    await h.reply(1, 200, listing([row(A, 'Own consultancy')]));
    await h.reply(2, 200, clients([client(B, 'Draft client', 'pending'),
        client(C, 'Details client', 'details_required'), client(D, 'Ready client', 'ready')], 0));
    expect(h.elements.dashboardChoices.children).toHaveLength(3);
    expect(h.document.getElementById('clientSetupControls').textContent).toContain('You cannot add more client organisations.');
    expect(h.document.getElementById('clientSetupControls').querySelector('form')).toBeNull();
    h.elements.dashboardChoices.children[1].querySelector('button').click(); await flush();
    expect(JSON.parse(h.requests[3].init.body)).toEqual({ action: 'resume', requestId: B });
    await h.reply(3, 200, { csrfToken, state: { status: 'resume_acceptance' } });
    const detail = harness(); await flush();
    await detail.reply(0, 200, state(null, GA, { clientSetupAvailable: true }));
    await detail.reply(1, 200, listing([row(A, 'Own consultancy')]));
    await detail.reply(2, 200, clients([client(C, 'Details client', 'details_required')]));
    detail.elements.dashboardChoices.children[1].querySelector('button').click();
    expect(detail.document.getElementById('clientSetupControls').querySelector('form')).not.toBeNull();
    expect(detail.document.getElementById('clientSetupControls').querySelector('input').value).toBe('Details client');
});

test('selected consultant context has a visible return outside chooser and re-reads access', async () => {
    const h = harness('#overview'); await flush(); const selected = state(A);
    await h.reply(0, 200, selected); await h.reply(1, 200, listing([row(A, 'Own consultancy')]));
    await h.mount(2, selected, 'Own consultancy');
    expect(h.status).toBe('ready');
    expect(h.elements.dashboardHeading.textContent).toBe('Viewing Own consultancy');
    expect(h.back.parentElement).toBe(h.elements.dashboardStatusPanel);
    expect(h.back.hidden).toBe(false);
    h.back.onclick(); await flush();
    expect(h.window.location.hash).toBe('#organisations');
    expect(h.elements.dashboardApp.hidden).toBe(true);
    await h.reply(4, 200, selected); await h.reply(5, 200, listing([row(A, 'Own consultancy')]));
    expect(h.status).toBe('selection'); expect(h.back.hidden).toBe(true);
});

test('D-038/D-028 Retry returns to the list and the next organisation opens the original view', async () => {
    const h = harness('#services'); await flush();
    const first = state(A), next = state(B, GB), rows = listing([row(A, 'First'), row(B, 'Second')]);
    await h.reply(0, 200, first); await h.reply(1, 200, rows); await h.mount(2, first, 'First');
    h.back.onclick(); await flush();
    await h.reply(4, 200, first); await h.reply(5, 503, { code: 'dashboard_unavailable' });
    expect(h.status).toBe('unavailable');
    h.elements.dashboardRetry.click(); await flush();
    await h.reply(6, 200, first); await h.reply(7, 200, rows);
    expect(h.status).toBe('selection');
    h.elements.dashboardChoices.children[1].click(); await flush();
    await h.reply(8, 200, { schemaVersion: 1, generation: GB, selectedBindingId: B });
    await h.reply(9, 200, next); await h.reply(10, 200, rows); await h.mount(11, next, 'Second');
    expect(h.window.location.hash).toBe('#services');
    expect(h.elements.dashboardApp.querySelector('h1').textContent).toBe('Services');
});

test('D-045 an opening session 401 issues no background retries or protected reads', async () => {
    const h = harness(); await flush();
    await h.reply(0, 401, { code: 'dashboard_session_required' });
    await jest.advanceTimersByTimeAsync(30000);
    expect(h.requests.map(request => request.url)).toEqual(['/api/dashboard/session']);
});

test('directory keeps validated page cursor and foreign selection denial clears the chooser', async () => {
    const h = harness(); await flush();
    await h.reply(0, 200, state()); await h.reply(1, 200, listing([row(A, 'Own consultancy')], A));
    expect(h.elements.dashboardMore.hidden).toBe(false);
    h.elements.dashboardMore.onclick(); await flush();
    expect(h.requests[2].url).toBe('/api/dashboard/organisations?limit=50&afterBindingId=' + A);
    await h.reply(2, 200, listing([row(B, 'Authorised client')]));
    expect(h.elements.dashboardChoices.children.map(item => item.textContent)).toEqual(['Own consultancy', 'Authorised client']);
    h.elements.dashboardChoices.children[1].click(); await flush();
    expect(JSON.parse(h.requests[3].init.body).bindingId).toBe(B);
    await h.reply(3, 403, { code: 'dashboard_binding_denied' });
    expect(h.status).toBe('denied'); expect(h.elements.dashboardChoices.children).toHaveLength(0);
});

async function addClientForm(saved = []) {
    const h = harness(); await flush();
    await h.reply(0, 200, state(null, GA, { clientSetupAvailable: true }));
    await h.reply(1, 200, listing([row(A, 'Own consultancy')]));
    await h.reply(2, 200, clients(saved));
    const section = h.document.getElementById('clientSetupControls');
    section.querySelectorAll('button').find(node => node.textContent === (saved.length ? 'Add organisation' : 'Add your first client')).click();
    const form = section.querySelector('form');
    return Object.assign(h, { section, form, input: name => form.querySelectorAll('input').find(node => node.name === name),
        cancel: form.querySelectorAll('button').find(node => node.textContent === 'Cancel') });
}

test('Cancel leaves an empty new organisation form without confirmation or a write', async () => {
    const h = await addClientForm();
    expect(h.cancel).toBeDefined(); h.cancel.click(); await flush();
    expect(h.window.confirm).not.toHaveBeenCalled();
    expect(h.requests[3].url).toBe('/api/customer-signup/clients');
    expect(h.requests[3].init.method).toBe('GET');
    await h.reply(3, 200, clients([]));
    expect(h.section.querySelector('form')).toBeNull();
    expect(h.document.activeElement.textContent).toBe('Add your first client');
});

test('Cancel keeps unsent fields on refusal and discards only after confirmation', async () => {
    const h = await addClientForm(); h.input('organisationName').value = 'Unsent client';
    h.input('role').value = 'Consultant';
    h.cancel.click(); await flush();
    expect(h.requests.length).toBe(3); expect(h.input('role').value).toBe('Consultant');
    expect(h.section.querySelector('form') === h.form).toBe(true);
    h.window.confirm.mockReturnValue(true); h.cancel.click(); await flush();
    expect(h.requests[3].init.method).toBe('GET');
    await h.reply(3, 200, clients([]));
    expect(h.section.querySelector('form')).toBeNull();
    h.section.querySelectorAll('button').find(node => node.textContent === 'Add your first client').click();
    expect(h.section.querySelector('form').querySelectorAll('input').every(input => !input.value && !input.checked)).toBe(true);
});

test.each(['organisation', 'sign out'])('unsent client details guard %s and preserve exact confirmed navigation', async action => {
    const h = await addClientForm(); h.input('name').value = 'Synthetic consultant';
    const navigate = () => action === 'organisation' ? h.elements.dashboardChoices.children[0].click() : h.elements.dashboardSignOut.click();
    navigate(); await flush();
    expect(h.requests.length).toBe(3); expect(h.section.querySelector('form') === h.form).toBe(true);
    expect(h.window.confirm).toHaveBeenCalledWith('Discard unsaved organisation details?');
    h.window.confirm.mockReturnValue(true); navigate(); await flush();
    expect(h.requests[3].url).toBe(action === 'organisation' ? '/api/dashboard/selection' : '/api/dashboard/logout');
    expect(h.requests[3].init.method).toBe('POST');
    if (action === 'organisation') expect(JSON.parse(h.requests[3].init.body)).toMatchObject({ bindingId: A, expectedGeneration: GA });
    else expect(JSON.parse(h.requests[3].init.body)).toEqual({});
});

test.each(['pending', 'details_required'])('switching to %s saved setup protects the unsent form', async status => {
    const h = await addClientForm([client(B, 'Saved client', status)]); h.input('address').value = 'Synthetic address';
    const saved = h.elements.dashboardChoices.children[1].querySelector('button');
    saved.click(); await flush();
    expect(h.requests.length).toBe(3); expect(h.section.querySelector('form') === h.form).toBe(true);
    h.window.confirm.mockReturnValue(true); saved.click(); await flush();
    if (status === 'pending') expect(JSON.parse(h.requests[3].init.body)).toEqual({ action: 'resume', requestId: B });
    else {
        expect(h.requests.length).toBe(3);
        expect(h.section.querySelector('form').querySelector('input').value).toBe('Saved client');
    }
});

test('discarding another saved draft protects the unsent form until the consultant confirms', async () => {
    const h = await addClientForm([{ ...client(B, 'Saved client', 'pending'), discardable: true }]); h.input('address').value = 'Synthetic address';
    const row = h.elements.dashboardChoices.children[1], find = text => row.querySelectorAll('button').find(node => node.textContent === text);
    find('Discard draft').click(); await flush();
    find('Yes, discard draft').click(); await flush();
    expect(h.window.confirm).toHaveBeenCalledWith('Discard unsaved organisation details?');
    expect(h.requests.length).toBe(3); expect(h.section.querySelector('form') === h.form).toBe(true);
    expect(h.input('address').value).toBe('Synthetic address');
    h.window.confirm.mockReturnValue(true); find('Yes, discard draft').click(); await flush();
    expect(JSON.parse(h.requests[3].init.body)).toEqual({ action: 'discard', requestId: B });
});

test('the read-only saved organisation name alone does not make its details form dirty', async () => {
    const h = await addClientForm([client(B, 'Saved client', 'details_required')]);
    h.elements.dashboardChoices.children[1].querySelector('button').click();
    h.elements.dashboardSignOut.click(); await flush();
    expect(h.window.confirm).not.toHaveBeenCalled();
    expect(h.requests[3].url).toBe('/api/dashboard/logout');
});

test('ordinary footer navigation protects the unsent form but modified clicks retain it without prompting', async () => {
    const h = await addClientForm(); h.input('organisationName').value = 'Unsent client';
    const click = event => { for (const fn of h.leaveLink.events.click) fn(event); };
    click({ ctrlKey: true, preventDefault: jest.fn() }); await flush();
    expect(h.window.confirm).not.toHaveBeenCalled(); expect(h.window.location.assign).not.toHaveBeenCalled();
    const event = { preventDefault: jest.fn() }; click(event); await flush();
    expect(event.preventDefault).toHaveBeenCalled(); expect(h.window.location.assign).not.toHaveBeenCalled();
    expect(h.section.querySelector('form') === h.form).toBe(true);
    h.window.confirm.mockReturnValue(true); click(event); await flush();
    expect(h.window.location.assign).toHaveBeenCalledWith('/roadmap.html');
    expect(h.requests.length).toBe(3);
});

test('reload warning covers typed fields and authority confirmation, and clears with expiry', async () => {
    const h = await addClientForm();
    const fire = () => { const event = { preventDefault: jest.fn() }; h.unload.forEach(fn => fn(event)); return event; };
    expect(fire().preventDefault).not.toHaveBeenCalled();
    const authority = h.form.querySelectorAll('input').find(node => node.type === 'checkbox'); authority.checked = true;
    const dirty = fire(); expect(dirty.preventDefault).toHaveBeenCalled(); expect(dirty.returnValue).toBe('');
    authority.checked = false; h.input('role').value = 'Consultant';
    expect(fire().preventDefault).toHaveBeenCalled();
    jest.advanceTimersByTime(60 * 60 * 1000); await flush();
    expect(h.status).toBe('expired'); expect(h.window.confirm).not.toHaveBeenCalled();
    expect(fire().preventDefault).not.toHaveBeenCalled();
});

test('an unresolved create stays blocked and warns on unload instead of offering to discard the command', async () => {
    const h = await addClientForm();
    ['organisationName', 'name', 'role', 'address'].forEach(name => { h.input(name).value = 'Synthetic ' + name; });
    h.form.querySelectorAll('input').find(node => node.type === 'checkbox').checked = true;
    for (const fn of h.form.events.submit) fn({ preventDefault() {} }); await flush();
    await h.reply(3, 503, { code: 'temporarily_unavailable' });
    h.elements.dashboardSignOut.click(); await flush();
    expect(h.requests.length).toBe(4); expect(h.window.confirm).not.toHaveBeenCalled();
    expect(h.section.textContent).toContain('Check and resume saved setup');
    const event = { preventDefault: jest.fn() }; h.unload.forEach(fn => fn(event));
    expect(event.preventDefault).toHaveBeenCalled();
    expect(h.section.querySelectorAll('button').some(node => node.textContent === 'Cancel')).toBe(false);
});

test('access revocation clears an unsent client draft without a discard prompt', async () => {
    const h = await addClientForm(); h.input('organisationName').value = 'Unsent client';
    h.window.dispatch('focus'); await flush();
    await h.reply(3, 403, { code: 'dashboard_access_denied' });
    expect(h.status).toBe('denied'); expect(h.document.getElementById('clientSetupControls')).toBeNull();
    expect(h.window.confirm).not.toHaveBeenCalled();
});

function memoryStorage(initial) {
    const values = new Map(initial === undefined ? [] : [['nofries-dashboard-last-organisation', initial + ' ' + state().expiresAt]]);
    return { values, getItem: key => values.has(key) ? values.get(key) : null,
        setItem: (key, value) => { values.set(key, String(value)); }, removeItem: key => { values.delete(key); } };
}
function lastOpened(h, store) { h.window.sessionStorage = store; return h; }

test('the last opened organisation ID is remembered and reopened on the next plain visit through a fresh selection check', async () => {
    const store = memoryStorage();
    const first = lastOpened(harness(), store); await flush();
    await first.reply(0, 200, state()); await first.reply(1, 200, listing([row(A, 'Own consultancy'), row(B, 'Client')]));
    first.elements.dashboardChoices.children[1].click(); await flush();
    expect(first.elements.dashboardHeading.textContent).toBe('Opening Client');
    await first.reply(2, 200, { schemaVersion: 1, generation: GB, selectedBindingId: B });
    expect(first.elements.dashboardHeading.textContent).toBe('Opening Client');
    await first.reply(3, 200, state(B, GB));
    expect(store.values.size).toBe(0);
    await first.reply(4, 200, listing([row(B, 'Client')])); await first.mount(5, state(B, GB), 'Client');
    expect([...store.values.entries()]).toEqual([['nofries-dashboard-last-organisation', B + ' ' + state().expiresAt]]);

    const next = lastOpened(harness(''), store); await flush();
    await next.reply(0, 200, state()); await next.reply(1, 200, listing([row(A, 'Own consultancy'), row(B, 'Client')]));
    expect(next.requests[2].url).toBe('/api/dashboard/selection');
    expect(JSON.parse(next.requests[2].init.body)).toEqual({ bindingId: B, expectedGeneration: GA, operationId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    await next.reply(2, 200, { schemaVersion: 1, generation: GB, selectedBindingId: B });
    expect(next.requests[3].url).toBe('/api/dashboard/session');
});

test.each([false, true])('a bare External Consultant visit with no selected binding offers only the own workspace (initialising: %s)', async fresh => {
    const h = lastOpened(harness('', memoryStorage(), 'external'), memoryStorage()); await flush();
    expect(h.requests[0]).toMatchObject({ url: '/api/dashboard/session', init: { method: 'GET' } });
    const account = state(null, GA, { clientSetupAvailable: true });
    let index = 0;
    if (fresh) {
        await h.reply(index++, 409, { code: 'dashboard_initialization_required' });
        expect(h.requests[index]).toMatchObject({ url: '/api/dashboard/session', init: { method: 'POST' } });
        await h.reply(index++, 200, { schemaVersion: 1, initialized: true });
        expect(h.requests[index]).toMatchObject({ url: '/api/dashboard/session', init: { method: 'GET' } });
    }
    await h.reply(index++, 200, account);
    expect(h.requests[index].url).toBe('/api/dashboard/organisations?limit=50');
    await h.reply(index++, 200, listing([row(A, 'Own consultancy')]));
    expect(h.requests[index].url).toBe('/api/customer-signup/clients');
    await h.reply(index++, 200, clients([]));
    expect(h.status).toBe('selection');
    expect(h.elements.dashboardApp.hidden).toBe(true);
    expect(h.requests).toHaveLength(index);
    const [own, ...others] = h.elements.dashboardChoices.querySelectorAll('button');
    expect(others).toEqual([]);
    expect(own.textContent).toBe('Own consultancy');
    expect(own.hidden).toBe(false);
    expect(own.disabled).not.toBe(true);
    own.click(); await flush();
    expect(h.requests[index]).toMatchObject({ url: '/api/dashboard/selection', init: { method: 'POST' } });
    expect(JSON.parse(h.requests[index].init.body)).toMatchObject({ bindingId: A, expectedGeneration: GA });
});

test('D-018 a fresh tab ignores a previous browser-wide selection', async () => {
    const h = lastOpened(harness(''), memoryStorage());
    h.window.localStorage = memoryStorage(B);
    await flush();
    await h.reply(0, 200, state()); await h.reply(1, 200, listing([row(B, 'Client')]));
    expect(h.status).toBe('selection');
    expect(h.requests).toHaveLength(2);
});

test('D-018 an expired tab hint stays in the chooser even when the binding is still listed', async () => {
    const store = memoryStorage();
    store.setItem('nofries-dashboard-last-organisation', B + ' 2026-09-08T23:29:59.000Z');
    const h = lastOpened(harness(''), store); await flush();
    await h.reply(0, 200, state()); await h.reply(1, 200, listing([row(B, 'Client')]));
    expect(h.status).toBe('selection'); expect(h.requests).toHaveLength(2);
});

test('a remembered organisation is not reopened when unlisted, malformed or Organisations was asked for', async () => {
    for (const [hash, stored, rows] of [['', B, [row(A, 'Own consultancy')]], ['', 'not-an-id', [row(A, 'Own consultancy')]],
        ['#organisations', B, [row(A, 'Own consultancy'), row(B, 'Client')]]]) {
        const h = lastOpened(harness(hash), memoryStorage(stored)); await flush();
        await h.reply(0, 200, state()); await h.reply(1, 200, listing(rows));
        expect(h.status).toBe('selection'); expect(h.requests).toHaveLength(2);
    }
});

test('a refused reopen forgets the remembered organisation and shows the chooser', async () => {
    const store = memoryStorage(B);
    const h = lastOpened(harness(''), store); await flush();
    await h.reply(0, 200, state()); await h.reply(1, 200, listing([row(A, 'Own consultancy'), row(B, 'Client')]));
    await h.reply(2, 403, { code: 'dashboard_binding_denied' });
    expect(store.values.size).toBe(0);
    expect(h.requests[3].url).toBe('/api/dashboard/session');
    await h.reply(3, 200, state()); await h.reply(4, 200, listing([row(A, 'Own consultancy'), row(B, 'Client')]));
    expect(h.status).toBe('selection'); expect(h.requests).toHaveLength(5);
});

test('signing out forgets the remembered organisation', async () => {
    const store = memoryStorage(B);
    const h = lastOpened(harness(), store); await flush();
    await h.reply(0, 200, state()); await h.reply(1, 200, listing([row(A, 'Own consultancy'), row(B, 'Client')]));
    h.elements.dashboardSignOut.click(); await flush();
    expect(h.requests[2].url).toBe('/api/dashboard/logout');
    await h.reply(2, 200, { schemaVersion: 1, loggedOut: true });
    expect(store.values.size).toBe(0);
});

test.each([
    ['Microsoft sign-out page', 'https://synthetic.ciamlogin.com/t/oauth2/v2.0/logout?post_logout_redirect_uri=' + encodeURIComponent('https://nofries.example.test/login?provider=external'), true],
    ['foreign host', 'https://evil.example.test/oauth2/v2.0/logout?post_logout_redirect_uri=' + encodeURIComponent('https://nofries.example.test/login?provider=external'), false],
    ['foreign return', 'https://synthetic.ciamlogin.com/t/oauth2/v2.0/logout?post_logout_redirect_uri=' + encodeURIComponent('https://evil.example.test/'), false]
])('#1566 external sign-out follows only %s', async (_name, signOutUrl, followed) => {
    const h = harness('#organisations', undefined, 'external'); h.window.location.origin = 'https://nofries.example.test'; await flush();
    await h.reply(0, 200, state()); await h.reply(1, 200, listing([row(A, 'Own consultancy'), row(B, 'Client')]));
    h.elements.dashboardSignOut.click(); await flush();
    expect(h.requests[2].url).toBe('/api/dashboard/logout');
    await h.reply(2, 200, { schemaVersion: 1, loggedOut: true, signOutUrl });
    if (followed) expect(h.window.location.assign).toHaveBeenCalledWith(signOutUrl);
    else expect(h.window.location.assign).not.toHaveBeenCalled();
});

test('a 5xx or network failure on the automatic reopen shows unavailable, and Retry shows the chooser without reopening', async () => {
    for (const fail of [h => h.reply(2, 503, { code: 'dashboard_unavailable' }), async h => { h.requests[2].resolve(Promise.reject(new TypeError('network'))); await flush(); }]) {
        const store = memoryStorage(B);
        const h = lastOpened(harness(''), store); await flush();
        await h.reply(0, 200, state()); await h.reply(1, 200, listing([row(A, 'Own consultancy'), row(B, 'Client')]));
        expect(h.requests[2].url).toBe('/api/dashboard/selection');
        await fail(h);
        expect(h.status).toBe('unavailable'); expect(h.requests).toHaveLength(3);
        h.elements.dashboardRetry.click(); await flush();
        expect(h.requests[3].url).toBe('/api/dashboard/session');
        await h.reply(3, 200, state()); await h.reply(4, 200, listing([row(A, 'Own consultancy'), row(B, 'Client')]));
        expect(h.status).toBe('selection'); expect(h.requests).toHaveLength(5);
    }
});

test('sign-in expiry or a 401 forgets the remembered organisation', async () => {
    const expired = memoryStorage(B);
    const h = lastOpened(harness(), expired); await flush();
    await h.reply(0, 200, state()); await h.reply(1, 200, listing([row(A, 'Own consultancy'), row(B, 'Client')]));
    expect(h.status).toBe('selection'); expect(expired.values.size).toBe(1);
    jest.advanceTimersByTime(60 * 60 * 1000); await flush();
    expect(h.status).toBe('expired'); expect(expired.values.size).toBe(0);

    const refused = memoryStorage(B);
    const signedOut = lastOpened(harness(''), refused); await flush();
    await signedOut.reply(0, 401, { code: 'dashboard_session_required' });
    expect(signedOut.status).toBe('unauthenticated'); expect(refused.values.size).toBe(0);
});

test('Sign in with another account forgets the remembered organisation, but a new-tab click keeps it', async () => {
    const store = memoryStorage(B);
    const h = lastOpened(harness(), store); await flush();
    await h.reply(0, 200, state()); await h.reply(1, 200, listing([row(A, 'Own consultancy'), row(B, 'Client')]));
    const click = event => { for (const fn of h.switchAccount.events.click) fn(event); };
    click({ ctrlKey: true, preventDefault: jest.fn() }); expect(store.values.size).toBe(1);
    const event = { preventDefault: jest.fn() }; click(event);
    expect(event.preventDefault).not.toHaveBeenCalled(); expect(store.values.size).toBe(0);
});

// D-013 hints (#471) are kept browser-wide; a later sign-in may be a different
// person, so signing out and Switch account clear all of them. The old
// browser-wide last-organisation copy is no longer read and goes on load.
function seededHints() {
    const store = memoryStorage();
    store.setItem('nofries-dashboard-cyber-ready', C + ' ' + D);
    store.setItem('nofries-dashboard-picture-latest', C + ' assessment-1');
    store.setItem('nofries-dashboard-action-plans', C + ' plan-1 plan-2');
    store.setItem('nofries-dashboard-last-organisation', B + ' ' + state().expiresAt);
    return store;
}
const HINT_KEYS = ['nofries-dashboard-cyber-ready', 'nofries-dashboard-picture-latest', 'nofries-dashboard-action-plans'];

test('the unused browser-wide last-organisation key is removed on load and the other hints are kept', async () => {
    const local = seededHints();
    const h = lastOpened(harness('', local), memoryStorage()); await flush();
    expect(local.values.has('nofries-dashboard-last-organisation')).toBe(false);
    expect([...local.values.keys()].sort()).toEqual([...HINT_KEYS].sort());
    expect(local.values.get('nofries-dashboard-cyber-ready')).toBe(C + ' ' + D);
    await h.reply(0, 200, state()); await h.reply(1, 200, listing([row(B, 'Client')]));
    expect(h.status).toBe('selection'); expect(h.requests).toHaveLength(2);
});

test('signing out clears the readiness, picture and action-plan hints', async () => {
    const local = seededHints();
    const h = lastOpened(harness('#organisations', local), memoryStorage(B)); await flush();
    await h.reply(0, 200, state()); await h.reply(1, 200, listing([row(A, 'Own consultancy'), row(B, 'Client')]));
    expect([...local.values.keys()].sort()).toEqual([...HINT_KEYS].sort());
    h.elements.dashboardSignOut.click(); await flush();
    expect(h.requests[2].url).toBe('/api/dashboard/logout');
    await h.reply(2, 200, { schemaVersion: 1, loggedOut: true });
    expect(local.values.size).toBe(0);
});

test('Switch account clears the readiness, picture and action-plan hints, but a new-tab click keeps them', async () => {
    const local = seededHints();
    const h = lastOpened(harness('#organisations', local), memoryStorage(B)); await flush();
    await h.reply(0, 200, state()); await h.reply(1, 200, listing([row(A, 'Own consultancy'), row(B, 'Client')]));
    const click = event => { for (const fn of h.switchAccount.events.click) fn(event); };
    click({ ctrlKey: true, preventDefault: jest.fn() });
    expect([...local.values.keys()].sort()).toEqual([...HINT_KEYS].sort());
    click({ preventDefault: jest.fn() });
    expect(local.values.size).toBe(0);
});

test.each([
    ['auto', '/login?account=choose'],
    ['external', '/api/external-customer-auth/login?account=choose'],
    ['legacy', '/api/customer-auth/login'],
    ['staff', '/login']
])('Switch account under the %s provider goes to %s', (provider, href) => {
    const h = harness('#organisations', undefined, provider);
    expect(h.switchAccount.getAttribute('href')).toBe(href);
});

// Consultant paid status (docs/design/consultant-paid-framework-status.md).
const paidRow = (bindingId, profileId, version, status) => ({ bindingId, moduleId: 'cyber_security', profileId, version, status });
const NIST_ROW = (bindingId, status) => paidRow(bindingId, 'nf-nist-csf-2-0-core', '2026-09-08.1', status);
const ISO_ROW = (bindingId, status) => paidRow(bindingId, 'nf-iso-27001-2022-readiness', '2026-11-19.1', status);

test('advertised paid status reads ten bindings and that page\'s status as text only', async () => {
    const h = harness(); await flush();
    await h.reply(0, 200, state(null, GA, { paidFrameworkStatusAvailable: true }));
    expect(h.requests[1].url).toBe('/api/dashboard/organisations?limit=10');
    expect(h.requests).toHaveLength(2);
    await h.reply(1, 200, listing([row(A, 'Client <b>A</b>'), row(B, 'Client B')], B));
    expect(h.requests[2].url).toBe('/api/dashboard/organisations/paid-framework-status');
    expect(h.requests[2].init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
    await h.reply(2, 200, { rows: [ISO_ROW(A, 'submitted'), NIST_ROW(A, 'in_progress')] });
    const [first, second] = h.elements.dashboardChoices.children;
    expect(first.children.map(node => [node.className, node.textContent])).toEqual([['consultant-organisation-paid-status',
        'ISO 27001 readiness: Submitted · NIST CSF 2.0: In progress']]);
    expect(first.getAttribute('aria-label')).toBe('Client <b>A</b> · ISO 27001 readiness: Submitted · NIST CSF 2.0: In progress · Open organisation');
    expect(second.children).toEqual([]);
    expect(second.getAttribute('aria-label')).toBe('Client B · Open organisation');
    h.elements.dashboardMore.onclick(); await flush();
    expect(h.requests[3].url).toBe('/api/dashboard/organisations?limit=10&afterBindingId=' + B);
    expect(h.requests).toHaveLength(4);
    await h.reply(3, 200, listing([row(C, 'Client C')]));
    expect(h.requests[4].url).toBe('/api/dashboard/organisations/paid-framework-status?afterBindingId=' + B);
    await h.reply(4, 200, { rows: [NIST_ROW(C, 'not_started')] });
    expect(h.elements.dashboardChoices.children[2].children[0].textContent).toBe('NIST CSF 2.0: Not started');
    expect(h.requests.every(item => item.init.method === 'GET')).toBe(true);
});

test.each([
    ['unavailable', 503, { code: 'framework_unavailable' }],
    ['refused', 403, { code: 'framework_access_denied' }],
    ['another page\'s binding', 200, { rows: [NIST_ROW(C, 'submitted')] }],
    ['an unknown status', 200, { rows: [NIST_ROW(A, 'scored')] }],
    ['extra fields', 200, { rows: [{ ...NIST_ROW(A, 'submitted'), score: 3 }] }]
])('a %s status response shows no status for the page', async (_label, status, body) => {
    const h = harness(); await flush();
    await h.reply(0, 200, state(null, GA, { paidFrameworkStatusAvailable: true }));
    await h.reply(1, 200, listing([row(A, 'Client A')]));
    await h.reply(2, status, body);
    expect(h.status).toBe('selection');
    expect(h.elements.dashboardChoices.children[0].children.map(node => node.textContent)).toEqual(['Assessment status unavailable']);
    expect(h.requests).toHaveLength(3);
});

test.each([
    ['a network failure', request => request.reject(new TypeError('Failed to fetch'))],
    ['an HTML gateway page', request => request.resolve({ status: 504, redirected: false, type: 'basic',
        headers: { get: name => name.toLowerCase() === 'content-type' ? 'text/html' : null }, json: async () => { throw new SyntaxError('html'); } })],
    ['an unreadable JSON body', request => request.resolve({ status: 200, redirected: false, type: 'basic',
        headers: { get: name => name.toLowerCase() === 'content-type' ? 'application/json' : null }, json: async () => { throw new SyntaxError('cut'); } })]
])('%s on the status read keeps the organisation list usable', async (_label, fail) => {
    const h = harness(); await flush();
    await h.reply(0, 200, state(null, GA, { paidFrameworkStatusAvailable: true }));
    await h.reply(1, 200, listing([row(A, 'Client A')]));
    fail(h.requests[2]); await flush();
    expect(h.status).toBe('selection');
    expect(h.elements.dashboardChoices.children[0].children.map(node => node.textContent)).toEqual(['Assessment status unavailable']);
    expect(h.requests).toHaveLength(3);
});

test('without the advertised field the chooser makes no status request', async () => {
    const h = harness(); await flush();
    await h.reply(0, 200, state(null, GA));
    await h.reply(1, 200, listing([row(A, 'Client A')]));
    expect(h.requests.map(item => item.url)).toEqual(['/api/dashboard/session', '/api/dashboard/organisations?limit=50']);
    expect(h.elements.dashboardChoices.children[0].children).toEqual([]);
});

test('#695 an org link the server refuses, or a malformed one, opens no client and shows the chooser with a notice', async () => {
    const notice = 'The organisation in that link is not available to this account. Choose an organisation below.';
    const bogus = harness('', undefined, 'staff', '?org=not-a-binding'); await flush();
    await bogus.reply(0, 200, state(A));
    expect(bogus.window.location.search).toBe('');
    await bogus.reply(1, 200, state(A)); await bogus.reply(2, 200, listing([row(A, 'Harbour')]));
    expect(bogus.status).toBe('selection');
    expect(bogus.elements.dashboardStatus.textContent).toBe(notice);
    expect(bogus.requests.map(item => item.url)).not.toContain('/api/dashboard/bootstrap');

    const refused = harness('', undefined, 'staff', '?org=' + D); await flush();
    await refused.reply(0, 200, state(A));
    expect(refused.requests[1].url).toBe('/api/dashboard/selection');
    expect(JSON.parse(refused.requests[1].init.body).bindingId).toBe(D);
    await refused.reply(1, 403, { code: 'dashboard_binding_denied' });
    await refused.reply(2, 200, state(A)); await refused.reply(3, 200, listing([row(A, 'Harbour')]));
    expect(refused.status).toBe('selection');
    expect(refused.elements.dashboardStatus.textContent).toBe(notice);
    expect(refused.window.location.hash).toBe('#organisations');
    expect(refused.requests.map(item => item.url)).not.toContain('/api/dashboard/bootstrap');
});

test('#695 an uncertain failure keeps the linked selection, and Retry resends it', async () => {
    const h = harness('', undefined, 'staff', '?org=' + D); await flush();
    await h.reply(0, 200, state(A));
    const first = JSON.parse(h.requests[1].init.body);
    expect(first.bindingId).toBe(D);
    await h.reply(1, 503, { code: 'dashboard_unavailable' });
    expect(h.status).toBe('unavailable');
    h.elements.dashboardRetry.click(); await flush();
    const resent = h.requests.find((item, index) => index > 1 && item.url === '/api/dashboard/selection');
    expect(resent).toBeDefined();
    expect(JSON.parse(resent.init.body)).toEqual(first);
    expect(h.requests.map(item => item.url)).not.toContain('/api/dashboard/bootstrap');
});
