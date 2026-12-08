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
        const guidance = node('details');
        guidance.append(node('summary', 'Sources and dated changes'), source('act', 'Privacy Act 1988, sections 6D to 6EA'),
            node('p', 'Australian Privacy Principles'), source('principles', 'OAIC guidance on all 13 principles'),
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
