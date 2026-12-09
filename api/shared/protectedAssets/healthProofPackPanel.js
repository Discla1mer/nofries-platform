(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory(require('../healthPack/proofPack'));
    else root.NoFriesHealthProofPackPanel = factory(root.NoFriesHealthProofPack);
}(globalThis, function (proofPack) {
    'use strict';
    // Health proof pack (#1273) on Supplier reviews. An editor picks one supplier, the
    // requirement it backs and the topics to include, previews the statuses the server
    // derives from that supplier's review, then confirms a pack that expires. Statuses
    // are never typed here. Readiness evidence only: no acceptance by Health NZ is implied.
    const EDITION = Object.freeze({ id: 'nz.health.supplier-proof-review', version: '1' });
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const when = iso => { const d = new Date(iso); return d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + ' ' + d.getUTCFullYear(); };
    const inScope = profile => profile && profile.sector === 'health' && Array.isArray(profile.activities) && profile.activities.includes('supplier-management');

    // suppliers: [{ recordId, label }]; requirements: own requirements; profile: saved review scope.
    // link(requirementId), prepare(selection) and confirm(selection, review) resolve to
    // { status: 'saved', value } or { status: 'refused', message }.
    function mount(root, { suppliers = [], requirements = [], profile = {}, link, prepare, confirm }) {
        const doc = root.ownerDocument;
        const section = doc.createElement('section');
        section.className = 'obligation-review';
        const notice = doc.createElement('p');
        notice.setAttribute('role', 'status');
        notice.className = 'dashboard-muted';
        root.replaceChildren(section, notice);
        const node = (tag, text, cls) => {
            const el = doc.createElement(tag);
            if (text) el.textContent = text;
            if (cls) el.className = cls;
            return el;
        };
        function button(text, run, secondary = false) {
            const b = node('button', text, 'dashboard-button' + (secondary ? ' dashboard-button-secondary' : ''));
            b.type = 'button';
            b.addEventListener('click', run);
            return b;
        }
        function pick(parent, label, options) {
            const select = node('select');
            for (const [value, text] of options) { const option = node('option', text); option.value = value; select.append(option); }
            select.value = options[0][0];
            const wrap = node('label', label, 'dashboard-field'); wrap.append(select); parent.append(wrap);
            return select;
        }
        // Print only this section: every sibling on the way up to <body> is hidden for the print.
        function printOnly(target) {
            const hidden = [];
            for (let el = target; el && el.parentElement && el !== doc.body; el = el.parentElement) {
                for (const sibling of Array.from(el.parentElement.children)) {
                    if (sibling !== el && sibling.getAttribute('data-print-hidden') === null) { sibling.setAttribute('data-print-hidden', ''); hidden.push(sibling); }
                }
            }
            try { doc.defaultView.print(); } finally { hidden.forEach(el => el.removeAttribute('data-print-hidden')); }
        }
        function heading() {
            section.replaceChildren(node('h2', 'Health proof pack'), node('p',
                'Share a short summary of what you have checked for one health supplier: MFA, access reviews, logging, backups, restore tests, offshore support and breach contact. ' +
                'Statuses come from that supplier\'s review above. The pack expires, and it is a readiness summary, not a certification.', 'dashboard-intro'));
        }
        function form() {
            heading();
            if (!inScope(profile)) {
                section.append(node('p', 'This applies to health organisations that use suppliers. On Your requirements, under Monthly review, set Sector to Health and tick "Use suppliers who handle our information".'));
                return;
            }
            if (!suppliers.length || !requirements.length) {
                section.append(node('p', 'Add the supplier\'s review above and the requirement it supports on Your requirements first.'));
                return;
            }
            const supplier = pick(section, 'Supplier', suppliers.map(row => [row.recordId, row.label]));
            const requirement = pick(section, 'Requirement it supports', requirements.map(row => [row.requirementId, row.name]));
            const set = node('fieldset');
            set.append(node('legend', 'Include'));
            const boxes = Object.entries(proofPack.topics).map(([key, label]) => {
                const box = node('input'); box.type = 'checkbox'; box.value = key; box.checked = true;
                const wrap = node('label'); wrap.append(box, node('span', label)); set.append(wrap);
                return box;
            });
            section.append(set);
            const days = pick(section, 'Expires after', proofPack.durations.map(value => [String(value), value === 1 ? '1 day' : value + ' days']));
            section.append(button('Preview the pack', async () => {
                const topics = boxes.filter(box => box.checked).map(box => box.value);
                if (!topics.length) { notice.textContent = 'Choose at least one topic.'; return; }
                const selection = { serviceId: supplier.value, requirementId: requirement.value, ...EDITION, days: Number(days.value), topics };
                notice.textContent = 'Preparing…';
                const linked = await link(selection.requirementId).catch(() => null);
                if (!root.isConnected) return;
                if (!linked || linked.status !== 'saved') { notice.textContent = linked?.message || 'The preview could not be prepared. Refresh and try again.'; return; }
                const result = await prepare(selection).catch(() => null);
                if (!root.isConnected) return;
                if (!result || result.status !== 'saved') { notice.textContent = result?.message || 'The preview could not be prepared. Refresh and try again.'; return; }
                notice.textContent = '';
                preview(selection, result.value.preview);
            }));
        }
        // Name the supplier and requirement, so a printed pack says what it covers.
        function about(selection) {
            const supplier = suppliers.find(row => row.recordId === selection.serviceId);
            const requirement = requirements.find(row => row.requirementId === selection.requirementId);
            return [node('p', 'Supplier: ' + (supplier ? supplier.label : 'Not shown')),
                node('p', 'Requirement: ' + (requirement ? requirement.name : 'Not shown'))];
        }
        function rows(items) {
            const list = node('ul', '', 'dashboard-attention-list');
            for (const item of items) list.append(node('li', item.topic + ': ' + item.status));
            return list;
        }
        let confirming = false;
        function preview(selection, value) {
            heading();
            const confirmButton = button('Confirm the pack', async () => {
                if (confirming) return;
                confirming = true; confirmButton.disabled = true;
                notice.textContent = 'Confirming…';
                // The same preview confirms the same pack, so an unanswered confirmation can be retried safely.
                const result = await confirm({ ...selection, confirmed: true, review: value.review }).catch(() => null);
                confirming = false; confirmButton.disabled = false;
                if (!root.isConnected) return;
                if (result && result.status === 'refused' && result.message) {
                    notice.textContent = result.message;
                    form();
                    return;
                }
                if (!result || result.status !== 'saved') {
                    notice.textContent = 'We could not tell if the pack was confirmed. Confirm again: it will not make a second pack.';
                    return;
                }
                notice.textContent = 'Pack confirmed.';
                done(selection, result.value.receipt);
            });
            section.append(node('h3', 'Check before you confirm'), ...about(selection), rows(value.items),
                node('p', 'This pack will expire ' + value.days + (value.days === 1 ? ' day' : ' days') + ' after you confirm it.', 'dashboard-muted'),
                confirmButton, button('Cancel', () => { notice.textContent = ''; form(); }, true));
        }
        function done(selection, receipt) {
            heading();
            section.append(node('h3', 'Confirmed pack'), ...about(selection), rows(receipt.items),
                node('p', 'Expires ' + when(receipt.expiresAt) + '. Reference ' + receipt.documentId + '.', 'dashboard-muted'));
            if (typeof doc.defaultView?.print === 'function') section.append(button('Print', () => printOnly(section), true));
            section.append(button('Prepare another', () => form(), true));
        }
        form();
        return { destroy() { root.replaceChildren(); } };
    }
    return Object.freeze({ mount, EDITION });
}));
