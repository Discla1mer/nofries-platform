(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesNzPrivacyRegisters = factory();
}(globalThis, function () {
    'use strict';

    const systemFields = {
        name: { label: 'System or supplier', max: 120 },
        informationKinds: { label: 'Kinds of personal information', max: 300 },
        people: { label: 'Who the information is about', max: 200 },
        source: { label: 'Source', choices: { direct: 'Direct from the person', others: 'From others' } },
        noticeOrException: { label: 'How people are told or which IPP 3A exception applies', max: 500, optional: true },
        storage: { label: 'Stored in', choices: { nz: 'New Zealand', australia: 'Australia', other: 'Other country' } },
        storageCountry: { label: 'Other storage country', max: 100, optional: true },
        overseasDisclosure: { label: 'Disclosed overseas', choices: { yes: 'Yes', no: 'No' } },
        disclosureBasis: { label: 'IPP 12 basis for overseas disclosure', max: 500, optional: true },
        owner: { label: 'Owner', max: 120 },
        reviewDate: { label: 'Review date', type: 'date' }
    };
    const requestFields = {
        receivedOn: { label: 'Received date', type: 'date' },
        type: { label: 'Request type', choices: { access: 'Access', correction: 'Correction' } },
        reference: { label: 'Reference (e.g. PR-1234)', max: 9, pattern: 'PR-[0-9]{1,6}' },
        extensionDays: { label: 'Extension in working days', type: 'number', optional: true },
        extensionReason: { label: 'Extension reason', max: 300, optional: true },
        status: { label: 'Status', choices: { open: 'Open', in_progress: 'In progress', closed: 'Closed' } },
        closedOn: { label: 'Closed date', type: 'date', optional: true }
    };

    const invalid = () => new Error('privacy_register_fields_invalid');
    const isoDate = date => date.toISOString().slice(0, 10);
    const dateFormat = new Intl.DateTimeFormat('en-NZ', {
        day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'
    });
    const nzToday = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Pacific/Auckland' });

    function parseDate(value) {
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw invalid();
        const date = new Date(value + 'T00:00:00Z');
        if (Number.isNaN(date.getTime()) || isoDate(date) !== value || value.startsWith('0000')) throw invalid();
        return date;
    }

    function days(value) {
        if (!Number.isSafeInteger(value) || value < 0) throw invalid();
        return value;
    }

    function normalise(payload, fields) {
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw invalid();
        return Object.fromEntries(Object.entries(fields).map(([key, field]) => {
            const raw = Object.hasOwn(payload, key) ? payload[key] : null;
            if (field.type === 'number') return [key, days(raw ?? 0)];
            if (typeof (raw ?? '') !== 'string') throw invalid();
            const value = (raw ?? '').trim();
            if (!value && field.optional) return [key, null];
            if (!value || value.length > field.max) throw invalid();
            if (field.choices && !Object.hasOwn(field.choices, value)) throw invalid();
            if (field.pattern && !new RegExp('^' + field.pattern + '$').test(value)) throw invalid();
            if (field.type === 'date') parseDate(value);
            return [key, value];
        }));
    }

    function normaliseSystem(payload) {
        const record = normalise(payload, systemFields);
        if (record.source === 'others' && !record.noticeOrException) throw invalid();
        if (record.storage === 'other' && !record.storageCountry) throw invalid();
        if (record.overseasDisclosure === 'yes' && !record.disclosureBasis) throw invalid();
        if (record.storage !== 'other') record.storageCountry = null;
        if (record.overseasDisclosure === 'no') record.disclosureBasis = null;
        return record;
    }

    function normaliseRequest(payload) {
        const record = normalise(payload, requestFields);
        if (record.extensionDays && !record.extensionReason) throw invalid();
        if (record.status === 'closed' && (!record.closedOn || record.closedOn < record.receivedOn)) throw invalid();
        if (record.status !== 'closed') record.closedOn = null;
        if (!record.extensionDays) record.extensionReason = null;
        return record;
    }

    // Privacy Act 2020, s 7 (working day): https://www.legislation.govt.nz/act/public/2020/31/en/latest/sections/LMS23312/
    // Observed dates: https://www.govt.nz/browse/work-and-tax/public-holidays-and-work/dates-for-public-holidays-and-anniversary-days/
    const holidays = {
        '2026': new Set(['02-06', '04-03', '04-06', '04-25', '04-27', '06-01', '07-10', '10-26']),
        '2027': new Set(['02-06', '02-08', '03-26', '03-29', '04-25', '04-26', '06-07', '06-25', '10-25'])
    };

    function dueDate(receivedOn, extensionDays = 0) {
        const date = parseDate(receivedOn);
        let remaining = 20 + days(extensionDays);
        while (remaining > 0) {
            date.setUTCDate(date.getUTCDate() + 1);
            const weekday = date.getUTCDay();
            const monthDay = isoDate(date).slice(5);
            if (weekday === 0 || weekday === 6 || monthDay >= '12-25' || monthDay <= '01-15') continue;
            const yearHolidays = holidays[date.getUTCFullYear()];
            // A deadline outside the sourced calendar requires a holiday table update.
            if (!yearHolidays) return null;
            if (!yearHolidays.has(monthDay)) remaining -= 1;
        }
        return isoDate(date);
    }

    // Neutralise spreadsheet formulas and quote all cells, including multiline reasons.
    function csvCell(value) {
        const text = String(value ?? '');
        const safe = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(text) ? "'" + text : text;
        return '"' + safe.replaceAll('"', '""') + '"';
    }

    // Saved rows use { id, payload, archived }. A write can return the saved row
    // or let the host remount the component with authoritative records.
    function mount(root, { systems = [], requests = [], canWrite, add, update, asOf = nzToday.format(new Date()) }) {
        const doc = root.ownerDocument;
        const win = doc.defaultView;
        const node = (tag, text = '', className = '') => Object.assign(doc.createElement(tag), { textContent: text, className });
        function button(text, action, className = 'dashboard-button dashboard-button-secondary') {
            const control = node('button', text, className);
            control.type = 'button';
            control.addEventListener('click', () => { if (root.contains(control)) action(); });
            return control;
        }

        root.replaceChildren();
        register('privacy_system', 'Personal information map', 'system or supplier', systems, systemFields, normaliseSystem);
        register('privacy_request', 'Privacy request log', 'request', requests, requestFields, normaliseRequest);

        function register(kind, title, itemName, records, fields, validate) {
            const isRequest = kind === 'privacy_request';
            const rows = records.filter(row => !row.archived).map(row => ({ id: row.id, payload: row.payload ?? row }));
            const section = node('section', '', 'dashboard-panel');
            const heading = node('h2', title);
            heading.tabIndex = -1;
            const list = node('div');
            const editor = node('div', '', 'picture-print-hide');
            const notice = node('p', '', 'work-queue-checked picture-print-hide');
            notice.setAttribute('role', 'status');
            section.append(heading, list, editor, notice);
            root.append(section);
            const keys = Object.keys(fields);
            if (isRequest) keys.splice(3, 0, 'dueOn');
            const columns = keys.map(key => [key, { dueOn: 'Decision due date', reference: 'Reference' }[key] || fields[key].label]);
            const collator = new Intl.Collator('en-NZ', { numeric: true, sensitivity: 'base' });
            let sortedBy = keys[0];
            let ascending = true;

            function display(payload, key) {
                return fields[key]?.choices?.[payload[key]] ?? payload[key] ?? '';
            }

            function drawList() {
                const data = rows.map(row => ({
                    row, values: isRequest
                        ? { ...row.payload, dueOn: dueDate(row.payload.receivedOn, row.payload.extensionDays ?? 0) }
                        : row.payload
                }));
                data.sort((a, b) => collator.compare(display(a.values, sortedBy), display(b.values, sortedBy)) * (ascending ? 1 : -1));
                const controls = node('div', '', 'na-review-actions picture-print-hide');
                if (canWrite === true && add) controls.append(button('Add ' + itemName, () => showForm()));
                controls.append(button('Export CSV', () => {
                    const lines = [columns.map(([, label]) => label), ...data.map(({ values }) => keys.map(key => display(values, key)))];
                    const url = win.URL.createObjectURL(new win.Blob([lines.map(line => line.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
                    const link = node('a');
                    link.href = url;
                    link.download = kind.replaceAll('_', '-') + '.csv';
                    controls.append(link);
                    try { link.click(); } finally {
                        link.remove();
                        win.setTimeout(() => win.URL.revokeObjectURL(url), 0);
                    }
                }), button('Print', () => {
                    const sheet = node('article', '', 'picture-print-only');
                    sheet.append(node('h1', title));
                    for (const { values } of data) {
                        const entry = node('dl');
                        for (const [key, label] of columns) entry.append(node('dt', label), node('dd', display(values, key) || '—'));
                        sheet.append(entry);
                    }
                    const siblings = Array.from(doc.body.children).filter(el => !el.classList.contains('picture-print-hide'));
                    siblings.forEach(el => el.classList.add('picture-print-hide'));
                    doc.body.append(sheet);
                    try { win.print(); } finally { sheet.remove(); siblings.forEach(el => el.classList.remove('picture-print-hide')); }
                }));
                list.replaceChildren(controls);
                if (!data.length) {
                    list.append(node('p', 'No records yet.'));
                    return;
                }

                const table = node('table', '', 'picture-trend-table dashboard-register-table ai-register-table');
                table.setAttribute('aria-label', title);
                const thead = node('thead');
                const header = node('tr');
                const editable = canWrite === true && update && rows.some(row => row.id != null);
                for (const [key, label] of columns) {
                    const th = node('th');
                    th.setAttribute('scope', 'col');
                    if (sortedBy === key) th.setAttribute('aria-sort', ascending ? 'ascending' : 'descending');
                    th.append(button(label, () => {
                        ascending = sortedBy !== key || !ascending;
                        sortedBy = key;
                        drawList();
                        list.querySelector('[aria-sort]').querySelector('button').focus();
                    }, 'ai-register-sort'), node('span', label, 'picture-print-only'));
                    th.children[0].classList.add('picture-print-hide');
                    header.append(th);
                }
                if (editable) header.append(node('th', 'Actions', 'picture-print-hide'));
                thead.append(header);
                const tbody = node('tbody');
                for (const { row, values } of data) {
                    const tr = node('tr');
                    for (const [key, label] of columns) {
                        const date = key === 'dueOn' || fields[key].type === 'date';
                        const value = display(values, key);
                        const td = node('td');
                        const caption = node('span', label, 'ai-register-label picture-print-hide');
                        caption.setAttribute('aria-hidden', 'true');
                        const shown = date && value ? dateFormat.format(parseDate(value)) : value;
                        td.append(caption, node('span', shown || (key === 'dueOn' ? 'Holiday calendar unavailable' : '—')));
                        if (key === 'dueOn' && value && value < asOf && values.status !== 'closed') {
                            td.append(node('span', 'Overdue', 'dashboard-badge'));
                        }
                        if (key === 'reviewDate' && value && value <= asOf) td.append(node('span', 'Review due', 'dashboard-badge'));
                        tr.append(td);
                    }
                    if (editable) {
                        const actions = node('td', '', 'picture-print-hide');
                        if (row.id != null) actions.append(button('Edit', () => showForm(row)), button('Archive', () => showForm(row, true)));
                        tr.append(actions);
                    }
                    tbody.append(tr);
                }
                table.append(thead, tbody);
                const scroll = node('div', '', 'dashboard-register-scroll');
                scroll.tabIndex = 0;
                scroll.setAttribute('role', 'region');
                scroll.setAttribute('aria-label', title);
                scroll.append(table);
                list.append(scroll);
            }

            function showForm(row, archived = false) {
                const form = node('form', '', 'dashboard-profile-form');
                const fieldset = node('fieldset');
                const legend = node('legend', (archived ? 'Archive ' : row ? 'Edit ' : 'Add ') + itemName);
                const inputs = {};
                fieldset.append(legend);
                if (archived) fieldset.append(node('p', 'Archiving removes this record from the register and its exports.'));
                else {
                    if (isRequest) fieldset.append(node('p', 'Use a numbered reference. Leave names and contact details out of the log.'));
                    for (const [key, field] of Object.entries(fields)) {
                        const label = node('label', field.label, 'dashboard-field');
                        const input = node(field.choices ? 'select' : 'input');
                        input.name = key;
                        if (field.choices) {
                            for (const [value, text] of Object.entries({ '': 'Choose an option', ...field.choices })) {
                                input.append(Object.assign(node('option', text), { value }));
                            }
                        } else input.type = field.type || 'text';
                        if (field.type === 'number') input.min = '0';
                        if (field.max) input.maxLength = field.max;
                        if (field.pattern) input.pattern = field.pattern;
                        input.required = !field.optional;
                        input.value = row?.payload[key] ?? '';
                        label.append(input);
                        fieldset.append(label);
                        inputs[key] = input;
                    }
                }

                function close() {
                    editor.replaceChildren();
                    list.hidden = false;
                    heading.focus();
                }

                const submit = node('button', archived ? 'Confirm archive' : 'Save', 'dashboard-button');
                submit.type = 'submit';
                fieldset.append(submit, button('Cancel', () => {
                    if (fieldset.disabled) return;
                    notice.textContent = '';
                    close();
                }));
                form.append(fieldset);
                form.addEventListener('submit', async event => {
                    event.preventDefault();
                    if (!root.contains(form) || fieldset.disabled) return;
                    let payload;
                    try {
                        const draft = archived ? row.payload : Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.value]));
                        if (!archived && isRequest) draft.extensionDays = Number(draft.extensionDays);
                        payload = validate(draft);
                    } catch {
                        notice.textContent = isRequest
                            ? 'Check the dates and numbered reference. An extension needs a reason and a closed request needs a closed date.'
                            : 'Complete the required fields. Add a country for other storage, a notice or exception for indirect collection, and a basis for overseas disclosure.';
                        return;
                    }
                    fieldset.disabled = true;
                    notice.textContent = archived ? 'Archiving…' : 'Saving…';
                    try {
                        const saved = row ? await update(row.id, payload, archived) : await add(kind, payload);
                        if (saved === false) throw new Error();
                        if (!root.contains(form)) return;
                        if (row) rows.splice(rows.indexOf(row), 1);
                        if (!archived) rows.push({ id: saved?.id ?? row?.id, payload: saved?.payload ?? payload });
                        drawList();
                        close();
                        notice.textContent = archived ? 'Record archived.' : 'Record saved.';
                    } catch {
                        notice.textContent = 'Could not ' + (archived ? 'archive' : 'save') + ' the record. Try again.';
                    } finally { fieldset.disabled = false; }
                });
                notice.textContent = '';
                list.hidden = true;
                editor.replaceChildren(form);
                (Object.values(inputs)[0] || submit).focus();
            }

            drawList();
        }
    }

    return { normaliseSystem, normaliseRequest, dueDate, mount };
}));
