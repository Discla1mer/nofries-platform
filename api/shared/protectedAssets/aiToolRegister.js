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
            if (!rows.length) section.append(node('p', 'No AI tools recorded yet.'));
            const grid = node('div', null, 'ncsc-result-metrics');
            for (const row of rows) {
                const card = node('article', null, 'dashboard-panel improvement-action-card');
                const facts = node('dl', null, 'improvement-action-key');
                for (const [key, label, options] of fields.slice(1)) {
                    let value = row[key];
                    if (key === 'approved') value = typeof value === 'boolean' ? (value ? 'yes' : 'no') : '';
                    const display = options ? options[value] : key === 'reviewDate' ? shownDate(value) : value;
                    const detail = node('dd');
                    detail.append(node('span', display || 'Not recorded', 'work-queue-blocked-reason'));
                    facts.append(node('dt', label), detail);
                }
                card.append(node('h3', row.name), facts);
                if (canWrite === true && row.id && typeof update === 'function') card.append(button('Edit tool', () => edit(row), true));
                grid.append(card);
            }
            section.append(grid, message);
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
