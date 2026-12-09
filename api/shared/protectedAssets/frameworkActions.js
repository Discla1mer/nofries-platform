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
    picker.addEventListener('change', () => { choose(); enable(true); });
    form.addEventListener('input', clear);
    form.addEventListener('submit', event => { event.preventDefault(); run(false); });
    apply.addEventListener('click', () => run(true));
    window.addEventListener('nofries-account-selection', () => { select(); enable(true); });
    window.addEventListener('pagehide', () => { window.nofriesAccountSelection = null; account = null; select(); panel.hidden = true; });
    window.addEventListener('pageshow', event => { if (event.persisted) window.location.reload(); });
    select(); panel.hidden = false;
}());
