(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory(require('../tools/auPrivacyContent'));
    else root.NoFriesAuPrivacyCheck = factory(root.NoFriesAuPrivacyCheckContent);
}(globalThis, function (content) {
    'use strict';
    function mount(root, { answers = {}, canWrite, save, checkDrillAccess } = {}) {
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
        function addProofReview(group, review) {
            const button = node('button', review.edition.title, 'dashboard-button dashboard-button-secondary');
            button.type = 'button';
            const panel = node('div');
            const status = node('p');
            status.setAttribute('role', 'status');
            button.addEventListener('click', async () => {
                if (button.disabled || !root.contains(button)) return;
                button.disabled = true;
                panel.replaceChildren();
                try {
                    if (await checkDrillAccess() !== true) throw new Error();
                    if (!root.contains(button)) return;
                    const law = node('a', review.edition.citation.label);
                    law.href = review.edition.citation.url;
                    const question = node('h4', review.prompt);
                    question.tabIndex = -1;
                    panel.append(question, node('p', review.followUp), node('h4', 'Example proof to review'),
                        node('p', review.edition.requiredProof[0]), law,
                        node('p', 'Guide edition ' + review.edition.version + ' · Next source review ' + review.edition.reviewOn));
                    status.textContent = '';
                    question.focus();
                } catch {
                    if (root.contains(button)) status.textContent = 'The paid review could not be opened. Reopen the page to check access.';
                } finally { button.disabled = false; }
            });
            group.append(button, panel, status);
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
                if (q.review && writable && typeof checkDrillAccess === 'function') addProofReview(group, q.review);
            }
            section.append(group);
        }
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
