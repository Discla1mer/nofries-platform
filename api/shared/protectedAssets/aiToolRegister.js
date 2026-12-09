(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesAiToolRegister = factory();
}(globalThis, function () {
    'use strict';
    const fields = [
        ['name', 'Tool name'], ['usedFor', 'Used for'], ['owner', 'Owner'], ['data', 'Information it sees'],
        ['account', 'Account', { company: 'Company', personal: 'Personal' }],
        ['approved', 'Approved', { yes: 'Yes', no: 'No' }], ['reviewDate', 'Review date']
    ];
    // Show a saved YYYY-MM-DD review date as "1 Mar 2027", the date itself in any time zone.
    const dateFormat = new Intl.DateTimeFormat('en-NZ', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    const shownDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z'))
        ? dateFormat.format(new Date(value + 'T00:00:00Z')) : value;
    // Host rows are flat {id, ...payload}. add(payload) may return the saved row
    // with its id, or the host can remount with authoritative records after a write.
    function mount(root, { records = [], canWrite, add, update }) {
        const rows = records.filter(row => !row.archived).slice();
        const collator = new Intl.Collator('en-NZ', { numeric: true, sensitivity: 'base' });
        let sortKey = null, ascending = true;
        function valueFor(row, key, options) {
            if (key === 'approved') return typeof row.approved === 'boolean' ? (row.approved ? 'Yes' : 'No') : '';
            return options ? options[row[key]] || '' : row[key] || '';
        }
        function node(tag, text, className) {
            const el = root.ownerDocument.createElement(tag);
            if (text != null) el.textContent = text;
            if (className) el.className = className;
            return el;
        }
        const section = node('section', null, 'work-queue-blocked-reason');
        const message = node('p', '', 'work-queue-checked');
        message.setAttribute('role', 'status');
        root.replaceChildren(section);
        function button(label, run, secondary = false) {
            const el = node('button', label, 'dashboard-button' + (secondary ? ' dashboard-button-secondary' : ''));
            el.type = 'button';
            el.addEventListener('click', () => { if (root.contains(el) && !section.inert) run(); });
            return el;
        }
        function list(focus) {
            const heading = node('h2', 'AI tool register');
            heading.tabIndex = -1;
            section.replaceChildren(heading);
            if (focus) heading.focus();
            if (canWrite === true && typeof add === 'function') section.append(button('Add a tool', () => edit()));
            if (!rows.length) {
                section.append(node('p', 'No AI tools recorded yet.'), message);
                return;
            }
            const table = node('table', null, 'ai-register-table dashboard-register-table');
            table.setAttribute('aria-label', 'AI tool register');
            const head = node('thead'), header = node('tr'), body = node('tbody');
            const filter = node('label', 'Filter tools', 'dashboard-field dashboard-register-filter');
            const search = node('input');
            search.type = 'search';
            search.value = '';
            filter.append(search);
            const empty = node('p', 'No matching tools.', 'dashboard-register-filter');
            empty.setAttribute('role', 'status');
            function filterRows() {
                const term = search.value.trim().toLocaleLowerCase('en-NZ');
                for (const row of body.children) {
                    row.className = row.textContent.toLocaleLowerCase('en-NZ').includes(term) ? '' : 'dashboard-register-excluded';
                }
                empty.hidden = Array.from(body.children).some(row => !row.classList.contains('dashboard-register-excluded'));
            }
            search.addEventListener('input', filterRows);
            const headers = new Map();
            const showEdit = canWrite === true && typeof update === 'function' && rows.some(row => row.id);
            function drawRows() {
                const ordered = rows.slice();
                if (sortKey) {
                    const options = fields.find(([key]) => key === sortKey)[2];
                    ordered.sort((a, b) => {
                        const left = valueFor(a, sortKey, options), right = valueFor(b, sortKey, options);
                        if (!left || !right) return Number(!left) - Number(!right);
                        return collator.compare(left, right) * (ascending ? 1 : -1);
                    });
                }
                body.replaceChildren();
                for (const row of ordered) {
                    const tr = node('tr');
                    for (const [key, label, options] of fields) {
                        const cell = node(key === 'name' ? 'th' : 'td');
                        if (key === 'name') cell.setAttribute('scope', 'row');
                        const caption = node('span', label, 'ai-register-label');
                        caption.setAttribute('aria-hidden', 'true');
                        const value = valueFor(row, key, options);
                        cell.append(caption, node('span', (key === 'reviewDate' ? shownDate(value) : value) || 'Not recorded'));
                        tr.append(cell);
                    }
                    if (showEdit) {
                        const cell = node('td');
                        if (row.id) {
                            const control = button('Edit tool', () => edit(row), true);
                            control.setAttribute('aria-label', 'Edit tool: ' + row.name);
                            cell.append(control);
                        }
                        tr.append(cell);
                    }
                    body.append(tr);
                }
                filterRows();
            }
            for (const [key, label] of fields) {
                const th = node('th'); th.setAttribute('scope', 'col');
                headers.set(key, th);
                if (key === sortKey) th.setAttribute('aria-sort', ascending ? 'ascending' : 'descending');
                if (rows.length > 1) {
                    const control = button(label, () => {
                        if (sortKey) headers.get(sortKey).removeAttribute('aria-sort');
                        ascending = sortKey !== key || !ascending;
                        sortKey = key;
                        th.setAttribute('aria-sort', ascending ? 'ascending' : 'descending');
                        drawRows();
                        message.textContent = 'Sorted by ' + label + ', ' + (ascending ? 'ascending.' : 'descending.');
                    });
                    control.className = 'ai-register-sort';
                    th.append(control);
                } else th.textContent = label;
                header.append(th);
            }
            if (showEdit) {
                const actions = node('th', 'Actions'); actions.setAttribute('scope', 'col'); header.append(actions);
            }
            head.append(header); table.append(head, body);
            drawRows();
            section.append(filter, table, empty, message);
        }
        function edit(row) {
            const card = node('div', null, 'dashboard-panel improvement-action-card');
            const form = node('form', null, 'dashboard-profile-form');
            const inputs = {};
            for (const [key, label, options] of fields) {
                const wrap = node('label', label, 'dashboard-field');
                const input = node(options ? 'select' : 'input');
                if (options) {
                    for (const [value, text] of Object.entries({ '': 'Choose an option', ...options })) {
                        const option = node('option', text);
                        option.value = value;
                        input.append(option);
                    }
                } else input.type = key === 'reviewDate' ? 'date' : 'text';
                input.value = key === 'approved' && typeof row?.approved === 'boolean' ? (row.approved ? 'yes' : 'no') : (row?.[key] ?? '');
                input.required = key === 'name' || Boolean(options);
                wrap.append(input);
                form.append(wrap);
                inputs[key] = input;
            }
            const submit = node('button', 'Save tool', 'dashboard-button');
            submit.type = 'submit';
            const controls = node('div', null, 'na-review-actions');
            controls.append(submit, button('Cancel', () => { message.textContent = ''; list(true); }, true));
            form.append(controls);
            form.addEventListener('submit', async event => {
                event.preventDefault();
                if (!root.contains(form) || section.inert) return;
                const payload = Object.fromEntries(fields.map(([key]) => [key, inputs[key].value.trim()]));
                if (!payload.name || !payload.account || !payload.approved) {
                    message.textContent = 'Enter a tool name and choose an account and approval decision.';
                    return;
                }
                payload.approved = payload.approved === 'yes';
                payload.reviewDate ||= null;
                section.inert = true;
                message.textContent = 'Saving…';
                try {
                    const saved = row ? await update(row.id, payload) : await add(payload);
                    if (saved === false) throw new Error();
                    if (!root.contains(form)) return;
                    if (row) rows[rows.indexOf(row)] = { ...row, ...payload, ...saved };
                    else rows.push({ ...payload, ...saved });
                    section.inert = false;
                    list(true);
                    message.textContent = 'Tool saved.';
                } catch {
                    message.textContent = 'Could not save this tool. Try again.';
                } finally { section.inert = false; }
            });
            card.append(node('h2', row ? 'Edit tool' : 'Add a tool'), form);
            section.replaceChildren(card, message);
            message.textContent = '';
            inputs.name.focus();
        }
        list(false);
    }
    return { mount };
}));
