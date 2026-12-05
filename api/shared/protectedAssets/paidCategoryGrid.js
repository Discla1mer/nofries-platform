(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesPaidCategoryGrid = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    // For composition inside the selected paid renderer. It receives the scored-group
    // reader and publication that the authorised results view already uses.
    const mounts = new WeakMap();
    function mount(container, { session, record, publication, results, isCurrent, host }) {
        mounts.get(container)?.destroy();
        if (session?.liveAssessmentAvailable !== true || isCurrent() !== true || host && !host.live()) return null;
        let groups = results.groups(record, publication);
        const iso = publication.framework.id === 'iso-iec-27001';
        const domains = [...publication.domains].sort((a, b) => a.order - b.order);
        const controls = new Map(publication.controls.map(control => [control.id, control]));
        const options = new Map(publication.responseOptions.map(option => [option.id, option]));
        let responses = new Map(record.assessment.responses.map(row => [row.itemId, row]));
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
        let timer, saving = false, packet, blocked = false, review = false, message = "", openDomain = null;
        // #948 extras: when each answer of the current assessment was last changed
        // or confirmed, kept only for the assessment it was read with.
        let ages = new Map(), agesFor = null, confirming = false;
        const STALE_MS = 365 * 24 * 60 * 60 * 1000;
        const edits = new Map();
        const handle = { destroy() {
            clearTimeout(timer);
            if (mounts.get(container) === handle) { surface.remove(); mounts.delete(container); }
        } };
        function live() {
            if (mounts.get(container) === handle && container.contains(surface) &&
                session.liveAssessmentAvailable === true && isCurrent() === true && (!host || host.live())) return true;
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
        const same = (a, b) => a?.optionId === b?.optionId && a?.rationale?.text === b?.rationale?.text;
        function accept(assessment) {
            const updated = { schemaVersion: 1, assessment };
            groups = results.groups(updated, publication);
            record = updated;
            responses = new Map(assessment.responses.map(row => [row.itemId, row]));
            for (const rows of questions.values()) for (const row of rows) {
                row.response = responses.get(row.question.id);
                row.option = options.get(row.response.optionId);
                row.gap = row.option.implementationFactor !== 1 && (row.option.applicable || !iso);
            }
        }
        function takeAges(view) {
            const at = view?.answeredAt;
            if (!view?.current || !at || typeof at !== 'object' || Array.isArray(at)) return;
            agesFor = view.current.assessmentId;
            ages = new Map(Object.entries(at).filter(([, value]) => typeof value === 'string' && Number.isFinite(Date.parse(value))));
        }
        const ageOf = itemId => agesFor === record.assessment.assessmentId ? ages.get(itemId) : undefined;
        const stale = itemId => { const at = ageOf(itemId); return at !== undefined && Date.now() - Date.parse(at) > STALE_MS; };
        const dayOf = at => new Date(at).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Pacific/Auckland' });
        // Ages are an extra, read only when the loader offers the live routes; a
        // failed read leaves the grid as it was.
        const extras = host?.liveAssessment === true && typeof host.request === 'function';
        async function loadAges() {
            if (!extras) return;
            try {
                const view = await host.request('/assessments?view=current');
                if (!live()) return;
                takeAges(view);
            } catch { return; }
            if (!live()) return;
            drawGrid();
            for (const refresh of refreshRows) refresh();
        }
        let refreshRows = [];
        let needsRefresh = false;
        async function refreshCurrent(canReapply) {
            const sourceId = record.assessment.assessmentId;
            const prior = responses;
            try {
                const view = await host.request('/assessments?view=current'), { current } = view;
                if (!live()) return false;
                accept(current); takeAges(view);
            } catch (error) {
                if (!live()) return false;
                if ([401, 403].includes(error?.status)) { handle.destroy(); return false; }
                needsRefresh = true;
                message = 'Could not check the latest answers';
                return false;
            }
            needsRefresh = false;
            let overlap = false;
            for (const [id, desired] of edits) {
                if (same(responses.get(id), desired)) edits.delete(id);
                else if (!same(prior.get(id), responses.get(id))) { edits.delete(id); overlap = true; }
            }
            if (canReapply && !overlap && record.assessment.assessmentId !== sourceId) return true;
            review = true; message = 'Review the current answers before saving again.';
            return false;
        }
        let envelope;
        function nextPacket() {
            envelope ||= { assessmentId: host.newId(), idempotencyKey: host.newId(), expectedRevision: record.assessment.revision };
            const candidate = { ...envelope, payload: { responses: [] } };
            const encoder = new TextEncoder();
            let bytes = encoder.encode(JSON.stringify(candidate)).length;
            for (const row of edits.values()) {
                const extra = encoder.encode(JSON.stringify(row)).length + (candidate.payload.responses.length ? 1 : 0);
                if (bytes + extra > 48 * 1024) break;
                candidate.payload.responses.push(row); bytes += extra;
            }
            return candidate;
        }
        async function flush(domain, opener, close, explicit = false) {
            clearTimeout(timer);
            if (confirming) return;
            const startedOn = record.assessment.assessmentId;
            if (!live() || host?.editable !== true || saving || blocked || (needsRefresh || review || packet) && !explicit) return;
            if ([...edits.values()].some(row => !options.get(row.optionId).applicable && !row.rationale?.text.trim())) {
                panel.querySelector('[role="status"]').textContent = 'Enter a reason for Not applicable.'; return;
            }
            if ([...edits.values()].some(row => row.rationale?.text.length > 4000)) {
                panel.querySelector('[role="status"]').textContent = 'Shorten the reason to 4,000 characters or fewer.'; return;
            }
            saving = true;
            panel.setAttribute('aria-busy', 'true');
            for (const reason of panel.querySelectorAll('textarea')) reason.readOnly = true;
            panel.querySelector('[role="status"]').textContent = 'Saving changes…';
            review = false;
            try {
                if (needsRefresh) await refreshCurrent(false);
                else for (let attempt = 0; edits.size; attempt++) {
                    if (!live()) return;
                    const source = record.assessment;
                    packet ||= nextPacket();
                    if (!packet.payload.responses.length) {
                        message = 'Shorten the answer before saving.'; review = true; packet = null; break;
                    }
                    const sent = new Map(packet.payload.responses.map(row => [row.itemId, row]));
                    let receipt;
                    try { receipt = await host.request('/assessments/' + encodeURIComponent(source.assessmentId) + '/amend', packet); }
                    catch (error) {
                        if (!live()) return;
                        if ([401, 403].includes(error.status)) { handle.destroy(); return; }
                        if (error.code === 'framework_quota_exceeded' || error.status === 429) {
                            blocked = true; message = 'Change limit reached.'; break;
                        }
                        if (error.status === 400 || error.status === 413) {
                            packet = null; envelope = null; review = true; message = 'Change refused. Correct the answer or reason and save again.'; break;
                        }
                        if (error.status !== 409) {
                            if (error.status >= 400 && error.status < 500) blocked = true;
                            message = blocked ? 'Change refused.' : 'Save unconfirmed. Retry to check the result.'; break;
                        }
                        packet = null; envelope = null;
                        const canReapply = attempt === 0 &&
                            ['framework_conflict','framework_state_conflict','framework_revision_conflict'].includes(error.code);
                        if (!await refreshCurrent(canReapply)) break;
                        continue;
                    }
                    if (!live()) return;
                    if (receipt?.schemaVersion !== 1 || receipt.action !== 'amend' || receipt.supersedesAssessmentId !== source.assessmentId ||
                        receipt.assessment?.assessmentId !== packet.assessmentId || !source.responses.every(row =>
                            same(receipt.assessment.responses.find(next => next.itemId === row.itemId), sent.get(row.itemId) || row))) {
                        message = 'Save unconfirmed. Retry to check the result.'; break;
                    }
                    accept(receipt.assessment);
                    for (const id of sent.keys()) edits.delete(id);
                    packet = null; envelope = null; message = 'Changes saved.';
                    if (edits.size && !close) {
                        message = 'Unsaved changes';
                        timer = setTimeout(() => flush(domain, opener, false), 3000); break;
                    }
                }
            } catch { if (live()) handle.destroy(); return; }
            finally { saving = false; }
            if (!live()) return;
            panel.removeAttribute('aria-busy');
            drawGrid(); opener = grid.querySelectorAll('button')[domains.indexOf(domain)];
            if (record.assessment.assessmentId !== startedOn && agesFor !== record.assessment.assessmentId) loadAges();
            if (close && !edits.size && !review) { panel.replaceChildren(); panel.hidden = true; grid.hidden = false; opener.focus(); }
            else {
                panel.querySelector('[role="status"]').textContent = message;
                for (const refresh of refreshRows) refresh();
            }
        }
        function open(domain, opener) {
            openDomain = domain;
            const title = node('h4', domain.title); title.tabIndex = -1;
            function back() { /* the panel stays until a save or a Still true confirmation finishes */ if (saving || confirming) return; opener = grid.querySelectorAll('button')[domains.indexOf(domain)]; if (blocked) { edits.clear(); packet = null; } if (host?.editable === true && (edits.size || saving || packet)) { flush(domain, opener, true); return; } panel.replaceChildren(); panel.hidden = true; grid.hidden = false; opener.focus(); }
            panel.replaceChildren(title, button('Back to categories', back));
            const status = node('p', message); status.setAttribute('role', 'status'); panel.append(status);
            const retry = button('Retry save', () => flush(domain, opener, false, true));
            panel.append(retry);
            // #948 extras: confirm every answer in this category as still true.
            const confirmable = () => !confirming && !saving && !packet && !blocked && !needsRefresh && !edits.size;
            const stillTrue = button('Still true', async () => {
                if (!extras || !confirmable()) return;
                confirming = true; refreshRows[0]();
                for (const reason of panel.querySelectorAll('textarea')) reason.readOnly = true;
                const assessmentId = record.assessment.assessmentId, itemIds = questions.get(domain.id).map(entry => entry.question.id);
                let note = 'Could not confirm. Try again.', conflict = false;
                try {
                    const receipt = await host.request('/assessments/' + encodeURIComponent(assessmentId) + '/confirm', { schemaVersion: 1, itemIds });
                    if (!live()) return;
                    if (receipt?.schemaVersion === 1 && receipt.action === 'confirm' && receipt.assessmentId === assessmentId) note = 'Confirmed as still true.';
                } catch (error) {
                    if (!live()) return;
                    if ([401, 403].includes(error?.status)) { handle.destroy(); return; }
                    if (error?.code === 'framework_quota_exceeded' || error?.status === 429) note = 'Daily confirmation limit reached. Try again tomorrow.';
                    else if (error?.status === 409) { conflict = true; note = 'These answers have changed. Check them and try again.'; }
                } finally { confirming = false; }
                // A conflict means another change sealed a newer assessment: show its answers.
                if (conflict) {
                    await refreshCurrent(false); if (!live()) return;
                    if (needsRefresh) note = message;
                    drawGrid();
                }
                else await loadAges();
                if (!live() || !panel.contains(stillTrue)) return;
                for (const refresh of refreshRows) refresh();
                status.textContent = note;
            });
            stillTrue.hidden = !extras || host.editable !== true;
            panel.append(stillTrue);
            refreshRows = [() => {
                // A failed refresh can be retried even with no edits (after a Still true conflict).
                retry.textContent = needsRefresh ? 'Retry' : 'Retry save'; retry.hidden = blocked || !(needsRefresh || (packet || review) && edits.size);
                stillTrue.disabled = !confirmable();
            }];
            refreshRows[0]();
            for (const entry of questions.get(domain.id)) {
                const { question, control, option, response, gap } = entry;
                const row = node('details');
                row.append(node('summary', control.id + ' · ' + control.title + ' — ' + option.label));
                const changed = node('p', undefined, 'paid-last-changed');
                const showChanged = () => { const at = ageOf(question.id); changed.textContent = at ? 'Last changed ' + dayOf(at) : ''; changed.hidden = !at; };
                showChanged(); row.append(changed); refreshRows.push(showChanged);
                if (host?.editable === true) {
                    const select = node('select'), reason = node('textarea');
                    reason.maxLength = 4000;
                    select.setAttribute('aria-label', control.title); reason.setAttribute('aria-label', 'Reason for Not applicable');
                    for (const id of question.responseOptionIds) { const choice = node('option', options.get(id).label); choice.value = id; select.append(choice); }
                    const current = edits.get(question.id) || response;
                    select.value = current.optionId; reason.value = current.rationale?.text || '';
                    reason.hidden = options.get(select.value).applicable;
                    function stage() {
                        if (!live() || !panel.contains(select)) return;
                        // No edits while a save or a Still true confirmation runs.
                        if (saving || confirming) { select.value = (edits.get(question.id) || responses.get(question.id)).optionId; return; }
                        if (needsRefresh || packet || blocked) { select.value = (edits.get(question.id) || responses.get(question.id)).optionId; return; }
                        review = false; clearTimeout(timer);
                        reason.hidden = options.get(select.value).applicable;
                        const desired = { itemId: question.id, optionId: select.value, rationale: reason.hidden ? null : { text: reason.value.trim() } };
                        if (same(desired, responses.get(question.id))) edits.delete(question.id); else edits.set(question.id, desired);
                        status.textContent = edits.size ? 'Unsaved changes' : ''; refreshRows[0]();
                        if (edits.size && nextPacket().payload.responses.length < edits.size) flush(domain, opener, false);
                        else if (edits.size) timer = setTimeout(() => flush(domain, opener, false), 3000);
                    }
                    select.disabled = reason.disabled = Boolean(packet || blocked);
                    select.addEventListener('change', stage); reason.addEventListener('input', stage); row.append(select, reason);
                    const fixed = question.responseOptionIds.filter(id => options.get(id).applicable && options.get(id).implementationFactor === 1);
                    if (fixed.length === 1) { const fix = button('Mark as fixed', () => { if (!select.disabled && !saving) { select.value = fixed[0]; stage(); } }); row.append(fix); fix.hidden = !gap; refreshRows.push(() => { fix.hidden = !entry.gap; }); }
                }
                const rationale = node('p', response.rationale?.text || '');
                rationale.hidden = !response.rationale?.text; row.append(rationale);
                const guidance = node('div'); guidance.hidden = !gap;
                {
                    guidance.append(node('h5', 'Why it matters'), node('p', question.guidance.summary), node('h5', 'How to fix'));
                    const steps = node('ul');
                    for (const action of question.guidance.startingActions) steps.append(node('li', action));
                    guidance.append(steps); row.append(guidance);
                }
                refreshRows.push(() => {
                    const saved = entry.response, draft = edits.get(question.id) || saved;
                    row.querySelector('summary').textContent = control.id + ' · ' + control.title + ' — ' + entry.option.label;
                    rationale.textContent = saved.rationale?.text || ''; rationale.hidden = !saved.rationale?.text;
                    guidance.hidden = !entry.gap;
                    const select = row.querySelector('select'), reason = row.querySelector('textarea');
                    if (select) {
                        reason.readOnly = needsRefresh; select.value = draft.optionId; reason.hidden = options.get(draft.optionId).applicable;
                        if (reason.value.trim() !== (draft.rationale?.text || '')) reason.value = draft.rationale?.text || '';
                        select.disabled = reason.disabled = Boolean(packet || blocked);
                    }
                });
                const names = question.sourceIds.map(id => sources.get(id)).filter(Boolean);
                if (names.length) row.append(node('p', 'Source: ' + names.join(' · ')));
                row.addEventListener('toggle', live);
                panel.append(row);
            }
            grid.hidden = true; panel.hidden = false; title.focus();
        }
        function drawGrid() {
            grid.replaceChildren();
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
                if (rows.some(row => stale(row.question.id))) card.append(node('p', 'Check this still holds', 'paid-stale'));
                if (gaps.length) {
                    // The saved results prioritise known gaps before uncertainty, in publication order for ties.
                    const rank = row => row.option.implementationFactor ?? 2;
                    const first = gaps.reduce((best, row) => rank(row) < rank(best) ? row : best);
                    card.append(node('p', first.control.title));
                }
                const view = button('View answers', () => open(domain, view));
                view.setAttribute('aria-label', 'View answers for ' + domain.title); card.append(view); grid.append(card);
            }
        }
        drawGrid();
        loadAges();
        // #948 L13: leaving the results saves pending answers first. Leaving is
        // refused while a save runs or when pending answers could not be saved;
        // the panel keeps them and its message (Back to categories still discards
        // answers the change limit refused).
        handle.requestLeave = async () => {
            if (!live() || !edits.size && !packet) return true;
            if (saving || blocked || host?.editable !== true || !openDomain) return false;
            const opener = grid.querySelectorAll('button')[domains.indexOf(openDomain)];
            await flush(openDomain, opener, true, true);
            return !live() || !edits.size && !packet && !review;
        };
        mounts.set(container, handle); container.append(surface); return handle;
    }
    return Object.freeze({ mount });
}));
