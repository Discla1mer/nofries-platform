'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createNcscAssessmentHandlers } = require('../api/shared/ncscAssessmentHandlers');
const { NcscAssessmentError } = require('../api/shared/ncscAssessmentService');
const { TenantRequestContextError } = require('../api/shared/appLifecycle/tenantRequestContext');
const { acceptedProfile } = require('../api/shared/assessmentLifecycle/ncscAssessmentSubmission');
const { API_SECURITY_HEADERS } = require('../api/shared/securityHeaders');

const itemId = acceptedProfile.questions[0].id;
const createBody = () => ({ assessmentId: 'assessment-1', idempotencyKey: 'create-1', expectedRevision: null,
    payload: { scopePopulation: { description: 'Synthetic population' } } });
const saveBody = () => ({ idempotencyKey: 'save-1', expectedRevision: 0,
    payload: { responses: [{ itemId, optionId: 'yes', rationale: null }] } });
const submitBody = () => ({ idempotencyKey: 'submit-1', expectedRevision: 1, payload: {} });
function harness(guardMutation = jest.fn(() => true)) {
    const service = { list: jest.fn(async () => ({ schemaVersion: 1, assessments: [], nextAfterAssessmentId: null })),
        read: jest.fn(async () => ({ schemaVersion: 1, assessment: { assessmentId: 'assessment-1' } })),
        execute: jest.fn(async (_request, command) => ({ schemaVersion: 1, action: command.action,
            assessment: { assessmentId: command.assessmentId } })) };
    return { service, guardMutation, handlers: createNcscAssessmentHandlers({ service, guardMutation }) };
}
function expectError(response, status, code) {
    expect(response.status).toBe(status);
    expect(response.body).toEqual({ code });
    expect(response.headers).toMatchObject(API_SECURITY_HEADERS);
    expect(response.isRaw).toBe(false);
}

test('list/read pass only canonical page/selector and never invoke mutation guard', async () => {
    const h = harness(), request = { method: 'GET' };
    const list = await h.handlers.handleRequest(request, '');
    expect(list.status).toBe(200);
    expect(list.body).toEqual({ schemaVersion: 1, assessments: [], nextAfterAssessmentId: null });
    expect(h.service.list).toHaveBeenCalledWith(request, { limit: 50, afterAssessmentId: null });
    const paged = { method: 'GET', query: { limit: '100', afterAssessmentId: 'assessment-1' } };
    await h.handlers.handleRequest(paged, '');
    expect(h.service.list).toHaveBeenLastCalledWith(paged, { limit: 100, afterAssessmentId: 'assessment-1' });
    const read = await h.handlers.handleRequest(request, 'assessment-1');
    expect(read.status).toBe(200);
    expect(h.service.read).toHaveBeenCalledWith(request, { assessmentId: 'assessment-1' });
    expect(h.guardMutation).not.toHaveBeenCalled();
    expect(read.headers['Content-Type']).toBe('application/json; charset=utf-8');
    expect(read.headers['Cache-Control']).toBe('private, no-store, max-age=0');
});

test.each([
    ['', createBody, 'create', 201], ['assessment-1/save', saveBody, 'save', 200],
    ['assessment-1/submit', submitBody, 'submit', 200]
])('mutation route %s derives action and preserves original response on exact retries', async (route, body, action, status) => {
    const h = harness(), request = { method: 'POST', body: body(), tenantContext: { forged: true } };
    const original = Object.freeze({ schemaVersion: 1, action, assessment: Object.freeze({ revision: 0, updatedAt: 'original-time' }) });
    h.service.execute.mockResolvedValue(original);
    const result = await h.handlers.handleRequest(request, route);
    const replay = await h.handlers.handleRequest(request, route);
    expect(result.status).toBe(status); expect(replay.status).toBe(status);
    expect(result.body).toBe(original); expect(replay.body).toBe(original);
    expect(h.guardMutation).toHaveBeenCalledWith(request);
    expect(h.service.execute).toHaveBeenCalledWith(request, { assessmentId: 'assessment-1', action,
        idempotencyKey: body().idempotencyKey, expectedRevision: body().expectedRevision, payload: body().payload });
    expect(Object.keys(replay.body).sort()).toEqual(['action', 'assessment', 'schemaVersion']);
});

test('mandatory guard composition rejects absent, non-function, extra or accessor adapters', () => {
    const h = harness();
    for (const adapters of [undefined, null, {}, { service: h.service }, { service: h.service, guardMutation: true },
        { service: h.service, guardMutation: () => true, policy: true }]) {
        expect(() => createNcscAssessmentHandlers(adapters)).toThrow(NcscAssessmentError);
    }
    let reads = 0;
    expect(() => createNcscAssessmentHandlers({ service: h.service, get guardMutation() { reads += 1; return () => true; } }))
        .toThrow(NcscAssessmentError);
    expect(reads).toBe(0);
});

test.each([false, undefined, null, 1, 'true', {}, { then: resolve => resolve(false) }])(
    'guard result %p denies every mutation with no service access', async result => {
        const guard = jest.fn(() => result), h = harness(guard);
        for (const [route, body] of [['', createBody()], ['assessment-1/save', saveBody()], ['assessment-1/submit', submitBody()]]) {
            const request = { method: 'POST', body, guardMutation: () => true };
            expectError(await h.handlers.handleRequest(request, route), 403, 'ncsc_access_denied');
            expect(guard).toHaveBeenLastCalledWith(request);
        }
        for (const method of Object.values(h.service)) expect(method).not.toHaveBeenCalled();
    });

test.each(['throw', 'reject'])('guard %s is sanitized as access denied', async mode => {
    const secret = new Error('private-origin-provider-host-key');
    secret.code = 'ncsc_quota_exceeded';
    const h = harness(() => { if (mode === 'throw') throw secret; return Promise.reject(secret); });
    const result = await h.handlers.handleRequest({ method: 'POST', body: createBody() }, '');
    expectError(result, 403, 'ncsc_access_denied');
    expect(JSON.stringify(result)).not.toContain('private-origin-provider-host-key');
    expect(h.service.execute).not.toHaveBeenCalled();
});

test('pending async guard cannot begin service access and only resolved literal true releases it', async () => {
    let release;
    const h = harness(jest.fn(() => new Promise(resolve => { release = resolve; })));
    const request = { method: 'POST', body: createBody() };
    const pending = h.handlers.handleRequest(request, '');
    await Promise.resolve();
    expect(h.guardMutation).toHaveBeenCalledWith(request);
    expect(h.service.execute).not.toHaveBeenCalled();
    release(true);
    expect((await pending).status).toBe(201);
    expect(h.service.execute).toHaveBeenCalledTimes(1);
});

test('mutation intent is detached before a pending guard despite later body, identity, key and query mutations', async () => {
    let release;
    const h = harness(() => new Promise(resolve => { release = resolve; }));
    const request = { method: 'POST', body: createBody(), query: {} };
    const expected = { assessmentId: request.body.assessmentId, action: 'create', idempotencyKey: request.body.idempotencyKey,
        expectedRevision: null, payload: { scopePopulation: { description: request.body.payload.scopePopulation.description } } };
    const pending = h.handlers.handleRequest(request, '');
    request.body.assessmentId = 'changed-assessment'; request.body.idempotencyKey = 'changed-key';
    request.body.expectedRevision = 99; request.body.payload.scopePopulation.description = 'changed declaration';
    request.query.tenantId = 'changed-tenant'; request.method = 'DELETE';
    request.body = { action: 'archive', tenantId: 'forged', payload: {} };
    expect(h.service.execute).not.toHaveBeenCalled();
    release(true);
    expect((await pending).status).toBe(201);
    expect(h.service.execute).toHaveBeenCalledWith(request, expected);
    expect(Object.isFrozen(h.service.execute.mock.calls[0][1].payload.scopePopulation)).toBe(true);
});

test.each([true, false])('a captured invalid query remains invalid after pending guard; denied guard preserves403 precedence (%s)', async allowed => {
    let release;
    const h = harness(() => new Promise(resolve => { release = resolve; }));
    const request = { method: 'POST', body: createBody(), query: { tenantId: 'forged' } };
    const pending = h.handlers.handleRequest(request, '');
    request.query = {};
    release(allowed);
    expectError(await pending, allowed ? 400 : 403, allowed ? 'ncsc_input_invalid' : 'ncsc_access_denied');
    expect(h.service.execute).not.toHaveBeenCalled();
});

test('a synchronous guard cannot rewrite already captured valid intent', async () => {
    const h = harness(request => { request.body.idempotencyKey = 'changed'; request.body.payload.responses[0].optionId = 'no'; return true; });
    const request = { method: 'POST', body: saveBody() };
    expect((await h.handlers.handleRequest(request, 'assessment-1/save')).status).toBe(200);
    expect(h.service.execute.mock.calls[0][1]).toMatchObject({ idempotencyKey: 'save-1',
        payload: { responses: [{ itemId, optionId: 'yes', rationale: null }] } });
});

test.each([
    ['', 'DELETE', 'GET, POST'], ['', 'OPTIONS', 'GET, POST'], ['assessment-1', 'POST', 'GET'],
    ['assessment-1/save', 'GET', 'POST'], ['assessment-1/submit', 'HEAD', 'POST'], ['', 'get', 'GET, POST']
])('unsupported method on %s returns exact Allow and cannot access service', async (route, method, allow) => {
    const h = harness(), result = await h.handlers.handleRequest({ method }, route);
    expectError(result, 405, 'ncsc_method_not_allowed');
    expect(result.headers.Allow).toBe(allow);
    expect(h.guardMutation).not.toHaveBeenCalled();
    for (const value of Object.values(h.service)) expect(value).not.toHaveBeenCalled();
});

test.each([undefined, null, '/', '/assessment-1', 'assessment-1/', 'assessment-1/review', 'assessment-1/archive',
    'assessment-1/approve', 'assessment-1/save/', 'assessment-1/save/more', 'assessments/assessment-1',
    'api/dashboard/ncsc/assessments', 'a'.repeat(121), '%61ssessment-1', '../save'])('route %p has no alias or hidden operation', async route => {
    const h = harness();
    expectError(await h.handlers.handleRequest({ method: 'POST', body: createBody() }, route), 404, 'ncsc_not_found');
    expect(h.guardMutation).not.toHaveBeenCalled();
    for (const value of Object.values(h.service)) expect(value).not.toHaveBeenCalled();
});

test.each(['01', '0', '101', '-1', '+1', '1.0', '1e2', ' 50', '50 ', '', '100\n', 50, ['50'], null])(
    'noncanonical query limit %p is rejected before service', async limit => {
        const h = harness();
        expectError(await h.handlers.handleRequest({ method: 'GET', query: { limit } }, ''), 400, 'ncsc_input_invalid');
        expect(h.service.list).not.toHaveBeenCalled();
    });

test('only list permits query keys and every GET rejects a body', async () => {
    const h = harness();
    for (const request of [{ method: 'GET', query: { limit: '50', tenantId: 'forged' } },
        { method: 'GET', query: { afterAssessmentId: '*' } }, { method: 'GET', query: { afterAssessmentId: ['a', 'b'] } },
        { method: 'GET', body: {} }, { method: 'GET', body: null }, { method: 'GET', body: '' }]) {
        expectError(await h.handlers.handleRequest(request, ''), 400, 'ncsc_input_invalid');
    }
    expectError(await h.handlers.handleRequest({ method: 'GET', query: { limit: '50' } }, 'assessment-1'), 400, 'ncsc_input_invalid');
    expectError(await h.handlers.handleRequest({ method: 'POST', body: createBody(), query: { limit: '50' } }, ''), 400, 'ncsc_input_invalid');
    for (const value of Object.values(h.service)) expect(value).not.toHaveBeenCalled();
});

test('mutation body schemas reject missing keys, route overrides and all privileged fields', async () => {
    const h = harness();
    for (const key of ['action', 'actorSubjectKey', 'tenantId', 'organisationId', 'now', 'profileRef', 'grant', 'quota',
        'receipt', 'audit', 'evaluation', 'guardMutation']) {
        expectError(await h.handlers.handleRequest({ method: 'POST', body: { ...createBody(), [key]: 'forged' } }, ''),
            400, 'ncsc_input_invalid');
    }
    for (const key of Object.keys(createBody())) {
        const body = createBody(); delete body[key];
        expectError(await h.handlers.handleRequest({ method: 'POST', body }, ''), 400, 'ncsc_input_invalid');
    }
    expectError(await h.handlers.handleRequest({ method: 'POST', body: { ...saveBody(), assessmentId: 'foreign' } },
        'assessment-1/save'), 400, 'ncsc_input_invalid');
    expectError(await h.handlers.handleRequest({ method: 'POST', body: { ...submitBody(), payload: { approved: true } } },
        'assessment-1/submit'), 400, 'ncsc_input_invalid');
    expect(h.service.execute).not.toHaveBeenCalled();
});

test.each([
    ['NUL', '\u0000'], ['lone high surrogate', '\uD800'], ['lone low surrogate', '\uDC00']
].flatMap(([label, invalid]) => ['create', 'save'].map(action => [action, label, invalid])))
('Unicode %s with %s returns a generic 400 without invoking the service', async (action, _label, invalid) => {
    const h = harness(), body = action === 'create' ? createBody() : saveBody(), value = `Synthetic ${invalid} text`;
    if (action === 'create') body.payload.scopePopulation.description = value;
    else body.payload.responses = [{ itemId, optionId: 'not_applicable', rationale: { text: value } }];
    const request = { method: 'POST', body };
    expectError(await h.handlers.handleRequest(request, action === 'create' ? '' : 'assessment-1/save'),
        400, 'ncsc_input_invalid');
    expect(h.guardMutation).toHaveBeenCalledWith(request);
    for (const method of Object.values(h.service)) expect(method).not.toHaveBeenCalled();
});

test('Unicode valid text remains exact through HTTP with the 4000 UTF-16-unit boundary', async () => {
    const h = harness();
    for (const value of ['Māori 日本語 العربية e\u0301 \uD83D\uDE80\n\t\r\b\f\u0001\u007F unchanged', '\uD83D\uDE80'.repeat(2000)]) {
        const create = createBody(), save = saveBody();
        create.payload.scopePopulation.description = value;
        save.payload.responses = [{ itemId, optionId: 'not_applicable', rationale: { text: value } }];
        expect((await h.handlers.handleRequest({ method: 'POST', body: create }, '')).status).toBe(201);
        expect(h.service.execute.mock.calls.at(-1)[1].payload.scopePopulation.description).toBe(value);
        expect((await h.handlers.handleRequest({ method: 'POST', body: save }, 'assessment-1/save')).status).toBe(200);
        expect(h.service.execute.mock.calls.at(-1)[1].payload.responses[0].rationale.text).toBe(value);
    }
    const overLimit = '\uD83D\uDE80'.repeat(2000) + 'x', create = createBody(), save = saveBody();
    expect(overLimit.length).toBe(4001);
    create.payload.scopePopulation.description = overLimit;
    save.payload.responses = [{ itemId, optionId: 'not_applicable', rationale: { text: overLimit } }];
    for (const [route, body] of [['', create], ['assessment-1/save', save]]) {
        expectError(await h.handlers.handleRequest({ method: 'POST', body }, route), 400, 'ncsc_input_invalid');
    }
    expect(h.service.execute).toHaveBeenCalledTimes(4);
});

test('malformed descriptor-bearing and over-byte-budget requests are rejected without executing hooks', async () => {
    const h = harness(); let hooks = 0;
    const getterBody = createBody();
    Object.defineProperty(getterBody.payload.scopePopulation, 'description', { enumerable: true, get() { hooks += 1; return 'forged'; } });
    const proxyBody = new Proxy(createBody(), { ownKeys() { hooks += 1; return []; } });
    const getterQuery = { get limit() { hooks += 1; return '50'; } };
    for (const body of [getterBody, proxyBody, { ...saveBody(), payload: { responses: Array(1) } }]) {
        expectError(await h.handlers.handleRequest({ method: 'POST', body }, body === getterBody || body === proxyBody ? '' : 'assessment-1/save'),
            400, 'ncsc_input_invalid');
    }
    expectError(await h.handlers.handleRequest({ method: 'GET', query: getterQuery }, ''), 400, 'ncsc_input_invalid');
    expectError(await h.handlers.handleRequest({ method: 'POST', body: { ...createBody(),
        payload: { scopePopulation: { description: 'x'.repeat(65537) } } } }, ''), 413, 'ncsc_request_too_large');
    expect(hooks).toBe(0);
    for (const value of Object.values(h.service)) expect(value).not.toHaveBeenCalled();
});

test.each([
    ['ncsc_input_invalid', 400], ['ncsc_selected_scope_unsupported', 400], ['ncsc_access_denied', 403],
    ['ncsc_not_found', 404], ['ncsc_revision_conflict', 409], ['ncsc_idempotency_conflict', 409],
    ['ncsc_state_conflict', 409], ['ncsc_quota_exceeded', 409], ['ncsc_submission_unavailable', 409], ['ncsc_request_too_large', 413],
    ['ncsc_unavailable', 503], ['ncsc_outcome_ambiguous', 503]
])('known %s maps to fixed public status without messages or error metadata', async (code, status) => {
    const h = harness(), error = new NcscAssessmentError(code, 599);
    error.message = 'private-driver-data'; error.details = { foreignTenantId: 'secret' };
    h.service.execute.mockRejectedValue(error);
    const result = await h.handlers.handleRequest({ method: 'POST', body: createBody() }, '');
    expectError(result, status, code);
    expect(JSON.stringify(result)).not.toContain('private-driver-data');
    expect(JSON.stringify(result)).not.toContain('secret');
});

test('corrupt records, read transaction failures, sink failures and arbitrary codes stay unavailable', async () => {
    for (const error of [new Error('private-sql-host'), new NcscAssessmentError('ncsc_corrupt_record', 400),
        Object.assign(new Error('sink failed'), { code: 'ncsc_access_denied', statusCode: 403 }),
        Object.assign(new Error('commit failed'), { code: 'postgres_commit_failed' })]) {
        const h = harness();
        h.service.list.mockRejectedValue(error); h.service.read.mockRejectedValue(error); h.service.execute.mockRejectedValue(error);
        expectError(await h.handlers.handleRequest({ method: 'GET' }, ''), 503, 'ncsc_unavailable');
        expectError(await h.handlers.handleRequest({ method: 'GET' }, 'assessment-1'), 503, 'ncsc_unavailable');
        expectError(await h.handlers.handleRequest({ method: 'POST', body: createBody() }, ''), 503, 'ncsc_unavailable');
    }
    const h = harness(); h.service.read.mockRejectedValue(new TenantRequestContextError());
    expectError(await h.handlers.handleRequest({ method: 'GET' }, 'assessment-1'), 403, 'ncsc_access_denied');
});

test('NCSC HTTP/service source remains uninstalled in runtime entry points and factories', () => {
    const root = path.resolve(__dirname, '..');
    for (const file of ['server.js', 'app-service.js']) {
        const source = fs.readFileSync(path.join(root, file), 'utf8');
        expect(source).not.toMatch(/ncscAssessmentHandlers|ncscAssessmentService|dashboard\/ncsc\/assessments/);
    }
    function inspect(directory) {
        for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
            if (item.name === 'node_modules' || item.name === 'shared') continue;
            const file = path.join(directory, item.name);
            if (item.isDirectory()) inspect(file);
            else if (/\.(?:js|json)$/.test(item.name)) {
                expect(fs.readFileSync(file, 'utf8')).not.toMatch(/ncscAssessmentHandlers|ncscAssessmentService|dashboard\/ncsc\/assessments/);
            }
        }
    }
    inspect(path.join(root, 'api')); inspect(path.join(root, 'connector-functions'));
});

// #948 live assessment: the amend route exists only when the host enables it.
describe('amend route (#948)', () => {
    const amendBody = () => ({ assessmentId: 'assessment-2', idempotencyKey: 'amend-1', expectedRevision: 2,
        payload: { responses: [{ itemId, optionId: 'no', rationale: null }] } });
    function amendHarness(amendEnabled) {
        const service = { list: jest.fn(), read: jest.fn(), execute: jest.fn(),
            amend: jest.fn(async (_request, command) => ({ schemaVersion: 1, action: 'amend',
                supersedesAssessmentId: command.supersedesAssessmentId, assessment: { assessmentId: command.assessmentId } })) };
        const guardMutation = jest.fn(() => true);
        return { service, guardMutation, handlers: createNcscAssessmentHandlers({ service, guardMutation,
            ...(amendEnabled === undefined ? {} : { amendEnabled }) }) };
    }

    test('is a 404 unless enabled, and never reaches the service', async () => {
        for (const setting of [undefined, false]) {
            const h = amendHarness(setting);
            expectError(await h.handlers.handleRequest({ method: 'POST', body: amendBody() }, 'assessment-1/amend'), 404, 'ncsc_not_found');
            expect(h.service.amend).not.toHaveBeenCalled(); expect(h.guardMutation).not.toHaveBeenCalled();
        }
    });

    test('when enabled, passes the route assessment as the superseded one after the mutation guard', async () => {
        const h = amendHarness(true), request = { method: 'POST', body: amendBody() };
        const result = await h.handlers.handleRequest(request, 'assessment-1/amend');
        expect(result.status).toBe(200);
        expect(result.body).toEqual({ schemaVersion: 1, action: 'amend', supersedesAssessmentId: 'assessment-1', assessment: { assessmentId: 'assessment-2' } });
        expect(h.guardMutation).toHaveBeenCalledWith(request);
        expect(h.service.amend).toHaveBeenCalledWith(request, { supersedesAssessmentId: 'assessment-1', assessmentId: 'assessment-2',
            idempotencyKey: 'amend-1', expectedRevision: 2, payload: { responses: [{ itemId, optionId: 'no', rationale: null }] } });
        expect(h.service.execute).not.toHaveBeenCalled();
    });

    test('#1163 passes a scope change alone, or with answers, and refuses an empty change or a bad scope', async () => {
        const h = amendHarness(true), scopePopulation = { description: 'Eight staff, laptops, one office.' };
        for (const responses of [[], [{ itemId, optionId: 'no', rationale: null }]]) {
            const body = amendBody(); body.payload = { responses, scopePopulation };
            expect((await h.handlers.handleRequest({ method: 'POST', body }, 'assessment-1/amend')).status).toBe(200);
            expect(h.service.amend).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ payload: { responses, scopePopulation } }));
        }
        for (const payload of [{ responses: [] }, { responses: [], scopePopulation: { description: '  ' } },
            { responses: [], scopePopulation: { description: 'x', extra: 1 } }, { responses: [], scopePopulation, other: 1 }, { scopePopulation }]) {
            const body = amendBody(); body.payload = payload;
            expectError(await h.handlers.handleRequest({ method: 'POST', body }, 'assessment-1/amend'), 400, 'ncsc_input_invalid');
        }
    });

    test('refuses a denied guard, GET, a cleared answer, the same assessment, a long key and extra fields', async () => {
        const h = amendHarness(true);
        h.guardMutation.mockReturnValueOnce(false);
        expectError(await h.handlers.handleRequest({ method: 'POST', body: amendBody() }, 'assessment-1/amend'), 403, 'ncsc_access_denied');
        const get = await h.handlers.handleRequest({ method: 'GET' }, 'assessment-1/amend');
        expect(get.status).toBe(405); expect(get.headers.Allow).toBe('POST');
        for (const change of [
            body => { body.payload.responses[0].optionId = null; },
            body => { body.assessmentId = 'assessment-1'; },
            body => { body.idempotencyKey = 'k'.repeat(101); },
            body => { body.extra = true; },
            body => { body.payload.responses = []; }]) {
            const body = amendBody(); change(body);
            expectError(await h.handlers.handleRequest({ method: 'POST', body }, 'assessment-1/amend'), 400, 'ncsc_input_invalid');
        }
        expect(h.service.amend).not.toHaveBeenCalled();
    });

    test('an enabled host must supply a service that can amend', () => {
        expect(() => createNcscAssessmentHandlers({ service: { list() {}, read() {}, execute() {} }, guardMutation: () => true, amendEnabled: true }))
            .toThrow(NcscAssessmentError);
        expect(() => createNcscAssessmentHandlers({ service: { list() {}, read() {}, execute() {} }, guardMutation: () => true, amendEnabled: 'yes' }))
            .toThrow(NcscAssessmentError);
    });
});

describe('live view reads (#948)', () => {
    function liveHarness(amendEnabled) {
        const service = { list: jest.fn(async () => ({ schemaVersion: 1, assessments: [], nextAfterAssessmentId: null })),
            read: jest.fn(), execute: jest.fn(), amend: jest.fn(),
            live: jest.fn(async (_request, selector) => ({ schemaVersion: 1, view: selector.view })) };
        return { service, handlers: createNcscAssessmentHandlers({ service, guardMutation: () => true, ...(amendEnabled ? { amendEnabled } : {}) }) };
    }
    test('current and history pass canonical selectors only when enabled', async () => {
        const h = liveHarness(true), request = { method: 'GET', query: { view: 'current' } };
        expect((await h.handlers.handleRequest(request, '')).status).toBe(200);
        expect(h.service.live).toHaveBeenLastCalledWith(request, { view: 'current', before: null });
        const history = { method: 'GET', query: { view: 'history', before: 'assessment-2' } };
        await h.handlers.handleRequest(history, '');
        expect(h.service.live).toHaveBeenLastCalledWith(history, { view: 'history', before: 'assessment-2' });
        expect(h.service.list).not.toHaveBeenCalled();
    });
    test('refuses a before on current, an unknown view and extra keys; off, a view query is refused like any unknown key', async () => {
        const h = liveHarness(true);
        for (const query of [{ view: 'current', before: 'a' }, { view: 'everything' }, { view: 'history', limit: '5' }]) {
            expectError(await h.handlers.handleRequest({ method: 'GET', query }, ''), 400, 'ncsc_input_invalid');
        }
        expect(h.service.live).not.toHaveBeenCalled();
        const off = liveHarness(false);
        expectError(await off.handlers.handleRequest({ method: 'GET', query: { view: 'current' } }, ''), 400, 'ncsc_input_invalid');
        expect(off.service.live).not.toHaveBeenCalled();
    });
});

test('#948 live view: the real handler and service compose, so canonical selectors survive every normalisation pass', async () => {
    const { createNcscAssessmentService, normaliseNcscLiveSelector } = require('../api/shared/ncscAssessmentService');
    const { createContext, createClock } = require('./fixtures/ncscAssessmentFixture');
    expect(normaliseNcscLiveSelector(normaliseNcscLiveSelector({ view: 'current' }))).toEqual({ view: 'current', before: null });
    expect(normaliseNcscLiveSelector(normaliseNcscLiveSelector({ view: 'history', before: 'a2' }))).toEqual({ view: 'history', before: 'a2' });
    const readNcscLive = jest.fn(async (_context, selector) => ({ schemaVersion: 1, selector }));
    const requestContext = { resolve: () => createContext({ tenantId: 'tenant-a', organisationId: 'organisation-a' }, createClock()) };
    const service = createNcscAssessmentService({ repository: { listNcscAssessments() {}, readNcscAssessment() {}, executeNcscAssessment() {},
        amendNcscAssessment() {}, readNcscLive }, requestContext });
    const handlers = createNcscAssessmentHandlers({ service, guardMutation: () => true, amendEnabled: true });
    for (const [query, selector] of [[{ view: 'current' }, { view: 'current', before: null }], [{ view: 'history' }, { view: 'history', before: null }],
        [{ view: 'history', before: 'a2' }, { view: 'history', before: 'a2' }]]) {
        const result = await handlers.handleRequest({ method: 'GET', query }, '');
        expect(result.status).toBe(200);
        expect(result.body.selector).toEqual(selector);
    }
});

// #948 extras: confirm answers as still true, and the daily score trend.
describe('confirm route and trend view (#948 extras)', () => {
    function confirmHarness(amendEnabled, withConfirm = true) {
        const service = { list: jest.fn(), read: jest.fn(), execute: jest.fn(), amend: jest.fn(),
            live: jest.fn(async (_request, selector) => ({ schemaVersion: 1, view: selector.view })),
            ...(withConfirm ? { confirm: jest.fn(async (_request, command) => ({ schemaVersion: 1, action: 'confirm', ...command })) } : {}) };
        const guardMutation = jest.fn(() => true);
        return { service, guardMutation, handlers: createNcscAssessmentHandlers({ service, guardMutation, ...(amendEnabled ? { amendEnabled } : {}) }) };
    }
    test('is a 404 unless enabled, and never reaches the service', async () => {
        const h = confirmHarness(false);
        expectError(await h.handlers.handleRequest({ method: 'POST', body: { schemaVersion: 1, itemIds: [itemId] } }, 'assessment-1/confirm'), 404, 'ncsc_not_found');
        expect(h.guardMutation).not.toHaveBeenCalled(); expect(h.service.confirm).not.toHaveBeenCalled();
    });
    test('when enabled, confirms the route assessment after the mutation guard with sorted unique answers', async () => {
        const h = confirmHarness(true), request = { method: 'POST', body: { schemaVersion: 1, itemIds: ['q2', 'q1'] } };
        const result = await h.handlers.handleRequest(request, 'assessment-1/confirm');
        expect(result.status).toBe(200);
        expect(h.guardMutation).toHaveBeenCalledWith(request);
        expect(h.service.confirm).toHaveBeenCalledWith(request, { assessmentId: 'assessment-1', itemIds: ['q1', 'q2'] });
    });
    test('accepts the longest assessment id (120 characters) on every suffix, and nothing longer', async () => {
        const h = confirmHarness(true), id = 'a'.repeat(120);
        const result = await h.handlers.handleRequest({ method: 'POST', body: { schemaVersion: 1, itemIds: ['q1'] } }, id + '/confirm');
        expect(result.status).toBe(200);
        expect(h.service.confirm).toHaveBeenCalledWith(expect.anything(), { assessmentId: id, itemIds: ['q1'] });
        expectError(await h.handlers.handleRequest({ method: 'POST', body: { schemaVersion: 1, itemIds: ['q1'] } }, id + 'a/confirm'), 404, 'ncsc_not_found');
    });
    test('refuses a denied guard, GET, no answers, duplicates, too many, a bad id, a missing version and extra fields', async () => {
        const h = confirmHarness(true);
        h.guardMutation.mockReturnValueOnce(false);
        expectError(await h.handlers.handleRequest({ method: 'POST', body: { schemaVersion: 1, itemIds: ['q1'] } }, 'assessment-1/confirm'), 403, 'ncsc_access_denied');
        const get = await h.handlers.handleRequest({ method: 'GET' }, 'assessment-1/confirm');
        expect(get.status).toBe(405); expect(get.headers.Allow).toBe('POST');
        for (const body of [{ schemaVersion: 1, itemIds: [] }, { schemaVersion: 1, itemIds: ['q1', 'q1'] },
            { schemaVersion: 1, itemIds: Array.from({ length: 201 }, (_, index) => 'q' + index) }, { schemaVersion: 1, itemIds: ['../q'] },
            { itemIds: ['q1'] }, { schemaVersion: 2, itemIds: ['q1'] }, { schemaVersion: 1, itemIds: ['q1'], extra: true }, { schemaVersion: 1, itemIds: 'q1' }]) {
            expectError(await h.handlers.handleRequest({ method: 'POST', body }, 'assessment-1/confirm'), 400, 'ncsc_input_invalid');
        }
        expect(h.service.confirm).not.toHaveBeenCalled();
        const without = confirmHarness(true, false);
        expectError(await without.handlers.handleRequest({ method: 'POST', body: { schemaVersion: 1, itemIds: ['q1'] } }, 'assessment-1/confirm'), 404, 'ncsc_not_found');
    });
    test('the trend view passes a canonical selector; a before is refused', async () => {
        const h = confirmHarness(true), request = { method: 'GET', query: { view: 'trend' } };
        expect((await h.handlers.handleRequest(request, '')).status).toBe(200);
        expect(h.service.live).toHaveBeenLastCalledWith(request, { view: 'trend', before: null });
        expectError(await h.handlers.handleRequest({ method: 'GET', query: { view: 'trend', before: 'a' } }, ''), 400, 'ncsc_input_invalid');
        const { normaliseNcscLiveSelector } = require('../api/shared/ncscAssessmentService');
        expect(normaliseNcscLiveSelector(normaliseNcscLiveSelector({ view: 'trend' }))).toEqual({ view: 'trend', before: null });
    });
});

describe('downloadable assessment report (#1041)', () => {
    const { evaluateAssessment, serialiseAssessmentEvaluation } = require('../api/shared/assessmentEngine/assessmentEvaluator');
    const { createFrameworkRegistry } = require('../api/shared/assessmentEngine/frameworkProfileRegistry');
    const { createAcceptedNcscFrameworkProfile } = require('../api/shared/assessmentEngine/ncscAcceptedFrameworkProfile');
    const fixture = require('./fixtures/ncscAcceptedEvaluation.json');
    const evaluation = JSON.parse(serialiseAssessmentEvaluation(evaluateAssessment(JSON.parse(JSON.stringify(fixture.input)),
        { registry: createFrameworkRegistry([createAcceptedNcscFrameworkProfile()]) })));
    const NOW = Date.parse('2026-12-05T11:30:00.000Z');
    const submitted = () => ({ schemaVersion: 1, organisationName: 'Studio <One> & Co', assessment: { assessmentId: 'assessment-1', status: 'submitted',
        submission: { revision: 2, submittedAt: evaluation.provenance.scoreAsOf, responseSetSha256: 'a'.repeat(64), evaluation } } });
    function reportHarness(options = { reportEnabled: true, now: () => NOW }) {
        const h = harness();
        h.service.read.mockImplementation(async () => submitted());
        return { ...h, handlers: createNcscAssessmentHandlers({ service: h.service, guardMutation: h.guardMutation, ...options }) };
    }

    test('flag off: the report route is unknown and nothing is read', async () => {
        const h = harness();
        expectError(await h.handlers.handleRequest({ method: 'GET' }, 'assessment-1/report'), 404, 'ncsc_not_found');
        expect(h.service.read).not.toHaveBeenCalled();
    });

    test('flag on: GET returns a sandboxed HTML attachment from the stored evaluation', async () => {
        const h = reportHarness(), request = { method: 'GET' };
        const result = await h.handlers.handleRequest(request, 'assessment-1/report');
        expect(result.status).toBe(200); expect(result.isRaw).toBe(true);
        expect(h.service.read).toHaveBeenCalledWith(request, { assessmentId: 'assessment-1' }, true);
        expect(result.body).toContain('<span>Organisation</span><strong>Studio &lt;One&gt; &amp; Co</strong>');
        expect(h.guardMutation).not.toHaveBeenCalled();
        expect(result.headers).toMatchObject({ 'Content-Type': 'text/html; charset=utf-8',
            'Content-Disposition': 'attachment; filename="no-fries-assessment-report-2026-12-06.html"',
            'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
            'Cache-Control': 'private, no-store, max-age=0' });
        expect(result.body).toMatch(/^<!doctype html>/);
        expect(result.body).toContain('SELF-ASSESSMENT · NOT INDEPENDENTLY VERIFIED');
        expect(result.body).toContain('2026-12-05T11:30:00.000Z');
        expect(result.body).not.toMatch(/<script|<a |<form/i);
    });

    test('an assessment without a submission has no report', async () => {
        const h = reportHarness();
        h.service.read.mockImplementation(async () => ({ schemaVersion: 1, assessment: { assessmentId: 'assessment-1', submission: null } }));
        expectError(await h.handlers.handleRequest({ method: 'GET' }, 'assessment-1/report'), 404, 'ncsc_report_unavailable');
    });

    test('read refusals pass through as their existing codes', async () => {
        const h = reportHarness();
        h.service.read.mockRejectedValueOnce(new TenantRequestContextError('denied'));
        expectError(await h.handlers.handleRequest({ method: 'GET' }, 'assessment-1/report'), 403, 'ncsc_access_denied');
        h.service.read.mockRejectedValueOnce(new NcscAssessmentError('ncsc_access_denied', 403));
        expectError(await h.handlers.handleRequest({ method: 'GET' }, 'assessment-1/report'), 403, 'ncsc_access_denied');
        h.service.read.mockRejectedValueOnce(new NcscAssessmentError('ncsc_not_found', 404));
        expectError(await h.handlers.handleRequest({ method: 'GET' }, 'assessment-1/report'), 404, 'ncsc_not_found');
    });

    test('POST, a query, and a clock before the assessment date all fail closed', async () => {
        const h = reportHarness();
        const post = await h.handlers.handleRequest({ method: 'POST', body: {} }, 'assessment-1/report');
        expect(post.status).toBe(405); expect(post.headers.Allow).toBe('GET');
        expectError(await h.handlers.handleRequest({ method: 'GET', query: { x: '1' } }, 'assessment-1/report'), 400, 'ncsc_input_invalid');
        const early = reportHarness({ reportEnabled: true, now: () => Date.parse('2000-01-01T00:00:00.000Z') });
        expectError(await early.handlers.handleRequest({ method: 'GET' }, 'assessment-1/report'), 503, 'ncsc_unavailable');
    });

    test.each([['true'], [1], [null]])('rejects a non-boolean reportEnabled %p', value => {
        const h = harness();
        expect(() => createNcscAssessmentHandlers({ service: h.service, guardMutation: h.guardMutation, reportEnabled: value })).toThrow();
    });
});

test('#632 review only accepts a deliberate draft, with the original assessment guard', async () => {
    const h = harness(), path = 'assessment-1/reviewed';
    h.service.reviewAnswer = jest.fn(async () => ({ saved: 'mfa', version: 1 }));
    h.service.reviewed = jest.fn(async () => ({ answers: [] }));
    const valid = { revisionSha256: 'a'.repeat(64), id: 'mfa', answer: 'We need to check.', reviewed: true, reuse: false, expectedVersion: 0 };
    const send = body => h.handlers.handleRequest({ method: 'POST', body }, path);
    const read = await h.handlers.handleRequest({ method: 'GET' }, path);
    expect(read.body).toEqual({ answers: [] });
    expect(read.headers['Cache-Control']).toContain('no-store');
    expect(h.guardMutation).not.toHaveBeenCalled();
    h.guardMutation.mockReturnValueOnce(false);
    expectError(await send(valid), 403, 'ncsc_access_denied');
    for (const invalid of [{ reviewed: false }, { answer: ' ' }, { answer: 'x'.repeat(1001) }, { reuse: 'yes' },
        { revisionSha256: 'not-a-revision' }, { expectedVersion: -1 }, { reviewedAt: 'today' }, { organisationId: 'other' }]) {
        expectError(await send({ ...valid, ...invalid }), 400, 'ncsc_input_invalid');
    }
    expect(h.service.reviewAnswer).not.toHaveBeenCalled();
    expect((await send(valid)).body).toEqual({ saved: 'mfa', version: 1 });
    expect(h.service.reviewAnswer).toHaveBeenCalledWith(expect.anything(), { ...valid, assessmentId: 'assessment-1' });
    expect(h.service.execute).not.toHaveBeenCalled();
});
