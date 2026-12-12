(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesRiskWorksheet = factory();
}(globalThis, function () {
    'use strict';

    // A working copy for a meeting. Only a review added here can supply an assessment.
    // Keep the source action and parent fixed across reviews. Never copy evidence or actor IDs.
    function open(host, { actions, source, day, current, readLinks }) {
        const doc = host.ownerDocument, win = doc.defaultView;
        const risks = [], dialog = doc.createElement('dialog');
        dialog.className = 'risk-worksheet';
        dialog.setAttribute('aria-label', 'Risk register');
        const node = (tag, text, className) => {
            const el = doc.createElement(tag);
            if (text) el.textContent = text;
            if (className) el.className = className;
            return el;
        };
        const live = () => {
            if (!current()) dialog.remove();
            return host.contains(dialog) && dialog.open;
        };
        const button = (label, run, secondary = false) => {
            const b = node('button', label, 'dashboard-button' + (secondary ? ' dashboard-button-secondary' : ''));
            b.type = 'button';
            b.addEventListener('click', () => { if (live() && dialog.contains(b) && !b.disabled) run(); });
            return b;
        };
        const title = node('h2', 'Risk register'), content = node('div');
        const warning = node('p', 'Working copy only. Print before closing or leaving this page. Nothing here changes your plan or approves a risk.', 'dashboard-muted');
        const close = () => {
            if (changed && !win.confirm('Discard this working copy and all its reviews?')) return;
            dialog.close();
            dialog.remove();
        };
        let changed = false, links;
        dialog.addEventListener('input', () => { changed = true; });
        dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
        const top = node('div', '', 'risk-heading');
        top.append(title, button('Close', close, true));
        dialog.append(top, warning, content);
        host.append(dialog);
        dialog.showModal();

        function sheet(paper) {
            const copy = node('section', '', 'risk-copy');
            if (paper) copy.append(node('h2', 'Risk register · working copy'),
                node('p', 'Manual assessments and treatment decisions. No risk approvals or scores.'));
            copy.append(node('p', source));
            for (const risk of risks) {
                const row = node('section'), heading = node('h3', risk.name);
                row.append(heading);
                if (risk.parent) row.append(node('p', 'Part of ' + risk.parent.name));
                row.append(node('p', risk.action.work), node('p', risk.action.label, 'dashboard-muted'));
                if (risk.link) row.append(node('p', 'Monthly review · ' + risk.link));
                for (const [index, review] of risk.reviews.entries()) {
                    const item = node('div', '', 'risk-entry');
                    item.append(node('h4', (index ? 'Earlier review' : 'Latest review') + ' · ' + day(review.on) + ' · ' + review.by),
                        node('p', 'Owner · ' + review.owner + '   /   Next review · ' + day(review.next)),
                        node('p', 'Likelihood · ' + (review.likelihood || 'Not assessed') + '   /   Impact · ' + (review.impact || 'Not assessed')),
                        node('p', 'Treatment · ' + review.treatment), node('p', 'Reason · ' + review.reason));
                    row.append(item);
                }
                if (!paper) row.append(button('Review ' + risk.id, () => edit(risk), true));
                copy.append(row);
            }
            return copy;
        }
        function print() {
            const copy = sheet(true);
            copy.classList.add('picture-print-only');
            const others = Array.from(doc.body.children).filter(el => !el.classList.contains('picture-print-hide'));
            others.forEach(el => el.classList.add('picture-print-hide'));
            doc.body.append(copy);
            try { win.print(); } finally {
                copy.remove();
                others.forEach(el => el.classList.remove('picture-print-hide'));
            }
        }
        function list() {
            const controls = node('div', '', 'picture-toolbar'), add = button('Add another risk', () => edit(), true);
            controls.append(button('Print register', print), add);
            content.replaceChildren(controls, sheet(false));
            add.focus();
            dialog.scrollTop = 0;
        }
        function edit(risk) {
            const last = risk?.reviews[0], form = node('form'), grid = node('div', '', 'risk-grid');
            form.autocomplete = 'off';
            const field = (name, input, wide = false) => {
                const label = node('label', name, 'dashboard-field' + (wide ? ' risk-wide' : ''));
                label.append(input); grid.append(label);
                return input;
            };
            const input = (name, value = '', optional = false, type = 'text', wide = false) => {
                const el = node('input');
                el.type = type; el.maxLength = wide ? 240 : 80; el.required = !optional; el.value = value;
                if (type === 'text' && !optional) el.pattern = '.*\\S.*';
                return field(name, el, wide);
            };
            const option = (select, label, value) => {
                const el = node('option', label); el.value = String(value); select.append(el);
            };
            const choice = (name, rows, first) => {
                const select = field(name, node('select'), true);
                option(select, first, '');
                rows.forEach((label, i) => option(select, label, i));
                const description = node('span', '', 'dashboard-muted');
                description.classList.add('risk-wide'); grid.append(description);
                select.addEventListener('change', () => { description.textContent = select.value ? select.selectedOptions[0].textContent : ''; });
                return select;
            };
            let name, action, parent, link;
            const note = node('p', '', 'dashboard-muted');
            note.setAttribute('role', 'status');
            if (!risk) {
                name = input('What could go wrong?', '', false, 'text', true);
                action = choice('Plan action', actions.map(a => a.work + ' · ' + a.label), 'Choose an action');
                action.required = true;
                if (risks.length) parent = choice('Parent risk (optional)', risks.map(r => r.name), 'None');
                if (readLinks) {
                    link = choice('Monthly review due (optional)', [], 'None');
                    link.disabled = true;
                    note.textContent = 'Checking for linked requirements…';
                    (links ||= readLinks()).then(({ items, more }) => {
                        if (!live() || !content.contains(form)) return;
                        items.forEach((text, i) => option(link, text, i));
                        link.disabled = !items.length;
                        note.textContent = more ? 'Only the first page of monthly reviews is shown.' :
                            items.length ? '' : 'No linked requirements due on this page.';
                    }).catch(() => {
                        if (live() && content.contains(form)) note.textContent = 'Monthly reviews unavailable. You can continue without a link.';
                        links = null;
                    });
                }
            }
            const owner = input('Risk owner', last?.owner), by = input('Reviewed by');
            const on = input('Reviewed on', '', false, 'date'), next = input('Next review', '', false, 'date');
            const likelihood = input('Likelihood (optional)', '', true), impact = input('Impact (optional)', '', true);
            likelihood.placeholder = impact.placeholder = 'Not assessed';
            const treatment = input('Treatment decision', '', false, 'text', true), reason = input('Why?', '', false, 'text', true);
            if (action) {
                let prior = '';
                action.addEventListener('change', () => {
                    const selected = actions[action.value];
                    if (!owner.value || owner.value === prior) owner.value = selected?.owner || '';
                    prior = selected?.owner || '';
                });
            }
            if (last) on.min = last.on;
            const today = new Date();
            on.max = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
            on.addEventListener('input', () => { next.min = on.value; });
            const controls = node('div', '', 'picture-toolbar'), add = node('button', risk ? 'Add review' : 'Add to register', 'dashboard-button');
            add.type = 'submit'; controls.append(add);
            if (risks.length) controls.append(button('Cancel', list, true));
            form.append(node('h3', risk ? risk.name : 'New risk'));
            if (last) form.append(node('p', risk.action.work), node('p', 'Last decision · ' + day(last.on) + ' · ' + last.treatment));
            form.append(grid, note, controls);
            form.addEventListener('submit', event => {
                event.preventDefault();
                if (!live() || !content.contains(form)) return;
                next.min = on.value;
                if (!form.reportValidity()) return;
                const id = 'R' + (risks.length + 1);
                const record = risk || { id, name: id + ' · ' + name.value.trim(), action: actions[action.value],
                    parent: risks[parent?.value], link: link?.value ? link.selectedOptions[0].textContent : '', reviews: [] };
                record.reviews.unshift({ owner: owner.value.trim(), by: by.value.trim(), on: on.value, next: next.value,
                    likelihood: likelihood.value.trim(), impact: impact.value.trim(), treatment: treatment.value.trim(), reason: reason.value.trim() });
                if (!risk) risks.push(record);
                changed = true;
                list();
            });
            content.replaceChildren(form);
            (name || owner).focus();
            dialog.scrollTop = 0;
        }
        edit();
    }
    return Object.freeze({ open });
}));
