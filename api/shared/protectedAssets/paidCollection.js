(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesPaidCollection = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    function records(ref, host) {
        const collection = host.prefix + '/assessments';
        async function readPage(after) {
            const id = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
            if (after !== null && !id.test(after)) throw host.invalid();
            const path = '/assessments' + (after === null ? '' : '?afterAssessmentId=' + encodeURIComponent(after));
            const page = await host.request(path);
            if (!host.fields(page, ['schemaVersion', 'publication', 'assessments', 'nextAfterAssessmentId']) || page.schemaVersion !== 1 ||
                page.publication?.status !== 'published' || page.publication.profile?.id !== ref.profileId ||
                page.publication.profile.version !== ref.version || !Array.isArray(page.assessments) || page.assessments.length > 25) throw host.invalid();
            let previous = after;
            for (const row of page.assessments) {
                if (!host.fields(row, ['assessmentId', 'status', 'revision', 'updatedAt']) || typeof row.assessmentId !== 'string' ||
                    !id.test(row.assessmentId) || previous !== null && row.assessmentId <= previous ||
                    !['created', 'in-progress', 'submitted', 'reviewed', 'archived'].includes(row.status) ||
                    !Number.isSafeInteger(row.revision) || row.revision < 0 || !host.canonicalDate(row.updatedAt)) throw host.invalid();
                previous = row.assessmentId;
            }
            if (page.nextAfterAssessmentId !== null && (!page.assessments.length || page.nextAfterAssessmentId !== previous)) throw host.invalid();
            return page;
        }
        async function readRecord(id, action, body) {
            if (!host.live() || typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(id)) throw host.invalid();
            const detail = collection + '/' + encodeURIComponent(id);
            const path = action === 'start' ? collection : action === 'read' ? detail : action;
            if (action !== 'start' && action !== 'read' && path !== detail + '/save' && path !== detail + '/submit') throw host.invalid();
            const envelope = await host.request(path.slice(host.prefix.length), body), item = envelope?.assessment;
            if (envelope.schemaVersion !== 1 || item?.assessmentId !== id || item.moduleId !== ref.moduleId ||
                item.profileRef?.profileId !== ref.profileId || item.profileRef.profileVersion !== ref.version) throw host.invalid();
            return envelope;
        }

        return { readPage, readRecord };
    }

    async function summary(ref, host) {
        const { readPage, readRecord } = records(ref, host);
        let cursor = null, latest = null, publication;
        do {
            if (!host.live()) throw host.invalid();
            const page = await readPage(cursor);
            publication = page.publication;
            for (const row of page.assessments) {
                if (row.status !== 'submitted' && !(host.editable && ['created', 'in-progress'].includes(row.status))) continue;
                if (!latest || row.status === 'submitted' && latest.status !== 'submitted' ||
                    (row.status === 'submitted') === (latest.status === 'submitted') && row.updatedAt >= latest.updatedAt) latest = row;
            }
            cursor = page.nextAfterAssessmentId;
        } while (cursor !== null);
        if (!latest) return null;
        const record = await readRecord(latest.assessmentId, 'read');
        const a = record.assessment;
        if (a.revision !== latest.revision || a.status !== latest.status ||
            a.profileRef.catalogueSha256 !== publication.catalogueSha256 || a.profileRef.sourceCatalogueSha256 !== publication.sourceCatalogueSha256) throw host.invalid();
        const sealed = a.status === 'submitted';
        if (!Array.isArray(publication.questions) || !publication.questions.length || !Array.isArray(a.responses)) throw host.invalid();
        const questions = new Set(publication.questions.map(q => q.id));
        if (new Set(a.responses.map(row => row.itemId)).size !== a.responses.length ||
            a.responses.some(row => !questions.has(row.itemId))) throw host.invalid();
        // Every sealed answer must be one of the published options. The card needs only these
        // counts, so it does not load the full results page (which differs by check).
        const options = new Map((Array.isArray(publication.responseOptions) ? publication.responseOptions : []).map(option => [option?.id, option]));
        // A sealed record answers every published question (review on #1588).
        if (sealed && (a.responses.length !== questions.size || a.responses.some(row => !options.has(row.optionId)))) throw host.invalid();
        const headline = sealed ? sealedHeadline(ref, options, a.responses) : a.responses.length + ' of ' + questions.size + ' answered';
        return { headline, assessmentId: latest.assessmentId, updatedAt: latest.updatedAt, submitted: sealed,
            answered: a.responses.length, total: questions.size, link: sealed ? 'View results' : 'Resume assessment' };
    }
    // Each check counts in its own terms: NIST outcomes, ISO controls that apply
    // (not applicable ones are left out, as on its results page), Health practices.
    function sealedHeadline(ref, options, responses) {
        const iso = ref.profileId === 'nf-iso-27001-2022-readiness', health = ref.profileId === 'nf-health-level-2-readiness';
        const counted = iso ? responses.filter(row => options.get(row.optionId)?.applicable !== false) : responses;
        const inPlace = counted.filter(row => {
            const option = options.get(row.optionId);
            return option.implementationFactor === 1 || option.id === 'yes';
        }).length;
        return inPlace + ' of ' + counted.length + (iso ? ' applicable controls' : health ? ' practices' : ' outcomes') + ' in place';
    }

    // Collection pages are ordered by ID. Update the newest draft and submission
    // independently, including when the user chooses to inspect another page.
    async function overview(root, { ref, element, button, host, open }) {
        const { readPage, readRecord } = records(ref, host);
        let cursor = null, draft = null, submitted = null, busy = false;
        const section = element('section', 'dashboard-panel');
        const title = element('h2', '', ref.label + ' progress');
        const content = element('div');
        const more = button('Check more saved assessments', load);
        section.append(title, content, more);
        function recent(prior, row) {
            if (!prior || row.updatedAt > prior.updatedAt) return row;
            return row.updatedAt === prior.updatedAt && row.assessmentId > prior.assessmentId ? row : prior;
        }
        async function load() {
            if (busy || !host.live()) return;
            busy = true; more.disabled = true;
            try {
                const page = await readPage(cursor);
                const publication = page.publication;
                if (!Array.isArray(publication.questions) || !publication.questions.length) throw host.invalid();
                for (const row of page.assessments) {
                    if (row.status === 'submitted') submitted = recent(submitted, row);
                    else if (host.editable && ['created', 'in-progress'].includes(row.status)) draft = recent(draft, row);
                }
                const questions = new Set(publication.questions.map(q => q.id));
                const rows = [];
                for (const header of [draft, submitted].filter(Boolean)) {
                    const record = await readRecord(header.assessmentId, 'read');
                    const a = record.assessment;
                    if (!/^[a-f0-9]{64}$/.test(publication.catalogueSha256) || !/^[a-f0-9]{64}$/.test(publication.sourceCatalogueSha256) ||
                        a.revision !== header.revision || a.status !== header.status ||
                        a.profileRef.catalogueSha256 !== publication.catalogueSha256 ||
                        a.profileRef.sourceCatalogueSha256 !== publication.sourceCatalogueSha256) throw host.invalid();
                    const answered = new Set(a.responses.map(answer => answer.itemId));
                    if (a.responses.length !== answered.size || a.responses.some(answer => !questions.has(answer.itemId))) throw host.invalid();
                    const sealed = header === submitted;
                    const row = element('div');
                    row.append(element('h3', '', sealed ? 'Last submission' : 'Last saved draft'),
                        element('p', '', answered.size + ' of ' + publication.questions.length + ' answered · ' + header.updatedAt.slice(0, 10) + ' UTC'));
                    if (sealed) {
                        const reader = await host.renderer('results');
                        const list = element('ul');
                        for (const group of reader.groups(record, publication)) {
                            list.append(element('li', '', group.title + ' — ' + group.readiness));
                        }
                        row.append(element('h4', '', 'Readiness by group'), list);
                    }
                    const link = element('a', 'dashboard-text-button', (sealed ? 'View results for ' : 'Resume ') + ref.label);
                    link.href = '#cyber-security';
                    link.addEventListener('click', event => {
                        event.preventDefault();
                        if (host.live()) open(header.assessmentId);
                    });
                    row.append(link); rows.push(row);
                }
                if (!host.live()) return;
                cursor = page.nextAfterAssessmentId;
                if (!rows.length) rows.push(element('p', '', cursor ? 'No current assessment on these pages.' :
                    host.editable ? 'No saved assessments yet.' : 'No submitted assessments yet.'));
                if (cursor) rows.push(element('p', 'dashboard-muted', 'Showing the latest on the pages checked so far.'));
                content.replaceChildren(...rows);
                more.hidden = cursor === null; more.disabled = false;
                if (!root.contains(section)) root.append(section);
            } catch (_) {
                // An incomplete or refused read must clear any previously shown figures.
                root.replaceChildren();
            } finally { busy = false; }
        }
        await load();
    }

    function mount(root, { ref, element, button, back, host, win, assessmentId }) {
        const { readPage, readRecord } = records(ref, host);
        const heading = element('h2', '', ref.label); heading.tabIndex = -1;
        const list = element('ul', 'ncsc-assessment-list'), status = element('p');
        status.setAttribute('role', 'status');
        const more = button('Load more assessments', function () { load(cursor); }, 'dashboard-button dashboard-button-secondary');
        more.hidden = true;
        root.replaceChildren(back, heading, status, list, more); heading.focus();
        const states = { created: 'Started', 'in-progress': 'In progress', submitted: 'Submitted', reviewed: 'Reviewed', archived: 'Archived' };
        let disposed = false, cursor = null;
        let publication = null, mounted = null, busy = false, listing = false, pending = null, startDispatched = false;
        const controls = element('div', 'ncsc-questionnaire'), display = element('div');
        root.append(controls, display);
        const controller = { destroy() {
            disposed = true; if (mounted) mounted.destroy();
            publication = null; pending = null; root.replaceChildren();
        }, requestLeave(commit) {
            if (busy) return Promise.resolve(false);
            if (mounted && mounted.requestLeave) return mounted.requestLeave(commit);
            if (pending && !win.confirm('Leave and check the saved assessment later?')) return Promise.resolve(false);
            commit(); return Promise.resolve(true);
        } };
        function unavailable() {
            if (disposed) return;
            if (mounted) { mounted.destroy(); mounted = null; }
            heading.hidden = false;
            list.replaceChildren(); controls.replaceChildren(); display.replaceChildren(); more.hidden = true; pending = null;
            status.textContent = 'This assessment is unavailable. Return to the assessment choices to try again.';
        }
        function focusRecord() {
            const title = display.querySelector('h1, h2');
            if (title) { heading.hidden = true; title.tabIndex = -1; title.focus(); }
        }
        async function showRecord(id, start) {
            if (busy || listing || !host.live() || (pending && start !== pending)) return;
            busy = true;
            try {
                // For a new run prove the renderer is available before creating a record.
                const form = start ? await host.renderer('questionnaire') : null;
                if (start) startDispatched = true;
                const record = await readRecord(id, start ? 'start' : 'read', start || undefined);
                pending = null;
                const results = async sealed => {
                    const factory = await host.renderer('results');
                    if (!host.live()) return;
                    // After a change the results show the newest assessment, so read that one.
                    const shown = factory.mount(display, { record: sealed, publication, isCurrent: host.live,
                        reread: () => readRecord(sealed.assessment.assessmentId, 'read') });
                    // #948 L13: the live category grid sits above the results, only for a live session.
                    let grid = null;
                    if (host.liveAssessment === true && factory.categoryGrid) {
                        const slot = element('div', 'paid-live-categories');
                        display.prepend(slot);
                        grid = factory.categoryGrid.mount(slot, { session: { liveAssessmentAvailable: true }, record: sealed,
                            publication, results: factory, isCurrent: host.live, host });
                        if (!grid) slot.remove();
                    }
                    // #948: the live record can be changed at any time from its results.
                    let change = null;
                    if (host.liveAssessment === true && host.editable === true) {
                        change = element('div', 'paid-change-answers');
                        change.append(button('Change answers', () => { changeAnswers().catch(unavailable); }, 'dashboard-button dashboard-button-secondary'));
                        display.prepend(change);
                    }
                    // Leaving saves the grid's pending answers first (requestLeave below).
                    mounted = { destroy() { change?.remove(); grid?.destroy(); shown.destroy(); }, requestLeave(commit) {
                        if (!grid) { commit(); return Promise.resolve(true); }
                        return grid.requestLeave().then(saved => {
                            if (saved !== true) return false;
                            commit(); return true;
                        }, () => false);
                    } };
                    focusRecord();
                };
                // Opens the current (newest) answers of this framework in the questionnaire;
                // each save there seals a new assessment through the amend route.
                async function changeAnswers() {
                    if (busy || !host.live() || !mounted || !await mounted.requestLeave(() => {})) return;
                    busy = true;
                    try {
                        const view = await host.request('/assessments?view=current');
                        if (!host.live()) return;
                        const current = view?.schemaVersion === 1 ? view.current : null;
                        if (current?.status !== 'submitted' || !current.submission) throw host.invalid();
                        const factory = await host.renderer('questionnaire');
                        if (!host.live()) return;
                        mounted.destroy(); mounted = null;
                        mounted = factory.mount(display, { record: { schemaVersion: 1, assessment: current }, publication, isCurrent: host.live,
                            amend: (source, body) => host.request('/assessments/' + encodeURIComponent(source) + '/amend', body),
                            showResults: sealed => { results(sealed).catch(unavailable); } });
                        focusRecord();
                    } finally { busy = false; }
                }
                if (!host.editable && !record.assessment.submission) { unavailable(); return; }
                list.replaceChildren(); controls.replaceChildren(); more.hidden = true; status.textContent = '';
                if (record.assessment.submission) await results(record);
                else {
                    const factory = form || await host.renderer('questionnaire');
                    if (!host.live()) return;
                    mounted = factory.mount(display, { record, publication, isCurrent: host.live, liveAssessment: host.liveAssessment === true,
                        mutate: (path, body) => readRecord(id, path, body),
                        showResults: sealed => { results(sealed).catch(unavailable); } });
                    focusRecord();
                }
            } catch (error) {
                if (disposed) return;
                if (pending && startDispatched && (error.status === undefined || error.status >= 500)) {
                    status.textContent = 'The start could not be confirmed. Try again to check the same request.';
                } else unavailable();
            } finally { busy = false; }
        }
        function startControls() {
            const label = element('label', '', 'What part of your organisation will you assess?');
            const scope = element('textarea'); scope.maxLength = 4000; label.append(scope);
            const start = button('Start assessment', () => {
                if (busy || listing || !host.live()) return;
                if (!scope.value.trim()) { status.textContent = 'Describe the scope before you start.'; scope.focus(); return; }
                if (!pending) pending = { assessmentId: host.newId(), idempotencyKey: host.newId(), expectedRevision: null,
                    payload: { scopePopulation: { description: scope.value.trim() } } };
                scope.disabled = true; showRecord(pending.assessmentId, pending);
            });
            controls.replaceChildren(label, start);
            if (ref.profileId === 'nf-health-level-2-readiness' && publication.statements) {
                controls.prepend(element('p', '', publication.statements.basis), element('p', '', publication.statements.claim));
            }
        }
        async function load(after) {
            if (listing || busy || pending) return;
            listing = true; more.disabled = true; status.textContent = 'Loading assessments…';
            try {
                const page = await readPage(after);
                if (disposed) return;
                publication ||= page.publication;
                for (const row of page.assessments) {
                    const item = element('li', 'ncsc-assessment-card');
                    item.append(element('strong', '', states[row.status]), element('p', '', 'Last saved ' + row.updatedAt.slice(0, 10) + ' UTC'),
                        element('p', 'ncsc-preserve-text', 'Assessment reference: ' + row.assessmentId));
                    if (row.status === 'submitted' || host.editable && ['created', 'in-progress'].includes(row.status)) {
                        item.append(button(row.status === 'submitted' ? 'View results' : 'Resume assessment', () => showRecord(row.assessmentId)));
                    }
                    list.append(item);
                }
                cursor = page.nextAfterAssessmentId;
                more.hidden = cursor === null; more.disabled = false;
                if (after === null && host.editable) startControls();
                status.textContent = list.children.length ? '' : 'No saved assessments yet.';
            } catch (_) {
                if (disposed) return;
                unavailable();
            } finally { listing = false; }
        }
        if (assessmentId === undefined) load(null);
        else readPage(null).then(page => {
            if (!host.live()) return;
            publication = page.publication;
            return showRecord(assessmentId);
        }).catch(unavailable);
        return controller;
    }
    return Object.freeze({ mount, overview, summary });
}));
