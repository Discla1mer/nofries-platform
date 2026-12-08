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
        // Keep Unanswered last and selectable so an editor can clear a saved value.
        const options = Array.from(select.options);
        options.sort((a, b) => Number(a.value === '') - Number(b.value === ''));
        for (const option of options) {
            const item = make('label');
            const input = make('input');
            input.type = 'radio';
            input.name = name;
            input.value = option.value;
            input.checked = select.value === option.value;
            item.append(input, make('span', option.textContent));
            choices.append(item);
        }
        choices.addEventListener('change', event => {
            if (select.disabled || !event.target.checked) return;
            select.value = event.target.value;
            select.dispatchEvent(new Event('change'));
        });
        label.replaceWith(field);
        return field;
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
            if (group) {
                group.open = true;
                if (!groups.has(group)) {
                    const count = make('span', '', 'answer-section-count');
                    group.querySelector('summary').append(count);
                    groups.set(group, { count, fields: [] });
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
        function progress(fields) {
            return fields.filter(field => field.value !== '').length + ' of ' + fields.length + ' answered';
        }
        function refresh() {
            // Changing turnover can clear the transient exception choice in the coverage guide.
            for (const { select, field } of scopeHelpers) {
                for (const radio of field.querySelectorAll('input')) radio.checked = radio.value === select.value;
            }
            for (const { fields, count } of groups.values()) count.textContent = progress(fields);
            total.textContent = progress(rows);
        }
        section.addEventListener('change', refresh);
        refresh();
        // Reserve a separate row at the bottom of the visible phone viewport, including
        // when the dashboard header and tabs still occupy part of that viewport.
        function fitViewport() {
            if (save && root.matchMedia('(max-width: 700px)').matches) {
                const height = root.innerHeight - Math.max(0, section.getBoundingClientRect().top);
                section.style.setProperty('--answer-frame-height', Math.max(160, height) + 'px');
            }
        }
        fitViewport();
        root.addEventListener('resize', fitViewport);
        root.addEventListener('scroll', fitViewport, { passive: true });
        return { savedFields, section, destroy() {
            root.removeEventListener('resize', fitViewport);
            root.removeEventListener('scroll', fitViewport);
        } };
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
