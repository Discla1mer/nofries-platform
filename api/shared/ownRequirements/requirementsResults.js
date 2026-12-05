(function (root, build) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = build(require('./requirementsRegister'));
    else root.NoFriesRequirementsResults = build(root.NoFriesRequirementsRegister);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (content) {
    'use strict';
    const { statuses } = content;
    const clean = value => typeof value === 'string' ? value.trim() : '';
    // Only the explicitly recorded Met status is positive. Never use NCSC responses or scores.
    function groupRequirements(rows) {
        const needsAttention = [], met = [];
        for (const entry of rows) {
            const name = clean(entry?.name);
            if (!name) continue;
            const status = statuses.includes(entry.status) ? entry.status : 'Status not recorded';
            const row = { name, source: clean(entry.source), owner: clean(entry.owner), status };
            (status === 'Met' ? met : needsAttention).push(row);
        }
        return { needsAttention, met };
    }

    // Unwired and default-off until a future caller supplies a current organisation's own records.
    function mountRequirementsResults(host, rows, { enabled = false } = {}) {
        if (enabled !== true) return () => {};
        const doc = host.ownerDocument;
        const el = (tag, text, cls) => {
            const node = doc.createElement(tag);
            if (text) node.textContent = text;
            if (cls) node.className = cls;
            return node;
        };
        const page = el('section', '', 'dashboard-panel');
        page.append(el('h2', 'Your requirements results'),
            el('p', 'These statuses are separate from your Cyber check.', 'dashboard-muted'));
        const { needsAttention, met } = groupRequirements(rows);
        if (!needsAttention.length && !met.length) {
            page.append(el('p', 'No requirements to show yet.'));
        } else {
            for (const [label, items, empty] of [
                ['Needs attention', needsAttention, 'Nothing marked as needing attention.'],
                ['Met', met, 'None marked as met yet.']
            ]) {
                const heading = el('h3', label + ' (' + items.length + ')');
                page.append(heading);
                if (!items.length) {
                    page.append(el('p', empty));
                    continue;
                }
                const list = el('ul', '', 'dashboard-attention-list');
                list.setAttribute('aria-label', label);
                for (const row of items) {
                    const item = el('li', '', 'dashboard-attention-item');
                    item.append(el('h4', row.name));
                    const meta = el('dl', '', 'dashboard-facts');
                    meta.append(el('dt', 'Source'), el('dd', row.source || 'Not recorded'),
                        el('dt', 'Owner'), el('dd', row.owner || 'Unassigned'));
                    if (label !== 'Met') meta.append(el('dt', 'Status'), el('dd', row.status));
                    item.append(meta);
                    list.append(item);
                }
                page.append(list);
            }
        }
        host.replaceChildren(page);
        return () => page.remove();
    }
    return { groupRequirements, mountRequirementsResults };
}));
