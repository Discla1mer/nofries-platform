(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesEvidenceRegister = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const mounts = new WeakMap();
    // dashboardRuntimeHandlers assigns ev-<randomUUID> to uploads. Other references
    // are free text. The plan contains neither an original filename nor a scan state.
    const upload = /^ev-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    const nz = 'Pacific/Auckland';
    const dayKey = new Intl.DateTimeFormat('sv-SE', { timeZone: nz, year: 'numeric', month: '2-digit', day: '2-digit' });
    const dateLabel = new Intl.DateTimeFormat('en-NZ', { timeZone: nz, dateStyle: 'medium' });
    const calendarLabel = new Intl.DateTimeFormat('en-NZ', { timeZone: 'UTC', dateStyle: 'medium' });
    // Dashboard declutter (Joel, 10 Dec 2026): the empty page shows how proof arrives as three steps, not a paragraph.
    const empty = 'No evidence yet.';
    const emptySteps = ['Finish an action in the Improvement Plan', 'Note where the proof is kept, such as a ticket number', 'It is listed here'];
    const emptyNote = 'Free. With NIST or ISO access you can also attach a file.';

    // Count civil days in Auckland, including today and day 30 across DST changes.
    function reviewWindow(now) {
        const today = Date.parse(dayKey.format(new Date(now)) + 'T00:00:00Z');
        return function (date) {
            const days = (Date.parse(date + 'T00:00:00Z') - today) / 86400000;
            return { due: days >= 0 && days <= 30, overdue: days < 0 };
        };
    }

    function mount(root, { plan, now = new Date(), downloadEvidence, openPlan, readOnly = false }) {
        mounts.get(root)?.destroy();
        const doc = root.ownerDocument;
        function node(tag, text, className) {
            const el = doc.createElement(tag);
            if (text !== undefined) el.textContent = text;
            if (className) el.className = className;
            return el;
        }
        function emptyState() {
            const steps = node('ol', undefined, 'evidence-flow');
            emptySteps.forEach(text => steps.append(node('li', text)));
            return [node('p', empty, 'evidence-empty-title'), steps, node('p', emptyNote, 'work-queue-checked')];
        }
        const section = node('section', undefined, 'work-queue-blocked-reason');
        section.setAttribute('aria-label', 'Evidence');
        const handle = { destroy() {
            section.remove();
            if (mounts.get(root) === handle) mounts.delete(root);
        } };
        function button(label, onClick) {
            const control = node('button', undefined, 'dashboard-button');
            control.append(node('span', label, 'work-queue-checked'));
            control.type = 'button';
            control.disabled = !onClick;
            if (onClick) control.addEventListener('click', () => {
                if (!control.disabled && root.contains(control) && mounts.get(root) === handle) onClick(control);
            });
            return control;
        }
        const review = reviewWindow(now);
        const rows = plan.actions.filter(action => action.status === 'completed').map(action => {
            const reference = action.evidence.completionReference;
            return { action, reference, file: upload.test(reference), ...review(action.completion.nextReviewDate) };
        });
        const filters = new Map([
            ['All', rows],
            ['Review due', rows.filter(row => row.due)],
            ['Overdue', rows.filter(row => row.overdue)],
            ['Missing proof', rows.filter(row => !row.reference)],
            ['Written reference', rows.filter(row => row.reference && !row.file)],
            ['File attached', rows.filter(row => row.file)]
        ]);
        const files = new Set(filters.get('File attached').map(row => row.reference));

        const owner = action => action.ownerLabel || (action.ownerSubjectKey ? 'Assigned to someone in your organisation' : 'Unassigned');
        const columns = [
            { key: 'action', label: 'Action', value: row => row.action.rationale.suggestedAction },
            { key: 'owner', label: 'Owner', value: row => owner(row.action) },
            { key: 'proof', label: 'Proof', value: row => row.file ? 'Attached file' : row.reference },
            { key: 'completed', label: 'Completed', value: row => row.action.completion.at },
            { key: 'lastReview', label: 'Last review', value: row => row.action.completion.lastReviewedAt },
            { key: 'nextReview', label: 'Next review', value: row => row.action.completion.nextReviewDate }
        ];
        const collator = new Intl.Collator('en-NZ', { numeric: true, sensitivity: 'base' });
        let sortColumn = null, direction = 1;
        const sortStatus = node('p', '', 'work-queue-checked');
        sortStatus.setAttribute('role', 'status');
        function renderRow(row) {
            const { action, reference, file } = row;
            const title = action.rationale.suggestedAction;
            const tr = node('tr');
            const { at, lastReviewedAt, nextReviewDate } = action.completion;
            const values = [title, owner(action), file ? 'Attached file: Yes, checked for malware before download' : reference || 'No reference recorded',
                dateLabel.format(new Date(at)), lastReviewedAt ? dateLabel.format(new Date(lastReviewedAt)) : 'No review recorded',
                nextReviewDate ? calendarLabel.format(new Date(nextReviewDate + 'T00:00:00Z')) : 'Not scheduled'];
            const cells = columns.map(({ key, label }, index) => {
                const cell = node(key === 'action' ? 'th' : 'td');
                if (key === 'action') cell.setAttribute('scope', 'row');
                const caption = node('span', key === 'proof' && !file ? 'Where the proof is kept' : label, 'evidence-cell-label');
                caption.setAttribute('aria-hidden', 'true');
                cell.append(caption, node('span', values[index], 'work-queue-blocked-reason'));
                tr.append(cell);
                return cell;
            });
            const proofCell = cells[2];
            if (file) {
                const message = node('p', undefined, 'work-queue-checked');
                message.setAttribute('role', 'status');
                const download = button('Download file', !readOnly && typeof downloadEvidence === 'function' && (async control => {
                    control.disabled = true;
                    message.textContent = '';
                    try {
                        if (await downloadEvidence(reference) === false) message.textContent = 'The file could not be downloaded.';
                    } catch {
                        message.textContent = 'The file could not be downloaded.';
                    } finally {
                        control.disabled = false;
                    }
                }));
                download.setAttribute('aria-label', 'Download file for ' + title);
                proofCell.append(download, message);
            }
            return tr;
        }
        function register(selected) {
            const table = node('table', undefined, 'picture-trend-table evidence-table dashboard-register-table');
            table.setAttribute('aria-label', 'Completed-action evidence');
            const thead = node('thead'), headings = node('tr'), tbody = node('tbody');
            const entries = selected.map(row => ({ row, element: renderRow(row) }));
            const headers = new Map();
            function orderRows() {
                const ordered = entries.slice();
                if (sortColumn) {
                    ordered.sort((a, b) => {
                        const left = sortColumn.value(a.row), right = sortColumn.value(b.row);
                        if (!left || !right) return Number(!left) - Number(!right);
                        return direction * collator.compare(left, right);
                    });
                }
                tbody.replaceChildren(...ordered.map(entry => entry.element));
            }
            for (const column of columns) {
                const th = node('th'); th.setAttribute('scope', 'col');
                headers.set(column, th);
                if (column === sortColumn) th.setAttribute('aria-sort', direction === 1 ? 'ascending' : 'descending');
                const sort = button(column.label, () => {
                    if (sortColumn) headers.get(sortColumn).removeAttribute('aria-sort');
                    direction = sortColumn === column ? -direction : 1;
                    sortColumn = column;
                    const state = direction === 1 ? 'ascending' : 'descending';
                    th.setAttribute('aria-sort', state);
                    orderRows();
                    sortStatus.textContent = 'Sorted by ' + column.label + ', ' + state + '.';
                });
                sort.className = 'evidence-sort';
                th.append(sort); headings.append(th);
            }
            thead.append(headings); table.append(thead, tbody);
            orderRows();
            return table;
        }
        const group = node('div', undefined, 'evidence-filters');
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', 'Filter evidence');
        const results = node('div');
        const controls = new Map();
        const visible = node('p', '', 'work-queue-checked');
        const total = rows.length + (rows.length === 1 ? ' completed action' : ' completed actions');
        const unique = files.size === 1 ? '1 file' : files.size + ' files';
        visible.setAttribute('role', 'status');
        visible.setAttribute('aria-atomic', 'true');
        function select(label) {
            for (const [name, control] of controls) {
                control.setAttribute('aria-pressed', String(name === label));
                control.className = name === label ? 'dashboard-button' : 'dashboard-button dashboard-button-secondary';
            }
            const selected = filters.get(label);
            visible.textContent = label + ' · Showing ' + selected.length + ' of ' + total +
                (label === 'File attached' ? ' · ' + unique : '') + '.';
            sortStatus.textContent = '';
            if (selected.length) results.replaceChildren(register(selected));
            else results.replaceChildren(node('p', 'No completed actions match this filter.'));
        }
        for (const [label, matching] of filters) {
            const control = button(label, () => select(label));
            const count = String(matching.length);
            control.append(node('strong', count));
            control.setAttribute('aria-label', label + ' ' + count);
            controls.set(label, control);
            group.append(control);
        }
        // The dashboard page heading already says Evidence.
        mounts.set(root, handle);
        if (!rows.length) {
            // #1449: no completed actions, so nothing to count or filter yet; so show only the next step, on a card.
            const card = node('div', undefined, 'dashboard-panel');
            card.append(...emptyState(), button('Open Improvement Plan', typeof openPlan === 'function' && (() => openPlan())));
            section.append(card);
            root.append(section);
            return handle;
        }
        section.append(group, node('p', 'Review due includes today and the next 30 days.', 'work-queue-checked'), visible, results, sortStatus);
        if (typeof openPlan === 'function' && filters.get('Missing proof').length) {
            section.append(button('Open Improvement Plan', () => openPlan()));
        }
        root.append(section);
        select('All');
        return handle;
    }
    return { mount, reviewWindow };
}));
