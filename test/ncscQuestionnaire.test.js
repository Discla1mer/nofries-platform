'use strict';

// Structural/controller evidence only. This is not a browser or a SQL engine.
const { createNcscQuestionnaireMetadata } = require('../api/shared/ncscQuestionnaireMetadata');
const clientModule = require('../api/shared/protectedAssets/ncscAssessmentClient');
const { createAcceptedNcscFrameworkProfile } = require('../api/shared/assessmentEngine/ncscAcceptedFrameworkProfile');
const { ACCEPTED_PROFILE_REF } = require('../api/shared/assessmentEngine/ncscAssessmentEvaluator');
const { createNcscAssessmentHandlers } = require('../api/shared/ncscAssessmentHandlers');
const { createNcscAssessmentService, normaliseNcscCommand, projectNcscDetail, projectNcscSummary,
    NcscAssessmentError } = require('../api/shared/ncscAssessmentService');
const { makeVersion, stableIntent } = require('../api/shared/assessmentLifecycle/postgresNcscAssessmentStore');
const { ncscFixture, createClock, createContext, allResponses, createCommand, saveCommand,
    submitCommand, clone } = require('./fixtures/ncscAssessmentFixture');
const { goToQuestion, questionIndex } = require('./fixtures/questionNavigation');
const { createDom } = require('./fixtures/dashboardDom');

const PREFIX = '/api/dashboard/ncsc/assessments';
const metadata = () => createNcscQuestionnaireMetadata();
const pause = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const reply = (body, status = 200, headers = {}) => {
    const values = new Headers(headers);
    if (!values.has('content-type')) values.set('content-type', 'application/json; charset=utf-8');
    return new Response(JSON.stringify(body), { status, headers: values });
};

// Real normalization, domain transitions, DTOs, service and HTTP handlers. Only
// the repository's durable transaction is replaced here; the SQL journey is
// independently registered in integration/ncscAssessmentPostgres.js.
async function backend(options = {}) {
    const fixture = ncscFixture(options), clock = createClock(), context = await createContext(fixture.scope, clock);
    const versions = new Map(), receipts = new Map(), calls = [], records = [];
    let denied = false;
    // Optional plan allowance, enforced at submit like the SQL repository's product counter.
    const allowance = options.allowance ? { ...options.allowance } : null;
    const requireAccess = () => { if (denied) throw new NcscAssessmentError('ncsc_access_denied', 403); };
    const repository = {
        async listNcscAssessments(_context, page) {
            requireAccess(); const ids = [...versions.keys()].sort().filter(id => !page.afterAssessmentId || id > page.afterAssessmentId);
            const selected = ids.slice(0, page.limit);
            return { schemaVersion: 1, assessments: selected.map(id => projectNcscSummary(versions.get(id))),
                nextAfterAssessmentId: ids.length > selected.length ? selected.at(-1) : null,
                ...(allowance ? { submissionAllowance: { ...allowance } } : {}) };
        },
        async readNcscAssessment(_context, selector) {
            requireAccess(); const value = versions.get(selector.assessmentId);
            if (!value) throw new NcscAssessmentError('ncsc_not_found', 404);
            return { schemaVersion: 1, assessment: projectNcscDetail(value) };
        },
        async executeNcscAssessment(current, input) {
            requireAccess(); const command = normaliseNcscCommand(input), intent = stableIntent(current, command);
            const digest = JSON.stringify(intent), receipt = receipts.get(command.idempotencyKey);
            if (receipt) {
                if (receipt.digest !== digest) throw new NcscAssessmentError('ncsc_idempotency_conflict', 409);
                return clone(receipt.value);
            }
            if (allowance && command.action === 'submit') {
                if (allowance.used >= allowance.limit) throw new NcscAssessmentError('ncsc_quota_exceeded', 409);
                allowance.used += 1;
            }
            const value = makeVersion(intent, command.idempotencyKey, versions.get(command.assessmentId) || null,
                fixture.state.tenantAggregate, clock.now());
            versions.set(command.assessmentId, value);
            const result = { schemaVersion: 1, action: command.action, assessment: projectNcscDetail(value) };
            receipts.set(command.idempotencyKey, { digest, value: result }); records.push(clone(command));
            return clone(result);
        }
    };
    const service = createNcscAssessmentService({ repository, requestContext: { resolve: async () => context } });
    const handlers = createNcscAssessmentHandlers({ service, guardMutation: async () => true });
    const fetch = jest.fn(async (url, init) => {
        calls.push({ url, init: { ...init, body: init.body } });
        const parsed = new URL(url, 'https://synthetic.invalid');
        const request = { method: init.method || 'GET', query: Object.fromEntries(parsed.searchParams),
            ...(init.body === undefined ? {} : { body: JSON.parse(init.body) }) };
        const relative = decodeURIComponent(parsed.pathname.slice(PREFIX.length).replace(/^\//, ''));
        const response = await handlers.handleRequest(request, relative);
        return reply(response.body, response.status, response.headers);
    });
    return { client: clientModule.createClient({ metadata: metadata(), fetch }), fetch, calls, records,
        versions, receipts, context, repository, handlers, clock, organisationId: fixture.scope.organisationId, allowance,
        deny: () => { denied = true; },
        execute: command => repository.executeNcscAssessment(context, command) };
}

function expectFrozen(value) {
    if (value && typeof value === 'object') {
        expect(Object.isFrozen(value)).toBe(true);
        Object.values(value).forEach(expectFrozen);
    }
}

describe('accepted questionnaire metadata and closed browser client', () => {
    test('presentation text, references, options and relationships derive from the accepted factory', () => {
        const source = createAcceptedNcscFrameworkProfile(), display = metadata();
        expect(display.profileRef).toEqual(ACCEPTED_PROFILE_REF);
        expect(display).toMatchObject({ schemaVersion: 1, moduleId: 'cyber_security', title: source.profile.title,
            description: source.profile.description, attribution: source.statements.attribution,
            claim: source.statements.claim, limitations: source.statements.limitations });
        const licensed = source.sources.find(item => item.licenceUrl);
        expect(display.licence).toEqual({ label: licensed.licence, url: licensed.licenceUrl });
        for (const [collection, fields] of [['domains', ['id', 'order', 'title', 'guidance']],
            ['controls', ['id', 'domainId', 'order', 'title', 'guidance']],
            ['questions', ['id', 'controlId', 'order', 'prompt', 'guidance', 'responseOptionIds']],
            ['responseOptions', ['id', 'label', 'applicable']]]) {
            const canonical = collection === 'questions' ? display[collection].map(({ smallBusiness, ...row }) => row) : display[collection];
            expect(canonical).toEqual(source[collection].map(row => ({
                ...Object.fromEntries(fields.map(field => [field, row[field]])),
                ...(collection === 'questions' ? { sources: row.sourceIds.map(id => {
                    const reference = source.sources.find(item => item.id === id);
                    return { id: reference.id, title: reference.title, url: reference.url, lastVerifiedAt: reference.lastVerifiedAt };
                }) } : {})
            })));
        }
        expectFrozen(display); expect(metadata()).toEqual(display); expect(metadata()).not.toBe(display);
        expect(JSON.stringify(display)).not.toMatch(/implementationFactor|"weight"|"sourceIds"|sourceReferences|specificationDocument/);
    });

    test('closed client traverses actual handler create/save/clear/list/read/submit envelopes', async () => {
        const h = await backend(), id = 'assessment:a_b.1-2';
        const created = await h.client.create(createCommand(id));
        expect(created).toMatchObject({ schemaVersion: 1, action: 'create', assessment: { assessmentId: id, revision: 0 } });
        const saved = await h.client.save(saveCommand(id, 0, 'save-one', allResponses().slice(0, 2)));
        expect(saved.assessment.progress.answered).toBe(2);
        const cleared = await h.client.save(saveCommand(id, 1, 'clear-one', [{ itemId: allResponses()[0].itemId, optionId: null, rationale: null }]));
        expect(cleared.assessment.progress.answered).toBe(1);
        await h.client.save(saveCommand(id, 2, 'complete', allResponses('unknown')));
        const submitted = await h.client.submit(submitCommand(id, 3, 'submit-one'));
        expect(submitted.assessment).toMatchObject({ status: 'submitted', revision: 4,
            submission: { revision: 4, evaluation: { provenance: { assessmentRevision: 'rev-4' } } } });
        expect(await h.client.read(id)).toEqual({ schemaVersion: 1, assessment: submitted.assessment });
        expect((await h.client.list()).assessments[0]).toEqual(projectNcscSummary(h.versions.get(id)));
        expect(h.calls.every(({ url, init }) => url.startsWith(PREFIX) && init.credentials === 'same-origin' &&
            init.cache === 'no-store' && init.redirect === 'error')).toBe(true);
        const bodies = h.calls.filter(row => row.init.body).map(row => JSON.parse(row.init.body));
        expect(Object.keys(bodies[0]).sort()).toEqual(['assessmentId', 'expectedRevision', 'idempotencyKey', 'payload']);
        bodies.slice(1).forEach(body => expect(Object.keys(body).sort()).toEqual(['expectedRevision', 'idempotencyKey', 'payload']));
        expect(h.calls[1].url).toBe(`${PREFIX}/${encodeURIComponent(id)}/save`);
        expectFrozen(submitted);
    });

    test('inputs are detached synchronously and the client never invents or automatically retries a command key', async () => {
        const h = await backend(), pending = deferred(), command = createCommand();
        const fetch = jest.fn(async (...args) => { await pending.promise; return h.fetch(...args); });
        const client = clientModule.createClient({ metadata: metadata(), fetch });
        const request = client.create(command);
        command.assessmentId = 'changed'; command.idempotencyKey = 'changed'; command.payload.scopePopulation.description = 'changed';
        pending.resolve(); const result = await request;
        expect(result.assessment.assessmentId).toBe('assessment-a');
        expect(result.assessment.scopePopulation.description).toBe('Synthetic office and cloud services.');
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(JSON.parse(fetch.mock.calls[0][1].body).idempotencyKey).toBe('create-a');
    });

    test.each(['\u0000', '\uD800', '\uDC00', '', ' \n\t', 'x'.repeat(4001)])('client rejects invalid text before fetch %#', async text => {
        const fetch = jest.fn(), client = clientModule.createClient({ metadata: metadata(), fetch });
        const commands = [createCommand('assessment-a', 'create-a', text), saveCommand('assessment-a', 0, 'save-a',
            [{ itemId: allResponses()[0].itemId, optionId: 'not_applicable', rationale: { text } }])];
        for (const command of commands) {
            await expect(client[command.action](command)).rejects.toMatchObject({ code: 'ncsc_input_invalid' });
        }
        expect(fetch).not.toHaveBeenCalled();
    });

    test('client byte accounting agrees with the server for exact bounds, escapes, digit widths and valid Unicode', async () => {
        const h = await backend();
        for (const text of ['Māori e\u0301 界 \uD83D\uDE80\n\t\b\f\u0001\\u0000', '\uD83D\uDE80'.repeat(2000)]) {
            const command = createCommand('assessment-a', 'create-a', text);
            expect(h.client.normaliseCommand(command)).toEqual(normaliseNcscCommand(command));
            expect(h.client.commandByteLength(command)).toBe(Buffer.byteLength(JSON.stringify(normaliseNcscCommand(command)), 'utf8'));
        }
        const rows = allResponses('not_applicable'); rows.forEach(row => { row.rationale.text = 'x'.repeat(4000); });
        const command = saveCommand('assessment-a', 99, 'key-for-bounds', rows);
        let remaining = 65536 - Buffer.byteLength(JSON.stringify(command), 'utf8');
        for (const row of rows) { const extra = Math.min(remaining, 4000); row.rationale.text = 'é'.repeat(extra) + 'x'.repeat(4000 - extra); remaining -= extra; }
        expect(remaining).toBe(0); expect(h.client.commandByteLength(command)).toBe(65536);
        expect(h.client.normaliseCommand(command)).toEqual(normaliseNcscCommand(command));
        const wider = { ...command, expectedRevision: 100 };
        expect(h.client.commandByteLength(wider)).toBe(65537);
        expect(() => h.client.normaliseCommand(wider)).toThrow(); expect(() => normaliseNcscCommand(wider)).toThrow();
        expect(h.client.commandByteLength({ ...command, expectedRevision: 9 }) + 1).toBe(h.client.commandByteLength({ ...command, expectedRevision: 10 }));
        rows.forEach(row => { row.rationale.text = '界'.repeat(4000); });
        expect(h.client.commandByteLength(command)).toBeGreaterThan(65536);
    });

    test.each(['ncsc_unavailable', 'ncsc_outcome_ambiguous'])('every mutation 503 is uncertain and never automatically retried: %s', async code => {
        const fetch = jest.fn(async () => reply({ code }, 503)), client = clientModule.createClient({ metadata: metadata(), fetch });
        await expect(client.create(createCommand())).rejects.toMatchObject({ code, statusCode: 503, ambiguous: true });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    test.each([
        ['HTML', () => new Response('<html>private text</html>', { headers: { 'content-type': 'text/html' } })],
        ['malformed JSON', () => new Response('{', { headers: { 'content-type': 'application/json' } })],
        ['unknown error', () => reply({ code: 'private_arbitrary_error', message: 'secret-canary' }, 500)],
        ['unexpected status', () => reply({ schemaVersion: 1 }, 202)],
        ['transport rejection', () => { throw new Error('secret-canary'); }]
    ])('malformed mutation outcome is generic, uncertain and contains no arbitrary server message: %s', async (_name, response) => {
        const fetch = jest.fn(async () => response()), client = clientModule.createClient({ metadata: metadata(), fetch });
        await expect(client.create(createCommand())).rejects.toMatchObject({ code: 'ncsc_unavailable', ambiguous: true });
        try { await client.create(createCommand()); } catch (error) { expect(error.message).not.toMatch(/secret-canary|private text|private_arbitrary_error/); }
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    test('caller routes, unknown fields and invalid list controls fail before transport', async () => {
        const fetch = jest.fn(), client = clientModule.createClient({ metadata: metadata(), fetch });
        for (const id of ['../other', 'id/path', 'https://foreign.invalid', 'é', 'a'.repeat(121)]) await expect(client.read(id)).rejects.toBeDefined();
        for (const limit of [0, 101, '50', 1.1]) await expect(client.list({ limit })).rejects.toBeDefined();
        await expect(client.create({ ...createCommand(), tenantId: 'foreign' })).rejects.toBeDefined();
        expect(fetch).not.toHaveBeenCalled();
    });

    test('short list pages preserve their server cursor and support the maximum summary count', async () => {
        const h = await backend(); await h.execute(createCommand());
        const first = (await h.client.list()).assessments[0];
        const page = { schemaVersion: 1, assessments: [first], nextAfterAssessmentId: first.assessmentId };
        const fetch = jest.fn(async () => reply(page)), client = clientModule.createClient({ metadata: metadata(), fetch });
        expect((await client.list()).nextAfterAssessmentId).toBe(first.assessmentId);
        page.assessments = []; page.nextAfterAssessmentId = null;
        await client.list({ limit: 100, afterAssessmentId: first.assessmentId });
        const url = new URL(fetch.mock.calls[1][0], 'https://synthetic.invalid');
        expect(Object.fromEntries(url.searchParams)).toEqual({ limit: '100', afterAssessmentId: first.assessmentId });
        page.assessments = Array.from({ length: 100 }, (_, index) => ({ ...first, assessmentId: `assessment-${String(index).padStart(3, '0')}` }));
        page.nextAfterAssessmentId = null;
        expect((await client.list({ limit: 100 })).assessments).toHaveLength(100);
    });

    test('received detail can exceed the command budget after valid separate saves', async () => {
        const h = await backend(); await h.execute(createCommand());
        const rows = allResponses('not_applicable'); rows.forEach(row => { row.rationale.text = '界'.repeat(4000); });
        for (let start = 0, revision = 0; start < rows.length; start += 4, revision += 1) {
            await h.execute(saveCommand('assessment-a', revision, `batch-${revision}`, rows.slice(start, start + 4)));
        }
        const detail = await h.client.read('assessment-a');
        expect(Buffer.byteLength(JSON.stringify(detail), 'utf8')).toBeGreaterThan(65536);
        expect(detail.assessment.responses.map(row => row.rationale.text)).toEqual(rows.map(row => row.rationale.text));
    });

    test.each([
        ['foreign identity', value => { value.assessment.assessmentId = 'foreign'; }],
        ['profile mismatch', value => { value.assessment.profileRef.sourceCatalogueSha256 = 'f'.repeat(64); }],
        ['unsafe revision', value => { value.assessment.revision = 129; }],
        ['bad digest', value => { value.assessment.revisionSha256 = 'bad'; }],
        ['unknown status', value => { value.assessment.status = 'approved'; }],
        ['bad timestamp', value => { value.assessment.updatedAt = '2026-02-30T00:00:00.000Z'; }],
        ['progress inconsistency', value => { value.assessment.progress.answered = 999; }],
        ['private envelope', value => { value.assessment.membership = { secret: 'private' }; }]
    ])('invalid consumed response field is refused: %s', async (_name, mutate) => {
        const h = await backend(), value = await h.execute(createCommand()); delete value.action;
        mutate(value);
        const client = clientModule.createClient({ metadata: metadata(), fetch: async () => reply(value) });
        await expect(client.read('assessment-a')).rejects.toMatchObject({ code: 'ncsc_unavailable' });
    });
});

function interactiveDom() {
    const dom = createDom(), create = dom.document.createElement;
    dom.document.createElement = tag => {
        const element = create(tag);
        Object.defineProperty(element, 'id', { get: () => element.getAttribute('id') || '', set: value => element.setAttribute('id', value) });
        element.removeChild = child => { const index = element.children.indexOf(child); if (index >= 0) element.children.splice(index, 1); child.parentElement = null; return child; };
        element.contains = child => element === child || element.children.some(item => item.contains ? item.contains(child) : item === child);
        element.setSelectionRange = (start, end) => { element.selectionStart = start; element.selectionEnd = end; };
        if (tag === 'dialog') {
            element.showModal = jest.fn(() => { element.open = true; dom.document.modal = element; });
            element.close = jest.fn(() => { element.open = false; if (dom.document.modal === element) dom.document.modal = null; });
        }
        return element;
    };
    dom.root = dom.document.createElement('div');
    dom.document.getElementById = id => dom.root.querySelectorAll('[id]').find(element => element.id === id) || null;
    return dom;
}
const byId = (ui, id) => ui.root.querySelectorAll('[id]').find(element => element.id === id);
const savedActions = ui => ui.root.querySelector('.ncsc-assessment-list')?.querySelectorAll('button') || [];
const control = (ui, label) => ui.root.querySelectorAll('button').find(element => element.textContent === label);
function event(element, name) {
    if (!element) throw new Error(`Missing ${name} control`);
    for (const handler of element.events[name] || []) handler({ currentTarget: element, target: element, preventDefault() {} });
}
function enter(element, value) { element.value = value; event(element, 'input'); }
// The save status names a time, not a revision, so wait for the save command
// that produces revision n to be recorded and acknowledged in the UI.
function savedRevision(ui, h, n) {
    return until(() => h.records.some(row => row.action === 'save' && row.expectedRevision === n - 1) &&
        ui.root.textContent.includes('Your progress is saved. Last saved '), 'saved revision ' + n);
}
async function until(predicate, label = 'UI state') {
    const end = Date.now() + 4000;
    while (!predicate() && Date.now() < end) await pause();
    expect(Boolean(predicate())).toBe(true);
}
const currentQuestion = ui => questionIndex(ui.root, metadata().questions);
const navigate = (ui, index) => goToQuestion(ui.root, metadata().questions, index);
// #441 M1-13: the board summary opens with the on-screen top gaps; strip that
// section to compare the rest with the answers-only summary.
function withoutTopGaps(text) { return text.replace(/\nWhat needs attention first:(\n\d+\. [^\n]*)+\n/, ''); }

function choose(ui, index, option, rationale) {
    navigate(ui, index);
    const id = metadata().questions[index].id, input = byId(ui, `ncsc-answer-${id}-${option}`);
    input.checked = true; event(input, 'change');
    if (rationale !== undefined) enter(byId(ui, `ncsc-rationale-${id}`), rationale);
}
// Automatic saving and moving on are off unless a test asks for them, so timing on a loaded
// machine cannot add saves to tests about other behaviour.
function mountUi(h, settings = {}) {
    const renderer = require('../api/shared/protectedAssets/ncscQuestionnaire');
    const dom = settings.dom || interactiveDom(); let sequence = 0;
    const controller = renderer.mount(dom.root, { metadata: metadata(), client: settings.client || h.client, organisationId: h.organisationId,
        presentationMode: 'editable', generation: {}, window: dom.window, autosaveIdleMs: 0, autoAdvanceMs: 0,
        createId: () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`, ...settings });
    return { ...dom, controller };
}
// Final submission is reached only through the review step's explicit confirmation.
function confirmSubmit(ui) {
    const dialog = ui.root.querySelector('.ncsc-submit-dialog');
    if (!dialog) return false;
    const submit = Array.from(dialog.querySelectorAll('button')).find(button => button.textContent === 'Submit');
    submit.click();
    return true;
}
function submitUi(ui) {
    control(ui, 'Review and submit').click();
    control(ui, 'Save and submit assessment').click();
    confirmSubmit(ui);
}
async function createInUi(h, options = {}) {
    const ui = mountUi(h, options); await until(() => control(ui, 'Start an assessment'));
    control(ui, 'Change scope').click(); enter(byId(ui, 'ncsc-scope'), '  Synthetic declared cloud scope.\n  ');
    control(ui, 'Create assessment').click(); await until(() => control(ui, 'Save progress'));
    return ui;
}
async function resumeUi(h, options = {}) {
    const ui = mountUi(h, options); await until(() => savedActions(ui).length > 0);
    savedActions(ui)[0].click();
    await until(() => byId(ui, 'ncsc-question-text')); return ui;
}

describe('saved assessment list pagination and resume', () => {
    test.each(['saved', 'submitted'])('D-037 an older assessment %s again leads the loaded list', async action => {
        const h = await backend();
        await h.execute(createCommand('assessment-z', 'create-a'));
        h.clock.advance(1000);
        await h.execute(createCommand('assessment-b', 'create-b'));
        h.clock.advance(1000);
        await h.execute(saveCommand('assessment-z', 0, 'save-a', allResponses()));
        if (action === 'submitted') {
            h.clock.advance(1000);
            await h.execute(submitCommand('assessment-z', 1, 'submit-a'));
        }
        const ui = mountUi(h);
        try {
            await until(() => savedActions(ui).length === 2);
            expect(savedActions(ui).map(button => button.dataset.assessmentId)).toEqual(['assessment-z', 'assessment-b']);
            expect(ui.root.textContent).toContain('Most recently saved or submitted first');
            expect(h.calls).toHaveLength(1);
        } finally { ui.controller.destroy(); }
    });

    async function paginationFocusFixture(options = {}) {
        const h = await backend(), gate = deferred();
        for (const id of ['assessment-first', 'assessment-hidden', 'assessment-next']) {
            await h.execute(createCommand(id, 'seed-' + id));
        }
        h.clock.advance(1000);
        await h.execute(saveCommand('assessment-next', 0, 'recent-next', allResponses().slice(0, 1)));
        let hold = true;
        const list = jest.fn(async input => {
            if (input.afterAssessmentId && hold) { hold = false; await gate.promise; }
            return h.client.list({ ...input, limit: input.afterAssessmentId ? 2 : 1 });
        });
        const ui = mountUi(h, { ...options, client: { ...h.client, list } });
        await until(() => savedActions(ui).length === 1);
        return { h, ui, gate, list };
    }

    test.each(['editable', 'read-only'])('pagination focus follows the first newly visible %s record', async presentationMode => {
        const { h, ui, gate, list } = await paginationFocusFixture({ presentationMode });
        try {
            enter(byId(ui, 'ncsc-assessment-search'), 'assessment-next');
            const filter = byId(ui, 'ncsc-assessment-status'); filter.value = 'unfinished'; event(filter, 'change');
            const more = control(ui, 'Load more assessments'); more.focus(); more.click(); more.click();
            expect(list).toHaveBeenCalledTimes(2);
            expect(control(ui, 'Load more assessments').disabled).toBe(true);
            gate.resolve(); await until(() => savedActions(ui).length === 1);
            expect(ui.document.activeElement === savedActions(ui)[0]).toBe(true);
            expect(byId(ui, 'ncsc-assessment-search').value).toBe('assessment-next');
            expect(byId(ui, 'ncsc-assessment-status').value).toBe('unfinished');
            expect(h.calls.map(call => call.url)).toEqual([PREFIX + '?limit=1', PREFIX + '?limit=2&afterAssessmentId=assessment-first']);
            expect(h.calls.every(call => call.init.method === 'GET')).toBe(true);
            expect(h.records).toHaveLength(4);
        } finally { gate.resolve(); ui.controller.destroy(); }
    });

    test('pagination focus returns to search when the last page adds no matching rows', async () => {
        const { h, ui, gate } = await paginationFocusFixture();
        try {
            enter(byId(ui, 'ncsc-assessment-search'), 'absent-reference');
            const more = control(ui, 'Load more assessments'); more.focus(); more.click();
            gate.resolve(); await until(() => !control(ui, 'Load more assessments'));
            expect(savedActions(ui)).toHaveLength(0);
            expect(ui.document.activeElement === byId(ui, 'ncsc-assessment-search')).toBe(true);
            expect(byId(ui, 'ncsc-assessment-search').value).toBe('absent-reference');
            expect(h.records).toHaveLength(4);
        } finally { gate.resolve(); ui.controller.destroy(); }
    });

    test('failed pagination returns focus to its retryable More control without changing the cursor', async () => {
        const { h, ui, gate, list } = await paginationFocusFixture();
        try {
            const more = control(ui, 'Load more assessments'); more.focus(); more.click();
            gate.reject({ code: 'ncsc_unavailable', statusCode: 503 });
            await until(() => control(ui, 'Load more assessments')?.disabled === false);
            expect(ui.document.activeElement === control(ui, 'Load more assessments')).toBe(true);
            expect(savedActions(ui)).toHaveLength(1);
            expect(ui.root.querySelector('.ncsc-status').textContent).not.toBe('');
            control(ui, 'Load more assessments').click();
            await until(() => savedActions(ui).length === 3);
            expect(list.mock.calls.slice(1).map(([input]) => input.afterAssessmentId)).toEqual(['assessment-first', 'assessment-first']);
            expect(h.calls.every(call => call.init.method === 'GET')).toBe(true);
            expect(h.records).toHaveLength(4);
        } finally { ui.controller.destroy(); }
    });

    test.each(['outside', 'search', 'existing action', 'details', 'away then heading'])('pagination does not take focus after movement to %s', async destination => {
        const { ui, gate } = await paginationFocusFixture();
        try {
            const more = control(ui, 'Load more assessments'); more.focus(); more.click();
            const heading = byId(ui, 'ncsc-title');
            // This structural DOM has no native blur dispatch; emulate that event.
            event(heading, 'blur');
            let target;
            if (destination === 'outside' || destination === 'away then heading') target = ui.document.createElement('button');
            else if (destination === 'search') target = byId(ui, 'ncsc-assessment-search');
            else if (destination === 'details') target = ui.root.querySelector('.ncsc-assessment-list').querySelector('summary');
            else target = savedActions(ui)[0];
            target.focus();
            if (destination === 'away then heading') { heading.focus(); target = heading; }
            gate.resolve(); await until(() => savedActions(ui).length === 3);
            expect(ui.document.activeElement === (target.id ? byId(ui, target.id) : target)).toBe(true);
        } finally { gate.resolve(); ui.controller.destroy(); }
    });

    test('denied pagination clears the list without focusing a saved record or retry', async () => {
        const { ui, gate } = await paginationFocusFixture();
        try {
            const more = control(ui, 'Load more assessments'); more.focus(); more.click();
            gate.reject({ code: 'ncsc_access_denied', statusCode: 403 });
            await until(() => ui.root.textContent.includes('This assessment is not available.'));
            expect(savedActions(ui)).toHaveLength(0);
            expect(control(ui, 'Load more assessments')).toBeUndefined();
            expect(ui.document.activeElement === byId(ui, 'ncsc-title')).toBe(true);
        } finally { ui.controller.destroy(); }
    });

    test('returning after incomplete submission validation reloads the list and preserves the saved answers', async () => {
        const h = await backend(), ui = await createInUi(h);
        try {
            choose(ui, 0, 'yes'); choose(ui, 1, 'partial');
            control(ui, 'Save progress').click(); await savedRevision(ui, h, 1);
            const saved = clone(h.records), assessmentId = h.records[0].assessmentId;
            submitUi(ui);
            expect(ui.root.querySelector('.ncsc-errors').querySelectorAll('a')).toHaveLength(12);
            const requests = h.calls.length;
            control(ui, 'Back to assessments').click();
            await until(() => savedActions(ui).length === 1);
            expect(ui.root.textContent).not.toContain('Loading assessments.');
            expect(ui.root.textContent).not.toContain('Please check these answers');
            expect(ui.root.querySelector('.ncsc-errors').hidden).toBe(true);
            expect(h.calls.slice(requests).map(call => [call.init.method, call.url])).toEqual([['GET', PREFIX + '?limit=50']]);
            expect(h.records).toEqual(saved);
            savedActions(ui)[0].click(); await until(() => byId(ui, 'ncsc-question-text'));
            expect(h.calls.at(-1).url).toBe(PREFIX + '/' + assessmentId);
            expect(ui.root.textContent).toContain('2 of 14 answered');
            expect(ui.root.textContent).not.toContain('Please check these answers');
            expect(h.records).toEqual(saved);
        } finally { ui.controller.destroy(); }
    });

    test('#1148: Create assessment sits in a bar that stays in view while the scope is built', async () => {
        const h = await backend(), ui = mountUi(h);
        try {
            await until(() => control(ui, 'Start an assessment'));
            control(ui, 'Change scope').click();
            const bar = control(ui, 'Create assessment').parentElement;
            expect(bar.className).toBe('ncsc-actions ncsc-create-actions');
            expect(ui.root.querySelector('.ncsc-scope-builder')).not.toBeNull();
        } finally { ui.controller.destroy(); }
    });
    test('#1148: the sticky bar style keeps the bar on screen', () => {
        const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'app', 'dashboard.css'), 'utf8');
        expect(css).toMatch(/\.ncsc-create-actions \{ position: sticky; bottom: 0;/);
    });
    test('returning from invalid empty scope clears validation without creating an assessment', async () => {
        const h = await backend(), ui = mountUi(h);
        try {
            await until(() => control(ui, 'Start an assessment'));
            control(ui, 'Change scope').click(); control(ui, 'Create assessment').click();
            expect(ui.root.querySelector('.ncsc-errors').hidden).toBe(false);
            control(ui, 'Back to assessments').click();
            await until(() => ui.root.textContent.includes('No saved assessments yet.'));
            expect(ui.root.textContent).not.toContain('Please check these answers');
            expect(ui.root.querySelector('.ncsc-errors').hidden).toBe(true);
            expect(h.records).toHaveLength(0);
            expect(h.calls.every(call => call.init.method === 'GET')).toBe(true);
        } finally { ui.controller.destroy(); }
    });

    test('search and status combine without reads, preserve focus, recover from no matches and resume the exact record', async () => {
        const h = await backend();
        await h.execute(createCommand('assessment-draft', 'seed-draft'));
        await h.execute(createCommand('assessment-submitted', 'seed-submitted'));
        await h.execute(saveCommand('assessment-submitted', 0, 'save-submitted', allResponses()));
        await h.execute(submitCommand('assessment-submitted', 1, 'submit-record'));
        const ui = mountUi(h); await until(() => savedActions(ui).length === 2);
        const search = byId(ui, 'ncsc-assessment-search'), filter = byId(ui, 'ncsc-assessment-status');
        expect(savedActions(ui).map(button => button.textContent)).toEqual(['Continue assessment', 'View results']);
        expect(Array.from(ui.root.querySelectorAll('.dashboard-badge')).map(badge => badge.textContent)).toEqual(['Not started', 'Submitted']);
        search.focus(); enter(search, ' ASSESSMENT-SUBMITTED ');
        expect(savedActions(ui).map(button => button.textContent)).toEqual(['View results']);
        expect(ui.document.activeElement).toBe(search);
        filter.value = 'unfinished'; event(filter, 'change');
        expect(savedActions(ui)).toHaveLength(0);
        expect(ui.root.querySelector('.ncsc-assessment-empty').hidden).toBe(false);
        expect(ui.root.textContent).toContain('0 of 2 assessments');
        control(ui, 'Clear filters').click();
        expect(search.value).toBe(''); expect(filter.value).toBe('all');
        expect(ui.document.activeElement).toBe(search); expect(savedActions(ui)).toHaveLength(2);
        enter(search, projectNcscSummary([...h.versions.values()][0]).createdAt.slice(0, 10));
        expect(savedActions(ui)).toHaveLength(2);
        filter.value = 'submitted'; event(filter, 'change');
        expect(savedActions(ui)).toHaveLength(1); expect(h.calls).toHaveLength(1);
        savedActions(ui)[0].click(); await until(() => Boolean(byId(ui, 'ncsc-question-text')));
        expect(h.calls.at(-1).url).toBe(PREFIX + '/assessment-submitted');
        expect(h.calls.every(call => call.init.method === 'GET')).toBe(true);
        expect(h.records).toHaveLength(4); ui.controller.destroy();
    });

    test('search matches displayed NZ dates and scope without requests or writes', async () => {
        const h = await backend();
        await h.execute(createCommand('assessment-office', 'seed-office', 'Wellington office and cloud services.'));
        h.clock.advance(86400000);
        await h.execute(createCommand('assessment-warehouse', 'seed-warehouse', 'Christchurch warehouse laptops.'));
        h.clock.advance(86400000);
        await h.execute(saveCommand('assessment-warehouse', 0, 'save-warehouse', allResponses().slice(0, 2)));
        const ui = mountUi(h);
        try {
            await until(() => savedActions(ui).length === 2);
            const search = byId(ui, 'ncsc-assessment-search');
            // The list is ordered most recently saved first (#219), so find the warehouse card by id rather than position.
            const warehouseCard = byId(ui, 'ncsc-assessment-open-assessment-warehouse').closest('.ncsc-assessment-card');
            const displayedDate = warehouseCard.querySelector('h3').textContent.replace('Assessment started ', '');
            const lastSaved = warehouseCard.querySelector('.ncsc-assessment-date').textContent.replace('Last saved ', '');
            search.focus();
            for (const query of [' WAREHOUSE ', displayedDate, lastSaved]) {
                enter(search, query);
                expect(savedActions(ui).map(button => button.dataset.assessmentId)).toEqual(['assessment-warehouse']);
                expect(ui.document.activeElement).toBe(search);
            }
            const filter = byId(ui, 'ncsc-assessment-status');
            filter.value = 'submitted'; event(filter, 'change');
            expect(savedActions(ui)).toHaveLength(0);
            control(ui, 'Clear filters').click();
            expect(savedActions(ui)).toHaveLength(2);
            expect(search.value).toBe(''); expect(ui.document.activeElement).toBe(search);
            expect(h.calls).toHaveLength(1);
            expect(h.calls[0].init.method).toBe('GET');
            expect(h.records).toHaveLength(3);
        } finally { ui.controller.destroy(); }
    });

    test('submitted filter with no submitted records names that empty state', async () => {
        const h = await backend();
        await h.execute(createCommand('assessment-draft', 'seed-draft'));
        const ui = mountUi(h); await until(() => savedActions(ui).length === 1);
        const filter = byId(ui, 'ncsc-assessment-status');
        filter.value = 'submitted'; event(filter, 'change');
        expect(savedActions(ui)).toHaveLength(0);
        expect(ui.root.textContent).toContain('No submitted assessments yet. Results appear here once an assessment is submitted.');
        expect(ui.root.textContent).not.toContain('No assessments match your search and status.');
        filter.value = 'all'; event(filter, 'change');
        enter(byId(ui, 'ncsc-assessment-search'), 'missing-record');
        expect(ui.root.textContent).toContain('No assessments match your search and status.');
        expect(h.calls.every(call => call.init.method === 'GET')).toBe(true);
        ui.controller.destroy();
    });

    test('filters persist through pagination and disclose the loaded-record boundary', async () => {
        const h = await backend();
        const ids = ['assessment-first', 'assessment-next'];
        for (const id of ids) await h.execute(createCommand(id, 'seed-' + id));
        const list = jest.fn(input => h.client.list({ ...input, limit: 1 }));
        const ui = mountUi(h, { client: { ...h.client, list } }); await until(() => savedActions(ui).length === 1);
        enter(byId(ui, 'ncsc-assessment-search'), 'assessment-next');
        const filter = byId(ui, 'ncsc-assessment-status'); filter.value = 'unfinished'; event(filter, 'change');
        expect(savedActions(ui)).toHaveLength(0);
        expect(ui.root.textContent).toContain('Search applies to assessments shown so far.');
        control(ui, 'Load more assessments').click(); await until(() => savedActions(ui).length === 1);
        expect(byId(ui, 'ncsc-assessment-search').value).toBe('assessment-next');
        expect(byId(ui, 'ncsc-assessment-status').value).toBe('unfinished');
        expect(ui.root.textContent).toContain('1 of 2 assessments');
        expect(ui.root.textContent).not.toContain('Search applies to assessments shown so far.');
        expect(h.calls).toHaveLength(2);
        savedActions(ui)[0].click(); await until(() => Boolean(byId(ui, 'ncsc-question-text')));
        expect(h.calls.at(-1).url).toBe(PREFIX + '/assessment-next');
        expect(h.records).toHaveLength(2); ui.controller.destroy();
    });

    test('read-only saved cards offer viewing and never imply editing', async () => {
        const h = await backend(); await h.execute(createCommand());
        const ui = mountUi(h, { presentationMode: 'read-only' }); await until(() => savedActions(ui).length === 1);
        expect(savedActions(ui)[0].textContent).toBe('View assessment');
        expect(control(ui, 'Start an assessment')).toBeUndefined();
        expect(ui.root.querySelector('progress').value).toBe(0);
        expect(ui.root.querySelector('progress').max).toBe(14);
        ui.controller.destroy();
    });

    test('history restores a question without saving or losing an unsaved answer', async () => {
        const h = await backend(); await h.execute(createCommand());
        const onLocation = jest.fn();
        const ui = mountUi(h, { initialAssessmentId: 'assessment-a', initialQuestionIndex: 4, onLocation });
        try {
            await until(() => byId(ui, 'ncsc-question-text'));
            expect(currentQuestion(ui)).toBe(4);
            expect(onLocation).toHaveBeenLastCalledWith({ assessmentId: 'assessment-a', questionIndex: 4 });
            choose(ui, 4, 'yes');
            const calls = h.calls.length, notifications = onLocation.mock.calls.length;
            expect(ui.controller.showQuestion({ assessmentId: 'assessment-a', questionIndex: 2 })).toBe(true);
            expect(currentQuestion(ui)).toBe(2);
            expect(ui.controller.showQuestion({ assessmentId: 'assessment-a', questionIndex: 4 })).toBe(true);
            expect(byId(ui, 'ncsc-answer-' + metadata().questions[4].id + '-yes').checked).toBe(true);
            expect(onLocation).toHaveBeenCalledTimes(notifications);
            expect(h.calls).toHaveLength(calls);
            for (const location of [null, { assessmentId: 'foreign', questionIndex: 0 },
                { assessmentId: 'assessment-a', questionIndex: -1 }, { assessmentId: 'assessment-a', questionIndex: 14 }]) {
                expect(ui.controller.showQuestion(location)).toBe(false);
            }
        } finally { ui.controller.destroy(); }
    });

    test('an explicit saved target performs one fresh exact read without list/create/save/submit', async () => {
        const h = await backend();
        await h.execute(createCommand('assessment-target', 'seed-target', 'Synthetic exact target scope.'));
        await h.execute(createCommand('assessment-other', 'seed-other', 'Synthetic other scope.'));
        const ui = mountUi(h, { initialAssessmentId: 'assessment-target' });
        try {
            await until(() => byId(ui, 'ncsc-question-text'));
            expect(h.calls.map(call => call.url)).toEqual([PREFIX + '/assessment-target']);
            expect(h.calls.every(call => call.init.method === 'GET')).toBe(true);
            expect(h.records).toHaveLength(2);
            expect(ui.root.textContent).toContain('Synthetic exact target scope.');
            expect(ui.root.textContent).not.toContain('Synthetic other scope.');
        } finally { ui.controller.destroy(); }
    });
    test('a failed saved read retries only the selected record and ignores repeated clicks while loading', async () => {
        const h = await backend(), gate = deferred(), id = 'assessment-target';
        await h.execute(createCommand(id, 'seed-target', 'Synthetic exact retry scope.'));
        await h.execute(createCommand('assessment-other', 'seed-other', 'Synthetic other scope.'));
        const retained = clone(h.records), list = jest.fn(h.client.list);
        const read = jest.fn(async (...args) => {
            if (read.mock.calls.length === 1) throw new NcscAssessmentError('ncsc_unavailable', 503);
            await gate.promise; return h.client.read(...args);
        });
        const ui = mountUi(h, { client: { ...h.client, list, read }, initialAssessmentId: id });
        try {
            await until(() => control(ui, 'Retry loading this assessment'));
            expect(ui.root.textContent).toContain('The saved assessment could not be loaded.');
            expect(ui.root.textContent).not.toContain('unsent draft');
            expect(control(ui, 'Start an assessment')).toBeUndefined();
            expect(control(ui, 'Retry loading assessments')).toBeUndefined();
            const retry = control(ui, 'Retry loading this assessment'); retry.click(); retry.click();
            expect(read).toHaveBeenCalledTimes(2);
            expect(read.mock.calls.map(args => args[0])).toEqual([id, id]);
            expect(control(ui, 'Retry loading this assessment')).toBeUndefined();
            expect(ui.root.textContent).toContain('Loading the selected assessment.');
            expect(control(ui, 'Back to assessments')).toBeDefined();
            await pause(); expect(read).toHaveBeenCalledTimes(2);
            gate.resolve(); await until(() => byId(ui, 'ncsc-question-text'));
            retry.click(); await pause(); expect(read).toHaveBeenCalledTimes(2);
            expect(ui.root.textContent).toContain('Synthetic exact retry scope.');
            expect(ui.root.textContent).not.toContain('Synthetic other scope.');
            expect(ui.root.textContent).toMatch(/Last saved \d+ \w+ \d{4}, .+ NZ time\./); expect(ui.root.textContent).not.toMatch(/revision/i);
            expect(list).not.toHaveBeenCalled();
            expect(h.calls.map(call => call.url)).toEqual([PREFIX + '/' + id]);
            expect(h.calls.every(call => call.init.method === 'GET')).toBe(true);
            expect(h.records).toEqual(retained);
        } finally { gate.resolve(); ui.controller.destroy(); }
    });
    test('two selected-record failures keep explicit retries on the same saved record until success', async () => {
        const h = await backend(), id = 'assessment-target';
        await h.execute(createCommand(id, 'seed-target', 'Synthetic twice-unavailable saved scope.'));
        await h.execute(createCommand('assessment-other', 'seed-other', 'Synthetic unrelated saved scope.'));
        const retained = clone(h.records), list = jest.fn(h.client.list);
        const read = jest.fn(async (...args) => {
            if (read.mock.calls.length <= 2) throw new NcscAssessmentError('ncsc_unavailable', 503);
            return h.client.read(...args);
        });
        const ui = mountUi(h, { client: { ...h.client, list, read }, initialAssessmentId: id });
        try {
            await until(() => control(ui, 'Retry loading this assessment'));
            const firstRetry = control(ui, 'Retry loading this assessment');
            firstRetry.click();
            await until(() => control(ui, 'Retry loading this assessment') && read.mock.calls.length === 2);
            expect(ui.root.textContent).toContain('The saved assessment could not be loaded.');
            expect(control(ui, 'Start an assessment')).toBeUndefined();
            expect(control(ui, 'Retry loading assessments')).toBeUndefined();
            expect(control(ui, 'Back to assessments')).toBeDefined();
            firstRetry.click(); await pause();
            expect(read).toHaveBeenCalledTimes(2);
            control(ui, 'Retry loading this assessment').click();
            await until(() => byId(ui, 'ncsc-question-text'));
            expect(read.mock.calls.map(args => args[0])).toEqual([id, id, id]);
            expect(ui.root.textContent).toContain('Synthetic twice-unavailable saved scope.');
            expect(ui.root.textContent).not.toContain('Synthetic unrelated saved scope.');
            expect(ui.root.textContent).toMatch(/Last saved \d+ \w+ \d{4}, .+ NZ time\./); expect(ui.root.textContent).not.toMatch(/revision/i);
            expect(list).not.toHaveBeenCalled();
            expect(h.calls.map(call => call.url)).toEqual([PREFIX + '/' + id]);
            expect(h.calls.every(call => call.init.method === 'GET')).toBe(true);
            expect(h.records).toEqual(retained);
        } finally { ui.controller.destroy(); }
    });
    test.each([
        ['initial', 'success'], ['retry', 'success'], ['retry', 'denied']
    ])('Back cancels the pending %s read and ignores its older %s after new navigation', async (phase, outcome) => {
        const h = await backend(), gate = deferred(), id = 'assessment-target';
        const seeded = await h.execute(createCommand(id, 'seed-target', 'Synthetic stale saved scope.'));
        const retained = clone(h.records), list = jest.fn(h.client.list);
        const read = jest.fn(async () => {
            if (phase === 'retry' && read.mock.calls.length === 1) throw new NcscAssessmentError('ncsc_unavailable', 503);
            await gate.promise;
            if (outcome === 'denied') throw new NcscAssessmentError('ncsc_access_denied', 403);
            return { schemaVersion: 1, assessment: seeded.assessment };
        });
        const ui = mountUi(h, { client: { ...h.client, list, read }, initialAssessmentId: id });
        try {
            if (phase === 'retry') {
                await until(() => control(ui, 'Retry loading this assessment'));
                control(ui, 'Retry loading this assessment').click();
            }
            const signal = read.mock.calls.at(-1)[1].signal;
            const back = control(ui, 'Back to assessments'); back.click(); back.click();
            expect(signal.aborted).toBe(true);
            await until(() => control(ui, 'Start an assessment'));
            expect(list).toHaveBeenCalledTimes(1);
            control(ui, 'Change scope').click();
            enter(byId(ui, 'ncsc-scope'), 'New unsent scope after cancelling the read.');
            gate.resolve(); await pause(); await pause();
            expect(byId(ui, 'ncsc-scope').value).toBe('New unsent scope after cancelling the read.');
            expect(byId(ui, 'ncsc-question-text')).toBeUndefined();
            expect(ui.root.textContent).not.toContain('Synthetic stale saved scope.');
            expect(ui.root.textContent).not.toContain('This assessment is not available.');
            expect(list).toHaveBeenCalledTimes(1);
            expect(read).toHaveBeenCalledTimes(phase === 'retry' ? 2 : 1);
            expect(h.records).toEqual(retained);
        } finally { gate.resolve(); ui.controller.destroy(); }
    });
    test('disposing a pending saved-record retry aborts it and ignores its late response and old controls', async () => {
        const h = await backend(), gate = deferred(), id = 'assessment-target';
        const seeded = await h.execute(createCommand(id, 'seed-target', 'Synthetic disposed scope.'));
        const retained = clone(h.records), list = jest.fn(h.client.list);
        const read = jest.fn(async () => {
            if (read.mock.calls.length === 1) throw new NcscAssessmentError('ncsc_unavailable', 503);
            await gate.promise; return { schemaVersion: 1, assessment: seeded.assessment };
        });
        const ui = mountUi(h, { client: { ...h.client, list, read }, initialAssessmentId: id });
        try {
            await until(() => control(ui, 'Retry loading this assessment'));
            const retry = control(ui, 'Retry loading this assessment'); retry.click();
            const signal = read.mock.calls[1][1].signal, back = control(ui, 'Back to assessments');
            ui.controller.destroy(); expect(signal.aborted).toBe(true);
            retry.click(); back.click(); gate.resolve(); await pause(); await pause();
            expect(ui.root.textContent).toBe('');
            expect(read).toHaveBeenCalledTimes(2); expect(list).not.toHaveBeenCalled();
            expect(h.records).toEqual(retained);
        } finally { gate.resolve(); ui.controller.destroy(); }
    });
    test('a denied saved-record retry retains the access-denied view without list fallback or writes', async () => {
        const h = await backend(), id = 'assessment-target';
        await h.execute(createCommand(id, 'seed-target', 'Synthetic inaccessible scope.'));
        const retained = clone(h.records), list = jest.fn(h.client.list);
        const read = jest.fn(async (...args) => {
            if (read.mock.calls.length === 1) throw new NcscAssessmentError('ncsc_unavailable', 503);
            return h.client.read(...args);
        });
        const ui = mountUi(h, { client: { ...h.client, list, read }, initialAssessmentId: id });
        try {
            await until(() => control(ui, 'Retry loading this assessment'));
            const retry = control(ui, 'Retry loading this assessment'); h.deny(); retry.click();
            await until(() => ui.root.textContent.includes('This assessment is not available.'));
            retry.click(); await pause();
            expect(ui.root.textContent).not.toContain('Synthetic inaccessible scope.');
            expect(ui.root.querySelectorAll('button')).toHaveLength(0);
            expect(read).toHaveBeenCalledTimes(2); expect(list).not.toHaveBeenCalled();
            expect(h.records).toEqual(retained);
        } finally { ui.controller.destroy(); }
    });
    test.each(['missing', 'denied', 'wrong response', 'destroyed'])('an initial %s record cannot reveal another record or trigger a fallback mutation', async kind => {
        const h = await backend();
        await h.execute(createCommand('assessment-other', 'seed-other', 'Synthetic private other scope.'));
        const gate = deferred(); let reads = 0;
        const client = { ...h.client, read: async (...args) => {
            reads++;
            if (kind === 'destroyed') { await gate.promise; return h.client.read('assessment-other'); }
            if (kind === 'wrong response') return h.client.read('assessment-other');
            return h.client.read(...args);
        } };
        if (kind === 'denied') h.deny();
        const ui = mountUi(h, { client, initialAssessmentId: 'assessment-target' });
        try {
            if (kind === 'destroyed') { ui.controller.destroy(); gate.resolve(); }
            await until(() => reads === 1); for (let i = 0; i < 20; i++) await pause();
            expect(ui.root.textContent).not.toContain('Synthetic private other scope.');
            expect(byId(ui, 'ncsc-question-text')).toBeUndefined();
            expect(control(ui, 'Create assessment')).toBeUndefined();
            expect(h.records).toHaveLength(1);
            expect(h.calls.every(call => call.init.method === 'GET')).toBe(true);
            expect(h.calls.some(call => call.url === PREFIX + '?limit=50')).toBe(false);
            if (kind === 'destroyed') expect(ui.root.textContent).toBe('');
        } finally { ui.controller.destroy(); }
    });
    test.each(['', '../other', 'assessment/other', null, 42, 'a'.repeat(121)])('invalid initial read target %p fails before transport', async initialAssessmentId => {
        const h = await backend();
        expect(() => mountUi(h, { initialAssessmentId })).toThrow('ncsc_composition_required');
        expect(h.calls).toHaveLength(0); expect(h.records).toHaveLength(0);
    });
    test.each(['empty scope', 'discard scope'])('returning from %s during the initial list read reloads without getting stuck or accepting the stale page', async outcome => {
        const h = await backend(), gate = deferred(); let listReads = 0;
        const stalePage = await h.client.list();
        const client = { ...h.client, list: async (...args) => {
            listReads++;
            if (listReads === 1) { await gate.promise; return stalePage; }
            return h.client.list(...args);
        } };
        const ui = mountUi(h, { client });
        try {
            await until(() => listReads === 1 && control(ui, 'Start an assessment'));
            control(ui, 'Change scope').click();
            if (outcome === 'discard scope') enter(byId(ui, 'ncsc-scope'), 'Unsent scope to discard.');
            await h.execute(createCommand('saved-while-list-loading', 'create-during-list', 'Retained saved scope.'));
            control(ui, 'Back to assessments').click();
            if (outcome === 'discard scope') control(ui, 'Discard unsent changes').click();
            await until(() => savedActions(ui).length > 0);
            expect(listReads).toBe(2);
            expect(ui.root.textContent).not.toContain('Loading assessments.');
            expect(ui.root.textContent).not.toContain('Unsent scope to discard.');
            gate.resolve(); await pause(); await pause();
            expect(savedActions(ui)).toHaveLength(1);
            expect(ui.root.textContent).not.toContain('No saved assessments yet.');
            expect(h.records).toHaveLength(1);
        } finally { gate.resolve(); ui.controller.destroy(); }
    });

    test('saving a new scope while returning to assessments refreshes the list and reopens the exact saved creation', async () => {
        const h = await backend(), ui = mountUi(h), scope = 'Synthetic scope saved while returning to the list.';
        await until(() => control(ui, 'Start an assessment'));
        control(ui, 'Change scope').click(); enter(byId(ui, 'ncsc-scope'), scope);
        control(ui, 'Back to assessments').click(); control(ui, 'Save and leave').click();
        await until(() => h.records.length === 1 && !ui.root.querySelector('dialog'));
        await until(() => Boolean(control(ui, 'Start an assessment')));
        expect(control(ui, 'Save progress')).toBeUndefined();
        const savedRow = savedActions(ui)[0];
        expect(savedRow).toBeDefined();
        expect(h.calls.filter(item => item.url === PREFIX + '?limit=50')).toHaveLength(2);
        savedRow.click(); await until(() => control(ui, 'Save progress'));
        expect(ui.root.textContent).toContain(scope);
        expect(h.records).toHaveLength(1); expect(h.records[0].action).toBe('create');
        expect(h.calls.at(-1).url).toBe(PREFIX + '/' + h.records[0].assessmentId);
        ui.controller.destroy();
    });

    test.each(['new scope', 'saved assessment'])('failed replacement list after leaving %s offers retry without claiming saved work is absent', async origin => {
        const h = await backend(); let listReads = 0;
        const client = { ...h.client, list: async (...args) => {
            listReads++;
            if (listReads === 2) throw new NcscAssessmentError('ncsc_unavailable', 503);
            return h.client.list(...args);
        } };
        const ui = mountUi(h, { client }); await until(() => control(ui, 'Start an assessment'));
        control(ui, 'Change scope').click(); enter(byId(ui, 'ncsc-scope'), 'Retained synthetic scope despite a list outage.');
        if (origin === 'saved assessment') {
            control(ui, 'Create assessment').click(); await until(() => control(ui, 'Save progress'));
        }
        control(ui, 'Back to assessments').click();
        if (origin === 'new scope') control(ui, 'Save and leave').click();
        await until(() => ui.root.textContent.includes('assessment service is unavailable'));
        expect(h.records).toHaveLength(1);
        expect(ui.root.textContent).not.toContain('No saved assessments yet.');
        expect(control(ui, 'Retry loading assessments')).toBeDefined();
        control(ui, 'Retry loading assessments').click();
        await until(() => savedActions(ui).length > 0);
        expect(h.records).toHaveLength(1); expect(listReads).toBe(3);
        ui.controller.destroy();
    });

    test('loads one page at a time and resumes the exact saved draft from the next page without writes', async () => {
        const h = await backend(), gate = deferred();
        const ids = Array.from({ length: 52 }, (_value, index) => `assessment-${String(index).padStart(3, '0')}`);
        for (const id of ids) await h.execute(createCommand(id, `create-${id}`, `Synthetic saved scope for ${id}`));
        const resumedId = ids.at(-1), rows = allResponses('unknown').slice(0, 2);
        await h.execute(saveCommand(resumedId, 0, 'save-page-two', rows));
        const retained = clone(h.records);
        const list = jest.fn(async input => {
            if (input.afterAssessmentId !== null) await gate.promise;
            return h.client.list(input);
        });
        const ui = mountUi(h, { client: { ...h.client, list } });
        const assessments = () => ui.root.querySelector('.ncsc-assessment-list').querySelectorAll('button');
        try {
            await until(() => assessments().length === 50 && control(ui, 'Load more assessments'));
            const firstPage = assessments().map(item => item.textContent);
            expect(h.calls).toHaveLength(1);
            expect(h.calls[0].url).toBe(`${PREFIX}?limit=50`);
            const more = control(ui, 'Load more assessments'); more.click(); more.click();
            await until(() => list.mock.calls.length === 2);
            expect(control(ui, 'Load more assessments').disabled).toBe(true);
            control(ui, 'Load more assessments').click(); await pause();
            expect(list).toHaveBeenCalledTimes(2);
            expect(list.mock.calls[1][0]).toMatchObject({ limit: 50, afterAssessmentId: ids[49] });
            expect(assessments().map(item => item.textContent)).toEqual(firstPage);
            gate.resolve();
            await until(() => assessments().length === 52 && !control(ui, 'Load more assessments'));
            expect(assessments().slice(0, 50).map(item => item.textContent)).toEqual(firstPage);
            expect(h.calls[1].url).toBe(`${PREFIX}?limit=50&afterAssessmentId=${ids[49]}`);
            assessments().at(-1).click();
            await until(() => byId(ui, 'ncsc-question-text'));
            expect(h.calls.at(-1).url).toBe(`${PREFIX}/${resumedId}`);
            expect(ui.root.textContent).toContain(`Synthetic saved scope for ${resumedId}`);
            expect(ui.root.textContent).toContain('2 of 14 answered');
            expect(currentQuestion(ui)).toBe(2);
            navigate(ui, 0);
            expect(byId(ui, `ncsc-answer-${rows[0].itemId}-unknown`).checked).toBe(true);
            expect(h.calls).toHaveLength(3);
            expect(h.calls.every(call => call.init.method === 'GET')).toBe(true);
            expect(h.records).toEqual(retained);
        } finally { gate.resolve(); ui.controller.destroy(); }
    });

    test('a failed next page keeps earlier drafts and retries the same cursor only on explicit request', async () => {
        const h = await backend();
        const ids = Array.from({ length: 51 }, (_value, index) => `assessment-${String(index).padStart(3, '0')}`);
        for (const id of ids) await h.execute(createCommand(id, `create-${id}`));
        const retained = clone(h.records); let failNextPage = true;
        const fetch = jest.fn(async (url, init) => {
            if (url.includes('afterAssessmentId=') && failNextPage) {
                failNextPage = false; return reply({ code: 'ncsc_unavailable' }, 503);
            }
            return h.fetch(url, init);
        });
        const client = clientModule.createClient({ metadata: metadata(), fetch }), ui = mountUi(h, { client });
        const assessments = () => ui.root.querySelector('.ncsc-assessment-list').querySelectorAll('button');
        try {
            await until(() => assessments().length === 50 && control(ui, 'Load more assessments'));
            const firstPage = assessments().map(item => item.textContent);
            control(ui, 'Load more assessments').click();
            await until(() => ui.root.textContent.includes('The assessment service is unavailable.'));
            expect(assessments().map(item => item.textContent)).toEqual(firstPage);
            expect(control(ui, 'Load more assessments').disabled).toBe(false);
            await pause(); expect(fetch).toHaveBeenCalledTimes(2);
            expect(h.records).toEqual(retained);
            control(ui, 'Load more assessments').click();
            await until(() => assessments().length === 51 && !control(ui, 'Load more assessments'));
            expect(fetch).toHaveBeenCalledTimes(3);
            expect(fetch.mock.calls[1][0]).toBe(`${PREFIX}?limit=50&afterAssessmentId=${ids[49]}`);
            expect(fetch.mock.calls[2][0]).toBe(fetch.mock.calls[1][0]);
            expect(assessments().slice(0, 50).map(item => item.textContent)).toEqual(firstPage);
            expect(fetch.mock.calls.every(([_url, init]) => init.method === 'GET')).toBe(true);
            expect(h.records).toEqual(retained);
        } finally { ui.controller.destroy(); }
    });
});

describe('questionnaire draft progress and unanswered navigation', () => {
    test('the ring tracks answers and one of the five functions follows the current question', async () => {
        const h = await backend(), ui = await createInUi(h);
        try {
            const { domains, controls, questions } = metadata();
            const steps = ui.root.querySelector('.ncsc-function-steps');
            expect(steps.children.map(step => step.textContent)).toEqual(domains.map(domain => domain.title));
            expect(steps.children).toHaveLength(5);
            const ring = ui.root.querySelector('.ncsc-focus-progress').querySelector('svg');
            expect(ring.getAttribute('aria-hidden')).toBe('true');
            const arc = ring.querySelector('[pathLength]');
            expect(arc.getAttribute('pathLength')).toBe(String(questions.length));
            for (const [index, question] of questions.entries()) {
                choose(ui, index, 'yes');
                expect(steps.querySelectorAll('button').filter(step => step.getAttribute('aria-current') === 'step').map(step => step.dataset.domain))
                    .toEqual([controls.find(control => control.id === question.controlId).domainId]);
                expect(arc.getAttribute('stroke-dasharray')).toBe((index + 1) + ' ' + (questions.length - index - 1));
            }
        } finally { ui.controller.destroy(); }
    });

    test('reopening a sparse draft skips explicit Unknown and pending N/A answers without writing', async () => {
        const h = await backend(), rows = allResponses();
        await h.execute(createCommand());
        await h.execute(saveCommand('assessment-a', 0, 'saved-sparse', [
            { ...rows[0], optionId: 'unknown' },
            { ...rows[1], optionId: 'not_applicable', rationale: { text: 'Synthetic pending exclusion.' } },
            { ...rows[3], optionId: 'no' }
        ]));
        const ui = await resumeUi(h);
        expect(currentQuestion(ui)).toBe(2);
        expect(ui.root.querySelector('legend').textContent).toBe(metadata().questions[2].smallBusiness.question);
        expect(byId(ui, 'ncsc-draft-progress').textContent).toBe('3 of 14 answered · About 11 min left');
        expect(h.records).toHaveLength(2); ui.controller.destroy();
    });

    test.each([false, true])('all explicit responses open at question one, with submitted answers distinguished: %s', async submitted => {
        const h = await backend(); await h.execute(createCommand());
        await h.execute(saveCommand('assessment-a', 0, 'all-unknown', allResponses('unknown')));
        if (submitted) await h.execute(submitCommand());
        const ui = await resumeUi(h);
        expect(currentQuestion(ui)).toBe(0);
        expect(byId(ui, 'ncsc-draft-progress').textContent).toBe('14 of 14 answered · Complete');
        if (submitted) expect(control(ui, 'Next unanswered question')).toBeUndefined();
        else expect(control(ui, 'Next unanswered question').disabled).toBe(true);
        ui.controller.destroy();
    });

    // The optional glossary keeps its open state when a save re-renders the questionnaire.
    test.each([false, true])('progress glossary explains the words used there; submitted view omits it: %s', async submitted => {
        const h = await backend(); await h.execute(createCommand());
        await h.execute(saveCommand('assessment-a', 0, 'all-unknown', allResponses('unknown')));
        if (submitted) await h.execute(submitCommand());
        const ui = await resumeUi(h);
        try {
            const glossary = byId(ui, 'ncsc-glossary');
            if (submitted) { expect(glossary).toBeFalsy(); return; }
            expect(byId(ui, 'ncsc-draft-progress')).toBeTruthy();
            expect(glossary.tagName).toBe('DETAILS'); expect(Boolean(glossary.open)).toBe(false);
            expect(glossary.querySelector('summary').textContent).toBe('What these words mean');
            expect(glossary.querySelectorAll('dt').map(term => term.textContent))
                .toEqual(['To check later', 'Marked not applicable, to confirm', 'Saved and not saved yet', 'Reported implementation range']);
            expect(glossary.textContent).toContain('Not applicable answers count as not yet met, and they stay in your result. There is no review that changes that.');
            expect(glossary.textContent).not.toMatch(/reviewer|Reviews are coming soon|Approval is not available/i);
            expect(glossary.textContent).toContain('The lower figure is what you reported as in place.');
            expect(glossary.textContent).not.toMatch(/unresolved|denominator/i);
            glossary.open = true; event(glossary, 'toggle');
            choose(ui, 0, 'yes'); control(ui, 'Save progress').click();
            await until(() => ui.root.textContent.includes('Your progress is saved.'));
            expect(byId(ui, 'ncsc-glossary').open).toBe(true);
            control(ui, 'Review and submit').click();
            expect(ui.root.querySelector('.ncsc-review').textContent).toContain('What these words mean');
        } finally { ui.controller.destroy(); }
    });

    test('a Not applicable answer counts as answered only once its explanation is entered (#441 RANGI-14)', async () => {
        const h = await backend(), ui = await createInUi(h);
        try {
            choose(ui, 0, 'yes'); choose(ui, 1, 'not_applicable');
            expect(byId(ui, 'ncsc-draft-progress').textContent).toBe('1 of 14 answered · About 13 min left');
            enter(byId(ui, `ncsc-rationale-${metadata().questions[1].id}`), 'Synthetic pending exclusion.');
            expect(byId(ui, 'ncsc-draft-progress').textContent).toBe('2 of 14 answered · About 12 min left');
        } finally { ui.controller.destroy(); }
    });

    test('Yes, Partial and No resolve local answers without claiming those responses are already saved', async () => {
        const h = await backend(), ui = await createInUi(h);
        ['yes', 'partial', 'no', 'unknown', 'not_applicable'].forEach((option, index) =>
            choose(ui, index, option, option === 'not_applicable' ? 'Synthetic pending exclusion.' : undefined));
        expect(byId(ui, 'ncsc-draft-progress').textContent).toBe('5 of 14 answered · About 9 min left');
        control(ui, 'Save progress').click(); await until(() => ui.root.textContent.includes('Your progress is saved.'));
        expect(byId(ui, 'ncsc-draft-progress').textContent).toBe('5 of 14 answered · About 9 min left');
        expect(byId(ui, 'ncsc-save-status').textContent).toContain('Your progress is saved.');
        expect(metadata().questions.slice(0, 5).map(question => h.records.at(-1).payload.responses.find(row => row.itemId === question.id).optionId))
            .toEqual(['yes', 'partial', 'no', 'unknown', 'not_applicable']);
        ui.controller.destroy();
    });

    test('Previous and Next preserve the full prompt, question order and unsaved responses', async () => {
        const h = await backend(), ui = await createInUi(h, { autosaveIdleMs: 60000 }), questions = metadata().questions;
        try {
            questions.forEach((question, index) => {
                navigate(ui, index);
                expect(ui.root.querySelector('legend').textContent).toBe(question.smallBusiness.question);
            });
            choose(ui, 0, 'unknown'); choose(ui, 1, 'not_applicable', 'Synthetic pending claim');
            control(ui, 'Save progress').click(); await until(() => ui.root.textContent.includes('Your progress is saved.'));
            expect(Object.fromEntries(h.records.at(-1).payload.responses.map(row => [row.itemId, row.optionId])))
                .toEqual({ [questions[0].id]: 'unknown', [questions[1].id]: 'not_applicable' });
        } finally { ui.controller.destroy(); }
    });

    test('local answer, rationale and clear update navigation while saved counts wait for acknowledgement', async () => {
        const h = await backend(), ui = await createInUi(h);
        choose(ui, 0, 'unknown');
        expect(byId(ui, 'ncsc-save-status').textContent).toContain('Newer changes are not saved yet.');
        choose(ui, 1, 'not_applicable', 'Initial claim');
        expect(byId(ui, 'ncsc-save-status').textContent).toContain('Newer changes are not saved yet.');
        const rationale = byId(ui, 'ncsc-rationale-' + metadata().questions[1].id);
        rationale.focus(); rationale.setSelectionRange(3, 7); enter(rationale, 'Changed pending claim');
        expect(byId(ui, rationale.id)).toBe(rationale); expect(ui.document.activeElement).toBe(rationale);
        expect(rationale.selectionStart).toBe(3); expect(rationale.selectionEnd).toBe(7);
        expect(byId(ui, 'ncsc-draft-progress').textContent).toBe('2 of 14 answered · About 12 min left');
        expect(byId(ui, 'ncsc-answer-' + metadata().questions[1].id + '-not_applicable').checked).toBe(true);
        control(ui, 'Clear answer').click();
        expect(byId(ui, 'ncsc-draft-progress').textContent).toBe('1 of 14 answered · About 13 min left');
        expect(byId(ui, 'ncsc-save-status').textContent).toContain('Newer changes are not saved yet.');
        expect(ui.root.querySelector('fieldset').querySelectorAll('input').some(radio => radio.checked)).toBe(false);
        control(ui, 'Save progress').click(); await until(() => ui.root.textContent.includes('Your progress is saved.'));
        expect(byId(ui, 'ncsc-draft-progress').textContent).toBe('1 of 14 answered · About 13 min left');
        navigate(ui, 0);
        control(ui, 'Clear answer').click();
        expect(byId(ui, 'ncsc-draft-progress').textContent).toBe('0 of 14 answered · About 14 min left');
        expect(byId(ui, 'ncsc-save-status').textContent).toContain('not saved yet');
        ui.controller.destroy();
    });

    test('next unanswered wraps, skips local explicit responses and focuses the destination question', async () => {
        const h = await backend(), ui = await createInUi(h);
        expect(control(ui, 'Previous question').className).toContain('dashboard-button-secondary');
        expect(control(ui, 'Next question').className).toBe('dashboard-button');
        navigate(ui, 13); control(ui, 'Next unanswered question').click();
        expect(currentQuestion(ui)).toBe(0); expect(ui.document.activeElement).toBe(ui.root.querySelector('legend'));
        choose(ui, 1, 'unknown'); choose(ui, 0, 'not_applicable', 'Synthetic pending claim');
        control(ui, 'Next unanswered question').click();
        expect(currentQuestion(ui)).toBe(2); expect(ui.document.activeElement).toBe(ui.root.querySelector('legend'));
        expect(ui.root.querySelector('.ncsc-navigation-summary')).toBeFalsy();
        expect(h.records).toHaveLength(1); ui.controller.destroy();
    });

    test('the question bar offers Review and submit on the last question and once every answer is in (#725)', async () => {
        const h = await backend(), ui = await createInUi(h), questions = metadata().questions;
        try {
            const review = () => byId(ui, 'ncsc-navigation-review'), ready = () => byId(ui, 'ncsc-navigation-ready');
            expect(review()).toBeFalsy(); expect(ready().hidden).toBe(true);
            expect(control(ui, 'Next question').className).toBe('dashboard-button');
            // Last question, not all answered: Review replaces the dead-end Next.
            navigate(ui, questions.length - 1);
            expect(review().className).toBe('dashboard-button');
            expect(review().closest('.ncsc-question-navigation')).toBeTruthy();
            expect(control(ui, 'Next question').hidden).toBe(true); expect(ready().hidden).toBe(true);
            navigate(ui, 0); expect(review()).toBeFalsy(); expect(control(ui, 'Next question').hidden).toBe(false);
            // Every question answered: Review is offered from any question, with a status line.
            questions.forEach((question, index) => choose(ui, index, 'yes'));
            navigate(ui, 2);
            expect(review().className).toBe('dashboard-button');
            expect(control(ui, 'Next question').className).toContain('dashboard-button-secondary');
            expect(control(ui, 'Next question').hidden).toBe(false);
            expect(ready().hidden).toBe(false);
            expect(ready().textContent).toBe(`All ${questions.length} answered. Review and submit when ready.`);
            // Clearing an answer takes the status line away; Review returns to the last question only.
            control(ui, 'Clear answer').click();
            expect(review()).toBeFalsy(); expect(ready().hidden).toBe(true);
            choose(ui, 2, 'no');
            review().click(); expect(ui.root.querySelector('.ncsc-review')).toBeTruthy();
        } finally { ui.controller.destroy(); }
    });

    test('question navigation keeps Previous and Next first, with the jump buttons behind More in tab order', async () => {
        const h = await backend(), ui = await createInUi(h);
        try {
            const nav = ui.root.querySelector('.ncsc-question-navigation');
            expect(nav.querySelectorAll('button').map(item => item.textContent))
                .toEqual(['Previous question', 'Next question', 'More', 'Next unanswered question', 'Next question still to confirm']);
            const toggle = byId(ui, 'ncsc-navigation-more-toggle'), more = byId(ui, 'ncsc-navigation-more');
            expect(toggle.getAttribute('aria-controls')).toBe(more.id); expect(toggle.getAttribute('aria-expanded')).toBe('false');
            expect(more.classList.contains('ncsc-navigation-collapsed')).toBe(true);
            toggle.click();
            expect(toggle.getAttribute('aria-expanded')).toBe('true'); expect(more.classList.contains('ncsc-navigation-collapsed')).toBe(false);
            control(ui, 'Next unanswered question').click();
            expect(currentQuestion(ui)).toBe(1);
            toggle.click(); expect(h.records).toHaveLength(1);
        } finally { ui.controller.destroy(); }
    });

    // The question text the page shows. Prefer the question form of the wording when the
    // catalogue has one, so these focus tests follow the wording rather than pin it.
    const plainQuestion = question => question.smallBusiness.question || question.smallBusiness.meaning;

    test('each function opens its first question and focuses the legend without writing', async () => {
        const h = await backend(), ui = await createInUi(h), { domains, controls, questions } = metadata();
        for (const domain of domains) {
            const step = control(ui, domain.title);
            step.click();
            const first = questions.find(question => controls.some(item => item.id === question.controlId && item.domainId === domain.id));
            expect(ui.document.activeElement).toBe(byId(ui, 'ncsc-question-text'));
            expect(ui.document.activeElement.textContent).toBe(plainQuestion(first));
        }
        expect(h.records).toHaveLength(1); ui.controller.destroy();
    });

    test('a save that finishes after Next unanswered keeps focus on the question text, not the page heading', async () => {
        const h = await backend(), gate = deferred();
        const client = { ...h.client, save: async (command, settings) => { await gate.promise; return h.client.save(command, settings); } };
        const ui = await createInUi(h, { client, autosaveIdleMs: 40 });
        try {
            choose(ui, 0, 'yes'); await until(() => h.calls.length > 0 && ui.root.querySelector('.ncsc-status').textContent.startsWith('Saving'));
            control(ui, 'Next unanswered question').click();
            expect(ui.document.activeElement).toBe(byId(ui, 'ncsc-question-text'));
            gate.resolve(); await until(() => ui.root.textContent.includes('Your progress is saved.'));
            const legend = byId(ui, 'ncsc-question-text');
            expect(ui.document.activeElement).toBe(legend); expect(legend.textContent).toBe(plainQuestion(metadata().questions[1]));
        } finally { gate.resolve(); ui.controller.destroy(); }
    });

    test('review names each skipped question with a jump to it (#669)', async () => {
        const h = await backend(), ui = await createInUi(h), questions = metadata().questions;
        try {
            questions.forEach((question, index) => { if (index !== 6) choose(ui, index, 'yes'); });
            control(ui, 'Review and submit').click();
            const jumps = byId(ui, 'ncsc-review-jumps');
            expect(jumps.querySelectorAll('button')).toHaveLength(1);
            const jump = jumps.querySelector('button');
            expect(jump.textContent).toMatch(/^Question 7: /);
            jump.click();
            expect(ui.root.querySelector('.ncsc-review')).toBeNull();
            expect(byId(ui, `ncsc-answer-${questions[6].id}-yes`)).toBeTruthy();
        } finally { ui.controller.destroy(); }
    });

    test('creating an assessment does not say "Saving your answers" (#699)', async () => {
        const h = await backend(), gate = deferred(); let held = true;
        const client = { ...h.client, save: async (command, settings) => { if (held) await gate.promise; return h.client.save(command, settings); } };
        const ui = mountUi(h, { client }); await until(() => control(ui, 'Start an assessment'));
        try {
            control(ui, 'Change scope').click(); enter(byId(ui, 'ncsc-scope'), 'Synthetic declared cloud scope.');
            control(ui, 'Create assessment').click();
            await until(() => ui.root.textContent.includes('Setting up your assessment.'));
            expect(ui.root.textContent).not.toContain('Saving your answers');
        } finally { held = false; gate.resolve(); ui.controller.destroy(); }
    });

    test('answers tapped while an autosave is in flight are all saved (#699 M4-04)', async () => {
        const h = await backend(), gate = deferred(); let held = true;
        const client = { ...h.client, save: async (command, settings) => { if (held) await gate.promise; return h.client.save(command, settings); } };
        const ui = await createInUi(h, { client, autosaveIdleMs: 40 }), questions = metadata().questions;
        try {
            choose(ui, 0, 'yes'); await until(() => h.calls.length > 0 && ui.root.querySelector('.ncsc-status').textContent.startsWith('Saving'));
            choose(ui, 1, 'no'); choose(ui, 2, 'partial');
            const tile = byId(ui, `ncsc-answer-${questions[2].id}-partial`), next = control(ui, 'Next question');
            expect(tile.checked).toBe(true);
            held = false; gate.resolve();
            await until(() => ui.root.textContent.includes('Your progress is saved.') && !ui.root.textContent.includes('Newer changes are not saved yet'), 4000);
            // The confirmed save did not rebuild the question, so a tap in progress lands.
            expect(byId(ui, `ncsc-answer-${questions[2].id}-partial`)).toBe(tile); expect(control(ui, 'Next question')).toBe(next);
            expect(ui.root.querySelector('.ncsc-draft-observations').textContent).toContain('3 of 14 responses saved');
            const saved = h.records.at(-1).payload.responses;
            const option = id => saved.find(item => item.itemId === id)?.optionId;
            expect([option(questions[0].id), option(questions[1].id), option(questions[2].id)]).toEqual(['yes', 'no', 'partial']);
        } finally { held = false; gate.resolve(); ui.controller.destroy(); }
    });

    test('the focused function step survives an autosave repaint', async () => {
        const h = await backend(), gate = deferred();
        const client = { ...h.client, save: async (command, settings) => { await gate.promise; return h.client.save(command, settings); } };
        const ui = await createInUi(h, { client, autosaveIdleMs: 40 }), questions = metadata().questions;
        try {
            choose(ui, 0, 'yes'); await until(() => h.calls.length > 0 && ui.root.querySelector('.ncsc-status').textContent.startsWith('Saving'));
            const step = control(ui, metadata().domains[0].title); step.focus();
            gate.resolve(); await until(() => ui.root.textContent.includes('Your progress is saved.'));
            expect(ui.document.activeElement).toBe(control(ui, metadata().domains[0].title));
            expect(ui.root.querySelector('legend').textContent).toBe(plainQuestion(questions[0]));
        } finally { gate.resolve(); ui.controller.destroy(); }
    });

    test('detached navigation and stepper controls cannot change the current selection after a render', async () => {
        const h = await backend(), ui = await createInUi(h);
        const oldStep = control(ui, metadata().domains.at(-1).title), oldJump = control(ui, 'Next unanswered question');
        const oldNext = control(ui, 'Next question');
        choose(ui, 0, 'unknown'); control(ui, 'Next unanswered question').click();
        const oldPrevious = control(ui, 'Previous question'); expect(oldPrevious.disabled).toBe(false);
        choose(ui, 1, 'unknown');
        oldJump.click(); oldNext.click(); oldPrevious.click(); expect(currentQuestion(ui)).toBe(1);
        control(ui, 'Save progress').click(); await until(() => ui.root.textContent.includes('Your progress is saved.'));
        const before = ui.root.textContent;
        // A quiet autosave keeps the stepper mounted (#699), so the step control is
        // still the live one; question controls replaced by answering stay inert.
        expect(control(ui, metadata().domains.at(-1).title)).toBe(oldStep); oldJump.click(); oldNext.click(); oldPrevious.click();
        expect(currentQuestion(ui)).toBe(1); expect(ui.root.textContent).toBe(before); ui.controller.destroy();
    });

    test('next unresolved includes missing, Unknown and pending N/A, skips resolved answers and wraps without saving', async () => {
        const h = await backend(), ui = await createInUi(h);
        metadata().questions.forEach((_, index) => choose(ui, index, ['yes', 'partial', 'no'][index % 3]));
        expect(control(ui, 'Next question still to confirm').disabled).toBe(true);
        choose(ui, 1, 'unknown'); choose(ui, 3, 'not_applicable', 'Synthetic pending claim');
        choose(ui, 5, 'yes'); control(ui, 'Clear answer').click();
        navigate(ui, 0);
        for (const target of ['1', '3', '5', '1']) {
            control(ui, 'Next question still to confirm').click();
            expect(currentQuestion(ui)).toBe(Number(target));
            expect(ui.document.activeElement).toBe(ui.root.querySelector('legend'));
        }
        const detached = control(ui, 'Next question still to confirm');
        choose(ui, 1, 'yes'); detached.click(); expect(currentQuestion(ui)).toBe(1);
        control(ui, 'Next question still to confirm').click(); expect(currentQuestion(ui)).toBe(3);
        expect(h.records).toHaveLength(1);
        expect(ui.root.textContent).toContain('You can still submit with Unknown and Not applicable answers.');
        ui.controller.destroy(); detached.click(); expect(ui.root.textContent).toBe('');
    });

    test('submitted unresolved navigation uses saved answers and stays read-only', async () => {
        const h = await backend(), responses = allResponses('yes');
        responses[1] = { ...responses[1], optionId: 'unknown' };
        responses[3] = { ...responses[3], optionId: 'not_applicable', rationale: { text: 'Synthetic claim' } };
        await h.execute(createCommand());
        await h.execute(saveCommand('assessment-a', 0, 'unresolved-save', responses));
        await h.execute(submitCommand());
        const ui = await resumeUi(h, { presentationMode: 'read-only' });
        const before = ui.root.querySelector('.ncsc-results').textContent;
        for (const target of ['1', '3', '1']) {
            control(ui, 'Next question still to confirm').click();
            expect(currentQuestion(ui)).toBe(Number(target));
            expect(ui.root.querySelectorAll('input').filter(input => input.type === 'radio').every(input => input.disabled)).toBe(true);
        }
        expect(control(ui, 'Save progress')).toBeUndefined();
        expect(control(ui, 'Next unanswered question')).toBeUndefined();
        expect(h.records).toHaveLength(3);
        expect(ui.root.querySelector('.ncsc-results').textContent).toBe(before);
        ui.controller.destroy();
    });

    test('same-day saved assessments have distinct linked references and last-saved times without extra reads', async () => {
        const h = await backend();
        await h.execute(createCommand('assessment-a', 'create-a'));
        await h.execute(createCommand('assessment-b', 'create-b'));
        const ui = mountUi(h);
        await until(() => ui.root.querySelector('.ncsc-assessment-list')?.querySelectorAll('button').length === 2);
        const buttons = ui.root.querySelector('.ncsc-assessment-list').querySelectorAll('button');
        const descriptions = buttons.map(button => byId(ui, button.getAttribute('aria-describedby')));
        expect(descriptions.every(Boolean)).toBe(true);
        expect(descriptions[0].textContent).toContain('Assessment reference: assessment-a');
        expect(descriptions[1].textContent).toContain('Assessment reference: assessment-b');
        expect(descriptions[0].textContent).toContain('Last saved: ');
        expect(descriptions[0].textContent).toContain(' UTC');
        expect(h.calls).toHaveLength(1);
        buttons[1].click(); await until(() => Boolean(byId(ui, 'ncsc-question-text')));
        expect(h.calls.at(-1).url).toContain('/assessment-b');
        expect(h.records).toHaveLength(2); ui.controller.destroy();
    });

    test('read-only unfinished assessments label their acknowledged answers as saved', async () => {
        const h = await backend(); await h.execute(createCommand());
        await h.execute(saveCommand('assessment-a', 0, 'read-only-progress', allResponses('unknown').slice(0, 1)));
        const ui = await resumeUi(h, { presentationMode: 'read-only' });
        expect(byId(ui, 'ncsc-draft-progress').textContent).toBe('1 of 14 answered · About 13 min left');
        expect(control(ui, 'Save progress')).toBeUndefined();
        expect(ui.root.querySelectorAll('input').filter(input => input.type === 'radio').every(input => input.disabled)).toBe(true);
        control(ui, 'Next unanswered question').click(); expect(h.records).toHaveLength(2);
        ui.controller.destroy();
    });
});

describe('saved-only draft observations', () => {
    const panel = ui => ui.root.querySelector('.ncsc-draft-observations');
    const groups = ui => panel(ui).querySelectorAll('.ncsc-draft-observation-group').map(group => group.querySelector('h3').textContent);

    test('separates acknowledged gaps, Unknown, pending N/A and missing answers without scoring', async () => {
        const h = await backend(), ui = await createInUi(h);
        expect(panel(ui).textContent).toContain('No saved answers yet');
        for (const [i, option] of ['no', 'partial', 'unknown', 'not_applicable', 'yes'].entries()) choose(ui, i, option, option === 'not_applicable' ? 'Synthetic exclusion' : undefined);
        expect(groups(ui)).toEqual(['Reported gaps · 0', 'Information to confirm · 0', 'Applicability to confirm · 0', 'Not answered in this save · 14']);
        control(ui, 'Save progress').click(); await until(() => panel(ui).textContent.includes('5 of 14 responses saved'));
        expect(groups(ui)).toEqual(['Reported gaps · 2', 'Information to confirm · 1', 'Applicability to confirm · 1', 'Not answered in this save · 9']);
        expect(panel(ui).textContent).toContain('1 answered Yes.');
        expect(panel(ui).textContent).not.toContain('not verified');
        expect(panel(ui).textContent).toContain('These answers say the question does not apply');
        expect(panel(ui).textContent).toContain('They still count as not yet met.');
        expect(panel(ui).textContent).toContain('do not change any submitted baseline');
        expect(panel(ui).textContent).toContain('Last saved ');
        expect(panel(ui).textContent).not.toMatch(/revision/i);
        expect(panel(ui).textContent).not.toMatch(/\d+(?:\.\d+)?%|improved|declined|certified/i);
        expect(panel(ui).querySelectorAll('meter')).toHaveLength(0);
        ui.controller.destroy();
    });

    test('keeps saved observations unchanged after newer edits and an uncertain save', async () => {
        const h = await backend(), ui = await createInUi(h);
        choose(ui, 0, 'no'); control(ui, 'Save progress').click(); await until(() => groups(ui)[0] === 'Reported gaps · 1');
        const before = panel(ui).textContent;
        choose(ui, 0, 'yes'); expect(panel(ui).textContent).toBe(before);
        h.fetch.mockRejectedValueOnce(new Error('Synthetic network failure'));
        control(ui, 'Save progress').click(); await until(() => ui.root.textContent.includes('This operation is unconfirmed'));
        expect(panel(ui).textContent).toBe(before);
        expect(panel(ui).textContent).toContain('until a save is confirmed');
        ui.controller.destroy();
    });

    test('opens the current question without saving and preserves disclosure and focus on confirmed save', async () => {
        const h = await backend(), ui = await createInUi(h);
        panel(ui).open = true;
        const jump = byId(ui, 'ncsc-draft-observation-' + metadata().questions[3].id);
        const writes = h.records.length;
        jump.click(); jump.click();
        expect(currentQuestion(ui)).toBe(3);
        expect(ui.document.activeElement).toBe(ui.root.querySelector('legend'));
        expect(h.records).toHaveLength(writes);
        choose(ui, 3, 'unknown'); control(ui, 'Save progress').click();
        await until(() => groups(ui)[1] === 'Information to confirm · 1');
        expect(panel(ui).open).toBe(true);
        expect(h.records).toHaveLength(writes + 1);
        jump.click(); // Replaced controls are inert.
        expect(h.records).toHaveLength(writes + 1);
        ui.controller.destroy();
    });

    test('all Yes shows plain counts with no assurance caveat; submission removes draft observations', async () => {
        const h = await backend(), ui = await createInUi(h);
        metadata().questions.forEach((_question, index) => choose(ui, index, 'yes'));
        control(ui, 'Save progress').click(); await until(() => panel(ui).textContent.includes('14 of 14 responses saved'));
        expect(groups(ui)).toEqual(['Reported gaps · 0', 'Information to confirm · 0', 'Applicability to confirm · 0', 'Not answered in this save · 0']);
        expect(panel(ui).textContent).not.toContain('not assurance');
        const baselineBefore = JSON.stringify([...h.versions.values()]);
        control(ui, 'Review and submit').click(); expect(panel(ui)).toBeNull();
        expect(JSON.stringify([...h.versions.values()])).toBe(baselineBefore);
        control(ui, 'Back to questions').click(); expect(panel(ui)).not.toBeNull();
        submitUi(ui); await until(() => ui.root.querySelector('[id="ncsc-sealed"]'));
        expect(panel(ui)).toBeNull(); expect(ui.root.querySelector('.ncsc-results')).not.toBeNull();
        ui.controller.destroy();
    });

    test('read-only saved work has the same observations but no save or submit controls', async () => {
        const h = await backend(), first = await createInUi(h);
        choose(first, 0, 'partial'); control(first, 'Save progress').click(); await until(() => groups(first)[0] === 'Reported gaps · 1');
        first.controller.destroy();
        const ui = await resumeUi(h, { presentationMode: 'read-only' });
        expect(groups(ui)[0]).toBe('Reported gaps · 1');
        expect(control(ui, 'Save progress')).toBeUndefined(); expect(control(ui, 'Review and submit')).toBeUndefined();
        ui.controller.destroy();
    });

    test('access denial clears observations and makes retained controls inert', async () => {
        const h = await backend(), ui = await createInUi(h);
        const old = byId(ui, 'ncsc-draft-observation-' + metadata().questions[1].id);
        choose(ui, 0, 'no'); h.deny(); control(ui, 'Save progress').click();
        await until(() => ui.root.textContent.includes('This assessment is not available'));
        expect(panel(ui)).toBeNull(); const text = ui.root.textContent, writes = h.records.length;
        old.click(); expect(ui.root.textContent).toBe(text); expect(h.records).toHaveLength(writes);
        ui.controller.destroy();
    });
});

describe('question assistance source integration', () => {
    test.each(['', 'Private draft notes'])('explains without transmitting notes or offering an answer: %s', async text => {
        const h = await backend(), assistance = { suggest: jest.fn(async request => ({ questionId: request.questionId,
            status: 'suggested_not_confirmed', explanation: 'Describe who owns this process.', optionId: null,
            rationale: null, followUp: ['Who manages it?'], citations: [] })) };
        const ui = await createInUi(h, { assistance }), id = metadata().questions[0].id;
        enter(byId(ui, 'ncsc-assistance-notes-' + id), text);
        control(ui, 'Explain this question').click();
        await until(() => ui.root.textContent.includes('Describe who owns this process.'));
        expect(assistance.suggest.mock.calls[0][0]).toMatchObject({ mode: 'explain', notes: '' });
        expect(byId(ui, 'ncsc-assistance-notes-' + id).value).toBe(text);
        expect(control(ui, 'Use this answer in my draft')).toBeUndefined();
        expect(h.records).toHaveLength(1); ui.controller.destroy();
    });
    test('rejects an answer returned for an explanation-only request', async () => {
        const h = await backend(), ui = await createInUi(h, { assistance: { suggest: async () => suggestion() } });
        control(ui, 'Explain this question').click();
        await until(() => ui.root.textContent.includes('Assistance is unavailable'));
        expect(control(ui, 'Use this answer in my draft')).toBeUndefined();
        expect(h.records).toHaveLength(1); ui.controller.destroy();
    });
    test('trusted source attachment preserves explicit explanation intent through the pure contract', async () => {
        const { createQuestionAssistanceRequest: prepare, validateQuestionAssistanceResponse: validate } = require('../api/shared/questionnaireAssistance');
        const h = await backend(), requests = [], assistance = { suggest: async request => {
            const prepared = prepare({ questionId: request.questionId, mode: request.mode, notes: request.notes,
                sources: [{ id: 'doc1', version: 'v1', text: 'A named owner reviews the process monthly.' }] });
            const input = JSON.parse(prepared.inputJson); requests.push(input);
            // A deterministic provider fixture follows the declared intent with
            // context attached; no live model or evidence access is exercised.
            return validate(prepared, JSON.stringify({ explanation: 'Identify who owns this process.',
                optionId: input.mode === 'explain' ? null : 'partial', rationale: null, followUp: [],
                citations: input.mode === 'explain' ? [] : [{ sourceId: 'doc1', quote: 'reviews the process monthly' }] }));
        } };
        const ui = await createInUi(h, { assistance }), id = metadata().questions[0].id;
        enter(byId(ui, 'ncsc-assistance-notes-' + id), 'Private draft notes');
        control(ui, 'Explain this question').click();
        await until(() => ui.root.textContent.includes('Identify who owns this process.'));
        expect(requests[0]).toMatchObject({ mode: 'explain', notes: '' });
        expect(requests[0].sources).toHaveLength(1);
        expect(ui.root.textContent).not.toContain('Assistance is unavailable');
        expect(control(ui, 'Use this answer in my draft')).toBeUndefined();
        expect(byId(ui, 'ncsc-answer-' + id + '-partial').checked).toBe(false);
        expect(h.records).toHaveLength(1);
        control(ui, 'Suggest an answer').click();
        await until(() => control(ui, 'Use this answer in my draft'));
        expect(requests[1]).toMatchObject({ mode: 'suggest', notes: 'Private draft notes' });
        expect(h.records).toHaveLength(1); ui.controller.destroy();
    });
    test('keeps bounded notes per question through navigation and answer edits; clearing cancels requests', async () => {
        const h = await backend(), later = deferred(), assistance = { suggest: jest.fn(() => later.promise) };
        const ui = await createInUi(h, { assistance }), [first, second] = metadata().questions;
        enter(byId(ui, 'ncsc-assistance-notes-' + first.id), 'First question context');
        control(ui, 'Next question').click();
        expect(byId(ui, 'ncsc-assistance-notes-' + second.id).value).toBe('');
        enter(byId(ui, 'ncsc-assistance-notes-' + second.id), 'x'.repeat(4001));
        choose(ui, 0, 'partial');
        expect(byId(ui, 'ncsc-assistance-notes-' + first.id).value).toBe('First question context');
        control(ui, 'Suggest an answer').click(); control(ui, 'Clear these notes').click();
        expect(assistance.suggest.mock.calls[0][1].signal.aborted).toBe(true);
        later.resolve(suggestion()); await pause();
        expect(control(ui, 'Use this answer in my draft')).toBeUndefined();
        control(ui, 'Next question').click();
        expect(byId(ui, 'ncsc-assistance-notes-' + second.id).value).toHaveLength(4000);
        choose(ui, 0, 'no');
        expect(byId(ui, 'ncsc-assistance-notes-' + first.id).value).toBe('');
        ui.controller.destroy();
    });
    test('notes are not restored in a new mount or saved as answer records', async () => {
        const h = await backend(), assistance = { suggest: jest.fn() }, ui = await createInUi(h, { assistance });
        const id = metadata().questions[0].id;
        enter(byId(ui, 'ncsc-assistance-notes-' + id), 'Ephemeral context only');
        choose(ui, 0, 'partial'); control(ui, 'Save progress').click();
        await until(() => h.records.length === 2);
        expect(JSON.stringify(h.records)).not.toContain('Ephemeral context only');
        ui.controller.destroy();
        const resumed = await resumeUi(h, { assistance });
        navigate(resumed, 0);
        expect(byId(resumed, 'ncsc-assistance-notes-' + id).value).toBe('');
        resumed.controller.destroy();
    });
    test('leaving clears notes and detached controls cannot restore them or invoke assistance', async () => {
        const h = await backend(), assistance = { suggest: jest.fn() }, ui = await createInUi(h, { assistance });
        const id = metadata().questions[0].id, notes = byId(ui, 'ncsc-assistance-notes-' + id);
        const staleExplain = control(ui, 'Explain this question');
        enter(notes, 'Do not retain on reopen'); control(ui, 'Back to assessments').click();
        await until(() => savedActions(ui).length > 0);
        enter(notes, 'Detached stale event'); staleExplain.click();
        expect(assistance.suggest).not.toHaveBeenCalled();
        savedActions(ui)[0].click();
        await until(() => byId(ui, 'ncsc-assistance-notes-' + id));
        expect(byId(ui, 'ncsc-assistance-notes-' + id).value).toBe('');
        ui.controller.destroy();
    });
    test.each([false, true])('answer errors focus the correct field with assistance enabled (N/A: %s)', async na => {
        const h = await backend(), ui = await createInUi(h, { assistance: { suggest: jest.fn() } });
        const question = metadata().questions[0];
        if (na) choose(ui, 0, 'not_applicable', ' ');
        submitUi(ui); await pause();
        const targetId = na ? `ncsc-rationale-${question.id}` : `ncsc-answer-${question.id}-${question.responseOptionIds[0]}`;
        const link = ui.root.querySelectorAll('a').find(item => item.href === '#' + targetId);
        expect(link).toBeDefined(); link.click();
        expect(ui.document.activeElement).toBe(byId(ui, targetId));
        expect(byId(ui, targetId).getAttribute('aria-invalid')).toBe('true');
        expect(byId(ui, 'ncsc-assistance-notes-' + question.id).getAttribute('aria-invalid')).not.toBe('true');
        expect(h.records).toHaveLength(1); ui.controller.destroy();
    });
    const suggestion = () => ({ questionId: metadata().questions[0].id, status: 'suggested_not_confirmed',
        explanation: '<b>Review this suggestion</b>', optionId: 'partial', rationale: null,
        followUp: ['Does this cover every system?'], citations: [{ sourceId: 'notes', quote: 'Some systems' }] });
    test('all questions retain guidance without mentioning switched-off AI or upload', async () => {
        const h = await backend(), ui = await createInUi(h);
        for (let i = 0; i < metadata().questions.length; i++) {
            navigate(ui, i);
            // #1506: without AI the guidance sits inside the one help section.
            expect(ui.root.querySelector('.ncsc-question-help').textContent).toContain('How to answer');
            expect(ui.root.textContent).not.toContain('How to answer this question');
            expect(ui.root.textContent).not.toContain('Help me answer this question');
            expect(ui.root.textContent).not.toContain('AI suggestions need your review');
            expect(ui.root.textContent).not.toContain('not enabled');
            expect(ui.root.textContent).not.toContain('AI assistance');
            expect(ui.root.textContent).not.toContain('Document upload');
        }
        ui.controller.destroy();
    });
    test('requires explicit confirmation then existing Save; never renders model HTML', async () => {
        const h = await backend(), assistance = { suggest: jest.fn(async () => suggestion()) };
        const ui = await createInUi(h, { assistance });
        expect(ui.root.textContent).toContain('AI suggestions need your review');
        const id = metadata().questions[0].id;
        enter(byId(ui, 'ncsc-assistance-notes-' + id), 'Some systems');
        control(ui, 'Suggest an answer').click(); await until(() => control(ui, 'Use this answer in my draft'));
        expect(ui.root.querySelector('b')).toBeNull();
        expect(byId(ui, 'ncsc-answer-' + id + '-partial').checked).toBe(false);
        expect(h.records).toHaveLength(1);
        control(ui, 'Use this answer in my draft').click();
        expect(byId(ui, 'ncsc-answer-' + id + '-partial').checked).toBe(true);
        expect(h.records).toHaveLength(1);
        control(ui, 'Save progress').click(); await until(() => h.records.length === 2);
        expect(h.records[1].payload.responses[0].optionId).toBe('partial');
        ui.controller.destroy();
    });
    test('navigation aborts and ignores delayed suggestions', async () => {
        const h = await backend(), deferredResult = deferred(), assistance = { suggest: jest.fn(() => deferredResult.promise) };
        const ui = await createInUi(h, { assistance });
        enter(byId(ui, 'ncsc-assistance-notes-' + metadata().questions[0].id), 'Some systems');
        control(ui, 'Suggest an answer').click(); control(ui, 'Next question').click();
        expect(assistance.suggest.mock.calls[0][1].signal.aborted).toBe(true);
        deferredResult.resolve(suggestion()); await pause();
        expect(control(ui, 'Use this answer in my draft')).toBeUndefined(); ui.controller.destroy();
    });
    test('provider failure preserves manual draft and hides provider details', async () => {
        const h = await backend(), ui = await createInUi(h, { assistance: { suggest: async () => { throw new Error('private-provider-token'); } } });
        choose(ui, 0, 'no');
        enter(byId(ui, 'ncsc-assistance-notes-' + metadata().questions[0].id), 'Some systems');
        control(ui, 'Suggest an answer').click(); await until(() => ui.root.textContent.includes('Assistance is unavailable'));
        expect(ui.root.textContent).not.toContain('private-provider-token');
        expect(byId(ui, 'ncsc-answer-' + metadata().questions[0].id + '-no').checked).toBe(true); ui.controller.destroy();
    });
    test('editing the answer invalidates an outstanding suggestion', async () => {
        const h = await backend(), later = deferred();
        const ui = await createInUi(h, { assistance: { suggest: () => later.promise } });
        enter(byId(ui, 'ncsc-assistance-notes-' + metadata().questions[0].id), 'Some systems');
        control(ui, 'Suggest an answer').click(); choose(ui, 0, 'no');
        later.resolve(suggestion()); await pause();
        expect(control(ui, 'Use this answer in my draft')).toBeUndefined();
        expect(byId(ui, 'ncsc-answer-' + metadata().questions[0].id + '-no').checked).toBe(true); ui.controller.destroy();
    });
    test.each([{ questionId: 'other' }, { optionId: 'certified' }, { citations: [] }])('rejects invalid suggestion DTO %j', delta => {
        return (async () => {
            const h = await backend(), ui = await createInUi(h, { assistance: { suggest: async () => ({ ...suggestion(), ...delta }) } });
            enter(byId(ui, 'ncsc-assistance-notes-' + metadata().questions[0].id), 'Some systems');
            control(ui, 'Suggest an answer').click(); await until(() => ui.root.textContent.includes('Assistance is unavailable'));
            expect(control(ui, 'Use this answer in my draft')).toBeUndefined(); expect(h.records).toHaveLength(1); ui.controller.destroy();
        })();
    });
});

describe('submitted assessment results', () => {
    const resultModel = require('../api/shared/protectedAssets/ncscQuestionnaire').resultModel;
    async function submitted(option = 'yes') {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand('assessment-a', 0, 'save-a', allResponses(option)));
        const response = await h.execute(submitCommand()); return { h, assessment: response.assessment };
    }
    test.each([['yes', '100.0%', 0], ['no', '0.0%', 0], ['partial', '50.0%', 0],
        ['unknown', '0.0%–100.0%', 14], ['not_applicable', '0.0%–100.0%', 14]])('projects actual server %s output without inventing evidence or risk', async (option, attainment, unknown) => {
        const { h, assessment } = await submitted(option), before = clone(assessment), model = resultModel(assessment, metadata(), h.organisationId);
        expect(model).toMatchObject({ attainment, unknown, substantiated: '0.0%', tested: '0.0%', pending: option === 'not_applicable' ? 14 : 0 });
        expect(model).not.toHaveProperty('inputs');
        expect(model.domains.flatMap(domain => domain.controls.flatMap(control => control.questions))).toHaveLength(14);
        expect(assessment).toEqual(before);
    });
    // A-019: under half answered Yes, Partial or No, the range is not the headline; it stays below as detail.
    // With enough answers, #266's lead-with-lower headline applies; without, its rewrite is skipped.
    test.each([[6, null, null], [7, '50% in place', 'Up to 100%'], [14, '100% in place', null]])('with %i of 14 answered Yes, Partial or No, the range leads only when enough answers are known', async (answered, headline, upTo) => {
        const h = await backend(); await h.execute(createCommand());
        const rows = allResponses('unknown'); rows.slice(0, answered).forEach(row => { row.optionId = 'yes'; });
        await h.execute(saveCommand('assessment-a', 0, 'save-a', rows)); await h.execute(submitCommand());
        const ui = await resumeUi(h);
        try {
            const card = ui.root.querySelector('.ncsc-results').querySelectorAll('.ncsc-result-metric')
                .find(item => item.querySelector('h3').textContent === 'What you have in place');
            const model = resultModel((await h.client.read('assessment-a')).assessment, metadata(), h.organisationId);
            const shown = card.querySelector('.ncsc-result-value').textContent;
            if (headline) {
                expect(shown).toBe(headline); expect(card.textContent).not.toContain('Not enough answers');
                if (upTo) expect(card.querySelector('.ncsc-result-upper').textContent).toContain(upTo);
                else expect(card.querySelector('.ncsc-result-upper')).toBeNull();
            } else {
                expect(shown).toBe('Not enough answers to estimate yet, confirm your Unknowns first');
                expect(card.querySelector('.ncsc-result-upper')).toBeNull();
                expect(card.textContent).toContain('Only 6 of 14 answers are Yes, Partial or No. Most answers are Unknown or Not applicable, so the range is too wide to be useful. Range so far: ' + model.attainment + '. Start a new assessment once more answers are known.');
                // Submitted answers cannot be changed, so the customer is not asked to confirm them.
                expect(card.textContent).not.toContain('Confirm the Unknown answers');
                expect(card.textContent).not.toMatch(/resolved/i);
            }
        } finally { ui.controller.destroy(); }
    });
    test('without an action to start a new assessment, not enough answers does not suggest one', async () => {
        const h = await backend(); await h.execute(createCommand());
        const rows = allResponses('unknown'); rows[0].optionId = 'yes';
        await h.execute(saveCommand('assessment-a', 0, 'save-a', rows)); await h.execute(submitCommand());
        const ui = await resumeUi(h, { presentationMode: 'read-only' });
        try {
            const card = ui.root.querySelector('.ncsc-results').querySelectorAll('.ncsc-result-metric')
                .find(item => item.querySelector('h3').textContent === 'What you have in place');
            expect(card.querySelector('.ncsc-result-value').textContent).toBe('Not enough answers to estimate yet, confirm your Unknowns first');
            expect(card.textContent).toContain('Only 1 of 14 answers are Yes, Partial or No. Most answers are Unknown or Not applicable, so the range is too wide to be useful. Range so far: ');
            expect(card.textContent).not.toContain('Start a new assessment');
        } finally { ui.controller.destroy(); }
    });
    test.each([['outputSha256'], ['responseSetSha256']])('rejects a malformed %s even though provenance is not displayed', async field => {
        const { h, assessment } = await submitted();
        if (field === 'outputSha256') assessment.submission.evaluation.outputSha256 = 'not-a-digest';
        else assessment.submission.responseSetSha256 = 'not-a-digest';
        expect(resultModel(assessment, metadata(), h.organisationId)).toBeNull();
    });
    test('rejects coherently rescaled weights that contradict the accepted profile', async () => {
        expect(createAcceptedNcscFrameworkProfile().questions.every(question => question.weight === 1)).toBe(true);
        const { h, assessment } = await submitted();
        const evaluation = assessment.submission.evaluation;
        evaluation.atoms.forEach(atom => { atom.weight *= 2; atom.lowerCreditUnits *= 2; atom.upperCreditUnits *= 2; });
        [evaluation, ...evaluation.domains, ...evaluation.controls].forEach(group => {
            group.attainment.denominatorWeight *= 2;
            group.attainment.lowerCreditUnits *= 2; group.attainment.upperCreditUnits *= 2;
        });
        // Counts, coverage and percentage ranges still agree; only the weight contract is false.
        expect(resultModel(assessment, metadata(), h.organisationId)).toBeNull();
    });
    test.each(['attested', 'independently_reviewed_current'])('rejects coherent %s evidence claims absent from this saved-assessment adapter', async evidenceState => {
        const { h, assessment } = await submitted(), evaluation = assessment.submission.evaluation;
        evaluation.atoms.forEach(atom => { atom.evidenceState = evidenceState; });
        [evaluation, ...evaluation.domains, ...evaluation.controls].forEach(group => {
            const evidence = group.evidence;
            Object.keys(evidence.distribution).forEach(key => { evidence.distribution[key] = key === evidenceState ? evidence.denominator : 0; });
            ['providedCoverage', 'substantiatedCoverage', 'testedCoverage'].forEach(key => {
                const covered = key === 'providedCoverage' || evidenceState === 'independently_reviewed_current';
                evidence[key].numerator = covered ? evidence.denominator : 0;
                evidence[key].percentTenths = covered ? 1000 : 0;
                evidence[key].display = covered ? '100.0%' : '0.0%';
            });
        });
        expect(resultModel(assessment, metadata(), h.organisationId)).toBeNull();
    });
    test('#1127: the submitted count adds back v2 Not applicable answers left out of the scoring total', () => {
        const { submittedCount } = require('../api/shared/protectedAssets/ncscQuestionnaire');
        expect(submittedCount({ total: 15, notApplicable: 1, notApplicableExcluded: true })).toBe(16);
        expect(submittedCount({ total: 14, notApplicable: 0, notApplicableExcluded: false })).toBe(14);
    });
    test('#1127: all "I don\'t know" answers read as submitted, not as unanswered', async () => {
        const h = await backend(), ui = await createInUi(h);
        metadata().questions.forEach((_, index) => choose(ui, index, 'unknown'));
        submitUi(ui); await until(() => ui.root.querySelector('.ncsc-result-metric'));
        const total = metadata().questions.length;
        const card = ui.root.querySelectorAll('.ncsc-result-metric').find(metric => metric.querySelector('h3').textContent === 'Answer totals');
        expect(card.textContent).toContain(total + ' submitted');
        expect(card.textContent).toContain('0 of ' + total + ' answered Yes, Partial or No');
        expect(ui.root.textContent).not.toMatch(/Questions answered/);
    });
    test('new submission and reopening show separate measures and native drill-downs', async () => {
        const h = await backend(), ui = await createInUi(h);
        metadata().questions.forEach((_, index) => choose(ui, index, 'yes'));
        submitUi(ui); await until(() => ui.root.querySelector('.ncsc-result-metric'));
        const panel = ui.root.querySelector('.ncsc-results');
        expect(panel.getAttribute('aria-label')).toBe('Assessment results');
        const metrics = panel.querySelectorAll('.ncsc-result-metric');
        expect(metrics.map(card => card.querySelector('h3').textContent)).toEqual(['What you have in place', 'Answer totals']);
        expect(metrics[0].querySelector('.ncsc-result-value').textContent).toBe('100% in place');
        expect(panel.querySelector('.ncsc-result-action')).toBeNull();
        // One figure is shown, so the caption does not talk about a lower and a higher figure.
        expect(metrics[0].querySelector('.ncsc-result-upper')).toBeNull();
        expect(metrics[0].textContent).not.toMatch(/lower figure|higher figure/);
        // Internal calculation provenance and the always-empty evidence measure stay out of customer results.
        expect(panel.querySelector('.ncsc-result-provenance')).toBeNull();
        for (const hidden of ['Calculation inputs and versions', 'SHA-256', 'Evaluator', 'Score contract', 'Supporting evidence', 'Evidence: Not provided']) {
            expect(panel.textContent).not.toContain(hidden);
        }
        expect(panel.textContent).toContain('Not calculated'); expect(panel.textContent).toContain('use Change over time on the Overview');
        expect(panel.querySelectorAll('.ncsc-result-control')).toHaveLength(metadata().controls.length);
        // The four added controls are named as in the Improvement Plan; the framework label is not repeated on each row.
        // One drop-down per NCSC function; each topic inside it is a headed section, not another drop-down.
        expect(panel.querySelectorAll('.ncsc-result-control').every(item => item.tagName === 'SECTION')).toBe(true);
        const controlNames = panel.querySelectorAll('.ncsc-result-control').map(item => item.querySelector('.ncsc-result-control-title').textContent);
        expect(controlNames.filter(name => /Critical Control extension/.test(name))).toEqual([]);
        expect(controlNames.some(name => name.startsWith('Provide and use a password manager — '))).toBe(true);
        expect(metadata().controls.filter(item => item.title.startsWith('No Fries Critical Control extension — '))).toHaveLength(4);
        expect(panel.textContent).toContain('Suggested next actions'); expect(panel.textContent).toContain('Useful evidence');
        expect(panel.querySelector('.ncsc-result-basis').textContent).toBe('Based on your own answers.');
        expect(panel.textContent).not.toContain('not an audit or certification');
        const before = panel.textContent; ui.controller.destroy(); expect(ui.root.textContent).toBe('');
        const restored = await resumeUi(h, { presentationMode: 'read-only' });
        expect(restored.root.querySelector('.ncsc-results').textContent).toBe(before);
        expect(control(restored, 'Review and submit')).toBeUndefined(); restored.controller.destroy();
    });
    test('mixed answers display the independently specified golden range and pending rationale as plain text', async () => {
        const h = await backend(), source = require('./fixtures/ncscAcceptedEvaluation.json');
        const rationale = '<img src=x onerror=alert(1)> Synthetic pending claim';
        await h.execute(createCommand());
        await h.execute(saveCommand('assessment-a', 0, 'mixed-save', source.input.atomInputs.map(atom => ({ itemId: atom.itemId,
            optionId: atom.response.optionId, rationale: atom.response.optionId === 'not_applicable' ? { text: rationale } : null }))));
        await h.execute(submitCommand()); const ui = await resumeUi(h);
        const panel = ui.root.querySelector('.ncsc-results');
        const reported = panel.querySelectorAll('.ncsc-result-metric').find(card => card.querySelector('h3').textContent === 'What you have in place');
        expect(reported.querySelector('.ncsc-result-value').textContent).toBe('46% in place');
        expect(reported.querySelector('.ncsc-result-upper').textContent).toBe('Up to 61% if your 2 Unknown answers are Yes');
        // The bar sits under the figure; it is drawn from the same text figures and hidden from screen readers.
        // #1551: a plain verdict sits under the whole-number figure, and one basis line closes the block.
        expect(reported.children.map(node => node.className)).toEqual(['', 'ncsc-result-value', 'score-band score-band-fair', 'ncsc-meter', 'ncsc-result-upper', 'ncsc-result-basis', 'dashboard-button ncsc-result-action']);
        expect(reported.querySelector('.score-band').textContent).toBe('Getting there');
        expect(reported.querySelector('.ncsc-meter').getAttribute('aria-hidden')).toBe('true');
        expect(panel.querySelector('.ncsc-result-method').textContent).toContain('The lower figure is what you reported as in place. The higher figure shows what could be in place if Unknown and Not applicable answers turn out to be in place.');
        const resolved = panel.querySelectorAll('.ncsc-result-metric').find(card => card.querySelector('h3').textContent === 'Answer totals');
        expect(resolved.textContent).toContain('12 of 14'); expect(resolved.textContent).toContain('85.7%');
        const assessment = (await h.client.read('assessment-a')).assessment;
        const projected = resultModel(assessment, metadata(), h.organisationId);
        expect(projected).toMatchObject({ denominatorWeight: 14, lowerCreditUnits: 13, upperCreditUnits: 17, attainment: '46.4%–60.7%',
            lowerDisplay: '46.4%', upperDisplay: '60.7%' });
        projected.domains.forEach((domain, index) => {
            const evaluated = assessment.submission.evaluation.domains[index];
            expect(domain).toMatchObject({ lowerPercentTenths: evaluated.attainment.lowerPercentTenths,
                upperPercentTenths: evaluated.attainment.upperPercentTenths, denominatorWeight: evaluated.attainment.denominatorWeight,
                completed: evaluated.countsCompletion.completionNumerator, total: evaluated.countsCompletion.completionDenominator });
        });
        // One total that already includes the not applicable answer, so it cannot read as 3 separate items.
        expect(panel.textContent).toContain('Answers still to confirm: 2 (1 Unknown and 1 not applicable).');
        expect(panel.textContent).not.toMatch(/Marked not applicable, to confirm/);
        expect(panel.textContent).toContain(rationale); expect(panel.querySelectorAll('img')).toHaveLength(0);
        expect(panel.querySelectorAll('script')).toHaveLength(0); ui.controller.destroy();
    });
    test.each([
        ['wrong profile', a => { a.submission.evaluation.provenance.profileRef.catalogueSha256 = 'f'.repeat(64); }],
        ['wrong revision', a => { a.submission.evaluation.provenance.assessmentRevision = 'rev-99'; }],
        ['wrong organisation', a => { a.submission.evaluation.provenance.organisationId = 'other-organisation'; }],
        ['wrong assessment', a => { a.submission.evaluation.provenance.assessmentId = 'another-assessment'; }],
        ['wrong time', a => { a.submission.evaluation.provenance.scoreAsOf = '2026-09-01T00:00:00.000Z'; }],
        ['missing control', a => { a.submission.evaluation.controls.pop(); }],
        ['duplicate control', a => { a.submission.evaluation.controls[1] = a.submission.evaluation.controls[0]; }],
        ['wrong question mapping', a => { a.submission.evaluation.atoms[0].controlId = 'other-control'; }],
        ['changed saved answer', a => { a.responses[0].optionId = 'no'; }],
        ['invalid range', a => { a.submission.evaluation.attainment.upperPercentTenths = -1; }],
        ['misleading display', a => { a.submission.evaluation.attainment.lowerDisplay = 'Fully compliant'; }],
        ['invented risk', a => { a.submission.evaluation.remediationPriority.status = 'calculated'; }],
        ['unknown trend', a => { a.submission.evaluation.trend.status = 'improved'; }],
        ['missing hash', a => { delete a.submission.evaluation.outputSha256; }],
        ['wrong evidence snapshot digest', a => { a.submission.evaluation.provenance.evidenceSnapshot.sha256 = 'f'.repeat(64); }],
        ['wrong risk snapshot digest', a => { a.submission.evaluation.provenance.riskContextSnapshot.sha256 = 'f'.repeat(64); }],
        ['wrong mapping digest', a => { a.submission.evaluation.provenance.mappingSha256 = 'f'.repeat(64); }],
        ['wrong weight-set digest', a => { a.submission.evaluation.provenance.weightSetSha256 = 'f'.repeat(64); }],
        ['wrong scored-atom-set digest', a => { a.submission.evaluation.provenance.scoredAtomSetSha256 = 'f'.repeat(64); }],
        ['wrong applicability-basis digest', a => { a.submission.evaluation.provenance.applicabilityBasisSha256 = 'f'.repeat(64); }],
        ['unsupported rounding rule', a => { a.submission.evaluation.provenance.roundingRule = 'decimal-floor-v1'; }],
        ['unsupported evaluator', a => { a.submission.evaluation.provenance.evaluatorId = 'different-evaluator'; }],
        ['unsupported evaluator version', a => { a.submission.evaluation.provenance.evaluatorVersion = 'next-version'; }],
        ['unsupported evaluator source', a => { a.submission.evaluation.provenance.evaluatorSourceSha256 = 'f'.repeat(64); }],
        ['unsupported mapping version', a => { a.submission.evaluation.provenance.mappingVersion = 'next-mapping'; }],
        ['unsupported weight version', a => { a.submission.evaluation.provenance.weightSetVersion = 'next-weights'; }],
        ['impossible unknown count', a => { a.submission.evaluation.countsCompletion.unknown = 999; }],
        ['wrong coverage population', a => { a.submission.evaluation.evidence.substantiatedCoverage.denominator = 1; }],
        ['wrong evidence coverage', a => { const v = a.submission.evaluation.evidence.substantiatedCoverage; v.numerator = 14; v.percentTenths = 1000; v.display = '100.0%'; }],
        ['overall range disagrees with controls', a => { const v = a.submission.evaluation.attainment; v.lowerPercentTenths = 500; v.lowerDisplay = '50.0%'; }],
        ['domain credit disagrees with atoms', a => { a.submission.evaluation.domains[0].attainment.lowerCreditUnits = 0; }],
        ['atom credit disagrees with saved answer', a => { a.submission.evaluation.atoms[0].lowerCreditUnits = 0; }],
        ['control population disagrees with atoms', a => { a.submission.evaluation.controls[0].countsCompletion.totalAtoms = 2; }],
        ['unsupported approved N/A', a => { a.submission.evaluation.atoms[0].applicable = false; }],
        ['evidence distribution disagrees with atoms', a => { a.submission.evaluation.evidence.distribution.not_provided = 0; }],
        ['incomplete evidence', a => { delete a.submission.evaluation.evidence; }]
    ])('refuses %s while leaving the input untouched', async (_name, mutate) => {
        const { h, assessment } = await submitted(); mutate(assessment); const before = clone(assessment);
        expect(resultModel(assessment, metadata(), h.organisationId)).toBeNull(); expect(assessment).toEqual(before);
    });
    test.each([undefined, '', 'another-authorised-organisation'])('missing or different mount organisation %s never renders another organisation result', async organisationId => {
        const { h, assessment } = await submitted();
        expect(resultModel(assessment, metadata(), organisationId)).toBeNull();
        const ui = await resumeUi(h, { organisationId });
        expect(ui.root.textContent).toContain('Results are unavailable for this submission');
        expect(ui.root.querySelectorAll('.ncsc-result-metric')).toHaveLength(0);
        expect(control(ui, 'Review and submit')).toBeUndefined(); ui.controller.destroy();
    });
    test('bad result projection retains submitted answers, never a partial score', async () => {
        const { h } = await submitted();
        const client = { ...h.client, read: async (...args) => {
            const result = clone(await h.client.read(...args)); result.assessment.submission.evaluation.evidence = null; return result;
        } };
        const ui = await resumeUi(h, { client });
        expect(ui.root.textContent).toContain('Results are unavailable for this submission');
        expect(ui.root.querySelectorAll('.ncsc-result-metric')).toHaveLength(0);
        expect(ui.root.querySelectorAll('input').every(input => input.disabled)).toBe(true);
        expect(control(ui, 'Review and submit')).toBeUndefined(); ui.controller.destroy();
    });
    test('an old submitted response cannot populate a replacement tenant mount', async () => {
        const { h } = await submitted(), wait = deferred();
        const ui = mountUi(h, { client: { ...h.client, read: async (...args) => { const response = await h.client.read(...args); await wait.promise; return response; } } });
        await until(() => savedActions(ui).length > 0);
        savedActions(ui)[0].click();
        const replacementBackend = await backend({ tenantId: 'synthetic-results-other' });
        const replacement = mountUi(replacementBackend, { dom: ui });
        await until(() => replacement.root.textContent.includes('No saved assessments yet.'));
        wait.resolve(); await pause(); await pause();
        expect(replacement.root.textContent).not.toContain('What you have in place');
        expect(replacement.root.querySelector('.ncsc-results')).toBeNull(); replacement.controller.destroy();
    });
});

describe('questionnaire form accessibility', () => {
    test('every accepted question has an adjacent guidance example without changing or saving an answer', async () => {
        const h = await backend(); await h.execute(createCommand());
        const ui = mountUi(h, { initialAssessmentId: 'assessment-a' });
        try {
            await until(() => byId(ui, 'ncsc-question-text'));
            const retainedRecords = clone(h.records), retainedCalls = h.calls.length;
            const acceptedDisplay = JSON.stringify(metadata()), examples = new Set();
            for (const [index, question] of metadata().questions.entries()) {
                navigate(ui, index);
                const fieldset = ui.root.querySelector('fieldset'), hint = byId(ui, 'ncsc-input-guidance-' + question.id);
                expect(fieldset.querySelector('legend').textContent).toBe(question.smallBusiness.question);
                expect(hint).toBeUndefined();
                expect(fieldset.getAttribute('aria-describedby')).toBeNull();
                const guidance = ui.root.querySelectorAll('details').find(item => item.querySelector('summary').textContent === 'Guidance and evidence examples');
                const example = guidance.querySelector('.ncsc-input-example');
                expect(example.textContent).toMatch(/^Example: .+ (Yes|Partial|No|Unknown)\b/);
                examples.add(example.textContent);
                expect(guidance.textContent).toContain(question.guidance.summary);
                [...question.guidance.evidenceExamples, ...question.guidance.startingActions].forEach(text => expect(guidance.textContent).toContain(text));
                expect(guidance.textContent).toContain('records you can consult to check your answer');
                expect(guidance.textContent).not.toContain('Document upload');
                expect(fieldset.querySelectorAll('input')).toHaveLength(question.responseOptionIds.length);
                expect(fieldset.querySelectorAll('input').every(input => input.checked === false)).toBe(true);
                expect(ui.root.querySelectorAll('textarea')).toHaveLength(0);
                expect(ui.root.querySelectorAll('input').some(input => input.type === 'file')).toBe(false);
            }
            expect(examples.size).toBe(metadata().questions.length);
            expect(JSON.stringify(metadata())).toBe(acceptedDisplay);
            expect(h.records).toEqual(retainedRecords); expect(h.calls).toHaveLength(retainedCalls);
            expect(h.calls.every(call => call.init.method === 'GET')).toBe(true);
        } finally { ui.controller.destroy(); }
    });

    test('reading examples and navigating preserves the person’s unsaved choice without a transport write', async () => {
        const h = await backend(); await h.execute(createCommand());
        const ui = mountUi(h, { initialAssessmentId: 'assessment-a' });
        try {
            await until(() => byId(ui, 'ncsc-question-text'));
            const retainedRecords = clone(h.records), retainedCalls = h.calls.length;
            choose(ui, 0, 'partial');
            const guidance = ui.root.querySelectorAll('details').find(item => item.querySelector('summary').textContent === 'Guidance and evidence examples');
            guidance.open = true;
            expect(guidance.querySelector('.ncsc-input-example').textContent).toContain('Example:');
            control(ui, 'Next question').click(); control(ui, 'Previous question').click();
            expect(byId(ui, 'ncsc-answer-' + metadata().questions[0].id + '-partial').checked).toBe(true);
            expect(byId(ui, 'ncsc-save-status').textContent).toContain('not saved yet');
            expect(h.records).toEqual(retainedRecords); expect(h.calls).toHaveLength(retainedCalls);
        } finally { ui.controller.destroy(); }
    });

    test.each([['wide', false, false], ['narrow', true, false]])('on %s screens the choices follow the question and help is one closed disclosure (F1-R09, #720)', async (_label, narrow, openByDefault) => {
        const h = await backend(), dom = interactiveDom(); const queries = [];
        dom.window.matchMedia = query => { queries.push(query); return { matches: narrow && query === '(max-width: 30rem)' }; };
        const ui = await createInUi(h, { dom });
        try {
            const question = metadata().questions[0];
            const fieldset = ui.root.querySelector('fieldset');
            const beforeChoices = fieldset.children.slice(0, fieldset.children.findIndex(child => child.className === 'ncsc-answer-tiles'));
            expect(beforeChoices.map(child => child.tagName.toLowerCase())).toEqual(['legend']);
            expect(fieldset.querySelectorAll('details')).toHaveLength(0);
            const help = byId(ui, 'ncsc-question-help-' + question.id);
            expect(help.tagName.toLowerCase()).toBe('details');
            expect(help.children[0].tagName.toLowerCase()).toBe('summary');
            expect(help.children[0].textContent).toBe('Help with this question');
            const layout = ui.root.querySelector('.ncsc-focus-layout');
            expect(layout.children[0].contains(fieldset)).toBe(true);
            expect(layout.children[1].contains(help)).toBe(true);
            expect(layout.children[1].contains(byId(ui, 'ncsc-glossary'))).toBe(true);
            expect(Boolean(help.open)).toBe(openByDefault);
            // No content is lost: the example, checks, framework wording and every answer meaning remain.
            expect(help.textContent).toContain('Example: ' + question.smallBusiness.example);
            question.smallBusiness.checks.forEach(text => expect(help.textContent).toContain(text));
            expect(help.textContent).toContain(question.prompt);
            expect(help.textContent).toContain('What the answers mean');
            for (const id of question.responseOptionIds) {
                const input = byId(ui, `ncsc-answer-${question.id}-${id}`), definition = byId(ui, input.getAttribute('aria-describedby'));
                expect(definition.textContent.length).toBeGreaterThan(0);
                expect(definition.textContent.length).toBeLessThan(80);
            }
            // The person's open or closed choice survives the re-render that answering causes.
            help.open = !openByDefault; event(help, 'toggle');
            choose(ui, 0, 'partial');
            expect(Boolean(byId(ui, 'ncsc-question-help-' + question.id).open)).toBe(!openByDefault);
        } finally { ui.controller.destroy(); }
    });

    test('native answer labels explain current implementation and pending N/A without suggesting an available approval action', async () => {
        const h = await backend(), ui = await createInUi(h), question = metadata().questions[0];
        const explanations = {
            yes: 'All parts of this statement are in place across your declared scope.',
            partial: 'Plans alone do not count.', no: 'including when work is only planned.',
            unknown: 'not have enough information', not_applicable: 'count as not yet met, and they stay in your result. There is no review that changes that.'
        };
        for (const [id, explanation] of Object.entries(explanations)) {
            const input = byId(ui, `ncsc-answer-${question.id}-${id}`), label = input.parentElement;
            expect(label.tagName).toBe('LABEL'); expect(label.getAttribute('for')).toBe(input.id);
            expect(byId(ui, input.getAttribute('aria-labelledby')).textContent).toBe(metadata().responseOptions.find(option => option.id === id).label);
            expect(byId(ui, input.getAttribute('aria-describedby')).parentElement.parentElement).toBe(label);
            expect(byId(ui, 'ncsc-question-help-' + question.id).textContent).toContain(explanation);
        }
        choose(ui, 0, 'not_applicable', 'Synthetic pending exclusion.');
        const help = byId(ui, `ncsc-rationale-help-${question.id}`);
        expect(byId(ui, `ncsc-rationale-${question.id}`).getAttribute('aria-describedby')).toBe(help.id);
        expect(help.textContent).toContain('count as not yet met, and they stay in your result. There is no review that changes that.');
        expect(help.textContent).not.toMatch(/reviewer confirms|Reviews are coming soon|Approval is not available/i);
        expect(help.textContent).not.toContain('until reviewed');
        expect(h.records).toHaveLength(1); ui.controller.destroy();
    });

    test('sensitive-request N/A guidance covers every request type without changing saved answers', async () => {
        const h = await backend(), ui = await createInUi(h), questions = metadata().questions;
        const index = questions.findIndex(question => question.id === 'NF-NCSC-CC-SV-01-Q1');
        const id = questions[index].id, explanation = 'Synthetic scope: no payment requests.';
        const acceptedDisplay = JSON.stringify(metadata());
        try {
            choose(ui, index, 'not_applicable', explanation);
            const help = byId(ui, `ncsc-rationale-help-${id}`);
            expect(byId(ui, `ncsc-rationale-${id}`).getAttribute('aria-describedby')).toBe(help.id);
            expect(help.textContent).toContain('Not handling payments is not enough');
            for (const requestType of ['payment or bank-detail changes', 'password or MFA resets', 'account recovery', 'sensitive-data changes']) {
                expect(help.textContent).toContain(requestType);
            }
            expect(help.textContent).toContain('all outside your declared scope');
            expect(help.textContent).toContain('If you are unsure, choose Unknown.');
            expect(help.textContent).toContain('There is no review that changes that.');
            expect(help.textContent).not.toContain('Reviews are coming soon.');
            expect(h.records).toHaveLength(1);
            control(ui, 'Save progress').click();
            await until(() => ui.root.textContent.includes('Your progress is saved.'));
            expect(h.records[1].payload.responses).toEqual([{ itemId: id, optionId: 'not_applicable', rationale: { text: explanation } }]);
            expect(byId(ui, `ncsc-rationale-${id}`).value).toBe(explanation);
            expect(byId(ui, `ncsc-rationale-help-${id}`).textContent).toContain('Not handling payments is not enough');
            expect(JSON.stringify(metadata())).toBe(acceptedDisplay);
            const readOnly = await resumeUi(h, { presentationMode: 'read-only' });
            try {
                navigate(readOnly, index);
                expect(byId(readOnly, `ncsc-rationale-${id}`).readOnly).toBe(true);
                expect(readOnly.root.textContent).not.toContain('Not handling payments is not enough');
            } finally { readOnly.controller.destroy(); }

            choose(ui, index, 'unknown');
            expect(byId(ui, `ncsc-rationale-${id}`)).toBeUndefined();
            expect(ui.root.textContent).not.toContain('Not handling payments is not enough');
            choose(ui, index, 'not_applicable', explanation);
            expect(ui.root.textContent).toContain('Not handling payments is not enough');
            choose(ui, 0, 'not_applicable', 'Synthetic unrelated exclusion.');
            expect(ui.root.textContent).not.toContain('Not handling payments is not enough');
            expect(byId(ui, `ncsc-rationale-help-${questions[0].id}`).textContent).toContain('There is no review that changes that.');
            expect(byId(ui, `ncsc-rationale-help-${questions[0].id}`).textContent).not.toContain('Reviews are coming soon.');
            expect(h.records).toHaveLength(2);
        } finally { ui.controller.destroy(); }
    });

    test('official source links stay in question guidance and preserve the open draft in a separate tab', async () => {
        const h = await backend(), ui = await createInUi(h), question = metadata().questions[0];
        const guidance = ui.root.querySelectorAll('details').find(item => item.querySelector('summary').textContent === 'Guidance and evidence examples');
        expect(guidance.textContent).toContain('Why we ask'); expect(guidance.textContent).toContain(metadata().sourceDisclosure);
        const links = guidance.querySelectorAll('a');
        expect(links).toHaveLength(question.sources.length);
        links.forEach((link, index) => {
            expect(link.href).toBe(question.sources[index].url);
            expect(link.target).toBe('_blank'); expect(link.rel).toBe('noopener noreferrer');
            expect(link.textContent).toContain('opens in a new tab');
            expect(link.parentElement.textContent).toContain(question.sources[index].lastVerifiedAt);
        });
        const licence = ui.root.querySelector('.ncsc-provenance').querySelector('a');
        expect(licence.target).toBe('_blank'); expect(licence.rel).toBe('noopener noreferrer');
        const provenance = ui.root.querySelector('.ncsc-provenance').textContent;
        expect(provenance).not.toContain('Paid or customer-facing release'); expect(provenance).toContain('not every Minimum Standard requirement');
        expect(provenance).toContain('licensed under CC BY 4.0. Changes were made.'); expect(provenance).toContain('not an NCSC certification, score or endorsement');
        expect(provenance).not.toContain('version-pinned');
        expect(h.records).toHaveLength(1); ui.controller.destroy();
    });

    test('missing answers describe every radio and identify each question in the focused summary', async () => {
        const h = await backend(), ui = await createInUi(h), questions = metadata().questions;
        submitUi(ui); await pause();
        const summary = ui.root.querySelector('.ncsc-errors'), links = summary.querySelectorAll('a');
        expect(ui.document.activeElement).toBe(summary);
        expect(links).toHaveLength(questions.length);
        expect(new Set(links.map(link => link.textContent)).size).toBe(questions.length);
        questions.forEach((question, index) => {
            expect(links[index].textContent).toBe('Question ' + (index + 1) + ': Choose an answer, including Unknown when appropriate.');
            expect(links[index].href).toBe('#ncsc-answer-' + question.id + '-' + question.responseOptionIds[0]);
        });
        links[1].click();
        const question = questions[1], errorId = `ncsc-error-${question.id}`;
        expect(ui.document.activeElement).toBe(byId(ui, `ncsc-answer-${question.id}-${question.responseOptionIds[0]}`));
        expect(ui.root.querySelector('fieldset').getAttribute('aria-describedby')).toBe(errorId);
        for (const id of question.responseOptionIds) {
            const radio = byId(ui, `ncsc-answer-${question.id}-${id}`);
            expect(radio.getAttribute('aria-invalid')).toBe('true');
            expect(radio.getAttribute('aria-describedby')).toBe(radio.id + '-help ' + errorId);
            expect(byId(ui, errorId).textContent).toContain('Choose an answer');
        }
        expect(h.records).toHaveLength(1); ui.controller.destroy();
    });

    test('pending N/A errors describe the rationale and retain its help without invalidating radio choices', async () => {
        const h = await backend(), ui = await createInUi(h), question = metadata().questions[0];
        choose(ui, 0, 'not_applicable', ' ');
        control(ui, 'Save progress').click(); await pause();
        const summary = ui.root.querySelector('.ncsc-errors'); expect(ui.document.activeElement).toBe(summary);
        summary.querySelector('a').click();
        const rationale = byId(ui, `ncsc-rationale-${question.id}`);
        expect(ui.document.activeElement).toBe(rationale);
        expect(rationale.getAttribute('aria-describedby').split(' ')).toEqual([`ncsc-rationale-help-${question.id}`, `ncsc-error-${question.id}`]);
        expect(rationale.getAttribute('aria-invalid')).toBe('true');
        expect(ui.root.querySelector('fieldset').getAttribute('aria-describedby')).toBeNull();
        expect(ui.root.querySelectorAll('input').every(input => input.getAttribute('aria-invalid') === null)).toBe(true);
        expect(h.records).toHaveLength(1); ui.controller.destroy();
    });

    test('a corrected scope has no obsolete validation error after a known create rejection', async () => {
        const h = await backend(), create = jest.fn(async () => { throw { code: 'ncsc_request_too_large', statusCode: 413, ambiguous: false }; });
        const ui = mountUi(h, { client: { ...h.client, create } });
        await until(() => control(ui, 'Start an assessment'));
        control(ui, 'Change scope').click(); control(ui, 'Create assessment').click();
        expect(byId(ui, 'ncsc-scope').getAttribute('aria-invalid')).toBe('true');
        enter(byId(ui, 'ncsc-scope'), 'Synthetic corrected scope.');
        const start = control(ui, 'Create assessment'); start.focus(); start.click();
        await until(() => ui.root.textContent.includes('too large for this operation'));
        expect(create).toHaveBeenCalledTimes(1);
        expect(byId(ui, 'ncsc-scope').value).toBe('Synthetic corrected scope.');
        expect(byId(ui, 'ncsc-scope').getAttribute('aria-invalid')).toBeNull();
        expect(byId(ui, 'ncsc-scope').getAttribute('aria-describedby')).toBe('ncsc-scope-note ncsc-scope-help');
        expect(ui.root.querySelector('.ncsc-errors').hidden).toBe(true);
        expect(ui.root.textContent).not.toContain('Enter a nonblank scope');
        expect(h.records).toHaveLength(0); ui.controller.destroy();
    });

    test('D-004: a saved scope written on separate lines reads as a list on review; the saved declaration stays exact', async () => {
        const h = await backend(), ui = mountUi(h); await until(() => control(ui, 'Start an assessment'));
        control(ui, 'Change scope').click();
        const input = byId(ui, 'ncsc-scope');
        const text = 'Included: 12 staff and their laptops\nIncluded: Auckland office\nExcluded: warehouse systems';
        enter(input, text); control(ui, 'Create assessment').click(); await until(() => control(ui, 'Save progress'));
        expect(h.records[0].payload.scopePopulation.description).toBe(text);
        const declaration = ui.root.querySelector('.ncsc-scope');
        expect(declaration.querySelectorAll('li')).toHaveLength(0);
        expect(declaration.querySelectorAll('p').map(item => item.textContent)).toContain(text);
        control(ui, 'Review and submit').click();
        expect(ui.root.querySelector('.ncsc-review-scope').querySelectorAll('li').map(item => item.textContent))
            .toEqual(['Included: 12 staff and their laptops', 'Included: Auckland office', 'Excluded: warehouse systems']);
        ui.controller.destroy();
    });

    test.each([false, true])('save failure updates the mounted live region and preserves focus ownership (outside: %s)', async outsideFocus => {
        const h = await backend(), wait = deferred(), save = jest.fn(async () => { await wait.promise; throw { code: 'ncsc_unavailable', statusCode: 503, ambiguous: true }; });
        const ui = await createInUi(h, { client: { ...h.client, save } }); choose(ui, 0, 'unknown');
        const status = ui.root.querySelector('[role="status"]');
        const submit = control(ui, 'Save progress'); submit.focus(); submit.click();
        await until(() => ui.root.textContent.includes('Saving your answers'));
        expect(ui.root.querySelector('[role="status"]')).toBe(status);
        const outside = ui.document.createElement('button'); if (outsideFocus) outside.focus();
        wait.resolve(); await until(() => ui.root.textContent.includes('This operation is unconfirmed'));
        expect(ui.root.querySelector('[role="status"]')).toBe(status);
        expect(status.getAttribute('aria-live')).toBe('polite'); expect(status.getAttribute('aria-atomic')).toBe('true');
        expect(status.textContent).toContain('Retry the same operation');
        expect(ui.document.activeElement).toBe(outsideFocus ? outside : byId(ui, 'ncsc-save-status'));
        expect(byId(ui, 'ncsc-save-status').getAttribute('aria-live')).toBe('polite');
        expect(byId(ui, 'ncsc-save-status').textContent).toBe(status.textContent);
        expect(save).toHaveBeenCalledTimes(1); expect(h.records).toHaveLength(1); ui.controller.destroy();
    });

    test('save acknowledgment updates the existing live region', async () => {
        const h = await backend(), wait = deferred();
        const ui = await createInUi(h, { client: { ...h.client, save: async (...args) => { await wait.promise; return h.client.save(...args); } } });
        choose(ui, 0, 'unknown'); const status = ui.root.querySelector('[role="status"]');
        control(ui, 'Save progress').click();
        await until(() => ui.root.textContent.includes('Saving your answers'));
        expect(ui.root.querySelector('[role="status"]')).toBe(status);
        wait.resolve(); await until(() => status.textContent.includes('Your progress is saved.'));
        expect(ui.root.querySelector('[role="status"]')).toBe(status);
        expect(h.versions.values().next().value.envelope.revision).toBe(1); ui.controller.destroy();
    });

    test('a delayed save failure preserves newer typing and its focus and selection', async () => {
        const h = await backend(), wait = deferred();
        const ui = await createInUi(h, { client: { ...h.client, save: async () => { await wait.promise; throw { code: 'ncsc_unavailable', statusCode: 503, ambiguous: true }; } } });
        choose(ui, 0, 'not_applicable', 'Synthetic initial rationale.');
        const save = control(ui, 'Save progress'); save.focus(); save.click();
        await until(() => ui.root.textContent.includes('Saving your answers'));
        const id = `ncsc-rationale-${metadata().questions[0].id}`, input = byId(ui, id);
        enter(input, 'Synthetic newer typing.'); input.focus(); input.setSelectionRange(3, 7);
        wait.resolve(); await until(() => ui.root.textContent.includes('This operation is unconfirmed'));
        expect(ui.document.activeElement).toBe(byId(ui, id)); expect(byId(ui, id).value).toBe('Synthetic newer typing.');
        expect(byId(ui, id).selectionStart).toBe(3); expect(byId(ui, id).selectionEnd).toBe(7);
        expect(h.records).toHaveLength(1); ui.controller.destroy();
    });
});

describe('questionnaire public controls and retained mutation intent', () => {
    test('starting an assessment focuses the first scope control, then the first question after create', async () => {
        const h = await backend(), ui = mountUi(h);
        await until(() => ui.root.textContent.includes('No saved assessments yet.'));
        const start = control(ui, 'Change scope'); start.focus(); start.click();
        expect(ui.document.activeElement).toBe(byId(ui, 'ncsc-scope-headcount'));
        expect(ui.root.contains(ui.document.activeElement)).toBe(true);
        enter(byId(ui, 'ncsc-scope'), 'Fictional test organisation.');
        const create = control(ui, 'Create assessment'); create.focus(); create.click();
        await until(() => control(ui, 'Save progress'));
        expect(ui.document.activeElement).toBe(ui.root.querySelector('.ncsc-question').querySelector('legend'));
        ui.controller.destroy();
    });

    test('clearing an answer retains an attached keyboard target and the unsaved state', async () => {
        const h = await backend(), ui = await createInUi(h);
        choose(ui, 0, 'not_applicable', 'Synthetic rationale');
        const clear = control(ui, 'Clear answer'); clear.focus(); clear.click();
        expect(ui.document.activeElement).toBe(control(ui, 'Clear answer'));
        expect(ui.root.contains(ui.document.activeElement)).toBe(true);
        expect(ui.root.querySelectorAll('input').every(input => !input.checked)).toBe(true);
        expect(byId(ui, `ncsc-rationale-${metadata().questions[0].id}`)).toBeUndefined();
    });

    test('saving retains an enabled focus target while pending and after acknowledgment', async () => {
        const h = await backend(), wait = deferred();
        const client = { ...h.client, save: async (...args) => { await wait.promise; return h.client.save(...args); } };
        const ui = await createInUi(h, { client }); choose(ui, 0, 'unknown');
        const save = control(ui, 'Save progress'); save.focus(); save.click();
        await until(() => ui.root.textContent.includes('Saving your answers'));
        expect(ui.root.contains(ui.document.activeElement)).toBe(true);
        expect(Boolean(ui.document.activeElement.disabled)).toBe(false);
        wait.resolve(); await until(() => ui.root.textContent.includes('Your progress is saved.'));
        expect(ui.root.contains(ui.document.activeElement)).toBe(true);
        expect(Boolean(ui.document.activeElement.disabled)).toBe(false);
        expect(h.versions.values().next().value.envelope.revision).toBe(1);
    });

    test('a delayed create does not pull focus back from outside the questionnaire', async () => {
        const h = await backend(), wait = deferred();
        const client = { ...h.client, create: async (...args) => { await wait.promise; return h.client.create(...args); } };
        const ui = mountUi(h, { client, startNew: true });
        await until(() => ui.root.textContent.includes('Setting up your assessment'));
        const outside = ui.document.createElement('button'); outside.focus();
        wait.resolve(); await until(() => control(ui, 'Save progress'));
        expect(ui.document.activeElement).toBe(outside);
        ui.controller.destroy();
    });

    test('a delayed save never steals focus back from outside the questionnaire', async () => {
        const h = await backend(), wait = deferred();
        const client = { ...h.client, save: async (...args) => { await wait.promise; return h.client.save(...args); } };
        const ui = await createInUi(h, { client }); choose(ui, 0, 'unknown');
        const save = control(ui, 'Save progress'); save.focus(); save.click();
        await until(() => ui.root.textContent.includes('Saving your answers'));
        const outside = ui.document.createElement('button'); outside.focus();
        wait.resolve(); await until(() => ui.root.textContent.includes('Your progress is saved.'));
        expect(ui.document.activeElement).toBe(outside);
    });

    test('create, N/A rationale, explicit clear, destroy/remount and resume use acknowledged API progress', async () => {
        const h = await backend(), ui = await createInUi(h), question = metadata().questions[0];
        expect(ui.root.textContent).toContain(question.prompt);
        expect(ui.root.querySelector('fieldset').querySelector('legend').textContent).toBe(question.smallBusiness.question);
        expect(ui.root.querySelectorAll('input').filter(input => input.type === 'radio').map(input => input.value)).toEqual(question.responseOptionIds);
        choose(ui, 0, 'not_applicable', '  Exact Māori claim\n界 \uD83D\uDE80  ');
        const rationale = byId(ui, `ncsc-rationale-${question.id}`); rationale.focus(); enter(rationale, rationale.value + '!');
        expect(byId(ui, rationale.id)).toBe(rationale); expect(ui.document.activeElement).toBe(rationale);
        expect(ui.root.textContent).toMatch(/unsaved/);
        control(ui, 'Save progress').click(); await until(() => h.records.filter(row => row.action === 'save').length === 1);
        await until(() => ui.root.textContent.includes('Your progress is saved'));
        expect(h.records[1].payload.responses).toEqual([{ itemId: question.id, optionId: 'not_applicable', rationale: { text: rationale.value } }]);
        expect(ui.root.querySelector('[role="status"]').getAttribute('aria-live')).toBe('polite');
        ui.controller.destroy(); const resumed = await resumeUi(h);
        expect(currentQuestion(resumed)).toBe(1);
        navigate(resumed, 0);
        expect(byId(resumed, rationale.id).value).toBe(rationale.value);
        expect(resumed.root.textContent).toMatch(/pending claim|not applicable, to confirm/i);
        control(resumed, 'Clear answer').click(); control(resumed, 'Save progress').click();
        await until(() => h.records.filter(row => row.action === 'save').length === 2);
        expect(h.records.at(-1).payload.responses).toEqual([{ itemId: question.id, optionId: null, rationale: null }]);
        resumed.controller.destroy(); const final = await resumeUi(h);
        expect(final.root.querySelectorAll('input').filter(input => input.type === 'radio').every(input => !input.checked)).toBe(true);
        expect(final.root.textContent).toMatch(/Last saved .+ NZ time\./); expect((await h.client.read(h.records[0].assessmentId)).assessment.revision).toBe(2); final.controller.destroy();
    });

    test.each([undefined, 'read-only', 'unknown', true])('missing or unknown presentation mode remains read-only: %s', async presentationMode => {
        const h = await backend(); await h.execute(createCommand());
        const ui = await resumeUi(h, { presentationMode });
        expect(control(ui, 'Save progress')).toBeUndefined(); expect(control(ui, 'Review and submit')).toBeUndefined();
        expect(ui.root.querySelectorAll('input').every(input => input.disabled)).toBe(true);
        expect(h.records).toHaveLength(1); ui.controller.destroy();
    });

    test('invalid local N/A blocks save and submit of older complete server answers and links to the inactive question', async () => {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand());
        const ui = await resumeUi(h); ui.window.location.hash = '#cyber-security';
        choose(ui, 0, 'not_applicable', ' '); choose(ui, 1, 'unknown');
        submitUi(ui); await pause();
        expect(h.records).toHaveLength(2); expect(ui.root.querySelector('[role="alert"]')).toBeDefined();
        const link = ui.root.querySelectorAll('a').find(item => item.href === `#ncsc-rationale-${metadata().questions[0].id}`);
        expect(link).toBeDefined(); link.click();
        const invalid = byId(ui, `ncsc-rationale-${metadata().questions[0].id}`);
        expect(ui.document.activeElement).toBe(invalid); expect(invalid.getAttribute('aria-invalid')).toBe('true');
        expect(ui.window.location.hash).toBe('#cyber-security');
        control(ui, 'Save progress').click(); await pause(); expect(h.records).toHaveLength(2); ui.controller.destroy();
    });

    test.each([
        { text: '', kind: 'blank' }, { text: ' \n\t', kind: 'blank' },
        { text: '\u0000', kind: 'character' }, { text: '\uD800', kind: 'character' }, { text: '\uDC00', kind: 'character' },
        { text: 'x'.repeat(4001), kind: 'length' }, { text: '\uD83D\uDE80'.repeat(2001), kind: 'length' }
    ])('invalid declaration and rationale retain text with cause-specific copy: $kind %#', async ({ text, kind }) => {
        const h = await backend(), ui = mountUi(h); await until(() => control(ui, 'Start an assessment'));
        const expected = scope => kind === 'blank' ? scope ? 'Enter the assessment scope.' : 'Explain why this does not apply.'
            : kind === 'length' ? 'Shorten the ' + (scope ? 'scope' : 'explanation') + ' to 4,000 characters or fewer. Some emoji count as two.'
                : 'Re-enter the ' + (scope ? 'scope' : 'explanation') + ' to remove an unsupported character.';
        try {
            control(ui, 'Change scope').click(); enter(byId(ui, 'ncsc-scope'), text); control(ui, 'Create assessment').click(); await pause();
            expect(h.records).toHaveLength(0); expect(byId(ui, 'ncsc-scope').value).toBe(text);
            expect(ui.root.querySelector('.ncsc-errors').textContent).toContain('Assessment scope: ' + expected(true));
            expect(ui.root.querySelector('.ncsc-errors').textContent).not.toMatch(/UTF-16|NUL|Unicode|nonblank/);
            enter(byId(ui, 'ncsc-scope'), 'Synthetic corrected declaration'); control(ui, 'Create assessment').click(); await until(() => control(ui, 'Save progress'));
            choose(ui, 0, 'not_applicable', text); control(ui, 'Save progress').click(); await pause();
            expect(h.records).toHaveLength(1); expect(byId(ui, `ncsc-rationale-${metadata().questions[0].id}`).value).toBe(text);
            const summary = ui.root.querySelector('.ncsc-errors');
            expect(summary.textContent).toContain('Question 1: ' + expected(false));
            expect(summary.textContent).not.toContain(metadata().questions[0].prompt);
            expect(summary.textContent).not.toMatch(/UTF-16|NUL|Unicode|nonblank/);
            expect(byId(ui, `ncsc-error-${metadata().questions[0].id}`).textContent).toBe(expected(false));
        } finally { ui.controller.destroy(); }
    });

    test('valid paired emoji at the existing text limit keep their exact scope and rationale semantics', async () => {
        const h = await backend(), ui = mountUi(h), text = '\uD83D\uDE80'.repeat(2000);
        try {
            await until(() => control(ui, 'Start an assessment'));
            control(ui, 'Change scope').click(); enter(byId(ui, 'ncsc-scope'), text); control(ui, 'Create assessment').click();
            await until(() => control(ui, 'Save progress'));
            expect(h.records[0].payload.scopePopulation.description).toBe(text);
            choose(ui, 0, 'not_applicable', text); control(ui, 'Save progress').click();
            await until(() => ui.root.textContent.includes('Your progress is saved.'));
            expect(h.records.at(-1).payload.responses[0].rationale.text).toBe(text);
            expect(ui.root.querySelector('.ncsc-errors').hidden).toBe(true);
        } finally { ui.controller.destroy(); }
    });

    test('known no-policy submit denial keeps the saved draft editable and allows leaving', async () => {
        const h = await backend();
        await h.execute(createCommand()); await h.execute(saveCommand());
        const submit = jest.fn(async () => {
            throw Object.assign(new Error('ncsc_submission_unavailable'),
                { code: 'ncsc_submission_unavailable', statusCode: 409, ambiguous: false });
        });
        const ui = await resumeUi(h, { client: { ...h.client, submit } });
        submitUi(ui);
        await until(() => ui.root.textContent.includes('Submission is not available yet.'));
        expect(submit).toHaveBeenCalledTimes(1);
        expect(control(ui, 'Try the save again')).toBeUndefined();
        expect(control(ui, 'Save and submit assessment').disabled).toBe(false); control(ui, 'Back to questions').click();
        expect(control(ui, 'Save progress').disabled).toBe(false);
        choose(ui, 0, 'no'); control(ui, 'Save progress').click();
        await until(() => h.records.filter(row => row.action === 'save').length === 2);
        control(ui, 'Back to assessments').click();
        await until(() => savedActions(ui).length === 1);
        expect(h.records.some(row => row.action === 'submit')).toBe(false);
        ui.controller.destroy();
    });

    test('Unknown and pending N/A complete answers submit without scores, approval or editable sealed controls', async () => {
        const h = await backend(), ui = await createInUi(h);
        metadata().questions.forEach((_question, index) => choose(ui, index, index === 0 ? 'not_applicable' : 'unknown', index === 0 ? 'Synthetic pending claim' : undefined));
        submitUi(ui); await until(() => h.records.some(row => row.action === 'submit'));
        await until(() => control(ui, 'Save progress') === undefined);
        const version = [...h.versions.values()][0]; expect(version.envelope.state.status).toBe('submitted');
        expect(version.envelope.submission.evaluation.countsCompletion.claimedNotApplicableAtoms).toBe(1);
        expect(control(ui, 'Review and submit')).toBeUndefined(); expect(ui.root.textContent).toMatch(/Submitted|submitted/);
        expect(ui.root.textContent).not.toMatch(/overall score|Issue report|Approve N\/A/);
        await until(() => ui.root.querySelector('.ncsc-result-metric'));
        expect(ui.root.textContent).not.toContain('Output SHA-256');
        expect(ui.root.querySelectorAll('input').every(input => input.disabled)).toBe(true); ui.controller.destroy();
        const restored = await resumeUi(h); expect(control(restored, 'Save progress')).toBeUndefined(); restored.controller.destroy();
    });

    test('multibyte rationales save in serial whole-answer batches without truncation or oversized commands', async () => {
        const h = await backend(), ui = await createInUi(h), text = '界'.repeat(4000);
        metadata().questions.forEach((_question, index) => choose(ui, index, 'not_applicable', text));
        control(ui, 'Save progress').click(); await until(() => ui.root.textContent.includes('Your progress is saved'));
        const saves = h.records.filter(row => row.action === 'save'); expect(saves.length).toBeGreaterThan(1);
        expect(saves.map(row => row.expectedRevision)).toEqual(saves.map((_row, index) => index));
        saves.forEach(row => { expect(Buffer.byteLength(JSON.stringify(row), 'utf8')).toBeLessThanOrEqual(65536); expect(normaliseNcscCommand(row)).toEqual(row); });
        expect(saves.flatMap(row => row.payload.responses).map(row => row.itemId)).toEqual(metadata().questions.map(row => row.id).sort());
        expect(saves.flatMap(row => row.payload.responses).every(row => row.rationale.text === text)).toBe(true); ui.controller.destroy();
    });

    test('editing a pending batch retains newer generations and duplicate Save clicks produce one operation', async () => {
        const h = await backend(), wait = deferred(); let entered = false;
        const save = jest.fn(async (...args) => { const result = await h.client.save(...args); entered = true; await wait.promise; return result; });
        const ui = await createInUi(h, { client: { ...h.client, save } });
        choose(ui, 0, 'not_applicable', 'Captured draft'); control(ui, 'Save progress').click(); control(ui, 'Save progress').click();
        await until(() => entered); const id = `ncsc-rationale-${metadata().questions[0].id}`;
        enter(byId(ui, id), 'Newer typing must survive'); byId(ui, id).focus(); byId(ui, id).setSelectionRange(4, 8);
        wait.resolve(); await until(() => ui.root.textContent.includes('Newer changes are not saved yet'));
        expect(save).toHaveBeenCalledTimes(1); expect(byId(ui, id).value).toBe('Newer typing must survive');
        expect(ui.document.activeElement.id).toBe(id); expect(ui.document.activeElement.selectionStart).toBe(4);
        expect(h.records.at(-1).payload.responses[0].rationale.text).toBe('Captured draft');
        control(ui, 'Save progress').click(); await until(() => h.records.filter(row => row.action === 'save').length === 2);
        expect(h.records.at(-1).payload.responses[0].rationale.text).toBe('Newer typing must survive'); ui.controller.destroy();
    });

    test.each(['ncsc_unavailable', 'ncsc_outcome_ambiguous', 'transport'])('uncertain %s retains its exact command and blocks managed discard until explicit retry/read', async code => {
        const h = await backend(); let lost = true;
        const save = jest.fn(async (...args) => {
            const result = await h.client.save(...args);
            if (lost) { lost = false; if (code === 'transport') throw new Error('connection lost');
                throw Object.assign(new Error(code), { code, statusCode: 503, ambiguous: true }); }
            return result;
        });
        const read = jest.fn((...args) => h.client.read(...args));
        const ui = await createInUi(h, { client: { ...h.client, save, read } }); choose(ui, 0, 'yes');
        control(ui, 'Save progress').click(); await until(() => control(ui, 'Try the save again'));
        expect(ui.root.textContent).toMatch(/unconfirmed/); expect(await ui.controller.requestLeave()).toBe(false);
        expect(control(ui, 'Discard unsent changes')).toBeUndefined(); const original = clone(save.mock.calls[0][0]);
        control(ui, 'Try the save again').click(); await until(() => read.mock.calls.length === 1 && !control(ui, 'Try the save again'));
        expect(save).toHaveBeenCalledTimes(2); expect(save.mock.calls[1][0]).toEqual(original);
        expect(h.records.filter(row => row.action === 'save')).toHaveLength(1);
        expect(h.versions.values().next().value.envelope.revision).toBe(1); ui.controller.destroy();
    });

    test('new typing in a previously clean answer survives delayed required reconciliation and restores focus/selection', async () => {
        const h = await backend(); await h.execute(createCommand());
        const rows = allResponses('yes'); rows[0] = { ...rows[0], optionId: 'not_applicable', rationale: { text: 'Saved one' } };
        rows[1] = { ...rows[1], optionId: 'not_applicable', rationale: { text: 'Saved two' } };
        await h.execute(saveCommand('assessment-a', 0, 'seed', rows));
        let lose = true, holdRead = false, entered = false; const gate = deferred();
        const save = jest.fn(async (...args) => { const result = await h.client.save(...args); if (lose) { lose = false; throw Object.assign(new Error('lost'), { statusCode: 503, code: 'ncsc_unavailable' }); } return result; });
        const read = jest.fn(async (...args) => { if (holdRead) { entered = true; await gate.promise; } return h.client.read(...args); });
        const ui = await resumeUi(h, { client: { ...h.client, save, read } });
        choose(ui, 0, 'not_applicable', 'Draft one'); control(ui, 'Save progress').click(); await until(() => control(ui, 'Try the save again'));
        holdRead = true; control(ui, 'Try the save again').click(); await until(() => entered);
        choose(ui, 1, 'not_applicable', 'New text during current GET');
        const id = `ncsc-rationale-${metadata().questions[1].id}`; byId(ui, id).focus(); byId(ui, id).setSelectionRange(5, 8);
        await h.execute(saveCommand('assessment-a', 2, 'other-session', [{ ...rows[1], rationale: { text: 'Another saved change' } }]));
        gate.resolve(); await until(() => control(ui, 'Keep my answers'));
        expect(byId(ui, id).value).toBe('New text during current GET'); expect(ui.document.activeElement.id).toBe(id);
        expect(ui.document.activeElement.selectionStart).toBe(5); expect(h.records).toHaveLength(4);
        control(ui, 'Keep my answers').click(); control(ui, 'Save progress').click();
        await until(() => h.records.length === 5);
        expect(h.records.at(-1)).toMatchObject({ expectedRevision: 3, payload: { responses: [{ itemId: rows[1].itemId,
            optionId: 'not_applicable', rationale: { text: 'New text during current GET' } }] } }); ui.controller.destroy();
    });

    test('a save conflict lists each question whose answer here differs from the newer saved answers', async () => {
        const h = await backend(); await h.execute(createCommand());
        const rows = allResponses('yes'); rows[2] = { ...rows[2], optionId: 'not_applicable', rationale: { text: 'Saved reason' } };
        await h.execute(saveCommand('assessment-a', 0, 'seed', rows));
        const ui = await resumeUi(h);
        choose(ui, 0, 'no'); choose(ui, 2, 'not_applicable', 'My reason');
        await h.execute(saveCommand('assessment-a', 1, 'other-session', [{ ...rows[0], optionId: 'partial' },
            { ...rows[2], rationale: { text: 'Their reason' } }]));
        control(ui, 'Save progress').click(); await until(() => control(ui, 'Keep my answers'));
        const panel = ui.root.querySelector('.ncsc-warning'), list = panel.querySelector('.ncsc-conflict-differences');
        expect(panel.querySelector('h3').textContent).toBe('These answers were changed somewhere else');
        expect(panel.textContent).toContain('2 answers on this page differ from the newer saved answers:');
        expect(list.querySelectorAll('li').map(item => item.textContent.replace(/\s+/g, ' '))).toEqual([
            'Question 1: ' + metadata().questions[0].smallBusiness.question + ' Your answer: No · Saved answer: Partial',
            'Question 3: ' + metadata().questions[2].smallBusiness.question + ' Your answer: Not applicable, with a different explanation · Saved answer: Not applicable']);
        control(ui, 'Use saved answers').click();
        expect(ui.root.querySelector('.ncsc-conflict-differences')).toBeNull(); ui.controller.destroy();
    });

    test('failed required GET after a successful retry prevents later writes until explicit successful reload', async () => {
        const h = await backend(); let lose = true, blockRead = false;
        const save = jest.fn(async (...args) => { const value = await h.client.save(...args); if (lose) { lose = false; throw Object.assign(new Error('lost'), { statusCode: 503 }); } return value; });
        const read = jest.fn(async (...args) => { if (blockRead) throw Object.assign(new Error('offline'), { statusCode: 503 }); return h.client.read(...args); });
        const ui = await createInUi(h, { client: { ...h.client, save, read } }); choose(ui, 0, 'yes');
        control(ui, 'Save progress').click(); await until(() => control(ui, 'Try the save again'));
        blockRead = true; control(ui, 'Try the save again').click(); await until(() => control(ui, 'Reload current saved answers'));
        const keep = control(ui, 'Keep my answers'); expect(keep.disabled).toBe(true);
        keep.click(); control(ui, 'Save progress')?.click(); await pause(); expect(save).toHaveBeenCalledTimes(2);
        blockRead = false; control(ui, 'Reload current saved answers').click(); await until(() => !control(ui, 'Keep my answers').disabled);
        ui.controller.destroy();
    });

    test.each(['Stay here', 'Discard unsent changes', 'Save and leave'])('managed leave uses one decision and the first commit: %s', async choice => {
        const h = await backend(), ui = await createInUi(h); choose(ui, 0, 'yes');
        const first = jest.fn(), later = jest.fn(), decision = ui.controller.requestLeave(first), repeated = ui.controller.requestLeave(later);
        expect(ui.root.querySelectorAll('[role="dialog"]')).toHaveLength(1);
        control(ui, choice).click(); await decision; await repeated; await pause();
        expect(later).not.toHaveBeenCalled(); expect(first).toHaveBeenCalledTimes(choice === 'Stay here' ? 0 : 1);
        expect(h.records.filter(row => row.action === 'save')).toHaveLength(choice === 'Save and leave' ? 1 : 0); ui.controller.destroy();
    });

    test('forced replacement with colliding IDs ignores delayed old list/detail and stale leave callbacks', async () => {
        const a = await backend({ tenantId: 'tenant-a' }), b = await backend({ tenantId: 'tenant-b' });
        await a.execute(createCommand('assessment-a', 'create-a', 'Tenant A secret draft')); await b.execute(createCommand('assessment-a', 'create-a', 'Tenant B retained text'));
        const gate = deferred(), pending = jest.fn(async (...args) => { await gate.promise; return a.client.read(...args); });
        const dom = interactiveDom(), old = mountUi(a, { dom, client: { ...a.client, read: pending } });
        await until(() => savedActions(old).length > 0);
        savedActions(old)[0].click(); await until(() => pending.mock.calls.length === 1);
        const fresh = await resumeUi(b, { dom }); const stable = fresh.root.textContent, focus = fresh.document.activeElement;
        gate.resolve(); await pause(); await pause(); old.controller.destroy();
        expect(fresh.root.textContent).toBe(stable); expect(fresh.document.activeElement).toBe(focus);
        expect(fresh.root.textContent).not.toContain('Tenant A'); expect(fresh.root.textContent).toContain('Tenant B retained text'); fresh.controller.destroy();
    });
});

describe('questionnaire boundary and navigation regressions', () => {
    test('JSONB profile key order on an exact committed replay preserves confirmation and the required fresh read', async () => {
        const h = await backend(); let attempts = 0;
        const fetch = jest.fn(async (url, init) => {
            const response = await h.fetch(url, init), value = await response.json();
            if (url.endsWith('/save')) {
                attempts += 1;
                if (attempts === 1) throw new Error('Synthetic response lost after commit');
                value.assessment.profileRef = Object.fromEntries(Object.entries(value.assessment.profileRef).reverse());
            }
            return reply(value, response.status, response.headers);
        });
        const client = clientModule.createClient({ metadata: metadata(), fetch }), ui = await createInUi(h, { client });
        choose(ui, 0, 'not_applicable', 'Exact rationale across a JSONB receipt replay.');
        control(ui, 'Save progress').click(); await until(() => control(ui, 'Try the save again'));
        expect(await ui.controller.requestLeave()).toBe(false); control(ui, 'Try the save again').click();
        await until(() => ui.root.textContent.includes('The operation is confirmed and the current saved version has been checked.'));
        const saves = fetch.mock.calls.filter(([url]) => url.endsWith('/save'));
        expect(saves).toHaveLength(2); expect(saves[1][1].body).toBe(saves[0][1].body);
        const assessmentId = h.records[0].assessmentId;
        expect(fetch.mock.calls.at(-1)[0]).toBe(`${PREFIX}/${encodeURIComponent(assessmentId)}`);
        expect(fetch.mock.calls.at(-1)[1].method).toBe('GET');
        expect(h.records).toHaveLength(2); expect(h.versions.get(assessmentId).envelope.revision).toBe(1);
        expect(byId(ui, `ncsc-rationale-${metadata().questions[0].id}`).value).toBe('Exact rationale across a JSONB receipt replay.');
        ui.controller.destroy();
    });

    test('JSONB profile key order on ordinary list and detail responses remains semantically valid', async () => {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand());
        const fetch = jest.fn(async (...args) => {
            const response = await h.fetch(...args), value = await response.json();
            for (const assessment of value.assessments || [value.assessment]) {
                assessment.profileRef = Object.fromEntries(Object.entries(assessment.profileRef).reverse());
            }
            return reply(value, response.status, response.headers);
        });
        const client = clientModule.createClient({ metadata: metadata(), fetch });
        expect((await client.read('assessment-a')).assessment.profileRef).toEqual(metadata().profileRef);
        const ui = await resumeUi(h, { client });
        expect(byId(ui, `ncsc-answer-${metadata().questions[0].id}-yes`).checked).toBe(true);
        control(ui, 'Review and submit').click();
        expect(control(ui, 'Save and submit assessment').disabled).toBe(false); ui.controller.destroy();
    });

    test.each(['changed', 'missing', 'extra', 'nonenumerable'])('profile semantic comparison still rejects %s pinned fields from a client adapter', async kind => {
        const h = await backend(); await h.execute(createCommand());
        const value = clone(await h.client.read('assessment-a'));
        if (kind === 'changed') value.assessment.profileRef.catalogueSha256 = 'f'.repeat(64);
        if (kind === 'missing') delete value.assessment.profileRef.frameworkId;
        if (kind === 'extra') value.assessment.profileRef.additionalProfile = 'unaccepted';
        if (kind === 'nonenumerable') Object.defineProperty(value.assessment.profileRef, 'frameworkId', { enumerable: false });
        const ui = mountUi(h, { client: { ...h.client, read: async () => value } });
        await until(() => savedActions(ui).length > 0);
        savedActions(ui)[0].click();
        await until(() => ui.root.textContent.includes('The saved assessment could not be loaded.'));
        expect(control(ui, 'Retry loading this assessment')).toBeDefined();
        expect(byId(ui, 'ncsc-question-text')).toBeUndefined();
        expect(control(ui, 'Save progress')).toBeUndefined(); expect(control(ui, 'Review and submit')).toBeUndefined();
        expect(h.records).toHaveLength(1); ui.controller.destroy();
    });

    test('NCSC009 submit size413 at revision127 preserves answers and explains the exhausted save limit without cloning', async () => {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand());
        const detail = clone((await h.client.read('assessment-a')).assessment); detail.revision = 127;
        const summary = clone(projectNcscSummary(h.versions.get('assessment-a'))); summary.revision = 127;
        const create = jest.fn(), save = jest.fn(), submit = jest.fn(async () => { throw Object.assign(new Error('size'), { code: 'ncsc_request_too_large', statusCode: 413, ambiguous: false }); });
        const ui = await resumeUi(h, { client: { ...h.client, create, save, submit,
            list: async () => ({ schemaVersion: 1, assessments: [summary], nextAfterAssessmentId: null }),
            read: async () => ({ schemaVersion: 1, assessment: detail }) } });
        submitUi(ui); await until(() => ui.root.textContent.includes('This assessment has reached its save limit.'));
        expect(ui.root.textContent).toContain('Start a new assessment with shorter explanations.');
        expect(ui.root.textContent).not.toContain('Shorten one or more explanations, save your changes');
        expect(control(ui, 'Try the save again')).toBeUndefined(); control(ui, 'Back to questions').click();
        expect(byId(ui, `ncsc-answer-${metadata().questions[0].id}-yes`).checked).toBe(true);
        expect(submit).toHaveBeenCalledTimes(1); expect(submit.mock.calls[0][0].expectedRevision).toBe(127);
        expect(create).not.toHaveBeenCalled(); expect(save).not.toHaveBeenCalled(); ui.controller.destroy();
    });

    test('NCSC009 save size413 preserves all unsent text, clears pending and accepts an explicit shorter draft', async () => {
        const h = await backend(); await h.execute(createCommand());
        const rows = allResponses('not_applicable').map(row => ({ ...row, rationale: { text: '\u0001'.repeat(4000) } }));
        for (let index = 0; index < 10; index += 2) await h.execute(saveCommand('assessment-a', index / 2, `seed-size-${index}`, rows.slice(index, index + 2)));
        const save = jest.fn((...args) => h.client.save(...args)), ui = await resumeUi(h, { client: { ...h.client, save } });
        for (let index = 10; index < rows.length; index += 1) choose(ui, index, 'not_applicable', rows[index].rationale.text);
        control(ui, 'Save progress').click(); await until(() => ui.root.textContent.includes('This assessment is too large for this operation.'));
        expect(ui.root.textContent).toContain('Shorten one or more explanations, save your changes, then try again.');
        expect(control(ui, 'Try the save again')).toBeUndefined(); expect(control(ui, 'Save progress').disabled).toBe(false);
        expect(h.records).toHaveLength(6); expect(save).toHaveBeenCalledTimes(1);
        const rejected = save.mock.calls[0][0];
        for (let index = 10; index < rows.length; index += 1) {
            navigate(ui, index);
            expect(byId(ui, `ncsc-rationale-${metadata().questions[index].id}`).value).toBe(rows[index].rationale.text);
            enter(byId(ui, `ncsc-rationale-${metadata().questions[index].id}`), 'Shortened unsent claim.');
        }
        control(ui, 'Save progress').click(); await savedRevision(ui, h, 6);
        expect(save).toHaveBeenCalledTimes(2); expect(save.mock.calls[1][0].idempotencyKey).not.toBe(rejected.idempotencyKey);
        expect(save.mock.calls[1][0].expectedRevision).toBe(rejected.expectedRevision);
        const saved = (await h.client.read('assessment-a')).assessment;
        expect(saved.progress.answered).toBe(rows.length);
        expect(saved.responses.filter(row => rows.slice(10).some(item => item.itemId === row.itemId)).map(row => row.rationale.text))
            .toEqual(rows.slice(10).map(() => 'Shortened unsent claim.'));
        ui.controller.destroy();
    });

    test('NCSC009 submit size413 retains saved answers and permits shortening, saving and a fresh submit', async () => {
        const h = await backend(); await h.execute(createCommand());
        const rows = allResponses('not_applicable').map(row => ({ ...row, rationale: { text: '\u0001'.repeat(2800) } }));
        for (let index = 0; index < rows.length; index += 2) await h.execute(saveCommand('assessment-a', index / 2, `seed-submit-size-${index}`, rows.slice(index, index + 2)));
        const submit = jest.fn((...args) => h.client.submit(...args)), ui = await resumeUi(h, { client: { ...h.client, submit } });
        submitUi(ui); await until(() => ui.root.textContent.includes('This assessment is too large for this operation.'));
        expect(control(ui, 'Try the save again')).toBeUndefined(); expect(submit).toHaveBeenCalledTimes(1);
        expect(h.records).toHaveLength(8); const rejected = submit.mock.calls[0][0]; control(ui, 'Back to questions').click();
        expect(byId(ui, `ncsc-rationale-${metadata().questions[0].id}`).value).toBe(rows[0].rationale.text);
        choose(ui, 0, 'not_applicable', 'Shortened first claim.'); choose(ui, 1, 'not_applicable', 'Shortened second claim.');
        control(ui, 'Save progress').click(); await savedRevision(ui, h, 8);
        submitUi(ui); await until(() => ui.root.querySelector('[id="ncsc-sealed"]'));
        await until(() => ui.document.activeElement === byId(ui, 'ncsc-sealed'));
        expect(byId(ui, 'ncsc-sealed').textContent).toMatch(/^Submitted .+ NZ time\./);
        // Read-only results drop editing hints.
        expect(ui.root.textContent).not.toContain('* marks unsaved changes');
        expect(ui.root.textContent).not.toContain('Unknown is fine');
        expect(submit).toHaveBeenCalledTimes(2); expect(submit.mock.calls[1][0].idempotencyKey).not.toBe(rejected.idempotencyKey);
        expect(submit.mock.calls[1][0].expectedRevision).toBe(8);
        const sealed = (await h.client.read('assessment-a')).assessment;
        expect(sealed).toMatchObject({ status: 'submitted', revision: 9 });
        expect(sealed.responses.filter(row => rows.slice(2).some(item => item.itemId === row.itemId)).map(row => row.rationale.text))
            .toEqual(rows.slice(2).map(row => row.rationale.text));
        ui.controller.destroy();
    });

    test('an uncertain later batch keeps its exact key, acknowledged progress and remaining unsent answers', async () => {
        const h = await backend(); let attempt = 0;
        const save = jest.fn(async (...args) => {
            const result = await h.client.save(...args); attempt += 1;
            if (attempt === 2) throw Object.assign(new Error('lost later batch'), { code: 'ncsc_unavailable', statusCode: 503 });
            return result;
        });
        const ui = await createInUi(h, { client: { ...h.client, save } });
        metadata().questions.forEach((_question, index) => choose(ui, index, 'not_applicable', '界'.repeat(4000)));
        control(ui, 'Save progress').click(); await until(() => control(ui, 'Try the save again'));
        expect(save).toHaveBeenCalledTimes(2);
        const first = save.mock.calls[0][0], pending = clone(save.mock.calls[1][0]);
        expect(first.idempotencyKey).not.toBe(pending.idempotencyKey);
        expect(byId(ui, 'ncsc-save-status').textContent).toContain('This operation is unconfirmed.');
        control(ui, 'Review and submit').click();
        expect(ui.root.querySelectorAll('.ncsc-review-unsaved')).toHaveLength(14 - first.payload.responses.length);
        expect(control(ui, 'Save and submit assessment').disabled).toBe(true); expect(control(ui, 'Try the save again')).toBeDefined();
        control(ui, 'Back to questions').click();
        const leave = jest.fn(); expect(await ui.controller.requestLeave(leave)).toBe(false); expect(leave).not.toHaveBeenCalled();
        control(ui, 'Try the save again').click();
        await until(() => ui.root.textContent.includes('The operation is confirmed and the current saved version has been checked.'));
        expect(save).toHaveBeenCalledTimes(3); expect(save.mock.calls[2][0]).toEqual(pending);
        expect(h.records.filter(row => row.action === 'save')).toHaveLength(2);
        expect(byId(ui, `ncsc-rationale-${metadata().questions.at(-1).id}`).value).toBe('界'.repeat(4000));
        control(ui, 'Save progress').click(); await until(() => ui.root.textContent.includes('Your progress is saved.'));
        expect(save).toHaveBeenCalledTimes(4);
        expect(h.records.filter(row => row.action === 'save')).toHaveLength(3);
        expect((await h.client.read(first.assessmentId)).assessment.responses.map(row => row.rationale.text)).toEqual(metadata().questions.map(() => '界'.repeat(4000)));
        ui.controller.destroy();
    });

    test.each(['assessment', 'module'])('actual renderer and shell share the first managed leave target: %s first', async firstTarget => {
        const h = await backend(), dom = interactiveDom();
        const shell = require('../api/shared/protectedAssets/dashboardShell');
        const renderer = require('../api/shared/protectedAssets/ncscQuestionnaire');
        const { projectDashboard } = require('../api/shared/appLifecycle/dashboardProjection');
        const { fixture } = require('./fixtures/dashboardFixture');
        const projection = clone(projectDashboard(fixture()));
        projection.modules.find(item => item.key === 'cyber_security').state = 'ready';
        let sequence = 0;
        const controller = shell.mount(dom.root, projection, { initialRoute: 'cyber-security', window: dom.window,
            mountCyber: (root, { generation }) => renderer.mount(root, { metadata: metadata(), client: h.client, organisationId: h.organisationId,
                presentationMode: 'editable', generation, window: dom.window,
                createId: () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}` }) });
        const ui = { ...dom, controller };
        await until(() => control(ui, 'Start an assessment')); control(ui, 'Change scope').click();
        enter(byId(ui, 'ncsc-scope'), 'Synthetic cross-module declaration'); control(ui, 'Create assessment').click();
        await until(() => control(ui, 'Save progress')); choose(ui, 0, 'unknown');
        let navigation;
        if (firstTarget === 'assessment') { control(ui, 'Back to assessments').click(); navigation = controller.navigate('services'); }
        else { navigation = controller.navigate('services'); control(ui, 'Back to assessments').click(); }
        expect(ui.root.querySelectorAll('dialog')).toHaveLength(1);
        control(ui, 'Discard unsent changes').click(); await navigation; await pause();
        expect(ui.root.querySelector('h1').textContent).toBe(firstTarget === 'assessment' ? 'All checks' : 'Services');
        expect(Boolean(control(ui, 'Start an assessment'))).toBe(firstTarget === 'assessment');
        expect(h.records.filter(row => row.action === 'save')).toHaveLength(0); controller.destroy();
    });

    test('native modal invocation and cancel retain the draft and restore its focused control', async () => {
        const h = await backend(), ui = await createInUi(h); choose(ui, 0, 'not_applicable', 'Unsent rationale');
        const field = byId(ui, `ncsc-rationale-${metadata().questions[0].id}`); field.focus();
        const commit = jest.fn(), decision = ui.controller.requestLeave(commit), dialog = ui.root.querySelector('dialog');
        expect(dialog.showModal).toHaveBeenCalledTimes(1); expect(ui.document.modal).toBe(dialog);
        expect(dialog.getAttribute('aria-modal')).toBe('true'); event(dialog, 'cancel');
        expect(await decision).toBe(false); expect(commit).not.toHaveBeenCalled(); expect(dialog.close).toHaveBeenCalled();
        expect(ui.document.activeElement).toBe(field); expect(field.value).toBe('Unsent rationale'); ui.controller.destroy();
    });

    test('unavailable native modal refuses managed navigation without discarding unsent answers', async () => {
        const h = await backend(), dom = interactiveDom(), create = dom.document.createElement;
        dom.document.createElement = tag => { const element = create(tag); if (tag === 'dialog') delete element.showModal; return element; };
        const ui = await createInUi(h, { dom }); choose(ui, 0, 'no');
        const commit = jest.fn(); expect(await ui.controller.requestLeave(commit)).toBe(false);
        expect(commit).not.toHaveBeenCalled(); expect(h.records).toHaveLength(1);
        expect(byId(ui, `ncsc-answer-${metadata().questions[0].id}-no`).checked).toBe(true); ui.controller.destroy();
    });

    test.each(['Synthetic unsent declaration', ' '])('Save and leave handles a new declaration without losing its intent: %p', async description => {
        const h = await backend(), ui = mountUi(h); await until(() => control(ui, 'Start an assessment'));
        control(ui, 'Change scope').click(); enter(byId(ui, 'ncsc-scope'), description);
        const commit = jest.fn(), decision = ui.controller.requestLeave(commit); control(ui, 'Save and leave').click();
        expect(await decision).toBe(Boolean(description.trim()));
        expect(commit).toHaveBeenCalledTimes(description.trim() ? 1 : 0);
        expect(h.records).toHaveLength(description.trim() ? 1 : 0);
        if (description.trim()) expect(h.records[0].payload.scopePopulation.description).toBe(description);
        else {
            expect(byId(ui, 'ncsc-scope').value).toBe(description);
            expect(ui.document.activeElement).toBe(ui.root.querySelector('[role="alert"]'));
        }
        ui.controller.destroy();
    });

    test('invalid answer Save and leave retains the local claim and focuses validation after closing the modal', async () => {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand());
        const ui = await resumeUi(h); choose(ui, 0, 'not_applicable', ' ');
        const commit = jest.fn(), decision = ui.controller.requestLeave(commit);
        control(ui, 'Save and leave').click(); expect(await decision).toBe(false);
        expect(commit).not.toHaveBeenCalled(); expect(ui.document.modal).toBeNull();
        expect(ui.document.activeElement).toBe(ui.root.querySelector('[role="alert"]'));
        expect(byId(ui, `ncsc-rationale-${metadata().questions[0].id}`).value).toBe(' ');
        expect(h.records).toHaveLength(2); ui.controller.destroy();
    });

    test('pending create makes its original declaration read-only and refuses later detached input edits', async () => {
        const h = await backend(), gate = deferred(); let entered = false;
        const create = jest.fn(async (...args) => { const result = await h.client.create(...args); entered = true; await gate.promise; return result; });
        const ui = mountUi(h, { client: { ...h.client, create } }); await until(() => control(ui, 'Start an assessment'));
        control(ui, 'Change scope').click(); enter(byId(ui, 'ncsc-scope'), 'Immutable initial scope');
        const old = byId(ui, 'ncsc-scope'); control(ui, 'Create assessment').click(); await until(() => entered);
        expect(byId(ui, 'ncsc-scope').readOnly).toBe(true); enter(old, 'Late attempted scope edit');
        gate.resolve(); await until(() => control(ui, 'Save progress'));
        expect(ui.root.textContent).toContain('Immutable initial scope'); expect(ui.root.textContent).not.toContain('Late attempted scope edit');
        expect(create).toHaveBeenCalledTimes(1); ui.controller.destroy();
    });

    test('pending Submit prevents edits, then seals the exact acknowledged answers', async () => {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand());
        const gate = deferred(); let entered = false;
        const submit = jest.fn(async (...args) => { const result = await h.client.submit(...args); entered = true; await gate.promise; return result; });
        const ui = await resumeUi(h, { client: { ...h.client, submit } });
        const old = byId(ui, `ncsc-answer-${metadata().questions[0].id}-not_applicable`);
        submitUi(ui); await until(() => entered);
        expect(ui.root.querySelectorAll('input').every(input => input.disabled)).toBe(true);
        old.checked = true; event(old, 'change'); gate.resolve(); await until(() => ui.root.querySelector('.ncsc-sealed'));
        expect(byId(ui, `ncsc-answer-${metadata().questions[0].id}-yes`).checked).toBe(true);
        expect(ui.root.querySelectorAll('textarea').filter(input => !input.readOnly)).toHaveLength(0); expect(submit).toHaveBeenCalledTimes(1); ui.controller.destroy();
    });

    test('remote submission shows only sealed server answers and labels divergent local text separately', async () => {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand());
        const ui = await resumeUi(h); choose(ui, 0, 'not_applicable', 'Unsubmitted local claim');
        await h.execute(submitCommand('assessment-a', 1, 'other-session-submit'));
        control(ui, 'Save progress').click(); await until(() => ui.root.textContent.includes('Unsaved changes on this device'));
        expect(byId(ui, `ncsc-answer-${metadata().questions[0].id}-yes`).checked).toBe(true);
        expect(byId(ui, `ncsc-answer-${metadata().questions[0].id}-not_applicable`).checked).toBe(false);
        expect(ui.root.querySelectorAll('textarea').filter(input => !input.readOnly)).toHaveLength(0);
        expect(ui.root.textContent).toContain('Unsubmitted local claim');
        expect(byId(ui, 'ncsc-provider-summary').value).not.toContain('Unsubmitted local claim');
        expect(byId(ui, 'ncsc-provider-summary').value).not.toContain('N/A');
        expect(byId(ui, 'ncsc-provider-summary').readOnly).toBe(true);
        expect(control(ui, 'Review and submit')).toBeUndefined(); expect(h.records).toHaveLength(3);
        expect(ui.window.listenerCount('beforeunload')).toBe(1);
        control(ui, 'Use saved answers').click();
        expect(ui.window.listenerCount('beforeunload')).toBe(0);
        expect(h.records).toHaveLength(3); ui.controller.destroy();
    });

    test('near-ceiling multibyte save preflights all batches before making any mutation', async () => {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand());
        const detail = clone((await h.client.read('assessment-a')).assessment); detail.revision = 126;
        const summary = clone(projectNcscSummary(h.versions.get('assessment-a'))); summary.revision = 126;
        const save = jest.fn(), client = { ...h.client, save,
            list: async () => ({ schemaVersion: 1, assessments: [summary], nextAfterAssessmentId: null }),
            read: async () => ({ schemaVersion: 1, assessment: detail }) };
        const ui = await resumeUi(h, { client });
        metadata().questions.forEach((_question, index) => choose(ui, index, 'not_applicable', '界'.repeat(4000)));
        control(ui, 'Save progress').click(); await pause();
        expect(save).not.toHaveBeenCalled(); expect(ui.root.textContent).toMatch(/not enough remaining save revisions/);
        expect(byId(ui, `ncsc-rationale-${metadata().questions.at(-1).id}`).value).toHaveLength(4000); ui.controller.destroy();
    });

    test('complete revision127 can submit128 while a new answer save is blocked', async () => {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand());
        const detail = clone((await h.client.read('assessment-a')).assessment); detail.revision = 127;
        const summary = clone(projectNcscSummary(h.versions.get('assessment-a'))); summary.revision = 127;
        const save = jest.fn(), submit = jest.fn(async command => {
            const value = await h.execute(submitCommand()); const result = clone(value);
            result.assessment.revision = 128; result.assessment.submission.revision = 128;
            result.assessment.submission.evaluation.provenance.assessmentRevision = 'rev-128'; return result;
        });
        const client = { ...h.client, save, submit, list: async () => ({ schemaVersion: 1, assessments: [summary], nextAfterAssessmentId: null }),
            read: async () => ({ schemaVersion: 1, assessment: detail }) };
        const ui = await resumeUi(h, { client }); choose(ui, 0, 'unknown'); control(ui, 'Save progress').click(); await pause();
        expect(save).not.toHaveBeenCalled(); choose(ui, 0, 'yes'); submitUi(ui);
        await until(() => ui.root.querySelector('.ncsc-sealed')); expect(submit).toHaveBeenCalledTimes(1);
        expect(submit.mock.calls[0][0]).toMatchObject({ action: 'submit', expectedRevision: 127 }); ui.controller.destroy();
    });

    test('a pending save retry stays exact at revision127 and reads remain available at the ceiling', async () => {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand());
        const current = clone((await h.client.read('assessment-a')).assessment); current.revision = 126;
        const summary = clone(projectNcscSummary(h.versions.get('assessment-a'))); summary.revision = 126;
        let first = true;
        const save = jest.fn(async command => {
            if (first) { first = false; current.revision = 127; current.responses.find(row => row.itemId === metadata().questions[0].id).optionId = 'unknown'; current.progress.unknown = 1;
                throw Object.assign(new Error('lost'), { code: 'ncsc_unavailable', statusCode: 503 }); }
            return { schemaVersion: 1, action: 'save', assessment: clone(current) };
        });
        const read = jest.fn(async () => ({ schemaVersion: 1, assessment: clone(current) }));
        const ui = await resumeUi(h, { client: { ...h.client, save, read, list: async () => ({ schemaVersion: 1, assessments: [summary], nextAfterAssessmentId: null }) } });
        choose(ui, 0, 'unknown'); control(ui, 'Save progress').click(); await until(() => control(ui, 'Try the save again'));
        const command = clone(save.mock.calls[0][0]); control(ui, 'Try the save again').click();
        await until(() => ui.root.textContent.includes('The operation is confirmed and the current saved version has been checked.'));
        expect(save.mock.calls[1][0]).toEqual(command);
        expect(command.expectedRevision).toBe(126); expect(read).toHaveBeenCalledTimes(2); ui.controller.destroy();
    });

    test.each(['list', 'save', 'retry'])('forced replacement ignores delayed old %s completion, without a follow-up request', async method => {
        const a = await backend({ tenantId: 'tenant-a' }), b = await backend({ tenantId: 'tenant-b' });
        await a.execute(createCommand('assessment-a', 'create-a', 'Tenant A population')); await b.execute(createCommand('assessment-a', 'create-a', 'Tenant B population'));
        const gate = deferred(); let entered = false, attempts = 0;
        const read = jest.fn((...args) => a.client.read(...args));
        const save = jest.fn(async (...args) => { const value = await a.client.save(...args); attempts += 1;
            if (method === 'retry' && attempts === 1) throw Object.assign(new Error('lost'), { statusCode: 503 });
            entered = true; await gate.promise; return value; });
        const list = jest.fn(async (...args) => { if (method === 'list') { entered = true; await gate.promise; } return a.client.list(...args); });
        const dom = interactiveDom(), settings = { dom, client: { ...a.client, read, save, list } };
        const old = method === 'list' ? mountUi(a, settings) : await resumeUi(a, settings);
        if (method !== 'list') { choose(old, 0, 'yes'); control(old, 'Save progress').click();
            if (method === 'retry') { await until(() => control(old, 'Try the save again')); control(old, 'Try the save again').click(); } }
        await until(() => entered); const reads = read.mock.calls.length;
        const fresh = await resumeUi(b, { dom }), stable = fresh.root.textContent, focus = fresh.document.activeElement;
        gate.resolve(); await pause(); await pause(); old.controller.destroy();
        expect(fresh.root.textContent).toBe(stable); expect(fresh.document.activeElement).toBe(focus); expect(read).toHaveBeenCalledTimes(reads);
        expect(b.records).toHaveLength(1); fresh.controller.destroy();
    });

    test('forced replacement resolves an old modal false and ignores its retained Save and leave control', async () => {
        const h = await backend(), dom = interactiveDom(), old = await createInUi(h, { dom }); choose(old, 0, 'yes');
        const commit = jest.fn(), decision = old.controller.requestLeave(commit), oldSave = control(old, 'Save and leave');
        const b = await backend({ tenantId: 'tenant-b' }); await b.execute(createCommand('assessment-a', 'create-a', 'Tenant B population'));
        const fresh = await resumeUi(b, { dom }), stable = fresh.root.textContent;
        oldSave.click(); expect(await decision).toBe(false); await pause();
        expect(commit).not.toHaveBeenCalled(); expect(h.records).toHaveLength(1); expect(fresh.root.textContent).toBe(stable); fresh.controller.destroy();
    });
});

describe('additional closed client acknowledgment and transport contracts', () => {
    test('known no-policy submission response is a non-ambiguous client error', async () => {
        const fetch = jest.fn(async () => reply({ code: 'ncsc_submission_unavailable' }, 409));
        const client = clientModule.createClient({ metadata: metadata(), fetch });
        await expect(client.submit(submitCommand())).rejects.toMatchObject({
            code: 'ncsc_submission_unavailable', statusCode: 409, ambiguous: false
        });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    test.each(['create description', 'save option', 'save rationale', 'clear acknowledgment'])(
        'a shape-valid wrong %s remains an uncertain mutation', async kind => {
            const h = await backend(), itemId = allResponses()[0].itemId;
            let command;
            if (kind === 'create description') command = createCommand();
            else {
                await h.execute(createCommand());
                if (kind === 'clear acknowledgment') {
                    await h.execute(saveCommand('assessment-a', 0, 'initial-answer', [{ itemId, optionId: 'yes', rationale: null }]));
                    command = saveCommand('assessment-a', 1, 'clear-answer', [{ itemId, optionId: null, rationale: null }]);
                } else command = saveCommand('assessment-a', 0, 'requested-save', [{ itemId,
                    optionId: kind === 'save rationale' ? 'not_applicable' : 'yes',
                    rationale: kind === 'save rationale' ? { text: 'Requested pending rationale' } : null }]);
            }
            const different = clone(command);
            if (kind === 'create description') different.payload.scopePopulation.description = 'A different valid declaration';
            else if (kind === 'save rationale') different.payload.responses[0].rationale.text = 'A different valid pending rationale';
            else different.payload.responses[0].optionId = kind === 'clear acknowledgment' ? 'yes' : 'no';
            // Derive a fully valid server DTO from another intent. Its revision,
            // progress, digest and status all remain structurally consistent.
            const value = await h.execute(different), fetch = jest.fn(async () => reply(value, command.action === 'create' ? 201 : 200));
            const client = clientModule.createClient({ metadata: metadata(), fetch });
            await expect(client[command.action](command)).rejects.toMatchObject({ code: 'ncsc_unavailable', statusCode: 503, ambiguous: true });
            expect(fetch).toHaveBeenCalledTimes(1);
            expect(JSON.parse(fetch.mock.calls[0][1].body).idempotencyKey).toBe(command.idempotencyKey);
        });

    test.each([
        ['revision string', provenance => { provenance.assessmentRevision = 'rev-3'; }],
        ['numeric revision', provenance => { provenance.assessmentRevision = 2; }],
        ['time', provenance => { provenance.scoreAsOf = new Date(Date.parse(provenance.scoreAsOf) + 1000).toISOString(); }],
        ['profile digest', provenance => { provenance.profileRef.catalogueSha256 = 'f'.repeat(64); }],
        ['assessment identity', provenance => { provenance.assessmentId = 'another-assessment'; }],
        ['module identity', provenance => { provenance.moduleId = 'privacy'; }]
    ])('nested submitted provenance rejects a %s substitution', async (_kind, substitute) => {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand());
        const command = submitCommand(), value = await h.execute(command);
        substitute(value.assessment.submission.evaluation.provenance);
        const fetch = jest.fn(async () => reply(value)), client = clientModule.createClient({ metadata: metadata(), fetch });
        await expect(client.submit(command)).rejects.toMatchObject({ code: 'ncsc_unavailable', statusCode: 503, ambiguous: true });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    function streamReply(chunks, status = 201) {
        const state = { cancelled: false, pulls: 0 }; let index = 0;
        const stream = new ReadableStream({
            pull(controller) {
                state.pulls += 1;
                if (index < chunks.length) controller.enqueue(chunks[index++]);
                else controller.close();
            },
            cancel() { state.cancelled = true; }
        });
        return { response: new Response(stream, { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } }), state };
    }

    test('a response of exactly 512 KiB accepts valid split UTF-8 without confusing the command bound', async () => {
        const h = await backend(), command = createCommand('assessment-a', 'create-a', 'Māori \uD83D\uDE80 日本語');
        const value = await h.execute(command), raw = Buffer.from(JSON.stringify(value), 'utf8');
        const boundary = raw.indexOf(Buffer.from('\uD83D\uDE80', 'utf8')) + 2;
        expect(boundary).toBeGreaterThan(2);
        const bytes = Buffer.concat([raw, Buffer.alloc(512 * 1024 - raw.length, 0x20)]);
        const transport = streamReply([bytes.subarray(0, boundary), bytes.subarray(boundary, bytes.length - 1), bytes.subarray(bytes.length - 1)]);
        const fetch = jest.fn(async () => transport.response), client = clientModule.createClient({ metadata: metadata(), fetch });
        expect(await client.create(command)).toEqual(value);
        expect(transport.state.cancelled).toBe(false); expect(fetch).toHaveBeenCalledTimes(1);
    });

    test('streamed response byte 524289 cancels consumption and leaves the mutation uncertain', async () => {
        const h = await backend(), command = createCommand(), value = await h.execute(command);
        // The third chunk would complete otherwise valid JSON. The first two
        // exceed the byte budget using whitespace, with no Content-Length hint.
        const transport = streamReply([Buffer.alloc(512 * 1024, 0x20), Buffer.from(' '), Buffer.from(JSON.stringify(value))]);
        const fetch = jest.fn(async () => transport.response), client = clientModule.createClient({ metadata: metadata(), fetch });
        await expect(client.create(command)).rejects.toMatchObject({ code: 'ncsc_unavailable', statusCode: 503, ambiguous: true });
        expect(transport.state.cancelled).toBe(true); expect(fetch).toHaveBeenCalledTimes(1);
    });

    test('invalid UTF-8 split between chunks is rejected without replacing retained declaration text', async () => {
        const h = await backend(); await h.execute(createCommand('assessment-a', 'create-a', 'Before UTF8_SENTINEL after'));
        const command = saveCommand(), value = await h.execute(command), raw = Buffer.from(JSON.stringify(value));
        const marker = Buffer.from('UTF8_SENTINEL'), offset = raw.indexOf(marker);
        expect(offset).toBeGreaterThan(0);
        // A permissive decoder would turn this into valid Unicode/JSON text and
        // otherwise pass the correct save acknowledgment. Fatal decoding must
        // reject the byte sequence instead of silently altering the declaration.
        const transport = streamReply([Buffer.concat([raw.subarray(0, offset), Buffer.from([0xc3])]),
            Buffer.concat([Buffer.from([0x28]), raw.subarray(offset + marker.length)])], 200);
        const fetch = jest.fn(async () => transport.response), client = clientModule.createClient({ metadata: metadata(), fetch });
        await expect(client.save(command)).rejects.toMatchObject({ code: 'ncsc_unavailable', statusCode: 503, ambiguous: true });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    test.each(['redirected response', 'opaque redirect', 'HTTP redirect'])(
        '%s never becomes a successful create or starts another request', async kind => {
            const h = await backend(), command = createCommand(), value = await h.execute(command);
            const response = reply(value, kind === 'HTTP redirect' ? 303 : 201);
            if (kind === 'redirected response') Object.defineProperty(response, 'redirected', { value: true });
            if (kind === 'opaque redirect') Object.defineProperty(response, 'type', { value: 'opaqueredirect' });
            const fetch = jest.fn(async () => response), client = clientModule.createClient({ metadata: metadata(), fetch });
            await expect(client.create(command)).rejects.toMatchObject({ code: 'ncsc_unavailable', statusCode: 503, ambiguous: true });
            expect(fetch).toHaveBeenCalledTimes(1); expect(fetch.mock.calls[0][1].redirect).toBe('error');
        });

    test('every operation uses a bounded transport signal without aborting its caller', async () => {
        const h = await backend(), controller = new AbortController(), signal = controller.signal;
        await h.client.create(createCommand(), { signal });
        await h.client.list({ limit: 50, afterAssessmentId: null, signal });
        await h.client.read('assessment-a', { signal });
        await h.client.save(saveCommand(), { signal });
        await h.client.submit(submitCommand(), { signal });
        expect(h.fetch).toHaveBeenCalledTimes(5);
        h.fetch.mock.calls.forEach(([, init]) => { expect(init.signal).toBeInstanceOf(AbortSignal); expect(init.signal.aborted).toBe(false); });
        expect(signal.aborted).toBe(false);
    });

    test.each(['list', 'create'])('aborted %s transport is sanitized with the correct uncertainty', async action => {
        const controller = new AbortController(), fetch = jest.fn((_url, init) => new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(new DOMException('private-abort-detail', 'AbortError')), { once: true });
        }));
        const client = clientModule.createClient({ metadata: metadata(), fetch });
        const pending = action === 'list' ? client.list({ signal: controller.signal }) : client.create(createCommand(), { signal: controller.signal });
        controller.abort();
        await expect(pending).rejects.toMatchObject({ code: 'ncsc_unavailable', message: 'ncsc_unavailable',
            statusCode: 503, ambiguous: action === 'create' });
        expect(fetch).toHaveBeenCalledTimes(1); expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
    });
});


describe('batched automatic save', () => {
    const idle = 40, settle = () => new Promise(resolve => setTimeout(resolve, idle * 4));
    test('a pause after several answers saves them together as one revision', async () => {
        const h = await backend(), ui = await createInUi(h, { autosaveIdleMs: idle });
        try {
            const before = h.records.length;
            choose(ui, 0, 'yes'); choose(ui, 1, 'no'); choose(ui, 2, 'unknown');
            // Help says answers save a moment after each change, so the pause reads as saving, not as unsaved work.
            expect(byId(ui, 'ncsc-draft-progress').textContent).not.toMatch(/sav/i);
            expect(byId(ui, 'ncsc-draft-progress').textContent).not.toContain('not saved yet');
            expect(byId(ui, 'ncsc-save-status').textContent).toBe('Saving…');
            await until(() => ui.root.textContent.includes('Your progress is saved.'));
            expect(h.records).toHaveLength(before + 1);
            expect(h.records.at(-1).payload.responses).toHaveLength(3);
            expect(byId(ui, 'ncsc-draft-progress').textContent).toBe('3 of 14 answered · About 11 min left');
            await settle(); expect(h.records).toHaveLength(before + 1);
        } finally { ui.controller.destroy(); }
    });
    test('an N/A answer without its rationale is not sent and shows no error', async () => {
        const h = await backend(), ui = await createInUi(h, { autosaveIdleMs: idle });
        try {
            const before = h.records.length;
            choose(ui, 0, 'yes'); choose(ui, 1, 'not_applicable');
            const id = metadata().questions[1].id, needed = byId(ui, `ncsc-rationale-needed-${id}`);
            // The reason is shown straight away, beside the explanation box, not only after Save progress.
            expect(needed.hidden).toBe(false); expect(needed.textContent).toBe('Add an explanation to save this answer.');
            expect(byId(ui, `ncsc-rationale-${id}`).getAttribute('aria-describedby')).toBe(`${needed.id} ncsc-rationale-help-${id}`);
            expect(byId(ui, 'ncsc-save-status').textContent).toMatch(/not saved yet/i);
            await settle();
            expect(h.records).toHaveLength(before);
            expect(ui.root.querySelector('.ncsc-errors').hidden).toBe(true);
            expect(byId(ui, 'ncsc-save-status').textContent).toMatch(/not saved yet/i);
            enter(byId(ui, `ncsc-rationale-${id}`), 'Synthetic reason.');
            expect(needed.hidden).toBe(true);
            expect(byId(ui, `ncsc-rationale-${id}`).getAttribute('aria-describedby')).toBe(`ncsc-rationale-help-${id}`);
            await until(() => h.records.length === before + 1);
            await until(() => byId(ui, 'ncsc-save-status').textContent.includes('Your progress is saved.'));
        } finally { ui.controller.destroy(); }
    });
    test('automatic saves stop while revisions are kept for Save progress and Submit', async () => {
        const h = await backend(); await h.execute(createCommand());
        for (let revision = 0; revision < 100; revision += 1) {
            await h.execute(saveCommand('assessment-a', revision, 'fill-' + revision, allResponses(revision % 2 ? 'unknown' : 'no').slice(0, 1)));
        }
        const ui = await resumeUi(h, { autosaveIdleMs: idle });
        try {
            const before = h.records.length;
            choose(ui, 3, 'yes'); await settle();
            expect(h.records).toHaveLength(before);
            control(ui, 'Save progress').click(); await until(() => ui.root.textContent.includes('Your progress is saved.'));
            expect(h.records).toHaveLength(before + 1);
        } finally { ui.controller.destroy(); }
    // Setting up 100 saved revisions through the real backend takes several
    // seconds on a loaded machine; the behaviour checked here is not timing.
    }, 30000);
    test.each([[99, 'idle', 0], [99, 'hidden', 0], [97, 'idle', 3]])(
        'multi-batch autosave preserves the reserve at revision %i (%s)', async (startRevision, trigger, automaticWrites) => {
        const h = await backend(); await h.execute(createCommand());
        for (let revision = 0; revision < startRevision; revision += 1) {
            await h.execute(saveCommand('assessment-a', revision, 'reserve-' + revision, allResponses(revision % 2 ? 'unknown' : 'no').slice(0, 1)));
        }
        const ui = await resumeUi(h, { dom: lifecycleDom(), autosaveIdleMs: idle });
        try {
            const before = h.records.length;
            metadata().questions.forEach((_question, index) => choose(ui, index, 'not_applicable', '界'.repeat(4000)));
            if (trigger === 'hidden') { ui.document.visibilityState = 'hidden'; ui.document.dispatch('visibilitychange'); }
            await settle();
            expect(h.records).toHaveLength(before + automaticWrites);
            expect((await h.client.read('assessment-a')).assessment.revision).toBeLessThanOrEqual(100);
            if (!automaticWrites) {
                expect(byId(ui, 'ncsc-save-status').textContent).toContain('Use Save progress');
                expect(ui.root.textContent).toContain('Use Save progress to save these answers.');
                control(ui, 'Save progress').click(); await until(() => ui.root.textContent.includes('Your progress is saved.'));
            }
            expect(h.records.length).toBeGreaterThan(before + 1);
            expect((await h.client.read('assessment-a')).assessment.responses.map(row => row.rationale.text))
                .toEqual(metadata().questions.map(() => '界'.repeat(4000)));
        } finally { ui.controller.destroy(); }
    }, 30000);
    // Live walkthrough: 11 answers, 12 s idle, browser closed, all 11 lost.
    const lifecycleDom = () => {
        const dom = interactiveDom(), listeners = {};
        Object.assign(dom.document, { visibilityState: 'visible',
            addEventListener: (name, fn) => (listeners[name] ||= new Set()).add(fn),
            removeEventListener: (name, fn) => listeners[name]?.delete(fn),
            dispatch: name => (listeners[name] || []).forEach(fn => fn()) });
        return dom;
    };
    const saveCalls = h => h.calls.filter(call => call.url.endsWith('/save'));
    test('by default a change saves within about 2 s of idle', async () => {
        const h = await backend(), ui = await createInUi(h, { autosaveIdleMs: undefined }), before = h.records.length, started = Date.now();
        try {
            choose(ui, 0, 'yes');
            expect(h.records).toHaveLength(before);
            await until(() => h.records.length === before + 1);
            expect(Date.now() - started).toBeLessThan(2500);
            expect(h.records.at(-1).payload.responses).toHaveLength(1);
        } finally { ui.controller.destroy(); }
    });
    test.each([
        ['the page is hidden', ui => { ui.document.visibilityState = 'hidden'; ui.document.dispatch('visibilitychange'); }],
        ['the page is left', ui => ui.window.dispatch('pagehide')]
    ])('changed answers save at once with keepalive when %s', async (_name, leave) => {
        const h = await backend(), ui = await createInUi(h, { dom: lifecycleDom(), autosaveIdleMs: 60000 }), before = h.records.length;
        try {
            choose(ui, 0, 'yes'); choose(ui, 1, 'no'); choose(ui, 2, 'partial');
            leave(ui);
            expect(saveCalls(h)).toHaveLength(1);
            expect(saveCalls(h)[0].init).toMatchObject({ method: 'POST', credentials: 'same-origin', keepalive: true });
            await until(() => ui.root.textContent.includes('Your progress is saved.'));
            expect(h.records).toHaveLength(before + 1);
            expect(h.records.at(-1).payload.responses).toHaveLength(3);
        } finally { ui.controller.destroy(); }
    });
    test('opening review saves changed answers', async () => {
        const h = await backend(), ui = await createInUi(h, { autosaveIdleMs: 60000 }), before = h.records.length;
        try {
            choose(ui, 0, 'yes'); choose(ui, 1, 'no');
            control(ui, 'Review and submit').click();
            await until(() => h.records.length === before + 1);
            expect(h.records.at(-1).payload.responses).toHaveLength(2);
            expect(saveCalls(h).at(-1).init.keepalive).toBeUndefined();
            expect(byId(ui, 'ncsc-review-title')).toBeTruthy();
        } finally { ui.controller.destroy(); }
    });
    test('one save runs at a time; edits and a hide during it are saved next on the new revision', async () => {
        const h = await backend(), gate = deferred(), dom = lifecycleDom();
        const client = { ...h.client, save: async (command, settings) => { await gate.promise; return h.client.save(command, settings); } };
        const ui = await createInUi(h, { dom, client, autosaveIdleMs: idle }), before = h.records.length;
        try {
            choose(ui, 0, 'yes'); await settle();
            choose(ui, 1, 'no'); dom.document.visibilityState = 'hidden'; dom.document.dispatch('visibilitychange'); await settle();
            expect(saveCalls(h)).toHaveLength(0);
            gate.resolve();
            await until(() => h.records.length === before + 2);
            const [first, second] = h.records.slice(before);
            expect(first.payload.responses.map(item => item.itemId)).toEqual([metadata().questions[0].id]);
            expect(second.payload.responses.map(item => item.itemId)).toEqual([metadata().questions[1].id]);
            expect(second.expectedRevision).toBe(first.expectedRevision + 1);
            expect(saveCalls(h).at(-1).init.keepalive).toBe(true);
            await settle(); expect(h.records).toHaveLength(before + 2);
        } finally { ui.controller.destroy(); }
    });
    test('only save accepts keepalive, and it is a boolean', async () => {
        const h = await backend();
        await expect(h.client.create(createCommand(), { keepalive: true })).rejects.toBeTruthy();
        await expect(h.client.save(saveCommand('assessment-a', 0, 'save-a', allResponses().slice(0, 1)), { keepalive: 'yes' })).rejects.toBeTruthy();
        expect(h.fetch).not.toHaveBeenCalled();
    });
    test('leaving the page cancels a waiting save, and zero switches it off', async () => {
        const h = await backend(), ui = await createInUi(h, { autosaveIdleMs: idle }), before = h.records.length;
        choose(ui, 0, 'yes'); ui.controller.destroy(); await settle();
        expect(h.records).toHaveLength(before);
        const off = await resumeUi(h, { autosaveIdleMs: 0 });
        try {
            expect(byId(off, 'ncsc-question-index-help')).toBeUndefined();
            expect(byId(off, 'ncsc-save').className).toBe('dashboard-button');
            choose(off, 0, 'yes'); await settle();
            expect(h.records).toHaveLength(before);
        } finally { off.controller.destroy(); }
    });
    // A-017: plain saved status with a local time, counts only in the progress
    // line, and a secondary manual Save while autosave is on.
    test('save status names the local saved time, not a revision, and Save is secondary while autosave is on', async () => {
        const h = await backend(), ui = await createInUi(h, { autosaveIdleMs: idle });
        try {
            const save = byId(ui, 'ncsc-save');
            expect(save.textContent).toBe('Save progress'); expect(save.className).toBe('dashboard-button dashboard-button-secondary');
            const status = () => byId(ui, 'ncsc-save-status').textContent;
            expect(status()).toMatch(/Last saved \d+ \w+ \d{4}, .+ NZ time\.$/);
            choose(ui, 0, 'yes');
            // During the autosave pause the status reads as saving (#328).
            expect(status()).toBe('Saving…');
            expect(byId(ui, 'ncsc-saved-summary')).toBeFalsy();
            expect(ui.root.querySelector('.ncsc-status').hidden).toBe(true);
            expect(byId(ui, 'ncsc-draft-progress').textContent).toBe('1 of 14 answered · About 13 min left');
            await until(() => status().startsWith('Your progress is saved. Last saved '));
            expect(status()).toMatch(/^Your progress is saved\. Last saved .+ NZ time\.$/);
            expect(ui.root.textContent).not.toMatch(/revision \d/i);
            expect(byId(ui, 'ncsc-draft-progress').textContent).toBe('1 of 14 answered · About 13 min left');
        } finally { ui.controller.destroy(); }
    });
});

describe('bounded complete NCSC response lifetime', () => {
    test.each(['fetch', 'body'])('a stalled %s times out with ambiguous writes and retains exact retry bytes', async stage => {
        jest.useFakeTimers();
        try {
            const stuck = deferred();
            const fetch = jest.fn(() => stage === 'fetch' ? stuck.promise : Promise.resolve({
                status: 201, headers: { get: key => key.toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null },
                text: () => stuck.promise
            }));
            const client = clientModule.createClient({ metadata: metadata(), fetch });
            const command = createCommand();
            const first = client.create(command);
            const rejected = expect(first).rejects.toMatchObject({ code: 'ncsc_unavailable', ambiguous: true });
            await jest.advanceTimersByTimeAsync(12000); await rejected;
            expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
            const retry = client.create(command);
            const retryRejected = expect(retry).rejects.toMatchObject({ code: 'ncsc_unavailable', ambiguous: true });
            expect(fetch.mock.calls[1][1].body).toBe(fetch.mock.calls[0][1].body);
            await jest.advanceTimersByTimeAsync(12000); await retryRejected;
            expect(fetch).toHaveBeenCalledTimes(2);
        } finally { jest.useRealTimers(); }
    });
    test('a stalled read is unavailable without implying a mutation', async () => {
        jest.useFakeTimers();
        try {
            const client = clientModule.createClient({ metadata: metadata(), fetch: () => new Promise(() => {}) });
            const rejected = expect(client.list()).rejects.toMatchObject({ code: 'ncsc_unavailable', ambiguous: false });
            await jest.advanceTimersByTimeAsync(12000); await rejected;
        } finally { jest.useRealTimers(); }
    });
});

// Native event contract only: actual browser activation/prompt delivery and
// layout belong to questionnaire-recovery-hierarchy-browser.cjs.
function observeUnload(dom) {
    const handlers = new Set(), retired = [], added = [];
    const window = { ...dom.window,
        addEventListener(name, handler) {
            if (name === 'beforeunload') { handlers.add(handler); added.push(handler); }
            else dom.window.addEventListener(name, handler);
        },
        removeEventListener(name, handler) {
            if (name === 'beforeunload') { handlers.delete(handler); retired.push(handler); }
            else dom.window.removeEventListener(name, handler);
        }
    };
    function fire(callbacks = handlers) {
        const native = { defaultPrevented: false, returnValue: undefined,
            preventDefault() { this.defaultPrevented = true; } };
        for (const handler of callbacks) handler(native);
        return native;
    }
    return { window, handlers, retired, added, fire };
}

describe('questionnaire native unload lifecycle and task hierarchy', () => {
    test('only meaningful scope text warns while managed leave keeps its existing whitespace decision', async () => {
        const h = await backend(), dom = interactiveDom(), unload = observeUnload(dom);
        const ui = mountUi(h, { dom, window: unload.window });
        try {
            await until(() => control(ui, 'Start an assessment'));
            expect(unload.handlers.size).toBe(0);
            control(ui, 'Change scope').click();
            enter(byId(ui, 'ncsc-scope'), ' \n\t');
            expect(unload.handlers.size).toBe(0);
            const decision = ui.controller.requestLeave();
            expect(control(ui, 'Stay here')).toBeDefined();
            control(ui, 'Stay here').click(); expect(await decision).toBe(false);
            enter(byId(ui, 'ncsc-scope'), 'A meaningful unsaved scope');
            expect(unload.handlers.size).toBe(1);
            expect(unload.fire()).toMatchObject({ defaultPrevented: true, returnValue: true });
            enter(byId(ui, 'ncsc-scope'), 'Another meaningful edit');
            expect(unload.handlers.size).toBe(1); expect(unload.added).toHaveLength(1);
            enter(byId(ui, 'ncsc-scope'), ''); expect(unload.handlers.size).toBe(0);
            expect(unload.fire(unload.retired).defaultPrevented).toBe(false);
            expect(h.records).toHaveLength(0);
        } finally { ui.controller.destroy(); }
    });

    test('one dirty-answer listener detaches when answers return exactly to the saved draft', async () => {
        const h = await backend(), dom = interactiveDom(), unload = observeUnload(dom);
        const ui = await createInUi(h, { dom, window: unload.window });
        try {
            expect(unload.handlers.size).toBe(0);
            const baselineAdds = unload.added.length;
            choose(ui, 0, 'yes'); choose(ui, 0, 'no');
            expect(unload.handlers.size).toBe(1); expect(unload.added.length - baselineAdds).toBe(1);
            control(ui, 'Clear answer').click(); expect(unload.handlers.size).toBe(0);
            choose(ui, 0, 'not_applicable', 'A pending local claim');
            expect(unload.fire()).toMatchObject({ defaultPrevented: true, returnValue: true });
            control(ui, 'Clear answer').click(); expect(unload.handlers.size).toBe(0);
            expect(h.records).toHaveLength(1);
        } finally { ui.controller.destroy(); }
        expect(unload.handlers.size).toBe(0);
    });

    test('a pending save warns and a successful acknowledgement retains protection for newer typing', async () => {
        const h = await backend(), dom = interactiveDom(), unload = observeUnload(dom), gate = deferred();
        const save = jest.fn(async (...args) => { await gate.promise; return h.client.save(...args); });
        const ui = await createInUi(h, { dom, window: unload.window, client: { ...h.client, save } });
        try {
            choose(ui, 0, 'not_applicable', 'Captured pending claim');
            control(ui, 'Save progress').click(); await until(() => save.mock.calls.length === 1);
            expect(unload.fire().defaultPrevented).toBe(true);
            enter(byId(ui, `ncsc-rationale-${metadata().questions[0].id}`), 'New typing during save');
            gate.resolve(); await until(() => ui.root.textContent.includes('Newer changes are not saved yet.'));
            expect(unload.handlers.size).toBe(1);
            expect(h.records.at(-1).payload.responses[0].rationale.text).toBe('Captured pending claim');
            control(ui, 'Save progress').click(); await until(() => ui.root.textContent.includes('Your progress is saved.'));
            expect(unload.handlers.size).toBe(0);
            expect(h.records.at(-1).payload.responses[0].rationale.text).toBe('New typing during save');
        } finally { gate.resolve(); ui.controller.destroy(); }
    });

    test('an unconfirmed committed save warns until its identical retry and reconciliation succeed', async () => {
        const h = await backend(), dom = interactiveDom(), unload = observeUnload(dom);
        const save = jest.fn(async (...args) => {
            const result = await h.client.save(...args);
            if (save.mock.calls.length === 1) throw { code: 'ncsc_unavailable', statusCode: 503, ambiguous: true };
            return result;
        });
        const ui = await createInUi(h, { dom, window: unload.window, client: { ...h.client, save } });
        try {
            choose(ui, 0, 'yes'); control(ui, 'Save progress').click();
            await until(() => control(ui, 'Try the save again'));
            expect(unload.handlers.size).toBe(1); expect(unload.fire().defaultPrevented).toBe(true);
            expect(await ui.controller.requestLeave()).toBe(false);
            control(ui, 'Try the save again').click();
            await until(() => ui.root.textContent.includes('operation is confirmed'));
            expect(save.mock.calls[1][0]).toEqual(save.mock.calls[0][0]);
            expect(h.records.filter(row => row.action === 'save')).toHaveLength(1);
            expect(unload.handlers.size).toBe(0);
        } finally { ui.controller.destroy(); }
    });

    test('even an otherwise clean draft warns while final submission is pending', async () => {
        const h = await backend(), dom = interactiveDom(), unload = observeUnload(dom), gate = deferred();
        await h.execute(createCommand()); await h.execute(saveCommand());
        const submit = jest.fn(async (...args) => { await gate.promise; return h.client.submit(...args); });
        const ui = await resumeUi(h, { dom, window: unload.window, client: { ...h.client, submit } });
        try {
            expect(unload.handlers.size).toBe(0);
            submitUi(ui); await until(() => submit.mock.calls.length === 1);
            expect(unload.handlers.size).toBe(1); expect(unload.fire().defaultPrevented).toBe(true);
            gate.resolve(); await until(() => ui.root.querySelector('.ncsc-sealed'));
            expect(unload.handlers.size).toBe(0);
            expect(h.records.filter(row => row.action === 'submit')).toHaveLength(1);
        } finally { gate.resolve(); ui.controller.destroy(); }
    });

    test.each(['Stay here', 'Discard unsent changes', 'Save and leave'])('managed %s keeps native protection correct before the destination commits', async choice => {
        const h = await backend(), dom = interactiveDom(), unload = observeUnload(dom);
        const ui = await createInUi(h, { dom, window: unload.window });
        try {
            choose(ui, 0, 'yes');
            const commit = jest.fn(() => { expect(unload.handlers.size).toBe(0); expect(unload.fire().defaultPrevented).toBe(false); });
            const decision = ui.controller.requestLeave(commit);
            control(ui, choice).click(); const allowed = await decision;
            expect(allowed).toBe(choice !== 'Stay here');
            expect(commit).toHaveBeenCalledTimes(choice === 'Stay here' ? 0 : 1);
            expect(unload.handlers.size).toBe(choice === 'Stay here' ? 1 : 0);
        } finally { ui.controller.destroy(); }
    });

    test.each([400, 413])('known write rejection %s retains unsent-answer protection', async statusCode => {
        const h = await backend(), dom = interactiveDom(), unload = observeUnload(dom);
        const save = jest.fn(async () => { throw { statusCode, code: 'ncsc_input_invalid', ambiguous: false }; });
        const ui = await createInUi(h, { dom, window: unload.window, client: { ...h.client, save } });
        try {
            choose(ui, 0, 'yes'); control(ui, 'Save progress').click();
            await until(() => save.mock.calls.length === 1); await pause();
            expect(unload.handlers.size).toBe(1); expect(unload.fire().defaultPrevented).toBe(true);
            expect(control(ui, 'Try the save again')).toBeUndefined();
            expect(h.records).toHaveLength(1);
        } finally { ui.controller.destroy(); }
    });

    test('access denial clears the listener and makes a retained stale callback inert', async () => {
        const h = await backend(), dom = interactiveDom(), unload = observeUnload(dom);
        const ui = await createInUi(h, { dom, window: unload.window });
        try {
            choose(ui, 0, 'yes'); const stale = [...unload.handlers];
            h.deny(); control(ui, 'Save progress').click();
            await until(() => ui.root.textContent.includes('This assessment is not available.'));
            expect(unload.handlers.size).toBe(0); expect(unload.fire(stale).defaultPrevented).toBe(false);
            expect(control(ui, 'Save progress')).toBeUndefined();
        } finally { ui.controller.destroy(); }
    });

    test('replacement and delayed old acknowledgements cannot reattach an obsolete handler', async () => {
        const h = await backend(), dom = interactiveDom(), unload = observeUnload(dom), gate = deferred();
        const save = jest.fn(async (...args) => { await gate.promise; return h.client.save(...args); });
        const old = await createInUi(h, { dom, window: unload.window, client: { ...h.client, save } });
        choose(old, 0, 'yes'); const stale = [...unload.handlers];
        control(old, 'Save progress').click(); await until(() => save.mock.calls.length === 1);
        const fresh = mountUi(h, { dom, window: unload.window });
        try {
            expect(unload.handlers.size).toBe(0); expect(unload.fire(stale).defaultPrevented).toBe(false);
            gate.resolve(); await pause(); await pause();
            expect(unload.handlers.size).toBe(0);
            old.controller.destroy(); expect(unload.handlers.size).toBe(0);
            await until(() => control(fresh, 'Start an assessment'));
            control(fresh, 'Change scope').click(); enter(byId(fresh, 'ncsc-scope'), 'New mounted scope');
            expect(unload.handlers.size).toBe(1);
        } finally { gate.resolve(); fresh.controller.destroy(); }
        expect(unload.handlers.size).toBe(0); expect(unload.fire(stale).defaultPrevented).toBe(false);
    });


    test('Review and submit is a button with one primary action below the question, and opens without writing', async () => {
        const h = await backend(), ui = await createInUi(h);
        try {
            const save = control(ui, 'Save progress'), submit = control(ui, 'Review and submit');
            expect(save.classList.contains('dashboard-button')).toBe(true);
            // #725: no longer a borderless text link; Save or Review is primary, never both.
            expect(submit.classList.contains('dashboard-text-button')).toBe(false);
            expect(submit.classList.contains('dashboard-button')).toBe(true);
            expect([save, submit].filter(item => !item.classList.contains('dashboard-button-secondary'))).toHaveLength(1);
            expect(submit.getAttribute('aria-describedby')).toBeNull();
            submit.click(); expect(ui.root.querySelector('.ncsc-review')).toBeTruthy();
            expect(h.records).toHaveLength(1);
        } finally { ui.controller.destroy(); }
    });
});

describe('final submission review step', () => {
    const posts = h => h.calls.filter(row => row.init.method === 'POST');
    const reviewItem = (ui, index) => byId(ui, `ncsc-review-item-${metadata().questions[index].id}`);
    async function sparseDraft() {
        const h = await backend(); await h.execute(createCommand());
        const rows = allResponses('yes').slice(0, 3); rows[2] = { itemId: rows[2].itemId, optionId: 'not_applicable', rationale: { text: 'Saved synthetic N/A reason.' } };
        await h.execute(saveCommand('assessment-a', 0, 'save-a', rows));
        return h;
    }

    test('shows scope, every question, current answers, unanswered items, N/A explanations and unsaved markers without writing', async () => {
        const h = await sparseDraft(), ui = await resumeUi(h), questions = metadata().questions;
        try {
            choose(ui, 1, 'partial'); choose(ui, 3, 'not_applicable', ' ');
            const before = h.calls.length;
            control(ui, 'Review and submit').click();
            expect(ui.document.activeElement).toBe(byId(ui, 'ncsc-review-readiness'));
            expect(ui.root.querySelector('.ncsc-review').textContent).toContain('Synthetic office and cloud services.');
            expect(ui.root.querySelectorAll('.ncsc-review-item')).toHaveLength(questions.length);
            questions.forEach((question, index) => {
                // The heading repeats the plain question that was answered; the framework wording is optional and collapsed.
                expect(reviewItem(ui, index).querySelector('h4').textContent).toBe(question.smallBusiness.question);
                const framework = reviewItem(ui, index).querySelector('.ncsc-review-framework');
                expect(framework.open).toBeFalsy();
                expect(framework.querySelector('summary').textContent).toBe('Full framework question');
                expect(framework.textContent).toContain(question.prompt);
            });
            expect(reviewItem(ui, 0).textContent).toContain('Answer: Yes'); expect(reviewItem(ui, 0).textContent).not.toContain('Not saved yet');
            expect(reviewItem(ui, 1).textContent).toContain('Answer: Partial'); expect(reviewItem(ui, 1).textContent).toContain('Not saved yet');
            expect(reviewItem(ui, 2).textContent).toContain('N/A explanation: Saved synthetic N/A reason.');
            expect(reviewItem(ui, 3).textContent).toContain('N/A explanation missing');
            expect(reviewItem(ui, 4).textContent).toContain('Answer: Unanswered');
            const counts = byId(ui, 'ncsc-review-counts').textContent;
            expect(counts).toContain(`4 of ${questions.length} answered`); expect(counts).toContain(`${questions.length - 4} unanswered`);
            expect(counts).toContain('1 N/A answer needs an explanation'); expect(counts).toContain('2 answers are not saved yet');
            expect(byId(ui, 'ncsc-review-readiness').textContent).toMatch(/Before you can submit, answer \d+ questions .* and explain 1 N\/A answer\./);
            expect(ui.root.querySelector('.ncsc-review').textContent).not.toContain('Nothing is submitted until');
            expect(reviewItem(ui, 0).querySelector('.ncsc-review-answer').dataset.answer).toBe('yes');
            expect(reviewItem(ui, 4).querySelector('.ncsc-review-answer').dataset.answer).toBe('none');
            expect(ui.root.querySelector('.ncsc-review').textContent).not.toContain('does not save or submit anything');
            expect(ui.root.querySelector('.ncsc-review').textContent).not.toContain('The assessment is submitted with the saved answers shown.');
            expect(byId(ui, control(ui, 'Save and submit assessment').getAttribute('aria-describedby')).textContent).toMatch(/2 unsaved answers are saved first.*locked/);
            expect(control(ui, 'Save progress')).toBeUndefined();
            control(ui, 'Back to questions').click();
            expect(ui.document.activeElement.tagName).toBe('LEGEND');
            expect(byId(ui, `ncsc-answer-${questions[1].id}-partial`)).toBeUndefined();
            expect(h.calls.length).toBe(before); expect(posts(h)).toHaveLength(0);
            expect(ui.root.textContent).toMatch(/Newer changes are not saved yet\./);
        } finally { ui.controller.destroy(); }
    });

    test('answers marked not applicable, to confirm, are counted, explained and shown widening the projected range that the results page then reports', async () => {
        const h = await backend(), ui = await createInUi(h), questions = metadata().questions;
        try {
            const plan = ['yes', 'yes', 'yes', 'yes', 'yes', 'yes', 'partial', 'partial', 'no', 'unknown', 'not_applicable', 'not_applicable', 'yes', 'yes'];
            expect(plan).toHaveLength(questions.length);
            plan.forEach((option, index) => choose(ui, index, option, option === 'not_applicable' ? 'Synthetic out-of-scope reason.' : undefined));
            const before = h.calls.length;
            control(ui, 'Review and submit').click();
            const range = byId(ui, 'ncsc-review-range');
            expect(range.textContent).toContain('2 answers marked not applicable, to confirm.');
            // Yes 8, Partial 2, No 1, Unknown 1, pending N/A 2: lower 18/28, upper 24/28, 20/28 without the N/A widening.
            expect(byId(ui, 'ncsc-review-range-value').textContent).toBe('With your current answers, reported implementation would be 64.3%–85.7%.');
            expect(range.textContent).toContain('they add nothing to the lower figure and full credit to the upper figure. Yours widen the range by 14.3 percentage points.');
            expect(range.textContent).toContain('There is no review that changes that.');
            expect(range.textContent).not.toMatch(/Approval is not available|Reviews are coming soon|reviewer confirms/i);
            expect(range.querySelectorAll('button').map(item => item.textContent)).toEqual(['Change question 11', 'Change question 12']);
            expect(h.calls.length).toBe(before);
            control(ui, 'Change question 12').click();
            expect(ui.root.querySelector('.ncsc-review')).toBeNull();
            expect(currentQuestion(ui)).toBe(11);
            const input = byId(ui, `ncsc-answer-${questions[11].id}-no`); input.checked = true; event(input, 'change');
            control(ui, 'Return to review').click();
            expect(byId(ui, 'ncsc-review-range').textContent).toContain('1 answer marked not applicable, to confirm.');
            expect(byId(ui, 'ncsc-review-range-value').textContent).toBe('With your current answers, reported implementation would be 64.3%–78.6%.');
            expect(byId(ui, 'ncsc-review-range').textContent).toContain('Yours widen the range by 7.1 percentage points.');
            control(ui, 'Save and submit assessment').click(); confirmSubmit(ui);
            await until(() => ui.root.querySelector('.ncsc-result-metric'));
            // The server evaluator's submitted result matches the preview.
            // The headline leads with the lower figure (#266); the upper figure follows.
            expect(ui.root.querySelector('.ncsc-result-value').textContent).toBe('64% in place');
            expect(ui.root.querySelector('.ncsc-result-upper').textContent).toBe('Up to 79% if your 2 Unknown answers are Yes');
        } finally { ui.controller.destroy(); }
    });

    test('the projected range waits for every answer and omits N/A guidance when there is none', async () => {
        const h = await sparseDraft(), ui = await resumeUi(h);
        try {
            control(ui, 'Review and submit').click();
            const range = byId(ui, 'ncsc-review-range');
            expect(range.textContent).toContain('1 answer marked not applicable, to confirm.');
            expect(range.textContent).not.toContain('%');
            expect(range.textContent).toContain('Answer ' + (metadata().questions.length - 3) + ' more questions to see your projected range.');
            expect(byId(ui, 'ncsc-review-range-value')).toBeUndefined();
            expect(range.querySelectorAll('button').map(item => item.textContent)).toEqual(['Change question 3']);
        } finally { ui.controller.destroy(); }
        const complete = await backend(); await complete.execute(createCommand()); await complete.execute(saveCommand());
        const clean = await resumeUi(complete);
        try {
            control(clean, 'Review and submit').click();
            const range = byId(clean, 'ncsc-review-range');
            expect(range.textContent).not.toMatch(/not applicable/);
            expect(byId(clean, 'ncsc-review-range-value').textContent).toBe('With your current answers, reported implementation would be 100.0%.');
            expect(byId(clean, 'ncsc-review-consequence').textContent).toContain('When you submit, these saved answers are used.');
            expect(range.textContent).not.toContain('Approval is not available');
            expect(range.querySelectorAll('button')).toHaveLength(0);
        } finally { clean.controller.destroy(); }
    });

    test('#1594: once a plan exists for this check, the plan link reads Open improvement plan', async () => {
        const h = await backend();
        await h.execute(createCommand()); await h.execute(saveCommand());
        const assessment = (await h.execute(submitCommand())).assessment;
        const asked = [];
        const ui = await resumeUi(h, { openImprovement: () => Promise.resolve(true),
            hasPlan(source) { asked.push(source.revisionSha256); return true; } });
        try {
            for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
            expect(asked).toContain(assessment.revisionSha256);
            expect(ui.root.querySelector('.ncsc-plan-followup').textContent).toBe('Open improvement plan');
        } finally { ui.controller.destroy(); }
        const none = await resumeUi(h, { openImprovement: () => Promise.resolve(true), hasPlan: () => { throw new Error('synthetic'); } });
        try {
            for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
            expect(none.root.querySelector('.ncsc-plan-followup').textContent).toBe('Make your improvement plan');
        } finally { none.controller.destroy(); }
    });

    test('D-044 submitted results distinguish assessment follow-ups from plan actions and link to the matching submission', async () => {
        const h = await backend();
        await h.execute(createCommand());
        await h.execute(saveCommand());
        const submitted = await h.execute(submitCommand());
        const assessment = submitted.assessment;
        const opened = [];
        const ui = await resumeUi(h, { openImprovement(source) { opened.push(source); return Promise.resolve(true); } });
        try {
            // One plain call to action, not a third copy of the follow-up list in a drop-down.
            expect(ui.root.textContent).not.toContain('Assessment follow-ups (');
            expect(ui.root.querySelector('.ncsc-plan-followup').querySelector('details')).toBeNull();
            expect(ui.root.querySelector('.ncsc-plan-followup').textContent).toBe('Make your improvement plan');
            expect(ui.root.textContent).not.toContain('with an owner and a due date for each item');
            expect(ui.root.textContent).not.toContain('improvement plan was built');
            const panel = ui.root.querySelector('.ncsc-results');
            const columns = panel.querySelector('.ncsc-result-columns');
            expect(columns.children.map(child => child.className)).toEqual(['ncsc-scorecard check-headline', 'ncsc-result-detail']);
            expect(columns.children[1].querySelector('.ncsc-plan-followup')).toBe(panel.querySelector('.ncsc-plan-followup'));
            const link = panel.querySelector('.ncsc-plan-followup').querySelector('a');
            expect(link.href).toBe('#improvement-plan');
            link.click();
            const keys = ['frameworkId', 'frameworkVersion', 'profileId', 'profileVersion', 'catalogueSha256', 'sourceCatalogueSha256'];
            expect(opened).toEqual([{ assessmentId: assessment.assessmentId, revision: assessment.revision,
                revisionSha256: assessment.revisionSha256,
                profileRef: Object.fromEntries(keys.map(key => [key, assessment.profileRef[key]])),
                outputSha256: assessment.submission.evaluation.outputSha256 }]);
        } finally { ui.controller.destroy(); }
    });

    test('a cleared saved answer is shown as unanswered and not saved yet', async () => {
        const h = await sparseDraft(), ui = await resumeUi(h);
        try {
            navigate(ui, 0);
            control(ui, 'Clear answer').click(); control(ui, 'Review and submit').click();
            expect(reviewItem(ui, 0).textContent).toContain('Unanswered (answer cleared)');
            expect(reviewItem(ui, 0).textContent).toContain('Not saved yet'); expect(posts(h)).toHaveLength(0);
        } finally { ui.controller.destroy(); }
    });

    test('edit jumps to the question, keeps the draft, and returns to the same review row without writing', async () => {
        const h = await sparseDraft(), ui = await resumeUi(h), question = metadata().questions[5];
        try {
            control(ui, 'Review and submit').click();
            control(ui, 'Edit question 6').click();
            expect(currentQuestion(ui)).toBe(5);
            expect(ui.document.activeElement.textContent).toBe(question.smallBusiness.question);
            const input = byId(ui, `ncsc-answer-${question.id}-unknown`); input.checked = true; event(input, 'change');
            control(ui, 'Return to review').click();
            expect(ui.document.activeElement).toBe(byId(ui, `ncsc-review-edit-${question.id}`));
            expect(reviewItem(ui, 5).textContent).toContain('Answer: Unknown'); expect(reviewItem(ui, 5).textContent).toContain('Not saved yet');
            control(ui, 'Back to questions').click(); expect(control(ui, 'Return to review')).toBeUndefined();
            expect(byId(ui, `ncsc-answer-${question.id}-unknown`).checked).toBe(true);
            expect(posts(h)).toHaveLength(0);
        } finally { ui.controller.destroy(); }
    });

    test('cancel on the submit confirmation writes nothing and returns to review', async () => {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand());
        const ui = await resumeUi(h);
        try {
            control(ui, 'Review and submit').click();
            control(ui, 'Save and submit assessment').click();
            const dialog = ui.root.querySelector('.ncsc-submit-dialog');
            expect(dialog.textContent).toMatch(/record this scope and these answers together/);
            expect(dialog.textContent).toMatch(/read-only/);
            control(ui, 'Cancel').click();
            expect(ui.root.querySelector('.ncsc-submit-dialog')).toBeNull();
            expect(ui.document.activeElement.id).toBe('ncsc-review-submit');
            expect(posts(h)).toHaveLength(0);
        } finally { ui.controller.destroy(); }
    });

    test('missing answers and N/A explanations block confirmation with links that leave review for the question', async () => {
        const h = await sparseDraft(), ui = await resumeUi(h), questions = metadata().questions;
        try {
            choose(ui, 3, 'not_applicable', ' '); control(ui, 'Review and submit').click();
            control(ui, 'Save and submit assessment').click(); await pause();
            const summary = ui.root.querySelector('.ncsc-errors');
            expect(ui.document.activeElement).toBe(summary); expect(summary.hidden).toBe(false);
            expect(posts(h)).toHaveLength(0);
            const link = summary.querySelectorAll('a').find(item => item.href === `#ncsc-rationale-${questions[3].id}`);
            link.click();
            expect(ui.root.querySelector('.ncsc-review')).toBeNull();
            expect(ui.document.activeElement).toBe(byId(ui, `ncsc-rationale-${questions[3].id}`));
            expect(control(ui, 'Return to review')).toBeDefined(); expect(posts(h)).toHaveLength(0);
        } finally { ui.controller.destroy(); }
    });

    test('confirmation saves unsaved answers first, then submits exactly once', async () => {
        const h = await sparseDraft(), ui = await resumeUi(h);
        try {
            metadata().questions.forEach((_question, index) => { if (index > 2) choose(ui, index, 'unknown'); });
            control(ui, 'Review and submit').click();
            // A-015: the finish path says how many answers are still to confirm in plain words.
            const readiness = byId(ui, 'ncsc-review-readiness').textContent;
            expect(readiness).toMatch(/^Every question has an answer\.( [^.]+ explanation\.)? \d+ answers are still to confirm \(\d+ Unknown( and \d+ not applicable)?\)\. You can submit with them, but they do not count as in place\.$/);
            expect(readiness).not.toMatch(/unresolved/i);
            const confirm = control(ui, 'Save and submit assessment'); confirm.click(); confirm.click();
            expect(ui.root.querySelectorAll('.ncsc-submit-dialog')).toHaveLength(1);
            expect(posts(h)).toHaveLength(0);
            confirmSubmit(ui);
            await until(() => ui.root.querySelector('.ncsc-sealed'));
            expect(h.records.slice(2).map(row => row.action)).toEqual(['save', 'submit']);
            expect(h.records[3].expectedRevision).toBe(h.records[2].expectedRevision + 1);
            expect(ui.root.querySelector('.ncsc-review')).toBeNull(); expect(control(ui, 'Review and submit')).toBeUndefined();
            // Submitted: no save-progress wording, no instruction to choose, and the read-only answers start at question 1.
            const statusText = ui.root.querySelector('.ncsc-status').textContent;
            expect(statusText).toBe('Assessment submitted. Your answers are now read-only.');
            expect(ui.root.textContent).not.toMatch(/Saved revision|Your progress is saved|Choose one answer/);
            expect(currentQuestion(ui)).toBe(0);
            const first = metadata().questions[0];
            expect(byId(ui, `ncsc-input-guidance-${first.id}`).textContent).toBe('This is the answer you submitted. Submitted answers cannot be changed.');
        } finally { ui.controller.destroy(); }
    });

    test('a submitted assessment reopens on question 1 without save wording, even from a remembered question', async () => {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand()); await h.execute(submitCommand());
        const ui = mountUi(h, { initialAssessmentId: 'assessment-a', initialQuestionIndex: 2 });
        try {
            await until(() => ui.root.querySelector('.ncsc-sealed'));
            expect(currentQuestion(ui)).toBe(0);
            expect(ui.root.querySelector('.ncsc-status').textContent).not.toMatch(/Saved revision/);
            expect(ui.root.textContent).not.toMatch(/Choose one answer for your whole declared scope/);
        } finally { ui.controller.destroy(); }
    });

    test('repeated confirmation of a clean complete draft sends one submit command', async () => {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand());
        const submit = jest.fn((...args) => h.client.submit(...args));
        const ui = await resumeUi(h, { client: { ...h.client, submit } });
        try {
            control(ui, 'Review and submit').click();
            expect(byId(ui, 'ncsc-review-readiness').textContent).toMatch(/^Every question has an answer/);
            // A complete Yes draft has no N/A or Unknown answers, so neither is mentioned.
            expect(byId(ui, 'ncsc-review-readiness').textContent).toBe('Every question has an answer.');
            const confirm = control(ui, 'Save and submit assessment'); confirm.click(); confirm.click(); confirm.click();
            const accept = ui.root.querySelector('.ncsc-submit-dialog').querySelectorAll('button').find(button => button.textContent === 'Submit');
            accept.click(); accept.click();
            await until(() => ui.root.querySelector('.ncsc-sealed'));
            expect(submit).toHaveBeenCalledTimes(1); expect(h.records.filter(row => row.action === 'submit')).toHaveLength(1);
        } finally { ui.controller.destroy(); }
    });

    test.each([11999, 12001])('a submit acknowledgement delayed %i ms confirms after one user action', async delay => {
        const h = await backend({ allowance: { used: 0, limit: 1 } });
        await h.execute(createCommand()); await h.execute(saveCommand());
        let attempts = 0;
        const fetch = async (url, init) => {
            const response = await h.fetch(url, init);
            if (url.endsWith('/submit') && ++attempts === 1) await new Promise(resolve => setTimeout(resolve, delay));
            return response;
        };
        const ui = await resumeUi(h, { client: clientModule.createClient({ metadata: metadata(), fetch }) });
        jest.useFakeTimers({ doNotFake: ['setImmediate'] });
        try {
            submitUi(ui);
            await jest.advanceTimersByTimeAsync(11998);
            expect(h.records.filter(row => row.action === 'submit')).toHaveLength(1);
            expect(ui.root.querySelector('.ncsc-sealed')).toBeFalsy();
            expect(ui.root.textContent).not.toContain('This operation is unconfirmed');
            await jest.advanceTimersByTimeAsync(2000);
            expect(ui.root.querySelector('.ncsc-sealed')).toBeTruthy();
            const requests = h.calls.filter(call => call.url.endsWith('/submit'));
            expect(requests).toHaveLength(delay < 12000 ? 1 : 2);
            expect(new Set(requests.map(call => call.init.body)).size).toBe(1);
            expect(h.records.filter(row => row.action === 'submit')).toHaveLength(1);
        } finally { ui.controller.destroy(); jest.useRealTimers(); }
    });

    test('unavailable submit receipts keep the exact operation available for manual retry', async () => {
        const h = await backend();
        await h.execute(createCommand()); await h.execute(saveCommand());
        let drop = true;
        const fetch = async (url, init) => {
            const result = await h.fetch(url, init);
            if (drop && url.endsWith('/submit')) throw new Error('synthetic response lost');
            return result;
        };
        const ui = await resumeUi(h, { client: clientModule.createClient({ metadata: metadata(), fetch }) });
        try {
            submitUi(ui);
            await until(() => control(ui, 'Try the save again'));
            expect(ui.root.textContent).toContain('This operation is unconfirmed');
            expect(ui.root.querySelector('.ncsc-sealed')).toBeFalsy();
            drop = false;
            control(ui, 'Try the save again').click();
            await until(() => ui.root.querySelector('.ncsc-sealed'));
            const requests = h.calls.filter(call => call.url.endsWith('/submit'));
            expect(requests).toHaveLength(3);
            expect(new Set(requests.map(call => call.init.body)).size).toBe(1);
            expect(h.records.filter(row => row.action === 'submit')).toHaveLength(1);
        } finally { ui.controller.destroy(); }
    });

    test('ready review names the explanation and answers still to confirm only when there are some', async () => {
        const h = await backend(); await h.execute(createCommand());
        const rows = allResponses('yes'); rows[0] = { itemId: rows[0].itemId, optionId: 'unknown', rationale: null };
        rows[1] = { itemId: rows[1].itemId, optionId: 'unknown', rationale: null };
        rows[2] = { itemId: rows[2].itemId, optionId: 'not_applicable', rationale: { text: 'Synthetic N/A reason.' } };
        await h.execute(saveCommand('assessment-a', 0, 'save-a', rows));
        const ui = await resumeUi(h);
        try {
            control(ui, 'Review and submit').click();
            expect(byId(ui, 'ncsc-review-readiness').textContent).toBe('Every question has an answer. Your not applicable answer has an explanation. ' +
                '3 answers are still to confirm (2 Unknown and 1 not applicable). You can submit with them, but they do not count as in place.');
            expect(posts(h)).toHaveLength(0);
        } finally { ui.controller.destroy(); }
    });

    test.each(['ambiguous', 'rejected'])('a %s save failure stays on review, keeps unsaved answers and never submits', async kind => {
        const h = await sparseDraft(); let failed = false;
        const save = jest.fn(async (...args) => {
            if (!failed) {
                failed = true;
                if (kind === 'ambiguous') throw Object.assign(new Error('ncsc_unavailable'), { code: 'ncsc_unavailable', statusCode: 503, ambiguous: true });
                throw Object.assign(new Error('ncsc_input_invalid'), { code: 'ncsc_input_invalid', statusCode: 400, ambiguous: false });
            }
            return h.client.save(...args);
        });
        const submit = jest.fn((...args) => h.client.submit(...args));
        const ui = await resumeUi(h, { client: { ...h.client, save, submit } });
        try {
            metadata().questions.forEach((_question, index) => { if (index > 2) choose(ui, index, 'no'); });
            control(ui, 'Review and submit').click(); control(ui, 'Save and submit assessment').click(); confirmSubmit(ui);
            await until(() => save.mock.calls.length === 1 && !ui.root.textContent.includes('Saving your answers'));
            expect(submit).not.toHaveBeenCalled(); expect(ui.root.querySelector('.ncsc-review')).not.toBeNull();
            expect(byId(ui, 'ncsc-review-counts').textContent).toContain('11 answers are not saved yet');
            if (kind === 'ambiguous') {
                expect(control(ui, 'Save and submit assessment').disabled).toBe(true);
                expect(await ui.controller.requestLeave()).toBe(false);
                control(ui, 'Try the save again').click();
                await until(() => ui.root.textContent.includes('The operation is confirmed'));
                expect(save.mock.calls[1][0]).toEqual(save.mock.calls[0][0]);
            } else {
                expect(control(ui, 'Try the save again')).toBeUndefined();
                expect(control(ui, 'Save and submit assessment').disabled).toBe(false);
            }
            expect(submit).not.toHaveBeenCalled();
        } finally { ui.controller.destroy(); }
    });

    test('a conflicting save from another session surfaces conflict review and never submits', async () => {
        const h = await sparseDraft(), submit = jest.fn((...args) => h.client.submit(...args));
        const ui = await resumeUi(h, { client: { ...h.client, submit } });
        try {
            metadata().questions.forEach((_question, index) => choose(ui, index, 'unknown'));
            await h.execute(saveCommand('assessment-a', 1, 'other-session', [{ itemId: metadata().questions[0].id, optionId: 'no', rationale: null }]));
            control(ui, 'Review and submit').click(); control(ui, 'Save and submit assessment').click(); confirmSubmit(ui);
            await until(() => control(ui, 'Use saved answers'));
            expect(submit).not.toHaveBeenCalled(); expect(h.records.filter(row => row.action === 'submit')).toHaveLength(0);
            expect(control(ui, 'Save and submit assessment').disabled).toBe(true);
        } finally { ui.controller.destroy(); }
    });

    test('access revoked during confirmation shows the denied view without submitting or retaining review content', async () => {
        const h = await sparseDraft(), ui = await resumeUi(h);
        try {
            metadata().questions.forEach((_question, index) => choose(ui, index, 'unknown'));
            control(ui, 'Review and submit').click(); h.deny();
            control(ui, 'Save and submit assessment').click(); confirmSubmit(ui);
            await until(() => ui.root.textContent.includes('This assessment is not available.'));
            expect(ui.root.querySelector('.ncsc-review')).toBeNull();
            expect(ui.root.textContent).not.toContain('Synthetic office and cloud services.');
            expect(h.records.filter(row => ['save', 'submit'].includes(row.action)).length).toBe(1);
        } finally { ui.controller.destroy(); }
    });

    test('switching organisation replaces the review and leaves old controls inert', async () => {
        const h = await sparseDraft(), ui = await resumeUi(h);
        choose(ui, 4, 'yes'); control(ui, 'Review and submit').click();
        const oldConfirm = control(ui, 'Save and submit assessment'), oldEdit = control(ui, 'Edit question 1');
        const other = await backend({ organisationId: 'other-organisation', tenantId: 'synthetic-review-other' });
        const replacement = mountUi(other, { dom: ui });
        try {
            await until(() => replacement.root.textContent.includes('No saved assessments yet.'));
            oldConfirm.click(); oldEdit.click(); await pause();
            expect(replacement.root.querySelector('.ncsc-review')).toBeNull();
            expect(replacement.root.textContent).not.toContain('Synthetic office and cloud services.');
            expect(posts(h)).toHaveLength(0); expect(posts(other)).toHaveLength(0);
        } finally { replacement.controller.destroy(); }
    });

    test('leaving review with unsaved answers uses the managed leave decision; staying keeps the review', async () => {
        const h = await sparseDraft(), ui = await resumeUi(h);
        try {
            choose(ui, 4, 'yes'); control(ui, 'Review and submit').click();
            control(ui, 'Back to assessments').click(); expect(ui.document.modal).toBeDefined();
            control(ui, 'Stay here').click();
            expect(ui.root.querySelector('.ncsc-review')).not.toBeNull(); expect(posts(h)).toHaveLength(0);
            control(ui, 'Back to assessments').click(); control(ui, 'Discard unsent changes').click();
            await until(() => savedActions(ui).length === 1); expect(posts(h)).toHaveLength(0);
            savedActions(ui)[0].click(); await until(() => byId(ui, 'ncsc-question-text'));
            expect(ui.root.querySelector('.ncsc-review')).toBeNull(); expect(control(ui, 'Return to review')).toBeUndefined();
        } finally { ui.controller.destroy(); }
    });

    test('read-only presentation offers no review or submission control', async () => {
        const h = await sparseDraft(), ui = await resumeUi(h, { presentationMode: 'read-only' });
        try {
            expect(control(ui, 'Review and submit')).toBeUndefined(); expect(control(ui, 'Save and submit assessment')).toBeUndefined();
            expect(ui.root.querySelector('.ncsc-status').hidden).toBe(false);
            expect(ui.root.querySelector('.ncsc-status').getAttribute('aria-live')).toBe('polite');
            expect(byId(ui, 'ncsc-save-status')).toBeUndefined();
        } finally { ui.controller.destroy(); }
    });
});


describe('reconciled persona journey', () => {
    test('a successful save restores its button and a detached second click cannot leave the assessment', async () => {
        const h = await backend(), gate = deferred();
        const ui = await createInUi(h, { client: { ...h.client, save: async (...args) => { await gate.promise; return h.client.save(...args); } } });
        try {
            choose(ui, 0, 'partial');
            const save = control(ui, 'Save progress'); save.focus(); save.click(); save.click();
            expect(save.disabled).toBe(true);
            gate.resolve(); await until(() => control(ui, 'Save progress') && !control(ui, 'Save progress').disabled);
            expect(ui.document.activeElement).toBe(control(ui, 'Save progress'));
            save.click();
            expect(byId(ui, 'ncsc-question-text')).toBeDefined();
            expect(h.records.filter(record => record.action === 'save')).toHaveLength(1);
        } finally { gate.resolve(); ui.controller.destroy(); }
    });

    test('submitted gaps and a copyable provider summary remain available when score results fail', async () => {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand('assessment-a', 0, 'all-partial', allResponses('partial'))); await h.execute(submitCommand());
        const result = clone(await h.client.read('assessment-a')); result.assessment.submission.evaluation = null;
        const read = jest.fn(async () => result), ui = await resumeUi(h, { client: { ...h.client, read } });
        try {
            expect(ui.root.querySelector('.ncsc-next-steps').querySelectorAll('li')).toHaveLength(14);
            expect(ui.root.querySelector('.ncsc-verdict').textContent).toBe('You have 14 gaps to fix and 0 answers to check.');
            const followUps = ui.root.querySelector('.ncsc-next-steps');
            // A plain section, not a drop-down; with no top gaps shown it lists every follow-up.
            expect(followUps.tagName.toLowerCase()).toBe('section');
            expect(followUps.querySelector('summary')).toBeNull();
            expect(followUps.querySelector('h3').textContent).toBe('Suggested follow-ups');
            const sections = Array.from(ui.root.querySelector('.ncsc-results').children);
            expect(sections[1]).toBe(ui.root.querySelector('.ncsc-verdict'));
            expect([...followUps.querySelectorAll('li')].filter(item => !item.hidden)).toHaveLength(3);
            const more = control(ui, 'Show all 14 follow-ups'); more.focus(); more.click();
            // The button disappears, so focus moves to the first follow-up it revealed.
            expect(control(ui, 'Show all 14 follow-ups')).toBeUndefined();
            expect([...followUps.querySelectorAll('li')].filter(item => !item.hidden)).toHaveLength(14);
            expect(ui.document.activeElement).toBe(followUps.querySelectorAll('li')[3]);
            expect(byId(ui, 'ncsc-provider-summary').value).toContain('Partial');
            const before = h.records.length; control(ui, 'Retry loading results').click(); await until(() => read.mock.calls.length === 2);
            expect(h.records).toHaveLength(before);
            expect(byId(ui, 'ncsc-provider-summary').readOnly).toBe(true);
        } finally { ui.controller.destroy(); }
    });

    test('#1551: opened from the first-use action with nothing saved, the check starts at question 1 for the whole organisation', async () => {
        const h = await backend(), ui = mountUi(h, { startNew: true });
        try {
            await until(() => control(ui, 'Save progress'));
            expect(byId(ui, 'ncsc-scope-headcount')).toBeUndefined();
            expect(ui.document.activeElement).toBe(byId(ui, 'ncsc-question-text'));
            expect(byId(ui, 'ncsc-question-text').textContent).toBe(metadata().questions[0].smallBusiness.question);
            expect(h.records).toHaveLength(1);
            expect(h.records[0].payload.scopePopulation.description).toBe('Whole organisation: all our people, devices, places and online services.');
        } finally { ui.controller.destroy(); }
    });

    test('#1551: Start opens question 1 straight away, and Change scope still opens the scope step', async () => {
        const h = await backend(), ui = mountUi(h);
        try {
            await until(() => control(ui, 'Change scope'));
            control(ui, 'Change scope').click();
            expect(ui.document.activeElement).toBe(byId(ui, 'ncsc-scope-headcount'));
            expect(ui.root.textContent).toContain('It is a snapshot of your IT. You can change it at any time, like your answers.');
            control(ui, 'Back to assessments').click(); await until(() => control(ui, 'Start an assessment'));
            expect(byId(ui, 'ncsc-scope')).toBeUndefined(); expect(h.records).toHaveLength(0);
            control(ui, 'Start an assessment').click();
            await until(() => control(ui, 'Save progress'));
            expect(ui.document.activeElement).toBe(byId(ui, 'ncsc-question-text'));
            expect(h.records).toHaveLength(1);
            expect(h.records[0].payload.scopePopulation.description).toMatch(/^Whole organisation/);
            expect(byId(ui, 'ncsc-scope-panel').textContent).toContain('Whole organisation');
        } finally { ui.controller.destroy(); }
    });

    test('the scope step links its note to the box, builds the statement from choices and creates with Ctrl+Enter or Cmd+Enter', async () => {
        const keydown = (element, init) => { for (const handler of element.events.keydown || []) handler({ preventDefault() {}, ...init }); };
        for (const modifier of ['ctrlKey', 'metaKey']) {
            const h = await backend(), ui = mountUi(h);
            try {
                await until(() => control(ui, 'Change scope')); control(ui, 'Change scope').click();
                const scope = byId(ui, 'ncsc-scope');
                const described = scope.getAttribute('aria-describedby').split(' ');
                expect(described).toEqual(['ncsc-scope-note', 'ncsc-scope-help']);
                expect(byId(ui, 'ncsc-scope-note').textContent).toBe('It is a snapshot of your IT. You can change it at any time, like your answers.');
                expect(byId(ui, 'ncsc-scope-help').textContent).toContain('Ctrl+Enter');
                expect(byId(ui, 'ncsc-scope-meter').textContent).toBe('0 of 5 sections chosen');
                keydown(scope, { key: 'Enter' }); expect(h.records).toHaveLength(0);
                const headcount = byId(ui, 'ncsc-scope-headcount'); headcount.value = '6 to 20 people'; event(headcount, 'change');
                control(ui, 'Office staff').click(); control(ui, 'Laptops').click(); control(ui, 'Company phones').click();
                const sites = byId(ui, 'ncsc-scope-sites'); sites.value = 'Two sites'; event(sites, 'change');
                const home = byId(ui, 'ncsc-scope-home'); home.checked = true; event(home, 'change');
                control(ui, 'Microsoft 365').click(); control(ui, 'Xero').click(); enter(byId(ui, 'ncsc-scope-other'), 'Payroll app');
                control(ui, 'Staff personal phones').click();
                expect(control(ui, 'Laptops').getAttribute('aria-pressed')).toBe('true');
                expect(scope.value).toBe(['People: 6 to 20 people, office staff.', 'Devices: laptops and company phones.',
                    'Places: two sites, plus people working from home.', 'Online services: Microsoft 365, Xero and Payroll app.',
                    'Not included: staff personal phones.'].join('\n'));
                expect(byId(ui, 'ncsc-scope-meter').textContent).toBe('Scope ready');
                keydown(scope, { key: 'Enter', [modifier]: true });
                await until(() => control(ui, 'Save progress'));
                expect(h.records).toHaveLength(1);
                expect(h.records[0].payload.scopePopulation.description).toBe(scope.value);
            } finally { ui.controller.destroy(); }
        }
    });

    test('choices never overwrite a hand-edited scope statement without explicit replacement', async () => {
        const h = await backend(), ui = mountUi(h);
        try {
            await until(() => control(ui, 'Change scope')); control(ui, 'Change scope').click();
            control(ui, 'Laptops').click();
            expect(byId(ui, 'ncsc-scope').value).toBe('Devices: laptops.');
            enter(byId(ui, 'ncsc-scope'), 'Synthetic own line.');
            control(ui, 'Tablets').click();
            expect(byId(ui, 'ncsc-scope').value).toBe('Synthetic own line.');
            expect(byId(ui, 'ncsc-scope-update').hidden).toBe(false);
            control(ui, 'Update from my choices').click();
            expect(byId(ui, 'ncsc-scope').value).toBe('Synthetic own line.');
            control(ui, 'Keep my text').click();
            expect(byId(ui, 'ncsc-scope').value).toBe('Synthetic own line.');
            control(ui, 'Update from my choices').click();
            control(ui, 'Replace with my choices').click();
            expect(byId(ui, 'ncsc-scope').value).toBe('Devices: laptops and tablets.');
            expect(h.records).toHaveLength(0);
        } finally { ui.controller.destroy(); }
    });

    test('with saved assessments, the first-use intent still shows the list', async () => {
        const h = await backend(); await h.execute(createCommand());
        const ui = mountUi(h, { startNew: true });
        try {
            await until(() => savedActions(ui).length > 0);
            expect(byId(ui, 'ncsc-scope')).toBeUndefined();
        } finally { ui.controller.destroy(); }
    });

    test('the provider summary copies with one press and falls back to selecting the text', async () => {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand('assessment-a', 0, 'all-partial', allResponses('partial'))); await h.execute(submitCommand());
        const writeText = jest.fn(async () => undefined), dom = interactiveDom(); dom.window.navigator = { clipboard: { writeText } };
        const ui = await resumeUi(h, { dom });
        try {
            control(ui, 'Copy summary').click(); await until(() => ui.root.textContent.includes('Summary copied.'));
            expect(writeText).toHaveBeenCalledWith(byId(ui, 'ncsc-provider-summary').value);
            writeText.mockRejectedValueOnce(new Error('denied'));
            control(ui, 'Copy summary').click(); await until(() => ui.root.textContent.includes('Summary selected.'));
            expect(ui.document.activeElement).toBe(byId(ui, 'ncsc-provider-summary'));
        } finally { ui.controller.destroy(); }
    });
});

describe('insurer and customer questionnaire answers', () => {
    const { questionnaireAnswers } = require('../api/shared/protectedAssets/ncscQuestionnaire');
    const sample = option => ({ status: 'submitted', profileRef: clone(metadata().profileRef),
        scopePopulation: { description: 'Synthetic office and cloud services' }, responses: allResponses(option) });
    const unanswered = Array(9).fill('Not answered');
    test.each([
        ['yes', ['Yes', 'Not answered', 'Yes', 'Not answered', 'Not answered', 'Yes', 'Yes', 'Yes', 'Yes']],
        ['partial', ['Not answered', 'Not answered', 'Not answered', 'Not answered', 'Not answered', 'Not answered', 'Partly', 'Partly', 'Not answered']],
        ['no', ['No', 'Not answered', 'No', 'Not answered', 'Not answered', 'No', 'No', 'No', 'No']],
        ['unknown', unanswered], ['not_applicable', unanswered], ['unrecognised', unanswered]
    ])('%s maps only supported details, without changing the inputs', (option, expected) => {
        const assessment = sample(option), before = clone(assessment), display = metadata();
        const report = questionnaireAnswers(assessment, display);
        expect(report.items.map(item => item.answer)).toEqual(expected);
        expect(new Set(report.items.map(item => item.id)).size).toBe(9);
        const blocks = report.text.split('\n\n').slice(2, -1);
        expect(blocks).toHaveLength(expected.length);
        report.items.forEach((item, index) => {
            expect(item.question).toMatch(/\?$/); expect(item.action).toMatch(item.answer === 'Yes' ? /^What good looks like: / : /^Do this first: /);
            const lines = [item.question, 'Suggested answer: ' + item.answer, item.basis, item.action];
            if (item.answer === 'Yes') expect(item.evidence).toBe('');
            else {
                expect(item.evidence).toMatch(/^What to keep as proof: [^\n]+\.$/);
                lines.push(item.evidence);
            }
            expect(blocks[index]).toBe(lines.join('\n'));
        });
        expect(report.text.endsWith(report.footer)).toBe(true);
        expect(report.footer).toBe('Self-assessment, not certification. Check these answers before you submit.');
        expect(assessment).toEqual(before); expect(display).toEqual(metadata());
    });
    test('each unanswered item points to evidence for its own control', () => {
        const { items } = questionnaireAnswers(sample('unknown'), metadata());
        const byId = Object.fromEntries(items.map(item => [item.id, item.evidence]));
        expect(byId).toEqual({
            mfa: expect.stringContaining('MFA coverage report'),
            'backup-storage': expect.stringContaining('offline or locked'),
            'restore-tests': expect.stringContaining('restore test record'),
            'patch-speed': expect.stringContaining('installation dates'),
            endpoint: expect.stringContaining('device list'),
            training: expect.stringContaining('completion records'),
            'incident-plan': expect.stringContaining('current response plan'),
            'admin-rights': expect.stringContaining('access review'),
            'payment-checks': expect.stringContaining('payment-change record')
        });
    });
    test('missing, ambiguous, draft and unsupported-profile inputs do not imply assurance', () => {
        const assessment = sample('yes'); assessment.responses = [];
        expect(questionnaireAnswers(assessment, metadata()).items.map(item => item.answer)).toEqual(unanswered);
        assessment.responses = [...allResponses('yes'), ...allResponses('no')];
        expect(questionnaireAnswers(assessment, metadata()).items.map(item => item.answer)).toEqual(unanswered);
        assessment.responses = allResponses('yes'); assessment.status = 'in-progress';
        expect(questionnaireAnswers(assessment, metadata()).items.map(item => item.answer)).toEqual(unanswered);
        assessment.status = 'submitted'; assessment.profileRef.catalogueSha256 = 'a'.repeat(64);
        const future = clone(metadata()); future.profileRef = assessment.profileRef;
        expect(questionnaireAnswers(assessment, metadata()).items.map(item => item.answer)).toEqual(unanswered);
        expect(questionnaireAnswers(assessment, future).items.map(item => item.answer)).toEqual(unanswered);
        const claimed = sample('unknown'); claimed.responses.forEach(item => { item.rationale = { text: 'Yes: offline backups, patches in 24 hours, EDR everywhere.' }; });
        expect(questionnaireAnswers(claimed, metadata()).items.map(item => item.answer)).toEqual(unanswered);
    });
    test('submitted results copy and print the same read-only answers, including clipboard fallback, without writes', async () => {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand('assessment-a', 0, 'all-partial', allResponses('partial'))); await h.execute(submitCommand());
        const dom = interactiveDom(), writeText = jest.fn(async () => undefined); dom.window.navigator = { clipboard: { writeText } }; dom.window.print = jest.fn();
        const ui = await resumeUi(h, { dom });
        try {
            const before = h.calls.length, input = byId(ui, 'ncsc-questionnaire-answer-text');
            // Only the 12 insurer questions this check asks are listed; none says "did not ask".
            expect(ui.root.querySelector('.ncsc-questionnaire-answers').querySelectorAll('li')).toHaveLength(12);
            expect(input.readOnly).toBe(true);
            expect(input.hidden).toBe(true);
            expect(input.value).toContain('?\nPartly, on the broader question. Check which part is missing.');
            expect(input.value).not.toMatch(/did not ask|broader check|which parts are missing/);
            // The CSV holds the same rows and answers as the on-screen list.
            const csv = decodeURIComponent(ui.root.querySelector('.ncsc-questionnaire-answers').querySelectorAll('a')
                .find(link => link.getAttribute('download') === 'questionnaire-answers.csv').getAttribute('href').split(',').slice(1).join(','));
            expect(csv.split('\r\n')).toHaveLength(13);
            expect(csv).toContain('"Partly, on the broader question. Check which part is missing."'); expect(csv).not.toMatch(/did not ask|broader check/);
            expect(input.value).not.toContain('View suggested improvement');
            control(ui, 'Copy all').click(); await until(() => ui.root.textContent.includes('Summary copied.'));
            expect(writeText).toHaveBeenCalledWith(input.value);
            writeText.mockRejectedValueOnce(new Error('denied'));
            control(ui, 'Copy all').click(); await until(() => ui.root.textContent.includes('Summary selected.'));
            expect(ui.document.activeElement).toBe(input);
            dom.window.navigator = {}; control(ui, 'Copy all').click(); expect(ui.document.activeElement).toBe(input);
            // #662: only the answers go to paper; everything else is hidden for print, then restored.
            const answers = ui.root.querySelector('.ncsc-questionnaire-answers');
            dom.window.print.mockImplementationOnce(() => {
                expect(answers.classList.contains('picture-print-only')).toBe(true);
                expect(ui.root.querySelectorAll('.picture-print-hide').length).toBeGreaterThan(0);
                expect(answers.querySelectorAll('.picture-print-hide')).toHaveLength(0);
            });
            control(ui, 'Print answers').click(); expect(dom.window.print).toHaveBeenCalledTimes(1);
            // Printing opens the closed drop-down that holds the answers.
            expect(answers.closest('details').open).toBe(true);
            expect(answers.classList.contains('picture-print-only')).toBe(false);
            expect(ui.root.querySelectorAll('.picture-print-hide')).toHaveLength(0);
            expect(h.calls).toHaveLength(before);
        } finally { ui.controller.destroy(); }
    });
    test.each(['details_required', 'unavailable'])('the trusted export gate leaves suggestions readable while %s and unlocks only after a ready read', async initial => {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand()); await h.execute(submitCommand());
        const dom = interactiveDom(); let status = initial;
        const port = { isCurrent: () => true, read: jest.fn(async () => {
            if (status === 'unavailable') throw new Error('Synthetic read failure');
            return { status };
        }), save: jest.fn() };
        const ui = await resumeUi(h, { dom, questionnaireExportGate: content =>
            require('../api/shared/protectedAssets/dashboardShell').detailsGate(dom.document, port, content, 'questionnaire') });
        try {
            const section = ui.root.querySelector('.ncsc-questionnaire-answers');
            await until(() => control(ui, initial === 'unavailable' ? 'Retry' : 'Add your details'));
            expect(section.querySelectorAll('li')).toHaveLength(12);
            expect(section.getAttribute('data-export-ready')).toBe('false');
            expect(byId(ui, 'ncsc-questionnaire-answer-text')).toBeFalsy();
            expect(section.querySelectorAll('a').some(link => link.getAttribute('download'))).toBe(false);
            expect(control(ui, 'Copy all')).toBeFalsy(); expect(control(ui, 'Print answers')).toBeFalsy();
            status = 'ready'; control(ui, initial === 'unavailable' ? 'Retry' : 'Add your details').click();
            await until(() => control(ui, 'Copy all'));
            expect(section.getAttribute('data-export-ready')).toBe('true');
            expect(section.querySelectorAll('a').some(link => link.getAttribute('download') === 'questionnaire-answers.csv')).toBe(true);
            expect(port.read.mock.calls.length).toBeGreaterThanOrEqual(2); expect(port.save).not.toHaveBeenCalled();
        } finally { ui.controller.destroy(); }
    });
});

describe('campaign Results next steps', () => {
    const renderer = require('../api/shared/protectedAssets/ncscQuestionnaire');
    const cases = [
        // #1551: every campaign leads with the top gaps and one offer; the scam payment step follows them.
        ['insurance', ['picture-ranked-gaps', 'picture-next-steps-help', 'dashboard-group-links']],
        ['supplier', ['picture-ranked-gaps', 'picture-next-steps-help', 'dashboard-group-links']],
        ['board', ['picture-ranked-gaps', 'picture-next-steps-help', 'dashboard-group-links']],
        ['scam', ['picture-ranked-gaps', 'picture-next-steps-help', 'ncsc-payment-next-step', 'dashboard-group-links']],
        ['', ['picture-ranked-gaps', 'picture-next-steps-help', 'dashboard-group-links']],
        ['unrecognised', ['picture-ranked-gaps', 'picture-next-steps-help', 'dashboard-group-links']]
    ];
    // Everything else is folded, closed, in this order (#1551).
    const folds = [['Score by NCSC function', '.ncsc-function-bars'], ['Follow-ups', '.ncsc-next-steps'], ['Board summary', '.ncsc-board-next-step'],
        ['Insurer answers', '.ncsc-questionnaire-answers'], ['How the score works', null], ['Every answer', '.ncsc-result-domain']];
    const campaignDom = campaign => {
        const dom = interactiveDom();
        dom.window.sessionStorage = { getItem: jest.fn(() => campaign ? 'meta/paid/' + campaign : null),
            setItem: jest.fn(), removeItem: jest.fn() };
        dom.window.navigator = { clipboard: { writeText: jest.fn(async () => {}) } };
        dom.window.print = jest.fn(); dom.window.AbortController = AbortController;
        dom.window.fetch = jest.fn(async () => reply({ available: true }));
        return dom;
    };
    test('secondary results start closed and the answer report opens from its jump link', async () => {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand()); await h.execute(submitCommand());
        const dom = campaignDom('');
        const ui = await resumeUi(h, { dom });
        try {
            const disclosures = ui.root.querySelectorAll('.ncsc-results-fold');
            expect(disclosures.map(detail => detail.querySelector('summary').textContent)).toEqual(folds.map(fold => fold[0]));
            expect(disclosures.every(detail => !detail.open)).toBe(true);
            expect(control(ui, 'Insurer answers')).toBeFalsy();
            disclosures[3].open = true;
            expect(byId(ui, 'ncsc-questionnaire-answer-text').rows).toBe(12);
        } finally { ui.controller.destroy(); }
    });
    test('a ready Board Reports route opens separately from the gated assessment exports', async () => {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand()); await h.execute(submitCommand());
        const dom = campaignDom('');
        dom.root.dataset.boardReportsRoute = 'board-reports';
        const gated = () => dom.document.createElement('div');
        const ui = await resumeUi(h, { dom, boardExportGate: gated, questionnaireExportGate: gated });
        try {
            const reports = ui.root.querySelector('[aria-label="Result reports"]');
            expect(reports.children.map(node => node.textContent)).toEqual(['Board summary']);
            const link = reports.querySelector('a');
            expect(link.textContent).toBe('Board summary');
            expect(link.href).toBe('#board-reports');
            // The board document lives in Board Reports, so Results has no second "Board summary" drop-down.
            expect(ui.root.querySelectorAll('summary').map(node => node.textContent)).not.toContain('Board summary');
            expect(control(ui, 'Copy board summary')).toBeFalsy();
            expect(control(ui, 'Copy all')).toBeFalsy();
        } finally { ui.controller.destroy(); }
    });
    test.each(cases)('%s changes DOM order only and retains existing actions and scores', async (campaign, order) => {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand()); await h.execute(submitCommand());
        const before = clone([...h.versions.values()]), dom = campaignDom(campaign), ui = await resumeUi(h, { dom });
        try {
            const panel = ui.root.querySelector('.ncsc-results');
            // The score card leads, then the report links; the follow-up summary sits inside the follow-ups.
            const columns = panel.querySelector('.ncsc-result-columns');
            expect(columns.children.map(child => child.className)).toEqual(['ncsc-scorecard check-headline', 'ncsc-result-detail']);
            const detail = columns.children[1], children = detail.children.filter(node => node.className !== 'ncsc-verdict');
            expect(children.slice(0, order.length).map(node => node.className)).toEqual(order);
            const folded = children.slice(order.length);
            expect(folded.map(node => node.tagName.toLowerCase())).toEqual(folds.map(() => 'details'));
            expect(folded.map(node => node.querySelector('summary').textContent)).toEqual(folds.map(fold => fold[0]));
            expect(folded.every(node => !node.open && node.className.includes('ncsc-results-fold'))).toBe(true);
            folds.forEach(([, selector], index) => { if (selector) expect(folded[index].querySelector(selector)).toBeTruthy(); });
            // Three gaps lead; the score card no longer carries the function bars.
            expect(detail.querySelector('.picture-ranked-gaps').querySelectorAll('.picture-top-gap').length).toBeLessThanOrEqual(3);
            expect(columns.children[0].querySelector('.ncsc-function-bars')).toBeNull();
            expect(panel.querySelector('.ncsc-next-steps').querySelector('.ncsc-followup-summary')).toBeTruthy();
            expect(control(ui, 'Copy summary')).toBeTruthy(); expect(control(ui, 'Print these results')).toBeTruthy();
            expect(control(ui, 'Copy all')).toBeTruthy(); expect(control(ui, 'Print answers')).toBeTruthy();
            // Usability review 12 Dec (#1594 item 4): one control per output; the drop-downs hold them.
            const reports = panel.querySelector('[aria-label="Result reports"]');
            expect(reports.children).toHaveLength(0); expect(reports.hidden).toBe(true);
            expect(panel.querySelectorAll('summary').filter(node => node.textContent === 'Insurer answers')).toHaveLength(1);
            expect(byId(ui, 'ncsc-board-summary').parentElement.hidden).toBe(true);
            expect(h.calls.every(call => call.init.method === 'GET')).toBe(true);
            expect([...h.versions.values()]).toEqual(before);
            expect(dom.window.sessionStorage.getItem).toHaveBeenCalledWith('nofries-enquiry-campaign');
            expect(dom.window.sessionStorage.setItem).not.toHaveBeenCalled(); expect(dom.window.sessionStorage.removeItem).not.toHaveBeenCalled();
            // #441 G04: every campaign, and none, offers the board summary on Results.
            {
                control(ui, 'Copy board summary').click();
                expect(withoutTopGaps(dom.window.navigator.clipboard.writeText.mock.calls.at(-1)[0])).toBe(renderer.boardSummary(projectNcscDetail(before[0]), metadata()).text);
                control(ui, 'Print board summary').click(); expect(dom.window.print).toHaveBeenCalledTimes(1);
            }
            await until(() => panel.querySelector('.picture-next-steps-help').querySelector('a')?.href === '/contact.html?service=managed_it');
            const offers = panel.querySelectorAll('a').filter(link => link.textContent === 'Fix these with us');
            expect(offers).toHaveLength(1);
            expect(panel.querySelector('.picture-next-steps-help').textContent).toContain('NZ$39 + GST per user / month');
            expect(panel.querySelector('.picture-next-steps-help').querySelector('a').href).toBe('/contact.html?service=managed_it');
            expect(dom.window.fetch).toHaveBeenCalledWith('/api/enquiry', expect.objectContaining({ method: 'GET' }));
            expect(dom.window.fetch).toHaveBeenCalledTimes(1);
        } finally { ui.controller.destroy(); }
    });
    test.each(['', 'board'])('#1551: each top gap and the board summary carry one short fix link, screen only (%s)', async campaign => {
        const h = await backend(); await h.execute(createCommand());
        await h.execute(saveCommand(undefined, undefined, undefined, allResponses('no'))); await h.execute(submitCommand());
        const dom = campaignDom(campaign), ui = await resumeUi(h, { dom });
        try {
            const panel = ui.root.querySelector('.ncsc-results');
            const gapCards = panel.querySelector('.picture-ranked-gaps').querySelectorAll('.picture-top-gap');
            expect(gapCards.length).toBeGreaterThan(0);
            for (const gapCard of gapCards) {
                const fix = gapCard.querySelectorAll('.picture-gap-fix');
                expect(fix).toHaveLength(1);
                const link = fix[0].querySelector('a');
                expect(link.textContent).toBe('Want us to fix this?');
                expect(link.href).toBe('/contact.html?service=managed_it');
                expect(link.getAttribute('aria-label')).toBe('Want us to fix this? ' + gapCard.querySelector('h4').textContent);
            }
            // Still one offer block, not a button on every gap (#657).
            expect(panel.querySelectorAll('a').filter(link => link.textContent === 'Fix these with us')).toHaveLength(1);
            const boardFix = panel.querySelector('.ncsc-board-next-step').querySelectorAll('.picture-gap-fix');
            expect(boardFix).toHaveLength(1);
            expect(boardFix[0].querySelector('a').textContent).toBe('Want us to fix these?');
            expect(boardFix[0].querySelector('a').href).toBe('/contact.html?service=managed_it');
            // Copied text and the printed paper are unchanged.
            const paper = panel.querySelector('.board-paper');
            expect(paper.textContent).not.toContain('Want us to fix');
            expect(paper.querySelectorAll('a')).toEqual([]);
            control(ui, 'Copy board summary').click();
            const copied = dom.window.navigator.clipboard.writeText.mock.calls.at(-1)[0];
            expect(copied).toBe(byId(ui, 'ncsc-board-summary').value);
            expect(copied).not.toContain('Want us to fix');
            // Printing hides the link with the rest of the page around the paper.
            let hiddenInPrint = null;
            dom.window.print.mockImplementationOnce(() => { hiddenInPrint = boardFix[0].classList.contains('picture-print-hide'); });
            control(ui, 'Print board summary').click();
            expect(hiddenInPrint).toBe(true);
        } finally { ui.controller.destroy(); }
    });
    test('#1551: a details gate on the board summary does not hide its fix link', async () => {
        const h = await backend(); await h.execute(createCommand());
        await h.execute(saveCommand(undefined, undefined, undefined, allResponses('no'))); await h.execute(submitCommand());
        const dom = campaignDom(''), gated = () => dom.document.createElement('div');
        const ui = await resumeUi(h, { dom, boardExportGate: gated });
        try {
            expect(control(ui, 'Copy board summary')).toBeFalsy();
            const boardFix = ui.root.querySelector('.ncsc-board-next-step').querySelectorAll('.picture-gap-fix');
            expect(boardFix).toHaveLength(1);
        } finally { ui.controller.destroy(); }
    });
    test.each(['', 'scam', 'insurance'])('consultant result keeps the report and has no sales link or enquiry probe (%s)', async campaign => {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand()); await h.execute(submitCommand());
        const dom = campaignDom(campaign); dom.document.body = { dataset: { dashboardAccountType: 'consultant' } };
        const ui = await resumeUi(h, { dom });
        try {
            const panel = ui.root.querySelector('.ncsc-results');
            expect(panel.querySelector('.picture-ranked-gaps')).toBeTruthy();
            expect(control(ui, 'Copy board summary')).toBeTruthy();
            expect(panel.querySelector('.picture-next-steps-help')).toBeFalsy();
            expect(panel.querySelectorAll('a').some(a => /service=managed_it|mailto:hello@/.test(a.href))).toBe(false);
            expect(dom.window.fetch).not.toHaveBeenCalled();
            // #661: no No Fries help line anywhere in the consultant's client report or its copied summary.
            expect(panel.textContent).not.toMatch(/No Fries can|with No Fries|Talk to No Fries/);
            expect(ui.root.querySelectorAll('textarea').map(area => area.value).join('\n')).not.toMatch(/No Fries can|with No Fries|Talk to No Fries/);
        } finally { ui.controller.destroy(); }
    });
    test('supplier Results links to the first existing evidence suggestion', async () => {
        // An all-Yes check has nothing to verify, so one saved No gives the first answer to check.
        const responses = allResponses().map(row => row.itemId === 'NF-NCSC-MCSS-DR-01-Q1' ? { ...row, optionId: 'no' } : row);
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand('assessment-a', 0, 'one-no', responses)); await h.execute(submitCommand());
        const ui = await resumeUi(h, { dom: campaignDom('supplier') });
        try {
            control(ui, 'Jump to the first answer to verify').click();
            const target = byId(ui, 'ncsc-supplier-first-evidence');
            const first = require('../api/shared/reporting/questionnaireAnswerPack').buildQuestionnaireAnswerPack(projectNcscDetail([...h.versions.values()][0])).items.find(item => item.followUp);
            expect(target.textContent).toBe(first.question);
            expect(target.parentElement.textContent).toContain(first.followUp);
            expect(target.tabIndex).toBe(-1);
            expect(ui.document.activeElement).toBe(target);
        } finally { ui.controller.destroy(); }
    });
    test.each(['yes', 'partial', 'unknown', 'not_applicable', 'no'])('scam guidance makes a gap claim only for a supported saved No (%s)', async option => {
        const h = await backend(); await h.execute(createCommand());
        await h.execute(saveCommand('assessment-a', 0, 'answers', allResponses(option))); await h.execute(submitCommand());
        const ui = await resumeUi(h, { dom: campaignDom('scam') });
        try {
            const step = ui.root.querySelector('.ncsc-payment-next-step');
            const checks = Array.from(step.querySelector('ol').children).map(item => item.textContent);
            expect(checks).toEqual([
                expect.stringMatching(/^Pause the payment/),
                expect.stringContaining('Call a number already in your records'),
                expect.stringMatching(/^Record who confirmed/)
            ]);
            expect(step.querySelector('h3').textContent).toBe(option === 'no' ? 'Payment-check gap and next step' : 'Check payment changes safely');
        } finally { ui.controller.destroy(); }
    });
    test.each(['no', 'yes'])('board Results links to reported gaps only when present (%s)', async answer => {
        const h = await backend(); await h.execute(createCommand());
        await h.execute(saveCommand('assessment-a', 0, 'answers', allResponses(answer))); await h.execute(submitCommand());
        const ui = await resumeUi(h, { dom: campaignDom('board') });
        try {
            const action = control(ui, 'Go to your top gaps');
            expect(Boolean(action)).toBe(answer === 'no');
            if (action) {
                action.click();
                expect(ui.document.activeElement).toBe(byId(ui, 'ncsc-results-top-gaps'));
            }
            const boardText = byId(ui, 'ncsc-board-summary').value;
            // #1529: with reported gaps the copy ends on the same first-gap next step as the paper.
            expect(withoutTopGaps(boardText)).toBe(withoutTopGaps(renderer.boardSummary(projectNcscDetail([...h.versions.values()][0]), metadata(),
                answer === 'no' ? [{ title: 'gap', answer: 'No' }] : undefined).text));
            const shown = [...ui.root.querySelectorAll('#ncsc-results-top-gaps ~ * h4, .ncsc-ranked-gaps h4')].map(node => node.textContent);
            expect(boardText.includes('What needs attention first:')).toBe(answer === 'no');
            shown.forEach((title, index) => expect(boardText).toContain((index + 1) + '. ' + title + ' (your answer: '));
        } finally { ui.controller.destroy(); }
    });
    test('reads only canonical stored tags, never URL, helper, localStorage or blocked storage', () => {
        for (const tag of [null, '', 'insurance', '/paid/board', 'meta/paid/BOARD', 'meta/paid/board/extra', 'meta/paid/scam\n', 'a'.repeat(41) + '//scam']) {
            const win = { sessionStorage: { getItem: () => tag } };
            for (const key of ['location', 'localStorage', 'enquiryCampaign']) Object.defineProperty(win, key, { get() { throw new Error('Must not read'); } });
            expect(renderer.resultsCampaign(win)).toBe('');
        }
        expect(renderer.resultsCampaign({ sessionStorage: { getItem() { throw new Error('blocked'); } } })).toBe('');
        expect(renderer.resultsCampaign({ sessionStorage: { getItem: () => 'meta//supplier' } })).toBe('supplier');
    });
    test.each(['insurance', 'supplier', 'board', 'scam'].flatMap(campaign => ['details_required', 'unavailable'].map(initial => [campaign, initial])))('%s retains deferred-details gates while %s', async (campaign, initial) => {
        const h = await backend(); await h.execute(createCommand()); await h.execute(saveCommand()); await h.execute(submitCommand());
        const dom = campaignDom(campaign); let status = initial;
        const port = { read: async () => { if (status === 'unavailable') throw new Error('Synthetic failure'); return { status }; }, isCurrent: () => true };
        const gate = content => require('../api/shared/protectedAssets/dashboardShell').detailsGate(dom.document, port, content);
        const ui = await resumeUi(h, { dom, detailsGate: gate, boardExportGate: gate, questionnaireExportGate: gate });
        try {
            const label = initial === 'unavailable' ? 'Retry' : 'Add your details';
            await until(() => control(ui, label));
            expect(control(ui, 'Copy all')).toBeFalsy(); expect(control(ui, 'Print answers')).toBeFalsy();
            expect(control(ui, 'Copy board summary')).toBeFalsy(); expect(control(ui, 'Print board summary')).toBeFalsy();
            // #657: the offer link opens a public page, so it shows before details are saved.
            expect(ui.root.querySelector('.picture-next-steps-help').querySelector('a')).toBeTruthy();
            status = 'ready'; ui.root.querySelectorAll('button').filter(b => b.textContent === label).forEach(b => b.click());
            await until(() => control(ui, 'Copy all'));
            if (campaign === 'board' || campaign === 'insurance') expect(control(ui, 'Copy board summary')).toBeTruthy();
            if (campaign === 'scam') expect(ui.root.querySelector('.picture-next-steps-help').querySelector('a')).toBeTruthy();
        } finally { ui.controller.destroy(); }
    });
});

describe('plan submission allowance', () => {
    const allowanceNote = ui => byId(ui, 'ncsc-allowance');

    test('the list and the new-assessment step show plain-English usage before work starts', async () => {
        const h = await backend({ allowance: { used: 3, limit: 5 } }), ui = mountUi(h);
        try {
            await until(() => allowanceNote(ui));
            expect(allowanceNote(ui).textContent).toBe('3 of 5 assessment submissions used on your plan.');
            expect(control(ui, 'Start an assessment').disabled).toBeFalsy();
            control(ui, 'Change scope').click();
            expect(allowanceNote(ui).textContent).toBe('3 of 5 assessment submissions used on your plan.');
            expect(control(ui, 'Create assessment').disabled).toBeFalsy();
        } finally { ui.controller.destroy(); }
    });

    test('a used-up allowance disables Start with an explanation and a contact path, and writes nothing', async () => {
        const h = await backend({ allowance: { used: 5, limit: 5 } }); await h.execute(createCommand());
        const ui = mountUi(h);
        try {
            await until(() => savedActions(ui).length > 0);
            const start = control(ui, 'Start an assessment'), note = allowanceNote(ui);
            expect(start.disabled).toBe(true);
            expect(start.getAttribute('aria-describedby')).toBe('ncsc-allowance');
            expect(note.textContent).toMatch(/^5 of 5 assessment submissions used on your plan\. .*you cannot submit another assessment/);
            const link = note.querySelector('a');
            expect(link.href).toBe('/contact.html'); expect(link.textContent).toBe('Contact No Fries about more submissions');
            expect(note.textContent).not.toMatch(/\$|NZD|price|upgrade/i);
            start.click();
            expect(byId(ui, 'ncsc-scope')).toBeUndefined();
            expect(h.calls.filter(row => row.init.method === 'POST')).toHaveLength(0);
        } finally { ui.controller.destroy(); }
    });

    test('the first-use shortcut does not open the new-assessment step when nothing more can be submitted', async () => {
        const h = await backend({ allowance: { used: 1, limit: 1 } }), ui = mountUi(h, { startNew: true });
        try {
            await until(() => allowanceNote(ui));
            expect(byId(ui, 'ncsc-scope')).toBeUndefined();
            expect(allowanceNote(ui).textContent).toMatch(/^1 of 1 assessment submission used on your plan\./);
        } finally { ui.controller.destroy(); }
    });

    test('a plan with no submissions still loads the list, disables Start and explains why in plain words', async () => {
        const h = await backend({ allowance: { used: 0, limit: 0 } }); await h.execute(createCommand());
        const ui = mountUi(h, { startNew: true });
        try {
            await until(() => savedActions(ui).length > 0);
            const start = control(ui, 'Start an assessment'), note = allowanceNote(ui);
            expect(start.disabled).toBe(true);
            expect(start.getAttribute('aria-describedby')).toBe('ncsc-allowance');
            expect(note.textContent).toBe('Your plan does not include assessment submissions. ' +
                'You can still open and read your saved assessments. Contact No Fries about more submissions');
            expect(note.textContent).not.toMatch(/0 of 0/);
            expect(byId(ui, 'ncsc-scope')).toBeUndefined();
            expect(h.calls.filter(row => row.init.method === 'POST')).toHaveLength(0);
        } finally { ui.controller.destroy(); }
    });

    test('a refused submit explains the used allowance, keeps the answers and names a next step', async () => {
        const h = await backend({ allowance: { used: 4, limit: 5 } });
        await h.execute(createCommand()); await h.execute(saveCommand());
        const ui = await resumeUi(h);
        try {
            // Another submission uses the last unit after this page loaded its list.
            await h.execute(createCommand('assessment-b', 'create-b')); await h.execute(saveCommand('assessment-b', 0, 'save-b'));
            await h.execute(submitCommand('assessment-b', 1, 'submit-b'));
            submitUi(ui);
            await until(() => /was not submitted/.test(ui.root.querySelector('.ncsc-status').textContent));
            const message = ui.root.querySelector('.ncsc-status').textContent;
            expect(message).toBe('This assessment was not submitted. All 5 assessment submissions on your plan have been used (5 of 5). ' +
                'Your saved answers are kept and you can still read them. To ask about more submissions, contact No Fries.');
            expect(message).not.toMatch(/current allowance/);
            expect(h.versions.get('assessment-a').envelope.status).not.toBe('submitted');
        } finally { ui.controller.destroy(); }
    });

    test('the closed client accepts a well-formed allowance and rejects a malformed one', async () => {
        const list = body => clientModule.createClient({ metadata: metadata(), fetch: async () => reply(body) }).list();
        const page = { schemaVersion: 1, assessments: [], nextAfterAssessmentId: null };
        expect((await list({ ...page, submissionAllowance: { used: 2, limit: 5 } })).submissionAllowance).toEqual({ used: 2, limit: 5 });
        expect((await list({ ...page, submissionAllowance: null })).submissionAllowance).toBeNull();
        // A product grant may set assessment_runs to zero; the list must still load.
        expect((await list({ ...page, submissionAllowance: { used: 0, limit: 0 } })).submissionAllowance).toEqual({ used: 0, limit: 0 });
        for (const bad of [{ used: -1, limit: 5 }, { used: 1, limit: -1 }, { used: 1.5, limit: 5 }, { used: 1, limit: 2.5 },
            { used: '1', limit: 5 }, { used: 1, limit: '5' }, { used: 1 }, { used: 1, limit: 5, price: 0 }]) {
            await expect(list({ ...page, submissionAllowance: bad })).rejects.toMatchObject({ code: 'ncsc_unavailable' });
        }
    });
});

describe('automatic save retry after an unconfirmed outcome', () => {
    const unavailable = () => Object.assign(new Error('ncsc_unavailable'), { code: 'ncsc_unavailable', statusCode: 503, ambiguous: true });
    const saves = h => h.records.filter(row => row.action === 'save');

    test('a lost autosave response is resent unchanged and writes exactly once', async () => {
        const h = await backend(); let lose = true;
        const save = jest.fn(async (...args) => {
            const result = await h.client.save(...args);
            if (lose) { lose = false; throw unavailable(); }
            return result;
        });
        const read = jest.fn((...args) => h.client.read(...args));
        const ui = await createInUi(h, { client: { ...h.client, save, read }, autosaveIdleMs: 20, autosaveRetryDelaysMs: [0, 0] });
        try {
            choose(ui, 0, 'yes');
            await until(() => ui.root.textContent.includes('Your progress is saved.'));
            expect(save).toHaveBeenCalledTimes(2); expect(save.mock.calls[1][0]).toEqual(save.mock.calls[0][0]);
            expect(saves(h)).toHaveLength(1); expect(h.versions.values().next().value.envelope.revision).toBe(1);
            expect(control(ui, 'Try the save again')).toBeUndefined(); expect(ui.root.textContent).not.toMatch(/unconfirmed/);
        } finally { ui.controller.destroy(); }
    });

    test('a 503 before the server applies the save recovers on the next automatic attempt', async () => {
        const h = await backend(); let failures = 1;
        const save = jest.fn(async (...args) => { if (failures) { failures -= 1; throw unavailable(); } return h.client.save(...args); });
        const ui = await createInUi(h, { client: { ...h.client, save }, autosaveIdleMs: 20, autosaveRetryDelaysMs: [0, 0] });
        try {
            choose(ui, 0, 'yes');
            await until(() => ui.root.textContent.includes('Your progress is saved.'));
            expect(save).toHaveBeenCalledTimes(2); expect(save.mock.calls[1][0]).toEqual(save.mock.calls[0][0]);
            expect(saves(h)).toHaveLength(1); expect(control(ui, 'Try the save again')).toBeUndefined();
        } finally { ui.controller.destroy(); }
    });

    test('automatic retries stop after the configured attempts and show the existing manual retry', async () => {
        const h = await backend(); let failing = true;
        const save = jest.fn(async (...args) => { if (failing) throw unavailable(); return h.client.save(...args); });
        const ui = await createInUi(h, { client: { ...h.client, save }, autosaveIdleMs: 20, autosaveRetryDelaysMs: [0, 0] });
        try {
            choose(ui, 0, 'yes');
            await until(() => control(ui, 'Try the save again'));
            expect(save).toHaveBeenCalledTimes(3);
            const first = save.mock.calls[0][0];
            save.mock.calls.forEach(call => expect(call[0]).toEqual(first));
            expect(ui.root.textContent).toContain('We could not confirm the save');
            expect(ui.root.textContent).toContain('This operation is unconfirmed. Retry the same operation to establish its result.');
            expect(saves(h)).toHaveLength(0);
            await new Promise(resolve => setTimeout(resolve, 60));
            expect(save).toHaveBeenCalledTimes(3);
            failing = false; control(ui, 'Try the save again').click();
            await until(() => !control(ui, 'Try the save again') && saves(h).length === 1);
            expect(save).toHaveBeenCalledTimes(4); expect(save.mock.calls[3][0]).toEqual(first);
        } finally { ui.controller.destroy(); }
    });

    test('the waiting status is announced while an automatic retry is pending', async () => {
        const h = await backend(); let failures = 1;
        const save = jest.fn(async (...args) => { if (failures) { failures -= 1; throw unavailable(); } return h.client.save(...args); });
        const ui = await createInUi(h, { client: { ...h.client, save }, autosaveIdleMs: 20, autosaveRetryDelaysMs: [200] });
        try {
            choose(ui, 0, 'yes');
            await until(() => save.mock.calls.length === 1 && ui.root.textContent.includes('Trying again automatically'));
            const status = byId(ui, 'ncsc-save-status');
            expect(status.getAttribute('aria-live')).toBe('polite');
            expect(status.textContent).toBe('Saving is taking longer than usual. Trying again automatically.');
            await until(() => ui.root.textContent.includes('Your progress is saved.'));
            expect(save).toHaveBeenCalledTimes(2); expect(saves(h)).toHaveLength(1);
        } finally { ui.controller.destroy(); }
    });

    test.each([
        ['revision conflict', () => Object.assign(new Error('c'), { code: 'ncsc_revision_conflict', statusCode: 409 })],
        ['access denied', () => Object.assign(new Error('d'), { code: 'ncsc_access_denied', statusCode: 403 })],
        ['too large', () => Object.assign(new Error('t'), { code: 'ncsc_request_too_large', statusCode: 413 })]
    ])('a definite %s answer is never retried automatically', async (_name, failure) => {
        const h = await backend();
        const save = jest.fn(async () => { throw failure(); });
        const ui = await createInUi(h, { client: { ...h.client, save }, autosaveIdleMs: 20, autosaveRetryDelaysMs: [0, 0] });
        try {
            choose(ui, 0, 'yes');
            await until(() => save.mock.calls.length === 1 && !ui.root.textContent.includes('Saving…'));
            await new Promise(resolve => setTimeout(resolve, 60));
            expect(save).toHaveBeenCalledTimes(1);
        } finally { ui.controller.destroy(); }
    });

    test('Save progress pressed by hand keeps the single attempt and the manual retry', async () => {
        const h = await backend();
        const save = jest.fn(async () => { throw unavailable(); });
        const ui = await createInUi(h, { client: { ...h.client, save }, autosaveRetryDelaysMs: [0, 0] });
        try {
            choose(ui, 0, 'yes'); control(ui, 'Save progress').click();
            await until(() => control(ui, 'Try the save again'));
            expect(save).toHaveBeenCalledTimes(1);
        } finally { ui.controller.destroy(); }
    });

    test('leaving the assessment during the retry delay sends nothing further', async () => {
        const h = await backend();
        const save = jest.fn(async () => { throw unavailable(); });
        const ui = await createInUi(h, { client: { ...h.client, save }, autosaveIdleMs: 20, autosaveRetryDelaysMs: [100, 100] });
        choose(ui, 0, 'yes');
        await until(() => save.mock.calls.length === 1 && ui.root.textContent.includes('Trying again automatically'));
        ui.controller.destroy();
        await new Promise(resolve => setTimeout(resolve, 300));
        expect(save).toHaveBeenCalledTimes(1);
    });
});

describe('anonymous funnel steps (#151 F4)', () => {
    test('first_answer fires on the first answer of an empty assessment and result_viewed on the submitted result', async () => {
        const steps = [];
        const h = await backend(), ui = await createInUi(h, { onFunnelStep: step => steps.push(step) });
        expect(steps).toEqual([]);
        choose(ui, 0, 'yes'); choose(ui, 1, 'no');
        expect(steps).toEqual(['first_answer']);
        metadata().questions.forEach((_question, index) => choose(ui, index, 'yes'));
        control(ui, 'Save progress').click(); await savedRevision(ui, h, 1);
        submitUi(ui); await until(() => ui.root.querySelector('[id="ncsc-sealed"]'));
        expect(steps).toEqual(['first_answer', 'result_viewed']);
        ui.controller.destroy();
    });

    test('an unavailable result does not count result_viewed; a later rendered result does', async () => {
        const h = await backend(), first = await createInUi(h);
        metadata().questions.forEach((_question, index) => choose(first, index, 'yes'));
        control(first, 'Save progress').click(); await savedRevision(first, h, 1);
        submitUi(first); await until(() => first.root.querySelector('[id="ncsc-sealed"]'));
        first.controller.destroy();
        const sent = new Set(), steps = [];
        const onFunnelStep = step => { if (!sent.has(step)) { sent.add(step); steps.push(step); } };
        const broken = { ...h.client, read: async (...args) => {
            const result = clone(await h.client.read(...args)); result.assessment.submission.evaluation.evidence = null; return result;
        } };
        const unavailable = await resumeUi(h, { client: broken, onFunnelStep });
        expect(unavailable.root.textContent).toContain('Results are unavailable for this submission');
        expect(unavailable.root.querySelector('[aria-label="Result reports"]')).toBeNull();
        expect(steps).toEqual([]);
        unavailable.controller.destroy();
        const shown = await resumeUi(h, { onFunnelStep });
        await until(() => shown.root.querySelector('[id="ncsc-sealed"]'));
        expect(shown.root.querySelector('.ncsc-results')).not.toBeNull();
        expect(steps).toEqual(['result_viewed']);
        shown.controller.destroy();
    });

    test('a resumed assessment with saved answers does not count first_answer, and a throwing hook changes nothing', async () => {
        const h = await backend(), first = await createInUi(h);
        choose(first, 0, 'partial'); control(first, 'Save progress').click(); await savedRevision(first, h, 1);
        first.controller.destroy();
        const steps = [];
        const ui = await resumeUi(h, { onFunnelStep: step => { steps.push(step); throw new Error('hook'); } });
        choose(ui, 1, 'yes');
        expect(steps).toEqual([]);
        expect(byId(ui, `ncsc-answer-${metadata().questions[1].id}-yes`).checked).toBe(true);
        ui.controller.destroy();
    });
});

// #1167 (Joel, 6 Dec 2026): the first check is never submitted for the
// person. The last answer only saves; they submit from Review. #1551: a
// confirmed submission then shows that assessment's Results, not Overview.
describe('live first check waits for an explicit submit', () => {
    test('and then shows its results', async () => {
        const h = await backend(), rows = allResponses('yes');
        await h.execute(createCommand());
        await h.execute(saveCommand('assessment-a', 0, 'earlier-answers', rows.slice(0, -1)));
        const live = jest.fn(async () => ({ current: null, draft: { assessmentId: 'assessment-a', revision: 2 } }));
        const onLocation = jest.fn();
        const ui = await resumeUi(h, { client: { ...h.client, live }, onLocation });
        try {
            choose(ui, rows.length - 1, 'yes');
            control(ui, 'Save progress').click();
            await until(() => h.records.length >= 3);
            await until(() => control(ui, 'Review and submit'));
            await pause();
            expect(h.records).toHaveLength(3);
            expect(h.records.filter(row => row.action === 'submit')).toHaveLength(0);
            expect(live).not.toHaveBeenCalled();
            expect(ui.root.querySelector('.ncsc-results')).toBeNull();
            submitUi(ui);
            await until(() => h.records.some(row => row.action === 'submit'));
            await until(() => ui.root.querySelector('.ncsc-sealed') && ui.root.querySelector('.ncsc-results'));
            await pause();
            expect(ui.root.querySelector('.ncsc-result-metric')).toBeTruthy();
            expect(byId(ui, 'ncsc-results-top-gaps')).toBeTruthy();
            expect(onLocation.mock.calls.at(-1)[0]).toMatchObject({ assessmentId: 'assessment-a' });
        } finally { ui.controller.destroy(); }
    });
});

// #1163 (Joel, 6 Dec 2026): scope is a live snapshot, editable like the answers.
describe('live editable scope', () => {
    function amendingClient(h) {
        const amend = jest.fn(async (supersedesAssessmentId, input) => {
            const source = (await h.repository.readNcscAssessment(h.context, { assessmentId: supersedesAssessmentId })).assessment;
            await h.execute({ ...createCommand(input.assessmentId, 'create-' + input.assessmentId), payload: { scopePopulation: input.scopePopulation } });
            if (source.responses.length) await h.execute(saveCommand(input.assessmentId, 0, 'save-' + input.assessmentId, source.responses));
            if (source.status === 'submitted') await h.execute(submitCommand(input.assessmentId, 1, 'submit-' + input.assessmentId));
            const assessment = (await h.repository.readNcscAssessment(h.context, { assessmentId: input.assessmentId })).assessment;
            return { schemaVersion: 1, action: 'amend', supersedesAssessmentId, assessment };
        });
        return { client: { ...h.client, amend }, amend };
    }

    test.each(['in-progress', 'submitted'])('an %s assessment saves a new scope without starting again', async status => {
        const h = await backend();
        await h.execute(createCommand('assessment-a', 'create-a'));
        await h.execute(saveCommand('assessment-a', 0, 'save-a', status === 'submitted' ? allResponses() : allResponses().slice(0, 2)));
        if (status === 'submitted') await h.execute(submitCommand('assessment-a', 1, 'submit-a'));
        const { client, amend } = amendingClient(h);
        const ui = mountUi(h, { client, liveAssessmentAvailable: true });
        try {
            await until(() => savedActions(ui).length > 0); savedActions(ui)[0].click();
            await until(() => byId(ui, 'ncsc-scope-panel'));
            const panel = byId(ui, 'ncsc-scope-panel');
            expect(panel.textContent).toContain(status === 'submitted' ? 'Scope recorded with this check (locked)' : 'Change scope');
            expect(panel.textContent).toContain('save a new ' + (status === 'submitted' ? 'submitted' : 'draft') + ' version');
            expect(ui.root.textContent).not.toMatch(/saved declaration|start a new assessment with the corrected scope/);
            control(ui, 'Edit scope for a new version').click();
            await until(() => byId(ui, 'ncsc-scope-edit-text'));
            enter(byId(ui, 'ncsc-scope-edit-text'), '');
            byId(ui, 'ncsc-scope-save').click(); await pause();
            expect(byId(ui, 'ncsc-scope-edit-error').textContent).toBe('Enter the assessment scope.');
            expect(amend).not.toHaveBeenCalled();
            enter(byId(ui, 'ncsc-scope-edit-text'), 'Eight staff, laptops, one office, Microsoft 365. Not included: personal phones.');
            byId(ui, 'ncsc-scope-save').click();
            await until(() => ui.root.textContent.includes('Scope saved.'));
            expect(amend).toHaveBeenCalledWith('assessment-a', { assessmentId: expect.any(String), idempotencyKey: expect.any(String),
                expectedRevision: status === 'submitted' ? 2 : 1, responses: [],
                scopePopulation: { description: 'Eight staff, laptops, one office, Microsoft 365. Not included: personal phones.' } });
            const earlier = (await h.repository.readNcscAssessment(h.context, { assessmentId: 'assessment-a' })).assessment;
            expect(earlier.scopePopulation.description).toBe('Synthetic office and cloud services.');
            expect(ui.root.textContent).toContain('You are viewing the new ' + (status === 'submitted' ? 'submitted' : 'draft') + ' version.');
            expect(byId(ui, 'ncsc-scope-panel').textContent).toContain('Eight staff, laptops, one office');
            expect(byId(ui, 'ncsc-scope-edit-text')).toBeUndefined();
        } finally { ui.controller.destroy(); }
    });

    test('an unknown outcome retries the same amendment, and an unsaved scope edit is protected on leaving', async () => {
        const h = await backend();
        await h.execute(createCommand('assessment-a', 'create-a'));
        const { client, amend } = amendingClient(h), real = amend.getMockImplementation();
        amend.mockImplementationOnce(async (...args) => { await real(...args); throw Object.assign(new Error('ncsc_outcome_ambiguous'), { code: 'ncsc_outcome_ambiguous', statusCode: 503 }); });
        amend.mockImplementationOnce(async (supersedesAssessmentId, input) => ({ schemaVersion: 1, action: 'amend', supersedesAssessmentId,
            assessment: (await h.repository.readNcscAssessment(h.context, { assessmentId: input.assessmentId })).assessment }));
        const ui = mountUi(h, { client, liveAssessmentAvailable: true });
        try {
            await until(() => savedActions(ui).length > 0); savedActions(ui)[0].click();
            await until(() => control(ui, 'Edit scope for a new version')); control(ui, 'Edit scope for a new version').click();
            await until(() => byId(ui, 'ncsc-scope-edit-text'));
            enter(byId(ui, 'ncsc-scope-edit-text'), 'Two staff and their laptops.');
            // Leaving with the edit open asks first; staying keeps it.
            control(ui, 'Back to assessments').click(); await pause();
            expect(control(ui, 'Stay here')).toBeDefined(); control(ui, 'Stay here').click(); await pause();
            byId(ui, 'ncsc-scope-save').click();
            await until(() => byId(ui, 'ncsc-scope-edit-error'));
            expect(byId(ui, 'ncsc-scope-edit-error').textContent).toBe('The scope may not have saved. Try again.');
            byId(ui, 'ncsc-scope-save').click();
            await until(() => ui.root.textContent.includes('Scope saved.'));
            expect(amend).toHaveBeenCalledTimes(2);
            expect(amend.mock.calls[1][1]).toEqual(amend.mock.calls[0][1]);
        } finally { ui.controller.destroy(); }
    });

    test('an answer changed while the scope saves is carried into the new version', async () => {
        const h = await backend();
        await h.execute(createCommand('assessment-a', 'create-a'));
        const { client, amend } = amendingClient(h), real = amend.getMockImplementation();
        let release; const gate = new Promise(resolve => { release = resolve; });
        amend.mockImplementationOnce(async (...args) => { await gate; return real(...args); });
        const ui = mountUi(h, { client, liveAssessmentAvailable: true });
        try {
            await until(() => savedActions(ui).length > 0); savedActions(ui)[0].click();
            await until(() => control(ui, 'Edit scope for a new version')); control(ui, 'Edit scope for a new version').click();
            await until(() => byId(ui, 'ncsc-scope-edit-text'));
            enter(byId(ui, 'ncsc-scope-edit-text'), 'Two staff and their laptops.');
            byId(ui, 'ncsc-scope-save').click(); await pause();
            const question = metadata().questions[0], option = question.responseOptionIds[0];
            choose(ui, 0, option);
            release();
            await until(() => ui.root.textContent.includes('Scope saved.'));
            navigate(ui, 0);
            expect(byId(ui, `ncsc-answer-${question.id}-${option}`).checked).toBe(true);
        } finally { ui.controller.destroy(); }
    });

    test('without the live assessment there is no Edit scope and no lock-in wording', async () => {
        const h = await backend();
        await h.execute(createCommand('assessment-a', 'create-a'));
        const ui = mountUi(h);
        try {
            await until(() => savedActions(ui).length > 0); savedActions(ui)[0].click();
            await until(() => byId(ui, 'ncsc-scope-panel'));
            expect(control(ui, 'Edit scope for a new version')).toBeUndefined();
            expect(ui.root.textContent).not.toMatch(/saved declaration|start a new assessment with the corrected scope/);
        } finally { ui.controller.destroy(); }
    });
});

// #1582 (Joel, 11 Dec 2026): each check is one live record. Changing answers on a submitted check saves a
// new version that supersedes it (#948 amend), instead of a second, unlinked assessment (#732).
describe('changing answers on the live record', () => {
    // Seals the successor the way the server does: the earlier answers with the changes applied.
    function answerAmendingClient(h) {
        const amend = jest.fn(async (supersedesAssessmentId, input) => {
            const source = (await h.repository.readNcscAssessment(h.context, { assessmentId: supersedesAssessmentId })).assessment;
            const changes = new Map(input.responses.map(row => [row.itemId, row]));
            const responses = source.responses.map(row => changes.get(row.itemId) ||
                { itemId: row.itemId, optionId: row.optionId, rationale: row.rationale && { text: row.rationale.text } });
            await h.execute(createCommand(input.assessmentId, 'create-' + input.idempotencyKey, source.scopePopulation.description));
            await h.execute(saveCommand(input.assessmentId, 0, 'save-' + input.idempotencyKey, responses));
            // An amendment is not a plan submission (the server counts it against its daily change limit instead).
            const plan = h.allowance && { ...h.allowance };
            if (plan) h.allowance.limit = Infinity;
            let sealed;
            try { sealed = await h.execute(submitCommand(input.assessmentId, 1, 'submit-' + input.idempotencyKey)); }
            finally { if (plan) Object.assign(h.allowance, plan); }
            return { schemaVersion: 1, action: 'amend', supersedesAssessmentId, assessment: sealed.assessment };
        });
        return { client: { ...h.client, amend }, amend };
    }
    async function submitted(options) {
        const h = await backend(options);
        await h.execute(createCommand('assessment-a', 'create-a'));
        await h.execute(saveCommand('assessment-a', 0, 'save-a', allResponses()));
        await h.execute(submitCommand('assessment-a', 1, 'submit-a'));
        return h;
    }
    function pick(ui, itemId, optionId) { const input = byId(ui, `ncsc-change-${itemId}-${optionId}`); input.checked = true; event(input, 'change'); }

    test('Change answers sends only the changed answers and shows the new version, using no submission', async () => {
        // The plan's one submission is used, but a change to the live record is not a new submission.
        const h = await submitted({ allowance: { used: 0, limit: 1 } });
        const { client, amend } = answerAmendingClient(h);
        const ui = mountUi(h, { client, liveAssessmentAvailable: true });
        try {
            await until(() => savedActions(ui).length > 0); savedActions(ui)[0].click();
            await until(() => control(ui, 'Change answers'));
            const offer = byId(ui, 'ncsc-correction').textContent;
            expect(offer).toContain('Your earlier answers stay in the change history.');
            expect(offer).not.toMatch(/Uses 1 submission|submissions used/);
            expect(control(ui, 'Correct answers')).toBeUndefined();
            control(ui, 'Change answers').click();
            await until(() => byId(ui, 'ncsc-change-title'));
            expect(control(ui, 'Edit scope for a new version')).toBeUndefined();
            const [first, second] = metadata().questions;
            pick(ui, first.id, 'no');
            pick(ui, second.id, 'not_applicable');
            expect(byId(ui, 'ncsc-change-title').parentElement.textContent).toContain('Was: Yes');
            control(ui, 'Save changes').click(); await pause();
            expect(byId(ui, 'ncsc-change-error').textContent).toBe('Question 2: Explain why this does not apply.');
            expect(amend).not.toHaveBeenCalled();
            enter(byId(ui, `ncsc-change-rationale-${second.id}`), 'Synthetic: no shared office network.');
            control(ui, 'Save changes').click();
            await until(() => ui.root.textContent.includes('Answers saved. These are your updated results.'));
            expect(amend).toHaveBeenCalledTimes(1);
            expect(amend).toHaveBeenCalledWith('assessment-a', { assessmentId: expect.any(String), idempotencyKey: expect.any(String),
                expectedRevision: 2, responses: [{ itemId: first.id, optionId: 'no', rationale: null },
                    { itemId: second.id, optionId: 'not_applicable', rationale: { text: 'Synthetic: no shared office network.' } }] });
            const successor = amend.mock.calls[0][1].assessmentId;
            // The earlier version is kept unchanged; the page shows the new one's results.
            const earlier = (await h.repository.readNcscAssessment(h.context, { assessmentId: 'assessment-a' })).assessment;
            expect(earlier.status).toBe('submitted');
            expect(earlier.responses.every(row => row.optionId === 'yes')).toBe(true);
            expect(h.versions.size).toBe(2);
            expect(ui.root.querySelector('.ncsc-results')).toBeTruthy();
            expect(byId(ui, 'ncsc-change-title')).toBeUndefined();
            expect(h.records.filter(row => row.action === 'create').map(row => row.assessmentId)).toEqual(['assessment-a', successor]);
            expect(byId(ui, `ncsc-input-guidance-${first.id}`).textContent).toBe('This is the answer you submitted. Use Change answers to update it.');
        } finally { ui.controller.destroy(); }
    });

    test('an unknown outcome retries the same amendment, and unsaved changes are protected on leaving', async () => {
        const h = await submitted();
        const { client, amend } = answerAmendingClient(h), real = amend.getMockImplementation();
        amend.mockImplementationOnce(async (...args) => { await real(...args); throw Object.assign(new Error('ncsc_outcome_ambiguous'), { code: 'ncsc_outcome_ambiguous', statusCode: 503 }); });
        amend.mockImplementationOnce(async (supersedesAssessmentId, input) => ({ schemaVersion: 1, action: 'amend', supersedesAssessmentId,
            assessment: (await h.repository.readNcscAssessment(h.context, { assessmentId: input.assessmentId })).assessment }));
        const ui = mountUi(h, { client, liveAssessmentAvailable: true });
        try {
            await until(() => savedActions(ui).length > 0); savedActions(ui)[0].click();
            await until(() => control(ui, 'Change answers')); control(ui, 'Change answers').click();
            await until(() => byId(ui, 'ncsc-change-title'));
            pick(ui, metadata().questions[0].id, 'partial');
            control(ui, 'Back to assessments').click(); await pause();
            expect(control(ui, 'Stay here')).toBeDefined(); control(ui, 'Stay here').click(); await pause();
            control(ui, 'Save changes').click();
            await until(() => byId(ui, 'ncsc-change-error'));
            expect(byId(ui, 'ncsc-change-error').textContent).toBe('Your changes may not have saved. Try again.');
            control(ui, 'Save changes').click();
            await until(() => ui.root.textContent.includes('Answers saved.'));
            expect(amend).toHaveBeenCalledTimes(2);
            expect(amend.mock.calls[1][1]).toEqual(amend.mock.calls[0][1]);
            expect(h.versions.size).toBe(2);
        } finally { ui.controller.destroy(); }
    });

    test('a receipt that is not the sealed successor with the change is not shown as saved', async () => {
        const h = await submitted();
        const { client, amend } = answerAmendingClient(h), real = amend.getMockImplementation();
        amend.mockImplementationOnce(async (...args) => ({ ...(await real(...args)), supersedesAssessmentId: 'assessment-other' }));
        const ui = mountUi(h, { client, liveAssessmentAvailable: true });
        try {
            await until(() => savedActions(ui).length > 0); savedActions(ui)[0].click();
            await until(() => control(ui, 'Change answers')); control(ui, 'Change answers').click();
            await until(() => byId(ui, 'ncsc-change-title'));
            pick(ui, metadata().questions[0].id, 'no');
            control(ui, 'Save changes').click();
            await until(() => byId(ui, 'ncsc-change-error'));
            expect(byId(ui, 'ncsc-change-error').textContent).toBe('Your changes may not have saved. Try again.');
            expect(ui.root.textContent).not.toContain('Answers saved.');
            // Cancel drops the unsaved changes and keeps the submitted check as it was.
            control(ui, 'Cancel').click(); await pause();
            expect(byId(ui, 'ncsc-change-title')).toBeUndefined();
            expect(control(ui, 'Change answers')).toBeDefined();
        } finally { ui.controller.destroy(); }
    });

    test.each([['live assessment off', () => ({})],
        ['no amend on the client', h => ({ liveAssessmentAvailable: true, client: { ...h.client, amend: undefined } })]])(
        'with %s, Correct answers still starts a new assessment and states the submission it uses', async (_, settings) => {
            const h = await submitted({ allowance: { used: 0, limit: 2 } });
            const ui = mountUi(h, settings(h));
            try {
                await until(() => savedActions(ui).length > 0); savedActions(ui)[0].click();
                await until(() => control(ui, 'Correct answers'));
                expect(control(ui, 'Change answers')).toBeUndefined();
                expect(byId(ui, 'ncsc-correction').textContent).toContain('Uses 1 submission. 1 of 2 assessment submissions used on your plan.');
                expect(byId(ui, `ncsc-input-guidance-${metadata().questions[0].id}`).textContent)
                    .toBe('This is the answer you submitted. Submitted answers cannot be changed.');
                control(ui, 'Correct answers').click();
                await until(() => h.versions.size === 2);
            } finally { ui.controller.destroy(); }
        });
});

test.each([['board', 'one-page summary for your board'], ['scam', 'call your supplier']])
('the first check shows the %s reminder only on Q1 and keeps the results tag', async (campaign, text) => {
    const h = await backend(), dom = interactiveDom();
    const store = new Map([['nofries-check-reminder', campaign + ':' + Date.now()], ['nofries-enquiry-campaign', 'meta/paid/' + campaign]]);
    dom.window.sessionStorage = { getItem: key => store.get(key), removeItem: key => store.delete(key) };
    const ui = mountUi(h, { dom, startNew: true });
    try {
        await until(() => byId(ui, 'ncsc-question-text'));
        expect(ui.root.textContent).toContain(text);
        expect(store.has('nofries-check-reminder')).toBe(false);
        expect(store.get('nofries-enquiry-campaign')).toBe('meta/paid/' + campaign);
        control(ui, 'Next question').click();
        expect(ui.root.textContent).not.toContain(text);
    } finally { ui.controller.destroy(); }
});
