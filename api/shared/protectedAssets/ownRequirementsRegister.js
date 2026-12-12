(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) {
        module.exports = factory(require('../ownRequirements/parseRequirements'), require('../ownRequirements/requirementsReviewReport'),
            require('../ownRequirements/questionnaire'));
    } else root.NoFriesOwnRequirementsRegister = factory(root.NoFriesRequirementsParser, root.NoFriesRequirementsReviewReport, root.NoFriesCustomerQuestionnaire);
}(globalThis, function (parser, reviewReport, questionnaire) {
    'use strict';
    // "Your requirements" (#1056): a customer's or contract's requirements, who owns
    // each one and where it stands. Statuses are recorded by the organisation and
    // are never scored or mixed with check results. The host owns transport.
    const STATUS_LABELS = Object.freeze({ not_started: 'Not started', in_progress: 'In progress', met: 'Met' });
    const STATUSES = Object.freeze(Object.keys(STATUS_LABELS));

    // importRequirements({ names, source, owner }) and update(requirementId, expected, next)
    // resolve to { status: 'saved' | 'conflict', requirements }. Anything else throws.
    // organisationName labels the printable review (#1392). The review details are typed
    // at print time and are not stored; every row prints as recorded, with no evidence.
    function mount(root, { requirements = [], canWrite = false, importRequirements, update, questionnairePort, organisationName = '' }) {
        const doc = root.ownerDocument;
        const win = doc.defaultView;
        let rows = requirements.slice(), query = '';
        const content = doc.createElement('section');
        content.className = 'dashboard-panel'; // #1449: on a cream card, not the paper texture.
        const notice = doc.createElement('p');
        notice.setAttribute('role', 'status');
        notice.className = 'dashboard-muted';
        root.replaceChildren(content, notice);
        const node = (tag, text, cls) => {
            const el = doc.createElement(tag);
            if (text) el.textContent = text;
            if (cls) el.className = cls;
            return el;
        };
        function button(text, run, secondary = true) {
            const b = node('button', text, 'dashboard-button' + (secondary ? ' dashboard-button-secondary' : ''));
            b.type = 'button';
            b.addEventListener('click', run);
            return b;
        }
        function field(parent, name, input) {
            const wrap = node('label', name, 'dashboard-field');
            wrap.append(input);
            parent.append(wrap);
            return input;
        }
        function input(value, maxLength) {
            const el = node('input');
            el.type = 'text'; el.value = value || ''; el.maxLength = maxLength;
            return el;
        }
        function heading(text, focus) {
            const h = node('h2', text);
            h.tabIndex = -1;
            content.replaceChildren(h);
            if (focus) h.focus();
        }
        function settle(result, message) {
            if (!root.isConnected) return false;
            rows = result.requirements.slice();
            if (result.status === 'conflict') {
                notice.textContent = 'Someone else changed this list just now. It shows their latest version; make your change again.';
                list(true);
                return false;
            }
            notice.textContent = message;
            return true;
        }
        function list(focus) {
            heading('Your requirements', focus);
            content.append(node('p', 'Track the security requirements a customer or contract asks of you: who owns each one and where it stands. ' +
                'These statuses are what your organisation records. They are separate from your check scores.', 'dashboard-intro'));
            const counts = STATUSES.map(key => STATUS_LABELS[key] + ': ' + rows.filter(row => row.status === key).length);
            if (rows.length) content.append(node('p', rows.length + (rows.length === 1 ? ' requirement. ' : ' requirements. ') + counts.join(', ') + '.'));
            const actions = node('div', '', 'dashboard-contact-actions');
            if (canWrite && importRequirements) actions.append(button('Add requirements', () => compose(), false));
            if (canWrite && questionnairePort) actions.append(button('Answer a questionnaire', () => {
                if (!questionnairePort.isCurrent() || !content.contains(actions)) return;
                notice.textContent = '';
                questionnaire.mount(content, rows, questionnairePort, () => list(true));
            }));
            if (rows.length && reviewReport && typeof win?.print === 'function') actions.append(button('Prepare a review report', () => prepare()));
            if (actions.children.length) content.append(actions);
            if (!rows.length) {
                content.append(node('p', canWrite ? 'No requirements yet. Paste a list from a contract or questionnaire to start.' : 'No requirements yet.'));
                return;
            }
            content.append(button('Build a custom framework', () => chooseFramework()));
            const items = node('ul', '', 'dashboard-attention-list');
            items.setAttribute('aria-label', 'Requirements');
            for (const row of rows) {
                const item = node('li', '', 'dashboard-attention-item');
                item.append(node('h3', row.name));
                const facts = node('dl', '', 'dashboard-facts');
                facts.append(node('dt', 'Status'), node('dd', STATUS_LABELS[row.status] || 'Not recorded'),
                    node('dt', 'Owner'), node('dd', row.owner || 'Unassigned'), node('dt', 'Source'), node('dd', row.source));
                item.append(facts);
                if (canWrite && update) item.append(button('Edit', () => edit(row)));
                items.append(item);
            }
            items.classList.add('dashboard-register-compact');
            const filter = node('label', 'Filter requirements', 'dashboard-field dashboard-register-filter');
            const search = node('input');
            search.type = 'search';
            search.value = query;
            filter.append(search);
            const table = node('table', '', 'picture-trend-table dashboard-register-table dashboard-register-wide');
            table.setAttribute('aria-label', 'Requirements');
            const head = node('thead'), header = node('tr'), body = node('tbody');
            head.append(header);
            table.append(head, body);
            const editable = canWrite && update;
            for (const title of ['Requirement', 'Status', 'Owner', 'Source', ...(editable ? ['Actions'] : [])]) {
                const th = node('th', title);
                th.scope = 'col';
                header.append(th);
            }
            for (const row of rows) {
                const tr = node('tr');
                body.append(tr);
                const name = node('th', row.name);
                name.scope = 'row';
                tr.append(name);
                for (const value of [STATUS_LABELS[row.status] || 'Not recorded', row.owner || 'Unassigned', row.source]) {
                    tr.append(node('td', value));
                }
                if (editable) {
                    const control = button('Edit', () => edit(row));
                    control.setAttribute('aria-label', 'Edit ' + row.name);
                    const action = node('td');
                    action.append(control);
                    tr.append(action);
                }
            }
            const empty = node('p', 'No matching requirements.', 'dashboard-register-filter');
            empty.setAttribute('role', 'status');
            function filterRows() {
                query = search.value;
                const term = query.trim().toLocaleLowerCase('en-NZ');
                for (const row of body.children) row.className = row.textContent.toLocaleLowerCase('en-NZ').includes(term) ? '' : 'dashboard-register-excluded';
                empty.hidden = Array.from(body.children).some(row => !row.classList.contains('dashboard-register-excluded'));
            }
            search.addEventListener('input', filterRows);
            filterRows();
            content.append(items, filter, table, empty);
        }
        // The selection belongs only to this mount. Rebuild from the exact saved
        // source, or select individual requirements without changing their source.
        function frameworkStatus(row) {
            return Object.hasOwn(STATUS_LABELS, row.status) ? STATUS_LABELS[row.status] : 'Unknown';
        }
        function chooseFramework(draft = {}) {
            heading('Build a custom framework', true);
            content.append(node('p', 'Choose a saved source or individual requirements. Your selection lasts until you leave this view. ' +
                'Print the framework to keep a copy.', 'dashboard-intro'));
            const form = node('div', '', 'custom-framework');
            const name = field(form, 'Framework name', input(draft.name, 200));
            const edition = field(form, 'Edition or date', input(draft.edition, 80));
            const chosen = new Set(draft.ids);
            const count = node('p');
            count.setAttribute('role', 'status');
            const groups = new Map();
            for (const row of rows) {
                if (!groups.has(row.source)) groups.set(row.source, []);
                groups.get(row.source).push(row);
            }
            const error = node('p', '', 'dashboard-error');
            error.setAttribute('role', 'alert');
            function refresh() {
                count.textContent = chosen.size + ' of ' + rows.length + ' selected';
                error.textContent = '';
            }
            const actions = node('div', '', 'custom-framework-actions');
            actions.append(button('Review selection', () => {
                if (!name.value.trim()) { error.textContent = 'Enter a framework name.'; name.focus(); return; }
                if (!edition.value.trim()) { error.textContent = 'Enter an edition or date.'; edition.focus(); return; }
                if (!chosen.size) { error.textContent = 'Choose at least one requirement.'; return; }
                showFramework({ name: name.value.trim(), edition: edition.value.trim(), ids: chosen });
            }, false), button('Cancel', () => list(true)));
            for (const [source, group] of groups) {
                const section = node('fieldset');
                section.append(node('legend', source));
                const controls = [];
                function toggle(label, change) {
                    const box = node('input');
                    box.type = 'checkbox';
                    box.addEventListener('change', () => { change(box.checked); sync(); });
                    const wrap = node('label');
                    wrap.append(box, node('span', label));
                    section.append(wrap);
                    return box;
                }
                const all = group.length > 1 ? toggle('All from this source', checked => {
                    for (const row of group) {
                        if (checked) chosen.add(row.requirementId);
                        else chosen.delete(row.requirementId);
                    }
                }) : null;
                for (const row of group) {
                    controls.push(toggle(row.name + ' · ' + (row.owner || 'Unassigned') + ' · ' + frameworkStatus(row),
                        checked => checked ? chosen.add(row.requirementId) : chosen.delete(row.requirementId)));
                }
                function sync() {
                    let selected = 0;
                    group.forEach((row, index) => {
                        controls[index].checked = chosen.has(row.requirementId);
                        if (controls[index].checked) selected++;
                    });
                    if (all) {
                        all.checked = selected === group.length;
                        all.indeterminate = selected > 0 && !all.checked;
                    }
                    refresh();
                }
                sync();
                form.append(section);
            }
            form.append(count, error, actions);
            content.append(form);
        }

        function showFramework(draft) {
            const selected = rows.filter(row => draft.ids.has(row.requirementId));
            heading('Custom framework', true);
            const paper = node('article', '', 'custom-framework');
            paper.append(node('h3', draft.name), node('p', 'Edition · ' + draft.edition),
                node('p', [organisationName, 'Prepared ' + today()].filter(Boolean).join(' · ')),
                node('p', 'Your recorded statuses only. This review does not verify evidence, certify compliance or change check results.', 'dashboard-muted'));
            const counts = STATUSES.map(key => STATUS_LABELS[key] + ' ' + selected.filter(row => row.status === key).length);
            const unknown = selected.filter(row => !Object.hasOwn(STATUS_LABELS, row.status)).length;
            if (unknown) counts.push('Unknown ' + unknown);
            paper.append(node('p', counts.join(' · '), 'picture-scope'));
            for (const [label, met] of [['Needs attention', false], ['Met (self-reported)', true]]) {
                const group = selected.filter(row => (row.status === 'met') === met);
                if (!group.length) continue;
                const items = node('ul', '', 'dashboard-attention-list');
                for (const row of group) {
                    const item = node('li', '', 'dashboard-attention-item');
                    item.append(node('strong', row.name), node('p', row.source + ' · ' + (row.owner || 'Unassigned') + ' · ' + frameworkStatus(row)));
                    items.append(item);
                }
                paper.append(node('h4', label + ' (' + group.length + ')'), items);
            }
            const actions = node('div', '', 'custom-framework-actions');
            if (typeof win?.print === 'function') actions.append(button('Print framework', () => printPaper(paper), false));
            actions.append(button('Change selection', () => chooseFramework(draft)), button('Back to the list', () => list(true)));
            content.append(actions, paper);
        }
        function compose(draft = { text: '', source: '', owner: '' }) {
            heading('Add requirements', true);
            content.append(node('p', 'Paste one requirement per line. Numbers and bullets at the start of a line are removed. ' +
                'You can check the list before anything is saved.'));
            const form = node('form');
            const text = field(form, 'Requirements', node('textarea'));
            text.rows = 12; text.value = draft.text;
            const source = field(form, 'Where they come from (for example, the customer contract)', input(draft.source, 512));
            const owner = field(form, 'Owner (optional)', input(draft.owner, 200));
            const error = node('p', '', 'dashboard-error');
            error.setAttribute('role', 'alert');
            form.append(error, button('Check the list', () => {
                const next = { text: text.value, source: source.value.trim(), owner: owner.value.trim() };
                let parsed;
                try { parsed = parser.parseRequirements(next.text); } catch (failure) { error.textContent = failure.message; return; }
                if (!parsed.length) { error.textContent = 'Paste at least one requirement.'; return; }
                const names = parsed.map(row => row.text.replace(/\s+/gu, ' ').trim());
                const long = names.findIndex(name => name.length > 2000);
                if (long !== -1) { error.textContent = 'Requirement ' + (long + 1) + ' is over 2,000 characters. Shorten it or split it into two lines.'; return; }
                if (!next.source) { error.textContent = 'Say where these requirements come from.'; return; }
                if (rows.length + parsed.length > 200) { error.textContent = 'Keep the whole list to 200 requirements or fewer.'; return; }
                review(next, names);
            }, false), button('Cancel', () => list(true)));
            content.append(form);
        }
        function review(draft, names) {
            heading('Check ' + names.length + ' requirements', true);
            content.append(node('p', 'Source: ' + draft.source + (draft.owner ? '. Owner: ' + draft.owner : '') + '.'));
            const preview = node('ol');
            for (const name of names) preview.append(node('li', name));
            const save = button('Save ' + names.length + ' requirements', async () => {
                save.disabled = true;
                try {
                    const result = await importRequirements({ names, source: draft.source, owner: draft.owner });
                    if (settle(result, names.length + ' requirements saved.')) list(true);
                } catch {
                    save.disabled = false;
                    if (root.isConnected) notice.textContent = 'The list was not saved. Check your connection and try again.';
                }
            }, false);
            content.append(preview, save, button('Back to edit', () => compose(draft)));
        }
        function edit(row) {
            heading('Edit requirement', true);
            const form = node('form');
            const name = field(form, 'Requirement', node('textarea'));
            name.rows = 3; name.maxLength = 2000; name.value = row.name;
            const source = field(form, 'Source', input(row.source, 512));
            const owner = field(form, 'Owner (optional)', input(row.owner, 200));
            const status = field(form, 'Status', node('select'));
            for (const key of STATUSES) {
                const option = node('option', STATUS_LABELS[key]);
                option.value = key;
                status.append(option);
            }
            status.value = row.status;
            const error = node('p', '', 'dashboard-error');
            error.setAttribute('role', 'alert');
            const save = button('Save', async () => {
                const next = { name: name.value.replace(/\s+/gu, ' ').trim(), source: source.value.trim(), owner: owner.value.trim(), status: status.value };
                if (!next.name || !next.source) { error.textContent = 'A requirement needs its text and a source.'; return; }
                save.disabled = true;
                const expected = { name: row.name, source: row.source, owner: row.owner, status: row.status };
                try {
                    const result = await update(row.requirementId, expected, next);
                    if (settle(result, 'Requirement saved.')) list(true);
                } catch {
                    save.disabled = false;
                    if (root.isConnected) notice.textContent = 'The change was not saved. Check your connection and try again.';
                }
            }, false);
            form.append(error, save, button('Cancel', () => list(true)));
            content.append(form);
        }
        function today() {
            const now = new Date();
            return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
        }
        function prepare(draft) {
            heading('Prepare a review report', true);
            content.append(node('p', 'The reviewer fills this in after checking your records. It prints every requirement as recorded here. ' +
                'Nothing on this form is saved. A Met status prints as self-reported, because no evidence is attached to it.'));
            const form = node('form');
            const value = draft || { preparedFor: '', reviewerName: '', reviewerOrganisation: '', reviewedOn: today(),
                scope: 'The ' + rows.length + ' requirements recorded in No Fries' + (organisationName ? ' for ' + organisationName : '') + '.',
                method: 'Documentary review of the organisation\u2019s records and statements against each requirement.' };
            const preparedFor = field(form, 'Prepared for (for example, the customer who asked)', input(value.preparedFor, 200));
            const reviewerName = field(form, 'Reviewer name', input(value.reviewerName, 200));
            const reviewerOrganisation = field(form, 'Reviewer organisation (optional)', input(value.reviewerOrganisation, 200));
            const reviewedOn = field(form, 'Review date', input(value.reviewedOn, 10));
            reviewedOn.type = 'date';
            const scope = field(form, 'Scope', node('textarea'));
            scope.rows = 3; scope.maxLength = 2000; scope.value = value.scope;
            const method = field(form, 'Method', node('textarea'));
            method.rows = 3; method.maxLength = 2000; method.value = value.method;
            const error = node('p', '', 'dashboard-error');
            error.setAttribute('role', 'alert');
            form.append(error, button('Show the report', () => {
                const next = { preparedFor: preparedFor.value.trim(), reviewerName: reviewerName.value.trim(),
                    reviewerOrganisation: reviewerOrganisation.value.trim(), reviewedOn: reviewedOn.value.trim(),
                    scope: scope.value.trim(), method: method.value.trim() };
                if (!next.preparedFor || !next.reviewerName || !next.reviewedOn) {
                    error.textContent = 'Say who the report is for, who reviewed it and when.';
                    return;
                }
                showReport(next);
            }, false), button('Cancel', () => list(true)));
            content.append(form);
        }
        function showReport(details) {
            const report = reviewReport.buildReviewReport({
                organisationName, preparedFor: details.preparedFor, reviewedOn: details.reviewedOn,
                reviewer: { name: details.reviewerName, organisation: details.reviewerOrganisation },
                scope: details.scope, method: details.method,
                requirements: rows.map((row, index) => ({ requirementId: row.requirementId, displayOrder: index, name: row.name,
                    source: row.source, owner: row.owner, status: row.status, evidence: [] }))
            });
            const paper = reviewReport.renderReviewReport(doc, report);
            heading('Review report', true);
            content.append(button('Print review report', () => printPaper(paper), false), button('Change the details', () => prepare(details)),
                button('Back to the list', () => list(true)), paper);
        }
        function printPaper(paper) {
            // Same A4 approach as the board summary: print a copy alone, then restore the page.
            const sheet = paper.cloneNode(true);
            sheet.classList.add('picture-print-only');
            const siblings = Array.from(doc.body.children).filter(el => !el.classList.contains('picture-print-hide'));
            siblings.forEach(el => el.classList.add('picture-print-hide'));
            doc.body.append(sheet);
            try { win.print(); } finally {
                sheet.remove();
                siblings.forEach(el => el.classList.remove('picture-print-hide'));
            }
        }
        list(false);
        return { destroy() { content.replaceChildren(); root.replaceChildren(); } };
    }
    return { STATUS_LABELS, mount };
}));
