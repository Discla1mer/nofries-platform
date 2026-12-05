(function (root, build) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = build(require('./requirementsRegister'), require('./reviewScreen'));
    else root.NoFriesRequirementsPage = build(root.NoFriesRequirementsRegister, root.NoFriesRequirementsReview);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (content, review) {
    'use strict';
    const { fields, statuses, createRegister } = content;
    let nextView = 0;
    // Deliberately unregistered. A future host must remount when the organisation changes.
    function mountRequirementsPage(host, { importEnabled = false } = {}) {
        const doc = host.ownerDocument, register = createRegister();
        const el = (tag, text, cls) => {
            const node = doc.createElement(tag);
            if (text) node.textContent = text;
            if (cls) node.className = cls;
            return node;
        };
        const btn = (text, secondary = false) => {
            const node = el('button', text, 'dashboard-button' + (secondary ? ' dashboard-button-secondary' : ''));
            node.type = 'button';
            return node;
        };
        const viewId = ++nextView;
        const page = el('section');
        const header = el('header', '', 'dashboard-page-heading');
        header.append(el('h1', 'Your requirements'), el('p', 'This list clears when you leave or refresh this page.', 'dashboard-intro'));
        const add = btn('Add a requirement');
        const importButton = importEnabled === true ? btn('Import from text', true) : null;
        const feedback = el('p', '', 'dashboard-muted');
        feedback.setAttribute('role', 'status');
        const body = el('div');
        function showList(focusId) {
            const rows = register.list();
            const list = el('ul', '', 'dashboard-attention-list');
            list.setAttribute('aria-label', 'Requirements');
            let focusTarget = add;
            for (const row of rows) {
                const item = el('li', '', 'dashboard-attention-item');
                const title = el('h2', row.name);
                const facts = el('dl', '', 'dashboard-facts');
                for (const [label, value] of [['Source', row.source], ['Owner', row.owner || 'Unassigned'], ['Status', row.status]]) {
                    facts.append(el('dt', label), el('dd', value));
                }
                const edit = btn('Edit', true);
                edit.setAttribute('aria-label', 'Edit ' + row.name);
                edit.addEventListener('click', () => showEditor(row));
                if (row.id === focusId) focusTarget = edit;
                item.append(title, facts, edit);
                list.append(item);
            }
            const panel = el('div', '', 'dashboard-panel');
            panel.append(rows.length ? list : el('p', 'No requirements added yet.'));
            body.replaceChildren(panel);
            add.hidden = false;
            if (importButton) importButton.hidden = false;
            if (focusId !== undefined) focusTarget.focus();
        }
        function showEditor(row) {
            add.hidden = true;
            if (importButton) importButton.hidden = true;
            feedback.textContent = '';
            const form = el('form', '', 'dashboard-panel dashboard-profile-form');
            form.autocomplete = 'off';
            form.append(el('h2', row ? 'Edit requirement' : 'New requirement'));
            const inputs = {};
            for (const [key, title] of Object.entries(fields)) {
                const label = el('label', title);
                const input = el(key === 'status' ? 'select' : 'input');
                if (key === 'status') {
                    for (const status of statuses) input.append(el('option', status));
                } else {
                    input.type = 'text';
                    input.required = key !== 'owner';
                    if (key === 'source') input.placeholder = 'e.g. Customer contract or insurer';
                    input.addEventListener('input', () => input.setCustomValidity(''));
                }
                input.value = row ? row[key] : key === 'status' ? statuses[0] : '';
                input.id = 'own-requirement-' + viewId + '-' + key;
                label.htmlFor = input.id;
                const field = el('div');
                field.append(label, input);
                inputs[key] = input;
                form.append(field);
            }
            const actions = el('div', '', 'dashboard-contact-actions');
            const submit = btn(row ? 'Update requirement' : 'Add requirement');
            submit.type = 'submit';
            const cancel = btn('Cancel', true);
            cancel.addEventListener('click', () => showList(row?.id ?? null));
            actions.append(submit, cancel);
            form.append(actions);
            form.addEventListener('submit', event => {
                event.preventDefault();
                for (const key of ['name', 'source']) {
                    if (!inputs[key].value.trim()) {
                        inputs[key].setCustomValidity('Enter a ' + fields[key].toLowerCase() + '.');
                        inputs[key].reportValidity();
                        return;
                    }
                }
                const values = Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, v.value]));
                const id = register.save(values, row?.id ?? null);
                showList(id);
                feedback.textContent = row ? 'Requirement updated.' : 'Requirement added.';
            });
            body.replaceChildren(form);
            inputs.name.focus();
        }
        add.addEventListener('click', () => showEditor(null));
        if (importButton) {
            importButton.addEventListener('click', () => {
                add.hidden = importButton.hidden = true;
                feedback.textContent = '';
                review.mountRequirementsReview(body, {
                    onImport(names, source) {
                        const ids = register.addBatch(names, source);
                        showList(ids[0]);
                        feedback.textContent = ids.length === 1 ? '1 requirement added.' : ids.length + ' requirements added.';
                    },
                    onCancel() {
                        showList();
                        importButton.focus();
                    }
                });
            });
            const tools = el('div', '', 'dashboard-contact-actions');
            tools.append(add, importButton);
            header.append(tools);
        } else header.append(add);
        page.append(header, feedback, body);
        host.replaceChildren(page);
        showList();
        return () => { register.clear(); page.remove(); };
    }
    return { mountRequirementsPage };
}));
