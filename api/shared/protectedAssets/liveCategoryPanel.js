(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./ncscQuestionnaire'), require('./liveCategoryEdits'));
    else root.NoFriesCategoryPanel = factory(root.NoFriesNcscQuestionnaire, root.NoFriesCategoryEdits);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (questionnaire, batches) {
    'use strict';
    const mounts = new WeakMap();
    let sequence = 0;
    function mount(root, options) {
        const existing = mounts.get(root);
        if (options.session?.liveAssessmentAvailable !== true || !options.isCurrent()) {
            existing?.destroy(); return null;
        }
        // The host closes the current panel before opening another category.
        if (existing?.isCurrent()) return null;
        existing?.destroy();
        const { metadata, organisationId, assessment, selection } = options;
        const domain = metadata.domains.find(row => row.id === selection.domainId);
        const accept = record => Boolean(questionnaire.resultModel(record, metadata, organisationId));
        const initialResult = questionnaire.resultModel(assessment, metadata, organisationId);
        if (!domain || assessment.assessmentId !== selection.assessmentId || assessment.revision !== selection.revision ||
            !initialResult) return null;
        const doc = root.ownerDocument, prefix = 'live-category-' + (++sequence);
        const controls = new Map(metadata.controls.filter(row => row.domainId === domain.id).map(row => [row.id, row]));
        const questions = metadata.questions.filter(row => controls.has(row.controlId));
        const labels = new Map(metadata.responseOptions.map(row => [row.id, row.label]));
        let disposed = false;
        const current = () => !disposed && options.session?.liveAssessmentAvailable === true && options.isCurrent();
        const client = options.client;
        const port = client ? { amendNcscAssessment: (id, packet) => client.amend(id, packet),
            readCurrent: async () => (await client.live({ view: 'current' })).current } : options;
        const editable = (!client || typeof client.amend === 'function' && typeof client.live === 'function') &&
            typeof port.amendNcscAssessment === 'function' && typeof port.readCurrent === 'function';
        const edits = batches.create(assessment, { ...port, accept, isCurrent: current, newId: () => doc.defaultView.crypto.randomUUID() }, paint);
        const node = (tag, text) => { const el = doc.createElement(tag); if (text !== undefined) el.textContent = text; return el; };
        function button(text, action) {
            const el = node('button', text); el.type = 'button'; el.className = 'dashboard-button dashboard-button-secondary';
            el.addEventListener('click', () => { if (current() && !el.disabled && root.contains(el)) action(); });
            return el;
        }
        const panel = node('section'); panel.className = 'ncsc-live-panel';
        const heading = node('h3', domain.title); heading.id = prefix; heading.tabIndex = -1;
        panel.setAttribute('aria-labelledby', prefix);
        const status = node('p'); status.setAttribute('role', 'status');
        const rows = node('div'), retry = button('Retry save', () => edits.flush());
        const discard = button('Discard changes and close', () => {
            if (!edits.state().quotaBlocked) return;
            const saved = edits.state().base;
            controller.destroy(); options.onClose?.(saved);
            if (options.opener?.isConnected) options.opener.focus();
        });
        let closing = false;
        async function requestClose() {
            if (closing || !current()) return false;
            closing = true;
            try {
                if (await edits.flush() && current()) {
                    const saved = edits.state().base;
                    controller.destroy(); options.onClose?.(saved);
                    if (options.opener?.isConnected) options.opener.focus();
                    return true;
                }
                return false;
            } finally { closing = false; }
        }
        const close = button('Close', requestClose);
        const controller = { requestClose, isCurrent: current, destroy() {
            disposed = true; edits.destroy();
            if (mounts.get(root) === controller) { mounts.delete(root); panel.remove(); }
        } };
        const views = [];
        const gapIds = model => new Set(questionnaire.topGaps(model, metadata, metadata.questions.length).map(gap => gap.itemId));
        let shown = assessment, gaps = gapIds(initialResult);
        function paint(state) {
            if (!current()) return;
            if (shown !== state.base) {
                shown = state.base;
                gaps = gapIds(questionnaire.resultModel(shown, metadata, organisationId));
            }
            if (state.edits.size) note = '';
            // A Still true note is newer than any save status; any edit clears it.
            status.textContent = note || state.status;
            still.hidden = typeof options.stillTrue !== 'function';
            still.disabled = confirming || state.locked || state.edits.size > 0;
            discard.hidden = !state.quotaBlocked;
            retry.hidden = !(state.review && state.edits.size || state.locked && state.status.startsWith('Save could'));
            retry.textContent = state.review ? 'Save remaining changes' : 'Retry save';
            for (const view of views) view(state);
        }
        // #948 extras: confirm this category's answers as still true, without changing them.
        let confirming = false, note = '';
        const still = button('Still true', async () => {
            const state = edits.state();
            if (confirming || state.locked || state.edits.size || typeof options.stillTrue !== 'function') return;
            confirming = true; note = 'Confirming…'; paint(edits.state());
            let outcome = false;
            try { outcome = await options.stillTrue(questions.map(question => question.id), state.base.assessmentId); } catch (_) { outcome = false; }
            if (!current()) return;
            if (outcome === 'conflict') {
                // Another session sealed newer answers: show them before another confirmation.
                const shownLatest = await edits.refresh();
                if (!current()) return;
                note = shownLatest ? 'These answers have changed. Check them and try again.' : 'Could not load the latest answers. Close and reopen this category.';
            } else if (outcome === 'limit') note = 'Daily confirmation limit reached. Try again tomorrow.';
            else note = outcome === true ? 'Confirmed as still true.' : 'Could not confirm. Try again.';
            confirming = false;
            paint(edits.state());
        });
        panel.append(heading, close, rows, still, status, retry, discard);
        const splitTitles = questionnaire.splitQuestionTitles(metadata);
        for (const question of questions) {
            const id = question.id, title = splitTitles[id] || controls.get(question.controlId).title, top = question.responseOptionIds[0];
            const name = prefix + '-' + id;
            const row = node('details'), summary = node('summary'), choices = node('fieldset');
            choices.append(node('legend', question.smallBusiness?.question || question.prompt));
            const inputs = [];
            const reasonLabel = node('label', 'Why does this not apply?'), reason = node('textarea');
            reason.maxLength = 4000; reasonLabel.append(reason);
            const guidance = node('div');
            guidance.append(node('h4', 'Why it matters'), node('p', questionnaire.gapWhy(metadata, question)),
                node('h4', 'How to fix'));
            for (const step of question.guidance.startingActions) guidance.append(node('p', step));
            const sources = question.sources.map(source => source.title).join(' · ');
            if (sources) guidance.append(node('p', 'Source: ' + sources));
            const fix = button('Mark as fixed', () => change(top));
            guidance.append(fix);
            // Only the host can provide these authorised Overview entries.
            let contact, planning = false;
            const add = button('Plan this', async () => {
                const state = edits.state(), source = state.base;
                if (planning || state.locked || state.edits.size) return;
                const stillCurrent = () => current() && edits.state().base === source && !edits.state().edits.size;
                planning = true; add.disabled = true;
                try {
                    const opened = await options.planGap({ assessmentId: source.assessmentId, revision: source.revision,
                        profileRef: source.profileRef, revisionSha256: source.revisionSha256,
                        outputSha256: source.submission.evaluation.outputSha256 }, id, stillCurrent);
                    if (stillCurrent() && !opened) status.textContent = 'Could not open the plan.';
                } catch (_) { if (stillCurrent()) status.textContent = 'Could not open the plan.'; }
                finally { planning = false; if (current()) add.disabled = edits.state().locked || edits.state().edits.size > 0; }
            });
            if (options.planGap) guidance.append(add);
            const changed = node('p'), conflict = node('p', 'A newer answer is shown.');
            row.append(summary, choices, reasonLabel, guidance, changed, conflict); rows.append(row);
            function change(optionId) {
                if (!current() || !editable || edits.state().locked) return;
                edits.stage({ itemId: id, optionId, rationale: optionId === 'not_applicable' ? { text: reason.value } : null });
                paint(edits.state());
            }
            for (const option of question.responseOptionIds) {
                const label = node('label'), input = node('input'); input.type = 'radio'; input.name = name; input.value = option;
                input.addEventListener('change', () => { if (input.checked) change(option); });
                label.append(input, node('span', labels.get(option))); choices.append(label); inputs.push(input);
            }
            reason.addEventListener('input', () => change('not_applicable'));
            let first = true, previous;
            views.push(state => {
                const saved = state.base.responses.find(answer => answer.itemId === id), answer = state.edits.get(id) || saved;
                const inPlace = answer.optionId === top;
                summary.textContent = (inPlace && !state.edits.has(id) ? '✓ ' : '') + title + ' · ' + labels.get(answer.optionId);
                if (first || previous !== saved.optionId && !state.edits.has(id)) row.open = !inPlace;
                if (state.attention.includes(id)) row.open = true;
                previous = saved.optionId; first = false;
                choices.disabled = !editable || state.locked;
                inputs.forEach(input => { input.checked = input.value === answer.optionId; });
                reason.disabled = choices.disabled; reasonLabel.hidden = answer.optionId !== 'not_applicable';
                if (reason.value !== (answer.rationale?.text || '')) reason.value = answer.rationale?.text || '';
                guidance.hidden = !gaps.has(id); fix.disabled = choices.disabled || inPlace;
                if (!guidance.hidden && !contact && options.contactControl) {
                    contact = options.contactControl(options.reportGate, title, 'We can fix this for you');
                    guidance.append(contact);
                }
                add.disabled = planning || state.locked || state.edits.size > 0;
                conflict.hidden = !state.attention.includes(id);
                const change = options.lastChanged?.(state.base, id);
                changed.hidden = !change?.dateLabel;
                changed.textContent = changed.hidden ? '' : 'Last changed ' + change.dateLabel + (change.name ? ' by ' + change.name : '');
            });
        }
        mounts.set(root, controller); root.append(panel); paint(edits.state()); heading.focus(); return controller;
    }
    return Object.freeze({ mount });
}));
