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

    function mount(root, isCurrent) {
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
        const details = make('ul');
        const clear = make('button', 'Clear preview');
        clear.type = 'button';
        clear.className = 'dashboard-button dashboard-button-secondary';
        clear.hidden = true;
        let revision = 0, timer, downloadUrl;
        function reset() {
            revision += 1;
            clearTimeout(timer);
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
        input.addEventListener('change', async () => {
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
                function render() {
                    if (revision !== attempt || !active()) return;
                    const clock = Date.now();
                    let next = Infinity;
                    const items = Object.entries(labels).map(([key, label]) => {
                        const row = rows.find(item => item.key === key);
                        if (!row) return make('li', label + ' — Unknown (missing row)');
                        const expiry = row.time + freshFor;
                        const fresh = row.time <= clock && clock < expiry;
                        if (fresh) next = Math.min(next, expiry);
                        const count = !fresh ? 'Unknown (stale)' : row.total === 0 ? 'Unknown (empty population)' : row.covered + ' of ' + row.total;
                        return make('li', label + ' — ' + count + ' · Observed ' + new Date(row.time).toISOString());
                    });
                    details.replaceChildren(...items);
                    if (Number.isFinite(next)) timer = setTimeout(render, Math.max(1, next - clock));
                }
                render();
            } catch {
                if (revision === attempt && active()) summary.textContent = invalid().message;
            }
        });
        panel.append(make('h2', 'Admin report preview'), make('p',
            'Preview MFA and device counts on this device. Nothing is uploaded or saved. Readings seven days old show as unknown.'),
            download, make('p', 'For your own report use admin_csv in the source column. Include counts only. Leave out names, email addresses and patient details.'), label, summary, details, clear);
        root.append(panel);
        return { destroy() { reset(); if (downloadUrl) URL.revokeObjectURL(downloadUrl); panel.remove(); } };
    }
    return { parse, sample, mount, freshFor };
}));
