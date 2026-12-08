(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory(require('../tools/auPrivacyContent'));
    else root.NoFriesAuPrivacyCheck = factory(root.NoFriesAuPrivacyCheckContent);
}(globalThis, function (content) {
    'use strict';
    function mount(root, options = {}) {
        const { answers = {}, canWrite, save } = options;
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
        function choice(parent, prompt, choices) {
            const label = node('label', prompt, 'dashboard-field');
            const field = node('select');
            for (const [value, title] of Object.entries({ '': 'Unanswered', ...choices })) {
                const option = node('option', title);
                option.value = value;
                field.append(option);
            }
            label.append(field);
            const controls = node('div', undefined, 'dashboard-profile-form');
            controls.append(label);
            parent.append(controls);
            return field;
        }
        function select(parent, id, prompt, choices) {
            const field = choice(parent, prompt, choices);
            field.value = initial[id] || '';
            field.disabled = !writable;
            fields.set(id, field);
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
                    if (await options.confirmAuProof() !== true) throw new Error();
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
        section.append(heading, node('h3', 'Does the federal Act apply?'), node('p', content.scopeNote));
        const turnover = choice(section, 'What was your highest annual turnover?', content.turnoverChoices);
        const exceptions = node('div');
        exceptions.append(node('p', 'Choose the health-service exception if the business provides a health service to an individual and holds health information outside employee records. Other exceptions include trading in personal information, Commonwealth service contracts and opting in.'));
        const exception = choice(exceptions, 'Does a small-business exception apply?', content.exceptionChoices);
        const step = node('p');
        step.setAttribute('role', 'status');
        function updateGuide() {
            exceptions.hidden = !turnover.value || turnover.value === 'over';
            if (exceptions.hidden) exception.value = '';
            step.textContent = content.coverageStep(turnover.value, exception.value);
        }
        turnover.addEventListener('change', updateGuide);
        exception.addEventListener('change', updateGuide);
        updateGuide();
        section.append(exceptions, step, source('scope', 'OAIC small-business checklist'), node('p', writable ? 'Choose your scope below, then save it with your practice answers.' : 'Your organisation’s saved scope is shown below.'));
        select(section, 'scope', 'Your assessment of federal coverage', content.scope);
        section.append(result);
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
                if (q.review && writable && typeof options.confirmAuProof === 'function') addProofReview(group, q.review);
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
        entity.append(node('p', 'For example, a fictional NZ-incorporated company operating shops in Australia carries on business there. If it is a private entity with no critical infrastructure responsibility, check its turnover.'));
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
        guidance.append(node('summary', 'Sources and dated changes'), source('act', 'Privacy Act 1988, sections 6D to 6EA'),
            node('p', 'Australian Privacy Principles'), source('principles', 'OAIC guidance on all 13 principles'),
            node('p', content.automatedNote), source('automated', 'OAIC: automated decisions and APP 1'));
        for (const rule of content.eventEditions) {
            const details = node('details');
            const law = node('a', rule.citation.label);
            law.href = rule.citation.url;
            details.append(node('summary', rule.title), law,
                node('p', 'Commencement: ' + rule.effectiveOn + '. Catalogue edition: ' + rule.version + '.'),
                node('h4', 'Scope to confirm'));
            const conditions = node('ul');
            for (const { field } of rule.appliesWhen) conditions.append(node('li', content.conditionLabels[field]));
            details.append(conditions);
            for (const { field } of rule.exceptions) details.append(node('p', 'Check for an exception: ' + content.conditionLabels[field]));
            details.append(node('p', 'Example evidence: ' + rule.requiredProof[0]));
            if (rule.id === 'au.cyber-security.payment-report') {
                const rules = node('a', 'Ransomware Payment Reporting Rules 2025, rule 6');
                rules.href = 'https://www.legislation.gov.au/F2025L00278/latest/text';
                details.append(rules);
            }
            guidance.append(details);
        }
        section.append(guidance);
        const consultation = node('a', 'Read the department’s consultation and exposure draft');
        consultation.href = content.reformWatch.source;
        guidance.append(node('h4', content.reformWatch.title), node('p', content.reformWatch.summary), consultation);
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
        if (writable && typeof options.confirmAuBreach === 'function') mountDrill(section, options.confirmAuBreach);
        section.append(feedback);
        results(initial);
        root.replaceChildren(section);
    }
    function mountDrill(root, confirmAccess) {
        const doc = root.ownerDocument;
        function el(tag, text) {
            const element = doc.createElement(tag);
            if (text !== undefined) element.textContent = text;
            return element;
        }
        const panel = el('section');
        panel.className = 'dashboard-panel';
        const title = el('h3', 'Notifiable data breach drill');
        const region = el('div');
        const status = el('p');
        status.setAttribute('role', 'status');
        const start = el('button', 'Start fictional breach drill');
        start.type = 'button';
        start.className = 'dashboard-button';
        const action = (button, render) => async () => {
            if (button.disabled || !root.contains(button)) return;
            button.disabled = true;
            status.textContent = 'Checking access…';
            try {
                if (await confirmAccess() !== true) throw new Error();
                if (root.contains(button)) {
                    status.textContent = '';
                    render();
                }
            } catch {
                if (root.contains(button)) {
                    region.replaceChildren();
                    status.textContent = 'The drill is unavailable. Reopen the page to check access.';
                }
            } finally { button.disabled = false; }
        };
        start.addEventListener('click', action(start, () => {
            const form = el('div');
            form.className = 'dashboard-profile-form';
            const label = el('label', 'What did the response team find?');
            label.className = 'dashboard-field';
            const choice = el('select');
            const blank = el('option', 'Choose a finding');
            blank.value = '';
            choice.append(blank);
            for (const [value, finding] of Object.entries(content.drill.findings)) {
                const option = el('option', finding.label);
                option.value = value;
                choice.append(option);
            }
            label.append(choice);
            const review = el('button', 'Review next step');
            review.type = 'button';
            review.className = 'dashboard-button';
            review.disabled = true;
            const result = el('div');
            choice.addEventListener('change', () => {
                result.replaceChildren();
                review.disabled = !choice.value;
            });
            review.addEventListener('click', action(review, () => {
                const finding = content.drill.findings[choice.value];
                if (!finding) return;
                const heading = el('h4', finding.title);
                heading.tabIndex = -1;
                result.replaceChildren(heading, el('p', finding.next));
                if (choice.value === 'eligible') {
                    result.append(el('h4', 'Draft notice for human review'),
                        el('p', 'Exercise only. A person must check the facts, contact channel and recipients before sending a real notice.'));
                    const list = el('dl');
                    for (const [term, value] of content.draftNotice) list.append(el('dt', term), el('dd', value));
                    result.append(list);
                }
                const law = el('a', 'Privacy Act 1988, Part IIIC');
                law.href = content.ndbAssessment.citation.url;
                const guide = el('a', 'OAIC breach response guidance');
                guide.href = content.sources.ndb;
                const guides = el('p');
                guides.append(guide);
                result.append(law, guides);
                heading.focus();
            }));
            form.append(label, review);
            region.replaceChildren(el('p', content.drill.scenario), form, result);
            choice.focus();
        }));
        region.append(start);
        panel.append(title, region, status);
        root.append(panel);
    }
    return { mount, mountDrill };
}));
