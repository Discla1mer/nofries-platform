(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory(require('../tools/auPrivacyContent'));
    else root.NoFriesAuPrivacyCheck = factory(root.NoFriesAuPrivacyCheckContent);
}(globalThis, function (content) {
    'use strict';
    function mount(root, { answers = {}, canWrite, save } = {}) {
        const writable = canWrite === true && typeof save === 'function';
        const initial = content.isValidAnswers(answers?.answers) ? answers.answers : {};
        const doc = root.ownerDocument;
        function node(tag, text, className) {
            const el = doc.createElement(tag);
            if (text !== undefined) el.textContent = text;
            if (className) el.className = className;
            return el;
        }
        function source(key, label) {
            const el = node('a', label);
            el.href = content.sources[key];
            return el;
        }
        const section = node('section', undefined, 'dashboard-panel');
        const fields = new Map();
        function select(parent, id, prompt, choices) {
            const label = node('label', prompt, 'dashboard-field');
            const field = node('select');
            field.disabled = !writable;
            for (const [value, title] of Object.entries({ '': 'Unanswered', ...choices })) {
                const option = node('option', title);
                option.value = value;
                field.append(option);
            }
            field.value = initial[id] || '';
            fields.set(id, field);
            label.append(field);
            parent.append(label);
        }
        const heading = node('h2', 'Australian privacy check');
        const feedback = node('p', '', 'work-queue-checked');
        feedback.setAttribute('role', 'status');
        const result = node('div');
        function results(values) {
            const actions = content.nextActions(values);
            const count = content.questions.filter(q => values[q.id]).length;
            const list = node('ol');
            for (const action of actions) list.append(node('li', action));
            result.replaceChildren(node('h3', 'Next steps'), node('p', count + ' of 14 practice questions answered.'));
            if (actions.length) result.append(list);
            else result.append(node('p', count < 14 ? 'Answer the remaining questions to find more next steps.' :
                'No gaps reported in these answers. Check one example before relying on the result.'));
        }
        section.append(heading, node('p', 'Check how your business handles personal information. This is a practical starting point, not a legal ruling.'),
            result, node('h3', 'Does the federal Act apply?'), node('p', content.scopeNote), source('scope', 'OAIC: check your small business'));
        select(section, 'scope', 'After checking the OAIC guidance, which best describes your business?', content.scope);
        const groups = [
            ['How you collect information', 0, 5],
            ['How you use and protect it', 5, 11],
            ['Requests and breaches', 11, 14]
        ];
        for (const [title, start, end] of groups) {
            const group = node('details', undefined, 'dashboard-panel');
            group.append(node('summary', title));
            for (const q of content.questions.slice(start, end)) {
                const number = q.id.startsWith('app') ? 'APP ' + q.id.slice(3) + ': ' : '';
                group.append(node('h4', number + q.title));
                if (q.id === 'ndb') group.append(node('p', content.breachNote), source('ndb', 'OAIC: respond to a data breach'));
                select(group, q.id, q.prompt, content.choices);
            }
            section.append(group);
        }
        const payment = node('details', undefined, 'dashboard-panel');
        payment.append(node('summary', 'Check ransomware payment reporting'),
            node('p', 'Use this check for a cyber security incident affecting an entity where an extorting party demands a payment or benefit. Your choices stay on this page.'));
        const facts = {};
        const outcome = node('p');
        outcome.setAttribute('role', 'status');
        function answerGroup(key, legend, choices) {
            const group = node('fieldset');
            group.append(node('legend', legend));
            for (const [value, text] of Object.entries(choices)) {
                const row = node('div');
                const label = node('label');
                const radio = node('input');
                radio.type = 'radio';
                radio.name = 'au-payment-' + key;
                radio.value = value;
                radio.addEventListener('change', () => {
                    facts[key] = value;
                    band.hidden = facts.entity !== 'business';
                    outcome.textContent = content.paymentNextStep(facts.entity, facts.turnover, facts.event);
                });
                label.append(radio, node('span', ' ' + text));
                row.append(label);
                group.append(row);
            }
            return group;
        }
        const check = content.paymentCheck;
        const entity = answerGroup('entity', 'Which description fits the entity?', check.entity);
        const band = answerGroup('turnover', 'Previous financial year’s turnover', check.turnover);
        band.hidden = true;
        band.append(node('p', 'For a full prior financial year, turnover must exceed A$3 million. If the business operated for only part of that year, multiply A$3 million by days operated divided by days in that financial year.'));
        payment.append(entity, band, answerGroup('event', 'What happened?', check.event), outcome);
        outcome.textContent = content.paymentNextStep();
        for (const [label, url] of check.sources) {
            const paragraph = node('p');
            const anchor = node('a', label);
            anchor.href = url;
            paragraph.append(anchor);
            payment.append(paragraph);
        }
        section.append(payment);
        const guidance = node('details');
        guidance.append(node('summary', 'Sources and dated changes'), source('principles', 'OAIC: all 13 Australian Privacy Principles'),
            node('p', content.automatedNote), source('automated', 'OAIC: automated decisions and APP 1'));
        section.append(guidance);
        if (writable) {
            const button = node('button', 'Save answers', 'dashboard-button');
            button.type = 'button';
            let busy = false;
            button.addEventListener('click', async () => {
                if (busy || !root.contains(section)) return;
                const values = Object.fromEntries(Array.from(fields, ([id, field]) => [id, field.value]).filter(([, v]) => v));
                if (!content.isValidAnswers(values)) return;
                busy = true;
                button.disabled = true;
                for (const field of fields.values()) field.disabled = true;
                feedback.textContent = 'Saving…';
                try {
                    if (await save({ answers: values }) === false) throw new Error();
                    if (root.contains(section)) {
                        results(values);
                        feedback.textContent = 'Answers saved. Your next steps are at the top.';
                    }
                } catch {
                    if (root.contains(section)) feedback.textContent = 'Could not save. Your changes are still here; try again.';
                } finally {
                    busy = false;
                    button.disabled = false;
                    for (const field of fields.values()) field.disabled = false;
                }
            });
            section.append(button);
        }
        section.append(feedback);
        results(initial);
        root.replaceChildren(section);
    }
    return { mount };
}));
