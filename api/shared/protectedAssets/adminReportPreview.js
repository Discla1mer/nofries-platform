(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesAdminReportPreview = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const header = 'source,check,covered,total,observed_at';
    const limit = 2048;
    const freshFor = 7 * 24 * 60 * 60 * 1000;
    const labels = { mfa_registered: 'Accounts registered for MFA', devices_managed: 'Managed devices' };
    const sources = { admin_csv: 'Admin CSV', sample: 'Fictional sample CSV' };
    const invalid = () => new Error('Use the sample column order, one row per check, whole counts and UTC timestamps.');

    function parse(text, now) {
        if (typeof text !== 'string' || text.length > limit || !Number.isFinite(now)) throw invalid();
        const lines = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
        if (lines.shift() !== header || lines.length < 1 || lines.length > 2) throw invalid();
        const seen = new Set();
        let reportSource;
        return lines.map(line => {
            const cells = line.split(',');
            const [source, key, covered, total, observed] = cells;
            if (cells.length !== 5 || !Object.hasOwn(sources, source) || (reportSource && reportSource !== source) ||
                !Object.hasOwn(labels, key) || seen.has(key) || !/^(0|[1-9]\d{0,7})$/.test(covered) ||
                !/^(0|[1-9]\d{0,7})$/.test(total) || Number(covered) > Number(total) ||
                !/^(?!0000)\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(observed)) throw invalid();
            const time = Date.parse(observed);
            if (!Number.isFinite(time) || new Date(time).toISOString() !== observed || time > now) throw invalid();
            seen.add(key);
            reportSource = source;
            return { source: sources[source], key, covered: Number(covered), total: Number(total), time };
        });
    }

    function sample(now) {
        const stamp = new Date(now).toISOString();
        return [header, 'sample,mfa_registered,18,20,' + stamp, 'sample,devices_managed,12,15,' + stamp, ''].join('\n');
    }

    function sameRows(actual, expected) {
        return Array.isArray(actual) && actual.length === expected.length && expected.every(row => actual.some(item =>
            item && Object.keys(item).length === 5 && Object.keys(row).every(key => Object.hasOwn(item, key) && item[key] === row[key])));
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
        panel.setAttribute('aria-label', 'Admin report preview');
        const download = make('button', 'Download sample CSV');
        download.type = 'button';
        download.className = 'dashboard-button dashboard-button-secondary';
        const label = make('label', 'Choose an aggregate CSV file (up to 2 KB) ');
        const input = make('input');
        input.type = 'file';
        input.accept = '.csv,text/csv';
        label.append(input);
        const summary = make('p');
        summary.setAttribute('role', 'status');
        summary.tabIndex = -1;
        const details = make('ul');
        const clear = make('button', 'Clear preview');
        clear.type = 'button';
        clear.className = 'dashboard-button dashboard-button-secondary';
        clear.hidden = true;
        const action = make('button', 'Review import');
        action.type = 'button';
        action.className = 'dashboard-button';
        action.hidden = true;
        const confirm = make('button', 'Confirm and save counts');
        confirm.type = 'button';
        confirm.className = 'dashboard-button';
        confirm.hidden = true;
        const actions = make('div');
        actions.className = 'dashboard-contact-actions';
        actions.append(confirm, clear);
        let revision = 0, timer, downloadUrl, draft, renderRows, savedStatus, denied = false;
        function controls(busy) {
            action.disabled = busy || Boolean(draft?.reviewDigest);
            confirm.disabled = busy;
            clear.disabled = busy;
            input.disabled = busy || denied;
        }
        function reset() {
            revision += 1;
            clearTimeout(timer);
            draft = null;
            renderRows = null;
            savedStatus = null;
            controls(false);
            action.hidden = true;
            action.textContent = 'Review import';
            confirm.hidden = true;
            confirm.textContent = 'Confirm and save counts';
            input.value = '';
            summary.textContent = '';
            details.replaceChildren();
            clear.hidden = true;
        }
        function active() { return panel.isConnected && isCurrent(); }
        download.addEventListener('click', () => {
            if (!active()) return;
            if (downloadUrl) URL.revokeObjectURL(downloadUrl);
            downloadUrl = URL.createObjectURL(new Blob([sample(Date.now())], { type: 'text/csv' }));
            const link = make('a');
            link.href = downloadUrl;
            link.download = 'sample-admin-report.csv';
            link.click();
        });
        clear.addEventListener('click', () => { reset(); input.focus(); });
        action.addEventListener('click', () => submit(false));
        confirm.addEventListener('click', () => submit(true));
        async function submit(confirming) {
            const button = confirming ? confirm : action;
            if (!draft || button.disabled || button.hidden || confirming !== Boolean(draft.reviewDigest) || !active()) return;
            const pending = draft;
            const { operationId, rows } = pending;
            const body = confirming ? { action: 'confirm', operationId, rows, confirmed: true, reviewDigest: pending.reviewDigest }
                : { action: 'review', operationId, rows };
            controls(true);
            summary.textContent = confirming ? 'Saving the reviewed counts…' : 'Checking the import for ' + service.organisation + '…';
            try {
                const { status, value } = await service.send(body);
                if (pending !== draft || !active()) return;
                if (status === 401 || status === 403) {
                    denied = true;
                    reset();
                    summary.textContent = 'Access changed. Refresh Evidence before reviewing another import.';
                    return;
                }
                if (status === 409 && !pending.reviewedAgain) {
                    pending.reviewedAgain = true;
                    pending.reviewDigest = null;
                    confirm.hidden = true;
                    action.textContent = 'Review import again';
                    summary.textContent = 'The review changed or these counts were already imported. Check the report again.';
                    summary.focus();
                    return;
                }
                if (status >= 400 && status < 500) {
                    reset();
                    summary.textContent = status === 409 ? 'These counts could not be imported again. Choose a new report with updated observations.'
                        : 'The report was refused. Check the counts and observation times, then choose the corrected file.';
                    input.focus();
                    return;
                }
                if (status !== 200 || !value || value.operationId !== operationId || !sameRows(value.rows, rows)) throw invalid();
                if (confirming) {
                    if (typeof value.acceptedAt !== 'string' || new Date(value.acceptedAt).toISOString() !== value.acceptedAt ||
                        !value.status || Object.keys(value.status).length !== 2 ||
                        !Object.keys(labels).every(key => ['reported', 'unknown'].includes(value.status[key]))) throw invalid();
                    savedStatus = value.status;
                    renderRows();
                    summary.textContent = 'Saved for ' + service.organisation + ' · Admin CSV · Accepted ' + value.acceptedAt;
                    action.hidden = true;
                    confirm.hidden = true;
                    draft = null;
                    controls(false);
                    clear.focus();
                } else {
                    if (typeof value.reviewDigest !== 'string' || !/^[a-f0-9]{64}$/.test(value.reviewDigest)) throw invalid();
                    pending.reviewDigest = value.reviewDigest;
                    confirm.hidden = false;
                    summary.textContent = 'Admin CSV for ' + service.organisation + '. Check the counts below, then confirm to save them.';
                    summary.focus();
                }
            } catch {
                if (pending !== draft || !active()) return;
                button.textContent = confirming ? 'Retry confirmation' : 'Retry review';
                summary.textContent = confirming ? 'The save could not be verified. Retry to check the same import.' : 'The review could not be verified. Try again.';
            } finally {
                if (pending === draft || (!draft && action.hidden)) controls(false);
            }
        }
        input.addEventListener('change', async () => {
            if (denied) return;
            const file = input.files?.[0];
            reset();
            if (!file || !active()) return;
            const attempt = revision;
            if (file.size > limit) {
                summary.textContent = 'This file exceeds the 2 KB limit.';
                return;
            }
            try {
                const text = await file.text();
                if (revision !== attempt || !active()) return;
                const now = Date.now();
                const rows = parse(text, now);
                summary.textContent = rows[0].source + ' · Read ' + new Date(now).toISOString();
                clear.hidden = false;
                if (service && rows[0].source === sources.admin_csv) {
                    draft = { operationId: service.newId(), rows: rows.map(row => ({ source: 'admin_csv', check: row.key,
                        covered: row.covered, total: row.total, observedAt: new Date(row.time).toISOString() })), reviewDigest: null };
                    action.hidden = false;
                }
                function render() {
                    if (revision !== attempt || !active()) return;
                    clearTimeout(timer);
                    const clock = Date.now();
                    let next = Infinity;
                    const items = Object.entries(labels).map(([key, label]) => {
                        const row = rows.find(item => item.key === key);
                        if (!row) return make('li', label + ' — Unknown (missing row)');
                        const expiry = row.time + freshFor;
                        const fresh = row.time <= clock && clock < expiry && !(row.total > 0 && savedStatus?.[key] === 'unknown');
                        if (fresh) next = Math.min(next, expiry);
                        const count = !fresh ? 'Unknown (stale) · Recorded ' + row.covered + ' of ' + row.total : row.total === 0 ? 'Unknown (empty population) · Recorded 0 of 0' : row.covered + ' of ' + row.total;
                        return make('li', label + ' — ' + count + ' · Observed ' + new Date(row.time).toISOString());
                    });
                    details.replaceChildren(...items);
                    if (Number.isFinite(next)) timer = setTimeout(render, Math.max(1, next - clock));
                }
                renderRows = render;
                render();
            } catch {
                if (revision === attempt && active()) summary.textContent = invalid().message;
            }
        });
        panel.append(make('h2', 'Admin report preview'), make('p',
            service ? 'Choose a file to preview on this device. Review sends only the counts, checks, source and observation times for ' +
                service.organisation + '. Confirm to save them. Readings seven days old show as unknown.' :
                'Preview MFA and device counts on this device. Nothing is uploaded or saved. Readings seven days old show as unknown.'),
            download, make('p', 'For your own report use admin_csv in the source column. Include counts only. Leave out names, email addresses and patient details.'), label, action, summary, details, actions);
        root.append(panel);
        return { destroy() { reset(); if (downloadUrl) URL.revokeObjectURL(downloadUrl); panel.remove(); } };
    }
    return { parse, sample, mount, freshFor };
}));
