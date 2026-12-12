(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesImprovementActionPlanView = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const mounted = new WeakMap();
    const loadingState = Symbol('loading');
    const statuses = { open: 'Open', in_progress: 'In progress', blocked: 'Blocked', completed: 'Completed' };
    const kinds = { implementation: 'Implementation gap', assessment: 'Assessment needed',
        applicability: 'Applicability review', evidence: 'Evidence gap' };
    const responses = { yes: 'Yes', no: 'No', partial: 'Partly implemented', unknown: 'Unknown' };
    const origins = { direct: 'Recorded response', direct_unknown: 'Recorded as unknown', missing: 'No response recorded',
        claimed_not_applicable: 'Not-applicable claim awaiting approval' };
    const evidenceStates = { not_provided: 'Not provided', attested: 'Self-attested', documented_current: 'Documented as current',
        tested_or_observed_current: 'Tested or observed as current', independently_reviewed_current: 'Independently reviewed as current',
        stale: 'Stale', inaccessible: 'Inaccessible', disputed: 'Disputed', unavailable: 'Unavailable' };
    const events = { assign: 'Assigned', start: 'Started', block: 'Blocked', complete: 'Completed', reopen: 'Reopened' };
    const reviewedEvent = event => event.type === 'complete' && own(event.details || {}, 'review');
    const notices = {
        priority: 'Risk priority has not been calculated.',
        order: 'Ordered by due date, then action ID. This is not a risk ranking.',
        evidence: 'Completion records workflow progress. Evidence references are unverified, downloads are unavailable, and scores are unchanged.',
        owner: 'Owner references do not confirm current membership or permission.'
    };
    const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
    // #656: a scoring v2 plan lists its gaps in the order Results ranks them: answer
    // shortfall times question weight, then weight, then the critical controls, then
    // question order. Weights and order are the published 2026-11-28.1 profile's;
    // test/improvementPlanGapOrder.test.js holds them equal. Answers to confirm and
    // records to keep follow. Any other plan keeps the order it was given.
    const V2_ITEMS = Object.freeze([['NF-NCSC-MCSS-RM-01-Q1', 1], ['NF-NCSC-MCSS-SA-01-Q1', 2], ['NF-NCSC-MCSS-AI-01-Q1', 1],
        ['NF-NCSC-MCSS-PA-01-Q1', 3], ['NF-NCSC-MCSS-MF-01-Q1', 3], ['NF-NCSC-MCSS-MF-01-Q2', 2], ['NF-NCSC-MCSS-DU-01-Q1', 1],
        ['NF-NCSC-MCSS-LP-01-Q1', 2], ['NF-NCSC-MCSS-DR-01-Q1', 3], ['NF-NCSC-MCSS-DR-01-Q2', 3], ['NF-NCSC-MCSS-RP-01-Q1', 1],
        ['NF-NCSC-CC-PM-01-Q1', 2], ['NF-NCSC-CC-SV-01-Q1', 3], ['NF-NCSC-CC-NS-01-Q1', 1], ['NF-NCSC-CC-SU-01-Q1', 2], ['NF-NCSC-CC-EM-01-Q1', 2]]);
    const V2_WEIGHT = new Map(V2_ITEMS), V2_POSITION = new Map(V2_ITEMS.map((item, index) => [item[0], index]));
    const V2_CRITICAL = /^NF-NCSC-CC-(?:PM|SV|NS)-01-Q\d+$/;
    const SHORTFALL = Object.freeze({ no: 100, unknown: 85, partial: 50 });
    const KIND_GROUP = Object.freeze({ implementation: 0, assessment: 0, applicability: 1, evidence: 2 });
    // The plan holds the answer's credit band, not the exact option, so on its own a "Sometimes"
    // or a part-credit login method ranks as Partly here. #1551: when the host gives the Results
    // ranking for the plan's own submission (item ids, best first), gaps follow it exactly.
    function gapOrder(actions, ranking) {
        if (!actions.length || !actions.every(action => V2_WEIGHT.has(action.itemId))) return null;
        const group = action => own(KIND_GROUP, action.rationale.kind) ? KIND_GROUP[action.rationale.kind] : 3;
        const rank = new Map((Array.isArray(ranking) ? ranking : []).map((itemId, index) => [itemId, index]));
        const place = action => group(action) === 0 && rank.has(action.itemId) ? rank.get(action.itemId) : rank.size;
        const size = action => group(action) === 0 && own(SHORTFALL, action.rationale.response)
            ? V2_WEIGHT.get(action.itemId) * SHORTFALL[action.rationale.response] : 0;
        return actions.slice().sort((a, b) => group(a) - group(b) || place(a) - place(b) || size(b) - size(a) ||
            V2_WEIGHT.get(b.itemId) - V2_WEIGHT.get(a.itemId) ||
            Number(V2_CRITICAL.test(b.itemId)) - Number(V2_CRITICAL.test(a.itemId)) ||
            V2_POSITION.get(a.itemId) - V2_POSITION.get(b.itemId));
    }
    const GAP_ORDER_NOTICE = 'Gaps come first, biggest first, then answers to confirm and records to keep.';
    // People read times in New Zealand time. Due and review dates are calendar
    // days, shown as written without moving them between time zones.
    function nzDateTime(value) {
        try {
            return new Intl.DateTimeFormat('en-NZ', { timeZone: 'Pacific/Auckland', day: 'numeric', month: 'short', year: 'numeric',
                hour: 'numeric', minute: '2-digit' }).format(new Date(value));
        } catch (_) { return value.slice(0, 10) + ' ' + value.slice(11, 16) + ' UTC'; }
    }
    function calendarDay(value) {
        if (value === null || value === undefined) return 'Not set';
        try {
            return new Intl.DateTimeFormat('en-NZ', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' })
                .format(new Date(value + 'T00:00:00.000Z'));
        } catch (_) { return value; }
    }
    function invalid() { throw new Error('improvement_view_unavailable'); }
    function fields(value, names) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
        const keys = Object.keys(value);
        if (keys.length !== names.length || keys.some(key => !names.includes(key))) invalid();
    }
    function text(value, maximum) {
        if (typeof value !== 'string' || !value.trim() || value.length > (maximum || 1000)) invalid();
    }
    function number(value, maximum) {
        if (!Number.isSafeInteger(value) || value < 0 || Object.is(value, -0) || value > maximum) invalid();
    }
    function instant(value) {
        text(value, 24);
        if (!/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) invalid();
        date(value.slice(0, 10));
        if (Number(value.slice(11, 13)) > 23 || Number(value.slice(14, 16)) > 59 || Number(value.slice(17, 19)) > 59) invalid();
    }
    function date(value) {
        if (value === null) return;
        text(value, 10); if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) invalid();
        const year = Number(value.slice(0, 4)), month = Number(value.slice(5, 7)), day = Number(value.slice(8, 10));
        const days = [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
        if (month < 1 || month > 12 || day < 1 || day > days[month - 1]) invalid();
    }
    function subject(value) {
        if (value !== null && (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value))) invalid();
    }
    // Mirrors the server's owner label rule: one NFKC line of 1-80 characters,
    // no email address and never a reserved owner filter word.
    function normaliseOwnerLabel(value) {
        if (typeof value !== 'string') invalid();
        const result = value.normalize('NFKC')
            .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]+/g, ' ')
            .replace(/\s+/g, ' ').trim();
        if (!result || result.length > 80 || result.includes('@') || ['all', 'unassigned'].includes(result.toLowerCase())) invalid();
        return result;
    }
    function ownerLabel(value) { if (normaliseOwnerLabel(value) !== value) invalid(); }
    const labelled = value => own(value, 'ownerLabel');
    const assigned = action => action.ownerSubjectKey !== null || labelled(action);
    function label(map, key, actual) { if (!own(map, key) || actual !== map[key]) invalid(); }
    function nextStep(action) {
        if (action.status === 'completed') return 'Review the completion note and action history. If your answers have changed, submit a new assessment in Cyber Security. ' +
            'Then use Change over time on Overview to compare saved results. Completing this action does not change your saved score.';
        if (action.status === 'blocked') return 'Review the block reason and agree how to move forward.';
        if (!assigned(action)) return 'Agree an owner and due date before starting this action.';
        if (action.status === 'in_progress') return 'Review progress with the action owner against the due date.';
        return 'Confirm the owner and due date, then review the suggested work.';
    }

    // Snapshot own data properties before rendering. Accessors, cycles, custom
    // prototypes, sparse arrays and oversized input fail before any disclosure.
    function snapshot(input) {
        const active = new Set(); let nodes = 0, units = 0;
        function visit(value, depth) {
            if (++nodes > 400000 || depth > 20) invalid();
            if (value === null || typeof value === 'boolean') return value;
            if (typeof value === 'number') { if (!Number.isFinite(value)) invalid(); return value; }
            if (typeof value === 'string') { units += value.length; if (units > 8388608) invalid(); return value; }
            if (!value || typeof value !== 'object' || active.has(value)) invalid();
            const proto = Object.getPrototypeOf(value);
            if (proto !== Object.prototype && proto !== null && proto !== Array.prototype) invalid();
            active.add(value);
            const keys = Reflect.ownKeys(value), array = Array.isArray(value), result = array ? [] : Object.create(null);
            if (array && (value.length > 4096 || keys.length !== value.length + 1)) invalid();
            for (const key of keys) {
                if (array && key === 'length') continue;
                if (typeof key !== 'string' || array && !/^(0|[1-9][0-9]*)$/.test(key)) invalid();
                const descriptor = Object.getOwnPropertyDescriptor(value, key);
                if (!descriptor || !descriptor.enumerable || !own(descriptor, 'value')) invalid();
                Object.defineProperty(result, key, { value: visit(descriptor.value, depth + 1), enumerable: true });
            }
            active.delete(value); return result;
        }
        const result = visit(input, 0), json = JSON.stringify(result);
        let bytes = 0;
        for (const character of json) {
            const point = character.codePointAt(0); bytes += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
            if (bytes > 8388608) invalid();
        }
        return result;
    }
    function reviewFields(value, at) {
        if (!own(value || {}, 'nextReviewDate')) return [];
        if (value.nextReviewDate === null) invalid();
        date(value.nextReviewDate);
        if (value.nextReviewDate < at.slice(0, 10)) invalid();
        return ['nextReviewDate'];
    }
    function count(value) {
        fields(value, ['total', 'unassigned', 'overdue', 'byStatus']);
        number(value.total, 4096); number(value.unassigned, value.total); number(value.overdue, value.total);
        fields(value.byStatus, Object.keys(statuses));
        Object.values(value.byStatus).forEach(item => number(item, value.total));
        if (Object.values(value.byStatus).reduce((sum, item) => sum + item, 0) !== value.total) invalid();
    }
    function validate(input) {
        const value = snapshot(input);
        fields(value, ['schemaVersion', 'scope', 'planRevision', 'updatedAt', 'asOf', 'dueDateBasis', 'source', 'priority',
            'order', 'filters', 'counts', 'actions', 'presentationVersion', 'notices']);
        if (value.schemaVersion !== 1 || value.presentationVersion !== 1 || value.dueDateBasis !== 'UTC_calendar_day' ||
            value.order !== 'due_date_then_action_id') invalid();
        fields(value.scope, ['tenantId', 'organisationId', 'planId']); Object.values(value.scope).forEach(item => text(item, 120));
        number(value.planRevision, 1024); instant(value.updatedAt); instant(value.asOf);
        fields(value.source, ['assessmentId', 'assessmentRevision', 'scoreAsOf', 'evaluationOutputSha256']);
        text(value.source.assessmentId, 180); text(value.source.assessmentRevision, 80); instant(value.source.scoreAsOf);
        if (!/^[A-Za-z0-9][A-Za-z0-9._:+-]{0,79}$/.test(value.source.assessmentRevision) || value.source.assessmentRevision.toLowerCase() === 'latest') invalid();
        if (typeof value.source.evaluationOutputSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(value.source.evaluationOutputSha256)) invalid();
        fields(value.priority, ['status', 'reason']);
        if (value.priority.status !== 'not_calculated' || value.priority.reason !== 'priority_adapter_required') invalid();
        fields(value.notices, Object.keys(notices)); Object.keys(notices).forEach(key => { if (value.notices[key] !== notices[key]) invalid(); });
        fields(value.filters, ['status', 'owner', 'overdueOnly']);
        if (value.filters.status !== 'all' && !own(statuses, value.filters.status) || typeof value.filters.overdueOnly !== 'boolean') invalid();
        if (!['all', 'unassigned'].includes(value.filters.owner)) {
            try { subject(value.filters.owner); } catch (_) { ownerLabel(value.filters.owner); }
        }
        fields(value.counts, ['all', 'visible']); count(value.counts.all); count(value.counts.visible);
        if (!Array.isArray(value.actions) || value.actions.length > 4096 || value.counts.visible.total !== value.actions.length ||
            value.counts.all.total < value.counts.visible.total) invalid();
        const ids = new Set(), revisions = new Set(); let historyCount = 0;
        value.actions.forEach(action => {
            fields(action, ['actionId', 'itemId', 'controlId', 'domainId', 'status', 'ownerSubjectKey', ...(labelled(action) ? ['ownerLabel'] : []),
                'ownerEligibility', 'dueDate', 'isOverdue', 'blockedReason', 'rationale', 'completion', 'evidence', 'history', 'labels']);
            ['actionId', 'itemId', 'controlId', 'domainId'].forEach(key => text(action[key], 180));
            if (ids.has(action.actionId)) invalid(); ids.add(action.actionId);
            subject(action.ownerSubjectKey); date(action.dueDate);
            if (labelled(action)) { ownerLabel(action.ownerLabel); if (action.ownerSubjectKey !== null || action.dueDate === null) invalid(); }
            if (action.ownerEligibility !== 'not_checked' || typeof action.isOverdue !== 'boolean') invalid();
            if (action.blockedReason !== null) text(action.blockedReason);
            fields(action.rationale, ['kind', 'response', 'responseOrigin', 'suggestedAction']); text(action.rationale.suggestedAction);
            fields(action.labels, ['status', 'kind', 'response', 'responseOrigin', 'evidenceState', 'owner']);
            label(statuses, action.status, action.labels.status); label(kinds, action.rationale.kind, action.labels.kind);
            label(responses, action.rationale.response, action.labels.response); label(origins, action.rationale.responseOrigin, action.labels.responseOrigin);
            if (action.labels.owner !== (!assigned(action) ? 'Unassigned' : 'Assigned (eligibility not checked)')) invalid();
            if (action.completion !== null) {
                const reviewed = own(action.completion, 'lastReviewedAt');
                fields(action.completion, ['at', 'note', ...reviewFields(action.completion, action.completion.at), ...(reviewed ? ['lastReviewedAt', 'lastReviewNote'] : [])]);
                instant(action.completion.at); text(action.completion.note);
                if (reviewed) {
                    instant(action.completion.lastReviewedAt); text(action.completion.lastReviewNote);
                    if (!own(action.completion, 'nextReviewDate') || action.completion.lastReviewedAt < action.completion.at) invalid();
                }
            }
            if ((action.status === 'completed') !== (action.completion !== null) || (action.status === 'blocked') !== (action.blockedReason !== null)) invalid();
            fields(action.evidence, ['assessmentState', 'completionReference', 'completionVerification', 'durableLinkStatus', 'downloadAllowed', 'scoreEffect']);
            label(evidenceStates, action.evidence.assessmentState, action.labels.evidenceState);
            if (action.evidence.completionReference !== null) text(action.evidence.completionReference, 180);
            if (action.evidence.completionVerification !== (action.completion === null ? 'not_recorded' : 'not_verified') ||
                action.evidence.durableLinkStatus !== 'not_established' || action.evidence.downloadAllowed !== false || action.evidence.scoreEffect !== 'none') invalid();
            if (!Array.isArray(action.history) || (historyCount += action.history.length) > 1024) invalid();
            let previous = 0;
            action.history.forEach(event => {
                fields(event, ['revision', 'at', 'type', 'details', 'label']);
                number(event.revision, value.planRevision); instant(event.at);
                if (reviewedEvent(event)) { if (event.label !== 'Reviewed') invalid(); } else label(events, event.type, event.label);
                if (event.revision <= previous || revisions.has(event.revision)) invalid(); previous = event.revision; revisions.add(event.revision);
                if (event.type === 'assign') {
                    if (labelled(event.details)) { fields(event.details, ['ownerLabel', 'dueDate']); ownerLabel(event.details.ownerLabel); }
                    else { fields(event.details, ['ownerSubjectKey', 'dueDate']); subject(event.details.ownerSubjectKey); }
                    date(event.details.dueDate);
                }
                else if (event.type === 'block' || event.type === 'reopen') { fields(event.details, ['reason']); text(event.details.reason); }
                else if (event.type === 'complete') {
                    fields(event.details, ['note', 'evidenceReference', 'evidenceVerification', 'durableLinkStatus', ...reviewFields(event.details, event.at),
                        ...(reviewedEvent(event) ? ['review'] : [])]); text(event.details.note);
                    if (reviewedEvent(event) && (event.details.review !== 'confirmed' || !own(event.details, 'nextReviewDate'))) invalid();
                    if (event.details.evidenceReference !== null) text(event.details.evidenceReference, 180);
                    if (event.details.evidenceVerification !== 'not_verified' || event.details.durableLinkStatus !== 'not_established') invalid();
                } else fields(event.details, []);
            });
        });
        return value;
    }

    // Plain names for people. Codes stay in each action's identifiers.
    const plainKinds = { implementation: 'Gap to fix', assessment: 'Answer to check', applicability: 'Answer to check', evidence: 'Evidence to add' };
    // Scoring v2 splits some controls into two questions, which share one control
    // title; name what the second question covers so plan actions differ (#441).
    const SECOND_QUESTION_FOCUS = Object.freeze({ 'NF-NCSC-MCSS-MF-01-Q2': 'method', 'NF-NCSC-MCSS-DR-01-Q2': 'restore tests' });
    function secondQuestionFocus(itemId) {
        const match = typeof itemId === 'string' && /-Q([2-9])$/.exec(itemId);
        if (!match) return '';
        return ': ' + (own(SECOND_QUESTION_FOCUS, itemId) ? SECOND_QUESTION_FOCUS[itemId] : 'question ' + match[1]);
    }
    function controlName(action, titles) {
        const retainedTitle = titles && typeof titles === 'object' && own(titles, action.controlId) && typeof titles[action.controlId] === 'string' &&
            titles[action.controlId].trim() && titles[action.controlId].length <= 200 ? titles[action.controlId].trim() : '';
        const title = retainedTitle.replace(/^No Fries Critical Control extension\s*[—–·:-]\s*/i, '').trim() || 'Control to review';
        const itemTitle = titles && own(titles, action.itemId) && typeof titles[action.itemId] === 'string' &&
            titles[action.itemId].length <= 200 && titles[action.itemId].trim();
        return itemTitle || title + secondQuestionFocus(action.itemId);
    }
    function actionTitle(action, titles) {
        return controlName(action, titles) + ' · ' + (own(plainKinds, action.rationale.kind) ? plainKinds[action.rationale.kind] : action.labels.kind);
    }
    // A gap's concrete follow-up for its topic, as the results show it (F1-R10).
    // The retained rationale stays the record; this is display wording only.
    function directStep(step) {
        return step.replace(/^Ask your (?:email or )?IT provider to ([a-z])/, (_, initial) => initial.toUpperCase());
    }
    function actionWork(action, followUps) {
        const followUp = action.rationale.kind === 'implementation' && followUps && typeof followUps === 'object' &&
            own(followUps, action.itemId) && typeof followUps[action.itemId] === 'string' &&
            followUps[action.itemId].trim() && followUps[action.itemId].length <= 1000 ? followUps[action.itemId] : null;
        return directStep(followUp || action.rationale.suggestedAction);
    }
    function ownerText(action, currentOwner) {
        if (labelled(action)) return action.ownerLabel + ' (named owner)';
        if (!assigned(action)) return 'Unassigned';
        // Without the signed-in person, say plainly that someone is assigned;
        // the raw owner reference stays in the closed Action identifiers.
        if (typeof currentOwner !== 'string') return 'Assigned to someone in your organisation';
        return action.ownerSubjectKey === currentOwner ? 'You' : 'Someone else in your organisation';
    }
    function planWorkList(actions, proofLabels) {
        const gaps = actions.filter(action => action.rationale.kind === 'implementation').length;
        const checks = actions.filter(action => ['assessment', 'applicability'].includes(action.rationale.kind)).length;
        const evidence = actions.filter(action => action.rationale.kind === 'evidence').length;
        const parts = [[gaps, 'gap to fix', 'gaps to fix'], [checks, 'answer to check', 'answers to check'],
            [evidence, ...proofLabels]]
            .filter(part => part[0] > 0).map(part => part[0] + ' ' + (part[0] === 1 ? part[1] : part[2]));
        return parts.length > 1 ? parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1] : parts.join('');
    }
    function gapHandoffSummary(actions) {
        return 'Your plan includes ' + planWorkList(actions, ['proof job', 'proof jobs']) + '. Start with this one.';
    }

    // A trusted host supplies a current authorised presentation. This component
    // grants no access, reads no clock and performs no requests or commands.
    function mount(root, presentation, options) {
        const titles = options && options.controlTitles, currentOwner = options && options.currentOwner;
        const followUps = options && options.itemFollowUps;
        if (!root || !root.ownerDocument || typeof root.replaceChildren !== 'function') throw new Error('improvement_view_root_required');
        if (mounted.has(root)) mounted.get(root).destroy();
        const doc = root.ownerDocument, actionCards = new Map(), updateButtons = new Map(), cardOrder = [];
        const consultant = Boolean(doc.body && doc.body.dataset && doc.body.dataset.dashboardAccountType === 'consultant');
        const controller = Object.freeze({ destroy() {
            actionCards.clear(); updateButtons.clear(); cardOrder.length = 0;
            if (mounted.get(root) === controller) { root.replaceChildren(); mounted.delete(root); }
        }, actionsInCardOrder() {
            return cardOrder.slice();
        }, updateActions(ids, locked, selected) {
            if (mounted.get(root) !== controller) return;
            const permitted = new Set(ids);
            for (const [id, button] of updateButtons) {
                button.hidden = !permitted.has(id); button.disabled = locked || button.hidden;
                button.setAttribute('aria-expanded', String(id === selected));
            }
        }, showEditor(actionId, editor) {
            const row = actionCards.get(actionId);
            if (mounted.get(root) !== controller || !row) return false;
            if (editor.parentElement !== row) { editor.remove(); row.append(editor); row.parentElement.open = true; }
            return true;
        }, focusAction(actionId, buttonFirst) {
            if (mounted.get(root) !== controller || typeof actionId !== 'string') return false;
            const card = actionCards.get(actionId);
            if (!card) return false;
            card.parentElement.open = true;
            const button = updateButtons.get(actionId);
            (buttonFirst && button && !button.hidden && !button.disabled ? button : card).focus(); return true;
        } });
        mounted.set(root, controller);
        function node(tag, className, value) {
            const element = doc.createElement(tag); if (className) element.className = className;
            if (value !== undefined) element.textContent = value; return element;
        }
        function fact(list, title, value) { list.append(node('dt', 'dashboard-muted', title), node('dd', 'ncsc-preserve-text', value)); }
        function record(title, values) {
            const section = node('section', 'dashboard-panel'); section.append(node('h3', '', title));
            const list = node('dl'); values.forEach(pair => fact(list, pair[0], pair[1])); section.append(list); return section;
        }
        function disclosure(title) { const details = node('details', 'dashboard-panel'); details.append(node('summary', '', title)); return details; }
        // A headed part of one disclosure. Plans read better with one drop-down per action than four.
        function part(title, className) { const section = node('section', 'improvement-detail-part' + (className ? ' ' + className : '')); section.append(node('h4', '', title)); return section; }
        // Progress by status, drawn from the counts shown as text beside it; the bar is decorative.
        function progress(counts) {
            const wrap = node('section', 'improvement-progress'); wrap.setAttribute('aria-label', 'Plan progress');
            const total = counts.total, done = counts.byStatus.completed;
            wrap.append(node('p', 'improvement-progress-headline', total ? done + ' of ' + total + (total === 1 ? ' action' : ' actions') + ' done' : 'No actions yet'));
            const bar = node('span', 'improvement-progress-bar'); bar.setAttribute('aria-hidden', 'true');
            const legend = node('ul', 'improvement-progress-legend');
            ['completed', 'in_progress', 'blocked', 'open'].forEach(status => {
                const value = counts.byStatus[status];
                if (total && value) { const segment = node('span', 'improvement-progress-' + status); segment.style.width = (value / total * 100) + '%'; bar.append(segment); }
                const item = node('li', 'improvement-progress-' + status); item.append(node('strong', '', String(value)), node('span', '', statuses[status].toLowerCase())); legend.append(item);
            });
            if (counts.overdue) { const item = node('li', 'improvement-progress-overdue'); item.append(node('strong', '', String(counts.overdue)), node('span', '', 'overdue')); legend.append(item); }
            if (counts.unassigned) { const item = node('li', 'improvement-progress-unassigned'); item.append(node('strong', '', String(counts.unassigned)), node('span', '', 'without an owner')); legend.append(item); }
            // A short, always-visible reminder that marking actions done does not change the score.
            wrap.append(bar, legend, node('p', 'improvement-progress-note', 'Marking actions done does not change your score.')); return wrap;
        }
        if (presentation === loadingState) {
            const loading = node('p', 'dashboard-status-panel', 'Loading improvement actions…');
            loading.setAttribute('role', 'status');
            root.replaceChildren(loading); return controller;
        }
        try {
            const model = validate(presentation), panel = node('section', 'dashboard-panel');
            panel.setAttribute('aria-label', 'Improvement action plan');
            panel.append(node('h2', '', 'Improvement action plan'));
            panel.append(node('p', 'dashboard-muted', 'From the assessment submitted ' + nzDateTime(model.source.scoreAsOf) +
                ' · Plan last updated ' + nzDateTime(model.updatedAt) + ' (NZ time)'));
            const unfiltered = model.filters.status === 'all' && model.filters.owner === 'all' && model.filters.overdueOnly === false;
            if (unfiltered && model.counts.all.total) panel.append(progress(model.counts.all));
            // The progress strip already counts a whole plan, so this line shows only when a filter hides some actions.
            if (model.counts.visible.total !== model.counts.all.total || !model.counts.all.total) panel.append(node('p', '', 'Showing ' + model.counts.visible.total + ' of ' + model.counts.all.total + ' actions. ' +
                'Visible overdue: ' + model.counts.visible.overdue + ' · Unassigned: ' + model.counts.visible.unassigned + '.'));
            const guidance = options && options.updateButton ?
                'Open a group to see its actions. Choose Update to make changes, or Details and history to review the record.' :
                'Read-only plan. Review each action’s next step, owner and due date. ' +
                    'Open Action history for earlier updates. Changes cannot be made in this view.';
            // Only the whole, unfiltered plan is reordered: a filtered view of an accepted (v1) plan
            // can hold only items that v2 also has, so it could pass for a v2 plan (#656 review).
            const whole = model.filters.status === 'all' && model.filters.owner === 'all' && model.filters.overdueOnly === false &&
                model.counts.all.total === model.actions.length;
            const ordered = whole ? gapOrder(model.actions, options && options.gapRanking) : null;
            const about = disclosure('About this plan');
            about.append(node('p', '', 'Self-reported progress: completing actions does not verify controls or change your score.'),
                node('p', '', guidance),
                node('p', '', ordered ? GAP_ORDER_NOTICE : model.notices.priority + ' ' + model.notices.order),
                node('p', '', model.notices.evidence + ' ' + model.notices.owner));
            panel.append(about);
            const sourceDetails = part('Technical details for support');
            sourceDetails.append(record('Retained source', [
                ['Plan ID', model.scope.planId], ['Plan revision', String(model.planRevision)], ['Plan last updated (UTC)', model.updatedAt],
                ['As of (UTC)', model.asOf], ['Assessment ID', model.source.assessmentId],
                ['Assessment revision', String(model.source.assessmentRevision)], ['Assessment scored at (UTC)', model.source.scoreAsOf],
                ['Evaluation output SHA-256', model.source.evaluationOutputSha256]
            ])); about.append(sourceDetails);
            const countDetails = part('Counts and filters');
            const counts = node('dl');
            ['visible', 'all'].forEach(key => {
                const values = model.counts[key], prefix = key === 'visible' ? 'Visible' : 'All';
                fact(counts, prefix + ' actions', String(values.total)); fact(counts, prefix + ' unassigned', String(values.unassigned));
                fact(counts, prefix + ' overdue', String(values.overdue));
                Object.keys(statuses).forEach(status => fact(counts, prefix + ' ' + statuses[status].toLowerCase(), String(values.byStatus[status])));
            });
            countDetails.append(counts);
            const filters = node('p', 'dashboard-muted', 'Filters: status ' + (model.filters.status === 'all' ? 'All' : statuses[model.filters.status]) +
                '; owner ' + model.filters.owner + '; overdue only ' + (model.filters.overdueOnly ? 'Yes' : 'No') + '.');
            countDetails.append(filters); about.append(countDetails);
            // Use only this already validated selection, never a second plan read.
            // Global revisions provide save order even when timestamps are equal.
            if (model.actions.some(action => action.history.length)) {
                const updates = model.actions.flatMap(action => action.history.map(event => ({ action, event })))
                    .sort((left, right) => right.event.revision - left.event.revision);
                const recent = node('section', 'dashboard-panel');
                recent.setAttribute('aria-label', 'Latest saved action updates');
                recent.append(node('h3', '', 'Latest saved action updates'));
                recent.append(node('p', 'dashboard-muted', 'Updates for the actions shown. Open Action history below for the full record.'));
                recent.append(node('p', 'dashboard-muted', 'Latest ' + Math.min(5, updates.length) + ' of ' + updates.length +
                    ' saved updates for the actions shown. Newest first.'));
                const list = node('ol');
                updates.slice(0, 5).forEach(({ action, event }) => {
                    const entry = node('li');
                    const work = Array.from(actionWork(action, followUps));
                    entry.append(node('strong', 'ncsc-preserve-text', (reviewedEvent(event) ? 'Review recorded' : event.type === 'complete' ? 'Workflow completed' : event.label) +
                        ' · ' + work.slice(0, 100).join('') + (work.length > 100 ? '…' : '')));
                    entry.append(node('div', 'dashboard-muted', actionTitle(action, titles) +
                        ' · ' + nzDateTime(event.at)));
                    if (event.type === 'assign') entry.append(node('div', '', 'Assignment updated · Due date: ' + calendarDay(event.details.dueDate)));
                    const note = event.type === 'complete' ? event.details.note :
                        event.type === 'block' || event.type === 'reopen' ? event.details.reason : null;
                    if (note !== null) {
                        const characters = Array.from(note), preview = characters.slice(0, 160).join('') + (characters.length > 160 ? '…' : '');
                        entry.append(node('div', 'ncsc-preserve-text', (reviewedEvent(event) ? 'Review note' : event.type === 'complete' ? 'Completion note' : 'Reason') +
                            (characters.length > 160 ? ' (preview)' : '') + ': ' + preview));
                    }
                    list.append(entry);
                });
                recent.append(list);
                panel.append(recent);
            }
            if (!model.actions.length) panel.append(node('p', 'dashboard-muted', model.counts.all.total ?
                'No actions match these filters. Review the selection under About this plan, in Counts and filters, to see what is included.' :
                'No retained improvement actions. Check that this is the assessment version you intended to review.'));
            // #1551: a v2 Results list counts "I don't know" as a gap, so in a v2-ordered plan those
            // answers sit with the gaps, in the same order, and keep "Answer to check" in their title.
            const groupTitles = { implementation: 'Gaps to fix', assessment: ordered ? 'Gaps to fix' : 'Answers to check',
                applicability: 'Answers to check', evidence: 'Proof to add' };
            const selectedGap = model.actions.find(action => action.actionId === options?.selectedGapId);
            const titlesInOrder = ['Gaps to fix', 'Answers to check', 'Proof to add', 'Done'];
            if (selectedGap) titlesInOrder.unshift('Selected action');
            const groups = new Map(titlesInOrder.map(title => {
                const group = disclosure(title); group.className = 'improvement-action-group';
                group.open = title === (selectedGap ? 'Selected action' : 'Gaps to fix'); return [title, { group, actions: [] }];
            }));
            (ordered || model.actions).forEach(action => {
                const kind = action.rationale.kind;
                const { group, actions } = groups.get(action === selectedGap ? 'Selected action' : action.status === 'completed' ? 'Done' : groupTitles[kind]);
                const card = node('article', 'improvement-action-row improvement-status-' + action.status);
                card.setAttribute('tabindex', '-1'); actionCards.set(action.actionId, card);
                const work = actionWork(action, followUps);
                // Dashboard declutter (Joel, 10 Dec 2026): the group heading already says "Gaps to fix" or
                // "Answers to check", so a card in that group carries only the control name.
                const inKindGroup = action !== selectedGap && action.status !== 'completed' && !(ordered && kind === 'assessment');
                const heading = kind === 'evidence' ? 'Add proof for ' + controlName(action, titles) : inKindGroup ? controlName(action, titles) : actionTitle(action, titles);
                card.append(node('h3', '', heading), node('span', 'dashboard-badge', action.labels.status));
                const extra = disclosure(action.history.length ? 'Details and history (' + action.history.length + (action.history.length === 1 ? ' update)' : ' updates)') : 'Details');
                extra.className = 'improvement-action-more';
                const detailFacts = node('dl');
                // Owner and due date lead, so they can be scanned down the plan;
                // assessment metadata sits in a closed disclosure below.
                const facts = node('dl', 'improvement-action-key');
                [['Owner', ownerText(action, currentOwner)],
                    ['Due date', calendarDay(action.dueDate)]].forEach(pair => fact(facts, pair[0], pair[1]));
                if (action.isOverdue) fact(facts, 'Overdue', 'Yes');
                fact(detailFacts, 'Next step', nextStep(action));
                if (action.blockedReason !== null) fact(detailFacts, 'Block reason', action.blockedReason);
                if (action.completion !== null) {
                    fact(detailFacts, 'Completed', nzDateTime(action.completion.at)); fact(detailFacts, 'Completion note', action.completion.note);
                    fact(detailFacts, 'Next review date', calendarDay(action.completion.nextReviewDate));
                    // The completed work's owner looks after its proof and reviews.
                    // Shown only where recurring reviews are offered (options.reviews).
                    const reviewDue = options?.reviews === true && own(action.completion, 'nextReviewDate') &&
                        action.completion.nextReviewDate <= model.asOf.slice(0, 10);
                    if (reviewDue) fact(detailFacts, 'Review', action.completion.nextReviewDate < model.asOf.slice(0, 10) ? 'Overdue' : 'Due today');
                    if (own(action.completion, 'lastReviewedAt')) {
                        fact(detailFacts, 'Last reviewed', nzDateTime(action.completion.lastReviewedAt)); fact(detailFacts, 'Review note', action.completion.lastReviewNote);
                    }
                    fact(detailFacts, 'Completion meaning', 'Workflow completed; control implementation has not been verified.');
                }
                card.append(facts);
                // #1551: one short Managed IT link on each open action. Public contact page only,
                // so no details gate; a consultant plans with the organisation instead.
                if (action.status !== 'completed' && !consultant) {
                    const fix = node('p', 'improvement-action-fix'), link = node('a', '', 'Want us to fix this?');
                    link.href = '/contact.html?service=managed_it'; link.setAttribute('aria-label', 'Want us to fix this? ' + heading);
                    fix.append(link); card.append(fix);
                }
                if (typeof options?.updateButton === 'function') {
                    const update = options.updateButton(action.actionId, heading, () => mounted.get(root) === controller);
                    updateButtons.set(action.actionId, update); card.append(update);
                }
                const more = part('Assessment details'), moreFacts = node('dl');
                [['Assessment response', action.labels.response],
                    ['Response origin', action.labels.responseOrigin], ['Assessment evidence', action.labels.evidenceState]]
                    .forEach(pair => fact(moreFacts, pair[0], pair[1]));
                if (work !== directStep(action.rationale.suggestedAction)) fact(moreFacts, 'Plan record wording', action.rationale.suggestedAction);
                more.append(node('p', 'ncsc-preserve-text improvement-action-work', work), detailFacts, moreFacts);
                const evidence = part('Supporting evidence'), evidenceFacts = node('dl');
                evidence.append(node('p', 'dashboard-muted', 'The assessment claim and completion reference are self-reported. No supporting document version is linked to this action; its date and version are unknown.'));
                fact(evidenceFacts, 'Assessment evidence claim', action.labels.evidenceState);
                if (action.evidence.completionReference === null) {
                    evidence.append(node('p', '', 'No completion evidence reference is recorded for the current action. Review the assessment claim and Action history for earlier records.'));
                } else {
                    fact(evidenceFacts, 'Completion evidence reference (unverified)', action.evidence.completionReference);
                    fact(evidenceFacts, 'Completion reference recorded', action.completion === null ? 'Unknown' : nzDateTime(action.completion.at));
                    // #1000: the host may show an uploaded file's scan state and download.
                    if (typeof options?.evidenceStatus === 'function') {
                        const status = options.evidenceStatus(action.evidence.completionReference, () => mounted.get(root) === controller);
                        if (status) evidence.append(status);
                    }
                }
                fact(evidenceFacts, 'Verification', action.evidence.completionVerification === 'not_verified' ? 'Not verified' : 'No verification recorded');
                evidence.append(evidenceFacts, node('p', 'dashboard-muted', 'Completing an action does not verify a control or change scores.'));
                if (action.status === 'completed' && action.completion && action.evidence.completionReference &&
                    typeof options?.policyHandoff === 'function') {
                    const slip = options.policyHandoff(action, heading, () => mounted.get(root) === controller);
                    if (slip) evidence.append(slip);
                }
                evidence.append(node('h5', '', 'Assessment source'));
                const assessmentFacts = node('dl');
                [['Assessment submitted', nzDateTime(model.source.scoreAsOf)]]
                    .forEach(pair => fact(assessmentFacts, pair[0], pair[1]));
                evidence.append(assessmentFacts);
                const identifiers = part('Action identifiers'), idFacts = node('dl');
                [['Owner ID', labelled(action) ? 'Named owner without a platform account' : action.ownerSubjectKey === null ? 'Unassigned' : action.ownerSubjectKey],
                    ['Owner eligibility', 'Current eligibility not checked'], ['Action ID', action.actionId],
                    ['Control ID', action.controlId], ['Item ID', action.itemId], ['Domain ID', action.domainId]]
                    .forEach(pair => fact(idFacts, pair[0], pair[1])); identifiers.append(idFacts);
                const history = part('Action history (' + action.history.length + ' events)', 'improvement-action-history');
                if (!action.history.length) history.append(node('p', 'dashboard-muted', 'No updates recorded for this action.'));
                const timeline = node('ol');
                action.history.forEach(event => {
                    const entry = node('li'); entry.append(node('h5', '', event.label + ' · ' + nzDateTime(event.at)));
                    const details = node('dl');
                    if (event.type === 'assign' && labelled(event.details)) { fact(details, 'Owner name', event.details.ownerLabel); fact(details, 'Due date', calendarDay(event.details.dueDate)); }
                    else if (event.type === 'assign') { fact(details, 'Owner', event.details.ownerSubjectKey === null ? 'Unassigned' :
                        typeof currentOwner !== 'string' ? 'Assigned to someone in your organisation' :
                        event.details.ownerSubjectKey === currentOwner ? 'You' : 'Someone else in your organisation'); fact(details, 'Due date', calendarDay(event.details.dueDate)); }
                    if (event.type === 'block' || event.type === 'reopen') fact(details, 'Reason', event.details.reason);
                    if (event.type === 'complete') { fact(details, reviewedEvent(event) ? 'Review note' : 'Completion note', event.details.note); fact(details, 'Evidence reference (unverified)', event.details.evidenceReference === null ? 'Not recorded' : event.details.evidenceReference); fact(details, 'Evidence status', 'Unverified; durable link not established.'); fact(details, 'Next review date', calendarDay(event.details.nextReviewDate)); }
                    entry.append(details); timeline.append(entry);
                });
                // History first: it is what people open this for. Identifiers are for support, so they go last.
                history.append(timeline);
                extra.append(history, evidence, more, identifiers); card.append(extra); group.append(card); actions.push(action);
            });
            groups.forEach(({ group, actions }, title) => {
                if (!actions.length) return;
                if (title !== 'Selected action') group.children[0].textContent += ' (' + actions.length + ')';
                // Jobs follows the final group order, including any selected action pinned first.
                cardOrder.push(...actions);
                panel.append(group);
            });
            root.replaceChildren(panel);
        } catch (_) {
            actionCards.clear(); cardOrder.length = 0;
            const error = node('p', 'dashboard-status-panel', 'Improvement action plan is unavailable. Refresh the page to try again. ' +
                'If the problem continues, email No Fries at hello@nofries.nz.'); error.setAttribute('role', 'status'); root.replaceChildren(error);
        }
        return controller;
    }
    // The trusted host decides when a read is pending and when to replace this
    // status with mount(). This component starts no request or automatic retry.
    function mountLoading(root) { return mount(root, loadingState); }
    return Object.freeze({ mount, mountLoading, validate, normaliseOwnerLabel, gapHandoffSummary, actionTitle, actionWork, nzDateTime, calendarDay, gapOrder });
}));
