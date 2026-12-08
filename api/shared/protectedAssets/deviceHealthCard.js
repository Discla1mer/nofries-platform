(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesDeviceHealthCard = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    // #1286: live device health from No Fries' Datto RMM for a linked managed IT company.
    // The server reads Datto on review and again on save; this card never sends counts.
    const groups = [['patch', 'Patches'], ['antivirus', 'Antivirus']];
    const keys = ['current', 'attention', 'unknown'];
    const words = { current: 'up to date', attention: 'need attention', unknown: 'unknown' };
    const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

    function validReading(value, withAccepted) {
        const whole = n => Number.isSafeInteger(n) && n >= 0;
        return !!value && typeof value.observedAt === 'string' && ISO.test(value.observedAt) && whole(value.devicesTotal) &&
            (!withAccepted || typeof value.acceptedAt === 'string' && ISO.test(value.acceptedAt)) &&
            groups.every(([group]) => value[group] && keys.every(key => whole(value[group][key])) &&
                keys.reduce((sum, key) => sum + value[group][key], 0) === value.devicesTotal);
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
        const panel = make('section');
        panel.className = 'dashboard-panel';
        panel.hidden = true;
        const intro = make('p', 'No Fries reads patch and antivirus status for your managed devices from Datto RMM. ' +
            'Check now to see the current counts, then save them as evidence. Only counts are saved, never device names.');
        const saved = make('p');
        const savedList = make('ul');
        const summary = make('p');
        summary.setAttribute('role', 'status');
        summary.tabIndex = -1;
        const fresh = make('ul');
        const check = make('button', 'Check devices now');
        check.type = 'button';
        check.className = 'dashboard-button';
        const save = make('button', 'Save as evidence');
        save.type = 'button';
        save.className = 'dashboard-button';
        save.hidden = true;
        const actions = make('div');
        actions.className = 'dashboard-contact-actions';
        actions.append(check, save);
        let pending = null, busy = false, stopped = false;
        const active = () => !stopped && panel.isConnected && isCurrent();

        function lines(reading) {
            return [make('li', reading.devicesTotal + (reading.devicesTotal === 1 ? ' device' : ' devices')),
                ...groups.map(([group, label]) => make('li', label + ': ' + keys.map(key => reading[group][key] + ' ' + words[key]).join(', ')))];
        }
        function showSaved(latest) {
            if (latest) {
                saved.textContent = 'Last saved reading: ' + when(latest.observedAt) + '.';
                savedList.replaceChildren(...lines(latest));
            } else {
                saved.textContent = 'No reading saved yet.';
                savedList.replaceChildren();
            }
        }
        function controls() {
            check.disabled = busy;
            save.disabled = busy;
        }
        function stop(message) {
            stopped = true; pending = null;
            check.hidden = true; save.hidden = true;
            summary.textContent = message;
        }
        async function call(body) {
            const result = await service.send(body);
            if (!active()) return null;
            if (result.status === 401 || result.status === 403) { stop('Access changed. Refresh Evidence to check devices again.'); return null; }
            return result;
        }
        async function run(confirming) {
            if (busy || !active() || confirming && !pending) return;
            busy = true; controls();
            const operationId = confirming ? pending.operationId : service.newId();
            const body = confirming ? { action: 'confirm', operationId, confirmed: true, reviewDigest: pending.reviewDigest }
                : { action: 'review', operationId };
            summary.textContent = confirming ? 'Reading Datto again and saving…' : 'Reading your devices from Datto…';
            try {
                const result = await call(body);
                if (!result) return;
                const { status, value } = result;
                if (status === 409) {
                    pending = null; save.hidden = true; fresh.replaceChildren();
                    summary.textContent = 'Your devices changed since you checked. Check again before saving.';
                    summary.focus();
                    return;
                }
                if (status === 200 && value?.state === 'not_connected') { stop('Datto is no longer connected for this organisation.'); return; }
                if (status !== 200 || !value) throw new Error();
                if (confirming) {
                    if (value.state !== 'confirmed' || value.operationId !== operationId || !validReading(value.latest, true)) throw new Error();
                    pending = null; save.hidden = true; fresh.replaceChildren();
                    showSaved(value.latest);
                    summary.textContent = 'Saved as evidence.';
                } else {
                    if (value.state !== 'review' || value.operationId !== operationId || typeof value.reviewDigest !== 'string' ||
                        !/^[a-f0-9]{64}$/.test(value.reviewDigest) || !validReading(value.reading, false)) throw new Error();
                    pending = { operationId, reviewDigest: value.reviewDigest };
                    fresh.replaceChildren(...lines(value.reading));
                    save.hidden = false;
                    summary.textContent = 'Read from Datto ' + when(value.reading.observedAt) + '. Devices without an audit in the last 7 days count as unknown.';
                }
                summary.focus();
            } catch {
                if (!active()) return;
                summary.textContent = confirming ? 'The save could not be confirmed. Try again.' : 'Datto could not be read just now. Try again shortly.';
            } finally {
                busy = false;
                if (!stopped) controls();
            }
        }
        check.addEventListener('click', () => run(false));
        save.addEventListener('click', () => run(true));
        panel.append(make('h2', 'Device health'), intro, saved, savedList, actions, summary, fresh);
        root.append(panel);
        // Shown only for organisations No Fries has linked to a Datto site.
        (async function () {
            try {
                const result = await call({ action: 'status', operationId: service.newId() });
                if (!result || result.status !== 200 || result.value?.state !== 'connected') return;
                const latest = result.value.latest;
                if (latest !== null && !validReading(latest, true)) return;
                showSaved(latest);
                panel.hidden = false;
            } catch { /* Not shown. */ }
        })();
        return { destroy() { stopped = true; panel.remove(); } };
    }
    return { mount, validReading };
}));
