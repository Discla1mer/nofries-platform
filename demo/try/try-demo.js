(function (root, factory) {
    'use strict';
    // The demo engine is the real 16-question questionnaire (scoring v2, #399) and its evaluator.
    // Node loads it directly; the page bundles the same files (document.js).
    if (typeof module === 'object' && module.exports) {
        module.exports = factory(function () {
            const crypto = require('node:crypto');
            return { evaluator: require('../../api/shared/assessmentEngine/ncscProfileSet'),
                core: require('../../api/shared/assessmentEngine/assessmentEvaluatorV2'),
                metadata: require('../../api/shared/ncscQuestionnaireMetadata').createNcscQuestionnaireMetadataV2(),
                sha256: function (text) { return crypto.createHash('sha256').update(text, 'utf8').digest('hex'); } };
        });
    } else root.NoFriesTryDemo = factory(function () { return root.NoFriesTryEngine(); });
}(typeof globalThis !== 'undefined' ? globalThis : this, function (loadEngine) {
    'use strict';

    // Fictional demonstration only (#29). No real organisation, person or record.
    // Answers live in memory and in one browser-storage key; nothing is sent anywhere.
    // v3: the 16-question check (scoring v2). Answers saved for the earlier
    // 14-question set are never replayed into it.
    const STORAGE_KEY = 'nofries.tryDemo.v3';
    // Earlier releases kept answers under these keys. Nothing reads them now; reset and start remove them.
    const LEGACY_STORAGE_KEYS = Object.freeze(['nofries.tryDemo.v1', 'nofries.tryDemo.v2']);
    const BUSINESS = 'Brightwater Joinery (fictional)';
    const ORGANISATION_ID = 'fictional-demo';
    const PREFIX = '/api/dashboard/ncsc/assessments';
    const EARLIER_ID = 'brightwater-july-2026';
    const EARLIER_AT = '2026-07-14T21:00:00.000Z';
    const EARLIER_SCOPE = 'Brightwater Joinery (fictional): 9 staff, the workshop and office laptops, Microsoft 365 email and files, and the online accounting and job-booking services.';
    // The fictional business's earlier answers, keyed by the real question-ID stem
    // (plus Q2 for the two areas with a second question).
    const EARLIER_ANSWERS = Object.freeze({ RM: 'no', SA: 'partly', AI: 'no', PA: 'partly', MF: 'partly', MFQ2: 'mfa_text_code', DU: 'no',
        LP: 'partly', DR: 'yes', DRQ2: 'ad_hoc', RP: 'no', PM: 'no', SV: 'yes', NS: 'no', SU: 'unknown', EM: 'unknown' });
    function earlierKey(itemId) { const part = itemId.split('-'); return part[3] + (part[5] === 'Q1' ? '' : part[5]); }
    const MAX_LOG = 400;
    let engine = null;
    function getEngine() { if (!engine) engine = loadEngine(); return engine; }
    const clone = function (value) { return JSON.parse(JSON.stringify(value)); };
    const byId = function (a, b) { return a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0; };

    function projection(now) {
        return {
            schemaVersion: 1, context: { organisationId: ORGANISATION_ID, displayName: BUSINESS }, currentUser: { jobTitle: null },
            audience: 'IT manager', subscription: 'Score', admissionGranted: false, providerAccessGranted: false, generatedAt: now,
            modules: ['overview', 'ai_governance', 'cyber_security', 'it_optimisation', 'improvement_plan', 'evidence', 'board_reports', 'services']
                .map(function (key) { return { key: key, state: 'ready' }; }),
            services: ['managed_endpoint', 'work_file_backup', 'microsoft_365_admin', 'fractional_advisory']
                .map(function (key) { return { key: key, state: 'not_included', operational: false }; }),
            summary: { state: 'empty', attention: [], metrics: [] }
        };
    }

    // In-memory stand-in for the assessment API. It answers the same routes and
    // shapes as the server, and a submission is scored by the real evaluator.
    function createServer(clock) {
        const parts = getEngine(), metadata = parts.metadata, sha256 = parts.sha256;
        const records = new Map(), receipts = new Map();
        let sequence = 0;
        function digest(label, value) { sequence += 1; return sha256('nofries:try-demo:' + label + ':' + sequence + '\n' + JSON.stringify(value)); }
        function progress(responses) {
            return { total: metadata.questions.length, answered: responses.length, missing: metadata.questions.length - responses.length,
                unknown: responses.filter(function (row) { return row.optionId === 'unknown'; }).length,
                notApplicableClaims: responses.filter(function (row) { return row.optionId === 'not_applicable'; }).length };
        }
        function summary(detail) {
            const characters = Array.from(detail.scopePopulation.description);
            const value = {};
            ['assessmentId', 'moduleId', 'profileRef', 'status', 'revision', 'revisionSha256', 'createdAt', 'updatedAt', 'progress']
                .forEach(function (key) { value[key] = clone(detail[key]); });
            value.scopePopulation = { description: characters.slice(0, 160).join('') + (characters.length > 160 ? '…' : '') };
            return value;
        }
        // Mirrors constructSubmission in ncscAssessmentSubmission.js: no evidence,
        // no stated impact, and any not applicable answer stays a pending claim.
        function evaluate(record, at) {
            const ids = metadata.questions.map(function (question) { return question.id; }).sort();
            const evidence = ids.map(function (itemId) { return { itemId: itemId, evidenceState: 'not_provided' }; });
            const risk = ids.map(function (itemId) { return { itemId: itemId, statedImpact: 'unspecified', priorityOverlay: 'none' }; });
            const answers = new Map(record.responses.map(function (row) { return [row.itemId, row]; }));
            const input = { schemaVersion: 1, scoreContractVersion: parts.core.SCORE_CONTRACT_VERSION, organisationId: ORGANISATION_ID,
                moduleId: metadata.moduleId, assessmentId: record.assessmentId, assessmentRevision: 'rev-' + record.revision,
                profileRef: clone(metadata.profileRef), scoreAsOf: at, scopePopulationSha256: sha256(record.scopePopulation.description),
                evidenceSnapshot: { id: 'evidence-' + sha256('evidence:' + record.assessmentId), sha256: parts.core.calculateEvidenceSnapshotSha256(evidence) },
                riskContextSnapshot: { id: 'risk-' + sha256('risk:' + record.assessmentId), sha256: parts.core.calculateRiskContextSnapshotSha256(risk) },
                atomInputs: metadata.questions.map(function (question) {
                    const answer = answers.get(question.id);
                    const atom = { itemId: question.id, response: { optionId: answer.optionId }, evidenceState: 'not_provided',
                        statedImpact: 'unspecified', priorityOverlay: 'none' };
                    if (answer.rationale) atom.applicabilityClaim = { rationaleSha256: sha256(answer.rationale.text) };
                    return atom;
                }) };
            return JSON.parse(parts.core.serialiseAssessmentEvaluation(parts.evaluator.NCSC_V2_CONTEXT.evaluate(input)));
        }
        function problem(status, code) { return { status: status, body: { code: code } }; }
        function execute(command, at) {
            const key = JSON.stringify([command.assessmentId, command.idempotencyKey]), intent = JSON.stringify(command);
            const original = receipts.get(key);
            if (original) return original.intent === intent ? clone(original.response) : problem(409, 'ncsc_idempotency_conflict');
            const current = records.get(command.assessmentId);
            if (command.action === 'create' && current) return problem(409, 'ncsc_state_conflict');
            if (command.action !== 'create' && !current) return problem(404, 'ncsc_not_found');
            if (current && current.revision !== command.expectedRevision) return problem(409, 'ncsc_revision_conflict');
            if (current && (current.status === 'submitted' || current.revision >= 128 || (command.action === 'save' && current.revision >= 127))) {
                return problem(409, 'ncsc_state_conflict');
            }
            let next;
            if (command.action === 'create') {
                next = { assessmentId: command.assessmentId, moduleId: metadata.moduleId, profileRef: clone(metadata.profileRef),
                    status: 'created', revision: 0, revisionSha256: null, createdAt: at, updatedAt: at, progress: progress([]),
                    scopePopulation: clone(command.payload.scopePopulation), responses: [], submission: null };
            } else {
                next = clone(current); next.revision += 1; next.updatedAt = at;
                if (command.action === 'save') {
                    const answers = new Map(next.responses.map(function (row) { return [row.itemId, row]; }));
                    command.payload.responses.forEach(function (row) { if (row.optionId === null) answers.delete(row.itemId); else answers.set(row.itemId, clone(row)); });
                    next.responses = Array.from(answers.values()).sort(byId);
                    next.progress = progress(next.responses); next.status = 'in-progress';
                } else {
                    if (current.status !== 'in-progress' || current.progress.missing) return problem(409, 'ncsc_state_conflict');
                    next.status = 'submitted';
                    next.submission = { revision: next.revision, submittedAt: at, responseSetSha256: sha256(JSON.stringify(next.responses)),
                        evaluation: evaluate(next, at) };
                }
            }
            next.revisionSha256 = digest('revision', next);
            records.set(next.assessmentId, next);
            const response = { status: command.action === 'create' ? 201 : 200, body: { schemaVersion: 1, action: command.action, assessment: clone(next) } };
            receipts.set(key, { intent: intent, response: clone(response) });
            return response;
        }
        function route(url, options) {
            const target = new URL(url, 'https://try-demo.invalid');
            const match = /^\/api\/dashboard\/ncsc\/assessments(?:\/([A-Za-z0-9][A-Za-z0-9._:-]{0,119})(?:\/(save|submit))?)?$/.exec(target.pathname);
            if (target.origin !== 'https://try-demo.invalid' || !match) return { response: problem(404, 'ncsc_not_found') };
            const method = options.method || 'GET';
            if (method === 'GET') {
                if (match[2]) return { response: problem(405, 'ncsc_method_not_allowed') };
                if (match[1]) {
                    return { response: records.has(match[1]) ? { status: 200, body: { schemaVersion: 1, assessment: clone(records.get(match[1])) } }
                        : problem(404, 'ncsc_not_found') };
                }
                const limit = Number(target.searchParams.get('limit') || 50), after = target.searchParams.get('afterAssessmentId');
                const available = Array.from(records.values()).sort(function (a, b) { return a.assessmentId < b.assessmentId ? -1 : 1; })
                    .filter(function (item) { return after === null || item.assessmentId > after; });
                const page = available.slice(0, limit);
                return { response: { status: 200, body: { schemaVersion: 1, assessments: page.map(summary),
                    nextAfterAssessmentId: available.length > page.length ? page[page.length - 1].assessmentId : null } } };
            }
            if (method !== 'POST' || (match[1] && !match[2])) return { response: problem(405, 'ncsc_method_not_allowed') };
            let body;
            try { body = JSON.parse(options.body); } catch (_) { body = null; }
            if (!body || typeof body !== 'object' || Array.isArray(body)) return { response: problem(400, 'ncsc_input_invalid') };
            const command = { assessmentId: match[1] || body.assessmentId, action: match[2] || 'create',
                idempotencyKey: body.idempotencyKey, expectedRevision: body.expectedRevision, payload: body.payload };
            const at = clock();
            return { command: command, at: at, response: execute(command, at) };
        }
        function seed() {
            const responses = metadata.questions.map(function (question) {
                return { itemId: question.id, optionId: EARLIER_ANSWERS[earlierKey(question.id)], rationale: null };
            });
            [{ action: 'create', expectedRevision: null, payload: { scopePopulation: { description: EARLIER_SCOPE } } },
                { action: 'save', expectedRevision: 0, payload: { responses: responses } },
                { action: 'submit', expectedRevision: 1, payload: {} }].forEach(function (step) {
                const result = execute(Object.assign({ assessmentId: EARLIER_ID, idempotencyKey: 'seed-' + step.action }, step), EARLIER_AT);
                if (result.status >= 300) throw new Error('try_demo_seed_failed');
            });
        }
        seed();
        return { metadata: metadata, route: route, execute: execute };
    }

    // Browser storage is optional. A blocked or throwing store falls back to memory.
    function createStore(storage) {
        let memory = null;
        function read() {
            if (memory) return clone(memory);
            try {
                const value = JSON.parse(storage.getItem(STORAGE_KEY) || 'null');
                return value && Array.isArray(value.log) && value.log.length <= MAX_LOG ? value.log : [];
            } catch (_) { return []; }
        }
        return {
            read: read,
            append: function (entry) {
                const log = read().concat([entry]).slice(-MAX_LOG);
                memory = null;
                try { storage.setItem(STORAGE_KEY, JSON.stringify({ log: log })); } catch (_) { memory = log; }
            },
            clear: function () {
                memory = null;
                [STORAGE_KEY].concat(LEGACY_STORAGE_KEYS).forEach(function (key) { try { storage.removeItem(key); } catch (_) { /* nothing stored */ } });
            },
            clearLegacy: function () { LEGACY_STORAGE_KEYS.forEach(function (key) { try { storage.removeItem(key); } catch (_) { /* nothing stored */ } }); }
        };
    }

    function createBackend(store, now) {
        let last = 0;
        const clock = function () { last = Math.max(last + 1, Date.parse(now())); return new Date(last).toISOString(); };
        let server = createServer(clock);
        // Replay the visitor's saved steps through the same engine. Anything that
        // no longer replays (an older format, a changed catalogue) starts afresh.
        const log = store.read();
        try {
            log.forEach(function (entry) {
                last = Math.max(last, Date.parse(entry.at));
                if (server.execute(entry.command, entry.at).status >= 300) throw new Error('replay');
            });
        } catch (_) { store.clear(); last = 0; server = createServer(clock); }
        function respond(response) {
            const text = JSON.stringify(response.body);
            return { status: response.status, ok: response.status >= 200 && response.status < 300, redirected: false, type: 'basic',
                headers: { get: function (name) { return String(name).toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null; } },
                text: function () { return Promise.resolve(text); } };
        }
        return {
            metadata: server.metadata,
            fetch: function (url, options) {
                options = options || {};
                if (options.signal && options.signal.aborted) return Promise.reject(new Error('aborted'));
                const result = server.route(url, options);
                if (result.command && result.response.status < 300) store.append({ command: result.command, at: result.at });
                return Promise.resolve(respond(result.response));
            }
        };
    }

    // Overview asks the public enquiry status before showing "Get help closing
    // these gaps" (a link to /contact.html). Answer that here; refuse anything else.
    // Any other URL is logged as a console error before it is refused, so the
    // browser check's console guard fails on a request the demo did not expect.
    function pageFetch(url) {
        if (url === '/api/enquiry') {
            // Demo stub, not live status: the demo always reports enquiries as
            // available and never asks the real /api/enquiry endpoint.
            return Promise.resolve({ ok: true, status: 200, json: function () { return Promise.resolve({ available: true }); } });
        }
        if (typeof console !== 'undefined' && console.error) console.error('Try demo refused an unexpected request: ' + String(url));
        return Promise.reject(new TypeError('The demo makes no network requests.'));
    }

    // #1084: made-up records for the Evidence and Board Reports pages. Nothing
    // here comes from the visitor's answers, and nothing can be downloaded.
    const SAMPLE_NOTE = 'Read-only example for ' + BUSINESS + ' as at 6 December 2026. This snapshot is separate from the July check and your demo answers.';
    function storyLinks(doc, next, label) {
        const nav = doc.createElement('nav');
        nav.className = 'try-demo-continue';
        nav.setAttribute('aria-label', 'Restore a job drawing');
        function link(route, text) {
            const anchor = doc.createElement('a');
            anchor.setAttribute('href', '#' + route);
            anchor.textContent = text;
            nav.append(anchor);
        }
        if (next) link(next, label);
        link('overview', 'Back to the drawing example');
        return nav;
    }
    function showFinding(root) {
        const gap = root.querySelector('[data-gap-item="NF-NCSC-MCSS-DR-01-Q2"]');
        if (!gap || gap.querySelector('.try-demo-continue')) return;
        gap.classList.add('try-demo-restore');
        const note = root.ownerDocument.createElement('p');
        note.textContent = 'July example · Restore a job drawing';
        gap.insertBefore(note, gap.querySelector('h4'));
        gap.append(storyLinks(root.ownerDocument, 'improvement-plan', 'See the completed action in the December plan'));
    }
    function sampleAction(title, owner, completedAt, reference, lastReviewedAt, nextReviewDate) {
        return { status: 'completed', ownerLabel: owner, ownerSubjectKey: null, rationale: { suggestedAction: title },
            evidence: { completionReference: reference },
            // The fictional review kept the file first recorded at completion.
            history: [{ type: 'complete', at: completedAt, details: { evidenceReference: reference } }],
            completion: { at: completedAt, lastReviewedAt: lastReviewedAt, nextReviewDate: nextReviewDate } };
    }
    // These two December report gaps describe the same work as the sample plan rows.
    const RESTORE_TEST = 'sample-restore-test', SUPPLIER_PAYMENT = 'sample-supplier-payment';
    function samplePlan() {
        return { actions: [
            { itemId: RESTORE_TEST, ...sampleAction('Test the recovery of a backup', 'Office manager', '2026-10-20T01:00:00.000Z',
                'ev-5a1c2f30-8d41-4b6e-9a2f-1c3d5e7f9a0b', '2026-11-18T01:00:00.000Z', '2027-02-18') },
            sampleAction('Turn on multi-factor sign-in for email', 'Owner', '2026-09-02T01:00:00.000Z',
                'Screenshot in the shared drive, IT folder', null, '2026-12-02'),
            sampleAction('Remove former staff accounts', 'Office manager', '2026-11-25T01:00:00.000Z', null, null, '2026-12-20'),
            { itemId: SUPPLIER_PAYMENT, status: 'in_progress', ownerLabel: 'Owner', rationale: { suggestedAction: 'Write down who approves supplier bank changes' },
                evidence: { completionReference: null }, completion: null }
        ] };
    }
    function mountSamplePlan(root) {
        const doc = root.ownerDocument;
        function node(tag, text) {
            const el = doc.createElement(tag);
            if (text) el.textContent = text;
            return el;
        }
        const section = node('section');
        section.className = 'dashboard-panel';
        section.append(node('h2', 'December sample plan'), node('p', 'Read-only work for ' + BUSINESS + ' as at 6 December 2026.'));
        const actions = samplePlan().actions;
        const completed = actions.filter(action => action.status === 'completed');
        const date = new Intl.DateTimeFormat('en-NZ', { timeZone: 'Pacific/Auckland', dateStyle: 'medium' });
        function list(rows) {
            const items = node('ul');
            for (const action of rows) {
                const item = node('li');
                item.append(node('strong', action.rationale.suggestedAction),
                    node('p', 'Owner: ' + action.ownerLabel + (action.completion ? ' · Completed ' + date.format(new Date(action.completion.at)) : '')));
                if (action.itemId === RESTORE_TEST) {
                    item.className = 'try-demo-restore';
                    item.append(node('p', 'The office manager restored the job drawing and recorded the result.'));
                }
                items.append(item);
            }
            return items;
        }
        const history = node('details');
        history.append(node('summary', 'Completed actions (' + completed.length + ')'), list(completed));
        history.open = true;
        section.append(history, storyLinks(doc, 'evidence', 'See the proof for the drawing'),
            node('h3', 'In progress'), list(actions.filter(action => action.status === 'in_progress')));
        root.append(section);
        return { requestLeave: commit => commit(), destroy: () => section.remove() };
    }

    function withNote(win, root, mountPage, proof = false) {
        const note = win.document.createElement('p');
        note.className = 'dashboard-muted';
        note.textContent = SAMPLE_NOTE;
        const holder = win.document.createElement('div');
        const example = win.document.createElement('div');
        example.className = 'try-demo-restore';
        if (proof) {
            const action = samplePlan().actions.find(row => row.itemId === RESTORE_TEST);
            example.textContent = action.rationale.suggestedAction + ' · Test note, 20 October 2026. The office manager restored the cabinet drawing in eight minutes. The workshop lead checked the dimensions. The sample file cannot be downloaded.';
            example.append(storyLinks(win.document, 'board-reports', 'See the December board report'));
        } else {
            example.textContent = 'The 1 December check lists the drawing restore test as done.';
            example.append(storyLinks(win.document));
        }
        root.append(note, example, holder);
        const handle = mountPage(holder);
        return { destroy: function () { if (handle && typeof handle.destroy === 'function') handle.destroy(); note.remove(); example.remove(); holder.remove(); } };
    }

    // #1082, #1083: fictional sample answers. Saves stay in this tab only.
    const TRY_NOTE = 'Sample answers for Brightwater Joinery (fictional). You can change them here; changes are not saved. With an account, this page keeps your own.';
    function sampleAi() {
        return {
            answers: { version: 1, answers: { inventory: 'partly', policy: 'no', information: 'not_sure', human_review: 'yes', supplier: 'no', accounts: 'partly', training: 'no' },
                actions: { policy: { owner: 'Office manager', status: 'in_progress', dueDate: '2026-12-18' } } },
            tools: [
                { id: 'tool-1', name: 'ChatGPT (team plan)', usedFor: 'Drafting quotes and emails', owner: 'Office manager', data: 'Client names, job details', account: 'company', approved: true, reviewDate: '2027-03-01' },
                { id: 'tool-2', name: 'Free image generator', usedFor: 'Social media pictures', owner: 'Not recorded', data: 'None', account: 'personal', approved: false, reviewDate: null }
            ]
        };
    }
    function sampleIt() {
        return {
            device_group: [{ id: 'dev-1', name: 'Workshop laptops', count: 6, age: 'Over 5 years', windows10: 'Yes', warranty: 'Expired' },
                { id: 'dev-2', name: 'Office desktops', count: 3, age: '3–5 years', windows10: 'No', warranty: 'In warranty' }],
            licence: [{ id: 'lic-1', name: 'Microsoft 365 Business Standard', paid: 14, used: 10, perSeat: 26.4, job: 'Storage' }],
            subscription: [{ id: 'sub-1', name: 'Dropbox Business', monthly: 45, job: 'Storage' }],
            support: { method: 'As needed', monthly: 180, restore: 'No', lastRestore: null },
            actions: {}
        };
    }
    function withTryNote(win, root, mountPage) {
        const note = win.document.createElement('p');
        note.className = 'dashboard-muted';
        note.textContent = TRY_NOTE;
        const holder = win.document.createElement('div');
        root.append(note, holder);
        mountPage(holder);
        return { destroy: function () { note.remove(); holder.remove(); } };
    }

    function mountOptions(win, backend) {
        const dashboard = win.NoFriesNcscAssessmentClient, questionnaire = win.NoFriesNcscQuestionnaire, picture = win.NoFriesOrganisationPicture;
        const client = dashboard.createClient({ metadata: backend.metadata, fetch: backend.fetch });
        let pictureSelection = null, findingRequested = false;
        return {
            window: win,
            demoGuide: true,
            // The page provides the first skip link, ahead of the banner (Grok P-038).
            omitSkipLink: true,
            mountCyber: function (root, presentation) {
                let jump = findingRequested && presentation?.initialAssessmentId === EARLIER_ID;
                findingRequested = false;
                return questionnaire.mount(root, { window: win, metadata: backend.metadata, client: client, presentationMode: 'editable',
                    organisationId: ORGANISATION_ID, initialAssessmentId: presentation && presentation.initialAssessmentId,
                    initialQuestionIndex: presentation && presentation.initialQuestionIndex, onLocation: function (location) {
                        presentation?.onLocation?.(location);
                        if (location?.assessmentId !== EARLIER_ID) return;
                        showFinding(root);
                        if (!jump) return;
                        jump = false;
                        // The assessment can redraw as the list settles. Focus the
                        // current finding once, never a detached copy or a later answer.
                        win.requestAnimationFrame(() => {
                            const gap = root.querySelector('.try-demo-restore');
                            if (!gap || !root.isConnected) return;
                            gap.tabIndex = -1;
                            gap.focus();
                            gap.scrollIntoView({ block: 'center' });
                        });
                    },
                    startNew: !!(presentation && presentation.startNew === true) });
            },
            mountPicture: function (root, presentation) {
                const handle = picture.mount(root, { metadata: backend.metadata, client: client, organisationId: ORGANISATION_ID,
                    displayName: presentation.displayName, summary: presentation.summary, initialAssessmentId: pictureSelection || undefined,
                    onSelection: function (assessmentId, source) { if (source === 'user') pictureSelection = assessmentId; },
                    openCyber: presentation.openCyber, openImprovement: presentation.openImprovement });
                const find = win.document.getElementById('try-demo-find');
                function openFinding(event) {
                    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    findingRequested = true;
                    presentation.openCyber(EARLIER_ID);
                }
                if (presentation.openCyber) find?.addEventListener('click', openFinding);
                return { ...handle, destroy() {
                    find?.removeEventListener('click', openFinding);
                    handle.destroy();
                } };
            },
            mountImprovement: mountSamplePlan,
            // Usability review 12 Dec: the demo Overview is the signed-in one ("Your checks", then "Do these next"),
            // with the AI use check and IT review cards scored from the same fictional sample answers.
            ...(win.NoFriesCheckHeadlines ? { readOverviewCheck: function (item) {
                const headlines = win.NoFriesCheckHeadlines, updatedAt = '2026-12-01T01:00:00.000Z';
                let result = null;
                if (item.key === 'ai_governance' && win.NoFriesAiUseCheckContent) {
                    result = headlines.practices(item.key, win.NoFriesAiUseCheckContent.questions, sampleAi().answers.answers);
                } else if (item.key === 'it_optimisation' && win.NoFriesItReviewContent) {
                    result = headlines.itReview(win.NoFriesItReviewContent.findings(sampleIt()));
                }
                return Promise.resolve(result ? Object.assign({}, result, { updatedAt: updatedAt }) : null);
            } } : {}),
            ...(win.NoFriesEvidenceRegister ? { mountEvidence: function (root) {
                return withNote(win, root, function (holder) {
                    return win.NoFriesEvidenceRegister.mount(holder, { plan: samplePlan(), readOnly: true, now: new Date('2026-12-06T00:00:00.000Z') });
                }, true);
            } } : {}),
            ...(win.NoFriesBoardReports ? { mountBoardReports: function (root) {
                const latest = { assessmentId: 'sample-december', submittedAt: '2026-12-01T01:00:00.000Z', framework: 'NCSC cyber check',
                    score: { kind: 'range', lower: 62, upper: 75 }, gaps: [{ itemId: RESTORE_TEST, title: 'Test recovery from a backup' },
                        { title: 'Update internet-facing systems' }, { title: 'Protect administrator sign-ins' },
                        { itemId: SUPPLIER_PAYMENT, title: 'Confirm supplier payment changes' }, { title: 'Practise the incident response plan' }] };
                const previous = { assessmentId: 'sample-september', submittedAt: '2026-09-01T01:00:00.000Z', framework: 'NCSC cyber check',
                    score: { kind: 'range', lower: 54, upper: 80 }, gaps: [] };
                return withNote(win, root, function (holder) {
                    const handle = win.NoFriesBoardReports.mount(holder, { latest: latest, previous: previous, submitted: [latest, previous],
                        plan: samplePlan().actions,
                        now: new Date('2026-12-06T00:00:00.000Z'), organisationName: BUSINESS });
                    // Usability review 12 Dec: say why a control is off, right beside it.
                    for (const control of holder.querySelectorAll('button:disabled')) {
                        const why = win.document.createElement('p');
                        why.className = 'dashboard-muted try-demo-disabled-note';
                        why.textContent = 'Example only. Create a free account to make reports from your own check.';
                        control.after(why);
                    }
                    return handle;
                });
            } } : {}),
            ...(win.NoFriesAiUseCheck && win.NoFriesAiToolRegister ? { mountAiGovernance: function (root, presentation) {
                const sample = sampleAi();
                let next = 3;
                return withTryNote(win, root, function (holder) {
                    const check = win.document.createElement('div'), register = win.document.createElement('div');
                    holder.append(check, register);
                    win.NoFriesAiUseCheck.mount(check, { layout: 'action-first', answers: sample.answers, canWrite: true,
                        save: function (record) { sample.answers = record; return Promise.resolve(true); },
                        requestHelp: function () { presentation.navigate('services'); return Promise.resolve(); } });
                    win.NoFriesAiToolRegister.mount(register, { records: sample.tools, canWrite: true,
                        add: function () { return Promise.resolve({ id: 'tool-' + next++ }); },
                        update: function () { return Promise.resolve({}); } });
                });
            } } : {}),
            ...(win.NoFriesItReview ? { mountItOptimisation: function (root, presentation) {
                return withTryNote(win, root, function (holder) {
                    win.NoFriesItReview.mount(holder, { layout: 'findings-first', inputs: sampleIt(), canWrite: true,
                        save: function () { return Promise.resolve(true); },
                        requestHelp: function () { presentation.navigate('services'); return Promise.resolve(); } });
                });
            } } : {})
        };
    }

    function start(win) {
        const doc = win.document;
        const root = doc.getElementById('try-demo-dashboard');
        const status = doc.getElementById('try-demo-status');
        let storage = null; try { storage = win.localStorage; } catch (_) { storage = null; }
        const store = createStore(storage);
        store.clearLegacy();
        const now = function () { return new Date().toISOString(); };
        win.fetch = pageFetch;
        let shell;
        root.addEventListener('click', function (event) {
            const link = event.target.closest('.try-demo-continue a');
            if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            const route = link.hash.slice(1);
            shell.navigate(route).then(function (opened) {
                if (!opened) return;
                if (route === 'overview') doc.getElementById('try-demo-find').focus();
                else root.querySelector('main h1')?.scrollIntoView({ block: 'start' });
            });
        });
        function mountDashboard(route) {
            const options = mountOptions(win, createBackend(store, now));
            options.initialRoute = route;
            shell = win.NoFriesDashboard.mount(root, projection(now()), options);
        }
        doc.getElementById('try-demo-reset').addEventListener('click', function () {
            store.clear();
            win.history.replaceState(null, '', win.location.pathname);
            mountDashboard('');
            status.textContent = (/^Demo reset\./.test(status.textContent) ? 'Demo reset again.' : 'Demo reset.') + ' Your demo answers were cleared.';
        });
        mountDashboard(null);
    }

    return Object.freeze({ STORAGE_KEY: STORAGE_KEY, LEGACY_STORAGE_KEYS: LEGACY_STORAGE_KEYS, BUSINESS: BUSINESS, ORGANISATION_ID: ORGANISATION_ID,
        EARLIER_ID: EARLIER_ID,
        projection: projection, createServer: createServer, createStore: createStore, createBackend: createBackend,
        pageFetch: pageFetch, mountOptions: mountOptions, start: start });
}));
