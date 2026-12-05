'use strict';
const fs = require('node:fs'), vm = require('node:vm');
const { Readable } = require('node:stream');
const { createDom } = require('./fixtures/dashboardDom');
const { createDashboardAdminHandlers } = require('../api/shared/dashboardAdmin/handlers');
const source = fs.readFileSync(require.resolve('../api/shared/protectedAssets/accountWipe.js'), 'utf8');
const html = fs.readFileSync(require.resolve('../app/operator.html'), 'utf8');
const flush = async () => { for (let i = 0; i < 5; i += 1) await new Promise(resolve => setImmediate(resolve)); };
const EMAIL = 'synthetic@example.invalid';
const IDS = ['Panel', 'Form', 'Reset', 'Delete', 'Email', 'Word', 'WordHint', 'Reason', 'Approve', 'Apply', 'Status', 'Summary', 'ResumeEmail', 'Resume'];

function fixture({ approveReply = null, executeReply = null, selected = { email: EMAIL } } = {}) {
    const { document, window } = createDom(), elements = {};
    for (const name of IDS) elements[name] = document.createElement('div');
    document.getElementById = id => elements[id.replace('accountWipe', '')];
    document.body = { dataset: { page: 'operator' } };
    elements.Form.reportValidity = () => true;
    Object.assign(window, { nofriesAccountSelection: selected, crypto: { randomUUID: () => 'synthetic-operation' }, setTimeout: jest.fn(() => 1), clearTimeout: jest.fn() });
    const fetch = jest.fn(async (url, options) => {
        const input = options.body && JSON.parse(options.body);
        let status = 200, value = { authenticated: true, purpose: 'operator_dashboard' };
        if (url.endsWith('entry-capabilities')) value = { entry: true, accountWipe: true };
        if (input?.wipe?.step === 'approve') ({ status, value } = approveReply || { status: 200, value: { approvalId: 'synthetic-approval', action: input.wipe.action,
            approvalExpiresAt: new Date(Date.now() + 15 * 60000).toISOString(), organisations: 1, store: 'external' } });
        if (input?.wipe?.step === 'execute') ({ status, value } = executeReply || { status: 200, value: { operationId: 'synthetic-approval', action: 'delete',
            outcome: 'succeeded', stages: { database: 'done', storage: 'done', identity: 'done' }, failedStage: null, code: null, counts: { databaseRows: 4, blobs: 3, versions: 0 }, recorded: true } });
        return { status, headers: { get: () => 'application/json' }, json: async () => value };
    });
    vm.runInNewContext(source, { document, window, fetch, AbortController, Date });
    const type = (email, word, why = 'test_account') => { elements.Email.value = email; elements.Word.value = word; elements.Reason.value = why; };
    const submit = async () => { for (const fn of elements.Form.events.submit) fn({ preventDefault() {} }); await flush(); };
    const applyNow = async () => { elements.Apply.click(); await flush(); };
    const bodies = () => fetch.mock.calls.filter(([url]) => url.endsWith('/accounts/lookup')).map(([, options]) => JSON.parse(options.body));
    return { elements, fetch, window, type, submit, applyNow, bodies };
}

test('the operator page carries every control, hidden until the script shows it, next to suspend', () => {
    for (const id of IDS) expect(html).toContain(`id="accountWipe${id}"`);
    expect(html).toMatch(/id="accountWipePanel"[^>]*hidden/);
    expect(html.indexOf('id="accountWipePanel"')).toBeGreaterThan(html.indexOf('id="accountActionsPanel"'));
});

test('nothing can be approved until an account is selected and an action chosen', () => {
    const f = fixture({ selected: null });
    expect(f.elements.Panel.hidden).toBe(false);
    expect(f.elements.Reset.disabled).toBe(true); expect(f.elements.Delete.disabled).toBe(true); expect(f.elements.Approve.disabled).toBe(true);
    expect(f.elements.Summary.textContent).toMatch(/Select an account/);
    f.window.nofriesAccountSelection = { email: EMAIL }; f.window.dispatch('nofries-account-selection');
    expect(f.elements.Delete.disabled).toBe(false); expect(f.elements.Approve.disabled).toBe(true);
    f.elements.Delete.click();
    expect(f.elements.Approve.disabled).toBe(false); expect(f.elements.Approve.textContent).toBe('Approve delete');
    expect(f.elements.WordHint.textContent).toBe('DELETE'); expect(f.elements.Summary.textContent).toMatch(/cannot be undone/);
});

test('delete: approve with typed email and word, then apply once, through the lookup route', async () => {
    const f = fixture();
    f.elements.Delete.click(); f.type(EMAIL, 'DELETE'); await f.submit();
    expect(f.elements.Apply.disabled).toBe(false); expect(f.elements.Status.textContent).toMatch(/Approved: delete/);
    await f.applyNow();
    expect(f.bodies()).toEqual([
        { wipe: { step: 'approve', action: 'delete', email: EMAIL, confirmEmail: EMAIL, confirmWord: 'DELETE', reason: 'test_account' } },
        { wipe: { step: 'execute', approvalId: 'synthetic-approval', email: EMAIL } }]);
    expect(f.fetch.mock.calls.every(([url]) => !/[@?]/.test(url))).toBe(true);
    expect(f.elements.Status.textContent).toMatch(/Delete complete .*Database: removed; Stored records: removed; Sign-in user: removed/);
    expect(f.elements.Apply.disabled).toBe(true); expect(f.elements.Approve.disabled).toBe(true);
});

test('a partial reset in the form tells staff to apply Reset again (#1001)', async () => {
    const f = fixture({ executeReply: { status: 200, value: { action: 'reset', outcome: 'partial', failedStage: 'evidence', code: 'account_wipe_unavailable',
        stages: { database: 'done', evidence: 'failed' }, counts: { databaseRows: 1 }, recorded: true } } });
    f.elements.Reset.click(); f.type(EMAIL, 'RESET'); await f.submit(); await f.applyNow();
    expect(f.elements.Status.textContent).toMatch(/Reset only partly done.*Evidence files: failed.*approve and apply Reset again/i);
    expect(f.elements.Status.textContent).not.toMatch(/Delete/);
});

test('reset reports rows cleared and that sign-in is kept', async () => {
    const f = fixture({ executeReply: { status: 200, value: { action: 'reset', outcome: 'succeeded', stages: { database: 'done' }, counts: { databaseRows: 9 }, recorded: true } } });
    f.elements.Reset.click(); f.type(EMAIL, 'RESET'); await f.submit(); await f.applyNow();
    expect(f.elements.Status.textContent).toBe(`Reset complete for ${EMAIL}: 9 database rows cleared. Sign-in is kept.`);
});

test('a partial delete names the failed stage and leaves Delete ready to approve again', async () => {
    const f = fixture({ executeReply: { status: 200, value: { action: 'delete', outcome: 'partial', failedStage: 'identity', code: 'account_wipe_identity_forbidden',
        stages: { database: 'done', storage: 'done', identity: 'failed' }, counts: { databaseRows: 1 }, recorded: true } } });
    f.elements.Delete.click(); f.type(EMAIL, 'DELETE'); await f.submit(); await f.applyNow();
    expect(f.elements.Status.textContent).toMatch(/partly done.*Sign-in user: failed.*not allowed to remove the sign-in user.*approve and apply Delete again/i);
    expect(f.elements.Approve.disabled).toBe(false); expect(f.elements.Approve.textContent).toBe('Approve delete');
});

test.each([
    [{ status: 409, value: { code: 'account_wipe_reference_blocked' } }, /End it and try again. Nothing was changed/],
    [{ status: 409, value: { code: 'account_wipe_legacy_index_configured' } }, /legacy signup listing/],
    [{ status: 400, value: { code: 'account_wipe_confirmation_mismatch' } }, /Type the account email exactly/],
    [{ status: 503, value: { code: 'PRIVATE_UNKNOWN' } }, /unavailable/]
])('approval refusal %# is explained without enabling apply', async (approveReply, text) => {
    const f = fixture({ approveReply });
    f.elements.Delete.click(); f.type(EMAIL, 'DELETE'); await f.submit();
    expect(f.elements.Status.textContent).toMatch(text); expect(f.elements.Status.textContent).not.toContain('PRIVATE');
    expect(f.elements.Apply.disabled).toBe(true);
});

test('a timed-out run says it was rolled back and leaves the action ready to approve again', async () => {
    const f = fixture({ executeReply: { status: 200, value: { action: 'reset', outcome: 'timed_out_rolled_back', code: 'account_wipe_timed_out',
        stages: { database: 'failed' }, counts: { databaseRows: 0 }, recorded: true } } });
    f.elements.Reset.click(); f.type(EMAIL, 'RESET'); await f.submit(); await f.applyNow();
    expect(f.elements.Status.textContent).toMatch(/rolled back and nothing was changed/);
    expect(f.elements.Approve.textContent).toBe('Approve reset'); expect(f.elements.Approve.disabled).toBe(false);
});

test('an unknown COMMIT result says it may or may not have been applied, never that nothing changed', async () => {
    const f = fixture({ executeReply: { status: 200, value: { action: 'delete', outcome: 'unknown', code: 'account_wipe_commit_unknown',
        stages: { database: 'unknown', storage: 'pending', identity: 'pending' }, counts: { databaseRows: 0 }, recorded: true } } });
    f.elements.Delete.click(); f.type(EMAIL, 'DELETE'); await f.submit(); await f.applyNow();
    expect(f.elements.Status.textContent).toMatch(/may or may not have been applied.*Look the account up before retrying/);
    expect(f.elements.Status.textContent).not.toMatch(/nothing was changed/i);
    expect(f.elements.Approve.disabled).toBe(false);
});

test.each([['account_wipe_subject_mismatch', /different sign-in identity/], ['account_wipe_identity_unavailable', /could not get access to External ID/], ['account_wipe_target_changed', /changed after approval/]])
('%s is explained', async (code, text) => {
    const f = fixture({ approveReply: { status: code.endsWith('unavailable') ? 503 : 409, value: { code } } });
    f.elements.Delete.click(); f.type(EMAIL, 'DELETE'); await f.submit();
    expect(f.elements.Status.textContent).toMatch(text);
});

test('editing after approval, or selecting another account, clears the approval', async () => {
    const f = fixture();
    f.elements.Delete.click(); f.type(EMAIL, 'DELETE'); await f.submit();
    for (const fn of f.elements.Form.events.input) fn();
    expect(f.elements.Apply.disabled).toBe(true); await f.applyNow();
    expect(f.bodies().some(body => body.wipe.step === 'execute')).toBe(false);
    f.type(EMAIL, 'DELETE'); await f.submit(); expect(f.elements.Apply.disabled).toBe(false);
    f.window.nofriesAccountSelection = { email: 'other@example.invalid' }; f.window.dispatch('nofries-account-selection');
    expect(f.elements.Apply.disabled).toBe(true); expect(f.elements.Approve.disabled).toBe(true);
});

test.each([['delete', 'DELETE'], ['reset', 'RESET']])('%s works by email without a lookup selection (scan cap, or a partial delete)', async (chosen, wordValue) => {
    const f = fixture({ selected: null, executeReply: { status: 200, value: { action: chosen, outcome: 'succeeded',
        stages: chosen === 'reset' ? { database: 'done' } : { database: 'absent', storage: 'absent', identity: 'done' }, counts: { databaseRows: 2 }, recorded: true } } });
    expect(f.elements.Delete.disabled).toBe(true);
    f.elements.ResumeEmail.value = 'not-an-email'; f.elements.Resume.click();
    expect(f.elements.Status.textContent).toMatch(/Enter the account email/); expect(f.elements.Approve.disabled).toBe(true);
    f.elements.ResumeEmail.value = ' ' + EMAIL + ' '; f.elements.Resume.click();
    expect(f.elements.Reset.disabled).toBe(false); expect(f.elements.Delete.disabled).toBe(false);
    expect(f.elements.Summary.textContent).toMatch(/Selected synthetic@example.invalid by email/);
    f.elements[chosen === 'reset' ? 'Reset' : 'Delete'].click();
    if (chosen === 'delete') expect(f.elements.Summary.textContent).toMatch(/steps already done are skipped/);
    f.type(EMAIL, wordValue); await f.submit(); await f.applyNow();
    // Only the email goes to the server; no identity reference comes from the page.
    expect(f.bodies()).toEqual([
        { wipe: { step: 'approve', action: chosen, email: EMAIL, confirmEmail: EMAIL, confirmWord: wordValue, reason: 'test_account' } },
        { wipe: { step: 'execute', approvalId: 'synthetic-approval', email: EMAIL } }]);
    expect(f.elements.Status.textContent).toMatch(chosen === 'reset' ? /Reset complete/ : /Delete complete/);
});

test('pagehide hides the panel and forgets the selection', () => {
    const f = fixture(); f.elements.Delete.click(); f.window.dispatch('pagehide');
    expect(f.elements.Panel.hidden).toBe(true); expect(f.elements.Delete.disabled).toBe(true);
});

test('the script is served with entry.js only while the flag is on', async () => {
    const uid = n => '72000000-0000-4000-8000-' + String(n).padStart(12, '0'), staff = uid(1) + ':' + uid(2);
    const entry = async flag => {
        const handler = createDashboardAdminHandlers({ service: { authorise: async actor => actor, capabilities: async () => ({}), lookup: async () => ({}) },
            readOperatorSession: async () => ({ identity: { provider: 'entra-bff', isAuthenticated: true, subjectKey: staff, tenantId: uid(1), principalId: uid(2) } }),
            accountLookupReader: { read: jest.fn(), wipe: jest.fn(), audit: jest.fn(), targetDigest: () => '0'.repeat(64) },
            env: { NOFRIES_REQUIRE_AUTH: 'true', NOFRIES_ENTRA_TENANT_ID: uid(1), NOFRIES_ALLOWED_SUBJECTS: staff, NOFRIES_ADMIN_SUBJECTS: staff,
                NOFRIES_DASHBOARD_ADMIN_ACCOUNT_LOOKUP: 'true', NOFRIES_DASHBOARD_ADMIN_ACCOUNT_WIPE: flag } });
        return (await handler.handle(Object.assign(Readable.from([]), { method: 'GET', url: '/api/dashboard-admin/entry.js', headers: {} }), 'entry.js')).body;
    };
    expect(await entry('true')).toContain("getElementById('accountWipePanel')");
    expect(await entry('false')).not.toContain('accountWipePanel');
});

describe('one-click perform for the account list', () => {
    test('approves with the confirmed email and word, then applies that single-use approval once', async () => {
        const f = fixture({ selected: null });
        const result = await f.window.nofriesAccountWipe.perform('delete', EMAIL, undefined, 'test_account');
        expect(f.bodies()).toEqual([
            { wipe: { step: 'approve', action: 'delete', email: EMAIL, confirmEmail: EMAIL, confirmWord: 'DELETE', reason: 'test_account' } },
            { wipe: { step: 'execute', approvalId: 'synthetic-approval', email: EMAIL } }]);
        expect(result.done).toBe(true); expect(result.text).toContain('Delete complete for ' + EMAIL);
        for (const [url] of f.fetch.mock.calls) expect(url).not.toMatch(/@|%40|\?/);
    });
    test('a refused approval is explained and nothing is applied', async () => {
        const f = fixture({ selected: null, approveReply: { status: 409, value: { code: 'account_wipe_account_not_found' } } });
        const result = await f.window.nofriesAccountWipe.perform('delete', EMAIL, undefined, 'test_account');
        expect(result).toEqual({ done: false, code: 'account_wipe_account_not_found', text: 'No account was found for this email.' });
        expect(f.bodies()).toHaveLength(1);
    });
    test('the shared request budget is explained in plain words', async () => {
        const f = fixture({ selected: null, approveReply: { status: 429, value: { code: 'dashboard_admin_account_lookup_429' } } });
        expect((await f.window.nofriesAccountWipe.perform('reset', EMAIL, undefined, 'test_account')).text).toContain('Wait a minute');
    });
    test('a partial delete says what is left and that Delete finishes it', async () => {
        const f = fixture({ selected: null, executeReply: { status: 200, value: { action: 'delete', outcome: 'partial', code: 'account_wipe_identity_forbidden',
            stages: { database: 'done', storage: 'done', identity: 'failed' }, counts: { databaseRows: 1, blobs: 0, versions: 0 }, recorded: true } } });
        const result = await f.window.nofriesAccountWipe.perform('delete', EMAIL, undefined, 'test_account');
        expect(result.done).toBe(false);
        expect(result.text).toContain('Sign-in user: failed'); expect(result.text).toContain('Choose Delete again');
    });
    test('a partial reset says Reset finishes it, never Delete (#1001)', async () => {
        const f = fixture({ selected: null, executeReply: { status: 200, value: { action: 'reset', outcome: 'partial', code: 'account_wipe_unavailable',
            stages: { database: 'done', evidence: 'failed' }, counts: { databaseRows: 1, blobs: 0, versions: 0, evidenceFiles: 0, evidenceVersions: 0 }, recorded: true } } });
        const result = await f.window.nofriesAccountWipe.perform('reset', EMAIL, undefined, 'test_account');
        expect(result.text).toContain('Reset only partly done'); expect(result.text).toContain('Evidence files: failed');
        expect(result.text).toContain('Choose Reset again'); expect(result.text).not.toContain('Delete');
    });
    test('after pagehide (or with the flag off) perform refuses without any request', async () => {
        const f = fixture({ selected: null });
        f.window.dispatch('pagehide');
        expect(f.window.nofriesAccountWipe.available()).toBe(false);
        expect((await f.window.nofriesAccountWipe.perform('delete', EMAIL, undefined, 'test_account')).done).toBe(false);
        expect(f.bodies()).toHaveLength(0);
        expect(await f.window.nofriesAccountWipe.perform('purge', EMAIL)).toEqual({ done: false, text: 'Reset and delete are unavailable.' });
    });
});

test('leaving the page while an approval is pending never sends the execute step', async () => {
    let release;
    const f = fixture({ selected: null });
    const original = f.fetch.getMockImplementation();
    f.fetch.mockImplementation(async (url, options) => {
        const input = options.body && JSON.parse(options.body);
        if (input?.wipe?.step === 'approve') await new Promise(resolve => { release = resolve; });
        return original(url, options);
    });
    const running = f.window.nofriesAccountWipe.perform('delete', EMAIL, undefined, 'test_account');
    while (!release) await new Promise(resolve => setImmediate(resolve));
    f.window.dispatch('pagehide');
    release();
    const result = await running;
    expect(result.done).toBe(false); expect(result.text).toContain('Stopped before anything was applied');
    expect(f.bodies().map(body => body.wipe.step)).toEqual(['approve']);
});

test('a partial delete whose outcome record failed keeps the keep-a-note warning', async () => {
    const f = fixture({ selected: null, executeReply: { status: 200, value: { action: 'delete', outcome: 'partial', code: 'account_wipe_identity_forbidden',
        stages: { database: 'done', storage: 'done', identity: 'failed' }, counts: { databaseRows: 1, blobs: 0, versions: 0 }, recorded: false } } });
    expect((await f.window.nofriesAccountWipe.perform('delete', EMAIL, undefined, 'test_account')).text).toContain('could not be stored; keep a note');
});

test('perform sends the list row store, only when it is legacy or external', async () => {
    const f = fixture({ selected: null });
    await f.window.nofriesAccountWipe.perform('delete', EMAIL, 'external', 'test_account');
    await f.window.nofriesAccountWipe.perform('delete', EMAIL, 'bogus', 'test_account');
    const approvals = f.bodies().filter(body => body.wipe.step === 'approve');
    expect(approvals[0].wipe.store).toBe('external'); expect(Object.hasOwn(approvals[1].wipe, 'store')).toBe(false);
});
test('an unfinished signup delete says no sign-in user was recorded', async () => {
    const f = fixture({ selected: null, executeReply: { status: 200, value: { action: 'delete', outcome: 'succeeded', code: null,
        stages: { database: 'absent', storage: 'done', identity: 'none_recorded' }, counts: { databaseRows: 0, blobs: 4, versions: 0 }, recorded: true } } });
    expect((await f.window.nofriesAccountWipe.perform('delete', EMAIL, undefined, 'test_account')).text).toContain('Sign-in user: none recorded (signup never finished)');
});

describe('recorded reason', () => {
    test('the panel offers exactly the three fixed reasons, required, with no free-text field', () => {
        const select = html.match(/<select id="accountWipeReason"[^>]*>([\s\S]*?)<\/select>/);
        expect(select[0]).toMatch(/\brequired\b/);
        expect([...select[1].matchAll(/<option value="([^"]*)">([^<]*)<\/option>/g)].map(m => [m[1], m[2]])).toEqual([
            ['', 'Choose a reason'], ['test_account', 'Test account'], ['customer_request', 'The customer asked'], ['retention_rule', 'Published retention rule']]);
        expect(html).not.toMatch(/accountWipeReason[^>]*textarea|id="accountWipeReasonText"/);
    });
    test('the panel will not approve without a reason, and sends the chosen code', async () => {
        const f = fixture();
        f.elements.Delete.click(); expect(f.elements.Reason.disabled).toBe(false);
        f.type(EMAIL, 'DELETE', ''); await f.submit();
        expect(f.bodies()).toHaveLength(0); expect(f.elements.Status.textContent).toBe('Choose a reason before approving.');
        f.type(EMAIL, 'DELETE', 'free text'); await f.submit(); expect(f.bodies()).toHaveLength(0);
        f.type(EMAIL, 'DELETE', 'retention_rule'); await f.submit();
        expect(f.bodies()).toEqual([{ wipe: { step: 'approve', action: 'delete', email: EMAIL, confirmEmail: EMAIL, confirmWord: 'DELETE', reason: 'retention_rule' } }]);
    });
    test('choosing another action clears the reason', () => {
        const f = fixture();
        f.elements.Delete.click(); f.elements.Reason.value = 'customer_request'; f.elements.Reset.click();
        expect(f.elements.Reason.value).toBe('');
    });
    test.each([[undefined], [''], ['other'], ['The customer asked']])('perform refuses reason %p without any request', async why => {
        const f = fixture({ selected: null });
        expect(await f.window.nofriesAccountWipe.perform('delete', EMAIL, 'external', why)).toEqual({ done: false, text: 'Choose a reason before resetting or deleting. Nothing was changed.' });
        expect(f.fetch).not.toHaveBeenCalledWith('/api/dashboard-admin/accounts/lookup', expect.anything());
    });
    test('perform sends each fixed code as given', async () => {
        const f = fixture({ selected: null });
        for (const why of ['test_account', 'customer_request', 'retention_rule']) await f.window.nofriesAccountWipe.perform('reset', EMAIL, undefined, why);
        expect(f.bodies().filter(body => body.wipe.step === 'approve').map(body => body.wipe.reason)).toEqual(['test_account', 'customer_request', 'retention_rule']);
        expect(f.window.nofriesAccountWipe.reasons).toEqual({ test_account: 'Test account', customer_request: 'The customer asked', retention_rule: 'Published retention rule' });
    });
});
