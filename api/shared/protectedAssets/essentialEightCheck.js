(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory(require('../tools/essentialEightMl1Content'));
    else root.NoFriesEssentialEight = factory(root.NoFriesEssentialEightMl1Content);
}(globalThis, function (content) {
    'use strict';
    const { groups, choices, source, result } = content;
    function mount(root, { answers: record = {}, canWrite, save, requestHelp } = {}) {
        const answers = {};
        const writable = canWrite === true && typeof save === 'function';
        const doc = root.ownerDocument;
        const el = (tag, text, cls) => {
            const node = doc.createElement(tag);
            if (text) node.textContent = text;
            if (cls) node.className = cls;
            return node;
        };
        const link = (text, href) => Object.assign(el('a', text), { href });
        const section = el('section');
        const progress = el('p'), actions = el('div'), buttons = el('div', '', 'ncsc-actions');
        const feedback = el('p');
        feedback.setAttribute('role', 'status');
        const saveButton = el('button', 'Save answers', 'dashboard-button');
        saveButton.type = 'button';
        saveButton.disabled = true;
        function update() {
            const r = result(answers);
            progress.textContent = r.answered + ' of ' + r.total + ' answered';
            actions.replaceChildren();
            if (r.actions.length) {
                const list = el('ol');
                r.actions.forEach(q => list.append(el('li', (answers[q.id] === 'unknown' ? 'To confirm: ' : '') + q.action)));
                actions.append(el('h3', 'Start here'), list);
            } else if (r.answered === r.total) {
                actions.append(el('p', 'You answered Yes throughout. Check your evidence against the full model before relying on these answers.'));
            }
        }
        section.append(el('h2', 'Essential Eight self-check'), el('p', 'Answer for the systems and people you are checking. Choose Partly for incomplete coverage or Unknown when you cannot confirm.'), progress, actions);
        groups.forEach(group => {
            const details = el('details', '', 'dashboard-panel');
            details.append(el('summary', group.title));
            const form = el('div', '', 'dashboard-profile-form');
            details.append(form);
            group.questions.forEach(q => {
                const saved = record?.answers?.[q.id];
                if (Object.hasOwn(choices, saved)) answers[q.id] = saved;
                const label = el('label', q.prompt, 'dashboard-field');
                const select = el('select');
                select.append(Object.assign(el('option', 'Unanswered'), { value: '' }));
                for (const [key, name] of Object.entries(choices)) select.append(Object.assign(el('option', name), { value: key }));
                select.value = answers[q.id] || '';
                select.disabled = !writable;
                select.addEventListener('change', () => {
                    if (!writable) return;
                    if (Object.hasOwn(choices, select.value)) answers[q.id] = select.value;
                    else delete answers[q.id];
                    feedback.textContent = 'Changes not yet saved.';
                    saveButton.disabled = false;
                    update();
                });
                label.append(select);
                form.append(label);
            });
            section.append(details);
        });
        if (writable) {
            saveButton.addEventListener('click', async () => {
                section.inert = true;
                try {
                    await save({ answers: { ...answers } });
                    saveButton.disabled = true;
                    feedback.textContent = 'Answers saved.';
                } catch { feedback.textContent = 'Could not save your answers. Your changes are still here; try saving again.'; }
                finally { section.inert = false; }
            });
            buttons.append(saveButton);
        }
        if (typeof requestHelp === 'function') {
            const help = el('button', 'Ask No Fries for help', 'dashboard-button');
            help.type = 'button';
            help.addEventListener('click', async () => {
                try { await requestHelp(); }
                catch { feedback.textContent = 'Could not open the help request. Try again.'; }
            });
            buttons.append(help);
        }
        const note = el('p');
        note.append(el('span', 'Adapted and grouped by No Fries from the Australian Signals Directorate’s '),
            link('Essential Eight maturity model (November 2023), Appendix A', source),
            el('span', ', © Commonwealth of Australia 2023, '), link('CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'),
            el('span', '. These self-reported answers do not establish a maturity level.'));
        section.append(buttons, feedback, note);
        update();
        root.replaceChildren(section);
    }
    return { mount };
}));
