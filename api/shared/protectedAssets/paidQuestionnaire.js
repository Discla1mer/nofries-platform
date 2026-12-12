(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesPaidQuestionnaire = factory();
}(globalThis, function () {
    'use strict';

    // #1582: answers save themselves after a short pause, so a burst of answers
    // is one request and one revision. The server refuses saves from revision 511,
    // so automatic saving stops at 500 and leaves room for Save progress and Submit.
    const AUTOSAVE_IDLE_MS = 1500, AUTOSAVE_LAST_REVISION = 500;
    // A rate-limited save (HTTP 429) waits longer each time before it tries again.
    const BACKOFF_MS = [30000, 60000, 120000, 300000];

    // The host supplies the authorised GET/start envelope and pinned publication,
    // and disposes this mount whenever the organisation, session or selection changes.
    // #948: with `amend`, a submitted record opens for changes; each save seals a
    // new assessment through the live amend route and the earlier one stays in the history.
    // Answers save automatically while a check is in progress; changes to a submitted check save when asked.
    function mount(container, { record, publication, isCurrent, mutate, showResults, autosaveIdleMs, liveAssessment, amend }, appendQuestionHelp) {
        const doc = container.ownerDocument;
        function node(tag, text, className) {
            const el = doc.createElement(tag);
            if (text !== undefined) el.textContent = text;
            if (className) el.className = className;
            return el;
        }
        const view = node('section', undefined, 'ncsc-questionnaire paid-questionnaire');
        let id = record.assessment.assessmentId;
        const amending = typeof amend === 'function';
        if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(id) || isCurrent() !== true) {
            throw new Error('assessment_unavailable');
        }
        const { framework, profile } = publication;
        const title = framework.id === 'iso-iec-27001' ? 'ISO 27001 readiness self-assessment' : profile.title;
        const endpoint = '/api/dashboard/frameworks/' + [profile.id, profile.version, 'assessments', id].map(encodeURIComponent).join('/');
        const choices = new Map(publication.responseOptions.map(option => [option.id, option]));
        const ordered = rows => rows.slice().sort((a, b) => a.order - b.order);
        const sections = ordered(publication.domains).map(domain => ({
            title: domain.title,
            questions: ordered(publication.controls.filter(control => control.domainId === domain.id))
                .flatMap(control => ordered(publication.questions.filter(q => q.controlId === control.id)))
        }));
        const questions = sections.flatMap(section => section.questions);
        const byId = new Map(questions.map(q => [q.id, q]));
        function read(envelope, expectedId = id) {
            const a = envelope?.assessment, ref = a?.profileRef;
            if (envelope?.schemaVersion !== 1 || a?.assessmentId !== expectedId || a.moduleId !== 'cyber_security' ||
                ref?.frameworkId !== framework.id || ref.frameworkVersion !== framework.version ||
                ref.profileId !== profile.id || ref.profileVersion !== profile.version ||
                !/^[a-f0-9]{64}$/.test(ref.catalogueSha256) || ref.catalogueSha256 !== publication.catalogueSha256 || ref.sourceCatalogueSha256 !== publication.sourceCatalogueSha256 ||
                !Number.isSafeInteger(a.revision) || a.revision < 0 || !Array.isArray(a.responses) ||
                !['created', 'in-progress', 'submitted', 'reviewed', 'archived'].includes(a.status)) throw new Error('assessment_mismatch');
            const entries = new Map();
            for (const {itemId, optionId, rationale} of a.responses) {
                if (entries.has(itemId) || !byId.get(itemId)?.responseOptionIds.includes(optionId) ||
                    (choices.get(optionId).applicable ? rationale !== null : typeof rationale?.text !== 'string' || !rationale.text.trim())) {
                    throw new Error('response_mismatch');
                }
                entries.set(itemId, {itemId, optionId, rationale: rationale?.text ?? null});
            }
            return entries;
        }
        let saved = read(record);
        const edits = new Map();
        let current = questions.find(q => !saved.has(q.id)) || questions[0], unanswered = false;
        let pending, busy = false, closed = false, message = '', dialog = null;
        // auto: the running request is an automatic save, which leaves the form usable.
        // held: why automatic saving is waiting (a daily limit or too many saves).
        let auto = false, timer = null, resumeTimer = null, inflight = null, flushQueued = false;
        let held = '', backoff = 0, savedOnce = false, refreshView = () => {};
        const idleMs = Number.isFinite(autosaveIdleMs) && autosaveIdleMs >= 0 ? autosaveIdleMs : AUTOSAVE_IDLE_MS;
        const blocked = () => busy && !auto;
        const unconfirmed = () => !!pending && !busy;
        const live = () => !closed && view.parentNode === container && isCurrent() === true;
        const answer = q => edits.get(q.id) || saved.get(q.id);
        const complete = q => {
            const value = answer(q);
            return !!value && (choices.get(value.optionId).applicable || !!value.rationale?.trim());
        };
        // About a minute a question, as on the free checks' hub cards, rounded to 5 minutes past 10 (#1582).
        const estimate = count => {
            const minutes = count > 10 ? Math.round(count / 5) * 5 : Math.max(1, count);
            const hours = Math.floor(minutes / 60), rest = minutes % 60;
            return 'about ' + (hours ? hours + ' hr' + (rest ? ' ' + rest + ' min' : '') : minutes + ' min');
        };
        const left = count => count + (count === 1 ? ' question' : ' questions');
        const same = (a, b) => a?.optionId === b?.optionId && a?.rationale === b?.rationale;
        // Answers are compared as they are sent: a reason without its surrounding spaces.
        const trimmed = row => row && { ...row, rationale: row.rationale === null ? null : row.rationale.trim() };
        const sendable = () => [...edits.keys()].filter(itemId => complete(byId.get(itemId)));
        function autoAllowed() {
            return live() && !amending && !pending && !held && record.assessment.revision < AUTOSAVE_LAST_REVISION && sendable().length > 0;
        }
        // What the person sees about saving: a problem first, then Saving…, then Saved.
        function saveState() {
            if (message) return message;
            if (busy || timer !== null && autoAllowed()) return 'Saving your answers…';
            if (held) return held;
            if (!edits.size) return savedOnce ? (amending ? 'Changes saved. Earlier answers stay in the history.' : 'Progress saved.') : '';
            if (!sendable().length) return 'Some answers are not saved yet. Add a reason where an answer does not apply.';
            if (record.assessment.revision >= AUTOSAVE_LAST_REVISION) return 'Automatic saving has stopped for this assessment. Use Save progress to save your answers.';
            return 'Unsaved changes (' + edits.size + ').';
        }
        function cancel() { if (timer !== null) { clearTimeout(timer); timer = null; } }
        function schedule(delay = idleMs) {
            cancel();
            if (!live()) return;
            timer = setTimeout(() => { timer = null; autosave(); }, delay);
            if (typeof timer?.unref === 'function') timer.unref();
        }
        function autosave() {
            cancel();
            // A running save schedules the rest of the answers when it finishes.
            if (busy) return;
            if (autoAllowed()) write('save', true);
            else refreshView();
        }
        // Send waiting answers now, and wait for any save that is running.
        async function flushNow() {
            for (let round = 0; round < 20 && (inflight || autoAllowed()); round += 1) {
                cancel();
                await (inflight || write('save', true));
            }
        }
        function whenHidden() { if (doc.visibilityState === 'hidden' && timer !== null) autosave(); }
        if (typeof doc.addEventListener === 'function') doc.addEventListener('visibilitychange', whenHidden);
        const hasUnsavedChanges = () => edits.size > 0;
        // Warn before the tab closes or reloads only while answers are unsaved.
        const win = doc.defaultView;
        let guarded = false;
        function beforeUnload(event) {
            if (closed || !hasUnsavedChanges()) return undefined;
            // Some browsers show the prompt only for a non-empty returnValue.
            event.preventDefault();
            event.returnValue = true;
            return true;
        }
        function guard() {
            const wanted = !closed && hasUnsavedChanges();
            if (wanted === guarded || typeof win?.addEventListener !== 'function') return;
            if (wanted) win.addEventListener('beforeunload', beforeUnload);
            else win.removeEventListener('beforeunload', beforeUnload);
            guarded = wanted;
        }
        function edit(value) {
            if (same(trimmed(value), saved.get(value.itemId))) edits.delete(value.itemId);
            else edits.set(value.itemId, value);
            message = '';
            guard();
            schedule();
        }
        function destroy() {
            closed = true;
            cancel();
            clearTimeout(resumeTimer);
            if (typeof doc.removeEventListener === 'function') doc.removeEventListener('visibilitychange', whenHidden);
            closeDialog();
            guard();
            view.remove();
            view.replaceChildren();
            edits.clear();
            saved.clear();
            pending = null;
        }
        function stop(text) {
            destroy();
            container.replaceChildren(node('p', text));
        }
        function sealed() {
            if (record.assessment.submission && typeof showResults === 'function') {
                destroy();
                showResults(record);
            } else stop('This assessment is closed.');
        }
        function button(label, action, primary = false) {
            const b = node('button', label, 'dashboard-button' + (primary ? '' : ' dashboard-button-secondary'));
            b.type = 'button';
            b.onclick = () => { if (live() && !blocked()) action(); };
            return b;
        }
        function closeDialog() {
            const shown = dialog;
            dialog = null;
            if (!shown) return;
            if (shown.open && typeof shown.close === 'function') shown.close();
            shown.remove();
        }
        // An in-page confirmation styled like the NCSC submit dialog: modal, Cancel
        // focused first, Tab kept inside, and Escape cancels.
        function ask(titleText, text, confirmLabel, onConfirm, opener) {
            closeDialog();
            const box = node('dialog', undefined, 'ncsc-leave-dialog ncsc-submit-dialog');
            box.setAttribute('role', 'dialog');
            box.setAttribute('aria-modal', 'true');
            box.setAttribute('aria-labelledby', 'paid-confirm-title');
            const heading = node('h3', titleText);
            heading.id = 'paid-confirm-title';
            const accept = node('button', confirmLabel, 'dashboard-button');
            const cancel = node('button', 'Cancel', 'dashboard-text-button');
            accept.type = cancel.type = 'button';
            const dismiss = () => {
                if (dialog !== box) return;
                closeDialog();
                if (!live()) return;
                const back = view.contains(opener) ? opener : view.querySelector('legend');
                if (back) back.focus();
            };
            accept.onclick = () => {
                if (dialog !== box || !live() || busy) return;
                closeDialog();
                onConfirm();
            };
            cancel.onclick = dismiss;
            box.addEventListener('keydown', event => {
                if (event.key === 'Escape') { event.preventDefault(); dismiss(); }
                if (event.key === 'Tab') {
                    event.preventDefault();
                    (doc.activeElement === cancel ? accept : cancel).focus();
                }
            });
            box.addEventListener('cancel', event => { event.preventDefault(); dismiss(); });
            box.append(heading, node('p', text), accept, cancel);
            container.append(box);
            dialog = box;
            try {
                if (typeof box.showModal !== 'function') throw new Error('dialog_unavailable');
                box.showModal();
                cancel.focus();
            } catch {
                closeDialog();
                message = 'The confirmation could not open. Nothing was sent.';
                render('status');
            }
        }
        function render(focus) {
            if (!live()) return;
            const section = sections.find(s => s.questions.includes(current));
            const header = node('h1', title);
            const intro = amending ? node('p', 'Change any answer, then save. Each save updates your results, and earlier answers stay in the history.') : null;
            const status = node('p', '', 'ncsc-status');
            status.setAttribute('role', 'status');
            const progress = node('p', '', 'ncsc-navigation-summary');
            const remainingLine = node('p', '', 'paid-questionnaire-remaining');
            const sectionLabel = node('label', 'Section');
            const select = node('select');
            sectionLabel.append(select);
            const categories = node('nav', undefined, 'assessment-desktop-only paid-questionnaire-categories');
            categories.setAttribute('aria-label', 'Sections');
            const categoryList = node('ul');
            categories.append(categoryList);
            const categoryButtons = sections.map(s => {
                const control = button(s.title, () => selectQuestion(s.questions.find(q => !complete(q)) || s.questions[0]));
                if (s === section) control.setAttribute('aria-current', 'step');
                const item = node('li');
                item.append(control);
                categoryList.append(item);
                return control;
            });
            function updateCounts() {
                sections.forEach((s, i) => {
                    const count = s.questions.filter(complete).length;
                    const option = select.options[i] || select.appendChild(node('option'));
                    const text = count + ' of ' + s.questions.length + ' answered · ' + s.title;
                    if (option.textContent !== text) option.textContent = text;
                    categoryButtons[i].textContent = text;
                });
                select.selectedIndex = sections.indexOf(section);
                const count = questions.filter(q => saved.has(q.id) && !edits.has(q.id)).length;
                progress.textContent = count + ' of ' + questions.length + ' answers saved';
                const open = questions.filter(q => !complete(q)).length;
                remainingLine.textContent = !open ? 'All questions answered.' : (open === questions.length ? left(open) : left(open) + ' left') +
                    ' · ' + estimate(open) + '. Save as you go and come back any time.';
                status.textContent = saveState();
            }
            const filterLabel = node('label', undefined, 'ncsc-option');
            const filter = node('input');
            filter.type = 'checkbox';
            filter.checked = unanswered;
            filterLabel.append(filter, 'Show unanswered questions only');
            const selectQuestion = q => { current = q; message = ''; render('question'); };
            select.onchange = () => {
                const chosen = sections[select.selectedIndex];
                selectQuestion(chosen.questions.find(q => !complete(q)) || chosen.questions[0]);
            };
            filter.onchange = () => {
                unanswered = filter.checked;
                selectQuestion(unanswered ? questions.find(q => !complete(q)) || current : current);
            };
            const jump = node('details'), jumpLabel = node('label', 'Question in this section'), questionList = node('select');
            jump.append(node('summary', 'Find a question'), jumpLabel);
            jumpLabel.append(questionList);
            const listed = section.questions.filter(q => !unanswered || !complete(q) || q === current);
            listed.forEach(q => questionList.append(node('option', q.id + ' · ' + q.prompt)));
            questionList.selectedIndex = listed.indexOf(current);
            questionList.onchange = () => selectQuestion(listed[questionList.selectedIndex]);
            const actions = node('div', undefined, 'ncsc-actions paid-questionnaire-actions');
            const remaining = questions.filter(q => !complete(q));
            const visible = !unanswered || !complete(current);
            const eligible = questions.filter(q => !unanswered || !complete(q) || q === current);
            const index = eligible.indexOf(current);
            const question = node('fieldset', undefined, 'ncsc-answer');
            const heading = node('legend', visible ? current.prompt : 'No unanswered questions in this section.');
            heading.tabIndex = -1;
            question.append(heading);
            const reasonLabel = node('label', 'Why does this not apply to your scope?');
            const reason = node('textarea');
            reasonLabel.append(reason);
            const reasonHint = node('p', 'Add a reason. Until you do, this question counts as unanswered.', 'paid-questionnaire-reason-hint');
            reasonHint.id = 'paid-questionnaire-reason-hint';
            reason.setAttribute('aria-describedby', reasonHint.id);
            const updateReasonHint = () => {
                const row = answer(current);
                reasonHint.hidden = !row || choices.get(row.optionId).applicable || !!row.rationale?.trim();
            };
            reason.required = true;
            reason.maxLength = 4000;
            function updateReason() {
                const row = answer(current);
                reasonLabel.hidden = !row || choices.get(row.optionId).applicable;
                reason.value = row?.rationale || '';
                reason.setCustomValidity('');
                updateReasonHint();
            }
            const save = button(amending ? 'Save changes' : 'Save progress', () => write(amending ? 'amend' : 'save'));
            const submit = button('Submit assessment', () => ask('Submit this assessment?', liveAssessment === true ?
                'Submit your saved answers to see your results. You can change them at any time, and earlier answers stay in the history.' :
                'Submit your saved answers to see your results. You cannot change them after submitting.', 'Submit', () => write('submit'), submit));
            const back = button('Back to results', () => {
                if (!edits.size) sealed();
                else ask('Leave without saving?', 'Your unsaved changes on this page will be lost. Your saved answers stay as they are.', 'Discard changes', sealed, back);
            });
            // Submit stays on the last question, and in the sticky action bar once every answer is in (#1582).
            const submitHint = node('p', '', 'paid-questionnaire-submit-hint');
            const following = () => questions.slice(questions.indexOf(current) + 1).concat(questions).find(q => q !== current && !complete(q));
            const nextOpen = button('Go to next unanswered', () => { const q = following(); if (q) selectQuestion(q); });
            function refresh() {
                updateCounts();
                save.disabled = blocked() || !edits.size;
                const open = questions.filter(q => !complete(q)).length, ready = !open && !edits.size;
                submit.hidden = amending || !ready && index < eligible.length - 1;
                submit.disabled = busy || !ready;
                back.disabled = busy;
                submitHint.hidden = amending || ready || submit.hidden;
                submitHint.textContent = open ? left(open) + ' left to answer before you can submit.' : 'Save progress, then submit.';
                nextOpen.hidden = submitHint.hidden || !following();
            }
            if (visible) {
                for (const optionId of current.responseOptionIds) {
                    const label = node('label', undefined, 'ncsc-option');
                    const radio = node('input');
                    radio.type = 'radio';
                    radio.name = 'answer';
                    radio.checked = answer(current)?.optionId === optionId;
                    radio.onchange = () => {
                        if (!live() || blocked() || unconfirmed()) return;
                        edit({ itemId: current.id, optionId, rationale: choices.get(optionId).applicable ? null : '' });
                        updateReason();
                        refresh();
                    };
                    label.append(radio, choices.get(optionId).label);
                    question.append(label);
                }
                updateReason();
                reason.oninput = () => {
                    if (!live() || blocked() || unconfirmed()) return;
                    edit({ ...answer(current), rationale: reason.value });
                    reason.setCustomValidity('');
                    updateReasonHint();
                    refresh();
                };
                question.append(reasonLabel, reasonHint);
                if (appendQuestionHelp) appendQuestionHelp(question, current.id);
                const examples = current.guidance?.evidenceExamples || [];
                if (examples.length) {
                    const details = node('details', undefined, 'ncsc-question-help paid-questionnaire-evidence-disclosure');
                    const list = node('ul');
                    examples.forEach(example => list.append(node('li', example)));
                    details.append(node('summary', 'Help with this question'));
                    if (current.guidance.summary) details.append(node('p', current.guidance.summary));
                    details.append(node('h3', 'Evidence to consider'), list);
                    for (const action of current.guidance.startingActions || []) details.append(node('p', action));
                    question.append(details);
                }
            }
            if (index > 0) actions.append(button('Previous', () => selectQuestion(eligible[index - 1])));
            if (index < eligible.length - 1) actions.append(button('Next', () => selectQuestion(eligible[index + 1]), true));
            if (amending) actions.append(save, back);
            else actions.append(save, submit, submitHint, nextOpen);
            const navigation = node('div', undefined, 'paid-questionnaire-navigation');
            sectionLabel.className = 'paid-questionnaire-section-picker';
            navigation.append(progress, remainingLine, sectionLabel, categories, filterLabel, jump);
            const pane = node('div', undefined, 'paid-questionnaire-question');
            const help = node('aside', undefined, 'assessment-desktop-only ncsc-talking-points');
            const guidance = current.guidance;
            help.setAttribute('aria-label', 'Question guidance');
            if (visible && (guidance?.summary || guidance?.evidenceExamples?.length)) {
                help.append(node('h3', 'Why this matters'));
                if (guidance.summary) help.append(node('p', guidance.summary));
                if (guidance.evidenceExamples?.length) {
                    const evidence = node('ul');
                    guidance.evidenceExamples.forEach(example => evidence.append(node('li', example)));
                    help.append(node('h4', 'Evidence to consider'), evidence);
                }
                for (const action of guidance.startingActions || []) help.append(node('p', action));
            } else help.hidden = true;
            pane.append(
                node('p', visible ? section.title + ' · Question ' + (section.questions.indexOf(current) + 1) + ' of ' + section.questions.length :
                    remaining.length + ' unanswered overall', 'dashboard-eyebrow'), question, actions, status);
            view.replaceChildren(...[header, intro, navigation, pane, help].filter(Boolean));
            if (publication.statements?.attribution) {
                const attribution = node('details');
                attribution.append(node('summary', 'About this publication'), node('p', publication.statements.attribution));
                view.append(attribution);
            }
            refresh();
            refreshView = refresh;
            if (pending && !auto) {
                view.querySelectorAll('select,input,textarea,button').forEach(el => { el.disabled = true; });
                if (!busy) actions.append(button('Try again', () => write(pending.action), true));
            }
            if (focus === 'question') heading.focus();
            if (focus === 'reason') {
                reason.setCustomValidity('Enter a reason or choose another answer.');
                reason.focus();
                reason.reportValidity();
            }
            if (focus === 'status') { status.tabIndex = -1; status.focus(); }
        }
        // automatic: a save started by the pause after answering. It skips answers that still
        // need a reason, shows no validation and leaves the form usable while it runs.
        async function write(action, automatic = false) {
            if (!live()) return;
            if (busy) {
                if (auto && !automatic && action === 'save') flushQueued = true;
                return;
            }
            cancel();
            if (!pending) {
                if (automatic && !autoAllowed()) { refreshView(); return; }
                const invalid = !automatic && questions.find(q => edits.has(q.id) && !complete(q));
                if (invalid) { current = invalid; render('reason'); return; }
                if (action === 'submit' ? edits.size || questions.some(q => !complete(q)) : !edits.size) return;
                // Leave room for the command envelope inside the dashboard's 64 KiB limit.
                const responses = [];
                let bytes = 0;
                for (const row of edits.values()) {
                    if (automatic && !complete(byId.get(row.itemId))) continue;
                    const response = { ...row, rationale: row.rationale === null ? null : {text: row.rationale.trim()} };
                    bytes += new TextEncoder().encode(JSON.stringify(response)).length + 1;
                    if (bytes > 60000) break;
                    responses.push(response);
                }
                const newId = () => doc.defaultView.crypto.randomUUID();
                const body = { expectedRevision: record.assessment.revision, idempotencyKey: newId(), payload: action === 'submit' ? {} : {responses} };
                // #948: an amendment names its new assessment; the route names the one it supersedes.
                pending = action === 'amend' ? { action, source: id, body: { assessmentId: newId(), ...body } } : { action, body };
            }
            const command = pending;
            let moreChanges = false, queued = false, finished;
            inflight = new Promise(resolve => { finished = resolve; });
            busy = true;
            auto = automatic;
            if (automatic) refreshView();
            else {
                message = action === 'submit' ? 'Submitting your answers…' : 'Saving your answers…';
                render('status');
            }
            try {
                const next = action === 'amend' ? await amend(command.source, command.body) : await mutate(endpoint + '/' + action, command.body);
                if (!live()) return;
                // The amend receipt is checked like the category grid's: the new assessment
                // supersedes this one and holds every earlier answer with the changes applied.
                if (action === 'amend' && (next?.action !== 'amend' || next.supersedesAssessmentId !== command.source)) throw new Error('unconfirmed');
                const accepted = read(next, command.body.assessmentId || id);
                const expected = new Map(saved);
                for (const row of command.body.payload.responses || []) {
                    expected.set(row.itemId, {...row, rationale: row.rationale?.text ?? null});
                }
                const sealedNow = next.assessment.status === 'submitted' && !!next.assessment.submission;
                if ((action !== 'amend' && next.assessment.revision !== command.body.expectedRevision + 1) || accepted.size !== expected.size ||
                    [...expected.values()].some(row => !same(row, accepted.get(row.itemId))) ||
                    (action === 'save' ? next.assessment.status !== 'in-progress' : !sealedNow)) throw new Error('unconfirmed');
                saved = accepted;
                // Keep any answer changed again while this save was running.
                for (const [itemId, row] of edits) if (same(trimmed(row), saved.get(itemId))) edits.delete(itemId);
                guard();
                record = { schemaVersion: 1, assessment: next.assessment };
                if (action === 'amend') id = command.body.assessmentId;
                pending = null;
                held = '';
                backoff = 0;
                clearTimeout(resumeTimer);
                savedOnce = true;
                if (action === 'submit') { sealed(); return; }
                moreChanges = edits.size > 0;
                message = '';
                if (!automatic && unanswered && complete(current)) current = questions.find(q => !complete(q)) || current;
            } catch (error) {
                if (!live()) return;
                if ([401, 403, 404].includes(error.status)) { stop('This assessment is unavailable.'); return; }
                if (error.code === 'framework_quota_exceeded') {
                    pending = null;
                    message = '';
                    held = 'Daily limit reached. Your answers are kept on this page. Try again tomorrow.';
                    return;
                }
                if (error.status === 429) {
                    // Not applied: wait, then try the answers again under a new request.
                    pending = null;
                    message = '';
                    held = 'Too many saves just now. Your answers are kept on this page and will be saved shortly.';
                    clearTimeout(resumeTimer);
                    resumeTimer = setTimeout(() => { resumeTimer = null; held = ''; autosave(); }, BACKOFF_MS[Math.min(backoff++, BACKOFF_MS.length - 1)]);
                    if (typeof resumeTimer?.unref === 'function') resumeTimer.unref();
                    return;
                }
                if (error.status === 409) {
                    stop(action === 'amend' ? 'These answers were changed somewhere else. Reopen the results to see the latest answers.' :
                        'This assessment has changed. Reopen it to see the latest saved answers.');
                    return;
                }
                if (error.status >= 400 && error.status < 500) {
                    pending = null;
                    message = 'Your changes were declined. Check your answers and try again.';
                } else message = action === 'save' ? 'Couldn\'t save your answers. They are kept on this page. Try again to check the same request.' :
                    'The outcome is unconfirmed. Try again to check the same request.';
            } finally {
                busy = false;
                auto = false;
                queued = flushQueued;
                flushQueued = false;
                inflight = null;
                finished();
                // An automatic save redraws only the counts and status, so focus stays on the answer.
                if (live()) {
                    if (automatic && !pending) refreshView();
                    else render('status');
                }
            }
            if (!moreChanges || !live()) return;
            // Save progress pressed during an automatic save sends the rest straight away.
            if (automatic && !queued) schedule();
            else await write(automatic ? 'save' : action);
        }
        container.replaceChildren(view);
        if (['created', 'in-progress'].includes(record.assessment.status) ||
            amending && record.assessment.status === 'submitted' && record.assessment.submission) render();
        else sealed();
        return {
            destroy, hasUnsavedChanges,
            async requestLeave(commit) {
                if (blocked()) return false;
                // Save waiting answers first, so leaving only asks when something cannot be saved.
                if (!closed && !unconfirmed()) await flushNow();
                if (busy) return false;
                if (!closed && pending && !doc.defaultView.confirm('The last request is unconfirmed. Leave and check the saved assessment later?')) return false;
                if (!closed && !pending && edits.size && !doc.defaultView.confirm('Leave and discard your unsaved changes?')) return false;
                commit();
                return true;
            }
        };
    }
    return { mount };
}));
