(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory(require('../tools/nzPrivacyContent'));
    else root.NoFriesNzPrivacy = factory(root.NoFriesNzPrivacyContent);
}(globalThis, function (content) {
    'use strict';
    function supplierPia(node, link) {
        const guide = node('details', null, 'dashboard-panel');
        guide.append(node('summary', 'Check a new supplier or AI tool'));
        guide.addEventListener('toggle', () => {
            if (guide.open && !guide.querySelector('select')) showPia(guide, node, link);
        });
        return guide;
    }
    function showPia(guide, node, link) {
        guide.append(node('p', 'Use this short privacy impact assessment before a trial. Choose what you can confirm about the proposed use. These choices clear when you leave this page.'));
        const questions = [
            ['Can the team explain why the tool needs each kind of information?', 'Test whether the same purpose can be met with anonymous or synthetic information.'],
            ['Have you traced the information source and how people will be told?', 'Check direct and indirect collection notices. For indirect collection, check the IPP 2 basis and whether IPP 3A notice or an exception applies.'],
            ['Do the supplier terms limit use to your instructions, including any use for AI training?', 'Check the product terms and training settings. If the supplier uses information for itself, assess the new use or disclosure.'],
            ['Have you checked who can access information and from which countries?', 'Confirm hosting and support locations. Distinguish processing on your behalf from disclosure overseas and check safeguards.'],
            ['Can you test deletion when the information is no longer needed?', 'Agree on a deletion trigger, including backup handling, and test it using fictional information.']
        ];
        const result = node('div');
        result.setAttribute('aria-live', 'polite');
        const fields = questions.map(([prompt]) => {
            const label = node('label', prompt, 'dashboard-field');
            const select = node('select');
            for (const [value, label] of [['', 'Choose an answer'], ['yes', 'Confirmed'], ['no', 'Gap identified'], ['unknown', 'Need to check']]) {
                const option = node('option', label);
                option.value = value;
                select.append(option);
            }
            label.append(select);
            guide.append(label);
            return select;
        });
        function refresh() {
            const answered = fields.filter(field => field.value).length;
            const followUp = questions.filter((_, index) => ['no', 'unknown'].includes(fields[index].value));
            result.replaceChildren(node('p', answered + ' of ' + fields.length + ' reviewed.'));
            if (followUp.length) {
                result.append(node('h3', 'Resolve these points before the trial'));
                const list = node('ul');
                for (const [, action] of followUp) list.append(node('li', action));
                result.append(list);
            } else if (answered === fields.length) {
                result.append(node('p', 'Take these checks to the privacy officer to review remaining risks and decide whether a full PIA is needed.'));
            }
        }
        for (const field of fields) field.addEventListener('change', refresh);
        refresh();
        guide.append(result, link('OPC guidance on privacy impact assessments', 'https://www.privacy.org.nz/responsibilities/privacy-impact-assessments/'));
    }
    function mount(root, { answers = { answers: {} }, canWrite, save, requestHelp, checkDrillAccess }) {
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
        // Usability pass (Joel, 10 Dec 2026): no instructions paragraph; the answers explain themselves.
        section.append(node('h2', 'NZ Privacy Act self-check'));
        const brief = link('Privacy officer brief (download)',
            'data:text/html;charset=utf-8,' + encodeURIComponent(content.officerBrief()));
        brief.download = 'nz-privacy-officer-brief.html';
        section.append(brief);
        for (const note of content.scopeNotes) section.append(node('p', note));
        if (!valid) {
            section.append(node('p', 'The saved answers could not be read. Reload the dashboard before editing.'));
            return;
        }
        const guide = node('details', null, 'dashboard-panel');
        guide.append(node('summary', 'Privacy officer guide: map a system'),
            node('p', 'Section 201 of the Privacy Act requires an organisation to appoint one or more privacy officers. Their work includes handling privacy requests and working with the Commissioner on investigations.'),
            node('p', 'Suggested exercise: choose a system with its owner. Trace one kind of information from collection to deletion. Use categories only. These two fictional maps show the level of detail to use.'));
        for (const example of content.systemExamples) {
            const list = node('dl');
            guide.append(node('h3', example.system), list);
            for (const [label, value] of Object.entries(example.metadata)) {
                list.append(node('dt', label), node('dd', value));
            }
        }
        guide.append(node('p', 'Ask the system owner to confirm unknowns against the supplier agreement and configuration before relying on the map.'));
        section.append(guide);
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
        if (canWrite && typeof checkDrillAccess === 'function') {
            section.append(breachDrill(node, link, checkDrillAccess));
        }
        const results = node('div');
        function showActions(current) {
            // The save bar already shows how many are answered; nothing to show before the first answer.
            const count = Object.keys(current).length;
            results.replaceChildren();
            if (!count) return;
            results.append(node('h3', 'Suggested next steps'));
            const actions = content.prioritise(current);
            if (actions.length) {
                const list = node('ol');
                for (const q of actions) list.append(node('li', q.action));
                results.append(list);
            } else results.append(node('p', 'No follow-up actions.'));
        }
        showActions(answers.answers);
        const status = node('p');
        status.setAttribute('role', 'status');
        section.append(supplierPia(node, link), grid, results);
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
            const row = node('div', null, 'nz-privacy-help-row');
            row.append(help);
            section.append(row);
        }
        section.append(status, link('Privacy Act 2020, sections 22, 25A, 112–118 and 201', content.act));
    }
    function breachDrill(node, link, checkAccess) {
        const panel = node('section', null, 'dashboard-panel');
        const title = node('h3', 'Privacy breach drill');
        const start = node('button', 'Start fictional breach drill', 'dashboard-button');
        start.type = 'button';
        const body = node('div');
        const status = node('p');
        status.setAttribute('role', 'status');
        panel.append(title, start, status, body);

        async function permitted(next) {
            if (panel.inert) return;
            panel.inert = true;
            status.textContent = 'Checking access…';
            try {
                if (await checkAccess() !== true) throw new Error();
                status.textContent = '';
            } catch {
                body.replaceChildren();
                start.hidden = false;
                status.textContent = 'Access could not be confirmed. Reopen NZ Privacy to try again.';
                panel.inert = false;
                start.focus();
                return;
            }
            panel.inert = false;
            next();
        }
        start.addEventListener('click', () => permitted(() => {
            start.hidden = true;
            const scenario = node('h4', 'Fictional exercise: exposed payroll file');
            scenario.tabIndex = -1;
            const decision = node('select');
            const label = node('label', 'What should the privacy officer do next?', 'dashboard-field');
            label.append(decision);
            for (const [value, text] of [['', 'Choose a response'], ['notify', 'Notify the Commissioner and affected people'],
                ['wait', 'Wait for confirmation of fraud'], ['close', 'Close the incident after removing access']]) {
                const option = node('option', text);
                option.value = value;
                decision.append(option);
            }
            const review = node('button', 'Review decision', 'dashboard-button');
            review.type = 'button';
            review.disabled = true;
            const result = node('div');
            decision.addEventListener('change', () => {
                review.disabled = !decision.value;
                result.replaceChildren();
            });
            review.addEventListener('click', () => permitted(() => {
                result.replaceChildren();
                if (decision.value !== 'notify') {
                    result.append(node('p', 'Reconsider the remaining harm. Removing the link cannot recall the download. Identity fraud is likely on these facts. A confirmed loss is unnecessary to trigger notification.'));
                } else {
                    result.append(node('h4', 'Draft notice to an affected person'),
                        node('p', 'Exercise only. A person must confirm the facts, notification status and contact details before sending a real notice.'),
                        node('blockquote', 'A payroll file containing your identity details was exposed through a shared link. A copy was downloaded. We have not identified who holds it. We removed the link and are reviewing access. Watch for unexpected identity checks and contact your bank through its usual channel if you see unfamiliar activity. [Confirm after notification: We have notified the Privacy Commissioner.] You may complain to the Commissioner. For help, contact our privacy officer at [verified contact details].'));
                }
                result.append(node('p', 'Sections 114–116: the Act requires notice as soon as practicable once you are aware of a notifiable breach. Check any exception or permitted delay for notifying individuals. The Commissioner asks for notice to its office ideally within 72 hours. Failing to notify the Commissioner is an offence under section 118.'),
                    link('Privacy Commissioner guidance on notifiable breaches', 'https://www.privacy.org.nz/resources-and-learning/knowledge-base/view/536/'),
                    link('Privacy Act 2020, sections 112–117', content.act));
                result.tabIndex = -1;
                result.focus();
            }));
            body.replaceChildren(scenario, node('p', 'An unprotected payroll export included identity document details. An unknown recipient downloaded it before access was removed. The copy can still be used for identity fraud.'),
                node('p', 'Weigh the sensitivity, who holds the copy, protections, the likely harm and what containment achieved. Assume direct contact is practicable and no exception applies.'), label, review, result);
            scenario.focus();
        }));
        return panel;
    }
    return { mount };
}));
