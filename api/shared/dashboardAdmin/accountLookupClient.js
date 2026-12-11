(function () {
    'use strict';
    const panel = document.getElementById('accountLookupPanel');
    if (!panel) return;
    const form = document.getElementById('accountLookupForm');
    const email = document.getElementById('accountLookupEmail');
    const status = document.getElementById('accountLookupStatus');
    const result = document.getElementById('accountLookupResults');
    const button = form.querySelector('button');
    const COLUMNS = [['email', 'Email'], ['kind', 'Store'], ['schemaVersion', 'Schema'], ['plan', 'Plan'], ['accountType', 'Type'],
        ['organisation', 'Organisation'], ['status', 'Sign-in record'], ['effectiveAt', 'Activated (UTC)'], ['expiresAt', 'Recorded end date, not enforced (UTC)'], ['revision', 'Revision']];
    // Accounts do not expire: a passed recorded end date is shown, never treated as a block.
    const STATUS = { active: 'Active', expired: 'Active (recorded end date passed, not enforced)', revoked: 'Revoked', missing: 'No sign-in record', unknown: 'Not scanned (cap reached)' };
    let active = null;
    const text = value => value === null || value === undefined || value === '' ? '—' : String(value);
    // Each cell carries its column name so narrow screens can show rows as labelled cards (operator.css).
    const labelled = (cell, label) => { cell.setAttribute('data-label', label); return cell; };
    const LIST_COLUMNS = ['Select', 'Email', 'Type', 'Account formed', 'Signup', 'Sign-in record', 'Organisations', 'Plan', 'Actions'];
    function select(row) { window.nofriesAccountSelection = row; window.dispatchEvent(new Event('nofries-account-selection')); }
    function reset() {
        active?.abort(); active = null; select(null); result.replaceChildren(); button.disabled = false; result.setAttribute('aria-busy', 'false');
    }
    async function request(url, body, signal) {
        const response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store',
            redirect: 'error', signal, headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
                ...(url === '/api/dashboard/session' ? { 'X-Nofries-Dashboard-Purpose': 'operator_dashboard' } : {}) },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        if (response.redirected || !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') || '')) throw new Error('unavailable');
        return { status: response.status, value: await response.json() };
    }
    // The native operator session gate is a precondition for every staff read.
    // Opening it is explicit and idempotent; it grants nothing by itself.
    async function ready(signal) {
        let session = await request('/api/dashboard/session', undefined, signal);
        if (session.status === 409 && session.value.code === 'dashboard_initialization_required') {
            session = await request('/api/dashboard/session', { operationId: window.crypto.randomUUID() }, signal);
            if (session.status !== 200 || session.value.initialized !== true) throw new Error('unavailable');
            session = await request('/api/dashboard/session', undefined, signal);
        }
        if ([401, 403].includes(session.status)) throw Object.assign(new Error('denied'), { status: session.status });
        if (session.status !== 200 || session.value.authenticated !== true || session.value.purpose !== 'operator_dashboard') throw new Error('unavailable');
    }
    function message(error) {
        if (error.name === 'AbortError') return 'Lookup timed out. Try again.';
        if (error.status === 429) return 'Too many lookups. Try again in a minute.';
        if ([401, 403].includes(error.status)) return 'Staff admin access is required. Sign in again.';
        return 'Account lookup is unavailable.';
    }
    function membershipCell(row, cell) {
        // plan and effectiveAt come only from the matched starter account, not a sign-in record.
        const summary = document.createElement('p'); summary.setAttribute('aria-live', 'polite');
        const describe = (membership = 'Not checked', activeMember = false) => {
            const formed = Boolean(row.plan), activated = formed && Boolean(row.effectiveAt);
            const last = activeMember ? 'Active dashboard membership' : activated ? 'Workspace activated' : formed ? 'Starter account formed' : 'None confirmed here';
            summary.textContent = [
                'Last confirmed onboarding checkpoint: ' + last + '.',
                'Starter account: ' + (formed ? 'Formed' : 'Not confirmed here') + '.',
                'Agreement acceptance: Not verified by this lookup.',
                'Workspace activation: ' + (activated ? row.effectiveAt : 'Not confirmed here') + '.',
                'Dashboard membership: ' + membership + '.',
                'First successful dashboard load: Not recorded by this lookup.'
            ].join(' ');
        };
        describe(); cell.append(summary);
        if (!row.selector) return;
        const show = document.createElement('button'); show.type = 'button'; show.textContent = 'Show dashboard access';
        const output = document.createElement('div'); output.setAttribute('aria-live', 'polite');
        show.addEventListener('click', async () => {
            show.disabled = true; describe(); output.textContent = 'Reading dashboard access…';
            const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 12000);
            try {
                const response = await request('/api/dashboard-admin/lookup', row.selector, controller.signal);
                if (response.status !== 200) throw Object.assign(new Error('denied'), { status: response.status });
                const value = response.value.result;
                output.replaceChildren();
                if (value.status !== 'found') { describe(value.status === 'not_found' ? 'Not found in this organisation' : 'Unavailable'); output.textContent = value.status === 'not_found' ? 'No dashboard membership in this organisation.' : 'Dashboard access is unavailable right now.'; return; }
                const activeMember = value.memberships.some(member => member.effectiveStatus === 'active');
                describe(activeMember ? 'Active in this organisation' : 'No active membership in this organisation', activeMember);
                row.membershipRevision = value.revisions.membership; row.memberships = value.memberships;
                const list = document.createElement('ul');
                value.memberships.forEach(member => {
                    const item = document.createElement('li');
                    item.textContent = `${member.effectiveStatus} (saved ${member.status}); roles ${member.roles.join(', ')}; until ${member.validUntil}`;
                    list.append(item);
                });
                if (!value.memberships.length) output.textContent = 'Invited only; no membership yet.';
                output.append(list, Object.assign(document.createElement('p'), { textContent: `${value.organisation.displayName} · membership revision ${value.revisions.membership}` }));
                if (window.nofriesAccountSelection === row) select(row);
            } catch (error) { describe('Unavailable'); output.textContent = message(error); }
            finally { clearTimeout(timer); show.disabled = false; }
        });
        cell.append(show, output);
    }
    form.addEventListener('input', reset);
    panel.hidden = false;
    window.addEventListener('pagehide', () => { reset(); email.value = ''; status.textContent = ''; });
    window.addEventListener('pageshow', event => { if (event?.persisted) { reset(); email.value = ''; status.textContent = ''; } });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        reset();
        const controller = new AbortController(); active = controller;
        const timer = setTimeout(() => controller.abort(), 20000);
        button.disabled = true; result.setAttribute('aria-busy', 'true');
        status.textContent = 'Checking your staff session…';
        try {
            await ready(controller.signal);
            if (active !== controller) return;
            status.textContent = 'Looking up account…';
            const response = await request('/api/dashboard-admin/accounts/lookup', { email: email.value.trim() }, controller.signal);
            if (active !== controller) return;
            if (response.status !== 200) throw Object.assign(new Error('refused'), { status: response.status });
            const value = response.value;
            if (!value.rows.length) {
                status.textContent = value.truncated ? 'The bounded scan hit its 100-record cap before finishing, so this result is incomplete. No matching record was seen.'
                    : 'No account records were found for this email in any customer store.';
                return;
            }
            const table = document.createElement('table');
            table.createCaption().textContent = 'Customer account records (read only)';
            const head = table.createTHead().insertRow();
            [...COLUMNS.map(([, label]) => label), 'Dashboard access', ...(value.rows.some(row => row.selector) ? ['Select'] : [])].forEach(label => {
                const cell = document.createElement('th'); cell.scope = 'col'; cell.textContent = label; head.append(cell);
            });
            const body = table.createTBody();
            value.rows.forEach(row => {
                const tr = body.insertRow();
                COLUMNS.forEach(([key, label]) => { labelled(tr.insertCell(), label).textContent = key === 'status' ? STATUS[row.status] || text(row.status) : text(row[key]); });
                membershipCell(row, labelled(tr.insertCell(), 'Dashboard access'));
                if (row.selector) {
                    const choose = document.createElement('button'); choose.type = 'button'; choose.textContent = 'Select account';
                    choose.addEventListener('click', () => select(row)); labelled(tr.insertCell(), 'Select').append(choose);
                }
            });
            result.append(table);
            status.textContent = (value.truncated ? 'The bounded scan hit its 100-record cap, so other matching records may exist. ' : 'Lookup complete. ')
                + 'Recorded end dates are not enforced. An active record alone does not prove sign-in will succeed.';
        } catch (error) {
            if (active === controller) status.textContent = message(error);
        } finally {
            clearTimeout(timer);
            if (active === controller) { active = null; button.disabled = false; result.setAttribute('aria-busy', 'false'); }
        }
    });

    // Signup list: every customer account, newest first. It loads as soon as
    // the page opens. Each row has Open (the email lookup above, for dashboard
    // access), Give paid access when the paid access card is loaded, and, when
    // the staff wipe is on, Reset and Delete, each behind one confirmation
    // dialog that names the account and the action.
    const listPanel = document.getElementById('accountListPanel');
    if (!listPanel) return;
    const listButton = document.getElementById('accountListLoad');
    const listStatus = document.getElementById('accountListStatus');
    const listResult = document.getElementById('accountListResults');
    const SIGN_IN = { active: 'Active', revoked: 'Revoked', missing: 'No sign-in record', none: 'Not created yet', invalid: 'Record does not match', unavailable: 'Could not be read' };
    const CONFIRM = {
        reset: { title: 'Reset this account?', yes: 'Yes, reset', working: 'Resetting…',
            body: email => `${email}: clears its assessments, evidence and improvement plans in every organisation. Sign-in, email and organisations are kept. This cannot be undone.` },
        delete: { title: 'Delete this account?', yes: 'Yes, delete', working: 'Deleting… keep this page open.',
            body: email => `${email}: removes the account, its organisations and all their data, and its sign-in. This cannot be undone.` }
    };
    const date = value => value ? new Date(value).toLocaleString('en-NZ', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
    const wipe = () => window.nofriesAccountWipe && window.nofriesAccountWipe.available() ? window.nofriesAccountWipe : null;
    // Give paid access: one confirmed step that grants every paid check to the
    // account's own organisation. Offered only when the paid access card is
    // loaded (it supplies the service and its fixed reasons).
    const paid = () => window.nofriesPaidAccess && typeof window.nofriesPaidAccess.grantAll === 'function' ? window.nofriesPaidAccess : null;
    function open(row) {
        email.value = row.email;
        listPanel.blur?.();
        form.requestSubmit();
        panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    let listActive = null, working = false;
    const dialog = document.createElement('dialog'); dialog.className = 'account-confirm';
    dialog.setAttribute('aria-labelledby', 'accountConfirmTitle'); dialog.setAttribute('aria-describedby', 'accountConfirmBody');
    const dialogTitle = Object.assign(document.createElement('h2'), { id: 'accountConfirmTitle' });
    const dialogBody = Object.assign(document.createElement('p'), { id: 'accountConfirmBody' });
    const dialogYes = Object.assign(document.createElement('button'), { type: 'button' });
    const dialogNo = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Cancel' });
    // Every reset or delete records why, as one fixed code (never free text).
    const REASONS = [['test_account', 'Test account'], ['customer_request', 'The customer asked'], ['retention_rule', 'Published retention rule']];
    const dialogReason = Object.assign(document.createElement('select'), { required: true, value: '' });
    // The reasons on offer follow the action: wipe codes, or paid access texts.
    let offered = REASONS;
    function offer(list) {
        offered = list;
        dialogReason.replaceChildren(...[['', 'Choose a reason'], ...list].map(([value, label]) => Object.assign(document.createElement('option'), { value, textContent: label })));
        dialogReason.value = '';
    }
    offer(REASONS);
    const dialogReasonLabel = document.createElement('label');
    dialogReasonLabel.append(Object.assign(document.createElement('span'), { textContent: 'Reason ' }), dialogReason);
    // Several accounts at once also need the action word typed.
    const dialogWord = Object.assign(document.createElement('input'), { type: 'text', maxLength: 6, autocomplete: 'off', spellcheck: false, value: '' });
    const dialogWordLabel = document.createElement('label'); dialogWordLabel.hidden = true;
    const dialogWordText = document.createElement('span'); dialogWordLabel.append(dialogWordText, dialogWord);
    dialog.append(dialogTitle, dialogBody, dialogWordLabel, dialogReasonLabel, dialogYes, dialogNo);
    listPanel.append(dialog);
    let pending = null, requiredWord = '';
    const wordTyped = () => !requiredWord || String(dialogWord.value).trim().toUpperCase() === requiredWord;
    const reasonChosen = () => offered.some(([value]) => value === dialogReason.value);
    const confirmable = () => wordTyped() && reasonChosen();
    const gate = () => { dialogYes.disabled = !confirmable(); };
    dialogWord.addEventListener('input', gate);
    dialogReason.addEventListener('change', gate); dialogReason.addEventListener('input', gate);
    // Every way out of the dialog (Cancel, Escape, Yes) clears the typed word
    // and the reason, so a later confirmation never inherits them.
    function forget() { pending = null; requiredWord = ''; dialogWord.value = ''; dialogWordLabel.hidden = true; if (offered !== REASONS) offer(REASONS); dialogReason.value = ''; dialogYes.disabled = true; }
    function close() { forget(); if (dialog.open) dialog.close(); }
    dialogNo.addEventListener('click', close);
    dialog.addEventListener('cancel', forget);
    dialogYes.addEventListener('click', () => { if (!confirmable()) return; const next = pending, why = dialogReason.value; close(); if (next) next(why); });
    // A delete that stopped partway (for example a sign-in user Microsoft is
    // not yet ready to remove permanently) is tried again after a short wait,
    // up to FINISH_ROUNDS times; the server skips the steps already done.
    const FINISH_ROUNDS = 2, FINISH_WAIT_MS = 15000, LIMITED = 'dashboard_admin_account_lookup_429';
    // Leaving the page (pagehide) ends every pending retry: a page restored from
    // the back-forward cache never resumes a delete without a new confirmation.
    let pageGeneration = 0;
    const pause = ms => { const generation = pageGeneration; return new Promise(resolve => { setTimeout(() => resolve(generation === pageGeneration), ms); }); };
    function ask(action, row, cells) {
        if (working || !wipe()) return;
        forget();
        const words = CONFIRM[action];
        dialogTitle.textContent = words.title; dialogBody.textContent = words.body(row.email); dialogYes.textContent = words.yes;
        dialogYes.className = action === 'delete' ? 'danger' : '';
        pending = why => act(action, row, cells, why);
        dialog.showModal(); dialogNo.focus();
    }
    // The button first reads the organisation, so one that already has every
    // paid check says so on the button and no confirmation is asked for.
    async function askPaid(row, cells) {
        let service = paid();
        if (working || !service || !row.selector) return;
        if (typeof service.check === 'function') {
            working = true; setRowButtons(true); cells.status.textContent = 'Checking paid access…';
            let found;
            try { found = await service.check({ email: row.email, selector: row.selector, name: row.organisations?.[0]?.name || null }); }
            finally { working = false; setRowButtons(false); }
            cells.status.textContent = found?.text || '';
            if (found?.state === 'all' && cells.paid) {
                cells.paid.dataset.given = 'true'; cells.paid.textContent = 'Has all paid checks'; cells.paid.disabled = true;
            }
            if (['all', 'not_member', 'no_plan', 'busy'].includes(found?.state)) return;
            service = paid();
            if (working || !service) return;
        }
        forget(); offer(Object.entries(service.reasons));
        const org = row.organisations?.[0]?.name || row.selector.organisationId;
        dialogTitle.textContent = 'Give ' + org + ' all paid checks?';
        dialogBody.textContent = `${org} (organisation ${row.selector.organisationId}), account ${row.email}: grants NIST CSF 2.0, ISO 27001 and Health Level 2.` +
            (row.accountType === 'consultant' ? ' This is the consultant\'s own practice, not a client company.' : '') +
            ' It is recorded under your staff sign-in. Revoke it in Paid assessment access.';
        dialogYes.textContent = 'Yes, give paid access'; dialogYes.className = '';
        pending = why => actPaid(row, cells, why);
        dialog.showModal(); dialogNo.focus();
    }
    async function actPaid(row, cells, why) {
        const service = paid();
        if (working || !service) return;
        working = true; setRowButtons(true); cells.status.textContent = 'Giving paid access…';
        try {
            const result = await service.grantAll({ email: row.email, selector: row.selector, name: row.organisations?.[0]?.name || null }, why);
            cells.status.textContent = result.text;
            // Granted now, or found to have every paid check already: either way the
            // button stops offering a grant that would change nothing.
            if ((result.done || result.already) && cells.paid) {
                cells.paid.dataset.given = 'true'; cells.paid.textContent = result.done ? 'Paid access given' : 'Has all paid checks';
            }
        } finally { working = false; setRowButtons(false); }
    }
    async function act(action, row, cells, why) {
        const service = wipe();
        if (working || !service) return;
        working = true; setRowButtons(true); cells.status.textContent = CONFIRM[action].working;
        try {
            let result = await service.perform(action, row.email, row.provider, why);
            for (let round = 0; round < FINISH_ROUNDS && result.outcome === 'partial' && wipe(); round++) {
                cells.status.textContent = result.text + ' Trying again in 15 seconds…';
                if (!await pause(FINISH_WAIT_MS) || !wipe()) return;
                result = await service.perform(action, row.email, row.provider, why, true);
            }
            cells.status.textContent = result.text;
            if (result.done && action === 'delete') {
                cells.row.classList.add('account-deleted'); cells.buttons.forEach(button => { button.hidden = true; button.dataset.gone = 'true'; });
                // A deleted row can no longer be ticked or swept up by "Select all shown".
                const entry = entries.find(item => item.cells === cells); if (entry) { entry.gone = true; entry.box.checked = false; }
            }
        } finally { working = false; setRowButtons(false); }
    }
    function setRowButtons(disabled) {
        listResult.querySelectorAll('[data-wipe]').forEach(button => { button.disabled = disabled; });
        listResult.querySelectorAll('[data-paid]').forEach(button => { button.disabled = disabled || button.dataset.given === 'true'; });
        refresh();
    }
    function showPaid() { const on = Boolean(paid()); listResult.querySelectorAll('[data-paid]').forEach(button => { if (!button.dataset.gone) button.hidden = !on; }); }
    window.addEventListener('nofries-paid-access', showPaid);
    function showWipe() { const on = Boolean(wipe()); listResult.querySelectorAll('[data-wipe]').forEach(button => { if (!button.dataset.gone) button.hidden = !on; }); refresh(); }
    window.addEventListener('nofries-account-wipe', () => { if (!wipe()) close(); showWipe(); });

    // Several accounts at once: tick rows (or filter, then "Select all shown")
    // and reset or delete them behind one typed confirmation. Each account still
    // goes through the same approve-then-apply request as its row buttons, one
    // at a time, and the run stops at the first account that does not complete.
    const bulk = document.getElementById('accountListBulk');
    const bulkFilter = document.getElementById('accountListFilter'), bulkAll = document.getElementById('accountListSelectAll');
    const bulkCount = document.getElementById('accountListSelected'), bulkStop = document.getElementById('accountListBulkStop');
    const bulkButtons = { reset: document.getElementById('accountListBulkReset'), delete: document.getElementById('accountListBulkDelete') };
    const BULK = { reset: { word: 'RESET', verb: 'Reset', doing: 'Resetting', past: 'Reset',
        effect: 'Clears their assessments, evidence and improvement plans. Sign-in, email and organisations are kept.' },
    delete: { word: 'DELETE', verb: 'Delete', doing: 'Deleting', past: 'Deleted',
        effect: 'Removes each account, its organisations and all their data, and its sign-in.' } };
    // One run handles at most this many accounts (each is two wipe calls, inside
    // the server's separate 60-a-minute wipe budget).
    const BULK_MAX = 25, OVER_CAP = `Select up to ${BULK_MAX} accounts at a time.`;
    let entries = [], stopRequested = false;
    const plural = n => `${n} account${n === 1 ? '' : 's'}`;
    const chosen = () => entries.filter(entry => entry.box.checked && !entry.gone && !entry.tr.hidden);
    function refresh() {
        if (!bulk) return;
        const on = Boolean(wipe()) && entries.length > 0, picked = chosen().length;
        bulk.hidden = !on;
        bulkCount.textContent = picked > BULK_MAX ? `${picked} selected. ${OVER_CAP}` : picked ? `${picked} selected` : '';
        Object.values(bulkButtons).forEach(button => { button.disabled = working || !picked || picked > BULK_MAX; });
        entries.forEach(entry => { entry.box.disabled = working || entry.gone; });
        bulkAll.disabled = working; bulkFilter.disabled = working;
    }
    function applyFilter() {
        const needle = String(bulkFilter.value || '').trim().toLowerCase();
        entries.forEach(entry => { entry.tr.hidden = Boolean(needle) && !entry.search.includes(needle); });
        bulkAll.checked = false; refresh();
    }
    function askBulk(action) {
        const list = chosen(), words = BULK[action];
        if (working || !wipe() || !list.length || list.length > BULK_MAX) return;
        forget();
        const names = list.slice(0, 5).map(entry => entry.row.email).join(', ') + (list.length > 5 ? ` and ${list.length - 5} more` : '');
        dialogTitle.textContent = `${words.verb} ${plural(list.length)}?`;
        dialogBody.textContent = `${names}. ${words.effect} This cannot be undone.`;
        dialogWordText.textContent = `Type ${words.word} to confirm `; dialogWord.value = ''; dialogWordLabel.hidden = false;
        requiredWord = words.word; gate();
        dialogYes.textContent = `Yes, ${action} ${plural(list.length)}`; dialogYes.className = action === 'delete' ? 'danger' : '';
        pending = why => runBulk(action, list, why);
        dialog.showModal(); dialogWord.focus?.();
    }
    // A run goes through every selected account; one that does not complete is
    // left ticked with its reason in its row, and the run carries on. Only the
    // request limit stops it early (every later account would be refused too).
    async function runBulk(action, list, why) {
        const service = wipe(), words = BULK[action];
        if (working || !service) return;
        if (list.length > BULK_MAX) { listStatus.textContent = `${OVER_CAP} Nothing was changed.`; return; }
        working = true; stopRequested = false; setRowButtons(true); bulkStop.hidden = false;
        const results = new Map();
        let limited = false;
        async function attempt(entry, finish = false) {
            entry.cells.status.textContent = CONFIRM[action].working;
            const result = await service.perform(action, entry.row.email, entry.row.provider, why, ...(finish ? [true] : []));
            entry.cells.status.textContent = result.text; results.set(entry, result);
            if (result.code === LIMITED) limited = true;
            if (result.done) {
                entry.box.checked = false;
                if (action === 'delete') {
                    entry.gone = true; entry.tr.classList.add('account-deleted');
                    entry.cells.buttons.forEach(button => { button.hidden = true; button.dataset.gone = 'true'; });
                }
            }
        }
        const going = () => !stopRequested && !limited && Boolean(wipe());
        try {
            for (const [index, entry] of list.entries()) {
                if (!going()) break;
                listStatus.textContent = `${words.doing} ${index + 1} of ${list.length}… keep this page open.`;
                await attempt(entry);
            }
            for (let round = 0; round < FINISH_ROUNDS; round++) {
                const partial = list.filter(entry => results.get(entry)?.outcome === 'partial');
                if (!partial.length || !going()) break;
                listStatus.textContent = `Finishing ${plural(partial.length)} that stopped partway… keep this page open.`;
                if (!await pause(FINISH_WAIT_MS)) return;
                for (const entry of partial) { if (!going()) break; await attempt(entry, true); }
            }
        } finally {
            const completed = list.filter(entry => results.get(entry)?.done).length;
            const failed = list.filter(entry => results.has(entry) && !results.get(entry).done);
            const skipped = list.length - completed - failed.length;
            listStatus.textContent = `${words.past} ${completed} of ${plural(list.length)}.` +
                (failed.length ? ` ${plural(failed.length)} not done: ${failed.slice(0, 3).map(entry => entry.row.email).join(', ')}` +
                    `${failed.length > 3 ? ` and ${failed.length - 3} more` : ''}. See each row for the reason.` : '') +
                (skipped ? (limited ? ` Paused at the request limit: ${plural(skipped)} not started. Wait a minute, then run the rest.`
                    : ` Stopped: ${plural(skipped)} not started.`) : '');
            working = false; bulkStop.hidden = true; bulkAll.checked = false; setRowButtons(false);
        }
    }
    if (bulk) {
        bulkFilter.addEventListener('input', applyFilter);
        // "Select shown" ticks the first 25 shown accounts (one run's limit); unticking clears them all.
        bulkAll.addEventListener('change', () => {
            let room = BULK_MAX;
            entries.forEach(entry => {
                if (entry.gone || entry.tr.hidden) return;
                entry.box.checked = bulkAll.checked && room > 0; if (entry.box.checked) room--;
            });
            refresh();
        });
        bulkStop.addEventListener('click', () => { stopRequested = true; bulkStop.hidden = true; });
        Object.keys(bulkButtons).forEach(action => bulkButtons[action].addEventListener('click', () => askBulk(action)));
    }
    function listReset() {
        pageGeneration++;
        entries = []; if (bulk) { bulkFilter.value = ''; bulkAll.checked = false; }
        refresh();
        listActive?.abort(); listActive = null; close(); listResult.replaceChildren(); listStatus.textContent = '';
        listButton.disabled = false; listResult.setAttribute('aria-busy', 'false');
    }
    listPanel.hidden = false;
    window.addEventListener('pagehide', listReset);
    window.addEventListener('pageshow', event => { if (event?.persisted) { listReset(); load(); } });
    async function load() {
        if (working) return;
        listReset();
        const controller = new AbortController(); listActive = controller;
        const timer = setTimeout(() => controller.abort(), 30000);
        listButton.disabled = true; listResult.setAttribute('aria-busy', 'true');
        listStatus.textContent = 'Checking your staff session…';
        try {
            await ready(controller.signal);
            if (listActive !== controller) return;
            listStatus.textContent = 'Loading accounts…';
            const response = await request('/api/dashboard-admin/accounts/lookup', {}, controller.signal);
            // A pagehide or newer load abandons this response unrendered.
            if (listActive !== controller) return;
            if (response.status !== 200) throw Object.assign(new Error('refused'), { status: response.status });
            const value = response.value;
            if (!value.rows.length) { stats([], false); listStatus.textContent = 'No accounts found.'; return; }
            const table = document.createElement('table');
            table.createCaption().textContent = 'Customer accounts, newest first';
            const head = table.createTHead().insertRow();
            LIST_COLUMNS.forEach(label => {
                const cell = document.createElement('th'); cell.scope = 'col'; cell.textContent = label; head.append(cell);
            });
            const body = table.createTBody();
            value.rows.forEach(row => {
                const tr = body.insertRow();
                if (!row.readable) { const cell = tr.insertCell(); cell.colSpan = LIST_COLUMNS.length; cell.textContent = 'An account record could not be read.'; return; }
                let column = 0;
                const cell = () => labelled(tr.insertCell(), LIST_COLUMNS[column++]);
                const box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: false });
                box.setAttribute('aria-label', `Select ${row.email}`);
                box.addEventListener('change', refresh);
                Object.assign(cell(), { className: 'account-select' }).append(box);
                Object.assign(cell(), { className: 'account-email', textContent: row.email });
                cell().textContent = row.accountType === 'consultant' ? 'Consultant' : 'Company';
                Object.assign(cell(), { className: 'account-date', textContent: date(row.createdAt) });
                Object.assign(cell(), { className: 'account-signup', textContent: row.signup === 'activated' ? `Activated ${date(row.activatedAt)}` : 'Unfinished' });
                cell().textContent = SIGN_IN[row.signIn] || text(row.signIn);
                const orgs = cell();
                const list = document.createElement('ul');
                row.organisations.forEach(org => list.append(Object.assign(document.createElement('li'),
                    { textContent: org.kind === 'client' ? `${org.name} (client)` : org.name })));
                orgs.append(list);
                if (!row.organisationsComplete) orgs.append(Object.assign(document.createElement('p'), { textContent: 'Client list could not be read in full.' }));
                Object.assign(cell(), { className: 'account-plan', textContent: text(row.plan) });
                // The cell stays a table cell; the flex layout lives on a wrapper inside it.
                const actionsCell = cell(); actionsCell.className = 'account-actions-cell';
                const actions = document.createElement('div'); actions.className = 'account-actions'; actionsCell.append(actions);
                const openButton = document.createElement('button'); openButton.type = 'button'; openButton.textContent = 'Open';
                openButton.setAttribute('aria-label', `Open ${row.email}`);
                openButton.addEventListener('click', () => open(row));
                const rowStatus = document.createElement('p'); rowStatus.setAttribute('role', 'status'); rowStatus.setAttribute('aria-live', 'polite');
                const cells = { row: tr, status: rowStatus, buttons: [] };
                actions.append(openButton);
                if (row.selector && row.signup === 'activated') {
                    const give = document.createElement('button'); give.type = 'button'; give.dataset.paid = 'grant';
                    give.textContent = 'Give paid access'; give.setAttribute('aria-label', `Give paid access to ${row.email}`);
                    give.hidden = !paid(); give.addEventListener('click', () => askPaid(row, cells));
                    cells.paid = give; cells.buttons.push(give); actions.append(give);
                }
                ['reset', 'delete'].forEach(action => {
                    const button = document.createElement('button'); button.type = 'button'; button.dataset.wipe = action;
                    button.textContent = action === 'reset' ? 'Reset' : 'Delete'; if (action === 'delete') button.className = 'danger';
                    button.setAttribute('aria-label', `${button.textContent} ${row.email}`);
                    button.hidden = !wipe();
                    button.addEventListener('click', () => ask(action, row, cells));
                    cells.buttons.push(button); actions.append(button);
                });
                actions.append(rowStatus);
                entries.push({ row, tr, box, cells, gone: false,
                    search: [row.email, ...row.organisations.map(org => org.name)].join(' ').toLowerCase() });
            });
            refresh();
            listResult.append(table);
            stats(value.rows, value.truncated);
            listStatus.textContent = `${value.rows.length} account${value.rows.length === 1 ? '' : 's'}` +
                (value.truncated ? ', capped at 200. Older accounts are not shown.' : '.');
        } catch (error) {
            if (listActive !== controller) return;
            listStatus.textContent = error.name === 'AbortError' ? 'Loading accounts timed out. Try again.' :
                error.status === 429 ? 'Too many requests. Try again in a minute.' :
                [401, 403].includes(error.status) ? 'Staff admin access is required. Sign in again.' : 'The account list is unavailable.';
        } finally {
            clearTimeout(timer);
            if (listActive === controller) { listActive = null; listButton.disabled = false; listResult.setAttribute('aria-busy', 'false'); }
        }
    }
    // The overview tiles at the top of /operator: counts from the list just loaded.
    function stats(rows, truncated) {
        const readable = rows.filter(row => row.readable);
        const counts = { total: readable.length, company: readable.filter(row => row.accountType !== 'consultant').length,
            consultant: readable.filter(row => row.accountType === 'consultant').length,
            activated: readable.filter(row => row.signup === 'activated').length,
            unfinished: readable.filter(row => row.signup !== 'activated').length };
        Object.keys(counts).forEach(key => {
            const node = document.getElementById('adminStat-' + key);
            if (node) node.textContent = String(counts[key]) + (truncated && key === 'total' ? '+' : '');
        });
    }
    listButton.addEventListener('click', load);
    // Open the list straight away, after the page has rendered.
    setTimeout(load, 0);
}());
