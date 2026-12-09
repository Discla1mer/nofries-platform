(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesHealthSupplierRequestPanel = factory();
}(globalThis, function () {
    'use strict';
    // Health supplier proof request (#1279) on Supplier reviews. An editor picks one supplier,
    // the requirement it backs and the topics to ask about. The server returns fixed questions
    // and redaction instructions; confirming records which topics were asked. Nothing is sent:
    // the editor copies or prints the questions for their own message to the supplier.
    const EDITION = Object.freeze({ id: 'nz.health.supplier-proof-review', version: '1' });
    const TOPICS = Object.freeze({ mfa: 'Multi-factor authentication', access: 'Privileged and remote access', logging: 'Activity logging',
        backups: 'Backups', restore: 'Restore test', offshore: 'Offshore support', breach: 'Breach contact' });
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
            section.replaceChildren(node('h2', 'Ask a supplier for evidence'), node('p',
                'Get a short list of questions to send a health supplier, with instructions to leave out names, patient information and credentials. ' +
                'No Fries does not send it: copy or print the questions into your own message.', 'dashboard-intro'));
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
            set.append(node('legend', 'Ask about'));
            const boxes = Object.entries(TOPICS).map(([key, label]) => {
                const box = node('input'); box.type = 'checkbox'; box.value = key; box.checked = true;
                const wrap = node('label'); wrap.append(box, node('span', label)); set.append(wrap);
                return box;
            });
            section.append(set, button('Prepare the questions', async () => {
                const topics = boxes.filter(box => box.checked).map(box => box.value);
                if (!topics.length) { notice.textContent = 'Choose at least one topic.'; return; }
                const selection = { serviceId: supplier.value, requirementId: requirement.value, ...EDITION, topics };
                notice.textContent = 'Preparing…';
                const linked = await link(selection.requirementId).catch(() => null);
                if (!root.isConnected) return;
                if (!linked || linked.status !== 'saved') { notice.textContent = linked?.message || 'The questions could not be prepared. Refresh and try again.'; return; }
                const result = await prepare(selection).catch(() => null);
                if (!root.isConnected) return;
                if (!result || result.status !== 'saved') { notice.textContent = result?.message || 'The questions could not be prepared. Refresh and try again.'; return; }
                notice.textContent = '';
                review(selection, result.value.request);
            }));
        }
        function questions(request) {
            const list = node('ol');
            for (const text of request.draft.questions) list.append(node('li', text));
            const source = node('p', 'Based on ', 'dashboard-muted');
            const cite = node('a', request.source.citation.label);
            cite.href = request.source.citation.url; cite.rel = 'noopener noreferrer'; cite.target = '_blank';
            source.append(cite);
            return [node('p', request.draft.instructions), list, source];
        }
        // Name the supplier and requirement, so the questions say which service they concern.
        function about(selection) {
            const supplier = suppliers.find(row => row.recordId === selection.serviceId);
            const requirement = requirements.find(row => row.requirementId === selection.requirementId);
            return [node('p', 'Supplier and service: ' + (supplier ? supplier.label : 'Not shown')),
                node('p', 'Requirement it supports: ' + (requirement ? requirement.name : 'Not shown'))];
        }
        let confirming = false;
        function review(selection, request) {
            heading();
            const confirmButton = button('Confirm the request', async () => {
                if (confirming) return;
                confirming = true; confirmButton.disabled = true;
                notice.textContent = 'Confirming…';
                // The same questions confirm the same request, so an unanswered confirmation can be retried safely.
                const result = await confirm({ ...selection, confirmed: true, review: request.review }).catch(() => null);
                confirming = false; confirmButton.disabled = false;
                if (!root.isConnected) return;
                if (result && result.status === 'refused' && result.message) {
                    notice.textContent = result.message;
                    form();
                    return;
                }
                if (!result || result.status !== 'saved') {
                    notice.textContent = 'We could not tell if the request was recorded. Confirm again: it will not record it twice.';
                    return;
                }
                notice.textContent = 'Request recorded.';
                done(selection, request, result.value.receipt);
            });
            section.append(node('h3', 'Check the questions'), ...about(selection), ...questions(request),
                confirmButton, button('Cancel', () => { notice.textContent = ''; form(); }, true));
        }
        function done(selection, request, receipt) {
            heading();
            section.append(node('h3', 'Questions to send'), ...about(selection), ...questions(request),
                node('p', 'Recorded as asked. Reference ' + receipt.documentId + '. When the supplier replies, update their review above.', 'dashboard-muted'));
            if (typeof doc.defaultView?.print === 'function') section.append(button('Print', () => printOnly(section), true));
            section.append(button('Ask another', () => form(), true));
        }
        form();
        return { destroy() { root.replaceChildren(); } };
    }
    return Object.freeze({ mount, EDITION, TOPICS });
}));
