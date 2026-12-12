(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesAssetInventory = factory();
}(globalThis, function () {
    'use strict';

    const unknown = 'Not recorded';
    const text = value => typeof value === 'string' && value.trim() || unknown;
    const count = value => Number.isSafeInteger(value) && value >= 0;
    const decisions = { approved: 'Approved', approved_with_restrictions: 'Approved with restrictions',
        needs_review: 'Needs review', not_approved_for_this_use: 'Not approved for this use' };

    // One row per source record. Matching names do not establish a shared identity.
    function asset({ recordId, kind, payload: p, updatedAt }) {
        const row = { recordId, name: text(p.name), source: 'IT review', updatedAt, status: 'Recorded' };
        switch (kind) {
        case 'device_group':
            return { ...row, type: 'Device group',
                scope: count(p.count) ? p.count + (p.count === 1 ? ' device' : ' devices') : 'Count unknown',
                status: p.warranty === 'Expired' ? 'Warranty expired' : p.warranty === 'In warranty' ? p.warranty : 'Warranty unknown' };
        case 'licence':
            return { ...row, type: 'Licence', scope: count(p.paid) ? p.paid + (p.paid === 1 ? ' seat paid for' : ' seats paid for') : 'Seats unknown',
                status: count(p.used) ? p.used + ' in use' : 'Usage unknown' };
        case 'subscription':
            return { ...row, type: 'Subscription', scope: text(p.job) };
        case 'ai_tool':
            return { ...row, type: 'AI tool', source: 'AI tool register', scope: text(p.usedFor),
                status: p.approved === true ? 'Approved' : p.approved === false ? 'Not approved' : 'Approval unknown',
                owner: text(p.owner), data: text(p.data) };
        case 'supplier_review':
            return { ...row, name: text(p.product), type: 'App review', source: 'App and supplier reviews',
                scope: [p.vendor, p.plan, p.instance, p.intendedUse].map(text).join(' · '),
                status: typeof p.decision === 'string' && Object.hasOwn(decisions, p.decision) ? decisions[p.decision] : unknown };
        default: throw new Error('unknown_asset_kind');
        }
    }

    function csv(organisation, rows, links) {
        function quote(value) {
            const cell = String(value ?? '').replace(/[\r\n\t]/g, ' ');
            const safe = /^[\s\p{Cf}]*[=+@\-＝＋＠－]/u.test(cell) ? "'" + cell : cell;
            return '"' + safe.replaceAll('"', '""') + '"';
        }
        const header = ['Organisation', 'Asset', 'Type', 'Source', 'Scope', 'Status', 'Owner', 'Information seen', 'Last saved (UTC)'];
        if (links.size) header.push('Framework ID', 'Framework version', 'Control IDs for review only');
        const lines = rows.map((r, i) => {
            const line = [organisation, r.name, r.type, r.source, r.scope, r.status, r.owner, r.data, r.updatedAt];
            if (links.size) {
                const choices = links.get(i) || [];
                const edition = choices[0]?.ref;
                line.push(edition?.frameworkId, edition?.frameworkVersion, choices.map(c => c.ref.controlId).join(' | '));
            }
            return line;
        });
        return [header, ...lines].map(line => line.map(quote).join(',')).join('\r\n');
    }

    function mount(root, editor, { organisation, includeAi, includeReviews, controls = [], read }) {
        const doc = root.ownerDocument, win = doc.defaultView;
        const node = (tag, textContent = '', className = '') => Object.assign(doc.createElement(tag), { textContent, className });
        function button(label, action) {
            const control = node('button', label, 'dashboard-button dashboard-button-secondary');
            control.type = 'button';
            control.addEventListener('click', () => {
                if (!control.disabled && root.contains(control)) action();
            });
            return control;
        }
        const open = button('View asset inventory', () => {
            editor.hidden = true;
            root.replaceChildren(title, nav, intro, notice, results);
            title.focus();
            load();
        });
        const back = button('Back to IT review', () => {
            turn++;
            links.clear();
            nav.replaceChildren();
            results.replaceChildren();
            root.replaceChildren(open);
            editor.hidden = false;
            open.focus();
        });
        const sources = ['IT review'];
        if (includeAi) sources.push('AI tool register');
        if (includeReviews) sources.push('App and supplier reviews');
        const title = node('h2', 'Asset inventory');
        title.tabIndex = -1;
        const nav = node('div', '', 'ncsc-actions');
        const intro = node('p', organisation + ' · ' + sources.join(' · '), 'dashboard-muted');
        const notice = node('p');
        notice.setAttribute('role', 'status');
        const results = node('div');
        const date = new Intl.DateTimeFormat('en-NZ', { day: 'numeric', month: 'short', year: 'numeric',
            hour: 'numeric', minute: '2-digit', timeZone: 'Pacific/Auckland' });
        let turn = 0;

        // Indexes are valid only within the exact snapshot, including internal record IDs.
        const links = new Map();
        const guidance = 'Control links stay in this view and its CSV. They do not prove a control is in place.';

        function addPicker(content, row, i, table) {
            const summary = node('div');
            const edit = button('', () => {
                const picker = node('div');
                const heading = node('h3', row.name + ' · ' + row.type);
                heading.tabIndex = -1;
                const group = node('fieldset', '', 'asset-control-choices');
                group.append(node('legend', 'Choose controls from the NCSC check'));
                const inputs = controls.map(choice => {
                    const label = node('label');
                    const input = node('input');
                    input.type = 'checkbox';
                    input.checked = links.get(i)?.includes(choice) || false;
                    label.append(input, node('span', choice.title));
                    group.append(label);
                    return input;
                });
                const done = button('Done', () => {
                    const chosen = controls.filter((_, j) => inputs[j].checked);
                    if (chosen.length) links.set(i, chosen);
                    else links.delete(i);
                    update();
                    picker.remove();
                    nav.hidden = table.hidden = false;
                    edit.focus();
                });
                picker.append(heading, node('p', row.source + ' · ' + row.scope), group, done);
                nav.hidden = table.hidden = true;
                results.append(picker);
                heading.focus();
            });
            function update() {
                const chosen = links.get(i) || [];
                summary.textContent = chosen.map(c => c.title).join(' · ');
                edit.textContent = chosen.length ? 'Change controls' : 'Link controls';
                edit.setAttribute('aria-label', edit.textContent + ' for ' + row.name + ' · ' + row.type);
            }
            update();
            content.append(summary, edit);
        }

        function show(rows) {
            const table = node('table', '', 'picture-trend-table evidence-table asset-inventory');
            const head = node('thead'), header = node('tr'), body = node('tbody');
            const labels = ['Asset', 'Source', 'Scope', 'Status', 'Last saved (NZ)'];
            for (const label of labels) header.append(Object.assign(node('th', label), { scope: 'col' }));
            head.append(header);
            table.append(head, body);
            for (const [i, row] of rows.entries()) {
                const tr = node('tr');
                const values = [row.name, row.source, row.scope, row.status, date.format(new Date(row.updatedAt))];
                values.forEach((value, index) => {
                    const cell = node(index ? 'td' : 'th');
                    const label = node('span', labels[index], 'evidence-cell-label');
                    label.setAttribute('aria-hidden', 'true');
                    const content = node('div');
                    content.append(node(index ? 'span' : 'strong', value));
                    if (!index) {
                        cell.scope = 'row';
                        content.append(node('div', row.type, 'dashboard-muted'));
                    }
                    if (index === 2 && row.owner) {
                        content.append(node('div', 'Owner · ' + row.owner), node('div', 'Information seen · ' + row.data));
                    }
                    if (index === 2 && controls.length && typeof row.recordId === 'string' && row.recordId.trim()) {
                        addPicker(content, row, i, table);
                    }
                    cell.append(label, content);
                    tr.append(cell);
                });
                body.append(tr);
            }
            results.append(node('p', 'Device groups can include several devices. An app may have several saved entries.'));
            if (controls.length) results.append(node('p', guidance));
            results.append(table);
        }

        function download(rows) {
            const blob = new win.Blob(['\uFEFF', csv(organisation, rows, links)], { type: 'text/csv;charset=utf-8' });
            const url = win.URL.createObjectURL(blob);
            const link = node('a');
            link.download = 'asset-inventory.csv';
            link.href = url;
            root.append(link);
            try { link.click(); }
            finally { link.remove(); win.setTimeout(() => win.URL.revokeObjectURL(url), 1000); }
        }

        async function load(previous) {
            const mine = ++turn;
            const selected = () => turn === mine && root.contains(results);
            nav.replaceChildren(back);
            notice.textContent = previous ? 'Checking the saved entries…' : 'Loading saved entries…';
            results.replaceChildren();
            try {
                const records = await read(selected, links.size > 0);
                if (!selected()) return;
                const rows = records.map(asset);
                const unchanged = previous && JSON.stringify(previous) === JSON.stringify(rows);
                if (!unchanged) links.clear();
                if (!rows.length) {
                    notice.textContent = 'No saved assets in these registers. Add entries in the original register to see them here.';
                    return;
                }
                show(rows);
                const save = button('Download CSV', () => load(rows));
                nav.append(save);
                notice.textContent = 'Keep the downloaded file private.';
                if (previous) {
                    save.focus();
                    if (unchanged) download(rows);
                    else notice.textContent = 'The entries changed. Any control links were cleared. Check the latest list before downloading again.';
                }
            } catch {
                if (!selected()) return;
                links.clear();
                results.replaceChildren();
                notice.textContent = 'Could not check the saved entries. No file was downloaded.';
                nav.replaceChildren(back, button('Retry', () => load()));
            }
        }
        root.append(open);
        return { destroy() { turn++; links.clear(); root.remove(); } };
    }
    return { mount };
}));
