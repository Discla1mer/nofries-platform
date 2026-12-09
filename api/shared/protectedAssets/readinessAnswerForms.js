// Presentation adapters for the saved-answer rows. The underlying check keeps ownership
// of its values, save operation, feedback and any separately mounted workflow.
(function (root) {
    'use strict';
    const make = (tag, text, className) => {
        const element = document.createElement(tag);
        if (text !== undefined) element.textContent = text;
        if (className) element.className = className;
        return element;
    };
    let nextGroup = 0;
    function segments(select, question) {
        const label = select.closest('label');
        const field = make('fieldset', undefined, 'answer-question');
        const choices = make('div', undefined, 'answer-segments');
        field.append(make('legend', question.prompt), choices);
        field.disabled = select.disabled;
        const name = 'readiness-answer-' + (++nextGroup);
        // #1449: an unanswered question shows no chip as chosen. "Clear answer" comes
        // last and appears only once there is a saved value, so an editor can still clear it.
        const options = Array.from(select.options);
        options.sort((a, b) => Number(a.value === '') - Number(b.value === ''));
        for (const option of options) {
            const item = make('label', undefined, option.value === '' ? 'answer-clear' : undefined);
            const input = make('input');
            input.type = 'radio';
            input.name = name;
            input.value = option.value;
            item.append(input, make('span', option.value === '' ? 'Clear answer' : option.textContent));
            choices.append(item);
        }
        sync(field, select);
        choices.addEventListener('change', event => {
            if (select.disabled || !event.target.checked) return;
            select.value = event.target.value;
            select.dispatchEvent(new Event('change'));
            const cleared = select.value === '';
            sync(field, select);
            if (cleared) choices.querySelector('input')?.focus();
        });
        label.replaceWith(field);
        return field;
    }
    function sync(field, select) {
        for (const radio of field.querySelectorAll('input')) radio.checked = radio.value !== '' && radio.value === select.value;
        const clear = field.querySelector('.answer-clear');
        if (clear) clear.hidden = select.value === '';
    }
    function explain(field, nodes) {
        const details = make('details', undefined, 'answer-guidance');
        details.append(make('summary', 'Why this matters'), ...nodes);
        field.after(details);
    }
    function present(host, kind, questions) {
        const section = host.firstElementChild;
        const byPrompt = new Map(questions.map(q => [q.prompt, q]));
        const rows = [];
        const savedFields = [];
        const scopeHelpers = [];
        const groups = new Map();
        const cards = [];
        for (const label of section.querySelectorAll('label.dashboard-field')) {
            const select = label.querySelector(':scope > select');
            const question = byPrompt.get(label.firstChild?.textContent);
            if (!select || !question) continue;
            const group = label.closest('details');
            const card = label.closest('.improvement-action-card');
            const field = segments(select, question);
            if (question.transient) {
                scopeHelpers.push({ select, field });
                continue;
            }
            savedFields.push(field);
            if (card && kind === 'nz') {
                const notes = [...card.children].filter(el => el.matches('p, a'));
                explain(field, notes);
            } else if (question.action) {
                const notes = [make('p', question.action)];
                if (kind === 'au' && question.id === 'ndb') {
                    const source = field.parentElement.previousElementSibling;
                    if (source?.matches('a') && source.previousElementSibling?.matches('p')) notes.push(source.previousElementSibling, source);
                }
                explain(field, notes);
            }
            if (question.id === 'scope') continue;
            rows.push(select);
            if (card) cards.push({ card, select, title: card.querySelector('h3')?.textContent || question.prompt });
            if (group) {
                group.open = true;
                if (!groups.has(group)) {
                    const summary = group.querySelector('summary');
                    const title = summary.textContent.trim();
                    const count = make('span', '', 'answer-section-count');
                    summary.append(count);
                    groups.set(group, { count, fields: [], title });
                }
                groups.get(group).fields.push(select);
            }
        }
        if (!rows.length) return;
        section.classList.add('readiness-answer-form');
        if (kind === 'nz') {
            const grid = section.querySelector('.ncsc-result-metrics');
            grid.classList.add('answer-column');
            // Move only the two free, collapsed helpers; paid panels retain their own lifecycle.
            const helpers = [...section.children].filter(el => el.matches('details') &&
                ['Privacy officer guide: map a system', 'Check a new supplier or AI tool'].includes(el.querySelector('summary')?.textContent));
            grid.after(...helpers);
        }
        const bar = make('div', undefined, 'answer-save-bar');
        const total = make('span');
        bar.append(total);
        const save = [...section.querySelectorAll('button')].find(button => button.textContent === 'Save answers');
        if (save) {
            bar.append(save);
            const feedback = [...section.children].findLast(el => el.matches('p[role="status"]'));
            if (feedback) bar.append(feedback);
        }
        const scrollRegion = make('div', undefined, 'answer-scroll-region');
        scrollRegion.append(...section.childNodes);
        section.append(scrollRegion, bar);
        const answered = fields => fields.filter(field => field.value !== '').length;
        function progress(fields) {
            return answered(fields) + ' of ' + fields.length + ' answered';
        }
        // Dashboard declutter (Joel, 10 Dec 2026): a map of the sections with a bar each, and one
        // section open at a time, instead of every section open down one long page.
        const chips = new Map();
        if (groups.size > 1) {
            const map = make('nav', undefined, 'answer-section-map');
            map.setAttribute('aria-label', 'Sections');
            const list = make('ol');
            const choose = target => {
                for (const group of groups.keys()) group.open = group === target;
                refresh();
                target.querySelector('summary')?.focus({ preventScroll: true });
                target.scrollIntoView({ block: 'start' });
            };
            for (const [group, entry] of groups) {
                const item = make('li');
                const chip = make('button', undefined, 'answer-section-chip');
                chip.type = 'button';
                const bar = make('span', undefined, 'answer-section-bar');
                bar.setAttribute('aria-hidden', 'true');
                const fill = make('span');
                bar.append(fill);
                const count = make('span', '', 'answer-section-chip-count');
                chip.append(make('span', entry.title, 'answer-section-chip-title'), bar, count);
                chip.addEventListener('click', () => choose(group));
                group.addEventListener('toggle', () => { if (group.open) refresh(); });
                item.append(chip);
                list.append(item);
                chips.set(group, { chip, fill, count });
            }
            map.append(list);
            // The map lists every section, so closed sections are not repeated below it;
            // each open section ends with a step to the next one.
            const ordered = [...groups.keys()];
            ordered.forEach((group, index) => {
                group.classList.add('answer-mapped');
                const following = ordered[index + 1];
                if (!following) return;
                const next = make('button', 'Next: ' + groups.get(following).title, 'dashboard-button dashboard-button-secondary answer-section-next');
                next.type = 'button';
                next.addEventListener('click', () => choose(following));
                group.append(next);
            });
            groups.keys().next().value.before(map);
            // Open the first section that still has questions to answer.
            const start = [...groups].find(([, entry]) => answered(entry.fields) < entry.fields.length)?.[0] || groups.keys().next().value;
            for (const group of groups.keys()) group.open = group === start;
        }
        // Dashboard declutter (Joel, 10 Dec 2026): a check without sections (NZ privacy) gets one dot
        // per question, coloured by the saved answer, in place of reading down 16 separate cards.
        const dots = [];
        if (groups.size <= 1 && cards.length > 6) {
            const map = make('nav', undefined, 'answer-dot-map');
            map.setAttribute('aria-label', 'Questions');
            const list = make('ol');
            for (const entry of cards) {
                entry.card.classList.add('answer-compact-card');
                const item = make('li');
                const dot = make('button', undefined, 'answer-dot');
                dot.type = 'button';
                dot.append(make('span', entry.title.split(' · ')[0], 'answer-dot-label'));
                dot.addEventListener('click', () => {
                    entry.card.scrollIntoView({ block: 'center' });
                    entry.card.querySelector('input')?.focus({ preventScroll: true });
                });
                item.append(dot);
                list.append(item);
                dots.push({ dot, entry });
            }
            const legend = make('p', undefined, 'answer-dot-legend');
            legend.setAttribute('aria-hidden', 'true');
            for (const [value, text] of [['yes', 'Yes'], ['partly', 'Partly'], ['no', 'No'], ['unknown', 'Not sure'], ['', 'Unanswered']]) {
                const key = make('span', text);
                key.dataset.answer = value;
                legend.append(key);
            }
            map.append(list, legend);
            cards[0].card.parentElement.before(map);
        }
        function refresh() {
            for (const { dot, entry } of dots) {
                dot.dataset.answer = entry.select.value;
                const chosen = entry.select.selectedOptions?.[0]?.textContent || 'Unanswered';
                dot.setAttribute('aria-label', entry.title + ': ' + (entry.select.value ? chosen : 'Unanswered'));
            }
            // Changing turnover can clear the transient exception choice in the coverage guide.
            for (const { select, field } of scopeHelpers) sync(field, select);
            for (const [group, { fields, count, title }] of groups) {
                count.textContent = progress(fields);
                const chip = chips.get(group);
                if (!chip) continue;
                const done = answered(fields);
                chip.fill.style.width = (fields.length ? done / fields.length * 100 : 0) + '%';
                chip.count.textContent = done + '/' + fields.length;
                chip.chip.setAttribute('aria-label', title + ': ' + progress(fields));
                if (group.open) chip.chip.setAttribute('aria-current', 'step'); else chip.chip.removeAttribute('aria-current');
                chip.chip.classList.toggle('answer-section-done', fields.length > 0 && done === fields.length);
            }
            total.textContent = progress(rows);
        }
        section.addEventListener('change', refresh);
        refresh();
        return { savedFields, section, destroy() {} };
    }

    function adapter(kind, component, questions) {
        return { mount(host, options) {
            let form;
            const save = async payload => {
                for (const field of form?.savedFields || []) field.disabled = true;
                try {
                    const result = await options.save(payload);
                    if (form && result !== false) requestAnimationFrame(() => {
                        if (!host.isConnected) return;
                        const fallback = kind === 'e8' ? form.section.querySelector('.answer-scroll-region > p:nth-of-type(2)') :
                            [...form.section.querySelectorAll('h3')].find(h => h.textContent === (kind === 'nz' ? 'Suggested next steps' : 'Next steps'));
                        const headline = host.closest('main')?.querySelector('.check-headline') || fallback;
                        if (headline) {
                            headline.tabIndex = -1;
                            headline.focus({ preventScroll: true });
                            headline.scrollIntoView({ block: 'center' });
                        }
                    });
                    return result;
                } finally {
                    for (const field of form?.savedFields || []) field.disabled = false;
                }
            };
            const handle = component.mount(host, typeof options.save === 'function' ? { ...options, save } : options);
            // The signed-in shell already supplies the page title above these answers.
            if (options.pageHeading) host.firstElementChild?.querySelector(':scope > h2')?.remove();
            form = present(host, kind, questions);
            return { destroy() { form?.destroy(); handle?.destroy?.(); } };
        } };
    }
    root.NoFriesEssentialEightForm = adapter('e8', root.NoFriesEssentialEight, root.NoFriesEssentialEightMl1Content.groups.flatMap(group => group.questions));
    root.NoFriesNzPrivacyForm = adapter('nz', root.NoFriesNzPrivacy, root.NoFriesNzPrivacyContent.questions);
    root.NoFriesAuPrivacyForm = adapter('au', root.NoFriesAuPrivacyCheck, [
        { prompt: 'What was your highest annual turnover?', transient: true },
        { prompt: 'Does a small-business exception apply?', transient: true },
        { id: 'scope', prompt: 'Your assessment of federal coverage' }, ...root.NoFriesAuPrivacyCheckContent.questions
    ]);
}(globalThis));
