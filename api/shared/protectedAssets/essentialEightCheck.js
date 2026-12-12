(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory(require('../tools/essentialEightMl1Content'));
    else root.NoFriesEssentialEight = factory(root.NoFriesEssentialEightMl1Content);
}(globalThis, function (content) {
    'use strict';
    const { groups, choices, source, result } = content;
    // No Fries topic links only. The October evidence guide cites earlier editions.
    // Each ISM row below was reviewed separately in ASD's December HTML release.
    const access = 'https://www.cyber.gov.au/ism/2026-12/guidelines-for-system-access';
    const management = 'https://www.cyber.gov.au/ism/2026-12/guidelines-for-system-management';
    const guide = 'https://www.cyber.gov.au/essentials/publication/assessment-evidence-guide-for-enterprise-it';
    const accessDomains = 'Boundary services, identity services, critical processes and services, privileged environments.';
    const admin = groups.find(group => group.id === 'admin').questions;
    const comparisons = [
        {
            title: 'Australian ISM · December 2026',
            scope: 'Use the controls selected for your system. The seven below cover NC, OS, P, S and TS.',
            rows: [
                ['ISM-1507 rev 4', access, ['approve'], 'Check the first request for each grant of privileged access.'],
                ['ISM-0445 rev 9', access, ['dedicated'], 'Check that each person uses a separate account only for privileged duties.'],
                ['ISM-1175 rev 6', access, ['online'], 'Check internet, email and web restrictions for accounts without an approved exception.'],
                ['ISM-1883 rev 2', access, ['online'], 'For each approved exception, check that online access is limited to the work required.'],
                ['ISM-1380 rev 6', management, ['separate'], 'Check that people with admin access work in separate environments for ordinary and privileged tasks.'],
                ['ISM-1688 rev 2', management, ['separate'], 'Check that ordinary accounts cannot sign in to the admin environment.'],
                ['ISM-1689 rev 2', management, ['ordinary'], 'Check restrictions in the other direction. This control excludes local administrator accounts.']
            ]
        },
        {
            title: 'ASD Essentials for enterprise IT · 15 October 2026',
            scope: 'Use only the domains in scope. The evidence guide cites ISM v2026.09.4 and Essential Eight of 2 October 2024. ' +
                'These topic links use different editions. Check the original evidence for each action.',
            rows: [
                ['IT.PRO-12.3', guide, ['approve', 'dedicated', 'online'], accessDomains +
                    ' Check minimum permissions for all accounts, including services and other non-person accounts.'],
                ['IT.PRO-05.1', guide, ['separate', 'ordinary'], accessDomains +
                    ' Check how admin environments are isolated and hardened, including how exceptions are reviewed.']
            ]
        },
        {
            title: 'APRA CPS 234 · 1 July 2019',
            scope: 'Only for a request from an APRA-regulated buyer whose information assets you manage. The buyer evaluates the control design. ' +
                'Supplying a service alone does not make you APRA-regulated.',
            rows: [
                ['Paragraph 22', 'https://www.apra.gov.au/standards/cps-234', ['approve', 'dedicated', 'online', 'separate', 'ordinary'],
                    'Confirm the assets and criteria with the buyer. Use the agreed access design, responsibilities and exceptions to explain how those assets are protected.']
            ]
        }
    ];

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
        const review = el('details', '', 'dashboard-panel admin-comparison');
        function compareSaved(saved) {
            review.open = false;
            review.replaceChildren(el('summary', 'Compare saved admin access answers'),
                el('p', 'Choose what applies to your work. Only saved, self-reported answers appear here.'),
                el('p', 'No Fries suggests topics to review separately. Nothing is shared, scored or certified.', 'dashboard-muted'));
            const pin = el('p');
            function reference(label, url) {
                return Object.assign(link(label, url), { target: '_blank', rel: 'noopener noreferrer' });
            }
            pin.append(reference('Essential Eight · November 2023', source),
                el('span', ' · Check version 2026-12-11.1. Saved answers have no version of their own.'));
            review.append(pin);
            for (const { title, scope, rows } of comparisons) {
                const group = el('section');
                const label = el('label');
                const choice = el('input');
                choice.type = 'checkbox';
                choice.autocomplete = 'off';
                label.append(choice, el('strong', title));
                const view = el('div');
                choice.addEventListener('change', () => {
                    view.replaceChildren();
                    if (!choice.checked) return;
                    const items = el('ul', '', 'dashboard-attention-list');
                    for (const [id, url, topics, further] of rows) {
                        const item = el('li', '', 'dashboard-attention-item');
                        item.append(reference(title + ' · ' + id, url));
                        for (const topic of topics) {
                            const question = admin.find(q => q.id === 'ml1-admin-' + topic);
                            const value = saved[question.id];
                            const answer = el('p');
                            answer.append(el('strong', Object.hasOwn(choices, value) ? choices[value] : 'Unanswered'),
                                el('span', ' · ' + question.prompt));
                            item.append(answer);
                        }
                        item.append(el('p', further, 'picture-scope'));
                        items.append(item);
                    }
                    view.append(items);
                });
                group.append(label, el('p', scope), view);
                review.append(group);
            }
        }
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
        section.append(el('h2', 'Essential Eight self-check'), el('p', 'Answer for the systems and people you are checking.'), progress, actions, review);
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
        compareSaved({ ...answers });
        if (writable) {
            saveButton.addEventListener('click', async () => {
                section.inert = true;
                try {
                    const submitted = { ...answers };
                    if (await save({ answers: submitted }) === false) throw new Error('save_failed');
                    compareSaved(submitted);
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
            el('span', '. Your answers do not set a maturity level.'));
        section.append(buttons, feedback, note);
        update();
        root.replaceChildren(section);
    }
    return { mount };
}));
