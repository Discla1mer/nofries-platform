(function () {
    'use strict';
    // #1286: link the selected managed IT company to its Datto RMM site.
    const panel = document.getElementById('siteLinkPanel'), form = document.getElementById('siteLinkForm');
    if (!panel || !form || document.body.dataset.page !== 'operator') return;
    const apply = document.getElementById('siteLinkApply'), target = document.getElementById('siteLinkTarget');
    const status = document.getElementById('siteLinkStatus');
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
    function syncSite() { form.elements.siteUid.required = form.elements.action.value === 'link'; }
    async function run(execute) {
        syncSite();
        if (controller || !selection || !form.reportValidity()) return;
        const prior = approval, cycle = generation, action = form.elements.action.value;
        if (execute && (!prior || Date.parse(prior.approvalExpiresAt) <= Date.now())) { clear(); return; }
        const input = { selector: selection.selector, expectedMembershipRevision: selection.membershipRevision, action,
            ...(action === 'link' ? { siteUid: form.elements.siteUid.value.trim() } : {}), reasonCode: form.elements.reasonCode.value,
            confirmationEmail: form.elements.email.value, step: execute ? 'apply' : 'approve', ...(execute ? { operationId: prior.operationId } : {}) };
        clear(); enable(false);
        const active = new AbortController(); controller = active;
        const timeout = setTimeout(() => active.abort(), 30000);
        try {
            status.textContent = execute ? 'Applying change…' : 'Checking the Datto site and recording approval…';
            const response = await fetch('/api/dashboard-admin/lookup', { method: 'POST', credentials: 'same-origin',
                cache: 'no-store', redirect: 'error', signal: active.signal, headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify({ siteLink: input }) });
            const result = await response.json();
            if (generation !== cycle) return;
            if (!response.ok) throw new Error([400, 403, 409].includes(response.status) ? 'refused' : 'unconfirmed');
            if (execute) {
                if (result.outcome !== 'succeeded' || result.operationId !== prior.operationId) throw new Error();
                status.textContent = action === 'link' ? 'Linked. The company can now review device health on its Evidence page.'
                    : 'Link removed. Device health is no longer read for this company.';
            } else {
                if (!result.operationId || result.action !== action || !(Date.parse(result.approvalExpiresAt) > Date.now())) throw new Error();
                approval = result; expiry = setTimeout(clear, Date.parse(result.approvalExpiresAt) - Date.now());
                const site = result.witness?.site;
                status.textContent = 'Approval recorded. ' + (action === 'link'
                    ? 'Link to Datto site "' + site.name + '"' + (Number.isSafeInteger(result.deviceCount) ? ' (' + result.deviceCount + ' devices)' : '') + '. Check this is the right customer.'
                    : 'Remove the Datto link.') + ' Apply within 15 minutes.';
            }
        } catch (error) {
            if (generation === cycle) status.textContent = error.message === 'refused'
                ? 'Request refused. Check the company email and the site UID, whether the site is already linked, and that Datto is connected.'
                : 'Outcome unconfirmed. Check the staff record before retrying.';
        } finally {
            clearTimeout(timeout);
            if (generation === cycle) { controller = null; enable(true); }
        }
    }
    form.addEventListener('input', () => { clear(); syncSite(); });
    form.addEventListener('submit', event => { event.preventDefault(); run(false); });
    apply.addEventListener('click', () => run(true));
    window.addEventListener('nofries-account-selection', () => { select(); enable(true); });
    window.addEventListener('pagehide', () => { window.nofriesAccountSelection = null; select(); panel.hidden = true; });
    select(); panel.hidden = false;
}());
