(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory(require('../supplierReview/record'));
    else root.NoFriesSupplierReviewRegister = factory(root.NoFriesSupplierReviewRecord);
}(globalThis, function (domain) {
    'use strict';
    const layerNames = { vendor: 'Vendor evidence', settings: 'Organisation settings', outside: 'Scoped outside-in observations' };
    const scopeFields = { vendor: 'Vendor', product: 'Product', plan: 'Plan', instance: 'Instance', intendedUse: 'Intended use' };
    const label = value => value[0].toUpperCase() + value.slice(1).replaceAll('_', ' ');

    function mount(root, { records = [], canWrite, save, download, showAiRegister, asOf }) {
        const doc = root.ownerDocument;
        const rows = records.filter(row => !row.archived);
        const content = doc.createElement('section');
        content.className = 'dashboard-panel';
        const notice = doc.createElement('p');
        notice.setAttribute('role', 'status');
        root.replaceChildren(content, notice);
        const node = (tag, text) => Object.assign(doc.createElement(tag), { textContent: text || '' });
        function button(text, run) {
            const b = node('button', text);
            b.type = 'button';
            b.className = 'dashboard-button dashboard-button-secondary';
            b.addEventListener('click', run);
            return b;
        }
        function select(values, selected) {
            const el = node('select');
            for (const value of values) {
                const option = node('option', label(value));
                option.value = value;
                el.append(option);
            }
            el.value = selected;
            return el;
        }
        function field(parent, name, input) {
            const wrap = node('label', name);
            wrap.className = 'dashboard-field';
            wrap.append(input);
            parent.append(wrap);
            return input;
        }
        function heading(text, focus) {
            const h = node('h2', text);
            h.tabIndex = -1;
            content.replaceChildren(h);
            if (focus) h.focus();
        }
        let order = 'vendor', ascending = true, query = '';
        function reviewDate(date) {
            if (!date) return 'Not set';
            return date + (date < asOf ? ' · Overdue' : date === asOf ? ' · Due today' : '');
        }
        function cellValue(record, key) {
            if (key === 'nextReview') return reviewDate(record.risk?.nextReview);
            if (key === 'ownerRole' || key === 'tier') return record.risk?.[key] ? label(record.risk[key]) : 'Not set';
            return key === 'decision' ? label(record.decision) : record[key];
        }
        function compareRows(a, b) {
            const x = a.payload, y = b.payload;
            const result = order === 'tier' ?
                domain.riskOptions.tier.indexOf(x.risk?.tier) - domain.riskOptions.tier.indexOf(y.risk?.tier) :
                cellValue(x, order).localeCompare(cellValue(y, order), 'en-NZ');
            return result * (ascending ? 1 : -1);
        }
        function list(focus) {
            heading('Your reviews', focus);
            if (canWrite && save) content.append(button('Add review', () => edit()));
            if (download) content.append(button('Download register', async () => {
                try { await download(); } catch {
                    if (root.isConnected) notice.textContent = 'The register could not be downloaded. Refresh to check access.';
                }
            }));
            if (showAiRegister) {
                const ai = node('a', 'Open AI tool register');
                ai.href = '/dashboard#ai-governance';
                content.append(ai);
            }
            if (!rows.length) { content.append(node('p', 'No recorded reviews for this organisation.')); return; }
            const table = node('table');
            table.className = 'picture-trend-table dashboard-register-table evidence-table supplier-risk-table';
            table.createCaption().textContent = 'Reviews by vendor, product, plan and instance';
            const header = table.createTHead().insertRow();
            const columns = { vendor: 'Vendor', product: 'Product', plan: 'Plan', instance: 'Instance', decision: 'Decision',
                tier: 'Risk tier', ownerRole: 'Owner role', nextReview: 'Next review' };
            for (const [key, title] of Object.entries(columns)) {
                const th = node('th');
                th.scope = 'col';
                if (order === key) th.setAttribute('aria-sort', ascending ? 'ascending' : 'descending');
                const sort = button(title, () => {
                    ascending = order === key ? !ascending : true;
                    order = key; list(false);
                    content.querySelector('[aria-sort] button').focus();
                });
                sort.className = 'evidence-sort';
                th.append(sort); header.append(th);
            }
            const body = table.createTBody();
            for (const row of rows.slice().sort(compareRows)) {
                const tr = body.insertRow();
                for (const key of Object.keys(columns)) {
                    const td = tr.insertCell();
                    const caption = node('span', columns[key]);
                    caption.className = 'evidence-cell-label';
                    caption.setAttribute('aria-hidden', 'true');
                    const value = key === 'instance' ? button(row.payload.instance, () => show(row)) : node('span', cellValue(row.payload, key));
                    td.append(caption, value);
                }
            }
            const scroll = node('div');
            scroll.className = 'dashboard-register-scroll';
            scroll.tabIndex = 0;
            scroll.setAttribute('role', 'region'); scroll.setAttribute('aria-label', 'Review register');
            const filter = node('label', 'Filter reviews');
            filter.className = 'dashboard-field supplier-risk-filter';
            const search = node('input');
            search.type = 'search';
            search.value = query;
            filter.append(search);
            const empty = node('p', 'No matching reviews.');
            empty.setAttribute('role', 'status');
            function filterRows() {
                query = search.value;
                const term = query.trim().toLocaleLowerCase('en-NZ');
                for (const row of body.rows) {
                    const values = Array.from(row.cells, cell => cell.lastElementChild.textContent).join(' ');
                    row.hidden = !values.toLocaleLowerCase('en-NZ').includes(term);
                }
                empty.hidden = Array.from(body.rows).some(row => !row.hidden);
            }
            search.addEventListener('input', filterRows);
            filterRows();
            scroll.append(table); content.append(filter, scroll, empty);
        }
        function questionnaire(record, scores) {
            const prompts = {
                identity: 'Who can administer the service and how do you enforce multi-factor authentication?',
                data: 'Where do you store our data and when do you delete it?',
                sharing: 'Which other providers can access our data and from which countries?',
                visibility: 'What activity can we review and how will you tell us about a breach?',
                recovery: 'When did you last test a restore and what was the result?'
            };
            const panel = node('details');
            panel.append(node('summary', 'Prepare supplier questions'),
                node('p', 'Choose what to ask about this plan. We’ve selected gaps in the vendor evidence. Nothing is sent or saved.'));
            const fields = node('fieldset');
            fields.append(node('legend', 'Topics'));
            const draft = node('textarea');
            draft.readOnly = true;
            draft.rows = 10;
            const choices = Object.entries(prompts).map(([topic, prompt]) => {
                const input = node('input');
                input.type = 'checkbox';
                const status = scores.vendor.evidence[topic];
                input.checked = status !== 'pass';
                const item = record.layers.vendor[topic];
                const title = label(topic) + ' · ' + label(status) +
                    (item.basis ? ' · ' + label(item.basis) + ' · Due ' + item.reviewDue : '');
                const wrap = node('label');
                wrap.append(input, node('span', ' ' + title));
                const line = node('p');
                line.append(wrap);
                fields.append(line);
                input.addEventListener('change', update);
                return { input, prompt };
            });
            const selectAll = button('Select questions', () => { draft.focus(); draft.select(); });
            function update() {
                const selected = choices.filter(choice => choice.input.checked);
                selectAll.disabled = !selected.length;
                draft.value = selected.length ? [
                    'Please confirm the product and plan these answers cover. Include the date and a public reference or redacted evidence for each answer. Leave out personal data, credentials and customer records.',
                    ...selected.map(({ prompt }, index) => (index + 1) + '. ' + prompt)
                ].join('\n\n') : '';
            }
            panel.append(fields, node('p', 'The draft leaves out your review details. Check the wording and identify the product and plan separately.'));
            field(panel, 'Questions for the supplier', draft);
            panel.append(selectAll, node('p', 'After checking a reply, edit this review and record the supplier statement and review dates under Vendor evidence.'));
            update();
            return panel;
        }
        function show(row) {
            const { record, scores } = domain.summariseRecord(row.payload, asOf);
            heading(record.product + ' · ' + record.instance, true);
            content.append(node('p', [record.vendor, record.plan, record.intendedUse].join(' · ')),
                node('p', 'Reviewer decision: ' + label(record.decision)), node('p', 'Evidence as at ' + asOf),
                node('p', 'Each layer gets a score when current evidence covers at least 70% of its weight. The reviewer chooses the outcome for this use.'));
            if (record.risk) {
                const { dataShared, cadence } = record.risk;
                content.append(node('h3', 'Supplier risk'),
                    node('p', 'Risk tier · ' + cellValue(record, 'tier') + ' · Owner role · ' + cellValue(record, 'ownerRole')),
                    node('p', 'Data shared · ' + (dataShared ? dataShared.map(label).join(', ') : 'Not recorded')),
                    node('p', 'Next review · ' + reviewDate(record.risk.nextReview) + ' · ' + (cadence ? label(cadence) : 'No schedule')));
            }
            for (const [key, name] of Object.entries(layerNames)) {
                const details = node('details');
                const { coverage, score, evidence } = scores[key];
                details.append(node('summary', name + ' · ' + coverage + '% coverage · ' + (score === null ? 'Score withheld' : 'Score ' + score + '%')));
                for (const [category, status] of Object.entries(evidence)) {
                    const item = record.layers[key][category];
                    details.append(node('p', label(category) + ' (' + domain.categories[category] + '%) · ' + label(status) +
                        (item.basis ? ' · ' + label(item.basis) + ' · Reviewed ' + item.reviewedOn + ' · Due ' + item.reviewDue : '')));
                }
                content.append(details);
            }
            if (canWrite && save) content.append(questionnaire(record, scores), button('Edit review', () => edit(row)),
                button('Archive review', () => archive(row)));
            content.append(button('Back to reviews', () => list(true)));
        }
        function archive(row) {
            heading('Archive this review?', true);
            content.append(node('p', [row.payload.vendor, row.payload.product, row.payload.plan, row.payload.instance].join(' · ')),
                node('p', 'Archiving keeps the decision in this organisation’s records and lets you start a new review for this scope.'));
            const cancel = button('Cancel', () => show(row));
            const confirm = button('Confirm archive', async () => {
                confirm.disabled = cancel.disabled = true;
                try {
                    await save(row.recordId, row.payload, true);
                    if (!root.contains(confirm)) return;
                    rows.splice(rows.indexOf(row), 1);
                    list(true); notice.textContent = 'Review archived.';
                } catch {
                    if (root.contains(confirm)) notice.textContent = 'Review could not be archived. Reload to check the current record.';
                } finally { confirm.disabled = cancel.disabled = false; }
            });
            content.append(confirm, cancel);
        }
        function riskFields(form, risk = {}) {
            const group = node('fieldset');
            group.append(node('legend', 'Supplier risk (optional)'),
                node('p', 'Choose the role responsible for this review. This gives no access. Set the next date separately from evidence expiry.'));
            const inputs = {};
            for (const [key, title] of Object.entries({ tier: 'Risk tier', ownerRole: 'Owner role', cadence: 'Review frequency' })) {
                inputs[key] = field(group, title, select(['not_set', ...domain.riskOptions[key]], risk[key] || 'not_set'));
            }
            const date = field(group, 'Next review', node('input'));
            date.type = 'date';
            date.max = '9999-12-31';
            date.value = risk.nextReview || '';
            const data = node('fieldset');
            data.className = 'supplier-risk-data';
            data.append(node('legend', 'Data shared'), node('p', 'Choose all that apply. Leave blank if unknown.'));
            const boxes = domain.riskOptions.dataShared.map(value => {
                const input = node('input');
                input.type = 'checkbox';
                input.value = value;
                input.checked = Boolean(risk.dataShared?.includes(value));
                input.addEventListener('change', () => {
                    if (!input.checked) return;
                    for (const other of boxes) {
                        if (other !== input && (value === 'none' || other.value === 'none')) other.checked = false;
                    }
                });
                const wrap = node('label');
                wrap.append(input, node('span', ' ' + label(value)));
                data.append(wrap);
                return input;
            });
            group.append(data);
            form.append(group);
            return () => {
                const result = {};
                for (const [key, input] of Object.entries(inputs)) {
                    if (input.value !== 'not_set') result[key] = input.value;
                }
                if (date.value) result.nextReview = date.value;
                const selected = boxes.filter(input => input.checked).map(input => input.value);
                if (selected.length) result.dataShared = selected;
                return result;
            };
        }
        function edit(row) {
            const original = row?.payload;
            heading(original ? 'Edit supplier review' : 'Add supplier review', true);
            const form = node('form');
            form.className = 'dashboard-profile-form';
            form.append(node('p', 'Use product and workspace labels. Keep personal, patient and message content out of this register.'));
            if (original) form.append(node('p', 'To review a different scope or intended use, archive this review and start a new one.'));
            const inputs = {};
            for (const [key, name] of Object.entries(scopeFields)) {
                const input = node('input');
                input.required = true; input.maxLength = 80; input.value = original?.[key] || '';
                input.readOnly = Boolean(original);
                inputs[key] = field(form, name, input);
            }
            const readRisk = riskFields(form, original?.risk);
            const layers = {};
            for (const [key, name] of Object.entries(layerNames)) {
                const group = node('details');
                group.append(node('summary', name));
                if (key === 'outside') group.append(node('p', 'Use an existing capture or public document you have manually reviewed for this instance.'));
                layers[key] = {};
                for (const category of Object.keys(domain.categories)) {
                    const existing = original?.layers[key][category];
                    const item = node('fieldset'); item.append(node('legend', label(category)));
                    const result = field(item, 'Evidence result', select(['unknown', 'pass', 'partial', 'fail'], existing?.result || 'unknown'));
                    const proof = node('div');
                    const basis = field(proof, 'Evidence source', select(domain.bases[key], existing?.basis || domain.bases[key][0]));
                    const reviewed = field(proof, 'Reviewed on', node('input'));
                    const due = field(proof, 'Review due', node('input'));
                    reviewed.type = due.type = 'date';
                    reviewed.value = existing?.reviewedOn || ''; due.value = existing?.reviewDue || '';
                    function update() {
                        proof.hidden = result.value === 'unknown';
                        reviewed.required = due.required = !proof.hidden;
                    }
                    result.addEventListener('change', update); update();
                    item.append(proof); group.append(item);
                    layers[key][category] = () => result.value === 'unknown' ? { result: 'unknown' } :
                        { result: result.value, basis: basis.value, reviewedOn: reviewed.value, reviewDue: due.value };
                }
                form.append(group);
            }
            form.append(node('p', 'Choose the decision for this intended use. Computed scores do not select an outcome.'));
            const decision = field(form, 'Reviewer decision', select(domain.decisions, original?.decision));
            if (!original) {
                const placeholder = node('option', 'Choose an outcome');
                placeholder.value = '';
                decision.prepend(placeholder);
                decision.value = '';
            }
            decision.required = true;
            const submit = node('button', 'Save review'); submit.type = 'submit'; submit.className = 'dashboard-button';
            form.append(submit, button('Cancel', () => list(true))); content.append(form);
            form.addEventListener('submit', async event => {
                event.preventDefault();
                if (form.inert || !root.contains(form)) return;
                const payload = Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.value]));
                payload.decision = decision.value;
                const risk = readRisk();
                if (Object.keys(risk).length) payload.risk = risk;
                payload.layers = Object.fromEntries(Object.entries(layers).map(([key, items]) =>
                    [key, Object.fromEntries(Object.entries(items).map(([category, read]) => [category, read()]))]));
                try { domain.normaliseRecord(payload); } catch {
                    notice.textContent = 'Check the scope labels and dates. Each review due date must come after its review date.'; return;
                }
                form.inert = true;
                try {
                    const saved = await save(row?.recordId || null, payload);
                    if (!root.contains(form)) return;
                    if (row) rows[rows.indexOf(row)] = saved; else rows.push(saved);
                    show(saved); notice.textContent = 'Review saved.';
                } catch {
                    if (root.contains(form)) notice.textContent = 'Review could not be saved. Reload to check the current record.';
                } finally { form.inert = false; }
            });
        }
        list(false);
    }
    return { mount };
}));
