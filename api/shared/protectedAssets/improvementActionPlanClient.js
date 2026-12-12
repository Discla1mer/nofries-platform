(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./improvementActionPlanView'), require('node:util').types.isProxy);
    else root.NoFriesImprovementActionPlanClient = factory(root.NoFriesImprovementActionPlanView, function () { return false; });
}(typeof globalThis !== 'undefined' ? globalThis : this, function (view, isProxy) {
    'use strict';

    const mounted = new WeakMap(), PAGE_SIZE = 20;
    let fieldFeedbackSequence = 0;
    const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/, SHA = /^[a-f0-9]{64}$/;
    const SUBJECT = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
    const PROFILE = ['frameworkId', 'frameworkVersion', 'profileId', 'profileVersion', 'catalogueSha256', 'sourceCatalogueSha256'];
    // 'review' is advertised by the editor; it is sent as the complete command
    // with review: 'confirmed' on completed work (recurring evidence review).
    const ACTION_COMMANDS = ['assign', 'start', 'block', 'complete', 'reopen', 'review'];
    // assignNamed is a second way to send the existing assign command.
    const ACTION_BUTTONS = ['assignNamed', 'assign', 'start', 'block', 'complete', 'review', 'reopen'];
    const ACTION_LABELS = { assignNamed: 'Set owner and due date', assign: 'Assign to me', start: 'Start action', block: 'Block action',
        complete: 'Complete action', review: 'Record review', reopen: 'Reopen action' };
    const SAVE_LABELS = { assignNamed: 'Save owner and due date', assign: 'Save assignment', start: 'Save and start', block: 'Record block',
        complete: 'Record completion', review: 'Save review', reopen: 'Reopen action' };
    const OWNER_LABEL_HELP = 'Enter the owner’s name in 1 to 80 characters. Use a name rather than an email address, ' +
        'and not the words “all” or “unassigned”.';
    // #1000 evidence files: offered only when the host says the server accepts uploads.
    const EVIDENCE_TYPES = Object.freeze({ pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
        docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', txt: 'text/plain' });
    const EVIDENCE_MAX_BYTES = 10485760;
    const EVIDENCE_KINDS = Object.freeze([['none', 'No', 'Internal', []], ['personal', 'Yes', 'Confidential', ['personal']],
        ['sensitive', 'Yes, sensitive (health, financial or identity documents)', 'Restricted', ['personal', 'high-risk-personal']]]);
    const EVIDENCE_TYPE_HELP = 'That type of file cannot be attached. Use a PDF, PNG, JPEG, Word (.docx), Excel (.xlsx) or text (.txt) file.';
    const EVIDENCE_SIZE_HELP = 'That file is larger than 10 MB. Make it smaller or attach a different file.';
    // Extension first; a browser-reported type must agree when one is given.
    function evidenceFileType(file) {
        const name = file && typeof file.name === 'string' ? file.name : '';
        const match = /\.([A-Za-z0-9]{1,5})$/.exec(name), ext = match ? match[1].toLowerCase() : '';
        const type = Object.hasOwn(EVIDENCE_TYPES, ext) ? EVIDENCE_TYPES[ext] : null;
        return type && (!file.type || file.type === type) ? type : null;
    }
    function evidenceSize(bytes) {
        return bytes < 1024 ? bytes + ' bytes' : bytes < 1048576 ? Math.ceil(bytes / 1024) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB';
    }
    // Only the current state of the exact referenced file; anything else stays a plain reference.
    function evidenceState(result, reference) {
        const value = result && result.status === 200 ? result.value : null, evidence = value && value.schemaVersion === 1 ? value.evidence : null;
        if (!evidence || evidence.artefactId !== reference || !Array.isArray(evidence.versions) || !evidence.versions.length) return null;
        const last = evidence.versions[evidence.versions.length - 1], state = last && last.quarantine && last.quarantine.state;
        return ['quarantined', 'clean', 'malicious'].includes(state) ? state : null;
    }
    function invalid() { throw new Error('improvement_client_invalid'); }
    function fields(value, names) {
        if (!value || typeof value !== 'object' || Array.isArray(value) || isProxy(value) ||
            ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid();
        const keys = Reflect.ownKeys(value), descriptors = Object.getOwnPropertyDescriptors(value);
        if (keys.length !== names.length || keys.some(key => !names.includes(key) ||
            !Object.hasOwn(descriptors[key], 'value') || !descriptors[key].enumerable)) invalid();
        return value;
    }
    function identifier(value) { if (typeof value !== 'string' || !ID.test(value)) invalid(); return value; }
    function number(value, maximum) {
        if (!Number.isSafeInteger(value) || Object.is(value, -0) || value < 0 || value > maximum) invalid(); return value;
    }
    function text(value, maximum) { if (typeof value !== 'string' || !value.trim() || value.length > maximum) invalid(); return value; }
    function digest(value) { if (typeof value !== 'string' || !SHA.test(value)) invalid(); return value; }
    function unicode(value) {
        for (let index = 0; index < value.length; index++) {
            const unit = value.charCodeAt(index);
            if (unit >= 0xdc00 && unit <= 0xdfff) invalid();
            if (unit >= 0xd800 && unit <= 0xdbff) {
                const next = value.charCodeAt(++index); if (!(next >= 0xdc00 && next <= 0xdfff)) invalid();
            }
        }
    }
    function timestamp(value) {
        if (typeof value !== 'string' || !/^(?!0000)\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ||
            !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) invalid();
    }
    function date(value) { if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) invalid(); timestamp(value + 'T00:00:00.000Z'); }
    function ownerLabel(value) {
        if (!view || typeof view.normaliseOwnerLabel !== 'function') invalid();
        try { return view.normaliseOwnerLabel(value); } catch (_) { return invalid(); }
    }
    const labelled = value => !!value && typeof value === 'object' && Object.hasOwn(value, 'ownerLabel');
    function actionField(name, value) {
        if (name === 'dueDate' || name === 'nextReviewDate') return date(value);
        if (name === 'ownerLabel') return ownerLabel(value);
        if (!['reason', 'note', 'evidenceReference'].includes(name)) invalid();
        text(value, name === 'evidenceReference' ? 180 : 1000); unicode(value);
        if (name === 'evidenceReference') {
            if (value.trim() !== value || /[\u0000-\u001F\u007F]/.test(value) ||
                /^(?:[a-z][a-z0-9+.-]*:\/\/|(?:https?|ftp|file|data|javascript|vbscript):|[\\/]|\.{1,2}[\\/]|[a-z]:[\\/])/i.test(value)) invalid();
        } else if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value)) invalid();
    }
    // The host supplies parsed, bounded JSON. Capture own data before an await;
    // CommonJS also rejects proxies without invoking their traps.
    function copy(input, maximum) {
        const seen = new Set(); let nodes = 0, units = 0;
        function visit(value, depth) {
            if (++nodes > 400000 || depth > 32) invalid();
            if (value === null || typeof value === 'boolean') return value;
            if (typeof value === 'number') { if (!Number.isFinite(value) || Object.is(value, -0)) invalid(); return value; }
            if (typeof value === 'string') { units += value.length; if (units > maximum) invalid(); unicode(value); return value; }
            if (!value || typeof value !== 'object' || isProxy(value) || seen.has(value)) invalid();
            const array = Array.isArray(value), proto = Object.getPrototypeOf(value), keys = Reflect.ownKeys(value);
            if (array ? proto !== Array.prototype || value.length > 4096 || keys.length !== value.length + 1 :
                ![Object.prototype, null].includes(proto)) invalid();
            seen.add(value); const result = array ? [] : {};
            for (const key of keys) {
                if (array && key === 'length') continue;
                if (typeof key !== 'string' || array && !/^(0|[1-9][0-9]*)$/.test(key)) invalid();
                const descriptor = Object.getOwnPropertyDescriptor(value, key);
                if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) invalid();
                Object.defineProperty(result, key, { value: visit(descriptor.value, depth + 1), enumerable: true });
            }
            seen.delete(value); return Object.freeze(result);
        }
        const value = visit(input, 0), encoded = JSON.stringify(value); let bytes = 0;
        for (const character of encoded) { const point = character.codePointAt(0); bytes += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4; }
        if (bytes > maximum) invalid(); return value;
    }
    function source(input) {
        if (input === undefined || input === null) return null;
        const value = fields(copy(input, 4096), ['assessmentId', 'revision', 'revisionSha256', 'profileRef', 'outputSha256']);
        identifier(value.assessmentId); number(value.revision, 128); digest(value.revisionSha256); digest(value.outputSha256);
        fields(value.profileRef, PROFILE);
        PROFILE.forEach(key => key.endsWith('Sha256') ? digest(value.profileRef[key]) : text(value.profileRef[key], 200));
        return value;
    }
    // The host's latest submitted assessment, offered when no plan exists yet.
    // It carries no output digest; the server still binds the exact revision.
    function latestSource(input) {
        if (input === undefined || input === null) return null;
        const value = fields(copy(input, 4096), ['assessmentId', 'revision', 'revisionSha256', 'profileRef', 'submittedAt']);
        identifier(value.assessmentId); number(value.revision, 128); digest(value.revisionSha256); timestamp(value.submittedAt);
        fields(value.profileRef, PROFILE);
        PROFILE.forEach(key => key.endsWith('Sha256') ? digest(value.profileRef[key]) : text(value.profileRef[key], 200));
        return value;
    }
    const NZ_ZONE = 'Pacific/Auckland';
    function nzDateTime(value) {
        try {
            return new Intl.DateTimeFormat('en-NZ', { timeZone: NZ_ZONE, day: 'numeric', month: 'short', year: 'numeric',
                hour: 'numeric', minute: '2-digit' }).format(new Date(value));
        } catch (_) { return value.slice(0, 10); }
    }
    function nzTime(value) {
        try { return new Intl.DateTimeFormat('en-NZ', { timeZone: NZ_ZONE, hour: 'numeric', minute: '2-digit' }).format(new Date(value)); }
        catch (_) { return value.slice(11, 16) + ' UTC'; }
    }
    function actionTarget(input) {
        if (input === undefined || input === null) return null;
        const value = fields(copy(input, 4096), ['planId', 'actionId', 'planRevision']);
        identifier(value.planId); identifier(value.actionId); number(value.planRevision, 1024);
        return value;
    }
    function command(input) {
        const value = fields(copy(input, 16384), ['planId', 'type', 'operationId', 'expectedRevision', 'actionId', 'payload']);
        identifier(value.planId); identifier(value.operationId);
        if (value.type === 'generate') {
            if (value.expectedRevision !== null || value.actionId !== null) invalid();
            fields(value.payload, ['assessmentId', 'assessmentRevision', 'assessmentRevisionSha256']);
            identifier(value.payload.assessmentId); number(value.payload.assessmentRevision, 128); digest(value.payload.assessmentRevisionSha256);
        } else {
            number(value.expectedRevision, 1023); identifier(value.actionId);
            if (value.type === 'assign' && labelled(value.payload)) {
                fields(value.payload, ['ownerLabel', 'dueDate']);
                if (ownerLabel(value.payload.ownerLabel) !== value.payload.ownerLabel) invalid(); actionField('dueDate', value.payload.dueDate);
            } else if (value.type === 'assign') {
                fields(value.payload, ['ownerSubjectKey', 'dueDate']);
                if (typeof value.payload.ownerSubjectKey !== 'string' || !SUBJECT.test(value.payload.ownerSubjectKey)) invalid(); actionField('dueDate', value.payload.dueDate);
            } else if (value.type === 'start') fields(value.payload, []);
            else if (['block', 'reopen'].includes(value.type)) {
                actionField('reason', fields(value.payload, ['reason']).reason);
            }
            else if (value.type === 'complete') {
                const review = Object.hasOwn(value.payload || {}, 'review');
                fields(value.payload, ['note', 'evidenceReference', ...(review || Object.hasOwn(value.payload || {}, 'nextReviewDate') ? ['nextReviewDate'] : []),
                    ...(review ? ['review'] : [])]);
                if (review && value.payload.review !== 'confirmed') invalid();
                actionField('note', value.payload.note); actionField('evidenceReference', value.payload.evidenceReference);
                if (Object.hasOwn(value.payload, 'nextReviewDate')) actionField('nextReviewDate', value.payload.nextReviewDate);
            } else invalid();
        }
        return value;
    }

    // Optional host catalogue titles (control ID → plain title). Bounded text only.
    function titlesOption(input, maximum) {
        if (input === undefined || input === null) return null;
        const value = copy(input, 65536);
        if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 500) invalid();
        Object.keys(value).forEach(key => { identifier(key); text(value[key], maximum || 200); });
        return value;
    }
    function editorContext(input, displayed) {
        const value = fields(copy(input, 1048576), ['schemaVersion', 'scope', 'planRevision', 'asOf', 'canWrite', 'ownerChoices', 'actions']);
        if (value.schemaVersion !== 1 || typeof value.canWrite !== 'boolean' || !Array.isArray(value.ownerChoices) || value.ownerChoices.length > 1 ||
            !Array.isArray(value.actions) || value.actions.length !== displayed.actions.length) invalid();
        fields(value.scope, ['tenantId', 'organisationId', 'planId']);
        if (value.scope.tenantId !== displayed.scope.tenantId || value.scope.organisationId !== displayed.scope.organisationId) invalid();
        if (value.scope.planId !== displayed.scope.planId || value.planRevision !== displayed.planRevision) invalid();
        number(value.planRevision, 1024); timestamp(value.asOf); if (value.asOf < displayed.asOf) invalid();
        value.ownerChoices.forEach(choice => {
            fields(choice, ['subjectKey', 'label']);
            if (typeof choice.subjectKey !== 'string' || !SUBJECT.test(choice.subjectKey) || choice.label !== 'Assign to me') invalid();
        });
        if (!value.canWrite && value.ownerChoices.length) invalid();
        const remaining = new Set(displayed.actions.map(action => action.actionId));
        value.actions.forEach(action => {
            fields(action, ['actionId', 'commands']); identifier(action.actionId);
            if (!remaining.delete(action.actionId) || !Array.isArray(action.commands) || action.commands.length > ACTION_COMMANDS.length ||
                new Set(action.commands).size !== action.commands.length || action.commands.some(type => !ACTION_COMMANDS.includes(type)) ||
                (!value.canWrite || value.planRevision === 1024) && action.commands.length) invalid();
        });
        if (remaining.size) invalid(); return value;
    }

    // Only the saved plan created by the assessment handoff can supply board commitments.
    // Re-read current editor options before offering a link to the named assignment form.
    async function readBoardPlan(request, organisationId, selection) {
        const selected = source(selection);
        const planId = 'overview-plan-' + selected.revisionSha256;
        const result = await request('/api/dashboard/improvement/view?planId=' + planId);
        if (result.status === 404) return null;
        if (result.status !== 200) invalid();
        const plan = view.validate(result.value);
        if (plan.scope.organisationId !== organisationId || plan.scope.planId !== planId ||
            plan.source.assessmentId !== selected.assessmentId || plan.source.assessmentRevision !== 'rev-' + selected.revision ||
            plan.source.evaluationOutputSha256 !== selected.outputSha256) invalid();
        const options = await request('/api/dashboard/improvement/editor?planId=' + planId);
        if (options.status !== 200) invalid();
        const editor = editorContext(options.value, plan);
        const assignable = new Set(editor.actions.filter(row => row.commands.includes('assign')).map(row => row.actionId));
        return plan.actions.map(action => ({
            itemId: action.itemId, controlId: action.controlId, kind: action.rationale.kind, status: action.status,
            owner: action.ownerLabel || (action.ownerSubjectKey ? 'Assigned in Improvement Plan' : null), dueDate: action.dueDate,
            editTarget: assignable.has(action.actionId) ? { planId, planRevision: plan.planRevision, actionId: action.actionId } : null
        }));
    }
    // #1084: the Evidence page reads the plan made from the latest submitted
    // assessment (the host's latestSubmitted record). Null when there is none yet.
    async function readPlanView(request, organisationId, latest) {
        const selected = latestSource(latest);
        if (selected === null) return null;
        const planId = 'overview-plan-' + selected.revisionSha256;
        const result = await request('/api/dashboard/improvement/view?planId=' + planId);
        if (result.status === 404) return null;
        if (result.status !== 200) invalid();
        const plan = view.validate(result.value);
        if (plan.scope.organisationId !== organisationId || plan.scope.planId !== planId ||
            plan.source.assessmentId !== selected.assessmentId || plan.source.assessmentRevision !== 'rev-' + selected.revision) invalid();
        return plan;
    }
    // For current Board Reports and Evidence only. The authenticated history starts at
    // the live head. The scoped plan index supplies tenant identity and avoids one
    // plan request per amendment. Historical report downloads never use this read.
    async function readApplicableActions(request, organisationId, sources, history, readAssessment) {
        const latest = latestSource(sources[0]);
        if (!latest) return null;
        const boundAssessment = async function (ref) {
            const detail = await readAssessment(ref.assessmentId);
            if (detail.status !== 'submitted' || detail.assessmentId !== ref.assessmentId ||
                detail.revision !== ref.revision || detail.revisionSha256 !== ref.revisionSha256 ||
                detail.submission.submittedAt !== ref.submittedAt ||
                detail.submission.evaluation.provenance.organisationId !== organisationId ||
                !PROFILE.every(key => detail.profileRef[key] === ref.profileRef[key])) invalid();
            return detail;
        };
        const boundPlan = async function (ref, detail, tenantId) {
            const plan = await readPlanView(request, organisationId, ref);
            if (!plan || plan.scope.tenantId !== tenantId || plan.source.scoreAsOf !== ref.submittedAt ||
                plan.source.evaluationOutputSha256 !== detail.submission.evaluation.outputSha256) invalid();
            return plan;
        };
        const byId = new Map(sources.map(row => [row.assessmentId, row]));
        const planIds = new Set();
        let after = null, tenantId;
        do {
            const response = await request('/api/dashboard/improvement/plans?limit=' + PAGE_SIZE +
                (after ? '&afterPlanId=' + encodeURIComponent(after) : ''));
            if (response.status !== 200) invalid();
            const page = response.value;
            if (page.schemaVersion !== 1 || page.scope?.organisationId !== organisationId ||
                !Array.isArray(page.plans) || page.plans.length > PAGE_SIZE) invalid();
            tenantId ??= identifier(page.scope.tenantId);
            if (page.scope.tenantId !== tenantId) invalid();
            for (const row of page.plans) {
                const id = identifier(row.planId);
                if (after !== null && id <= after) invalid();
                planIds.add(id);
                after = id;
            }
            if (planIds.has('overview-plan-' + latest.revisionSha256)) {
                const plan = await boundPlan(latest, await boundAssessment(latest), tenantId);
                return plan.actions;
            }
            if (page.nextAfterPlanId === null) break;
            if (page.plans.length !== PAGE_SIZE || page.nextAfterPlanId !== after || planIds.size >= 10000) invalid();
        } while (true);
        if (!history || !planIds.size) return null;
        let cursor = latest.assessmentId, first = true;
        const visited = new Set([cursor]), changed = new Set();
        do {
            const page = await history(first ? null : cursor);
            first = false;
            if (!page.changes.length && page.more) invalid();
            for (const change of page.changes) {
                if (change.assessmentId !== cursor || visited.has(change.supersedesAssessmentId)) invalid();
                if (change.scopeChanged === true) return null;
                if (change.scopeChanged !== false) invalid();
                cursor = change.supersedesAssessmentId;
                visited.add(cursor);
                const prior = byId.get(cursor);
                if (!prior) invalid();
                if (!PROFILE.every(key => prior.profileRef[key] === latest.profileRef[key])) return null;
                for (const answer of change.answers) changed.add(answer.itemId);
                if (!planIds.has('overview-plan-' + prior.revisionSha256)) continue;
                const current = await boundAssessment(latest), original = await boundAssessment(prior);
                if (original.scopePopulation.description !== current.scopePopulation.description) invalid();
                const plan = await boundPlan(prior, original, tenantId);
                const atoms = new Map(current.submission.evaluation.atoms.map(atom => [atom.itemId, atom]));
                return plan.actions.filter(action => {
                    const atom = atoms.get(action.itemId);
                    return !changed.has(action.itemId) && atom && atom.domainId === action.domainId &&
                        atom.controlId === action.controlId && atom.response === action.rationale.response &&
                        atom.responseOrigin === action.rationale.responseOrigin && atom.evidenceState === action.evidence.assessmentState;
                });
            }
            if (!page.more) return null;
        } while (visited.size <= byId.size);
        invalid();
    }
    function mount(root, options) {
        if (!root || !root.ownerDocument || typeof root.replaceChildren !== 'function' || !options ||
            typeof options.request !== 'function' || typeof options.isCurrent !== 'function' || typeof options.newId !== 'function' ||
            !view || typeof view.mount !== 'function' || typeof view.mountLoading !== 'function' ||
            options.onAccepted !== undefined && typeof options.onAccepted !== 'function') invalid();
        const organisationId = identifier(options.organisationId), initialSource = source(options.sourceAssessment);
        let target = actionTarget(options.initialTarget);
        let ownerFormTarget = options.openOwnerForm === true ? target : null;
        const gapTarget = initialSource ? ownerFormTarget : null;
        const request = options.request, isCurrent = options.isCurrent, newId = options.newId, doc = root.ownerDocument;
        const evidenceUploads = options.evidenceUploads === true && typeof options.uploadEvidence === 'function' &&
            typeof options.readEvidence === 'function' && typeof options.downloadEvidence === 'function';
        // Reported only after a response has passed this client's validation.
        // A display hint for the host ("Information as at"); it grants nothing.
        const accepted = () => { if (options.onAccepted) { try { options.onAccepted(); } catch (_) { /* Display only. */ } } };
        let controlTitles = null;
        try { controlTitles = titlesOption(options.controlTitles); } catch (_) { controlTitles = null; /* Codes remain the fallback names. */ }
        let itemFollowUps = null;
        try { itemFollowUps = titlesOption(options.itemFollowUps, 1000); } catch (_) { itemFollowUps = null; /* The retained wording remains. */ }
        // Scoring v2 (#399): when the host can tell each plan's profile, it
        // supplies that plan's titles and follow-ups. Without it, or when it
        // gives none, the host's general wording above is used.
        const planWording = typeof options.planWording === 'function' ? options.planWording : null;
        const baseTitles = controlTitles, baseFollowUps = itemFollowUps;
        async function useWording(source) {
            let wording = null;
            try {
                if (source && typeof source.assessmentId === 'string') wording = await planWording(source.assessmentId);
            } catch (_) { wording = null; }
            let titles = baseTitles, followUps = baseFollowUps, ranking = null;
            if (wording) {
                try { titles = titlesOption(wording.controlTitles); } catch (_) { titles = null; }
                try { followUps = titlesOption(wording.itemFollowUps, 1000); } catch (_) { followUps = null; }
                // #1551: the Results gap order, used only for the submission this plan came from.
                const order = wording.gapRanking;
                if (order && source && order.outputSha256 === source.evaluationOutputSha256 && Array.isArray(order.itemIds) &&
                    order.itemIds.length <= 4096 && order.itemIds.every(id => typeof id === 'string' && id.length <= 180)) ranking = order.itemIds.slice();
            }
            return { titles, followUps, ranking };
        }
        const actionWork = action => typeof view.actionWork === 'function' ? view.actionWork(action, itemFollowUps) : action.rationale.suggestedAction;
        let currentOwner = null, gapRanking = null;
        const actionName = action => typeof view.actionTitle === 'function' ? view.actionTitle(action, controlTitles) : action.controlId + ' · ' + action.labels.kind;
        const showingGap = () => gapTarget !== null && target === gapTarget && selected === gapTarget.planId;
        const viewOptions = () => ({ policyHandoff, selectedGapId: showingGap() ? gapTarget.actionId : null, updateButton(id, name, isMounted) {
            const item = button('Update', () => {
                if (!isMounted() || busy || pending || draft || !editor?.canWrite ||
                    !editor.actions.some(action => action.actionId === id && action.commands.length)) return;
                target = null; selectedAction = selectedAction === id ? null : id; render();
                if (selectedAction) editorHeading.focus();
            }, true);
            item.setAttribute('aria-label', 'Update: ' + name); item.hidden = true; return item;
        }, ...(controlTitles ? { controlTitles } : {}), ...(gapRanking ? { gapRanking } : {}),
            ...(itemFollowUps ? { itemFollowUps } : {}), ...(currentOwner ? { currentOwner } : {}),
            ...(evidenceUploads ? { evidenceStatus } : {}), ...(reviewsOffered() ? { reviews: true } : {}) });
        const reviewsOffered = () => !!editor && editor.actions.some(row => row.commands.includes('review'));
        // #1620: the plan stores a reference, not the policy or its approvals.
        // Only offer this for policy work or a written reference that names a policy.
        function policyHandoff(action, heading, isMounted) {
            const reference = action.evidence.completionReference;
            if (/^ev-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(reference)) return null;
            if (!['GV.PO-01', 'GV.PO-02', 'C5.2', 'A.5.1'].includes(action.controlId) &&
                !/\bpolic(?:y|ies)\b/i.test(reference + ' ' + heading)) return null;
            const box = node('details'), form = node('div'), notice = node('p');
            form.className = 'dashboard-profile-form';
            notice.setAttribute('role', 'status');
            box.append(node('summary', 'Policy handoff'),
                node('p', 'Check the owner and review date from the plan. Add the current version and where staff can find it. These changes are for this printout only.'),
                node('p', 'Only add approval or staff acknowledgement if you have a record for this version. Leave anything you cannot confirm blank.'), form);
            const entries = [];
            function field(title, limit, initial = '', type = 'text') {
                const label = node('label', title), input = node('input');
                label.className = 'dashboard-field';
                input.type = type;
                input.autocomplete = 'off';
                input.maxLength = limit;
                input.value = initial;
                input.placeholder = 'Unknown';
                label.append(input);
                form.append(label);
                entries.push({ title, input });
                return input;
            }
            field('Policy owner', 80, action.ownerLabel || '');
            const version = field('Current version', 60);
            field('Where staff find it', 180);
            field('Next review date', 10, action.completion.nextReviewDate || '', 'date');
            const approval = field('Approval record', 120);
            const acknowledgement = field('Staff acknowledgement record', 120);
            version.addEventListener('input', () => {
                if (!approval.value && !acknowledgement.value) return;
                approval.value = acknowledgement.value = '';
                notice.textContent = 'Version changed. Check the approval and staff acknowledgement records again.';
            });
            form.append(button('Print policy handoff', () => {
                if (!isMounted()) return;
                notice.textContent = '';
                const sheet = doc.defaultView.open('about:blank', '_blank');
                if (!sheet) { notice.textContent = 'Allow the print window to open, then try again.'; return; }
                sheet.opener = null;
                const page = sheet.document;
                page.title = 'Policy handoff';
                page.documentElement.lang = 'en-NZ';
                const slip = page.createElement('main');
                slip.style.overflowWrap = 'anywhere';
                slip.style.maxWidth = '40rem';
                slip.style.margin = 'auto';
                function line(tag, text) {
                    const item = page.createElement(tag);
                    item.textContent = text;
                    slip.append(item);
                    return item;
                }
                line('h1', page.title);
                line('p', 'Plan reference (unverified)').style.marginBottom = '0';
                line('strong', reference);
                for (const { title, input } of entries) {
                    const value = input.value.trim();
                    const label = line('p', title);
                    label.style.borderTop = '1px solid';
                    label.style.paddingTop = '0.5rem';
                    label.style.marginBottom = '0.25rem';
                    line('strong', !value ? 'Unknown' : input.type === 'date' ? day(value) : value);
                }
                line('p', 'Check these details against the policy records. Completing a plan action does not confirm approval or staff acknowledgement.');
                page.body.replaceChildren(slip);
                sheet.addEventListener('afterprint', () => sheet.close(), { once: true });
                sheet.print();
            }), notice);
            return box;
        }
        // Status of an uploaded file named by a completion reference. A failed or
        // denied read leaves the reference shown as plain text, as before.
        function evidenceStatus(reference, isMounted) {
            const holder = node('p'); holder.className = 'improvement-evidence-status'; holder.hidden = true;
            (async function () {
                let result = null;
                try { result = await options.readEvidence(reference); } catch (_) { return; }
                if (!isMounted() || !active()) return;
                const state = evidenceState(result, reference);
                if (state === 'quarantined') holder.textContent = 'Attached file: being checked for malware. Refresh later to download it.';
                else if (state === 'malicious') holder.textContent = 'Attached file: blocked. Our malware scan flagged this file, so it cannot be downloaded.';
                else if (state === 'clean') {
                    holder.textContent = 'Attached file: checked, no malware found. ';
                    const note = node('span');
                    const download = button('Download file', async function () {
                        download.disabled = true; note.textContent = '';
                        let saved = false;
                        try { saved = await options.downloadEvidence(reference) === true; } catch (_) { saved = false; }
                        if (!isMounted() || !active()) return;
                        download.disabled = false; if (!saved) note.textContent = ' The file could not be downloaded. Try again shortly.';
                    });
                    holder.append(download, note);
                } else return;
                holder.hidden = false;
            }());
            return holder;
        }
        const readLatest = !initialSource && typeof options.latestSource === 'function' ? options.latestSource : null;
        let latest = null, pageAsOf = null;
        const day = value => typeof view.calendarDay === 'function' ? view.calendarDay(value) : value || 'Not set';
        const when = value => typeof view.nzDateTime === 'function' ? view.nzDateTime(value) : value;
        // Plain plan names, learned from each plan's validated view. Plans not
        // yet opened are numbered by their place in the list.
        const planNames = new Map();
        const sourcePlanId = initialSource ? identifier('overview-plan-' + initialSource.revisionSha256) : null;
        if (mounted.has(root)) mounted.get(root).destroy();
        let alive = true, denied = false, serial = 0, busy = false, scope = null, rows = [], next = null;
        let selected = null, selectedRevision = null, generatedPlanId = null, pending = null, rendered = null, message = '', controller;
        let model = null, editor = null, selectedAction = null, draft = null, draftForm = null, staleDraft = false;
        const content = doc.createElement('div'); content.className = 'improvement-plan-content';
        // Joel, 10 Dec 2026: no arrow drop-downs. The action groups get a row of buttons above them
        // and one group shows at a time. The view stays inert, so the client adds the buttons.
        const groupTabs = [];
        function addGroupTabs() {
            groupTabs.length = 0;
            const groups = Array.from(content.querySelectorAll('details')).filter(el => el.classList.contains('improvement-action-group'));
            if (groups.length < 2) return;
            const row = doc.createElement('div'); row.className = 'panel-tabs';
            row.setAttribute('aria-label', 'Action groups');
            if (!groups.some(group => group.open)) groups[0].open = true;
            for (const group of groups) {
                group.classList.add('panel-tab-body');
                const tab = doc.createElement('button'); tab.type = 'button';
                tab.textContent = group.children[0].textContent;
                tab.addEventListener('click', function () { for (const other of groups) other.open = other === group; syncGroupTabs(); });
                group.addEventListener('toggle', function () {
                    if (group.open) for (const other of groups) if (other !== group) other.open = false;
                    syncGroupTabs();
                });
                groupTabs.push({ tab, group }); row.append(tab);
            }
            syncGroupTabs();
            groups[0].parentElement.insertBefore(row, groups[0]);
        }
        function syncGroupTabs() { for (const { tab, group } of groupTabs) tab.setAttribute('aria-pressed', String(group.open)); }
        // #878: the selected plan's assessment may have a later submitted one.
        // Checked after the plan shows, so it never slows the plan down.
        const readNewest = typeof options.latestSource === 'function' ? options.latestSource : null;
        // Keep the live region mounted while the newer-assessment check is pending.
        const newerStatus = doc.createElement('div');
        newerStatus.setAttribute('role', 'status');
        const newerNotice = doc.createElement('section'); newerNotice.className = 'dashboard-panel improvement-plan-newer';
        newerNotice.setAttribute('aria-label', 'Newer assessment available'); newerNotice.hidden = true;
        newerStatus.append(newerNotice);
        let newerCheck = 0;
        function hideNewer() { newerCheck++; newerNotice.hidden = true; newerNotice.replaceChildren(); }
        async function checkNewer(planId, planSource) {
            hideNewer();
            const check = newerCheck;
            if (!readNewest || !planSource || typeof planSource.scoreAsOf !== 'string') return;
            let newest = null;
            try { newest = latestSource(await readNewest()); } catch (_) { return; /* Saying nothing is safe; the plan names its own date. */ }
            if (check !== newerCheck || !active() || selected !== planId || !newest ||
                newest.assessmentId === planSource.assessmentId || !(Date.parse(newest.submittedAt) > Date.parse(planSource.scoreAsOf))) return;
            const newerPlanId = identifier('overview-plan-' + newest.revisionSha256);
            newerNotice.append(node('h2', 'A newer check exists'),
                node('p', 'This plan is from your check on ' + nzDateTime(planSource.scoreAsOf) + '. Your latest check is from ' +
                    nzDateTime(newest.submittedAt) + '. Gaps you have fixed since can still show here as open.'));
            if (rows.some(row => row.planId === newerPlanId)) {
                newerNotice.append(button('Open the plan for the newer assessment', () => select(newerPlanId)));
            } else if (!initialSource) {
                newerNotice.append(button('Create improvement plan from newer assessment', () => { latest = newest; return generate(); }),
                    node('p', 'The new plan lists the gaps from your latest check. This plan stays as it is, and its owners and due dates are not copied.'));
            } else {
                newerNotice.append(node('p', 'To plan from it, open Overview, choose the newer assessment and select Plan improvements for this assessment.'));
            }
            newerNotice.hidden = false;
        }
        function active() {
            if (!alive || mounted.get(root) !== controller) return false;
            let current = false; try { current = isCurrent() === true; } catch (_) { /* No authority is inferred. */ }
            if (!current) { destroy(); return false; } return !denied;
        }
        function node(tag, value) { const item = doc.createElement(tag); if (value !== undefined) item.textContent = value; return item; }
        function button(label, action, disabled, secondary) {
            const item = node('button', label); item.type = 'button'; item.className = 'dashboard-button' + (secondary ? ' dashboard-button-secondary' : ''); item.disabled = !!disabled;
            item.addEventListener('click', function () { if (active() && !item.disabled) action(); }); return item;
        }
        const emptyListMessage = 'No saved improvement plans are available for this organisation.';
        const toolbar = node('section'), status = node('p'), picker = node('select');
        toolbar.className = 'picture-toolbar'; toolbar.setAttribute('aria-label', 'Improvement plan controls');
        status.setAttribute('role', 'status'); status.setAttribute('tabindex', '-1'); picker.setAttribute('aria-label', 'Saved improvement plans');
        picker.addEventListener('change', function () { if (active() && !picker.disabled && picker.value) select(picker.value); });
        const refreshControl = button('Refresh improvement plan', refresh, false, true), moreControl = button('More saved plans', function () { readPage(next, true); });
        const EXISTING_NOTE = 'A plan already exists for this assessment, so it is shown below.', CREATED_NOTE = 'Your plan has been created and is shown below.';
        const existingNote = node('p', EXISTING_NOTE); existingNote.hidden = true;
        // True once this view's own create button was used, so the note confirms the new plan instead of calling it existing.
        let createdHere = false;
        // True while the empty state shows a known answer (a latest assessment, or none yet).
        let noPlanYet = false;
        const createControl = initialSource ? button('Create improvement plan for this assessment', generate) : null;
        const retryControl = button('Try saving again', retry);
        toolbar.append(picker, refreshControl, moreControl);
        const risks = button('Saved risks', openRisks, false, true);
        if (options.savedRisks) toolbar.append(risks);
        function openRisks() {
            if (!model || !editor || busy || pending || draft || !options.savedRisks) return;
            const snap = model, dialog = node('dialog'), body = node('div'), notice = node('p');
            const current = () => active() && snap === model && dialog.open && dialog.isConnected && !busy && !pending && !draft;
            let saving = false, links = false, guides = [], more = false;
            dialog.className = 'ncsc-leave-dialog saved-risks';
            dialog.setAttribute('aria-label', 'Saved risks');
            notice.setAttribute('role', 'status');
            dialog.addEventListener('close', () => dialog.remove());
            dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
            dialog.append(node('h3', 'Saved risks · ' + options.savedRisks.organisation),
                button('Close', () => { if (!saving) dialog.close(); }, false, true), notice, body);
            content.append(dialog);
            dialog.showModal();
            const call = async input => {
                if (!current()) invalid();
                const result = await request('/api/dashboard/improvement/risks', input);
                if (!current()) invalid();
                if (result.status !== 200) throw result;
                return result.value;
            };
            function decision(row) {
                return node('p', day(row.reviewedOn) + ' · Reviewed by ' + row.reviewer + ' · Owner: ' + row.owner +
                    '\nLikelihood: ' + (row.likelihood || 'Not assessed') + ' · Impact: ' + (row.impact || 'Not assessed') +
                    '\nTreatment: ' + row.treatment + '\nReason: ' + row.reason + '\nNext review: ' + day(row.nextReview));
            }
            async function show(history = null, cursor = null) {
                body.replaceChildren(); notice.textContent = 'Loading…'; dialog.scrollTop = 0;
                try {
                    const page = await call(history ? { action: 'history', riskId: history.riskId, before: cursor }
                        : { action: 'list', after: cursor, links });
                    if (!current()) return;
                    notice.textContent = history ? 'Review history · ' + history.description :
                        'Manual decisions only. Saving a review leaves the action and assessment unchanged.';
                    if (history || cursor) body.append(button('Back to risks', () => show(), false, true));
                    if (!history) {
                        if (editor.canWrite && snap.actions.length) body.append(button('Add risk', () => edit()));
                        if (!links) body.append(button('Show obligation links', async () => {
                            body.replaceChildren(); notice.textContent = 'Checking saved obligations…';
                            try {
                                const data = await options.savedRisks.links();
                                if (!current()) return;
                                guides = data.guides; more = data.more; links = true;
                                show();
                            } catch {
                                if (!current()) return;
                                notice.textContent = 'Obligation links are unavailable. You can still work with risks.';
                                body.append(button('Back to risks', () => show()));
                            }
                        }, false, true));
                    }
                    if (!page.items.length) body.append(node('p', 'No saved entries.'));
                    for (const row of page.items) {
                        const part = node('section');
                        part.append(node('h4', history ? 'Review ' + row.revision : row.description), decision(row));
                        if (!history) {
                            if (row.parentId) part.append(node('p', 'Parent risk: ' + row.parent));
                            if (row.obligation) {
                                const ref = row.obligation;
                                const match = guides.find(g => g.ref.requirementId === ref.requirementId &&
                                    g.ref.id === ref.id && g.ref.version === ref.version);
                                part.append(node('p', 'Obligation: ' + (match?.title ||
                                    ref.id + ' · Edition ' + ref.version + ' · ' + ref.requirementId.slice(0, 8))));
                            }
                            const { planId, planRevision, actionId } = row;
                            const source = planId === snap.scope.planId && snap.actions.find(a => a.actionId === actionId);
                            part.append(button('View action' + (source ? ' · ' + actionName(source) : '') + ' · Linked at revision ' + planRevision,
                                () => { dialog.close(); openTarget({ planId, planRevision, actionId }); }, false, true));
                            part.append(button('Review history', () => show(row), false, true));
                            if (editor.canWrite) {
                                part.append(button('Add review', () => edit(row)));
                                if (snap.actions.length) part.append(button('Add child risk', () => edit(null, row), false, true));
                            }
                        }
                        body.append(part);
                    }
                    if (page.next !== null) body.append(button(history ? 'Older reviews' : 'More risks', () => show(history, page.next)));
                } catch {
                    if (!current()) return;
                    links = false;
                    notice.textContent = 'Could not load the records. Check access and try again.';
                    body.replaceChildren(button('Reload risks', () => show()));
                }
            }
            function edit(prior = null, parent = null) {
                const form = node('form'), inputs = {};
                form.className = 'improvement-action-form'; form.autocomplete = 'off';
                body.replaceChildren(form); dialog.scrollTop = 0;
                notice.textContent = prior ? 'New review · ' + prior.description : parent ? 'Child of ' + parent.description : 'New risk';
                function field(key, name, max, value = '', optional = false) {
                    const label = node('label', name), input = inputs[key] = node('input');
                    input.type = max ? 'text' : 'date'; if (max) input.maxLength = max;
                    input.required = !optional; input.value = value;
                    label.append(input); form.append(label);
                    return input;
                }
                function choose(title, labels) {
                    const label = node('label', title), select = node('select');
                    for (const text of labels) select.append(node('option', text));
                    label.append(select); form.append(label);
                    return select;
                }
                let action, guide;
                if (!prior) {
                    field('description', 'What could go wrong?', 240);
                    action = choose('Plan action', snap.actions.map(a => a.itemId + ' · ' + actionName(a) + ' · ' + actionWork(a)));
                    if (links) {
                        guide = choose('Obligation (optional)', ['No link', ...guides.map(g => g.title)]);
                        form.append(node('p', 'Choices come from the monthly queue.' + (more ? ' Only the first page is shown.' : '')));
                    }
                }
                const owner = field('owner', 'Owner', 80, prior ? prior.owner : snap.actions[0].ownerLabel || '');
                if (action) action.onchange = () => { owner.value = snap.actions[action.selectedIndex].ownerLabel || ''; };
                field('likelihood', 'Likelihood (optional)', 80, '', true);
                field('impact', 'Impact (optional)', 80, '', true);
                field('treatment', 'Treatment decision', 240); field('reason', 'Reason', 240);
                field('reviewer', 'Reviewed by', 80); field('reviewedOn', 'Reviewed on'); field('nextReview', 'Next review');
                const submit = node('button', prior ? 'Save review' : 'Save risk');
                submit.className = 'dashboard-button'; submit.type = 'submit';
                const feedback = node('p'); feedback.setAttribute('role', 'alert');
                form.append(node('p', 'Use names or roles. Leave unknown assessments blank. Saved entries stay in the history.'),
                    feedback, submit, button('Cancel', () => { if (!saving) show(); }, false, true));
                form.onsubmit = async event => {
                    event.preventDefault();
                    if (saving || !current() || submit.disabled) return;
                    saving = submit.disabled = true;
                    try {
                        const values = Object.fromEntries(Object.entries(inputs).map(([key, field]) => [key, field.value.trim() || null]));
                        const record = prior ? { action: 'review', riskId: prior.riskId, expectedRevision: prior.revision }
                            : { action: 'create', riskId: newId(), parentId: parent?.riskId || null, planId: snap.scope.planId,
                                planRevision: snap.planRevision, actionId: snap.actions[action.selectedIndex].actionId,
                                obligation: guide?.selectedIndex ? guides[guide.selectedIndex - 1].ref : null };
                        const saved = await call({ ...record, ...values, operationId: newId() });
                        if (saved.riskId !== record.riskId || saved.revision !== (prior ? prior.revision + 1 : 1)) invalid();
                        if (current()) show();
                    } catch (error) {
                        if (!current()) return;
                        if (error?.status === 400) {
                            feedback.textContent = 'Check names, dates and required fields. Use names without email addresses.';
                            submit.disabled = false;
                        } else feedback.textContent = 'Save unconfirmed. Close and reload the plan to check the history before trying again.';
                    } finally { saving = false; }
                };
            }
            show();
        }

        if (initialSource) {
            const selectedSource = node('p', 'This plan covers all gaps, answers to check and proof jobs from your selected assessment.');
            selectedSource.className = 'ncsc-preserve-text'; toolbar.append(selectedSource, createControl, existingNote);
        }
        toolbar.append(retryControl);
        const editorPanel = node('section'), editorHeading = node('h3', 'Update an improvement action'), actionSummary = node('p'), actionState = node('p');
        const actionControls = node('div'), editorMessage = node('p');
        editorPanel.className = 'dashboard-panel'; editorPanel.setAttribute('aria-label', 'Update an improvement action'); editorPanel.hidden = true;
        editorHeading.setAttribute('tabindex', '-1'); actionSummary.className = 'ncsc-preserve-text';
        actionControls.className = 'picture-toolbar'; editorMessage.setAttribute('role', 'status');
        editorPanel.append(editorHeading, actionSummary, actionState, actionControls, editorMessage);
        const actionButtons = Object.fromEntries(ACTION_BUTTONS.map(type => {
            const control = button(ACTION_LABELS[type], function () { openDraft(type); }); control.hidden = true; control.disabled = true;
            actionControls.append(control); return [type, control];
        }));
        let focusAfterRead = null;
        function clearView() {
            hideNewer(); noPlanYet = false;
            if (rendered) rendered.destroy(); rendered = null; model = null; editor = null; content.replaceChildren();
        }
        function selectedDetail() { return model && model.actions.find(action => action.actionId === selectedAction); }
        function selectedAuthority() { return editor && editor.actions.find(action => action.actionId === selectedAction); }
        function inControls(element) {
            for (let item = element; item; item = item.parentElement) if (item === toolbar || item === editorPanel) return true;
            return false;
        }
        function renderEditor() {
            const permitted = editor && editor.canWrite === true;
            rendered?.updateActions?.(permitted ? editor.actions.filter(a => a.commands.length).map(a => a.actionId) : [],
                busy || !!pending || !!draft, selectedAction);
            const visible = !denied && selectedAction && (draft || permitted && selectedAuthority()?.commands.length);
            editorPanel.hidden = !visible;
            if (!visible) { editorPanel.remove(); return; }
            if (!rendered?.showEditor(selectedAction, editorPanel) && draft && !root.contains(editorPanel)) root.append(editorPanel);
            const detail = selectedDetail(), authority = selectedAuthority();
            actionSummary.textContent = draft ? draft.name + ': ' + draft.work : detail ? actionName(detail) + ': ' + actionWork(detail) : '';
            const assigningGap = showingGap() && draft?.named && draft.actionId === gapTarget.actionId;
            editorHeading.hidden = !!assigningGap;
            actionSummary.hidden = assigningGap || !draft && !permitted;
            actionState.textContent = detail ? 'Status: ' + detail.labels.status + '. Owner: ' + (labelled(detail) ? detail.ownerLabel :
                detail.ownerSubjectKey === null ? 'Unassigned' : typeof currentOwner !== 'string' ? 'someone in your organisation' :
                detail.ownerSubjectKey === currentOwner ? 'You' : 'someone else in your organisation') + '. Due date: ' + day(detail.dueDate) + '.' : '';
            actionState.hidden = !!draft || !permitted || !detail;
            actionControls.hidden = !!draft;
            ACTION_BUTTONS.forEach(type => {
                const control = actionButtons[type], command = type === 'assignNamed' ? 'assign' : type;
                control.hidden = !!draft || !permitted || !authority || !authority.commands.includes(command) ||
                    type === 'assign' && editor.ownerChoices.length !== 1;
                control.disabled = busy || !!pending;
            });
            editorMessage.textContent = staleDraft ? 'Plan changed; cancel these changes and refresh.' : !editor && busy ?
                'Checking what you can change…' : !editor ?
                'Action updates are unavailable. Refresh the saved plan to check current access and revision.' : '';
            if (draftForm) {
                const locked = busy || !!pending || staleDraft || !editor;
                Object.values(draftForm.inputs).forEach(input => { input.disabled = locked; });
                draftForm.extra.controls.forEach(control => { control.disabled = locked || draftForm.extra.uploading; });
                draftForm.save.disabled = locked || draftForm.extra.uploading; draftForm.cancel.disabled = busy || !!pending;
            }
        }
        function openDraft(choice) {
            if (!active() || busy || pending || draft || !editor || !editor.canWrite || !model) return false;
            const detail = selectedDetail(), authority = selectedAuthority(), named = choice === 'assignNamed', type = named ? 'assign' : choice;
            if (!detail || !authority || !authority.commands.includes(type) || choice === 'assign' && editor.ownerChoices.length !== 1) return false;
            draft = { type, named, actionId: detail.actionId, planId: selected, revision: selectedRevision, controlId: detail.controlId, name: actionName(detail),
                work: actionWork(detail), ownerSubjectKey: choice === 'assign' ? editor.ownerChoices[0].subjectKey : null };
            staleDraft = false;
            const form = node('form'); form.setAttribute('aria-label', 'Improvement action update'); form.className = 'ncsc-questionnaire improvement-action-form';
            // Custom messages replace the browser's native bubble, which does not
            // explain a blank field and can block submit without an inline error.
            form.noValidate = true;
            const inputs = {}, feedback = {}, extra = { controls: [], uploading: false };
            function input(name, label, kind, maximum, initial) {
                const container = node('label', label), field = node(kind === 'textarea' ? 'textarea' : 'input');
                if (kind !== 'textarea') field.type = kind;
                field.setAttribute('aria-label', label); field.required = true;
                const error = node('span'); error.className = 'dashboard-status-panel'; error.hidden = true;
                error.setAttribute('id', 'improvement-action-field-feedback-' + ++fieldFeedbackSequence);
                if (maximum) field.maxLength = maximum; field.value = initial || '';
                container.append(field, error); form.append(container); inputs[name] = field; feedback[name] = error;
            }
            form.append(node('h3', named ? draft.name : ACTION_LABELS[choice]));
            if (named) {
                if (showingGap() && detail.actionId === gapTarget.actionId) form.append(node('p', view.gapHandoffSummary(model.actions)));
                form.append(node('p', 'Name the person responsible for this action. They do not need a No Fries account.'));
                input('ownerLabel', 'Owner name', 'text', 80, labelled(detail) ? detail.ownerLabel : '');
                inputs.ownerLabel.autocomplete = 'off'; input('dueDate', 'Due date', 'date', null, detail.dueDate);
            } else if (type === 'assign') { form.append(node('p', 'Assign this action to your current eligible membership.')); input('dueDate', 'Due date', 'date', null, detail.dueDate); }
            else if (type === 'block') input('reason', 'Block reason', 'textarea', 1000);
            else if (type === 'reopen') input('reason', 'Reopen reason', 'textarea', 1000);
            else if (type === 'review') {
                form.append(node('p', 'Check the completed work is still in place and the proof is current. If it needs work, cancel and use Reopen action instead.'));
                input('note', 'Review note', 'textarea', 1000);
                input('evidenceReference', 'Where the proof is kept (required)', 'text', 180, detail.evidence.completionReference || '');
                if (evidenceUploads) attachEvidence(form, inputs.evidenceReference, extra);
                input('nextReviewDate', 'Next review date', 'date'); inputs.nextReviewDate.min = model.asOf.slice(0, 10);
                form.append(node('p', 'A review records who checked the work and when. No Fries does not verify it, and it does not change your score.'));
            }
            else if (type === 'complete') {
                input('note', 'Completion note', 'textarea', 1000); input('evidenceReference', 'Where the proof is kept (required)', 'text', 180);
                if (evidenceUploads) attachEvidence(form, inputs.evidenceReference, extra);
                input('nextReviewDate', 'Next review date (optional)', 'date'); inputs.nextReviewDate.required = false;
                inputs.nextReviewDate.min = model.asOf.slice(0, 10);
                form.append(node('p', 'Choose today or a later date to review the completed work and evidence. This records a date, not a reminder or verification.'));
                form.append(node('p', 'Say where you keep the proof, such as a screenshot, invoice or ticket. Use a short name or number, not a web address or file path. No Fries does not check it, and completing this action does not change your score.'));
            } else form.append(node('p', 'Save to mark this action as in progress.'));
            const save = node('button', SAVE_LABELS[choice]); save.type = 'submit'; save.className = 'dashboard-button';
            const cancel = button('Cancel changes', cancelDraft); form.append(save, cancel);
            form.addEventListener('submit', function (event) { event.preventDefault(); submitDraft(); });
            draftForm = { element: form, inputs, feedback, save, cancel, extra }; editorPanel.append(form); render();
            (Object.values(inputs)[0] || save).focus(); return true;
        }
        // The upload returns an opaque evidence ID that becomes the existing
        // completion reference. Nothing else in the complete command changes.
        function attachEvidence(form, reference, extra) {
            const box = node('fieldset'); box.className = 'improvement-evidence-upload';
            box.append(node('legend', 'Or attach the proof as a file'),
                node('p', 'PDF, PNG, JPEG, Word (.docx), Excel (.xlsx) or text (.txt) files up to 10 MB. Each file is checked for malware before anyone can download it.'));
            const fileLabel = node('label', 'File to attach'), file = node('input');
            file.type = 'file'; file.setAttribute('aria-label', 'File to attach');
            file.accept = Object.keys(EVIDENCE_TYPES).map(ext => '.' + ext).join(','); fileLabel.append(file);
            const question = node('fieldset'), group = 'improvement-evidence-personal-' + ++fieldFeedbackSequence;
            question.append(node('legend', 'Does this file contain personal information?'));
            const choices = EVIDENCE_KINDS.map(([value, label]) => {
                const choice = node('label', label), radio = node('input');
                radio.type = 'radio'; radio.name = group; radio.value = value; radio.setAttribute('aria-label', label);
                choice.prepend(radio); question.append(choice); return radio;
            });
            const status = node('p'); status.setAttribute('role', 'status');
            const attached = node('p'); attached.hidden = true;
            const upload = button('Upload file', uploadFile), remove = button('Remove file', removeFile); remove.hidden = true;
            extra.controls.push(file, ...choices, upload, remove);
            box.append(fileLabel, question, upload, attached, remove, status); form.append(box);
            const say = text => { status.textContent = text; return false; };
            function removeFile() {
                if (!active() || !draftForm || draftForm.extra !== extra || extra.uploading) return;
                reference.value = ''; reference.readOnly = false; reference.parentElement.hidden = false;
                attached.hidden = true; attached.textContent = ''; remove.hidden = true; upload.hidden = false;
                fileLabel.hidden = false; question.hidden = false; say('File removed. Attach another file or say where the proof is kept.');
                reference.focus();
            }
            async function uploadFile() {
                if (!active() || !draftForm || draftForm.extra !== extra || extra.uploading) return false;
                const chosen = file.files && file.files[0];
                if (!chosen) return say('Choose a file to attach first.');
                const type = evidenceFileType(chosen);
                if (!type) return say(EVIDENCE_TYPE_HELP);
                if (!Number.isSafeInteger(chosen.size) || chosen.size <= 0) return say('That file is empty. Choose another file.');
                if (chosen.size > EVIDENCE_MAX_BYTES) return say(EVIDENCE_SIZE_HELP);
                const picked = EVIDENCE_KINDS.find(kind => choices.some(radio => radio.checked && radio.value === kind[0]));
                if (!picked) return say('Say whether the file contains personal information, then upload it again.');
                const query = 'level=' + picked[2] + (picked[3].length ? '&tags=' + encodeURIComponent(picked[3].join(',')) : '');
                extra.uploading = true; say('Uploading ' + chosen.name + '…'); render();
                let result = null;
                try { result = await options.uploadEvidence('/api/dashboard/evidence/upload?' + query, chosen, type); } catch (_) { result = null; }
                extra.uploading = false;
                if (!active() || !draftForm || draftForm.extra !== extra) return false;
                const evidence = result && result.status === 201 && result.value && result.value.schemaVersion === 1 ? result.value.evidence : null;
                let id = null;
                try { if (evidence && typeof evidence.artefactId === 'string') { actionField('evidenceReference', evidence.artefactId); id = evidence.artefactId; } }
                catch (_) { id = null; }
                const code = result && result.value && typeof result.value.code === 'string' ? result.value.code : '';
                if (id) {
                    reference.value = id; reference.readOnly = true; reference.parentElement.hidden = true;
                    attached.textContent = 'Attached: ' + chosen.name + ' (' + evidenceSize(chosen.size) + ').'; attached.hidden = false;
                    remove.hidden = false; upload.hidden = true; fileLabel.hidden = true; question.hidden = true; file.value = '';
                    say('File uploaded. It will be checked for malware before anyone can download it.');
                } else say(result?.status === 413 || code === 'evidence_upload_too_large' ? EVIDENCE_SIZE_HELP :
                    result?.status === 415 || code === 'evidence_upload_type_invalid' ? EVIDENCE_TYPE_HELP :
                        result?.status === 403 ? 'You do not have access to attach files for this organisation. Say where the proof is kept instead.' :
                            'The file could not be uploaded. Try again, or say where the proof is kept instead.');
                render(); return !!id;
            }
        }
        function removeDraft() {
            if (draftForm) draftForm.element.remove(); draftForm = null; draft = null; staleDraft = false;
        }
        function cancelDraft() {
            if (!active() || busy || pending || !draft) return false;
            const wasStale = staleDraft; removeDraft();
            message = wasStale ? 'Changes cancelled. Refresh the saved plan before making another update.' : 'Action changes cancelled. No command was sent.';
            render(); if (editor && editor.canWrite) rendered?.focusAction(selectedAction, true); else refreshControl.focus(); return true;
        }
        function authorisedCommand(value) {
            if (!editor || !editor.canWrite || !model || editor.planRevision !== selectedRevision || value.type === 'generate' ||
                value.planId !== selected || value.expectedRevision !== selectedRevision ||
                !editor.actions.some(row => row.actionId === value.actionId && row.commands.includes(value.type === 'complete' &&
                    Object.hasOwn(value.payload, 'review') ? 'review' : value.type)) ||
                value.type === 'assign' && !labelled(value.payload) &&
                    !editor.ownerChoices.some(choice => choice.subjectKey === value.payload.ownerSubjectKey)) invalid();
        }
        function fieldError(key, text) {
            const input = draftForm.inputs[key], feedback = draftForm.feedback[key];
            message = text; feedback.textContent = text; feedback.hidden = false;
            input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', feedback.getAttribute('id'));
            render(); input.focus();
        }
        function submitDraft() {
            if (!active() || busy || pending || !draft || !draftForm || staleDraft || !editor) return Promise.resolve(false);
            Object.entries(draftForm.inputs).forEach(([key, input]) => {
                input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby');
                draftForm.feedback[key].textContent = ''; draftForm.feedback[key].hidden = true;
            });
            for (const [key, input] of Object.entries(draftForm.inputs)) {
                try {
                    if (key === 'nextReviewDate' && input.value === '' && draft.type !== 'review') continue;
                    actionField(key, input.value);
                    if (key === 'nextReviewDate' && input.value < model.asOf.slice(0, 10)) invalid();
                }
                catch (_) {
                    const evidenceBlank = key === 'evidenceReference' && input.value.trim() === '';
                    fieldError(key, key === 'ownerLabel' ? OWNER_LABEL_HELP : key === 'nextReviewDate' ? (draft.type === 'review' ? 'Choose today or a later date for the next review.' : 'Choose today or a later review date, or leave it empty.') : key === 'dueDate' ? 'Enter a valid due date, then save again.' :
                        evidenceBlank ? 'Enter where the proof is kept, for example ticket IT-204. This is required.' :
                        key === 'evidenceReference' ? 'Use a short reference of up to 180 characters, with no spaces at the start or end. Web addresses and file paths cannot be used.' :
                            'Enter a ' + (key === 'note' ? (draft.type === 'review' ? 'review note' : 'completion note') : draft.type === 'block' ? 'block reason' : 'reopen reason') +
                            ' of up to 1000 characters using plain text, then save again.'); return Promise.resolve(false);
                }
            }
            try {
                const values = Object.fromEntries(Object.entries(draftForm.inputs).map(([key, input]) => [key, input.value]));
                if (values.nextReviewDate === '') delete values.nextReviewDate;
                const payload = draft.named ? { ownerLabel: ownerLabel(values.ownerLabel), dueDate: values.dueDate } :
                    draft.type === 'assign' ? { ownerSubjectKey: draft.ownerSubjectKey, dueDate: values.dueDate } :
                        draft.type === 'review' ? { ...values, review: 'confirmed' } : values;
                const checked = command({ planId: draft.planId, type: draft.type === 'review' ? 'complete' : draft.type, operationId: 'validate-action-details',
                    expectedRevision: draft.revision, actionId: draft.actionId, payload });
                authorisedCommand(checked);
                pending = command({ ...checked, operationId: identifier(newId()) });
            } catch (_) {
                message = 'Complete the required action details, then save again.'; render(); return Promise.resolve(false);
            }
            return submit();
        }
        function render() {
            if (!alive || mounted.get(root) !== controller) return;
            renderJobs(); status.textContent = message;
            // The routine "loaded" line stays for screen readers but is not shown as filler.
            if (message === 'Saved plan and current action options loaded.') status.classList.add('improvement-status-quiet');
            else status.classList.remove('improvement-status-quiet');
            if (message === emptyListMessage && !initialSource && !target) status.prepend(planIllustration());
            if (busy && !focusAfterRead) {
                if (inControls(doc.activeElement)) focusAfterRead = doc.activeElement;
            }
            if (!denied) {
                picker.disabled = busy || !!pending || !!draft;
                const available = rows.slice();
                if (selected !== null && !available.some(row => row.planId === selected)) available.unshift({ planId: selected, planRevision: selectedRevision });
                picker.replaceChildren(node('option', 'Choose a plan')); picker.children[0].value = '';
                available.forEach((row, index) => {
                    const option = node('option', planNames.get(row.planId) || 'Saved plan ' + (index + 1)); option.value = row.planId; picker.append(option);
                });
                picker.value = selected || ''; refreshControl.disabled = busy || !!pending || !!draft;
                // #1096: with no saved plan there is nothing to choose or refresh; Create is the one button.
                const singlePlan = available.length === 1 && next === null && model !== null;
                picker.hidden = singlePlan || noPlanYet && !available.length;
                refreshControl.hidden = singlePlan && !!editor || noPlanYet && !available.length;
                moreControl.hidden = next === null; moreControl.disabled = busy || !!pending || !!draft;
                const planExists = sourcePlanId !== null && (selected === sourcePlanId || rows.some(row => row.planId === sourcePlanId));
                risks.hidden = !editor || !model || busy || !!pending || !!draft;
                if (createControl) { createControl.hidden = planExists; createControl.disabled = busy || !!pending || !!draft || scope === null; }
                existingNote.textContent = createdHere ? CREATED_NOTE : EXISTING_NOTE; existingNote.hidden = !planExists || showingGap();
                retryControl.hidden = !pending || busy; retryControl.disabled = busy;
                toolbar.hidden = Array.from(toolbar.children).every(child => child.hidden);
                renderEditor();
                if (!busy && focusAfterRead) {
                    if (!doc.activeElement || doc.activeElement === doc.body || doc.activeElement === focusAfterRead) {
                        const target = inControls(focusAfterRead) && !focusAfterRead.disabled && !focusAfterRead.hidden ? focusAfterRead :
                            !retryControl.hidden ? retryControl : draftForm && !draftForm.cancel.disabled ? draftForm.cancel : null;
                        if (target) target.focus();
                        else if (!rendered?.focusAction(selectedAction, true)) (refreshControl.hidden ? status : refreshControl).focus();
                    }
                    focusAfterRead = null;
                }
            } else { toolbar.remove(); editorPanel.remove(); }
        }
        // Only the accepted presentation for this mounted plan supplies jobs. Nothing is retained or sent.
        const jobs = node('details'); jobs.className = 'dashboard-panel improvement-jobs'; jobs.hidden = true;
        let jobsModel = null, jobsOwner = null;
        function renderJobs() {
            if (!model || denied) { jobs.hidden = true; jobs.replaceChildren(); jobsModel = null; return; }
            if (model === jobsModel && jobsOwner === currentOwner) return;
            jobsModel = model; jobsOwner = currentOwner;
            const snap = model, owner = node('select'), week = node('input'), list = node('ul'), notice = node('p');
            jobs.hidden = !snap.actions.length; jobs.replaceChildren(node('summary', 'Jobs by owner (copy or print)'));
            owner.setAttribute('aria-label', 'Filter jobs by owner'); week.type = 'checkbox';
            const label = node('label', 'Due this week'); label.append(week);
            const owners = new Map(), memberLabels = new Map();
            function identity(a) { return labelled(a) ? 'name:' + a.ownerLabel : a.ownerSubjectKey || 'unassigned'; }
            function name(a) {
                if (labelled(a)) return a.ownerLabel;
                if (!a.ownerSubjectKey) return 'Unassigned';
                if (a.ownerSubjectKey === currentOwner) return 'You';
                if (!memberLabels.has(a.ownerSubjectKey)) memberLabels.set(a.ownerSubjectKey, 'Team member ' + (memberLabels.size + 1));
                return memberLabels.get(a.ownerSubjectKey);
            }
            const actions = rendered.actionsInCardOrder().filter(a => a.status !== 'completed');
            actions.forEach(a => owners.set(identity(a), name(a)));
            const keys = Array.from(owners.keys()), first = node('option', 'All owners'); first.value = ''; owner.append(first);
            keys.forEach((k, i) => { const opt = node('option', owners.get(k)); opt.value = String(i); owner.append(opt); });
            owner.value = '';
            const parts = Object.fromEntries(new Intl.DateTimeFormat('en-NZ', { timeZone: 'Pacific/Auckland', year: 'numeric',
                month: '2-digit', day: '2-digit' }).formatToParts(new Date(snap.asOf)).map(p => [p.type, p.value]));
            const monday = new Date(parts.year + '-' + parts.month + '-' + parts.day + 'T00:00:00Z');
            monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
            const dayKey = v => v.toISOString().slice(0, 10);
            const start = dayKey(monday); monday.setUTCDate(monday.getUTCDate() + 6); const end = dayKey(monday);
            const selected = () => actions.filter(a => (owner.value === '' || identity(a) === keys[Number(owner.value)]) &&
                (!week.checked || (a.dueDate && a.dueDate >= start && a.dueDate <= end)));
            const jobLine = a => actionName(a) + ': ' + actionWork(a) + ' · ' + name(a) + ' · Due: ' + day(a.dueDate);
            const heading = () => (owner.value === '' ? 'All owners' : owners.get(keys[Number(owner.value)])) + (week.checked ? ' · Due this week' : '');
            const usable = () => active() && jobsModel === snap && model === snap && !jobs.hidden;
            notice.setAttribute('role', 'status');
            const win = doc.defaultView;
            const copyJobs = button('Copy jobs', async () => {
                if (!usable()) return;
                try { await win.navigator.clipboard.writeText([heading(), ...selected().map(jobLine)].join('\n')); if (usable()) notice.textContent = 'Jobs copied.'; }
                catch (_) { if (usable()) notice.textContent = 'Could not copy. Select the jobs below to copy them manually.'; }
            });
            const printJobs = button('Print jobs', () => {
                if (!usable()) return;
                const sheet = win.open('about:blank', '_blank');
                if (!sheet) { notice.textContent = 'Allow the print window to open, then try again.'; return; }
                sheet.opener = null; const page = sheet.document; page.title = 'Improvement plan jobs';
                const h = page.createElement('h1'); h.textContent = heading(); const items = page.createElement('ul');
                for (const a of selected()) { const li = page.createElement('li'); li.textContent = jobLine(a); items.append(li); }
                page.body.replaceChildren(h, items); sheet.addEventListener('afterprint', () => sheet.close(), { once: true }); sheet.print();
            });
            const refreshJobs = () => {
                if (!usable()) return;
                const selectedJobs = selected(); list.replaceChildren();
                selectedJobs.forEach(a => { const li = node('li', jobLine(a)); li.className = 'ncsc-preserve-text'; list.append(li); });
                notice.textContent = selectedJobs.length ? selectedJobs.length + ' open jobs shown.' : 'No open jobs match these filters.';
                copyJobs.disabled = printJobs.disabled = !selectedJobs.length;
            };
            owner.addEventListener('change', refreshJobs); week.addEventListener('change', refreshJobs);
            const controls = node('div'); controls.className = 'picture-toolbar'; controls.append(owner, label, copyJobs, printJobs);
            jobs.append(controls, notice, list); refreshJobs();
        }
        function waitText(value) {
            let seconds = null;
            try { seconds = number(fields(copy(value, 1024), ['error', 'retryAfterSeconds']).retryAfterSeconds, 86400); }
            catch (_) { seconds = null; }
            if (!seconds) return 'a minute';
            if (seconds < 60) return seconds + (seconds === 1 ? ' second' : ' seconds');
            const minutes = Math.ceil(seconds / 60);
            return minutes + (minutes === 1 ? ' minute' : ' minutes');
        }
        function unavailable(status, uncertain, value) {
            clearView();
            if (status === 401 || status === 403) {
                denied = true; pending = null; rows = []; selected = null; selectedRevision = null; scope = null; removeDraft();
                focusAfterRead = null;
                message = 'Improvement Plan access is unavailable. Reopen the dashboard to check the current organisation and access.';
            } else if (status === 429) {
                message = 'Too many requests in a short time. Wait about ' + waitText(value) + ', then ' +
                    (uncertain ? 'select Try saving again.' : 'select Refresh improvement plan.');
            } else message = uncertain ? 'We could not confirm your last change was saved. Select Try saving again before leaving.' :
                'Improvement Plan is unavailable. Refresh to try the current saved state again.';
            render();
        }
        function checkedScope(value) {
            fields(value, ['tenantId', 'organisationId']); identifier(value.tenantId); identifier(value.organisationId);
            if (value.organisationId !== organisationId || scope && (value.tenantId !== scope.tenantId || value.organisationId !== scope.organisationId)) invalid();
        }
        function page(input, after) {
            const value = fields(copy(input, 32768), ['schemaVersion', 'scope', 'asOf', 'plans', 'nextAfterPlanId']);
            if (value.schemaVersion !== 1 || !Array.isArray(value.plans) || value.plans.length > PAGE_SIZE) invalid();
            checkedScope(value.scope); timestamp(value.asOf); let previous = after;
            value.plans.forEach(row => {
                fields(row, ['planId', 'planRevision']); identifier(row.planId); number(row.planRevision, 1024);
                if (previous !== null && row.planId <= previous) invalid(); previous = row.planId;
            });
            if (value.nextAfterPlanId !== null && (value.plans.length !== PAGE_SIZE || identifier(value.nextAfterPlanId) !== previous)) invalid();
            return value;
        }
        function errorCode(value) {
            try { return fields(copy(value, 1024), ['code']).code; } catch (_) { return null; }
        }
        function response(result) {
            fields(result, ['status', 'value']); number(result.status, 599); if (result.status < 100) invalid(); return result;
        }
        async function readPage(after, more) {
            if (!active() || busy || pending || draft) return false;
            const token = ++serial; busy = true; message = 'Loading saved improvement plans…';
            if (!more) { clearView(); rendered = view.mountLoading(content); } render();
            try {
                const result = response(await request('/api/dashboard/improvement/plans?limit=' + PAGE_SIZE + (after === null ? '' : '&afterPlanId=' + encodeURIComponent(after))));
                if (!active() || token !== serial) return false;
                if (result.status !== 200) { unavailable(result.status, false, result.value); return false; }
                const value = page(result.value, after); scope = value.scope; rows = value.plans; next = value.nextAfterPlanId; pageAsOf = value.asOf;
                accepted();
                message = rows.length ? 'Choose a saved plan or refresh the selected plan.' : emptyListMessage;
                if (!more) clearView();
                if (!more && !rows.length && !target && readLatest) {
                    latest = null; message = 'Looking for your latest submitted assessment…'; render();
                    try { latest = latestSource(await readLatest()); } catch (_) { latest = undefined; }
                    if (!active() || token !== serial) return false;
                    busy = false; renderEmpty(); render(); return true;
                }
                busy = false; render();
                if (!more && target) return readView(target.planId, target);
                if (!more && selected === null && sourcePlanId !== null && rows.some(row => row.planId === sourcePlanId)) return readView(sourcePlanId);
                if (!more && (selected !== null || !initialSource && rows.length)) return readView(selected || rows[0].planId);
                return true;
            } catch (_) { if (active() && token === serial) unavailable(null, false); return false; }
            finally { if (alive && token === serial) { busy = false; render(); } }
        }
        function planIllustration() {
            const image = node('img');
            image.className = 'dashboard-empty-illustration';
            image.src = '/images/illustrations/plan-empty.webp';
            image.alt = '';
            return image;
        }
        function renderEmpty() {
            clearView(); noPlanYet = !!latest || latest === null;
            const panel = node('section'); panel.className = 'dashboard-panel'; panel.setAttribute('aria-label', 'No improvement plan yet');
            panel.append(planIllustration(), node('h2', 'No improvement plan yet'));
            if (latest) {
                // Usability pass (Joel, 10 Dec 2026): one line, then the button.
                panel.append(node('p', 'From your check submitted ' + nzDateTime(latest.submittedAt) + '. Each gap becomes an action with an owner and a due date.'));
                const create = button('Create improvement plan from latest assessment', generate);
                create.disabled = busy || !!pending || scope === null; panel.append(create);
                message = '';
            } else if (latest === null) {
                panel.append(node('p', 'Finish a check first. Your plan is built from its results.'));
                message = '';
            } else {
                panel.append(node('p', 'We could not check your submitted assessments just now. Select Refresh improvement plan to try again, ' +
                    'or open Overview and choose Plan improvements for this assessment.'));
                message = 'No improvement plan yet. Your submitted assessments could not be checked.';
            }
            content.replaceChildren(panel);
        }
        async function readView(planId, exactTarget) {
            if (!active() || busy || pending || draft || scope === null) return false;
            if (selected !== planId) selectedAction = null;
            const token = ++serial; let targetLoaded = false;
            busy = true; clearView(); rendered = view.mountLoading(content); message = 'Loading improvement actions…'; render();
            try {
                // The plan and its editor options are independent reads of the
                // same plan. Send both together, one round trip instead of two;
                // the editor result is still used only after the plan is valid.
                // A work-queue target may be gone, so it reads the plan first.
                const editorPath = '/api/dashboard/improvement/editor?planId=' + encodeURIComponent(planId);
                const viewRequest = request('/api/dashboard/improvement/view?planId=' + encodeURIComponent(planId));
                const earlyEditor = exactTarget ? null : request(editorPath);
                if (earlyEditor) Promise.resolve(earlyEditor).catch(() => {});
                const result = response(await viewRequest);
                if (!active() || token !== serial) return false;
                if (result.status !== 200) {
                    unavailable(result.status, false, result.value);
                    if (exactTarget && result.status === 404) {
                        selected = null; selectedRevision = null; selectedAction = null;
                        message = 'This action is no longer available in this organisation. Return to the work queue or refresh to check again.'; render();
                    }
                    return false;
                }
                const value = fields(copy(result.value, 8388608), ['schemaVersion', 'scope', 'planRevision', 'updatedAt', 'asOf',
                    'dueDateBasis', 'source', 'priority', 'order', 'filters', 'counts', 'actions', 'presentationVersion', 'notices']);
                fields(value.scope, ['tenantId', 'organisationId', 'planId']);
                checkedScope({ tenantId: value.scope.tenantId, organisationId: value.scope.organisationId });
                if (value.schemaVersion !== 1 || value.presentationVersion !== 1 || value.scope.planId !== planId) invalid();
                number(value.planRevision, 1024);
                if (!Array.isArray(value.actions) || value.actions.length > 4096) invalid();
                const actionIds = new Set();
                value.actions.forEach(action => {
                    identifier(action.actionId); if (actionIds.has(action.actionId)) invalid(); actionIds.add(action.actionId);
                    text(action.controlId, 180); text(action.labels.kind, 180); text(action.rationale.suggestedAction, 1000);
                    if (action.dueDate !== null) date(action.dueDate);
                });
                const generatedFrom = initialSource || latest;
                if (generatedPlanId === planId && (!value.source || !generatedFrom || value.source.assessmentId !== generatedFrom.assessmentId ||
                    initialSource && value.source.evaluationOutputSha256 !== initialSource.outputSha256)) invalid();
                if (exactTarget && !actionIds.has(exactTarget.actionId)) {
                    clearView(); selected = null; selectedRevision = null; selectedAction = null;
                    message = 'This action is no longer available in this plan. Return to the work queue or refresh to check again.'; render(); return false;
                }
                if (planWording) {
                    const wording = await useWording(value.source);
                    if (!active() || token !== serial) return false;
                    controlTitles = wording.titles; itemFollowUps = wording.followUps; gapRanking = wording.ranking;
                }
                selected = planId; selectedRevision = value.planRevision; clearView(); rendered = view.mount(content, value, viewOptions()); addGroupTabs();
                try { timestamp(value.source.scoreAsOf); planNames.set(planId, 'Plan: ' + when(value.source.scoreAsOf).split(',')[0]); }
                catch (_) { /* The renderer below withholds an invalid presentation. */ }
                // The reused renderer withholds invalid presentations. An editor
                // is offered only beside its successfully rendered plan panel.
                if (!Array.from(content.querySelectorAll('section')).some(section => section.getAttribute('aria-label') === 'Improvement action plan')) invalid();
                accepted();
                model = value; message = 'Checking current action options…'; render();
                checkNewer(planId, value.source).catch(() => {});
                let editorResult = response(await (earlyEditor || request(editorPath)));
                if (!active() || token !== serial) return false;
                // The editor must not describe the plan at an earlier moment than
                // the view shown. A parallel read can be stamped first, so retry
                // it once in sequence instead of rejecting the plan.
                if (earlyEditor && editorResult.status === 200 && editorResult.value && typeof editorResult.value.asOf === 'string' &&
                    editorResult.value.asOf < value.asOf) {
                    editorResult = response(await request(editorPath));
                    if (!active() || token !== serial) return false;
                }
                if (editorResult.status !== 200) {
                    if (editorResult.status === 401 || editorResult.status === 403) unavailable(editorResult.status, false);
                    else {
                        editor = null;
                        message = editorResult.status === 429 ? 'The saved plan is visible. Too many requests in a short time, so action options are not loaded. Wait about ' +
                            waitText(editorResult.value) + ', then select Refresh improvement plan.' :
                            'The saved plan is visible, but current action options are unavailable. Refresh to try again.';
                        render();
                    }
                    return false;
                }
                editor = editorContext(editorResult.value, model);
                // Name the signed-in person's own actions "You" once the editor
                // confirms who they are; re-render the already validated plan.
                const self = editor.ownerChoices.length === 1 ? editor.ownerChoices[0].subjectKey : null;
                if (self !== currentOwner || reviewsOffered()) { currentOwner = self; if (rendered) rendered.destroy(); rendered = view.mount(content, model, viewOptions()); addGroupTabs(); }
                if (exactTarget) selectedAction = exactTarget.actionId;
                else if (!editor.actions.some(action => action.actionId === selectedAction)) selectedAction = null;
                message = exactTarget ? value.planRevision !== exactTarget.planRevision ?
                    'This plan changed since the work queue was checked. The selected action shows the current saved state.' :
                    'Selected action and current options loaded.' : 'Saved plan and current action options loaded.';
                if (!editor.canWrite) message += ' This plan is read-only for the current access.';
                else if (!editor.actions.some(action => action.commands.length)) message += ' No action updates are available at this plan revision.';
                targetLoaded = !!exactTarget; render(); return true;
            } catch (_) { if (active() && token === serial) unavailable(null, false); return false; }
            finally {
                if (alive && token === serial) {
                    busy = false;
                    if (targetLoaded) focusAfterRead = null;
                    render();
                    if (targetLoaded && active() && rendered) {
                        const openNamed = ownerFormTarget === exactTarget; ownerFormTarget = null;
                        if (!openNamed || !openDraft('assignNamed')) rendered.focusAction(exactTarget.actionId);
                    }
                }
            }
        }
        async function refresh() {
            if (!active() || busy || pending || draft) return false;
            // Compare every listed plan (id and revision), the paging cursor and
            // the selected plan, so a change to any plan counts as an update.
            const listed = () => JSON.stringify([rows.map(row => [row.planId, row.planRevision]), next]);
            const before = { list: listed(), selected, revision: selectedRevision, latest: latest && latest.revisionSha256 };
            const result = await readPage(null, false);
            if (!result || !active() || busy || pending || draft || denied) return result;
            const changed = listed() !== before.list || selected !== before.selected || selectedRevision !== before.revision ||
                !rows.length && (latest && latest.revisionSha256) !== before.latest;
            const checked = pageAsOf ? ' Checked at ' + nzTime(pageAsOf) + '.' : '';
            message = (changed ? 'Updated with the latest saved changes.' : 'Up to date. Nothing has changed since you last looked.') + checked +
                (selected !== null && editor === null && model !== null ? ' ' + message : '');
            render(); return result;
        }
        function select(planId) {
            if (!active() || busy || pending || draft || !rows.some(row => row.planId === planId) && planId !== selected) return Promise.resolve(false);
            target = null;
            return readView(planId);
        }
        function openTarget(input) {
            if (!active() || busy || pending || draft || scope === null) return Promise.resolve(false);
            let checked;
            try { checked = actionTarget(input); if (!checked) invalid(); }
            catch (_) { return Promise.resolve(false); }
            target = checked;
            return readView(checked.planId, checked);
        }
        async function offerCompletedAnswer(captured, revision) {
            const snapshot = model, token = serial;
            const action = snapshot?.actions.find(row => row.actionId === captured.actionId && row.status === 'completed');
            const selectedPlan = () => active() && serial === token && model === snapshot && !pending && !draft &&
                selected === captured.planId && selectedRevision === revision;
            if (!action || !selectedPlan()) return;
            const offer = await options.completedAnswer(snapshot.source, action, selectedPlan);
            if (!offer || !selectedPlan()) return;
            const prompt = node('section'), heading = node('h3', 'Update the answer to match?');
            const update = button('Update answer', async () => {
                if (!selectedPlan() || !content.contains(prompt)) return;
                update.disabled = true;
                let saved = false;
                try { saved = await offer.apply(); } catch (_) { /* No automatic retry on an uncertain response. */ }
                if (selectedPlan()) {
                    prompt.replaceChildren(node('p', saved ? 'Answer updated.' : 'Update could not be confirmed. Check the current answer in Overview.'));
                    prompt.setAttribute('role', 'status');
                }
            });
            prompt.append(heading, node('p', offer.question + ' — ' + offer.label), update,
                button('Keep current answer', () => prompt.remove()));
            content.append(prompt);
        }
        async function submit() {
            if (!active() || busy || pending === null || scope === null) return false;
            const token = ++serial, captured = pending; busy = true; message = 'Saving your change…'; render();
            try {
                const result = response(await request('/api/dashboard/improvement/execute', captured));
                if (!active() || token !== serial || pending !== captured) return false;
                if (result.status !== 200) {
                    // Unexpected intermediary responses do not establish that the
                    // write failed. Retain its identity, as for a lost response.
                    if ([400, 401, 403, 404, 405, 409, 413].includes(result.status)) pending = null;
                    if (result.status === 409 && captured.type === 'generate') { generatedPlanId = captured.planId; createdHere = false; busy = false; return readView(captured.planId); }
                    if (result.status === 400 && labelled(captured.payload) && draft && draftForm && draftForm.inputs.ownerLabel &&
                        ['owner_label_invalid', 'improvement_input_invalid'].includes(errorCode(result.value))) {
                        busy = false; fieldError('ownerLabel', OWNER_LABEL_HELP); return false;
                    }
                    if (result.status === 409) {
                        staleDraft = draft !== null; editor = null;
                        message = draft ? 'Plan changed; cancel these changes and refresh.' : 'Plan changed. Refresh the saved plan before making another update.';
                        render(); return false;
                    }
                    unavailable(result.status, pending !== null, result.value); return false;
                }
                const value = fields(copy(result.value, 8388608), ['schemaVersion', 'plan']);
                if (value.schemaVersion !== 1 || !value.plan || value.plan.planId !== captured.planId ||
                    value.plan.tenantId !== scope.tenantId || value.plan.organisationId !== scope.organisationId ||
                    value.plan.revision !== (captured.expectedRevision === null ? 0 : captured.expectedRevision + 1)) invalid();
                if (captured.type === 'generate') generatedPlanId = captured.planId;
                accepted();
                // Restore focus to the next available command when the saved owner form is replaced.
                if (captured.type === 'assign' && showingGap() && captured.actionId === gapTarget.actionId &&
                    draftForm?.element.contains(focusAfterRead)) focusAfterRead = actionButtons.start;
                pending = null; removeDraft(); selected = captured.planId; selectedRevision = value.plan.revision; busy = false;
                const loaded = await readView(selected);
                if (loaded && captured.type === 'complete' && !Object.hasOwn(captured.payload, 'review') && typeof options.completedAnswer === 'function') {
                    try { await offerCompletedAnswer(captured, value.plan.revision); } catch (_) { /* Completion is already confirmed. */ }
                }
                return loaded;
            } catch (_) { if (active() && token === serial) unavailable(null, pending !== null); return false; }
            finally { if (alive && token === serial) { busy = false; render(); } }
        }
        function generate() {
            const planSource = initialSource || latest;
            if (!active() || busy || pending || draft || !planSource || scope === null) return Promise.resolve(false);
            try {
                // Same revision-derived IDs as Overview's "Plan this": one plan per
                // submitted revision, and a repeat create replays idempotently.
                const planId = identifier('overview-plan-' + planSource.revisionSha256);
                const operationId = identifier('overview-plan-generate-' + planSource.revisionSha256);
                pending = command({ planId, type: 'generate', operationId, expectedRevision: null, actionId: null,
                    payload: { assessmentId: planSource.assessmentId, assessmentRevision: planSource.revision,
                        assessmentRevisionSha256: planSource.revisionSha256 } });
                target = null;
            } catch (_) { unavailable(null, false); return Promise.resolve(false); }
            createdHere = true;
            return submit();
        }
        function execute(input) {
            if (!active() || busy || pending || draft || selected === null || selectedRevision === null) return Promise.resolve(false);
            try {
                const value = command(input);
                authorisedCommand(value);
                pending = value;
            } catch (_) { unavailable(null, false); return Promise.resolve(false); }
            return submit();
        }
        function retry() { return submit(); }
        function destroy() {
            if (!alive) return; alive = false; serial++; pending = null; scope = null; rows = []; selectedAction = null; target = null; focusAfterRead = null; removeDraft(); clearView();
            if (mounted.get(root) === controller) { root.replaceChildren(); mounted.delete(root); }
        }
        function requestLeave(commit) {
            if (!active() || typeof commit !== 'function') return Promise.resolve(false);
            if (pending) { message = 'Your last change may not be saved. Select Try saving again before leaving.'; render(); return Promise.resolve(false); }
            if (draft) { message = 'Save or cancel the action changes before leaving.'; render(); return Promise.resolve(false); }
            return Promise.resolve().then(function () { if (!active()) return false; commit(); return true; });
        }
        let resolveReady;
        const ready = new Promise(resolve => { resolveReady = resolve; });
        controller = Object.freeze({ ready, destroy, requestLeave, refresh, select, openTarget, generate, execute, retry });
        mounted.set(root, controller);
        root.replaceChildren(toolbar, status, newerStatus, content, jobs); render();
        readPage(null, false).then(resolveReady, function () { resolveReady(false); });
        return controller;
    }
    return Object.freeze({ mount, readBoardPlan, readPlanView, readApplicableActions });
}));
