(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesMicrosoft365Card = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    // #1287: a company connects its Microsoft 365 directory and saves live MFA registration
    // counts as evidence. The server reads Microsoft on review and again on save; this card
    // never sends counts. Microsoft's consent and sign-in come back through `returned`.
    const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
    const DIGEST = /^[a-f0-9]{64}$/;
    const MICROSOFT = 'https://login.microsoftonline.com/';
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    const STATE = /^[A-Za-z0-9_-]{16,1024}\.[A-Za-z0-9_-]{43}$/;

    function validReading(value, withAccepted) {
        const whole = n => Number.isSafeInteger(n) && n >= 0;
        return !!value && typeof value.observedAt === 'string' && ISO.test(value.observedAt) &&
            (!withAccepted || typeof value.acceptedAt === 'string' && ISO.test(value.acceptedAt)) &&
            whole(value.usersTotal) && whole(value.mfaRegistered) && whole(value.mfaCapable) &&
            value.mfaRegistered <= value.usersTotal && value.mfaCapable <= value.usersTotal;
    }
    function microsoftUrl(url) {
        try { return typeof url === 'string' && url.startsWith(MICROSOFT) && new URL(url).origin + '/' === MICROSOFT; } catch { return false; }
    }
    // What came back from Microsoft, already taken out of the address bar by the loader.
    function returnStep(returned) {
        if (!returned || typeof returned !== 'object') return null;
        if (returned.error || typeof returned.state !== 'string' || !STATE.test(returned.state)) return { failed: true };
        if (typeof returned.tenant === 'string' && UUID.test(returned.tenant) && !returned.code) {
            return { action: 'verify', state: returned.state, directoryId: returned.tenant };
        }
        if (typeof returned.code === 'string' && /^[A-Za-z0-9._-]{16,4096}$/.test(returned.code) && !returned.tenant) {
            return { action: 'connect', state: returned.state, code: returned.code };
        }
        return { failed: true };
    }
    function when(iso) {
        return new Date(iso).toLocaleString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
    }

    function mount(root, isCurrent, service) {
        const doc = root.ownerDocument;
        const make = (tag, text) => {
            const el = doc.createElement(tag);
            if (text !== undefined) el.textContent = text;
            return el;
        };
        const button = text => {
            const el = make('button', text);
            el.type = 'button';
            el.className = 'dashboard-button';
            el.hidden = true;
            return el;
        };
        const panel = make('section');
        panel.className = 'dashboard-panel';
        panel.hidden = true;
        const intro = make('p', 'Connect your Microsoft 365 to save how many of your people have registered for multi-factor ' +
            'authentication (MFA). Only whole-company counts are saved, never names or email addresses.');
        const help = make('p', 'A Microsoft 365 Global Administrator approves read-only access, then signs in once to confirm ' +
            'your directory. Microsoft shares these details only with Microsoft Entra ID P1 or P2, included in Microsoft 365 Business Premium.');
        const saved = make('p');
        const savedList = make('ul');
        const summary = make('p');
        summary.setAttribute('role', 'status');
        summary.tabIndex = -1;
        const fresh = make('ul');
        const connect = button('Connect Microsoft 365');
        const check = button('Check MFA now');
        const save = button('Save as evidence');
        const disconnect = button('Disconnect');
        const actions = make('div');
        actions.className = 'dashboard-contact-actions';
        actions.append(connect, check, save, disconnect);
        let pending = null, busy = false, stopped = false, state = null;
        const active = () => !stopped && panel.isConnected && isCurrent();

        function lines(reading) {
            const people = reading.usersTotal === 1 ? ' person' : ' people';
            return [make('li', reading.usersTotal + people + ' in your directory'),
                make('li', reading.mfaRegistered + ' registered for MFA'),
                make('li', reading.mfaCapable + ' able to use MFA now')];
        }
        function showSaved(latest) {
            saved.textContent = latest ? 'Last saved reading: ' + when(latest.observedAt) + '.' : 'No reading saved yet.';
            savedList.replaceChildren(...(latest ? lines(latest) : []));
        }
        function show(next, latest) {
            state = next; pending = null;
            fresh.replaceChildren();
            const connected = next === 'connected';
            connect.hidden = connected; help.hidden = connected;
            check.hidden = !connected; disconnect.hidden = !connected; save.hidden = true;
            saved.hidden = !connected; savedList.hidden = !connected;
            if (connected) showSaved(latest);
            panel.hidden = false;
        }
        function controls() {
            for (const el of [connect, check, save, disconnect]) el.disabled = busy;
        }
        function stop(message) {
            stopped = true; pending = null;
            for (const el of [connect, check, save, disconnect]) el.hidden = true;
            summary.textContent = message;
        }
        async function call(body) {
            const result = await service.send({ operationId: service.newId(), ...body });
            if (!active()) return null;
            if (result.status === 401 || result.status === 403) { stop('Access changed. Refresh Evidence to try again.'); return null; }
            return result;
        }
        async function step(work, failure) {
            if (busy || !active()) return;
            busy = true; controls();
            try {
                await work();
            } catch {
                if (active()) summary.textContent = failure;
            } finally {
                busy = false;
                if (!stopped) controls();
            }
        }
        function told(value) {
            if (value?.state === 'licence_required') {
                summary.textContent = 'Microsoft shares MFA registration details only with Microsoft Entra ID P1 or P2. ' +
                    'Add it to your Microsoft 365, then check again.';
                return true;
            }
            if (value?.state === 'consent_removed') {
                summary.textContent = 'No Fries no longer has access in your Microsoft 365. Disconnect, then connect again.';
                return true;
            }
            if (value?.state === 'not_connected') { show('not_connected'); summary.textContent = 'Microsoft 365 is not connected.'; return true; }
            return false;
        }

        connect.addEventListener('click', () => step(async () => {
            summary.textContent = 'Opening Microsoft…';
            const result = await call({ action: 'start' });
            if (!result) return;
            if (result.status !== 200 || result.value?.state !== 'consent' || !microsoftUrl(result.value.url)) throw new Error();
            service.navigate(result.value.url);
        }, 'Microsoft could not be opened just now. Try again shortly.'));

        check.addEventListener('click', () => step(async () => {
            summary.textContent = 'Reading MFA registration from Microsoft…';
            const operationId = service.newId();
            const result = await call({ action: 'review', operationId });
            if (!result) return;
            const { status, value } = result;
            if (status === 200 && told(value)) { pending = null; save.hidden = true; fresh.replaceChildren(); return; }
            if (status !== 200 || value?.state !== 'review' || value.operationId !== operationId || typeof value.reviewDigest !== 'string' ||
                !DIGEST.test(value.reviewDigest) || !validReading(value.reading, false)) throw new Error();
            pending = { operationId, reviewDigest: value.reviewDigest };
            fresh.replaceChildren(...lines(value.reading));
            save.hidden = false;
            summary.textContent = 'Read from Microsoft ' + when(value.reading.observedAt) + '. Only member accounts are counted, not guests.';
            summary.focus();
        }, 'Microsoft could not be read just now. Try again shortly.'));

        save.addEventListener('click', () => step(async () => {
            if (!pending) return;
            const { operationId, reviewDigest } = pending;
            summary.textContent = 'Reading Microsoft again and saving…';
            const result = await call({ action: 'confirm', operationId, confirmed: true, reviewDigest });
            if (!result) return;
            const { status, value } = result;
            const clear = () => { pending = null; save.hidden = true; fresh.replaceChildren(); };
            if (status === 409) { clear(); summary.textContent = 'The counts changed since you checked. Check again before saving.'; summary.focus(); return; }
            if (status === 200 && told(value)) { clear(); return; }
            // Any other failure keeps this confirmation, so Save retries the same operation and
            // recovers its receipt if the first attempt was saved before its response was lost.
            if (status !== 200 || value?.state !== 'confirmed' || value.operationId !== operationId || !validReading(value.latest, true)) throw new Error();
            clear();
            showSaved(value.latest);
            summary.textContent = 'Saved as evidence.';
            summary.focus();
        }, 'The save could not be confirmed. Try again.'));

        disconnect.addEventListener('click', () => step(async () => {
            const result = await call({ action: 'disconnect' });
            if (!result) return;
            if (result.status !== 200 || result.value?.state !== 'not_connected') throw new Error();
            show('not_connected');
            summary.textContent = 'Disconnected. To stop access straight away, also remove the No Fries app in Microsoft Entra.';
        }, 'Microsoft 365 could not be disconnected just now. Try again.'));

        panel.append(make('h2', 'Microsoft 365 MFA'), intro, help, saved, savedList, actions, summary, fresh);
        root.append(panel);
        const back = returnStep(service.returned);
        (async function () {
            try {
                const result = await call({ action: 'status' });
                if (!result || result.status !== 200) return;
                const value = result.value;
                if (value?.state === 'connected' && (value.latest === null || validReading(value.latest, true))) show('connected', value.latest);
                else if (value?.state === 'not_connected') show('not_connected');
                else return;
                if (!back) return;
                if (back.failed) { summary.textContent = 'Microsoft 365 was not connected. Try again, signed in as a Global Administrator.'; return; }
                await step(async () => {
                    summary.textContent = back.action === 'verify' ? 'Access approved. Opening Microsoft sign-in to confirm your directory…' : 'Confirming your directory…';
                    const reply = await call(back);
                    if (!reply) return;
                    if (back.action === 'verify') {
                        if (reply.status !== 200 || reply.value?.state !== 'sign_in' || !microsoftUrl(reply.value.url)) throw new Error();
                        service.navigate(reply.value.url);
                        return;
                    }
                    if (reply.status !== 200 || reply.value?.state !== 'connected') throw new Error();
                    show('connected', null);
                    summary.textContent = 'Microsoft 365 connected. Check MFA now to see your counts.';
                    summary.focus();
                }, 'Microsoft 365 could not be connected. Start again with Connect Microsoft 365.');
            } catch { /* Not shown. */ }
        })();
        return { destroy() { stopped = true; panel.remove(); }, get state() { return state; } };
    }
    return { mount, validReading, returnStep };
}));
