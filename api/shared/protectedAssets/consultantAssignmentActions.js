(function () {
    'use strict';
    // #765 B: assign or unassign a No Fries consultant for the selected company.
    const panel = document.getElementById('consultantAssignmentPanel'), form = document.getElementById('consultantAssignmentForm');
    if (!panel || !form || document.body.dataset.page !== 'operator') return;
    const apply = document.getElementById('consultantAssignmentApply'), target = document.getElementById('consultantAssignmentTarget');
    const status = document.getElementById('consultantAssignmentStatus');
    let selection, approval, controller, expiry, generation = 0;
    function clear() { approval = null; apply.disabled = true; clearTimeout(expiry); }
    function select() {
        generation++; controller?.abort(); controller = null; clear(); form.reset(); status.textContent = '';
        const row = window.nofriesAccountSelection;
        selection = row?.selector && Number.isSafeInteger(row.membershipRevision) && row.memberships?.some(m => m.status === 'active') ? row : null;
        form.hidden = !selection;
        target.textContent = selection ? 'Company: ' + (selection.organisation || selection.selector.organisationId) +
            ' (' + selection.selector.organisationId + '). Account: ' + selection.email : 'Choose Show dashboard access for the intended company.';
    }
    function enable(enabled) {
        for (const field of form.elements) field.disabled = !enabled;
        apply.disabled = !enabled || !approval;
    }
    async function run(execute) {
        if (controller || !selection || !form.reportValidity()) return;
        const prior = approval, cycle = generation;
        if (execute && (!prior || Date.parse(prior.approvalExpiresAt) <= Date.now())) { clear(); return; }
        const input = { selector: selection.selector, expectedMembershipRevision: selection.membershipRevision,
            action: form.elements.action.value, consultantEmail: form.elements.consultantEmail.value.trim(),
            displayName: form.elements.displayName.value.trim(), reasonCode: form.elements.reasonCode.value,
            confirmationEmail: form.elements.email.value, step: execute ? 'apply' : 'approve', ...(execute ? { operationId: prior.operationId } : {}) };
        clear(); enable(false);
        const active = new AbortController(); controller = active;
        const timeout = setTimeout(() => active.abort(), 20000);
        try {
            status.textContent = execute ? 'Applying change…' : 'Recording approval…';
            const response = await fetch('/api/dashboard-admin/lookup', { method: 'POST', credentials: 'same-origin',
                cache: 'no-store', redirect: 'error', signal: active.signal, headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify({ consultantAssignment: input }) });
            const result = await response.json();
            if (generation !== cycle) return;
            if (!response.ok) throw new Error([400, 403, 409].includes(response.status) ? 'refused' : 'unconfirmed');
            if (execute) {
                if (result.outcome !== 'succeeded' || result.operationId !== prior.operationId) throw new Error();
                status.textContent = input.action === 'assign'
                    ? input.displayName + ' is assigned. They get access the next time they sign in.'
                    : input.displayName + ' is unassigned and no longer has access.';
            } else {
                if (!result.operationId || result.action !== input.action || !(Date.parse(result.approvalExpiresAt) > Date.now())) throw new Error();
                approval = result; expiry = setTimeout(clear, Date.parse(result.approvalExpiresAt) - Date.now());
                status.textContent = 'Approval recorded. ' + (input.action === 'assign' ? 'Assign ' : 'Unassign ') + input.displayName +
                    ' for ' + selection.selector.organisationId + '. Apply within 15 minutes.';
            }
        } catch (error) {
            if (generation === cycle) status.textContent = error.message === 'refused'
                ? 'Request refused. Check the company email, the consultant account and whether a consultant is already assigned.'
                : 'Outcome unconfirmed. Check the staff record before retrying.';
        } finally {
            clearTimeout(timeout);
            if (generation === cycle) { controller = null; enable(true); }
        }
    }
    form.addEventListener('input', clear);
    form.addEventListener('submit', event => { event.preventDefault(); run(false); });
    apply.addEventListener('click', () => run(true));
    window.addEventListener('nofries-account-selection', () => { select(); enable(true); });
    window.addEventListener('pagehide', () => { window.nofriesAccountSelection = null; select(); panel.hidden = true; });
    select(); panel.hidden = false;
}());
