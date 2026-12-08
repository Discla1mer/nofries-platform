(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory(require('../tools/nzPrivacyContent'));
    else root.NoFriesNzPrivacy = factory(root.NoFriesNzPrivacyContent);
}(globalThis, function (content) {
    'use strict';
    function mount(root, { answers = { answers: {} }, canWrite, save, requestHelp }) {
        const writable = canWrite === true && typeof save === 'function';
        const valid = content.isValidPayload(answers);
        function node(tag, text, className) {
            const el = root.ownerDocument.createElement(tag);
            if (text != null) el.textContent = text;
            if (className) el.className = className;
            return el;
        }
        function link(label, href) {
            const anchor = node('a', label);
            anchor.href = href;
            return anchor;
        }
        const section = node('section', null, 'dashboard-panel');
        root.replaceChildren(section);
        section.append(node('h2', 'NZ Privacy Act self-check'), node('p',
            'Review how your organisation handles personal information. Choose the answer that best reflects current practice. Leave a question unanswered to return to it later.'));
        if (!valid) {
            section.append(node('p', 'The saved answers could not be read. Reload the dashboard before editing.'));
            return;
        }
        const grid = node('div', null, 'ncsc-result-metrics');
        const fields = new Map();
        for (const q of content.questions) {
            const card = node('div', null, 'dashboard-panel improvement-action-card');
            const label = node('label', q.prompt, 'dashboard-field');
            const select = node('select');
            for (const [value, name] of Object.entries({ '': 'Unanswered', ...content.choices })) {
                const option = node('option', name);
                option.value = value;
                select.append(option);
            }
            select.value = answers.answers[q.id] || '';
            select.disabled = !writable;
            fields.set(q.id, select);
            label.append(select);
            card.append(node('h3', q.title), label);
            for (const note of content.notes[q.id] || []) card.append(node('p', note));
            card.append(link('Privacy Commissioner guidance on ' + q.title, q.source));
            if (q.example) {
                const guide = node('details');
                const steps = node('ol');
                for (const step of q.example.steps) steps.append(node('li', step));
                guide.append(node('summary', q.example.title), node('p', q.example.scenario), steps,
                    node('p', q.example.response));
                card.append(guide);
            }
            grid.append(card);
        }
        const results = node('div');
        function showActions(current) {
            results.replaceChildren(node('h3', 'Suggested next steps'));
            const count = Object.keys(current).length;
            results.append(node('p', count + ' of ' + fields.size + ' answered.'));
            const actions = content.prioritise(current);
            if (actions.length) {
                const list = node('ol');
                for (const q of actions) list.append(node('li', q.action));
                results.append(list);
            } else results.append(node('p', count ? 'Your selected answers raised no follow-up actions. Review them when your practices change.' :
                'Answer questions to identify practical follow-up actions.'));
        }
        showActions(answers.answers);
        const status = node('p');
        status.setAttribute('role', 'status');
        section.append(grid, results);
        if (writable) {
            const button = node('button', 'Save answers', 'dashboard-button');
            button.type = 'button';
            button.addEventListener('click', async () => {
                if (section.inert || !root.contains(section)) return;
                const current = Object.fromEntries([...fields].filter(([, el]) => el.value).map(([id, el]) => [id, el.value]));
                if (!content.isValidPayload({ answers: current })) return;
                section.inert = true;
                status.textContent = 'Saving…';
                try {
                    if (await save({ answers: current }) === false) throw new Error();
                    showActions(current);
                    status.textContent = 'Answers saved.';
                } catch {
                    status.textContent = 'Could not save your answers. Your selections are still here. Try again.';
                } finally { section.inert = false; }
            });
            section.append(button);
        }
        if (typeof requestHelp === 'function') {
            const help = node('button', 'Ask No Fries for help', 'dashboard-button dashboard-button-secondary');
            help.type = 'button';
            help.addEventListener('click', async () => {
                if (section.inert || !root.contains(section)) return;
                try { await requestHelp(); } catch { status.textContent = 'Could not open help. Try again.'; }
            });
            section.append(help);
        }
        section.append(status, link('Privacy Act 2020, sections 22, 25A, 112–116 and 201', content.act));
    }
    return { mount };
}));
