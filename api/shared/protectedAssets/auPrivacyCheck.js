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
            // Usability pass (Joel, 10 Dec 2026): the save bar shows the count, so only the steps are listed here.
            result.replaceChildren();
            if (actions.length) result.append(node('h3', 'Next steps'), list);
            else if (count === content.questions.length) result.append(node('h3', 'Next steps'), node('p', 'No gaps reported in these answers. Check one example before relying on the result.'));
        }
        section.append(heading, node('h3', 'Does the federal Act apply?'), node('p', content.scopeNote));
        const turnover = choice(section, 'What was your highest annual turnover?', content.turnoverChoices);
        const exceptions = node('div');
        exceptions.append(node('p', 'Choose the health-service exception if the business provides a health service to an individual and holds health information outside employee records. Other exceptions include:'));
        const exceptionItems = node('ul');
        for (const item of content.exceptionList) exceptionItems.append(node('li', item));
        exceptions.append(exceptionItems, node('p', content.tfnNote));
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
        section.append(exceptions, step, source('scope', 'OAIC small-business checklist'), ...(writable ? [] : [node('p', 'Your organisation’s saved scope is shown below.')]));
        select(section, 'scope', 'Your assessment of federal coverage', content.scope);
        section.append(result);
        if (writable && typeof options.readDecisionTools === 'function') {
            const review = node('section', undefined, 'dashboard-panel');
            const start = node('button', 'Review a registered tool', 'dashboard-button');
            start.type = 'button';
            const workspace = node('div');
            const message = node('p');
            message.setAttribute('role', 'status');
            review.append(node('h3', 'Automated decisions in your privacy policy'), start, workspace, message);
            section.append(review);
            async function authorised(button, render) {
                if (button.disabled || !root.contains(button)) return;
                button.disabled = true;
                try {
                    const tools = await options.readDecisionTools();
                    if (root.contains(button)) render(tools);
                } catch {
                    if (root.contains(button)) {
                        workspace.replaceChildren();
                        message.textContent = 'Access to the selected register could not be confirmed. Reopen this page to try again.';
                    }
                } finally { button.disabled = false; }
            }
            start.addEventListener('click', () => authorised(start, rows => {
                message.textContent = '';
                workspace.replaceChildren();
                const directory = node('a', 'Open AI Governance and Strategy');
                directory.href = '#ai-governance';
                if (!rows.length) {
                    workspace.append(node('p', 'There are no active tools in this organisation’s AI register. Check rules-based software too. For example, a fictional lender uses fixed rules and an applicant’s income to approve or decline a loan.'),
                        node('p', 'From 10 December 2026, APP 1.7 can apply if an APP entity arranges for a program to use someone’s personal information to make or directly and substantially assist a decision that could reasonably be expected to significantly affect their rights or interests.'));
                    const guidance = node('p');
                    guidance.append(source('automated', 'OAIC guidance on decisions made by computer programs'));
                    workspace.append(guidance, directory);
                    return;
                }
                function picker(labelText, entries) {
                    const block = node('div', undefined, 'dashboard-profile-form');
                    const label = node('label', labelText, 'dashboard-field');
                    const field = node('select');
                    for (const [id, text] of entries) {
                        const option = node('option', text); option.value = id; field.append(option);
                    }
                    label.append(field); block.append(label); workspace.append(block);
                    return field;
                }
                const tool = picker('AI tool from the selected organisation', [['', 'Choose a tool'], ...rows.map(row => [row.id, row.name])]);
                const zone = picker('Where is the decision being made?', [['', 'Choose an Australian time zone'],
                    ['Australia/Sydney', 'Sydney, Canberra or Melbourne'], ['Australia/Hobart', 'Tasmania'],
                    ['Australia/Brisbane', 'Queensland'], ['Australia/Adelaide', 'South Australia or Broken Hill'],
                    ['Australia/Darwin', 'Northern Territory'], ['Australia/Perth', 'Western Australia'],
                    ['Australia/Lord_Howe', 'Lord Howe Island'], ['other', 'Other or unsure']]);
                const facts = new Map();
                for (const [key, prompt] of content.decisionDisclosure.fields) {
                    facts.set(key, picker(prompt, [['unknown', 'Not sure'], ['yes', 'Yes'], ['no', 'No']]));
                }
                const check = node('button', 'Check privacy policy duty', 'dashboard-button');
                check.type = 'button';
                const law = node('a', 'Privacy and Other Legislation Amendment Act 2024, schedule 1, part 15');
                law.href = content.decisionDisclosure.source;
                const citation = node('p'); citation.append(law);
                workspace.append(check, citation, directory);
                tool.addEventListener('change', () => {
                    for (const field of facts.values()) field.value = 'unknown';
                    message.textContent = '';
                });
                zone.addEventListener('change', () => { message.textContent = ''; });
                for (const field of facts.values()) field.addEventListener('change', () => { message.textContent = ''; });
                check.addEventListener('click', () => authorised(check, fresh => {
                    if (!tool.value) { message.textContent = 'Choose a registered tool first.'; return; }
                    const item = fresh.find(row => row.id === tool.value);
                    if (!item || !rows.some(row => row.id === item.id && row.revision === item.revision)) {
                        workspace.replaceChildren();
                        message.textContent = 'The registered tool changed. Reopen the review to use the current record.';
                        return;
                    }
                    if (!zone.value || zone.value === 'other') {
                        message.textContent = 'Confirm the local decision date and applicable time zone before checking commencement.';
                        return;
                    }
                    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: zone.value,
                        year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
                    const result = content.decisionOutcome(Object.fromEntries(Array.from(facts, ([key, field]) => [key, field.value])), today);
                    const next = {
                        future: 'Prepare for decisions made from 10 December 2026. The new APP 1 disclosures have not commenced.',
                        unknown: 'Check the unresolved facts with the person responsible for this use before deciding whether the disclosure is required.',
                        outside: 'These answers do not meet all the conditions for the automated-decision disclosure. Review again if the use changes.',
                        inScope: 'Update the privacy policy with the kinds of personal information the program uses, the kinds of decisions made solely by programs, and the kinds of decisions directly and substantially assisted by programs, as applicable.'
                    };
                    message.textContent = item.name + ' · Decisions made on ' + today + ' · ' + next[result];
                }));
                tool.focus();
            }));
        }
        const groups = [
            ['How you collect information', 0, 5],
            ['How you use and protect it', 5, 11],
            ['Requests and breaches', 11, 14],
            ['Tax file numbers', 14, 15]
        ];
        for (const [title, start, end] of groups) {
            const group = node('details', undefined, 'dashboard-panel');
            group.append(node('summary', title));
            for (const q of content.questions.slice(start, end)) {
                const number = q.id.startsWith('app') ? 'APP ' + q.id.slice(3) + ': ' : '';
                group.append(node('h4', number + q.title));
                if (q.id === 'ndb') group.append(node('p', content.breachNote), source('ndb', 'OAIC: respond to a data breach'));
                if (q.id === 'tfn') group.append(node('p', content.tfnNote), source('tfn', 'OAIC: tax file numbers'));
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
