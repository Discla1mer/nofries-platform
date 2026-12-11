(function () {
    'use strict';
    const panel = document.getElementById('frameworkAccessPanel'), form = document.getElementById('frameworkAccessForm');
    if (!panel || !form || !document.getElementById('frameworkAccessWorkspace') || document.body.dataset.page !== 'operator') return;
    const apply = document.getElementById('frameworkAccessApply'), target = document.getElementById('frameworkAccessTarget');
    const status = document.getElementById('frameworkAccessStatus');
    const profiles = { plan: ['nf-paid-assessment-plan', '1'], nist: ['nf-nist-csf-2-0-core', '2026-09-08.1'], iso: ['nf-iso-27001-2022-readiness', '2026-11-19.1'] };
    let selection, approval, controller, expiry, generation = 0;
    // Named refusals from the server; anything else keeps the general message.
    const REFUSALS = Object.freeze({
        dashboard_admin_framework_already_granted: 'Nothing to change: this organisation already has that access.',
        dashboard_admin_framework_not_granted: 'Nothing to change: this organisation does not have that access.',
        dashboard_admin_framework_no_plan: 'This organisation has no active dashboard plan yet, so paid access cannot be granted.',
        dashboard_admin_access_denied: 'Request refused. Check that the typed email matches the selected account and that the account is active.'
    });
    const picker = document.getElementById('frameworkAccessWorkspace'), pickerLabel = document.getElementById('frameworkAccessWorkspaceLabel');
    const PLANS = ['dashboard_score', 'dashboard_govern'];
    let account = null, workspaces = [], reading = null;
    function clear() { approval = null; apply.disabled = true; clearTimeout(expiry); }
    function show(text, ready) { target.textContent = text; form.hidden = !ready; }
    // The card targets one workspace of the selected account: its own
    // organisation or, for a consultant, a client workspace. Each choice is
    // read first, so the form only opens for an active membership on a plan.
    async function choose() {
        generation++; controller?.abort(); controller = null; reading?.abort(); reading = null;
        clear(); form.reset(); status.textContent = ''; selection = null;
        const workspace = workspaces[Number(picker.value)];
        if (!account || !workspace) { show('Choose Show dashboard access for the intended organisation.', false); return; }
        const label = (workspace.name || workspace.selector.organisationId) + (workspace.kind === 'client' ? ' (client workspace)' : '');
        show('Reading ' + label + '…', false);
        const cycle = generation, active = new AbortController(); reading = active;
        const timer = setTimeout(() => active.abort(), 12000);
        try {
            const response = await fetch('/api/dashboard-admin/lookup', { method: 'POST', credentials: 'same-origin', cache: 'no-store',
                redirect: 'error', signal: active.signal, headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify(workspace.selector) });
            const value = response.ok ? (await response.json()).result : null;
            if (generation !== cycle) return;
            if (!value || !['found', 'not_found'].includes(value.status)) throw new Error();
            const member = value.status === 'found' && value.memberships.some(m => m.status === 'active');
            const plan = member && value.entitlements.some(e => PLANS.includes(e.code) && e.status === 'active' && Date.parse(e.validFrom) <= Date.now());
            if (!member) { show(account.email + ' is not an active member of ' + label + ', so paid access cannot be changed there.', false); return; }
            if (!plan) { show(label + ' has no active dashboard plan yet, so paid access cannot be granted there.', false); return; }
            selection = { email: account.email, selector: workspace.selector, membershipRevision: value.revisions.membership, label };
            show('Organisation: ' + label + ' (' + workspace.selector.organisationId + '). Account: ' + account.email, true);
        } catch (_) {
            if (generation === cycle) show('Could not read ' + label + '. Choose it again to retry.', false);
        } finally {
            clearTimeout(timer);
            if (reading === active) reading = null;
        }
    }
    function select() {
        const row = window.nofriesAccountSelection?.selector ? window.nofriesAccountSelection : null;
        // A repeat event for the same account (re-selected, or its access re-read)
        // keeps the chosen workspace but reads it again, so a failed read can be
        // retried and the membership revision stays current.
        if (row && row === account) { choose(); return; }
        account = row;
        workspaces = !row ? [] : Array.isArray(row.workspaces) && row.workspaces.length ? row.workspaces
            : [{ name: row.organisation, kind: 'own', selector: row.selector }];
        picker.replaceChildren(...workspaces.map((workspace, index) => Object.assign(document.createElement('option'), {
            value: String(index), textContent: (workspace.name || workspace.selector.organisationId) + (workspace.kind === 'client' ? ' (client)' : ' (own)') })));
        picker.value = '0'; pickerLabel.hidden = workspaces.length < 2;
        choose();
    }
    function enable(enabled) {
        for (const field of form.elements) field.disabled = !enabled;
        apply.disabled = !enabled || !approval;
    }
    async function run(execute) {
        if (controller || reading || !selection || !form.reportValidity()) return;
        const prior = approval, cycle = generation, [profileId, version] = profiles[form.elements.profile.value];
        if (execute && (!prior || Date.parse(prior.approvalExpiresAt) <= Date.now())) { clear(); return; }
        const tuple = { moduleId: 'cyber_security', profileId, version };
        const input = { selector: selection.selector, expectedMembershipRevision: selection.membershipRevision,
            tuple, action: form.elements.action.value, confirmationEmail: form.elements.email.value,
            reason: form.elements.reason.value.trim(), step: execute ? 'apply' : 'approve', ...(execute ? { operationId: prior.operationId } : {}) };
        clear(); enable(false);
        const active = new AbortController(); controller = active;
        const timeout = setTimeout(() => active.abort(), 20000);
        try {
            status.textContent = execute ? 'Applying change…' : 'Recording approval…';
            const response = await fetch('/api/dashboard-admin/lookup', { method: 'POST', credentials: 'same-origin',
                cache: 'no-store', redirect: 'error', signal: active.signal, headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify({ frameworkAccess: input }) });
            const result = await response.json();
            if (generation !== cycle) return;
            if (!response.ok) throw new Error([400, 403, 409].includes(response.status) ? REFUSALS[result?.code] || 'refused' : 'unconfirmed');
            if (execute) {
                if (result.outcome !== 'succeeded' || result.operationId !== prior.operationId) throw new Error();
                status.textContent = 'Recorded ' + input.action + ' for ' + profileId + ' ' + version + ' in ' + selection.label + '.';
            } else {
                if (!result.operationId || result.action !== input.action || result.tuple?.profileId !== profileId ||
                    result.tuple?.version !== version || !(Date.parse(result.approvalExpiresAt) > Date.now())) throw new Error();
                approval = result; expiry = setTimeout(clear, Date.parse(result.approvalExpiresAt) - Date.now());
                status.textContent = 'Approval recorded. ' + (input.action === 'grant' ? 'Grant ' : 'Revoke ') +
                    profileId + ' ' + version + ' for ' + selection.label + '. Apply within 15 minutes.';
            }
        } catch (error) {
            if (generation === cycle) status.textContent = Object.values(REFUSALS).includes(error.message) ? error.message
                : error.message === 'refused' ? 'Request refused. Check the organisation, email and current access.'
                : 'Outcome unconfirmed. Check the staff record before retrying.';
        } finally {
            clearTimeout(timeout);
            if (generation === cycle) { controller = null; enable(true); }
        }
    }
    // One step from the customer list: read the organisation, then approve and
    // apply the paid assessment plan (NIST CSF 2.0 and ISO 27001, which together
    // bring Health Level 2). The server checks and records it exactly as it does
    // this card's two buttons: the same approval, attempt and outcome records,
    // bound to this staff session. The reason is one of these fixed texts.
    const QUICK_REASONS = Object.freeze({ customer_paid: 'Customer paid for all paid checks (NZ$9.90 a month)',
        test_organisation: 'Test organisation', complimentary: 'Complimentary access agreed by No Fries' });
    let granting = false;
    async function post(body, signal) {
        const response = await fetch('/api/dashboard-admin/lookup', { method: 'POST', credentials: 'same-origin', cache: 'no-store',
            redirect: 'error', signal, headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
        let value = null;
        try { value = await response.json(); } catch (_) { /* treated as an unreadable reply below */ }
        return { status: response.status, ok: response.ok, value };
    }
    function refusal(reply, label) {
        const code = reply.value?.code;
        if (code === 'dashboard_admin_framework_already_granted') return label + ' already has all paid checks. Nothing was changed.';
        if (code === 'dashboard_admin_access_denied') return 'Request refused. Refresh the list and try again; this account\'s sign-in record or membership may have changed. Nothing was changed.';
        return (REFUSALS[code] || 'Request refused. Check the organisation and its current access.') + ' Nothing was changed.';
    }
    // One staff read of the account's own organisation, before any approval.
    // Says what a grant of every paid check would meet, in staff words.
    function readState(target, value) {
        const label = target.name || target.selector.organisationId;
        if (!value || !['found', 'not_found'].includes(value.status)) return null;
        if (value.status !== 'found' || !value.memberships.some(m => m.status === 'active'))
            return { state: 'not_member', text: target.email + ' is not an active member of ' + label + ', so paid access cannot be given there. Nothing was changed.' };
        if (!value.entitlements.some(e => PLANS.includes(e.code) && e.status === 'active' && Date.parse(e.validFrom) <= Date.now()) ||
            value.paidChecks === 'no_plan')
            return { state: 'no_plan', text: label + ' has no active dashboard plan yet, so paid access cannot be given. Nothing was changed.' };
        if (value.paidChecks === 'all') return { state: 'all', text: label + ' already has all paid checks. Nothing was changed.' };
        return { state: value.paidChecks === 'not_all' ? 'not_all' : 'unknown', text: '' };
    }
    async function check(target) {
        if (!target?.selector || typeof target.email !== 'string') return { state: 'unknown', text: '' };
        if (granting) return { state: 'busy', text: 'Another paid access change is still running. Nothing was changed.' };
        granting = true;
        const active = new AbortController(), timer = setTimeout(() => active.abort(), 45000);
        try {
            const read = await post(target.selector, active.signal);
            return readState(target, read.ok ? read.value?.result : null) || { state: 'unknown', text: '' };
        } catch (_) { return { state: 'unknown', text: '' }; }
        finally { clearTimeout(timer); granting = false; }
    }
    async function grantAll(target, why) {
        const reason = Object.hasOwn(QUICK_REASONS, String(why)) ? QUICK_REASONS[why] : null;
        if (!reason || !target?.selector || typeof target.email !== 'string') return { done: false, text: 'Choose a reason. Nothing was changed.' };
        if (granting) return { done: false, text: 'Another paid access change is still running. Nothing was changed.' };
        const label = target.name || target.selector.organisationId;
        granting = true;
        const active = new AbortController(), timer = setTimeout(() => active.abort(), 45000);
        let approved = false;
        try {
            const read = await post(target.selector, active.signal);
            const value = read.ok ? read.value?.result : null;
            const found = readState(target, value);
            if (!found) throw new Error();
            if (found.state === 'all') return { done: false, already: true, text: found.text };
            if (['not_member', 'no_plan'].includes(found.state)) return { done: false, text: found.text };
            const [profileId, version] = profiles.plan;
            const base = { selector: target.selector, expectedMembershipRevision: value.revisions.membership,
                tuple: { moduleId: 'cyber_security', profileId, version }, action: 'grant', confirmationEmail: target.email, reason };
            const approval = await post({ frameworkAccess: { ...base, step: 'approve' } }, active.signal);
            if ([400, 403, 409].includes(approval.status)) return { done: false, text: refusal(approval, label),
                ...(approval.value?.code === 'dashboard_admin_framework_already_granted' ? { already: true } : {}) };
            const granted = approval.value;
            if (!approval.ok || !granted?.operationId || granted.action !== 'grant' || granted.tuple?.profileId !== profileId ||
                granted.tuple?.version !== version || !(Date.parse(granted.approvalExpiresAt) > Date.now())) throw new Error();
            approved = true;
            const applied = await post({ frameworkAccess: { ...base, step: 'apply', operationId: granted.operationId } }, active.signal);
            if ([400, 403, 409].includes(applied.status)) return { done: false, text: refusal(applied, label) };
            if (!applied.ok || applied.value?.outcome !== 'succeeded' || applied.value.operationId !== granted.operationId) throw new Error();
            return { done: true, text: 'Paid access given to ' + label + ': NIST CSF 2.0, ISO 27001 and Health Level 2.' };
        } catch (_) {
            return { done: false, text: approved ? 'Outcome unconfirmed. Check the staff record before retrying.'
                : 'Paid access could not be given just now. Nothing was changed; try again.' };
        } finally { clearTimeout(timer); granting = false; }
    }
    window.nofriesPaidAccess = Object.freeze({ reasons: QUICK_REASONS, check, grantAll });
    if (typeof window.dispatchEvent === 'function' && typeof Event === 'function') window.dispatchEvent(new Event('nofries-paid-access'));
    picker.addEventListener('change', () => { choose(); enable(true); });
    form.addEventListener('input', clear);
    form.addEventListener('submit', event => { event.preventDefault(); run(false); });
    apply.addEventListener('click', () => run(true));
    window.addEventListener('nofries-account-selection', () => { select(); enable(true); });
    window.addEventListener('pagehide', () => { window.nofriesAccountSelection = null; account = null; select(); panel.hidden = true; });
    window.addEventListener('pageshow', event => { if (event.persisted) window.location.reload(); });
    select(); panel.hidden = false;
}());
