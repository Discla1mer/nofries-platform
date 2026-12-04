(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesPaidCategoryGrid = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    // For composition inside the selected paid renderer. It receives the scored-group
    // reader and publication that the authorised results view already uses.
    const mounts = new WeakMap();
    function mount(container, { session, record, publication, results, isCurrent }) {
        mounts.get(container)?.destroy();
        if (session?.liveAssessmentAvailable !== true || isCurrent() !== true) return null;
        const groups = results.groups(record, publication);
        const iso = publication.framework.id === 'iso-iec-27001';
        const domains = [...publication.domains].sort((a, b) => a.order - b.order);
        const controls = new Map(publication.controls.map(control => [control.id, control]));
        const options = new Map(publication.responseOptions.map(option => [option.id, option]));
        const responses = new Map(record.assessment.responses.map(row => [row.itemId, row]));
        const sources = new Map(publication.sources.map(source => [source.id, source.title]));
        const questions = new Map(domains.map(domain => [domain.id, []]));
        for (const question of publication.questions) {
            const control = controls.get(question.controlId), response = responses.get(question.id);
            const option = options.get(response.optionId);
            const gap = option.implementationFactor !== 1 && (option.applicable || !iso);
            questions.get(control.domainId).push({ question, control, option, response, gap });
        }
        const doc = container.ownerDocument;
        function node(tag, text, cls) {
            const element = doc.createElement(tag);
            if (text !== undefined) element.textContent = text;
            if (cls) element.className = cls;
            return element;
        }
        const surface = node('section', undefined, 'paid-category-view');
        const grid = node('div', undefined, 'paid-category-grid'), panel = node('section');
        panel.hidden = true;
        const handle = { destroy() {
            if (mounts.get(container) === handle) { surface.remove(); mounts.delete(container); }
        } };
        function live() {
            if (mounts.get(container) === handle && container.contains(surface) &&
                session.liveAssessmentAvailable === true && isCurrent() === true) return true;
            handle.destroy(); return false;
        }
        function button(label, action) {
            const el = node('button', label, 'dashboard-button dashboard-button-secondary'); el.type = 'button';
            el.addEventListener('click', () => { if (live() && surface.contains(el)) action(); });
            return el;
        }
        const heading = iso ? 'ISO readiness groups' : 'NIST functions';
        surface.setAttribute('aria-label', heading);
        surface.append(node('h3', heading), grid, panel);
        function open(domain, opener) {
            const title = node('h4', domain.title); title.tabIndex = -1;
            function back() { panel.replaceChildren(); panel.hidden = true; grid.hidden = false; opener.focus(); }
            panel.replaceChildren(title, button('Back to categories', back));
            for (const { question, control, option, response, gap } of questions.get(domain.id)) {
                const row = node('details');
                row.append(node('summary', control.id + ' · ' + control.title + ' — ' + option.label));
                if (response.rationale?.text) row.append(node('p', response.rationale.text));
                if (gap) {
                    row.append(node('h5', 'Why it matters'), node('p', question.guidance.summary), node('h5', 'How to fix'));
                    const steps = node('ul');
                    for (const action of question.guidance.startingActions) steps.append(node('li', action));
                    row.append(steps);
                }
                const names = question.sourceIds.map(id => sources.get(id)).filter(Boolean);
                if (names.length) row.append(node('p', 'Source: ' + names.join(' · ')));
                row.addEventListener('toggle', live);
                panel.append(row);
            }
            grid.hidden = true; panel.hidden = false; title.focus();
        }
        for (const [index, domain] of domains.entries()) {
            const group = groups[index], rows = questions.get(domain.id), gaps = rows.filter(row => row.gap);
            const card = node('article'), title = node('h4', domain.title);
            card.append(title, node('strong', group.readiness));
            // Use the lower end of the existing displayed readiness range. No range means no meter.
            const range = /^(\d+(?:\.\d+)?)%(?:–\d+(?:\.\d+)?%)?$/.exec(group.readiness);
            if (range) {
                const meter = node('meter'); meter.min = 0; meter.max = 100; meter.value = Number(range[1]);
                meter.setAttribute('aria-label', domain.title + ' readiness'); meter.setAttribute('aria-valuetext', group.readiness);
                card.append(meter);
            }
            card.append(node('p', gaps.length + (gaps.length === 1 ? ' open gap' : ' open gaps')));
            if (gaps.length) {
                // The saved results prioritise known gaps before uncertainty, in publication order for ties.
                const rank = row => row.option.implementationFactor ?? 2;
                const first = gaps.reduce((best, row) => rank(row) < rank(best) ? row : best);
                card.append(node('p', first.control.title));
            }
            const view = button('View answers', () => open(domain, view));
            view.setAttribute('aria-label', 'View answers for ' + domain.title); card.append(view); grid.append(card);
        }
        mounts.set(container, handle); container.append(surface); return handle;
    }
    return Object.freeze({ mount });
}));
