'use strict';
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { createDom } = require('./fixtures/dashboardDom');
const source = fs.readFileSync(path.join(__dirname, '../api/shared/dashboardAdmin/accountLookupClient.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '../app/operator.html'), 'utf8');
const deferred = () => { let resolve; return { promise: new Promise(r => { resolve = r; }), resolve: value => resolve(value) }; };
const json = (status, value) => ({ status, ok: status === 200, redirected: false, headers: { get: () => 'application/json' }, json: async () => value });
const session = json(200, { authenticated: true, purpose: 'operator_dashboard' });
const row = email => ({ email, kind: 'legacy_starter', container: 'legacy-signups', schemaVersion: 1, plan: 'starter', accountType: 'company',
    organisation: 'Synthetic', status: 'active', effectiveAt: null, expiresAt: '2026-11-10T12:00:00.000Z', revision: 1 });
const reply = (email, truncated = false) => json(200, { rows: [row(email)], truncated });

function harness(fetch) {
    const { document, window } = createDom(), nodes = new Map(), create = document.createElement;
    document.createElement = tag => {
        const node = create(tag);
        for (const [method, child] of Object.entries({ createCaption: 'caption', createTHead: 'thead',
            createTBody: 'tbody', insertRow: 'tr', insertCell: 'td' })) {
            node[method] = () => { const item = document.createElement(child); node.append(item); return item; };
        }
        return node;
    };
    for (const match of html.matchAll(/<(\w+)\b[^>]*\bid="(accountL(?:ookup|ist)[^"]+)"[^>]*>/g)) {
        const node = document.createElement(match[1]); node.value = ''; nodes.set(match[2], node);
    }
    document.getElementById = id => nodes.get(id);
    const button = document.createElement('button'), form = nodes.get('accountLookupForm'); form.append(button);
    window.dispatchEvent = event => window.dispatch(event.type);
    window.crypto = { randomUUID: () => '00000000-0000-4000-8000-000000000001' };
    vm.runInNewContext(source, { document, window, Event: class { constructor(type) { this.type = type; } }, fetch, AbortController, setTimeout: jest.fn(), clearTimeout: jest.fn() });
    return { nodes, window, button, submit: () => [...form.events.submit][0]({ preventDefault() {} }) };
}
const sessionThenLookup = (...lookups) => {
    const fetch = jest.fn();
    for (const lookup of lookups) fetch.mockReturnValueOnce(Promise.resolve(session)).mockReturnValueOnce(lookup);
    return fetch;
};

test('pagehide aborts an in-flight lookup and restored page can submit without reinitialization', async () => {
    const old = deferred(), next = deferred();
    const fetch = sessionThenLookup(old.promise, next.promise);
    const h = harness(fetch), email = h.nodes.get('accountLookupEmail'), result = h.nodes.get('accountLookupResults');
    email.value = 'before@example.test'; const first = h.submit();
    while (fetch.mock.calls.length < 2) await new Promise(resolve => setImmediate(resolve));
    expect(h.button.disabled).toBe(true); expect(result.getAttribute('aria-busy')).toBe('true');
    h.window.dispatch('pagehide');
    expect(fetch.mock.calls[1][1].signal.aborted).toBe(true);
    expect(h.button.disabled).toBe(false); expect(result.getAttribute('aria-busy')).toBe('false');
    expect(email.value).toBe(''); expect(result.textContent).toBe('');
    expect(h.nodes.get('accountLookupStatus').textContent).toBe('');
    h.window.dispatch('pageshow'); email.value = 'after@example.test'; const second = h.submit();
    old.resolve(reply('before@example.test')); await first;
    expect(result.textContent).not.toContain('before@example.test');
    next.resolve(reply('after@example.test')); await second;
    expect(fetch).toHaveBeenCalledTimes(4);
    for (const [url, options] of fetch.mock.calls) {
        expect(['/api/dashboard/session', '/api/dashboard-admin/accounts/lookup']).toContain(url);
        expect(url).not.toMatch(/email|@|%40|\?/);
        if (url.endsWith('/accounts/lookup')) { expect(options.method).toBe('POST'); expect(options.headers['Content-Type']).toBe('application/json'); }
        else expect(options.headers['X-Nofries-Dashboard-Purpose']).toBe('operator_dashboard');
    }
    expect(JSON.parse(fetch.mock.calls[3][1].body)).toEqual({ email: 'after@example.test' });
    expect(h.button.disabled).toBe(false); expect(result.getAttribute('aria-busy')).toBe('false');
    expect(result.textContent).toContain('after@example.test'); expect(result.textContent).toContain('legacy_starter');
    expect(h.nodes.get('accountLookupStatus').textContent).toContain('Lookup complete');
});

test('lookup selection is explicit and cleared by input, new lookup and pagehide', async () => {
    const value = { rows: [{ ...row('selected@example.test'), selector: { subjectKey: 'synthetic' } }], truncated: false };
    const h = harness(async url => url === '/api/dashboard/session' ? session : json(200, value)); await h.submit();
    expect(h.window.nofriesAccountSelection).toBeNull();
    const choose = () => h.nodes.get('accountLookupResults').querySelectorAll('button')[1].click();
    choose(); expect(h.window.nofriesAccountSelection).toEqual(value.rows[0]);
    for (const fn of h.nodes.get('accountLookupForm').events.input) fn(); expect(h.window.nofriesAccountSelection).toBeNull();
    await h.submit(); choose(); const next = h.submit(); expect(h.window.nofriesAccountSelection).toBeNull(); await next;
    choose(); h.window.dispatch('pagehide'); expect(h.window.nofriesAccountSelection).toBeNull();
});

test('opens the native operator session once when required and reports the bounded scan cap', async () => {
    const fetch = jest.fn()
        .mockResolvedValueOnce(json(409, { code: 'dashboard_initialization_required' }))
        .mockResolvedValueOnce(json(200, { schemaVersion: 1, initialized: true }))
        .mockResolvedValueOnce(session)
        .mockResolvedValueOnce(json(200, { rows: [], truncated: true }));
    const h = harness(fetch); h.nodes.get('accountLookupEmail').value = 'capped@example.test'; await h.submit();
    expect(fetch.mock.calls.map(([url, options]) => url + ' ' + options.method)).toEqual(['/api/dashboard/session GET', '/api/dashboard/session POST',
        '/api/dashboard/session GET', '/api/dashboard-admin/accounts/lookup POST']);
    expect(h.nodes.get('accountLookupStatus').textContent).toMatch(/100-record cap.*incomplete/);
    const denied = harness(jest.fn().mockResolvedValueOnce(json(403, { code: 'dashboard_access_denied' })));
    denied.nodes.get('accountLookupEmail').value = 'denied@example.test'; await denied.submit();
    expect(denied.nodes.get('accountLookupStatus').textContent).toContain('Staff admin access is required');
});

test('the signup list loads after the staff session, shows formed date and organisations, and Open runs the email lookup', async () => {
    const listed = { rows: [{ provider: 'external', readable: true, email: 'listed@example.test', accountType: 'consultant', plan: 'starter',
        createdAt: '2026-11-01T00:00:00.000Z', activatedAt: '2026-11-01T00:05:00.000Z', signup: 'activated', signIn: 'active', organisationsComplete: true,
        organisations: [{ name: 'Listed Ltd', kind: 'own' }, { name: 'Client Co', kind: 'client' }] }, { provider: 'legacy', readable: false }], truncated: true };
    const fetch = jest.fn(async url => url === '/api/dashboard/session' ? session : json(200, listed));
    const h = harness(fetch), load = h.nodes.get('accountListLoad'), form = h.nodes.get('accountLookupForm');
    form.requestSubmit = jest.fn(); h.nodes.get('accountLookupPanel').scrollIntoView = jest.fn();
    expect(h.nodes.get('accountListPanel').hidden).toBe(false);
    await [...load.events.click][0]();
    expect(fetch.mock.calls.map(([url, options]) => url + ' ' + options.method)).toEqual(['/api/dashboard/session GET', '/api/dashboard-admin/accounts/lookup POST']);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({});
    const text = h.nodes.get('accountListResults').textContent;
    expect(text).toContain('listed@example.test'); expect(text).toContain('Listed Ltd'); expect(text).toContain('Client Co (client)');
    expect(text).toContain('Consultant'); expect(text).toContain('could not be read');
    expect(h.nodes.get('accountListStatus').textContent).toContain('capped at 200');
    h.nodes.get('accountListResults').querySelectorAll('button')[0].click();
    expect(h.nodes.get('accountLookupEmail').value).toBe('listed@example.test'); expect(form.requestSubmit).toHaveBeenCalled();
    const denied = harness(jest.fn().mockResolvedValueOnce(json(403, { code: 'dashboard_access_denied' })));
    const deniedEvents = []; denied.window.dispatchEvent = event => deniedEvents.push(event.type);
    await [...denied.nodes.get('accountListLoad').events.click][0]();
    expect(denied.nodes.get('accountListStatus').textContent).toContain('Staff admin access is required');
    // #1449: the operator shell is told to swap in its single staff sign-in card.
    expect(deniedEvents).toEqual(['nofries-admin-access-denied']);
});

test('pagehide aborts a pending signup list and its late response is never rendered', async () => {
    const pending = deferred();
    const fetch = jest.fn().mockResolvedValueOnce(session).mockReturnValueOnce(pending.promise);
    const h = harness(fetch), load = h.nodes.get('accountListLoad'), result = h.nodes.get('accountListResults');
    const run = [...load.events.click][0]();
    while (fetch.mock.calls.length < 2) await new Promise(resolve => setImmediate(resolve));
    h.window.dispatch('pagehide');
    expect(fetch.mock.calls[1][1].signal.aborted).toBe(true);
    expect(load.disabled).toBe(false); expect(result.getAttribute('aria-busy')).toBe('false');
    pending.resolve(json(200, { rows: [{ provider: 'external', readable: true, email: 'late@example.test', accountType: 'company', plan: 'starter',
        createdAt: null, activatedAt: null, signup: 'unfinished', signIn: 'none', organisationsComplete: true, organisations: [] }], truncated: false }));
    await run;
    expect(result.textContent).not.toContain('late@example.test');
    expect(h.nodes.get('accountListStatus').textContent).toBe('');
});

describe('customer accounts list: opens by itself, with Reset and Delete on every row behind one confirmation', () => {
    const listed = { rows: [{ provider: 'external', readable: true, email: 'row@example.test', accountType: 'company', plan: 'starter',
        createdAt: null, activatedAt: null, signup: 'unfinished', signIn: 'none', organisationsComplete: true, organisations: [] }], truncated: false };
    function setup(wipeOn = true, outcome = { done: true, text: 'Delete complete for row@example.test.' }, data = listed) {
        const fetch = jest.fn(async url => url === '/api/dashboard/session' ? session : json(200, data));
        const perform = jest.fn(async (...args) => typeof outcome === 'function' ? outcome(...args) : outcome);
        const timers = [];
        const { document, window } = createDom(), nodes = new Map(), create = document.createElement;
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
        window.nofriesAccountWipe = { perform, available: () => wipeOn };
        vm.runInNewContext(source, { document, window, Event: class { constructor(type) { this.type = type; } }, fetch, AbortController,
            setTimeout: (fn, ms) => { timers.push([fn, ms]); return timers.length; }, clearTimeout: jest.fn() });
        const dialog = nodes.get('accountListPanel').querySelector('dialog');
        const button = name => nodes.get('accountListResults').querySelectorAll('button').find(item => item.textContent === name);
        return { fetch, perform, timers, nodes, dialog, button, window };
    }
    const pick = (h, why) => { const select = h.dialog.querySelector('select'); select.value = why; [...select.events.change].forEach(fn => fn({ currentTarget: select })); };
    const yesButton = (h, label) => h.dialog.querySelectorAll('button').find(item => item.textContent === label);
    const autoload = async h => { const [fn, ms] = h.timers.find(([, ms]) => ms === 0); expect(ms).toBe(0); await fn(); };

    test('the overview tiles count the list, and an empty list resets them to zero', async () => {
        const consultant = { ...listed.rows[0], email: 'c@example.test', accountType: 'consultant', signup: 'activated' };
        let data = { rows: [listed.rows[0], consultant], truncated: false };
        const h = setup(true, undefined, { get rows() { return data.rows; }, get truncated() { return data.truncated; } });
        await autoload(h);
        const tiles = () => ['total', 'company', 'consultant', 'activated', 'unfinished'].map(key => h.nodes.get('adminStat-' + key).textContent);
        expect(tiles()).toEqual(['2', '1', '1', '1', '1']);
        data = { rows: [], truncated: false };
        h.nodes.get('accountListLoad').click(); for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve));
        expect(h.nodes.get('accountListStatus').textContent).toBe('No accounts found.');
        expect(tiles()).toEqual(['0', '0', '0', '0', '0']);
    });

    describe('several accounts at once', () => {
        const account = (email, org) => ({ ...listed.rows[0], email, organisations: [{ name: org, kind: 'own' }] });
        const three = { rows: [account('a@test.example', 'Alpha Ltd'), account('b@test.example', 'Beta Ltd'), account('real@customer.example', 'Gamma Ltd')], truncated: false };
        const fire = (node, name) => [...node.events[name]].forEach(fn => fn({ currentTarget: node, preventDefault() {} }));
        const boxes = h => h.nodes.get('accountListResults').querySelectorAll('input');
        const tick = (h, index) => { boxes(h)[index].checked = true; fire(boxes(h)[index], 'change'); };
        const confirm = async (h, word, label, why = 'test_account') => {
            const typed = h.dialog.querySelector('input'), yes = h.dialog.querySelectorAll('button').find(item => item.textContent === label);
            expect(yes.disabled).toBe(true);
            yes.click(); await new Promise(resolve => setImmediate(resolve)); expect(h.perform).not.toHaveBeenCalled();
            typed.value = word; fire(typed, 'input'); expect(yes.disabled).toBe(true);
            yes.click(); await new Promise(resolve => setImmediate(resolve)); expect(h.perform).not.toHaveBeenCalled();
            pick(h, why); expect(yes.disabled).toBe(false);
            yes.click(); for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve));
        };

        test('nothing is selected to begin with, and the bulk buttons need a selection', async () => {
            const h = setup(true, undefined, three); await autoload(h);
            expect(h.nodes.get('accountListBulk').hidden).toBe(false);
            expect(boxes(h).map(box => box.checked)).toEqual([false, false, false]);
            expect(boxes(h)[0].getAttribute('aria-label')).toBe('Select a@test.example');
            expect(h.nodes.get('accountListBulkDelete').disabled).toBe(true);
            tick(h, 0);
            expect(h.nodes.get('accountListSelected').textContent).toBe('1 selected');
            expect(h.nodes.get('accountListBulkDelete').disabled).toBe(false);
        });

        test('filter then "Select all shown" picks only the matching accounts; delete needs the word typed and runs one at a time', async () => {
            const h = setup(true, async (_action, email) => ({ done: true, text: `Delete complete for ${email}.` }), three); await autoload(h);
            const filter = h.nodes.get('accountListFilter'), all = h.nodes.get('accountListSelectAll');
            filter.value = 'TEST.example'; fire(filter, 'input');
            all.checked = true; fire(all, 'change');
            expect(boxes(h).map(box => box.checked)).toEqual([true, true, false]);
            h.nodes.get('accountListBulkDelete').click();
            expect(h.dialog.textContent).toContain('Delete 2 accounts?');
            expect(h.dialog.textContent).toContain('a@test.example, b@test.example');
            expect(h.dialog.textContent).not.toContain('real@customer.example');
            await confirm(h, ' delete ', 'Yes, delete 2 accounts');
            expect(h.perform.mock.calls).toEqual([['delete', 'a@test.example', 'external', 'test_account'], ['delete', 'b@test.example', 'external', 'test_account']]);
            expect(h.nodes.get('accountListResults').querySelectorAll('.account-deleted')).toHaveLength(2);
            expect(h.nodes.get('accountListStatus').textContent).toBe('Deleted 2 of 2 accounts.');
            expect(h.nodes.get('accountListBulkDelete').disabled).toBe(true);
        });

        test('an organisation name also filters, and Cancel changes nothing', async () => {
            const h = setup(true, undefined, three); await autoload(h);
            const filter = h.nodes.get('accountListFilter');
            filter.value = 'gamma'; fire(filter, 'input');
            const rows = h.nodes.get('accountListResults').querySelectorAll('tr').filter(tr => tr.querySelectorAll('input').length);
            expect(rows.map(tr => Boolean(tr.hidden))).toEqual([true, true, false]);
            tick(h, 2); h.nodes.get('accountListBulkReset').click();
            expect(h.dialog.textContent).toContain('Reset 1 account?');
            h.dialog.querySelectorAll('button').find(item => item.textContent === 'Cancel').click();
            expect(h.perform).not.toHaveBeenCalled(); expect(h.dialog.querySelector('input').value).toBe('');
        });

        test('an account that does not complete is left ticked with its reason, and the run carries on', async () => {
            const h = setup(true, async (_action, email) => email.startsWith('b@')
                ? { done: false, code: 'account_wipe_reference_blocked', text: 'A session the wipe cannot see still uses this account.' }
                : { done: true, outcome: 'succeeded', text: 'Delete complete.' }, three);
            await autoload(h);
            [0, 1, 2].forEach(index => tick(h, index));
            h.nodes.get('accountListBulkDelete').click();
            await confirm(h, 'DELETE', 'Yes, delete 3 accounts');
            expect(h.perform).toHaveBeenCalledTimes(3);
            expect(h.nodes.get('accountListStatus').textContent).toBe('Deleted 2 of 3 accounts. 1 account not done: b@test.example. See each row for the reason.');
            expect(h.nodes.get('accountListResults').textContent).toContain('A session the wipe cannot see');
            expect(boxes(h).map(box => box.checked)).toEqual([false, true, false]);
        });

        test('the request limit pauses the run and says how many were not started', async () => {
            const h = setup(true, async (_action, email) => email.startsWith('b@')
                ? { done: false, code: 'dashboard_admin_account_lookup_429', text: 'Too many requests just now. Wait a minute and try again.' }
                : { done: true, outcome: 'succeeded', text: 'Delete complete.' }, three);
            await autoload(h);
            [0, 1, 2].forEach(index => tick(h, index));
            h.nodes.get('accountListBulkDelete').click();
            await confirm(h, 'DELETE', 'Yes, delete 3 accounts');
            expect(h.perform).toHaveBeenCalledTimes(2);
            expect(h.nodes.get('accountListStatus').textContent).toBe('Deleted 1 of 3 accounts. 1 account not done: b@test.example. See each row for the reason.' +
                ' Paused at the request limit: 1 account not started. Wait a minute, then run the rest.');
            expect(boxes(h).map(box => box.checked)).toEqual([false, true, true]);
        });

        test('a delete that stopped partway is finished after a short wait, skipping the steps already done', async () => {
            const tries = new Map();
            const h = setup(true, async (_action, email) => {
                tries.set(email, (tries.get(email) || 0) + 1);
                return email.startsWith('b@') && tries.get(email) === 1
                    ? { done: false, outcome: 'partial', code: 'account_wipe_identity_pending', text: 'Delete only partly done.' }
                    : { done: true, outcome: 'succeeded', text: `Delete complete for ${email}.` };
            }, three);
            await autoload(h);
            [0, 1, 2].forEach(index => tick(h, index));
            h.nodes.get('accountListBulkDelete').click();
            await confirm(h, 'DELETE', 'Yes, delete 3 accounts');
            expect(h.perform).toHaveBeenCalledTimes(3);
            expect(h.nodes.get('accountListStatus').textContent).toBe('Finishing 1 account that stopped partway… keep this page open.');
            const [wait, ms] = h.timers.at(-1); expect(ms).toBe(15000);
            wait(); for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve));
            expect(h.perform).toHaveBeenCalledTimes(4);
            // The retry asks the server to finish only the account that delete started on.
            expect(h.perform.mock.calls[3]).toEqual(['delete', 'b@test.example', 'external', 'test_account', true]);
            expect(h.nodes.get('accountListStatus').textContent).toBe('Deleted 3 of 3 accounts.');
            expect(h.nodes.get('accountListResults').querySelectorAll('.account-deleted')).toHaveLength(3);
        });

        test('leaving the page during the wait ends the retry; nothing more is deleted', async () => {
            const h = setup(true, async () => ({ done: false, outcome: 'partial', code: 'account_wipe_identity_pending', text: 'Delete only partly done.' }), three);
            await autoload(h);
            tick(h, 1);
            h.nodes.get('accountListBulkDelete').click();
            await confirm(h, 'DELETE', 'Yes, delete 1 account');
            expect(h.perform).toHaveBeenCalledTimes(1);
            const [wait] = h.timers.at(-1);
            h.window.dispatch('pagehide');
            wait(); for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve));
            expect(h.perform).toHaveBeenCalledTimes(1);
        });

        test('"Select shown" ticks at most 25 accounts', async () => {
            const many = { rows: Array.from({ length: 30 }, (_, i) => account(`user${i}@test.example`, `Org ${i}`)), truncated: false };
            const h = setup(true, undefined, many); await autoload(h);
            const all = h.nodes.get('accountListSelectAll'); all.checked = true; fire(all, 'change');
            expect(boxes(h).filter(box => box.checked)).toHaveLength(25);
            expect(boxes(h).slice(25).some(box => box.checked)).toBe(false);
            expect(h.nodes.get('accountListSelected').textContent).toBe('25 selected');
            expect(h.nodes.get('accountListBulkDelete').disabled).toBe(false);
            all.checked = false; fire(all, 'change');
            expect(boxes(h).some(box => box.checked)).toBe(false);
        });

        test('Escape on a bulk confirmation leaves nothing behind for a single-account confirmation', async () => {
            const h = setup(true, { done: true, text: 'Reset complete.' }, three); await autoload(h);
            tick(h, 0); h.nodes.get('accountListBulkDelete').click();
            const typed = h.dialog.querySelector('input'); typed.value = 'DEL'; pick(h, 'retention_rule');
            fire(h.dialog, 'cancel'); h.dialog.open = false;
            h.button('Reset').click();
            const yes = h.dialog.querySelectorAll('button').find(item => item.textContent === 'Yes, reset');
            expect(typed.value).toBe(''); expect(h.dialog.querySelector('label').hidden).toBe(true);
            expect(h.dialog.querySelector('select').value).toBe(''); expect(yes.disabled).toBe(true);
            pick(h, 'customer_request'); expect(yes.disabled).toBe(false);
            yes.click(); await new Promise(resolve => setImmediate(resolve));
            expect(h.perform).toHaveBeenCalledWith('reset', 'a@test.example', 'external', 'customer_request');
        });

        test('an account deleted from its own row is left out of "Select all shown" and later bulk runs', async () => {
            const h = setup(true, { done: true, text: 'Delete complete.' }, three); await autoload(h);
            h.button('Delete').click(); pick(h, 'test_account');
            h.dialog.querySelectorAll('button').find(item => item.textContent === 'Yes, delete').click();
            await new Promise(resolve => setImmediate(resolve));
            const all = h.nodes.get('accountListSelectAll'); all.checked = true; fire(all, 'change');
            expect(boxes(h).map(box => box.checked)).toEqual([false, true, true]);
            expect(boxes(h)[0].disabled).toBe(true);
            expect(h.nodes.get('accountListSelected').textContent).toBe('2 selected');
        });

        test('the confirmation offers exactly the three fixed reasons and no free-text field', async () => {
            const h = setup(true, undefined, three); await autoload(h);
            h.button('Reset').click();
            expect(h.dialog.querySelector('select').querySelectorAll('option').map(option => [option.value, option.textContent])).toEqual([
                ['', 'Choose a reason'], ['test_account', 'Test account'], ['customer_request', 'The customer asked'], ['retention_rule', 'Published retention rule']]);
            expect(h.dialog.querySelectorAll('textarea')).toHaveLength(0);
            expect(h.dialog.querySelectorAll('input')).toHaveLength(1);
        });

        test('a reason that is not one of the codes keeps Yes disabled', async () => {
            const h = setup(true, undefined, three); await autoload(h);
            h.button('Delete').click(); pick(h, 'something else');
            expect(yesButton(h, 'Yes, delete').disabled).toBe(true);
            yesButton(h, 'Yes, delete').click(); await new Promise(resolve => setImmediate(resolve));
            expect(h.perform).not.toHaveBeenCalled();
        });

        test('more than 25 selected disables the bulk actions with a clear message', async () => {
            const many = { rows: Array.from({ length: 26 }, (_, i) => account(`user${i}@test.example`, `Org ${i}`)), truncated: false };
            const h = setup(true, async (_action, email) => ({ done: true, text: `Reset complete for ${email}.` }), many); await autoload(h);
            for (let i = 0; i < 26; i++) tick(h, i);
            expect(h.nodes.get('accountListSelected').textContent).toBe('26 selected. Select up to 25 accounts at a time.');
            expect(h.nodes.get('accountListBulkReset').disabled).toBe(true); expect(h.nodes.get('accountListBulkDelete').disabled).toBe(true);
            h.nodes.get('accountListBulkReset').click();
            expect(h.dialog.showModal).not.toHaveBeenCalled();
            boxes(h)[25].checked = false; fire(boxes(h)[25], 'change');
            expect(h.nodes.get('accountListSelected').textContent).toBe('25 selected');
            expect(h.nodes.get('accountListBulkReset').disabled).toBe(false);
            h.nodes.get('accountListBulkReset').click();
            await confirm(h, 'RESET', 'Yes, reset 25 accounts', 'retention_rule');
            expect(h.perform).toHaveBeenCalledTimes(25);
            expect(h.perform.mock.calls.every(call => call[0] === 'reset' && call[3] === 'retention_rule')).toBe(true);
            expect(h.nodes.get('accountListStatus').textContent).toBe('Reset 25 of 25 accounts.');
        });

        test('a stale enabled button still cannot start a run of more than 25', async () => {
            const many = { rows: Array.from({ length: 26 }, (_, i) => account(`user${i}@test.example`, `Org ${i}`)), truncated: false };
            const h = setup(true, undefined, many); await autoload(h);
            for (let i = 0; i < 25; i++) tick(h, i);
            expect(h.nodes.get('accountListBulkDelete').disabled).toBe(false);
            // Ticked without its change event, so the button has not been refreshed.
            boxes(h)[25].checked = true;
            h.nodes.get('accountListBulkDelete').click();
            expect(h.dialog.showModal).not.toHaveBeenCalled(); expect(h.perform).not.toHaveBeenCalled();
        });

        test('with reset and delete switched off there is nothing to select with', async () => {
            const h = setup(false, undefined, three); await autoload(h);
            expect(h.nodes.get('accountListBulk').hidden).toBe(true);
        });
    });

    test('the list loads straight away and each row carries Open, Reset and Delete', async () => {
        const h = setup();
        expect(h.fetch).not.toHaveBeenCalled();
        await autoload(h);
        expect(JSON.parse(h.fetch.mock.calls[1][1].body)).toEqual({});
        for (const name of ['Open', 'Reset', 'Delete']) { expect(h.button(name)).toBeTruthy(); expect(h.button(name).hidden).toBe(false); }
        expect(h.button('Delete').getAttribute('aria-label')).toBe('Delete row@example.test');
        expect(h.nodes.get('accountListStatus').textContent).toBe('1 account.');
    });

    test('Delete asks once, naming the account; Yes deletes and marks the row, Cancel does nothing', async () => {
        const h = setup();
        await autoload(h);
        h.button('Delete').click();
        expect(h.dialog.showModal).toHaveBeenCalled();
        expect(h.dialog.textContent).toContain('Delete this account?');
        expect(h.dialog.textContent).toContain('row@example.test');
        expect(h.dialog.textContent).toContain('cannot be undone');
        h.dialog.querySelectorAll('button').find(item => item.textContent === 'Cancel').click();
        expect(h.dialog.open).toBe(false); expect(h.perform).not.toHaveBeenCalled();
        h.button('Delete').click();
        expect(yesButton(h, 'Yes, delete').disabled).toBe(true);
        yesButton(h, 'Yes, delete').click(); await new Promise(resolve => setImmediate(resolve)); expect(h.perform).not.toHaveBeenCalled();
        pick(h, 'customer_request'); expect(yesButton(h, 'Yes, delete').disabled).toBe(false);
        h.dialog.querySelectorAll('button').find(item => item.textContent === 'Yes, delete').click();
        await new Promise(resolve => setImmediate(resolve));
        expect(h.perform).toHaveBeenCalledWith('delete', 'row@example.test', 'external', 'customer_request');
        expect(h.perform).toHaveBeenCalledTimes(1);
        expect(h.nodes.get('accountListResults').textContent).toContain('Delete complete for row@example.test.');
        expect(h.nodes.get('accountListResults').querySelectorAll('.account-deleted')).toHaveLength(1);
        expect(h.button('Delete').hidden).toBe(true);
    });

    test('Reset confirms with its own wording and keeps the row', async () => {
        const h = setup(true, { done: true, text: 'Reset complete for row@example.test: 3 database rows cleared. Sign-in is kept.' });
        await autoload(h);
        h.button('Reset').click();
        expect(h.dialog.textContent).toContain('Reset this account?');
        expect(h.dialog.textContent).toContain('Sign-in, email and organisations are kept');
        pick(h, 'test_account');
        h.dialog.querySelectorAll('button').find(item => item.textContent === 'Yes, reset').click();
        await new Promise(resolve => setImmediate(resolve));
        expect(h.perform).toHaveBeenCalledWith('reset', 'row@example.test', 'external', 'test_account');
        expect(h.button('Delete').hidden).toBe(false);
    });

    test('without the staff wipe, rows show Open only and nothing can be confirmed', async () => {
        const h = setup(false);
        await autoload(h);
        expect(h.button('Open').hidden).toBe(false);
        expect(h.button('Delete').hidden).toBe(true); expect(h.button('Reset').hidden).toBe(true);
        h.button('Delete').click();
        expect(h.dialog.showModal).not.toHaveBeenCalled(); expect(h.perform).not.toHaveBeenCalled();
    });
});

test.each([
    ['active', 'Active dashboard membership', 'Active in this organisation'],
    ['not_started', 'Workspace activated', 'No active membership'],
    [null, 'Workspace activated', 'No active membership'],
])('checkpoint summary separates scoped membership (%s) from a browser load', async (effectiveStatus, last, membership) => {
    const selected = { ...row('selected@example.test'), effectiveAt: '2026-10-01T10:00:00.000Z', selector: { subjectKey: 'synthetic' } };
    const fetch = sessionThenLookup(json(200, { rows: [selected] })).mockResolvedValueOnce(json(200, { result: {
        status: 'found', revisions: { membership: 1 }, organisation: { displayName: 'Synthetic' },
        memberships: effectiveStatus ? [{ effectiveStatus, status: 'active', roles: ['owner'], validUntil: 'later' }] : []
    } }));
    const h = harness(fetch); await h.submit();
    const result = h.nodes.get('accountLookupResults');
    expect(result.textContent).toContain('Dashboard membership: Not checked');
    await [...result.querySelectorAll('button')[0].events.click][0]();
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(result.textContent).toContain('Last confirmed onboarding checkpoint: ' + last);
    expect(result.textContent).toContain('Dashboard membership: ' + membership);
    expect(result.textContent).toContain('Agreement acceptance: Not verified');
    expect(result.textContent).toContain('First successful dashboard load: Not recorded');
});

test('sign-in record alone is not a starter, workspace or membership checkpoint', async () => {
    const h = harness(sessionThenLookup(json(200, { rows: [{ ...row('only@example.test'), plan: null }] }))); await h.submit();
    expect(h.nodes.get('accountLookupResults').textContent).toContain('Last confirmed onboarding checkpoint: None confirmed here');
});

test('every list and lookup cell names its column so narrow screens can show labelled cards', async () => {
    const cells = node => [...(node.tagName === 'TD' ? [node] : []), ...node.children.flatMap(cells)];
    const listed = { rows: [{ provider: 'external', readable: true, email: 'card@example.test', accountType: 'company', plan: 'starter',
        createdAt: '2026-11-01T00:00:00.000Z', activatedAt: null, signup: 'unfinished', signIn: 'none', organisationsComplete: true,
        organisations: [{ name: 'Card Ltd', kind: 'own' }] }], truncated: false };
    const list = harness(jest.fn(async url => url === '/api/dashboard/session' ? session : json(200, listed)));
    await [...list.nodes.get('accountListLoad').events.click][0]();
    expect(cells(list.nodes.get('accountListResults')).map(cell => cell.getAttribute('data-label')))
        .toEqual(['Select', 'Email', 'Type', 'Account formed', 'Signup', 'Sign-in record', 'Organisations', 'Plan', 'Actions']);
    const lookup = harness(sessionThenLookup(reply('card@example.test')));
    lookup.nodes.get('accountLookupEmail').value = 'card@example.test'; await lookup.submit();
    const labels = cells(lookup.nodes.get('accountLookupResults')).map(cell => cell.getAttribute('data-label'));
    expect(labels).toEqual(['Email', 'Store', 'Schema', 'Plan', 'Type', 'Organisation', 'Sign-in record', 'Activated (UTC)',
        'Recorded end date, not enforced (UTC)', 'Revision', 'Dashboard access']);
});
