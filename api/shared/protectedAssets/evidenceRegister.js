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
    const empty = 'No evidence yet. When you complete an action in the Improvement Plan, enter where the proof is kept, for example a ticket number. This is free. With paid NIST or ISO access, you can also attach a file.';

    function mount(root, { plan, now = new Date(), downloadEvidence, openPlan, readOnly = false }) {
        mounts.get(root)?.destroy();
        const doc = root.ownerDocument;
        function node(tag, text, className) {
            const el = doc.createElement(tag);
            if (text !== undefined) el.textContent = text;
            if (className) el.className = className;
            return el;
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
        // Map the NZ calendar day onto UTC midnight solely for day arithmetic.
        // Auckland's 23- and 25-hour days then have the same weight as any other.
        const today = Date.parse(dayKey.format(new Date(now)) + 'T00:00:00Z');
        const rows = plan.actions.filter(action => action.status === 'completed').map(action => {
            const reference = action.evidence.completionReference;
            const due = action.completion.nextReviewDate;
            const days = due ? (Date.parse(due + 'T00:00:00Z') - today) / 86400000 : null;
            return { action, reference, file: upload.test(reference), due: days !== null && days >= 0 && days <= 30,
                overdue: days !== null && days < 0 };
        });
        const filters = new Map([
            ['All', rows.filter(row => row.reference !== null)],
            ['Review due', rows.filter(row => row.due)],
            ['Overdue', rows.filter(row => row.overdue)],
            ['No file yet', rows.filter(row => !row.file)]
        ]);
        const files = new Set(rows.filter(row => row.file).map(row => row.reference));
        const counts = node('ul', undefined, 'ncsc-review-counts');
        for (const [label, value] of [['Files attached', files.size], ['Reviews due in the next 30 days', filters.get('Review due').length],
            ['Reviews overdue', filters.get('Overdue').length]]) {
            const metric = node('li');
            metric.append(node('strong', String(value), 'improvement-progress-headline'), node('div', label));
            counts.append(metric);
        }

        function card({ action, reference, file }) {
            const article = node('article', undefined, 'dashboard-panel improvement-action-card');
            const title = action.rationale.suggestedAction;
            const facts = node('dl', undefined, 'improvement-action-key');
            function fact(label, value) {
                const detail = node('dd');
                detail.append(node('span', value, 'work-queue-blocked-reason'));
                facts.append(node('dt', label), detail);
            }
            const { at, lastReviewedAt, nextReviewDate } = action.completion;
            fact('Owner', action.ownerLabel || (action.ownerSubjectKey ? 'Assigned to someone in your organisation' : 'Unassigned'));
            fact('Completed', dateLabel.format(new Date(at)));
            // The upload id means nothing to a reader; the button below fetches the file.
            if (file) fact('Attached file', 'Yes, checked for malware before download');
            else fact('Where the proof is kept', reference || 'No reference recorded');
            fact('Last review', lastReviewedAt ? dateLabel.format(new Date(lastReviewedAt)) : 'No review recorded');
            fact('Next review', nextReviewDate ? calendarLabel.format(new Date(nextReviewDate + 'T00:00:00Z')) : 'Not scheduled');
            article.append(node('h2', title), facts);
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
                article.append(download, message);
            }
            article.append(node('p', 'An attached file does not independently verify a control.', 'work-queue-checked'));
            return article;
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
            if (selected.length) results.replaceChildren(...selected.map(card));
            else if (label === 'All') {
                results.replaceChildren(node('p', empty), button('Open Improvement Plan', typeof openPlan === 'function' && (() => openPlan())));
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
        section.append(counts, group, results);
        root.append(section);
        mounts.set(root, handle);
        select('All');
        return handle;
    }
    return { mount };
}));
