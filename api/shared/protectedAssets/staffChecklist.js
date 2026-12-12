(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesStaffChecklist = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const training = 'Security awareness training';
    const policy = 'Policy acknowledgement';
    const tasks = {
        'Starting work': ['Confirm access for the role', 'Set up multi-factor authentication', training, policy],
        'Leaving work': ['Hand over work files', 'Remove access', 'Collect equipment'],
        'Training only': [training],
        'Policy only': [policy]
    };
    const roles = ['Team lead', 'IT manager', 'Business owner', 'People lead'];
    const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Pacific/Auckland' }).format(new Date());
    function validDate(value) {
        return /^(?!0000)\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value)) &&
            new Date(value).toISOString().slice(0, 10) === value;
    }

    // Only fixed choices, numeric references, dates and a restricted policy code reach the CSV.
    function mount(root, isCurrent) {
        const doc = root.ownerDocument, win = doc.defaultView;
        const records = [];
        let changed = false;
        function node(tag, text = '', className = '') {
            const el = doc.createElement(tag);
            el.className = className;
            el.textContent = text;
            return el;
        }
        const panel = node('details', '', 'dashboard-panel staff-checklist');
        const active = () => root.contains(panel) && isCurrent();
        const fields = node('div', '', 'staff-fields');
        const list = node('div');
        const status = node('p');
        status.setAttribute('role', 'status');
        function button(label, handler, secondary = false) {
            const el = node('button', label, 'dashboard-button' + (secondary ? ' dashboard-button-secondary' : ''));
            el.type = 'button';
            el.addEventListener('click', () => { if (active() && panel.contains(el)) handler(); });
            return el;
        }
        function field(label, type, choices) {
            const wrap = node('label', label, 'dashboard-field');
            const input = node(choices ? 'select' : 'input');
            if (choices) {
                for (const choice of choices) input.append(node('option', choice));
                input.value = choices[0];
            } else input.type = type;
            input.autocomplete = 'off';
            wrap.append(input);
            fields.append(wrap);
            return input;
        }
        const flow = field('Checklist', null, Object.keys(tasks));
        const staff = field('Staff number', 'text');
        staff.inputMode = 'numeric';
        const owner = field('Owner', null, roles);
        const due = field('Due date', 'date');
        const version = field('Policy code and version', 'text');
        version.placeholder = 'ACCESS-v2';
        flow.addEventListener('change', () => {
            version.parentElement.hidden = !tasks[flow.value].includes(policy);
            if (version.parentElement.hidden) version.value = '';
        });
        function warn(input, message) {
            status.textContent = message;
            input.focus();
        }
        const add = button('Add checklist', () => {
            if (!Object.hasOwn(tasks, flow.value) || !roles.includes(owner.value)) return;
            if (!/^[0-9]{1,6}$/.test(staff.value)) return warn(staff, 'Use one to six digits for the staff number.');
            if (!validDate(due.value)) return warn(due, 'Choose a due date.');
            const requested = tasks[flow.value];
            if (requested.includes(policy) && !/^[A-Za-z][A-Za-z0-9_-]{0,17}-v\d{1,5}(\.\d{1,3})?$/i.test(version.value)) {
                return warn(version, 'Use a short policy code and version, such as ACCESS-v2.');
            }
            const rows = requested.map(task => ({ staff: 'Staff-' + staff.value, owner: owner.value, due: due.value,
                task, version: task === policy ? version.value : '', completed: '' }));
            if (records.some(row => rows.some(next => next.staff === row.staff && next.task === row.task &&
                next.version === row.version && next.due === row.due))) {
                return warn(staff, 'A task for this staff number and due date is already listed.');
            }
            changed = true;
            records.push(...rows);
            staff.value = '';
            appendChecklist(rows);
            progress();
            staff.focus();
        });
        const unfinishedDate = () => Array.from(list.querySelectorAll('input')).find(input => input.value && !input.parentElement.hidden);
        const dirty = () => active() && (changed || staff.value || unfinishedDate());
        function beforeUnload(event) {
            if (!dirty()) return;
            event.preventDefault();
            event.returnValue = '';
        }
        const download = button('Download CSV', () => {
            if (!records.length) return;
            const unfinished = unfinishedDate();
            if (unfinished) return warn(unfinished, 'Confirm or clear the completion date before downloading.');
            const lines = [['Staff reference', 'Owner', 'Due', 'Task', 'Policy version', 'Status', 'Completed on'],
                ...records.map(row => [row.staff, row.owner, row.due, row.task, row.version, state(row), row.completed])];
            try {
                const blob = new win.Blob([lines.map(line => line.join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
                const link = node('a');
                link.href = win.URL.createObjectURL(blob);
                link.download = 'staff-checklist.csv';
                try { link.click(); changed = false; }
                finally { win.setTimeout(() => win.URL.revokeObjectURL(link.href), 1000); }
            } catch { status.textContent = 'Could not download the checklist. Try again.'; }
        }, true);
        const state = row => !row.completed ? 'Pending' : row.task === policy ? 'Acknowledged' : 'Complete';
        function progress() {
            download.hidden = !records.length;
            const count = records.filter(row => row.completed).length;
            status.textContent = records.length ? count + ' of ' + records.length + ' complete.' : '';
        }
        function appendChecklist(rows) {
            const group = node('section');
            group.setAttribute('aria-label', rows[0].staff + ' · ' + flow.value);
            for (const row of rows) {
                const item = node('div', '', 'staff-task');
                const title = row.task + (row.version ? ' · ' + row.version : '');
                const info = node('div');
                info.append(node('strong', title), node('div', row.staff + ' · ' + row.owner + ' · Due ' + row.due));
                const label = node('label', 'Completed on', 'dashboard-field');
                const date = node('input');
                date.type = 'date';
                date.max = today();
                date.autocomplete = 'off';
                date.setAttribute('aria-label', 'Completed on for ' + row.staff + ' · ' + title);
                label.append(date);
                item.setAttribute('role', 'group');
                item.setAttribute('aria-label', row.staff + ' · ' + title);
                const summary = node('span');
                const confirm = button(row.task === policy ? 'Record acknowledgement' : 'Mark complete', () => {
                    if (!validDate(date.value) || date.value > today()) return warn(date, 'Choose a completion date up to today.');
                    changed = true;
                    row.completed = date.value;
                    showState();
                    undo.focus();
                }, true);
                const undo = button('Undo', () => {
                    changed = true;
                    row.completed = date.value = '';
                    showState();
                    date.focus();
                }, true);
                function showState() {
                    label.hidden = confirm.hidden = Boolean(row.completed);
                    undo.hidden = !row.completed;
                    summary.textContent = state(row) + (row.completed ? ' · ' + row.completed : '');
                    progress();
                }
                showState();
                info.append(summary);
                if (row.task === policy) info.append(node('p', 'Record only after the staff member confirms they read and accepted this version.'));
                item.append(info, label, confirm, undo);
                group.append(item);
            }
            const remove = button('Remove checklist', () => {
                if (!win.confirm('Remove this checklist for ' + rows[0].staff + ' from the page?')) return;
                if (!active()) return;
                for (const row of rows) records.splice(records.indexOf(row), 1);
                changed = records.length > 0;
                group.remove();
                progress();
                staff.focus();
            }, true);
            group.append(remove);
            list.append(group);
        }
        const actions = node('div', '', 'na-review-actions');
        actions.append(add, download);
        panel.append(node('summary', 'Staff training and checklists'),
            node('p', 'Use staff numbers only. Download the CSV before leaving this page. No Fries does not save these records.'),
            fields, actions, status, list);
        root.append(panel);
        progress();
        win.addEventListener('beforeunload', beforeUnload);
        return {
            requestLeave(accept) {
                if (dirty() && !win.confirm('Leave without downloading your staff checklist changes?')) return false;
                return accept();
            },
            destroy() {
                win.removeEventListener('beforeunload', beforeUnload);
                panel.remove();
                records.length = 0;
                panel.replaceChildren();
            }
        };
    }
    return { mount };
}));
