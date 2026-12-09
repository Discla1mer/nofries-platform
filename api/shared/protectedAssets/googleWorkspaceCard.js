(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesGoogleWorkspaceCard = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    // #1438: a company's Google admin reads whole-domain 2-Step Verification counts and
    // saves one reading as evidence. Each check is a fresh Google sign-in; the server keeps
    // no Google token. Google's return comes back through `returned` (code or error).
    const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
    const GOOGLE = 'https://accounts.google.com/';
    const SIGNED = /^[A-Za-z0-9_-]{16,2048}\.[A-Za-z0-9_-]{43}$/;
    const OUTCOMES = {
        admin_required: 'Google refused the report. Sign in as a Google Workspace super admin, or an admin with the Reports privilege.',
        consent_declined: 'Google did not share report access. Check again and allow "View usage reports for your Google Workspace domain".',
        not_ready: 'Google has no complete report for the last week yet. Try again tomorrow.',
        too_large: 'Your domain has more than 10,000 accounts, which this check does not cover yet.'
    };

    function validReading(value, withAccepted) {
        const whole = n => Number.isSafeInteger(n) && n >= 0;
        return !!value && typeof value.observedAt === 'string' && ISO.test(value.observedAt) &&
            (!withAccepted || typeof value.acceptedAt === 'string' && ISO.test(value.acceptedAt)) && whole(value.usersTotal) &&
            ['mfaRegistered', 'mfaCapable', 'mfaEnforced'].every(key => whole(value[key]) && value[key] <= value.usersTotal);
    }
    function googleUrl(url) {
        try { return typeof url === 'string' && url.startsWith(GOOGLE) && new URL(url).origin + '/' === GOOGLE; } catch { return false; }
    }
    function returnStep(returned) {
        if (!returned || typeof returned !== 'object') return null;
        if (returned.error || typeof returned.state !== 'string' || !SIGNED.test(returned.state) ||
            typeof returned.code !== 'string' || !/^[A-Za-z0-9/._-]{16,2048}$/.test(returned.code)) return { failed: returned.error === 'access_denied' ? 'declined' : true };
        return { action: 'review', state: returned.state, code: returned.code };
    }
    const day = iso => new Date(iso).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

    function mount(root, isCurrent, service) {
        const doc = root.ownerDocument;
        const make = (tag, text) => { const el = doc.createElement(tag); if (text !== undefined) el.textContent = text; return el; };
        const button = text => { const el = make('button', text); el.type = 'button'; el.className = 'dashboard-button'; el.hidden = true; return el; };
        const panel = make('section');
        panel.className = 'dashboard-panel';
        panel.hidden = true;
        const intro = make('p', 'Check how many of your Google Workspace accounts use 2-Step Verification and save the counts as ' +
            'evidence. Only whole-company counts are saved, never names or email addresses.');
        const help = make('p', 'A Google Workspace admin signs in each time. The counts are for the Google domain that admin signs in to. ' +
            'No Fries reads one usage report, then gives the access back straight away. Google\'s report is one to three days behind.');
        const saved = make('p'), savedList = make('ul'), fresh = make('ul');
        const summary = make('p');
        summary.setAttribute('role', 'status');
        summary.tabIndex = -1;
        const check = button('Check with Google'), save = button('Save as evidence');
        const actions = make('div');
        actions.className = 'dashboard-contact-actions';
        actions.append(check, save);
        let pending = null, busy = false, stopped = false;
        const active = () => !stopped && panel.isConnected && isCurrent();

        function lines(reading) {
            const accounts = reading.usersTotal === 1 ? ' account' : ' accounts';
            return [make('li', reading.usersTotal + accounts + ' in your domain'), make('li', reading.mfaRegistered + ' enrolled in 2-Step Verification'),
                make('li', reading.mfaCapable + ' protected by 2-Step Verification'), make('li', reading.mfaEnforced + ' with 2-Step Verification enforced')];
        }
        function showSaved(latest) {
            saved.textContent = latest ? 'Last saved reading: Google\'s report for ' + day(latest.observedAt) + '.' : 'No reading saved yet.';
            savedList.replaceChildren(...(latest ? lines(latest) : []));
        }
        function controls() { for (const el of [check, save]) el.disabled = busy; }
        function stop(message) { stopped = true; pending = null; check.hidden = true; save.hidden = true; summary.textContent = message; }
        async function call(body) {
            const result = await service.send({ operationId: service.newId(), ...body });
            if (!active()) return null;
            if (result.status === 401 || result.status === 403) { stop('Access changed. Refresh Evidence to try again.'); return null; }
            return result;
        }
        async function step(work, failure) {
            if (busy || !active()) return;
            busy = true; controls();
            try { await work(); } catch { if (active()) summary.textContent = failure; }
            finally { busy = false; if (!stopped) controls(); }
        }
        const clear = () => { pending = null; save.hidden = true; fresh.replaceChildren(); };

        check.addEventListener('click', () => step(async () => {
            summary.textContent = 'Opening Google…';
            const result = await call({ action: 'start' });
            if (!result) return;
            if (result.status !== 200 || result.value?.state !== 'consent' || !googleUrl(result.value.url)) throw new Error();
            service.navigate(result.value.url);
        }, 'Google could not be opened just now. Try again shortly.'));

        save.addEventListener('click', () => step(async () => {
            if (!pending) return;
            const { operationId, review } = pending;
            summary.textContent = 'Saving…';
            const result = await call({ action: 'confirm', operationId, confirmed: true, review });
            if (!result) return;
            const { status, value } = result;
            if (status === 409) { clear(); summary.textContent = 'This check has expired or your access changed. Check with Google again.'; summary.focus(); return; }
            // Any other failure keeps this confirmation, so Save retries the same operation.
            if (status !== 200 || value?.state !== 'confirmed' || value.operationId !== operationId || !validReading(value.latest, true)) throw new Error();
            clear();
            showSaved(value.latest);
            summary.textContent = 'Saved as evidence.';
            summary.focus();
        }, 'The save could not be confirmed. Try again.'));

        panel.append(make('h2', 'Google Workspace 2-Step Verification'), intro, help, saved, savedList, actions, summary, fresh);
        root.append(panel);
        const back = returnStep(service.returned);
        (async function () {
            try {
                const result = await call({ action: 'status' });
                if (!result || result.status !== 200 || result.value?.state !== 'ready' ||
                    !(result.value.latest === null || validReading(result.value.latest, true))) return;
                showSaved(result.value.latest);
                check.hidden = false;
                panel.hidden = false;
                if (!back) return;
                if (back.failed) {
                    summary.textContent = back.failed === 'declined' ? OUTCOMES.consent_declined : 'Google sign-in did not finish. Check with Google again.';
                    return;
                }
                await step(async () => {
                    summary.textContent = 'Reading your domain\'s report from Google…';
                    const operationId = service.newId();
                    const reply = await call({ ...back, operationId });
                    if (!reply) return;
                    const { status, value } = reply;
                    if (status === 200 && Object.hasOwn(OUTCOMES, value?.state)) { summary.textContent = OUTCOMES[value.state]; return; }
                    if (status === 409) { summary.textContent = 'That Google sign-in expired. Check with Google again.'; return; }
                    if (status !== 200 || value?.state !== 'review' || value.operationId !== operationId || typeof value.review !== 'string' ||
                        !SIGNED.test(value.review) || !validReading(value.reading, false)) throw new Error();
                    pending = { operationId, review: value.review };
                    fresh.replaceChildren(...lines(value.reading));
                    save.hidden = false;
                    summary.textContent = 'Google\'s report for ' + day(value.reading.observedAt) + '. Save it as evidence if it looks right.';
                    summary.focus();
                }, 'Google could not be read just now. Check with Google again shortly.');
            } catch { /* Not shown. */ }
        })();
        return { destroy() { stopped = true; panel.remove(); } };
    }
    return { mount, validReading, returnStep };
}));
