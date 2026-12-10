(function () {
    'use strict';
    // #1397: add a colleague to the selected company, or cancel an unused invitation.
    const panel = document.getElementById('colleaguePanel'), form = document.getElementById('colleagueForm');
    if (!panel || !form || document.body.dataset.page !== 'operator') return;
    const apply = document.getElementById('colleagueApply'), target = document.getElementById('colleagueTarget');
    const status = document.getElementById('colleagueStatus');
    const picker = document.getElementById('colleagueWorkspace'), pickerLabel = document.getElementById('colleagueWorkspaceLabel');
    let selection, approval, controller, expiry, generation = 0, account = null, workspaces = [], reading = null;
    function clear() { approval = null; apply.disabled = true; clearTimeout(expiry); }
    function show(text, ready) { target.textContent = text; form.hidden = !ready; }
    // The panel targets one company of the selected account: its own, or for a consultant
    // one of its client companies (as Paid assessment access). A client company is read
    // first, so the form only opens for this account's active membership there.
    async function choose() {
        generation++; controller?.abort(); controller = null; reading?.abort(); reading = null;
        clear(); form.reset(); status.textContent = ''; selection = null;
        const workspace = workspaces[Number(picker ? picker.value : 0)];
        if (!account || !workspace) { show('Choose Show dashboard access for the intended company.', false); return; }
        const name = workspace.name || workspace.selector.organisationId, client = workspace.kind === 'client';
        const ready = revision => {
            selection = { email: account.email, selector: workspace.selector, membershipRevision: revision };
            show('Company: ' + name + (client ? ' (client company)' : '') + ' (' + workspace.selector.organisationId + '). Account: ' + account.email, true);
        };
        const local = !client && workspace.selector.tenantId === account.selector.tenantId && workspace.selector.organisationId === account.selector.organisationId;
        if (local) {
            if (Number.isSafeInteger(account.membershipRevision) && account.memberships?.some(m => m.status === 'active')) ready(account.membershipRevision);
            else show(account.email + ' is not an active member of ' + name + ', so colleagues cannot be changed there.', false);
            return;
        }
        show('Reading ' + name + '…', false);
        const cycle = generation, active = new AbortController(); reading = active;
        const timer = setTimeout(() => active.abort(), 12000);
        try {
            const response = await fetch('/api/dashboard-admin/lookup', { method: 'POST', credentials: 'same-origin', cache: 'no-store',
                redirect: 'error', signal: active.signal, headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify(workspace.selector) });
            const value = response.ok ? (await response.json()).result : null;
            if (generation !== cycle) return;
            if (!value || !['found', 'not_found'].includes(value.status)) throw new Error();
            if (value.status === 'found' && value.memberships.some(m => m.status === 'active') && Number.isSafeInteger(value.revisions?.membership)) ready(value.revisions.membership);
            else show(account.email + ' is not an active member of ' + name + ', so colleagues cannot be changed there.', false);
        } catch (_) {
            if (generation === cycle) show('Could not read ' + name + '. Choose it again to retry.', false);
        } finally {
            clearTimeout(timer);
            if (reading === active) reading = null;
        }
    }
    function select() {
        const row = window.nofriesAccountSelection?.selector ? window.nofriesAccountSelection : null;
        // The same account again (re-selected or re-read) keeps the chosen company and reads it again.
        if (row && row === account) { choose(); return; }
        account = row;
        workspaces = !row ? [] : Array.isArray(row.workspaces) && row.workspaces.length ? row.workspaces
            : [{ name: row.organisation, kind: 'own', selector: row.selector }];
        if (picker) {
            picker.replaceChildren(...workspaces.map((workspace, index) => Object.assign(document.createElement('option'), {
                value: String(index), textContent: (workspace.name || workspace.selector.organisationId) + (workspace.kind === 'client' ? ' (client)' : ' (own)') })));
            picker.value = '0';
        }
        if (pickerLabel) pickerLabel.hidden = workspaces.length < 2;
        choose();
    }
    function enable(enabled) {
        for (const field of form.elements) field.disabled = !enabled;
        apply.disabled = !enabled || !approval;
    }
    function syncRole() { form.elements.role.required = form.elements.action.value === 'add'; }
    async function run(execute) {
        syncRole();
        if (controller || reading || !selection || !form.reportValidity()) return;
        const prior = approval, cycle = generation, action = form.elements.action.value;
        if (execute && (!prior || Date.parse(prior.approvalExpiresAt) <= Date.now())) { clear(); return; }
        const input = { selector: selection.selector, expectedMembershipRevision: selection.membershipRevision, action,
            colleagueEmail: form.elements.colleagueEmail.value.trim(), ...(action === 'add' ? { role: form.elements.role.value } : {}),
            reasonCode: form.elements.reasonCode.value, confirmationEmail: form.elements.email.value,
            step: execute ? 'apply' : 'approve', ...(execute ? { operationId: prior.operationId } : {}) };
        clear(); enable(false);
        const active = new AbortController(); controller = active;
        const timeout = setTimeout(() => active.abort(), 30000);
        try {
            status.textContent = execute ? 'Applying change…' : 'Checking the company and recording approval…';
            const response = await fetch('/api/dashboard-admin/lookup', { method: 'POST', credentials: 'same-origin',
                cache: 'no-store', redirect: 'error', signal: active.signal, headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify({ colleagueInvitation: input }) });
            const result = await response.json();
            if (generation !== cycle) return;
            if (!response.ok) throw new Error([400, 403, 409].includes(response.status) ? 'refused' : response.status === 503 ? 'unavailable' : 'unconfirmed');
            if (execute) {
                if (result.outcome !== 'succeeded' || result.operationId !== prior.operationId) throw new Error();
                status.textContent = action === 'add'
                    ? 'Colleague added. Ask them to sign up or sign in at nofries.nz with ' + input.colleagueEmail + ' before ' +
                        new Date(result.expiresAt).toLocaleDateString('en-NZ', { day: 'numeric', month: 'long', year: 'numeric' }) + '.'
                    : action === 'remove' ? 'Colleague removed. They can no longer open this company.' : 'Invitation cancelled.';
            } else {
                if (!result.operationId || result.action !== action || !(Date.parse(result.approvalExpiresAt) > Date.now())) throw new Error();
                approval = result; expiry = setTimeout(clear, Date.parse(result.approvalExpiresAt) - Date.now());
                const live = Number.isSafeInteger(result.witness?.live) ? result.witness.live : 0;
                status.textContent = 'Approval recorded. ' + (action === 'add'
                    ? 'Add ' + input.colleagueEmail + ' as ' + (input.role === 'viewer' ? 'a viewer' : 'an editor') + ' (' + live + ' of 9 places used).'
                    : action === 'remove' ? 'Remove ' + input.colleagueEmail + ' from this company.'
                        : 'Cancel the unused invitation for ' + input.colleagueEmail + '.') + ' Apply within 15 minutes.';
            }
        } catch (error) {
            if (generation === cycle) status.textContent = error.message === 'refused'
                ? 'Request refused. Check the company email, whether this colleague is already added or has joined, and that the company has a free place.'
                : error.message === 'unavailable' ? 'Not available yet. The colleague tool still needs its database permission.'
                    : 'Outcome unconfirmed. Check the staff record before retrying.';
        } finally {
            clearTimeout(timeout);
            if (generation === cycle) { controller = null; enable(true); }
        }
    }
    if (picker) picker.addEventListener('change', () => { choose(); enable(true); });
    form.addEventListener('input', () => { clear(); syncRole(); });
    form.addEventListener('submit', event => { event.preventDefault(); run(false); });
    apply.addEventListener('click', () => run(true));
    window.addEventListener('nofries-account-selection', () => { select(); enable(true); });
    window.addEventListener('pagehide', () => { window.nofriesAccountSelection = null; account = null; select(); panel.hidden = true; });
    select(); panel.hidden = false;
}());
