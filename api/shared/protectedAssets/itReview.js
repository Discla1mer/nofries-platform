(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory(require('../tools/itReviewContent'), require('./checkHeadlines'));
    else root.NoFriesItReview = factory(root.NoFriesItReviewContent, root.NoFriesCheckHeadlines);
}(typeof globalThis === 'undefined' ? this : globalThis, function (content, headlines) {
    'use strict';

    const {inputs, findings} = content;
    const groups = [
        ['device_group', 'Devices', 'device group'], ['licence', 'Licences', 'licence'],
        ['subscription', 'Other subscriptions', 'subscription']
    ];
    const money = new Intl.NumberFormat('en-NZ', {minimumFractionDigits: 2, maximumFractionDigits: 2});
    // The host passes its active IT rows as {device_group: [], licence: [], subscription: [],
    // support: {}, actions: {[findingId]: {owner, status, dueDate}}}. See inputs for row fields.
    // save(snapshot) may return a promise. The host maps stable row ids to its records.
    function mount(root, {inputs: initial = {}, canWrite = false, save, requestHelp, layout, pageHeading} = {}) {
        const state = structuredClone(initial);
        for (const [kind] of groups) state[kind] ??= [];
        state.support ??= {};
        state.actions ??= {};
        const writable = canWrite === true && typeof save === 'function';
        const doc = root.ownerDocument;
        const node = (tag, text, className) => {
            const el = doc.createElement(tag);
            if (text != null) el.textContent = text;
            if (className) el.className = className;
            return el;
        };
        const page = node('section', null, 'dashboard-muted');
        page.style.setProperty('--dashboard-ink', '#261f17');
        page.style.setProperty('--dashboard-muted', '#4b3a24');
        page.style.setProperty('--button-ink', '#261f17');
        root.replaceChildren(page);
        const status = node('p');
        status.setAttribute('role', 'status');
        let busy = false;
        const active = () => !busy && root.contains(page);
        function button(label, fn, primary = false) {
            const el = node('button', label, primary ? 'dashboard-button' : 'dashboard-button dashboard-button-secondary');
            el.type = 'button';
            el.addEventListener('click', () => { if (active()) fn(); });
            return el;
        }
        function fields(schema, row, changed = () => {}) {
            const box = node('div', null, 'dashboard-profile-form');
            for (const [key, label, type] of schema) {
                const wrap = node('label', label, 'dashboard-field');
                const choices = Array.isArray(type);
                const field = node(choices ? 'select' : 'input');
                field.name = key;
                if (choices) {
                    for (const value of ['', ...type]) {
                        const option = node('option', value || 'Not recorded');
                        option.value = value;
                        field.append(option);
                    }
                } else if (type === 'count' || type === 'money') {
                    field.type = 'number';
                    field.min = '0';
                    field.step = type === 'count' ? '1' : '0.01';
                } else field.type = type;
                field.value = row[key] ?? '';
                field.disabled = !writable;
                field.addEventListener('input', () => {
                    if (!writable || !active()) return;
                    row[key] = field.type === 'number' && field.value !== '' ? Number(field.value) : field.value || null;
                    changed();
                });
                wrap.append(field);
                box.append(wrap);
            }
            return box;
        }
        function saveButton(form, label, done) {
            const submit = node('button', label, 'dashboard-button');
            submit.type = 'submit';
            form.addEventListener('submit', async event => {
                event.preventDefault();
                if (!writable || !active()) return;
                busy = true;
                const controls = Array.from(page.querySelectorAll('button, input, select')).filter(el => !el.disabled);
                controls.forEach(el => { el.disabled = true; });
                status.textContent = 'Saving…';
                try {
                    await save(structuredClone(state));
                    if (root.contains(page)) {
                        done();
                        status.textContent = 'Review saved.';
                    }
                } catch {
                    status.textContent = 'Could not save your review. Your entries are here to try again.';
                } finally {
                    busy = false;
                    controls.forEach(el => { el.disabled = false; });
                }
            });
            form.append(submit);
        }
        function view(title, focus) {
            const heading = title === 'IT review' && pageHeading ? pageHeading : node('h2', title);
            heading.tabIndex = -1;
            status.textContent = '';
            page.replaceChildren();
            if (heading !== pageHeading) page.append(heading);
            if (focus) heading.focus();
        }
        function entry(focus = true) {
            view('IT review', focus);
            page.append(node('p', 'Use your asset list and latest bills. Leave anything you do not know blank.'));
            const form = node('form');
            const filter = node('label', 'Filter entries', 'dashboard-field dashboard-register-filter');
            const search = node('input');
            search.type = 'search';
            search.value = '';
            filter.append(search);
            const table = node('table', null, 'picture-trend-table dashboard-register-table dashboard-register-wide');
            table.setAttribute('aria-label', 'IT review entries');
            const head = node('thead'), header = node('tr'), body = node('tbody');
            head.append(header);
            table.append(head, body);
            for (const title of ['Entry', 'Type', 'Actions']) {
                const th = node('th', title);
                th.scope = 'col';
                header.append(th);
            }
            const empty = node('p', 'No matching entries.', 'dashboard-register-filter');
            empty.setAttribute('role', 'status');
            function filterEntries() {
                const term = search.value.trim().toLocaleLowerCase('en-NZ');
                for (const row of body.children) {
                    row.className = row.textContent.toLocaleLowerCase('en-NZ').includes(term) ? '' : 'dashboard-register-excluded';
                }
                empty.hidden = Array.from(body.children).some(row => !row.classList.contains('dashboard-register-excluded'));
                table.hidden = filter.hidden = body.children.length === 0;
                if (table.hidden) empty.hidden = true;
            }
            search.addEventListener('input', filterEntries);
            page.append(filter, table, empty);
            // Joel, 10 Dec 2026: no arrow drop-downs. One button per part; the chosen part shows below.
            const tabs = node('div', null, 'panel-tabs');
            tabs.setAttribute('aria-label', 'Parts of the IT review');
            const panels = [];
            function addPanel(section, label) {
                section.classList.add('panel-tab-body');
                const tab = node('button', label());
                tab.type = 'button';
                tab.addEventListener('click', () => { for (const other of panels) other.section.open = other.section === section; sync(); });
                section.addEventListener('toggle', () => { if (section.open) { for (const other of panels) if (other.section !== section) other.section.open = false; } sync(); });
                panels.push({ section, tab, label });
                tabs.append(tab);
            }
            function sync() {
                for (const panel of panels) {
                    panel.tab.textContent = panel.label();
                    panel.tab.setAttribute('aria-pressed', String(panel.section.open));
                }
            }
            form.append(tabs);
            for (const [kind, title, singular] of groups) {
                const section = node('details', null, 'ncsc-scorecard');
                const summary = node('summary');
                const rows = node('div', null, 'ncsc-result-metrics');
                const update = () => { summary.textContent = title + ' (' + state[kind].length + ')'; sync(); };
                function appendRow(row) {
                    const block = node('fieldset');
                    const summaryRow = node('tr');
                    body.append(summaryRow);
                    const name = node('th', row.name || singular);
                    name.scope = 'row';
                    summaryRow.append(name, node('td', title));
                    const legend = node('legend', name.textContent, 'visually-hidden');
                    const open = button(writable ? 'Edit entry' : 'View entry', () => {
                        section.open = true;
                        const target = writable ? block.querySelector('input, select') : block;
                        target.focus();
                    });
                    block.tabIndex = -1;
                    const action = node('td');
                    action.append(open);
                    summaryRow.append(action);
                    const refreshName = () => {
                        legend.textContent = name.textContent = row.name || singular;
                        open.setAttribute('aria-label', (writable ? 'Edit ' : 'View ') + name.textContent);
                    };
                    block.append(legend, fields(inputs[kind], row, () => {
                        refreshName();
                        filterEntries();
                    }));
                    refreshName();
                    if (writable) block.append(button('Remove ' + singular, () => {
                        state[kind].splice(state[kind].indexOf(row), 1);
                        block.remove();
                        summaryRow.remove();
                        filterEntries();
                        update();
                        panels.find(panel => panel.section === section)?.tab.focus();
                    }));
                    rows.append(block);
                    return block;
                }
                addPanel(section, () => summary.textContent);
                update();
                section.append(summary, rows);
                state[kind].forEach(appendRow);
                if (writable) section.append(button('Add ' + singular, () => {
                    const row = {id: crypto.randomUUID()};
                    state[kind].push(row);
                    appendRow(row).querySelector('input').focus();
                    filterEntries();
                    update();
                }));
                form.append(section);
            }
            filterEntries();
            const support = node('details', null, 'ncsc-scorecard');
            support.append(node('summary', 'Support and backups'), fields(inputs.support, state.support));
            form.append(support);
            addPanel(support, () => 'Support and backups');
            panels[0].section.open = true;
            sync();
            if (writable) saveButton(form, 'Save and see findings', results);
            else form.append(button('See findings', results));
            page.append(form, status);
        }
        function results(focus = true) {
            view('Findings', focus);
            const form = node('form');
            const lists = {saving: node('div', null, 'ncsc-result-metrics'), risk: node('div', null, 'ncsc-result-metrics')};
            const list = findings(state);
            if (hasInputs()) page.append(headlines.card(doc, headlines.itReview(list)));
            for (const finding of list) {
                const card = node('article', null, 'ncsc-scorecard');
                card.append(node('h4', finding.title));
                if (finding.kind === 'saving') {
                    if (finding.monthlyNZD === null) card.append(node('p', 'Monthly saving unknown.'));
                    else {
                        card.append(node('p', 'NZ$' + money.format(finding.monthlyNZD), 'ncsc-result-value'),
                            node('p', 'Possible saving per month'));
                        if (layout === 'findings-first' && finding.seats) {
                            const {paid, used, perSeat} = finding.seats;
                            card.append(node('p', '(' + paid + ' paid − ' + used + ' in use) × NZ$' +
                                money.format(perSeat) + ' per seat per month.'));
                        }
                    }
                }
                card.append(node('p', finding.nextStep));
                const details = node('details');
                const action = state.actions[finding.id] || {};
                const controls = fields(inputs.action, action, () => { state.actions[finding.id] = action; });
                details.append(node('summary', 'Follow-up action'), controls);
                card.append(details);
                lists[finding.kind].append(card);
            }
            for (const [kind, title] of [['saving', 'Potential savings'], ['risk', 'Risks to review']]) {
                if (lists[kind].children.length) form.append(node('h3', title), lists[kind]);
            }
            if (!list.length) form.append(node('p', 'No findings from the details entered so far.'));
            if (writable && list.length) saveButton(form, 'Save follow-up actions', results);
            const nav = node('div', null, 'picture-toolbar');
            nav.append(button(writable ? 'Review entries' : 'View entries', entry));
            if (canWrite === true && typeof requestHelp === 'function') {
                const help = button('Have No Fries manage this', async () => {
                    if (help.disabled) return;
                    help.disabled = true;
                    try { await requestHelp('managed_it_core'); }
                    catch { status.textContent = 'Could not request help. Try again.'; }
                    finally { help.disabled = false; }
                }, true);
                nav.append(help);
            }
            if (layout === 'findings-first') page.append(form, nav, status);
            else page.append(nav, form, status);
        }
        function hasInputs() {
            return groups.some(([kind]) => state[kind].some(row => Object.entries(row).some(([key, value]) =>
                key !== 'id' && value != null && value !== ''))) || Object.values(state.support).some(value => value != null && value !== '');
        }
        if (groups.some(([kind]) => state[kind].length) || Object.keys(state.support).length) results(false);
        else entry(false);
    }
    return {mount};
}));
