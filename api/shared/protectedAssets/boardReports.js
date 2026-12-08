// mount(root, options) displays host-projected, submitted checks only.
// latest and previous: optional check objects. submitted: checks in any order (including latest).
// Check: { assessmentId, submittedAt (ISO), framework (display name), status? ('submitted'),
//   score, gaps: [{ title, itemId? }] (already ranked) }. Only compare scores from the same framework.
// score: { kind: 'range', lower, upper } in percent, { kind: 'points', value, max }, or null.
// The host passes a range only when there are enough answers to estimate it. Nothing is rescored.
// plan: current actions [{ itemId, ownerLabel?, ownerSubjectKey?, dueDate?, status: 'completed'|'in_progress'|'blocked'|'open', isOverdue,
//   completion?: { nextReviewDate: 'YYYY-MM-DD' } }], or null when unavailable.
// savedChecks: eligible saved tool results { label, headline, updatedAt }; checksUnavailable: optional partial-read notice.
// now: optional ISO timestamp or Date for NZ review dates. organisationName: optional display text.
// Host actions: downloadReport(assessmentId, issuedLabel), optional openShare(assessmentId) and openCyber().
// Returns { destroy() }. No reads, writes or exports are initiated on mount.
(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./ncscQuestionnaire'));
    else root.NoFriesBoardReports = factory(root.NoFriesNcscQuestionnaire);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (questionnaire) {
    'use strict';
    const disclaimer = 'This is a self-assessment that has not been independently verified.';
    const nz = { timeZone: 'Pacific/Auckland' };
    const dateFormat = new Intl.DateTimeFormat('en-NZ', { ...nz, dateStyle: 'long' });
    const savedDate = new Intl.DateTimeFormat('en-NZ', { ...nz, day: 'numeric', month: 'short', year: 'numeric' });
    const timeFormat = new Intl.DateTimeFormat('en-NZ', { ...nz, hour: 'numeric', minute: '2-digit' });
    const dayFormat = new Intl.DateTimeFormat('sv-SE', { ...nz, year: 'numeric', month: '2-digit', day: '2-digit' });
    const text = value => typeof value === 'string' ? value.trim() : '';
    const validCheck = row => row && text(row.assessmentId) && (!row.status || row.status === 'submitted');
    function checkDate(row) {
        const at = Date.parse(row.submittedAt);
        return Number.isFinite(at) ? dateFormat.format(at) : 'Date unavailable';
    }
    function scoreOf(row) {
        const score = row?.score;
        if (score?.kind === 'range' && Number.isFinite(score.lower) && Number.isFinite(score.upper) &&
            score.lower >= 0 && score.lower <= score.upper && score.upper <= 100) return score;
        if (score?.kind === 'points' && Number.isFinite(score.value) && Number.isFinite(score.max) &&
            score.value >= 0 && score.max > 0 && score.value <= score.max) return score;
        return null;
    }
    function scoreLabel(score) {
        if (!score) return 'Score unavailable';
        if (score.kind === 'points') return score.value + ' of ' + score.max + ' points';
        return (score.lower === score.upper ? score.lower : score.lower + '–' + score.upper) + '%';
    }
    function change(latest, previous) {
        if (!previous) return 'This is the first submitted check.';
        const current = scoreOf(latest), prior = scoreOf(previous);
        if (!current || !prior || !text(latest.framework) || latest.framework !== previous.framework ||
            current.kind !== prior.kind || current.max !== prior.max) return 'The two checks have no comparable score.';
        const range = current.kind === 'range';
        const delta = Number(((range ? current.lower - prior.lower : current.value - prior.value).toFixed(2)));
        const subject = range ? 'The share reported in place' : 'The score';
        const unit = (range ? 'percentage point' : 'point') + (Math.abs(delta) === 1 ? '' : 's');
        const movement = delta === 0 ? ' is unchanged' : (delta > 0 ? ' rose by ' : ' fell by ') + Math.abs(delta) + ' ' + unit;
        return subject + movement + ' since the previous check (' + scoreLabel(prior) + ').';
    }
    function planLines(plan, now) {
        if (!Array.isArray(plan)) return ['Plan progress and review dates are unavailable.'];
        const delays = plan.filter(action => action.status !== 'completed' && action.isOverdue === true).length;
        const labels = [['completed', 'done'], ['in_progress', 'in progress'], ['open', 'not started'], ['blocked', 'blocked']];
        const counts = labels.map(([status, label]) => [plan.filter(action => action.status === status).length, label]);
        const progress = counts.filter(([count, label]) => count || label !== 'blocked').map(pair => pair.join(' ')).join(', ');
        const today = new Date(now ?? Date.now());
        const lines = [progress + '. ' + delays + ' overdue.'];
        if (Number.isNaN(today.getTime())) return lines.concat('Review dates are unavailable.');
        const day = dayFormat.format(today);
        const due = plan.filter(action => action.status === 'completed' && action.completion?.nextReviewDate &&
            action.completion.nextReviewDate <= day).length;
        return lines.concat(due === 1 ? '1 review is due.' : due + ' reviews are due.');
    }

    function mount(root, options = {}) {
        const doc = root.ownerDocument, win = doc.defaultView;
        function node(tag, value, classes) {
            const el = doc.createElement(tag);
            if (value) el.textContent = value;
            if (classes) el.className = classes;
            return el;
        }
        const page = node('div', '', 'dashboard-intro');
        // Scope the existing dashboard ink tokens to this paper.
        page.style.setProperty('--dashboard-ink', '#261f17');
        page.style.setProperty('--dashboard-muted', '#4b3a24');
        root.replaceChildren(page);
        const controller = { destroy() { page.remove(); } };
        function button(label, fn, primary = false) {
            const el = node('button', label, primary ? 'dashboard-button' : 'dashboard-button dashboard-button-secondary');
            el.type = 'button';
            el.disabled = !fn;
            el.addEventListener('click', () => { if (fn && root.contains(page)) fn(); });
            return el;
        }
        const unique = new Map();
        for (const row of [...(options.submitted || []), options.previous, options.latest]) {
            if (validCheck(row)) unique.set(row.assessmentId, row);
        }
        const at = row => Number.isFinite(Date.parse(row.submittedAt)) ? Date.parse(row.submittedAt) : -Infinity;
        const history = Array.from(unique.values()).sort((a, b) => at(b) - at(a) ||
            Number(b.assessmentId === options.latest?.assessmentId) - Number(a.assessmentId === options.latest?.assessmentId) ||
            a.assessmentId.localeCompare(b.assessmentId));
        const latest = validCheck(options.latest) ? options.latest : history[0];
        const savedChecks = options.savedChecks || [];
        const unavailable = 'Some saved checks could not load. Reopen Board Reports to try again.';
        if (!latest && !savedChecks.length) {
            const empty = node('section', '', 'ncsc-scorecard');
            empty.append(node('h2', 'Board reports'), node('p', 'Submit a cyber check to build your first board report.'));
            if (options.checksUnavailable) empty.append(node('p', unavailable, 'dashboard-muted'));
            if (typeof options.openCyber === 'function') empty.append(button('Open Cyber Security', () => options.openCyber(), true));
            page.append(empty);
            return controller;
        }
        const previous = history.find(row => row.assessmentId !== latest?.assessmentId &&
            Number.isFinite(at(row)) && at(row) <= at(latest));
        const issuedLabels = new Map();
        const occurrences = new Map();
        for (const row of history) {
            const stamp = Number.isFinite(at(row)) ? new Date(at(row)).toISOString().replace(/:/g, '-') : 'undated';
            const count = (occurrences.get(stamp) || 0) + 1;
            occurrences.set(stamp, count);
            issuedLabels.set(row.assessmentId, stamp + (count > 1 ? '-' + count : ''));
        }
        const paper = node('article', '', 'board-paper ncsc-scorecard');
        const summary = [];
        function line(parent, tag, value, classes) {
            parent.append(node(tag, value, classes));
            summary.push(value);
        }
        const header = node('header');
        line(header, 'h2', 'Board summary');
        const byline = [text(options.organisationName), ...(latest ? [text(latest.framework), checkDate(latest)] : [])].filter(Boolean);
        if (byline.length) line(header, 'p', byline.join(' · '), 'dashboard-muted');
        paper.append(header);
        if (latest) {
            const score = scoreOf(latest);
            line(paper, 'p', latest.headline?.headline || scoreLabel(score), 'ncsc-result-value');
            if (latest.headline?.note) line(paper, 'p', latest.headline.note);
            else if (!latest.headline && score?.kind === 'range') {
                line(paper, 'p', score.lower === score.upper ? 'Reported in place.' :
                    'The lower figure is the share reported in place. The upper figure includes answers still to confirm.');
            }
            line(paper, 'p', change(latest, previous));
        }
        if (savedChecks.length) {
            line(paper, 'h3', 'Saved checks');
            const list = node('ul');
            for (const check of savedChecks) {
                line(list, 'li', check.label + ': ' + check.headline + ' · ' + savedDate.format(new Date(check.updatedAt)));
            }
            paper.append(list);
        }
        if (options.checksUnavailable) line(paper, 'p', unavailable, 'dashboard-muted');
        if (latest) {
            line(paper, 'h3', 'What needs attention first');
            const gaps = Array.isArray(latest.gaps) && latest.gaps.filter(gap => text(gap?.title)).slice(0, 5);
            if (gaps?.length) {
                const list = node('ol');
                for (const gap of gaps) {
                    const action = text(gap.itemId) && Array.isArray(options.plan) && options.plan.find(row => row.itemId === gap.itemId);
                    const parts = [text(gap.title)];
                    if (action) {
                        if (text(action.ownerLabel)) parts.push('Owner: ' + text(action.ownerLabel));
                        else if (action.ownerSubjectKey) parts.push('Assigned in Improvement Plan');
                        if (action.dueDate) parts.push('Due ' + dateFormat.format(new Date(action.dueDate + 'T00:00:00Z')));
                    }
                    line(list, 'li', parts.join(' · '));
                }
                paper.append(list);
            } else line(paper, 'p', gaps ? 'No priority gaps identified in this check.' : 'Gap details are unavailable.');
            line(paper, 'h3', 'Improvement Plan');
            for (const value of planLines(options.plan, options.now)) line(paper, 'p', value);
        }
        const footer = node('footer');
        line(footer, 'p', disclaimer, 'dashboard-muted');
        paper.append(footer);

        const status = node('p', '', 'dashboard-muted');
        status.setAttribute('role', 'status');
        const copy = node('textarea', '', 'ncsc-textarea');
        copy.hidden = true;
        copy.readOnly = true;
        copy.setAttribute('aria-label', 'Board summary to copy');
        copy.value = summary.join('\n');
        function copyPaper() {
            const reveal = () => { copy.hidden = false; };
            if (questionnaire?.copySummary) return questionnaire.copySummary(win, copy, status, reveal);
            const select = () => {
                if (!root.contains(page)) return;
                reveal();
                copy.focus();
                copy.select();
                status.textContent = 'Summary selected. Press Ctrl+C or Cmd+C to copy it.';
            };
            if (!win.navigator.clipboard?.writeText) return select();
            win.navigator.clipboard.writeText(copy.value).then(() => { status.textContent = 'Summary copied.'; }, select);
        }
        function printPaper() {
            if (questionnaire?.printOnly) return questionnaire.printOnly(win, paper);
            // The component can also run alone. Print a copy with the existing A4 rules.
            const sheet = paper.cloneNode(true);
            sheet.classList.add('picture-print-only');
            const siblings = Array.from(doc.body.children).filter(el => !el.classList.contains('picture-print-hide'));
            siblings.forEach(el => el.classList.add('picture-print-hide'));
            doc.body.append(sheet);
            try { win.print(); } finally {
                sheet.remove();
                siblings.forEach(el => el.classList.remove('picture-print-hide'));
            }
        }
        const controls = node('div', '', 'ncsc-actions');
        controls.append(button('Copy board summary', copyPaper),
            button('Print board summary', typeof win.print === 'function' && printPaper));
        if (latest && typeof options.openShare === 'function') controls.append(button('Share a read-only link', () => options.openShare(latest.assessmentId)));
        const current = node('div');
        current.append(paper, controls, copy, status);
        page.append(current);
        if (!latest) return controller;
        const past = node('section', '', 'ncsc-scorecard');
        past.append(node('h2', 'Detailed assessment report'));
        const list = node('ul', '', 'dashboard-attention-list');
        const groupLabel = row => checkDate(row) + ' · ' + (text(row.framework) || 'Framework unavailable');
        const totals = new Map();
        for (const row of history) {
            const key = groupLabel(row);
            totals.set(key, (totals.get(key) || 0) + 1);
        }
        const remaining = new Map(totals);
        let selected = latest;
        if (history.length > 1) past.append(node('p', 'Choose a submitted check to download.'));
        for (const row of history) {
            const item = node('li', '', 'dashboard-attention-item');
            let label = groupLabel(row);
            const total = totals.get(label);
            if (total > 1) {
                const index = remaining.get(label);
                remaining.set(label, index - 1);
                const time = Number.isFinite(at(row)) ? ' · ' + timeFormat.format(at(row)) + ' NZ time' : '';
                label += time + ' · Report ' + index + ' of ' + total;
            }
            if (row.assessmentId === latest.assessmentId) label += ' · Current report';
            if (history.length > 1) {
                const choice = node('label');
                const radio = node('input');
                radio.type = 'radio';
                radio.name = 'board-assessment';
                radio.checked = row.assessmentId === latest.assessmentId;
                radio.addEventListener('change', () => { if (radio.checked) selected = row; });
                choice.append(radio, node('span', label));
                item.append(choice);
            } else item.append(node('h3', label));
            if (row.headline || scoreOf(row)) item.append(node('p', row.headline?.headline || scoreLabel(scoreOf(row))));
            list.append(item);
        }
        past.append(list, button('Download detailed assessment report', typeof options.downloadReport === 'function' &&
            (() => options.downloadReport(selected.assessmentId, issuedLabels.get(selected.assessmentId))), true));
        page.classList.add('dashboard-overview-grid');
        page.append(past);
        return controller;
    }
    return Object.freeze({ mount });
}));
