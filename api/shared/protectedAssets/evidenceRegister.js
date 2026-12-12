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
    // v1 uses the action's own next review date, never an assumed shelf life for a file.
    const reviewPolicy = Object.freeze({ version: 1, timeZone: 'Pacific/Auckland', reminderDays: 30 });
    const dayKey = new Intl.DateTimeFormat('sv-SE', { timeZone: reviewPolicy.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    const dateLabel = new Intl.DateTimeFormat('en-NZ', { timeZone: reviewPolicy.timeZone, dateStyle: 'medium' });
    const calendarLabel = new Intl.DateTimeFormat('en-NZ', { timeZone: 'UTC', dateStyle: 'medium' });
    // Dashboard declutter (Joel, 10 Dec 2026): the empty page shows how proof arrives as three steps, not a paragraph.
    const empty = 'No evidence yet.';
    const emptySteps = ['Finish an action in the Improvement Plan', 'Note where the proof is kept, such as a ticket number', 'It is listed here'];
    const emptyNote = 'Free. With NIST or ISO access you can also attach a file.';

    // Count civil days in Auckland, including today and day 30 across DST changes.
    function reviewWindow(now) {
        const today = Date.parse(dayKey.format(new Date(now)) + 'T00:00:00Z');
        return function (date) {
            if (!date) return { days: null, due: false, overdue: false };
            const days = (Date.parse(date + 'T00:00:00Z') - today) / 86400000;
            return { days, due: days >= 0 && days <= reviewPolicy.reminderDays, overdue: days < 0 };
        };
    }

    const duration = days => days + (days === 1 ? ' day' : ' days');

    // A review can replace a reference or repeat it. Only count from the first
    // revision that recorded this exact reference on this action. The document's
    // creation date and the age of what it describes are not in the plan.
    function recordedAge(action, file, review) {
        const reference = action.evidence.completionReference;
        const first = action.history?.find(event => event.type === 'complete' && event.details.evidenceReference === reference);
        const at = first?.at || (!action.completion.lastReviewedAt && action.completion.at);
        if (!at) return 'Record date unknown';
        const days = -review(dayKey.format(new Date(at))).days;
        if (days < 0) return 'Record date in the future';
        const source = file ? 'File' : 'Reference';
        return source + ' first recorded ' + (days === 0 ? 'today' : duration(days) + ' ago');
    }

    function reviewReminder(row) {
        if (row.overdue) {
            const overdue = duration(-row.days) + ' overdue';
            return row.reference ? 'Proof out of date · ' + overdue : 'Review ' + overdue;
        }
        if (row.due) return row.days === 0 ? 'Due today' : 'Due in ' + duration(row.days);
        return '';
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
        section.setAttribute('data-review-policy', String(reviewPolicy.version));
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
            ['All', rows.filter(row => row.reference !== null)],
            ['Review due', rows.filter(row => row.due)],
            ['Overdue', rows.filter(row => row.overdue)],
            ['No file yet', rows.filter(row => !row.file)]
        ]);
        const files = new Set(rows.filter(row => row.file).map(row => row.reference));
        const counts = node('ul', undefined, 'ncsc-review-counts');
        // Usability review 12 Dec: proof written down (a ticket number, a note) counts too, apart from files.
        const written = rows.filter(row => row.reference !== null && !row.file).length;
        for (const [label, value] of [['Proof written down', written], ['Files attached', files.size], ['Reviews due in the next ' + duration(reviewPolicy.reminderDays), filters.get('Review due').length],
            ['Reviews overdue', filters.get('Overdue').length]]) {
            const metric = node('li');
            metric.append(node('strong', String(value), 'improvement-progress-headline'), node('div', label));
            counts.append(metric);
        }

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
            if (reference) proofCell.append(node('p', recordedAge(action, file, review), 'work-queue-checked'));
            const reminder = reviewReminder(row);
            if (reminder) cells[5].append(node('p', reminder, row.overdue ? 'na-review-state' : 'work-queue-checked'));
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
        const group = node('div', undefined, 'na-review-actions');
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', 'Filter evidence');
        const results = node('div');
        const controls = new Map();
        function select(label) {
            for (const [name, control] of controls) {
                control.setAttribute('aria-pressed', String(name === label));
                control.className = name === label ? 'dashboard-button' : 'dashboard-button dashboard-button-secondary';
            }
            const selected = filters.get(label);
            sortStatus.textContent = '';
            if (selected.length) {
                results.replaceChildren(register(selected));
                if (typeof openPlan === 'function' && selected.some(row => row.overdue || row.days === 0)) {
                    results.append(button('Open Improvement Plan', () => openPlan()));
                }
            } else if (label === 'All') {
                results.replaceChildren(...emptyState(), button('Open Improvement Plan', typeof openPlan === 'function' && (() => openPlan())));
            } else {
                const message = node('p', 'No completed actions match this filter.');
                message.setAttribute('role', 'status');
                results.replaceChildren(message);
            }
        }
        for (const label of filters.keys()) {
            const control = button(label, () => select(label));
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
        section.append(counts, group, results, sortStatus);
        root.append(section);
        select('All');
        return handle;
    }
    return { mount, reviewWindow };
}));
