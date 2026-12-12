// mount(root, options) displays host-projected, submitted checks only.
// latest and previous: optional check objects. submitted: checks in any order (including latest).
// Check: { assessmentId, submittedAt (ISO), framework (display name), status? ('submitted'),
//   score, gaps: [{ title, itemId? }] (already ranked) }. Only compare scores from the same framework.
// score: { kind: 'range', lower, upper } in percent, { kind: 'points', value, max }, or null.
// The host passes a range only when there are enough answers to estimate it. Nothing is rescored.
// plan: current actions [{ itemId, ownerLabel?, ownerSubjectKey?, dueDate?, status: 'completed'|'in_progress'|'blocked'|'open', isOverdue,
//   completion?: { nextReviewDate: 'YYYY-MM-DD' } }], or null when unavailable.
// planMissing: optional true when the read worked but the latest check has no plan yet.
// savedChecks: eligible saved tool results { label, headline, updatedAt }; checksUnavailable: optional partial-read notice.
// now: optional ISO timestamp or Date for NZ review dates. organisationName: optional display text.
// preparedBy: optional { name, role } saved under "Add your details" (#1529), shown as "Prepared by".
// live: optional true when each framework's assessment is one live record (#948). latest is then the current
//   record, dated by its answers; movement compares with trend, the latest result of each NZ day
//   [{ at, lower, upper }] oldest first (null when unavailable). Earlier versions sit under Change history.
// Host actions: optional downloadSummary(html), downloadReport(assessmentId, issuedLabel), optional openShare(assessmentId), openCyber() and openPlan().
// Returns { destroy() }. No reads, writes or exports are initiated on mount.
(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./ncscQuestionnaire'), require('./evidenceRegister'), require('./organisationPicture'), require('./checkHeadlines'));
    else root.NoFriesBoardReports = factory(root.NoFriesNcscQuestionnaire, root.NoFriesEvidenceRegister, root.NoFriesOrganisationPicture, root.NoFriesCheckHeadlines);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (questionnaire, evidence, picture, headlines) {
    'use strict';
    const disclaimer = 'This is a self-assessment that has not been independently verified.';
    const nz = { timeZone: 'Pacific/Auckland' };
    const dateFormat = new Intl.DateTimeFormat('en-NZ', { ...nz, dateStyle: 'long' });
    const savedDate = new Intl.DateTimeFormat('en-NZ', { ...nz, day: 'numeric', month: 'short', year: 'numeric' });
    const timeFormat = new Intl.DateTimeFormat('en-NZ', { ...nz, hour: 'numeric', minute: '2-digit' });
    const dayParts = new Intl.DateTimeFormat('en-NZ', { ...nz, year: 'numeric', month: '2-digit', day: '2-digit' });
    const shortDate = new Intl.DateTimeFormat('en-NZ', { ...nz, day: 'numeric', month: 'short' });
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
        // #1551 (#1506): the same whole numbers as the headline, so one check never shows 53.6% and 54%.
        const [lower, upper] = [score.lower, score.upper].map(headlines.wholePercent);
        return (lower === upper ? lower : lower + '–' + upper) + '%';
    }
    function change(latest, previous) {
        if (!previous) return 'This is the first submitted check.';
        const current = scoreOf(latest), prior = scoreOf(previous);
        if (!current || !prior || !text(latest.framework) || latest.framework !== previous.framework ||
            current.kind !== prior.kind || current.max !== prior.max) return 'The two checks have no comparable score.';
        const range = current.kind === 'range';
        const delta = range ? headlines.wholePercent(current.lower) - headlines.wholePercent(prior.lower) : Number((current.value - prior.value).toFixed(2));
        const subject = range ? 'The share reported in place' : 'The score';
        const unit = (range ? 'percentage point' : 'point') + (Math.abs(delta) === 1 ? '' : 's');
        const movement = delta === 0 ? ' is unchanged' : (delta > 0 ? ' rose by ' : ' fell by ') + Math.abs(delta) + ' ' + unit;
        return subject + movement + ' since the previous check (' + scoreLabel(prior) + ').';
    }
    // #1582: the NZ calendar day of a time, as YYYY-MM-DD, or '' when unknown.
    function nzDay(at) {
        if (!Number.isFinite(at)) return '';
        const parts = Object.fromEntries(dayParts.formatToParts(at).map(part => [part.type, part.value]));
        return parts.year + '-' + parts.month + '-' + parts.day;
    }
    // #1582: a correction is an edit to the same live record, so only answers from an earlier NZ day count as movement.
    function liveChange(latest, trend) {
        const current = scoreOf(latest), today = nzDay(Date.parse(latest.submittedAt));
        if (!Array.isArray(trend) || current?.kind !== 'range' || !today) return 'Movement since earlier answers is unavailable.';
        const earlier = trend.filter(point => Number.isFinite(point?.lower) && point.lower >= 0 && point.lower <= 100 &&
            nzDay(Date.parse(point.at)) && nzDay(Date.parse(point.at)) < today).pop();
        if (!earlier) return 'No answers from an earlier day to compare with yet.';
        const then = Date.parse(earlier.at), was = headlines.wholePercent(earlier.lower);
        const delta = headlines.wholePercent(current.lower) - was;
        const year = nzDay(then).slice(0, 4) === today.slice(0, 4) ? '' : ' ' + nzDay(then).slice(0, 4);
        const since = ' since your answers on ' + shortDate.format(then) + year + ' (' + was + '% in place then).';
        if (delta === 0) return 'No change' + since;
        return (delta > 0 ? 'Up ' : 'Down ') + Math.abs(delta) + ' point' + (Math.abs(delta) === 1 ? '' : 's') + since;
    }
    function planLines(plan, now, missing) {
        // #1449: a check with no plan yet is normal, not an error.
        if (!Array.isArray(plan)) return [missing === true ? 'No improvement plan for this check yet.' : 'Plan progress and review dates are unavailable.'];
        const delays = plan.filter(action => action.status !== 'completed' && action.isOverdue === true).length;
        const labels = [['completed', 'done'], ['in_progress', 'in progress'], ['open', 'not started'], ['blocked', 'blocked']];
        const counts = labels.map(([status, label]) => [plan.filter(action => action.status === status).length, label]);
        const progress = counts.filter(([count, label]) => count || label !== 'blocked').map(pair => pair.join(' ')).join(', ');
        const today = new Date(now ?? Date.now());
        const lines = [progress + '. ' + delays + ' overdue.'];
        if (Number.isNaN(today.getTime())) return lines.concat('Review dates are unavailable.');
        const review = evidence.reviewWindow(today);
        const due = plan.filter(action => action.status === 'completed' && review(action.completion?.nextReviewDate).due).length;
        return lines.concat((due === 1 ? '1 review is' : due + ' reviews are') + ' due in the next 30 days.');
    }

    function actionLine(action, title) {
        const owner = text(action.ownerLabel) || (action.ownerSubjectKey ? 'Assigned in Improvement Plan' : 'Unassigned');
        const due = action.dueDate ? 'Due ' + dateFormat.format(new Date(action.dueDate + 'T00:00:00Z')) : 'No due date';
        const statuses = { open: 'Not started', in_progress: 'In progress', blocked: 'Blocked', completed: 'Done' };
        return [title, 'Owner: ' + owner, due, statuses[action.status]].join(' · ');
    }

    const SUMMARY_CSS = `
body { margin: 0; background: #fffdf8; color: #261f17; font: 16px/1.45 Georgia, serif; }
article { max-width: 46rem; margin: auto; padding: clamp(1rem, 3vw, 2rem); overflow-wrap: anywhere; }
header { border-bottom: 1px solid #4b3a24; } footer { border-top: 1px solid #4b3a24; margin-top: 1.2em; }
.dashboard-muted { color: #4b3a24; font-size: 15px; } .ncsc-result-value { font-size: 1.5em; font-weight: bold; }
.board-paper-score { display: flex; align-items: center; gap: 1em; } .board-paper-score > svg { flex: 0 0 9em; width: 9em; height: auto; }
.score-band { font-weight: bold; } .score-band-low { color: #B83238; } .score-band-fair { color: #A85400; } .score-band-good { color: #2E844A; }
.board-paper-gaps li.board-paper-top::marker { color: #8a2b21; font-weight: bold; }
h2, h3 { break-after: avoid; } header, footer, li { break-inside: avoid; }
@page { size: A4; margin: 14mm; }
@media print { body { background: white; } article { max-width: none; margin: 0; padding: 0; } }
`;

    function summaryFile(paper) {
        const file = paper.ownerDocument.implementation.createHTMLDocument('Board summary');
        file.documentElement.lang = 'en-NZ';
        const charset = file.createElement('meta');
        charset.setAttribute('charset', 'utf-8');
        const viewport = file.createElement('meta');
        viewport.name = 'viewport';
        viewport.content = 'width=device-width, initial-scale=1';
        const policy = file.createElement('meta');
        policy.httpEquiv = 'Content-Security-Policy';
        policy.content = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
        file.head.prepend(charset, viewport, policy);
        file.body.append(file.importNode(paper, true));
        // Add the stylesheet as text: a <style> element built in this document would
        // inherit the dashboard's style-src 'self' policy and log a violation.
        return '<!doctype html>\n' + file.documentElement.outerHTML.replace('</head>', '<style>' + SUMMARY_CSS + '<\/style></head>');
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
        let planText = null;
        const summary = [];
        function line(parent, tag, value, classes) {
            parent.append(node(tag, value, classes));
            summary.push(value);
        }
        const header = node('header');
        line(header, 'h2', 'Board summary');
        const live = options.live === true;
        const asAt = row => (live ? 'Answers as at ' : '') + checkDate(row);
        const byline = [text(options.organisationName), ...(latest ? [text(latest.framework), asAt(latest)] : [])].filter(Boolean);
        if (byline.length) line(header, 'p', byline.join(' · '), 'dashboard-muted');
        // #1529: the same reference as the Results paper, so copies can be matched.
        if (latest && text(latest.assessmentId)) line(header, 'p', 'Assessment reference: ' + latest.assessmentId.slice(0, 8), 'dashboard-muted');
        // #1529: the same "Prepared by" line as the Results board summary, when details are saved.
        const author = text(options.preparedBy?.name) && text(options.preparedBy?.role) ? text(options.preparedBy.name) + ', ' + text(options.preparedBy.role) : '';
        if (latest && author) line(header, 'p', 'Prepared by: ' + author, 'dashboard-muted');
        paper.append(header);
        if (latest) {
            const score = scoreOf(latest);
            // Design review 9 Dec (#1461): the same pencil gauge as Results beside the figure. Decorative; the text carries it.
            const box = node('div', '', 'board-paper-score'), copyText = node('div');
            if (score?.kind === 'range' && picture?.charts) {
                // Mockup match (#1475): the figure sits inside the crayon arc.
                const spec = picture.charts.gaugeSpec(score.lower, score.upper, '', { value: headlines.wholePercent(score.lower) + '%', note: 'in place' });
                const gauge = picture.charts.draw(doc, spec);
                // Hide the text figure only when the gauge really draws it inside the arc.
                if (JSON.stringify(spec).includes('"data-centre"')) box.classList.add('has-gauge');
                gauge.removeAttribute('role'); gauge.removeAttribute('aria-label'); gauge.setAttribute('aria-hidden', 'true');
                box.append(gauge);
            }
            box.append(copyText); paper.append(box);
            line(copyText, 'p', latest.headline?.headline || scoreLabel(score), 'ncsc-result-value');
            const band = score?.kind === 'range' ? headlines.scoreBand(score.lower) : null;
            if (band) line(copyText, 'p', band.label, 'score-band score-band-' + band.key);
            if (latest.headline?.note) line(copyText, 'p', latest.headline.note);
            else if (!latest.headline && score?.kind === 'range') {
                line(copyText, 'p', score.lower === score.upper ? 'Reported in place.' :
                    'The lower figure is the share reported in place. The upper figure includes answers still to confirm.');
            }
            line(copyText, 'p', live ? liveChange(latest, options.trend) : change(latest, previous), 'board-paper-change');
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
            const gaps = Array.isArray(latest.gaps) && latest.gaps.filter(gap => text(gap?.title));
            function listLines(heading, tag, values, empty, top = 0) {
                line(paper, 'h3', heading);
                if (!values.length) return line(paper, 'p', empty);
                const list = node(tag, '', top ? 'board-paper-gaps' : '');
                values.forEach((value, index) => line(list, 'li', value, index < top ? 'board-paper-top' : ''));
                paper.append(list);
            }
            if (Array.isArray(options.plan)) {
                const ranked = new Map((gaps || []).filter(gap => text(gap.itemId)).map((gap, index) => [gap.itemId, { title: gap.title, index }]));
                const title = action => ranked.get(action.itemId)?.title || latest.controlTitles?.[action.controlId] ||
                    text(action.rationale?.suggestedAction) || 'Improvement action';
                const rank = action => ranked.get(action.itemId)?.index ?? Infinity;
                const open = options.plan.filter(action => action.status !== 'completed').sort((a, b) => rank(a) - rank(b));
                listLines('What needs attention first', 'ol', open.slice(0, 5).map(action => actionLine(action, title(action))),
                    'No open actions in this plan.', 2);
                // An amended check can have new gaps before a new plan is generated.
                const planned = new Set(options.plan.map(action => action.itemId));
                const unplanned = (gaps || []).filter(gap => !gap.itemId || !planned.has(gap.itemId));
                if (unplanned.length) listLines('Gaps without a plan action', 'ul', unplanned.slice(0, 5).map(gap => gap.title));
                const since = [], earlier = [];
                const submittedAt = Date.parse(latest.submittedAt);
                for (const action of options.plan) {
                    if (action.status !== 'completed') continue;
                    const group = Date.parse(action.completion?.at) >= submittedAt ? since : earlier;
                    group.push(actionLine(action, title(action)));
                }
                if (since.length) listLines('Done since this check', 'ul', since);
                if (earlier.length) listLines('Other completed actions', 'ul', earlier);
            } else {
                listLines('Priority gaps from this check', 'ol', (gaps || []).slice(0, 5).map(gap => gap.title),
                    gaps ? 'No priority gaps identified in this check.' : 'Gap details are unavailable.', 2);
            }
            const planBlock = node('div', '', 'board-paper-plan');
            line(planBlock, 'h3', 'Improvement Plan');
            planText = planLines(options.plan, options.now, options.planMissing);
            for (const value of planText) line(planBlock, 'p', value);
            paper.append(planBlock);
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
        if (typeof options.downloadSummary === 'function') {
            // Serialize the text-only paper before it is attached to the live document.
            const html = summaryFile(paper);
            controls.append(button('Download board summary', () => options.downloadSummary(html), true));
        }
        controls.append(button('Copy board summary', copyPaper),
            button('Print board summary', typeof win.print === 'function' && printPaper));
        if (latest && typeof options.openShare === 'function') controls.append(button('Share a read-only link', () => options.openShare(latest.assessmentId)));
        controls.classList.add('board-paper-actions');
        const icons = { 'Download board summary': 'download', 'Copy board summary': 'copy', 'Print board summary': 'print' };
        Array.from(controls.children).forEach(control => { if (icons[control.textContent]) control.dataset.icon = icons[control.textContent]; });
        const current = node('div', '', 'board-report-current');
        current.append(paper, controls, copy, status);
        page.append(current);
        if (!latest) return controller;
        const side = node('div', '', 'board-report-side');
        const past = node('section', '', 'ncsc-scorecard board-report-detail');
        past.append(node('h2', 'Detailed assessment report'));
        const list = node('ul', '', 'dashboard-attention-list');
        let selected = latest;
        function choice(row, label) {
            const item = node('li', '', 'dashboard-attention-item');
            if (history.length > 1) {
                const pick = node('label');
                const radio = node('input');
                radio.type = 'radio';
                radio.name = 'board-assessment';
                radio.checked = row.assessmentId === latest.assessmentId;
                radio.addEventListener('change', () => { if (radio.checked) selected = row; });
                pick.append(radio, node('span', label));
                item.append(pick);
            } else item.append(node('h3', label));
            if (row.headline || scoreOf(row)) item.append(node('p', row.headline?.headline || scoreLabel(scoreOf(row))));
            return item;
        }
        const time = row => Number.isFinite(at(row)) ? ' · ' + timeFormat.format(at(row)) + ' NZ time' : '';
        if (live) {
            // #1582: one report per framework, the current record; earlier versions stay under Change history.
            const currents = new Map([[text(latest.framework), latest]]);
            for (const row of history) if (!currents.has(text(row.framework))) currents.set(text(row.framework), row);
            const kept = new Set(Array.from(currents.values(), row => row.assessmentId));
            const earlier = history.filter(row => !kept.has(row.assessmentId));
            if (earlier.length) past.append(node('p', 'Download the current answers, or choose an earlier version under Change history.'));
            for (const row of currents.values()) list.append(choice(row, (text(row.framework) || 'Framework unavailable') + ' · ' + asAt(row)));
            past.append(list);
            if (earlier.length) {
                const changes = node('details', '', 'board-report-history');
                changes.append(node('summary', 'Change history (' + earlier.length + ' earlier version' + (earlier.length === 1 ? '' : 's') + ')'),
                    node('p', 'Each earlier version is kept as the answers stood when they were saved.', 'dashboard-muted'));
                const older = node('ul', '', 'dashboard-attention-list');
                const several = currents.size > 1;
                for (const row of earlier) older.append(choice(row, 'Saved ' + checkDate(row) + time(row) + (several ? ' · ' + (text(row.framework) || 'Framework unavailable') : '')));
                changes.append(older);
                past.append(changes);
            }
        } else {
            const groupLabel = row => checkDate(row) + ' · ' + (text(row.framework) || 'Framework unavailable');
            const totals = new Map();
            for (const row of history) {
                const key = groupLabel(row);
                totals.set(key, (totals.get(key) || 0) + 1);
            }
            const remaining = new Map(totals);
            if (history.length > 1) past.append(node('p', 'Choose a submitted check to download.'));
            for (const row of history) {
                let label = groupLabel(row);
                const total = totals.get(label);
                if (total > 1) {
                    const index = remaining.get(label);
                    remaining.set(label, index - 1);
                    label += time(row) + ' · Report ' + index + ' of ' + total;
                }
                if (row.assessmentId === latest.assessmentId) label += ' · Current report';
                list.append(choice(row, label));
            }
            past.append(list);
        }
        // Mockup match (#1475): say what the detailed report holds (its real sections).
        const inside = node('ul', '', 'board-report-inside');
        for (const value of ['Results for each framework area', 'Management follow-up prompts', 'Evidence state for every question', 'Scope and limitations'])
            inside.append(node('li', value));
        past.append(node('p', 'What the report includes:', 'board-report-inside-label'), inside, button('Download detailed assessment report', typeof options.downloadReport === 'function' &&
            (() => options.downloadReport(selected.assessmentId, issuedLabels.get(selected.assessmentId))), typeof options.downloadSummary !== 'function'));
        page.classList.add('dashboard-overview-grid', 'board-report-layout');
        side.append(past);
        // On screen the plan status is its own taped note beside the paper; the paper keeps it for print and copy.
        if (planText) {
            const note = node('section', '', 'ncsc-scorecard board-report-plan-note');
            note.append(node('h2', 'Improvement Plan'), ...planText.map(value => node('p', value)));
            if (typeof options.openPlan === 'function') note.append(button('Open Improvement Plan', () => options.openPlan()));
            side.append(note);
        }
        page.append(side);
        return controller;
    }
    return Object.freeze({ mount });
}));
