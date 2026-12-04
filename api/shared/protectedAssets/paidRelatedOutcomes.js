(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesRelatedOutcomes = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const mounts = new WeakMap();
    const refKeys = ['frameworkId', 'frameworkVersion', 'profileId', 'profileVersion', 'catalogueSha256', 'sourceCatalogueSha256'];
    const sameRef = (a, b) => refKeys.every(key => typeof a?.[key] === 'string' && a[key] === b?.[key]);

    // The paid host is scoped to the selected organisation and NIST entitlement.
    // source and receipt come from the confirmed NCSC amendment in that selection.
    async function mount(container, { host, session, organisationId, source, receipt, publication, results }) {
        mounts.get(container)?.destroy();
        const next = receipt?.assessment;
        const current = () => session?.liveAssessmentAvailable === true && host.live() === true;
        if (!current() || publication?.profile?.id !== 'nf-nist-csf-2-0-core' ||
            !organisationId || receipt?.action !== 'amend' || receipt.schemaVersion !== 1 ||
            !source?.assessmentId || receipt.supersedesAssessmentId !== source.assessmentId ||
            !next?.assessmentId || next.assessmentId === source.assessmentId ||
            !sameRef(source.profileRef, next.profileRef) || ![source, next].every(assessment =>
                assessment.status === 'submitted' && assessment.submission?.evaluation?.provenance?.organisationId === organisationId)) return null;
        const prior = new Map(source.responses.map(answer => [answer.itemId, answer]));
        const changed = new Set(next.responses.filter(answer => {
            const old = prior.get(answer.itemId);
            return old && (answer.optionId !== old.optionId || answer.rationale?.text !== old.rationale?.text);
        }).map(answer => answer.itemId));
        if (!changed.size) return null;

        const doc = container.ownerDocument;
        const section = doc.createElement('section');
        const handle = { destroy() {
            section.remove();
            if (mounts.get(container) === handle) mounts.delete(container);
        } };
        mounts.set(container, handle);
        const active = () => mounts.get(container) === handle && current();
        try {
            const page = await host.request('/assessments?view=current');
            if (!active() || page.schemaVersion !== 1 || !page.current ||
                !sameRef(page.ncscLinks?.ncscProfileRef, next.profileRef) || !Array.isArray(page.ncscLinks.links)) {
                handle.destroy(); return null;
            }
            results.groups({ schemaVersion: 1, assessment: page.current }, publication);
            const outcomes = new Set(page.ncscLinks.links.filter(link => changed.has(link.ncscItemId) &&
                typeof link.relationship === 'string' && link.relationship && link.relationship !== 'no_match').map(link => link.itemId));
            const rows = publication.questions.filter(question => outcomes.has(question.id));
            if (!rows.length) { handle.destroy(); return null; }
            const opener = doc.createElement('button'), panel = doc.createElement('section');
            opener.type = 'button'; opener.className = 'dashboard-button dashboard-button-secondary';
            opener.textContent = 'This also relates to ' + rows.length + (rows.length === 1 ? ' NIST outcome' : ' NIST outcomes');
            opener.setAttribute('aria-expanded', 'false');
            const heading = doc.createElement('h4'); heading.tabIndex = -1; heading.textContent = 'Related NIST outcomes';
            panel.setAttribute('aria-label', heading.textContent); panel.hidden = true; panel.append(heading);
            const answers = new Map(page.current.responses.map(row => [row.itemId, row.optionId]));
            const labels = new Map(publication.responseOptions.map(option => [option.id, option.label]));
            const controls = new Map(publication.controls.map(control => [control.id, control.title]));
            const list = doc.createElement('ul');
            for (const question of rows) {
                const item = doc.createElement('li');
                item.textContent = question.controlId + ' · ' + controls.get(question.controlId) + ' — ' + labels.get(answers.get(question.id));
                list.append(item);
            }
            panel.append(list);
            opener.addEventListener('click', () => {
                if (!active()) { handle.destroy(); return; }
                panel.hidden = !panel.hidden;
                opener.setAttribute('aria-expanded', String(!panel.hidden));
                if (!panel.hidden) heading.focus();
            });
            section.append(opener, panel); container.append(section); return handle;
        } catch {
            handle.destroy(); return null;
        }
    }
    return { mount };
}));
