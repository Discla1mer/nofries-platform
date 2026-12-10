(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory(require('../tools/aiUseCheckContent'), require('./checkHeadlines'));
    else root.NoFriesAiUseCheck = factory(root.NoFriesAiUseCheckContent, root.NoFriesCheckHeadlines);
}(globalThis, function (content, headlines) {
    'use strict';
    const { questions, score, guidance } = content;
    const choices = { '': 'Unanswered', yes: 'Yes', partly: 'Partly', no: 'No', not_sure: 'Not sure' };
    const statuses = { open: 'Open', in_progress: 'In progress', completed: 'Done' };
    const cardClass = 'dashboard-panel improvement-action-card';
    // Show a saved YYYY-MM-DD due date as "20 Dec 2026", the date itself in any time zone.
    const dateFormat = new Intl.DateTimeFormat('en-NZ', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    const shownDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z'))
        ? dateFormat.format(new Date(value + 'T00:00:00Z')) : value;
    // The host passes and saves the whole {version, answers, actions} payload.
    function mount(root, { answers = {}, canWrite, save, requestHelp, layout, pageHeading }) {
        let record = { version: 1, ...answers };
        const writable = canWrite === true && typeof save === 'function';
        function node(tag, text, className) {
            const el = root.ownerDocument.createElement(tag);
            if (text != null) el.textContent = text;
            if (className) el.className = className;
            return el;
        }
        const section = node('section', null, 'work-queue-blocked-reason');
        const message = node('p', '', 'work-queue-checked');
        message.setAttribute('role', 'status');
        root.replaceChildren(section);
        function button(label, run, secondary = false) {
            const el = node('button', label, 'dashboard-button' + (secondary ? ' dashboard-button-secondary' : ''));
            el.type = 'button';
            el.addEventListener('click', () => { if (!section.inert && root.contains(el)) run(); });
            return el;
        }
        function field(parent, label, value, options, type = 'text') {
            const wrap = node('label', label, 'dashboard-field');
            const el = node(options ? 'select' : 'input');
            if (options) {
                for (const [key, name] of Object.entries(options)) {
                    const option = node('option', name);
                    option.value = key;
                    el.append(option);
                }
            } else el.type = type;
            el.value = value ?? '';
            el.disabled = !writable;
            wrap.append(el);
            parent.append(wrap);
            return el;
        }
        async function persist(next) {
            section.inert = true;
            message.textContent = 'Saving…';
            try {
                if (await save(next) === false) throw new Error();
                if (!root.contains(section)) return;
                record = next;
                section.inert = false;
                results(true);
                message.textContent = 'Changes saved.';
            } catch {
                message.textContent = 'Could not save your changes. Try again.';
            } finally { section.inert = false; }
        }
        function start(title, focus) {
            const heading = title === 'AI use check' && pageHeading ? pageHeading : node('h2', title);
            heading.tabIndex = -1;
            section.replaceChildren();
            if (heading !== pageHeading) section.append(heading);
            message.textContent = '';
            if (focus) heading.focus();
        }
        function questionnaire(focus) {
            start('AI use check', focus);
            const grid = node('div', null, 'ncsc-result-metrics ai-answer-list');
            // Dashboard declutter (Joel, 10 Dec 2026): answer chips instead of a drop-down per card,
            // and one dot per question coloured by the answer, with the count beside it.
            const tally = node('div', null, 'ai-answer-tally');
            const dots = node('ol', null, 'ai-answer-dots');
            dots.setAttribute('aria-hidden', 'true');
            const count = node('p', '', 'ai-answer-count');
            tally.append(dots, count);
            const syncs = [];
            const refresh = () => {
                syncs.forEach(sync => sync());
                const answered = fields.filter(([, el]) => el.value).length;
                count.textContent = answered + ' of ' + fields.length + ' answered';
            };
            const fields = questions.map(q => {
                const card = node('div', null, cardClass + ' dashboard-profile-form ai-answer-card');
                grid.append(card);
                const select = field(card, q.prompt, record.answers?.[q.id], choices);
                select.classList.add('ai-answer-select');
                const dot = node('li');
                dots.append(dot);
                const chips = node('div', null, 'ai-answer-chips');
                chips.setAttribute('role', 'group');
                chips.setAttribute('aria-label', q.prompt);
                const buttons = Object.entries(choices).filter(([key]) => key).map(([key, name]) => {
                    const chip = node('button', name, 'ai-answer-chip');
                    chip.type = 'button';
                    chip.disabled = !writable;
                    chip.addEventListener('click', () => {
                        if (!writable || section.inert) return;
                        select.value = select.value === key ? '' : key;
                        refresh();
                    });
                    chips.append(chip);
                    return [key, chip];
                });
                syncs.push(() => {
                    for (const [key, chip] of buttons) chip.setAttribute('aria-pressed', String(select.value === key));
                    dot.dataset.answer = select.value;
                });
                select.addEventListener('change', refresh);
                card.append(chips);
                return [q.id, select];
            });
            refresh();
            section.append(tally);
            const controls = node('div', null, 'ncsc-actions');
            if (writable) controls.append(button('Save answers', () => persist({ ...record,
                answers: Object.fromEntries(fields.filter(([, el]) => el.value).map(([id, el]) => [id, el.value])),
                actions: { ...record.actions } })));
            // #1506: before anything is saved there are no results to go back to.
            if (!writable || Object.keys(record.answers || {}).length) controls.append(button(writable ? 'Back to saved results' : 'View results', () => results(true), true));
            section.append(grid, controls, message);
        }
        function gapCard({ questionId, title, nextStep }) {
            const card = node('article', null, cardClass);
            const action = record.actions?.[questionId] || {};
            card.append(node('h4', title), node('p', 'Your answer: ' + choices[record.answers[questionId]], 'work-queue-checked'),
                node('p', nextStep));
            if (action.owner || action.status || action.dueDate) card.append(node('p',
                [statuses[action.status || 'open'], action.owner, action.dueDate && 'Due ' + shownDate(action.dueDate)].filter(Boolean).join(' · '), 'work-queue-checked'));
            if (writable) card.append(button('Edit action', () => {
                start(title, true);
                const form = node('div', null, cardClass + ' dashboard-profile-form');
                const owner = field(form, 'Owner', action.owner);
                const status = field(form, 'Status', action.status || 'open', statuses);
                const date = field(form, 'Due date', action.dueDate, null, 'date');
                const controls = node('div', null, 'na-review-actions');
                controls.append(button('Save action', () => persist({ ...record, actions: { ...record.actions,
                    [questionId]: { owner: owner.value.trim(), status: status.value, dueDate: date.value || null } } })),
                    button('Cancel', () => results(true), true));
                form.append(controls);
                section.append(form, message);
            }, true));
            return card;
        }
        function results(focus) {
            const result = score(record.answers);
            start('Results', focus);
            const headline = headlines.practices('ai_governance', questions, record.answers);
            const summary = headline ? headlines.card(root.ownerDocument, headline) : node('div');
            summary.append(button(writable ? 'Edit answers' : 'View answers', () => questionnaire(true)));
            section.append(summary);
            const remainingGaps = result.gaps.slice();
            if (layout === 'action-first' && remainingGaps.length) {
                section.append(node('h3', 'Start here'), gapCard(remainingGaps.shift()));
            }
            if (remainingGaps.length) {
                const grid = node('div', null, 'ncsc-result-metrics');
                grid.append(...remainingGaps.map(gapCard));
                section.append(node('h3', layout === 'action-first' ? 'Other next steps' : 'Next steps'), grid);
            } else if (!result.gaps.length) section.append(node('p', result.answered ? 'No gaps in the answers so far.' : 'Answer a question to see your next steps.'));
            if (typeof requestHelp === 'function') {
                const help = node('div', null, 'ncsc-actions');
                help.append(button('Ask No Fries for help with AI', async () => {
                    section.inert = true;
                    try { await requestHelp(); }
                    catch { message.textContent = 'Could not open the help request. Try again.'; }
                    finally { section.inert = false; }
                }, true));
                section.append(help);
            }
            const sources = node('details');
            sources.append(node('summary', 'About this check'), node('p',
                'Yes earns full points, Partly earns half, and No or Not sure earns none. Unanswered questions are left out.'),
                node('p', guidance, 'work-queue-checked'));
            section.append(sources, message);
        }
        if (writable && !score(record.answers).answered) questionnaire(false);
        else results(false);
    }
    return { mount };
}));
