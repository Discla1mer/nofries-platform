'use strict';

const { types } = require('node:util');
const { requireTenantRequestContext } = require('./appLifecycle/tenantRequestContext');
const { getAssessmentProgress } = require('./assessmentLifecycle/assessmentDomain');
const { serialiseAssessmentEvaluation } = require('./assessmentEngine/assessmentEvaluator');
const { knownNcscQuestionOptions, maximumNcscResponses, readableNcscProfileContext } = require('./assessmentEngine/ncscProfileSet');

const MAX_INPUT_BYTES = 64 * 1024;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;

class NcscAssessmentError extends Error {
    constructor(code, statusCode = 400) {
        super(code);
        this.name = 'NcscAssessmentError';
        this.code = code;
        this.statusCode = statusCode;
    }
}
function fail(code = 'ncsc_input_invalid', statusCode = 400) {
    throw new NcscAssessmentError(code, statusCode);
}

// Detach before any awaited request-context or database adapter. Inspect data
// descriptors without invoking accessors, Proxy traps, toJSON or iterators.
function detachInput(value) {
    let bytes = 0, nodes = 0;
    const active = new Set();
    function count(amount) {
        bytes += amount;
        if (bytes > MAX_INPUT_BYTES) fail('ncsc_request_too_large', 413);
    }
    function string(value) {
        if (value.length > MAX_INPUT_BYTES) fail('ncsc_request_too_large', 413);
        count(Buffer.byteLength(JSON.stringify(value), 'utf8'));
        return value;
    }
    function visit(value, depth) {
        if (++nodes > 4096 || depth > 16) fail();
        if (value === null) { count(4); return null; }
        if (typeof value === 'string') return string(value);
        if (typeof value === 'boolean') { count(value ? 4 : 5); return value; }
        if (typeof value === 'number') {
            if (!Number.isFinite(value) || Object.is(value, -0)) fail();
            count(String(value).length);
            return value;
        }
        if (!value || typeof value !== 'object' || types.isProxy(value) || active.has(value)) fail();
        const array = Array.isArray(value);
        if (array ? Object.getPrototypeOf(value) !== Array.prototype
            : ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail();
        const keys = Reflect.ownKeys(value);
        if (keys.length > 4096) fail();
        active.add(value);
        let result;
        if (array) {
            const length = Object.getOwnPropertyDescriptor(value, 'length').value;
            if (length > 4096 || keys.length !== length + 1) fail();
            count(2 + Math.max(0, length - 1));
            result = [];
            for (let i = 0; i < length; i += 1) {
                const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
                if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) fail();
                result.push(visit(descriptor.value, depth + 1));
            }
        } else {
            count(2 + Math.max(0, keys.length - 1));
            result = Object.create(null);
            for (const key of keys) {
                if (typeof key !== 'string') fail();
                const descriptor = Object.getOwnPropertyDescriptor(value, key);
                if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) fail();
                string(key); count(1);
                result[key] = visit(descriptor.value, depth + 1);
            }
        }
        active.delete(value);
        return result;
    }
    return visit(value, 0);
}
function record(value, required) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
    const keys = Object.keys(value);
    if (keys.length !== required.length || keys.some(key => !required.includes(key))) fail();
    return value;
}
function identifier(value) {
    if (typeof value !== 'string' || !ID.test(value)) fail();
    return value;
}
function text(value) {
    if (typeof value !== 'string' || value.length > 4000 || !value.trim()) fail();
    // PostgreSQL JSONB cannot retain NUL or an unpaired UTF-16 surrogate.
    // Inspect code units without normalizing text or changing its length bound.
    for (let index = 0; index < value.length; index += 1) {
        const unit = value.charCodeAt(index);
        if (unit === 0 || (unit >= 0xdc00 && unit <= 0xdfff)) fail();
        if (unit >= 0xd800 && unit <= 0xdbff) {
            const trailing = value.charCodeAt(++index);
            if (!(trailing >= 0xdc00 && trailing <= 0xdfff)) fail();
        }
    }
    return value;
}
function revision(value) {
    if (!Number.isSafeInteger(value) || value < 0 || Object.is(value, -0)) fail();
    return value;
}
function freeze(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.values(value).forEach(freeze);
        Object.freeze(value);
    }
    return value;
}

function normaliseNcscCommand(input) {
    return normaliseAssessmentWrite(input, maximumNcscResponses, knownNcscQuestionOptions);
}

function normaliseAssessmentWrite(input, maximumResponses, questionOptions) {
    const row = record(detachInput(input), ['assessmentId', 'action', 'idempotencyKey', 'expectedRevision', 'payload']);
    const assessmentId = identifier(row.assessmentId), idempotencyKey = identifier(row.idempotencyKey);
    let payload;
    if (row.action === 'create') {
        if (row.expectedRevision !== null) fail();
        const source = record(row.payload, ['scopePopulation']);
        const population = record(source.scopePopulation, ['description']);
        payload = { scopePopulation: { description: text(population.description) } };
    } else if (row.action === 'save') {
        revision(row.expectedRevision);
        const source = record(row.payload, ['responses']);
        if (!Array.isArray(source.responses) || !source.responses.length ||
            source.responses.length > maximumResponses()) fail();
        const responses = source.responses.map(value => {
            const answer = record(value, ['itemId', 'optionId', 'rationale']);
            const itemId = identifier(answer.itemId);
            // Shape only: the store checks each answer against the assessment's own profile.
            const options = questionOptions(itemId);
            if (!options) fail();
            const optionId = answer.optionId === null ? null : identifier(answer.optionId);
            let rationale = null;
            if (optionId !== null) {
                const option = options.get(optionId);
                if (!option) fail();
                if (!option.applicable) rationale = { text: text(record(answer.rationale, ['text']).text) };
                else if (answer.rationale !== null) fail();
            } else if (answer.rationale !== null) fail();
            return { itemId, optionId, rationale };
        });
        if (new Set(responses.map(item => item.itemId)).size !== responses.length) fail();
        responses.sort((a, b) => a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0);
        payload = { responses };
    } else if (row.action === 'submit') {
        revision(row.expectedRevision);
        record(row.payload, []);
        payload = {};
    } else fail();
    return freeze({ assessmentId, action: row.action, idempotencyKey, expectedRevision: row.expectedRevision, payload });
}

// #948 live assessment: change answers on a submitted assessment. The server
// seals a new assessment (assessmentId) carrying the earlier one's scope and
// answers with these changes, and records that it supersedes the earlier one.
// #1163: a new scope may replace the earlier one; on an unsealed draft that is
// the only change allowed, and the successor stays an unsealed draft.
// expectedRevision is the superseded assessment's current revision. The key is
// shorter than a write key because each of the three sealed steps derives its
// own key from it.
function normaliseNcscAmend(input) {
    const row = record(detachInput(input), ['supersedesAssessmentId', 'assessmentId', 'idempotencyKey', 'expectedRevision', 'payload']);
    const supersedesAssessmentId = identifier(row.supersedesAssessmentId);
    // #1163: the payload may also carry a new scope. A scope change alone sends no
    // answers. Normalised output names scopePopulation only when it is given.
    if (!row.payload || typeof row.payload !== 'object' || Array.isArray(row.payload)) fail();
    const keys = Object.keys(row.payload);
    if (!keys.includes('responses') || keys.some(key => !['responses', 'scopePopulation'].includes(key))) fail();
    const scopeSource = Object.hasOwn(row.payload, 'scopePopulation') ? row.payload.scopePopulation : null;
    const scopePopulation = scopeSource === null ? null
        : { description: text(record(scopeSource, ['description']).description) };
    let save;
    if (scopePopulation && Array.isArray(row.payload.responses) && !row.payload.responses.length) {
        save = { assessmentId: identifier(row.assessmentId), idempotencyKey: identifier(row.idempotencyKey),
            expectedRevision: revision(row.expectedRevision), payload: { responses: [] } };
    } else {
        save = normaliseNcscCommand({ assessmentId: row.assessmentId, action: 'save', idempotencyKey: row.idempotencyKey,
            expectedRevision: row.expectedRevision, payload: { responses: row.payload.responses } });
    }
    if (save.assessmentId === supersedesAssessmentId || save.idempotencyKey.length > 100 ||
        save.payload.responses.some(response => response.optionId === null)) fail();
    return freeze({ supersedesAssessmentId, assessmentId: save.assessmentId, idempotencyKey: save.idempotencyKey,
        expectedRevision: save.expectedRevision, payload: scopePopulation ? { responses: save.payload.responses, scopePopulation } : { responses: save.payload.responses } });
}

// #948: the live view. `current` is the newest sealed assessment that nothing
// supersedes, with any newer unsealed draft; `history` walks its chain of
// changes, newest first, optionally from an earlier link (`before`).
function normaliseNcscLiveSelector(input) {
    const row = detachInput(input);
    if (!row || typeof row !== 'object' || Array.isArray(row)) fail();
    const keys = Object.keys(row);
    // Idempotent: the canonical { view: 'current', before: null } normalises to itself.
    if (row.view === 'current') {
        if (keys.some(key => !['view', 'before'].includes(key)) || (Object.hasOwn(row, 'before') && row.before !== null)) fail();
        return freeze({ view: 'current', before: null });
    }
    // #948 extras: the daily score trend of the current assessment's profile.
    if (row.view === 'trend') {
        if (keys.some(key => !['view', 'before'].includes(key)) || (Object.hasOwn(row, 'before') && row.before !== null)) fail();
        return freeze({ view: 'trend', before: null });
    }
    if (row.view !== 'history' || keys.some(key => !['view', 'before'].includes(key))) fail();
    return freeze({ view: 'history', before: row.before === undefined || row.before === null ? null : identifier(row.before) });
}

// #948 extras: confirm answers of the current assessment as still true, without
// changing them. At most one category's worth is expected; 200 bounds a request.
function normaliseNcscConfirm(input) {
    const row = record(detachInput(input), ['assessmentId', 'itemIds']);
    const assessmentId = identifier(row.assessmentId);
    if (!Array.isArray(row.itemIds) || row.itemIds.length < 1 || row.itemIds.length > 200) fail();
    const itemIds = row.itemIds.map(identifier);
    if (new Set(itemIds).size !== itemIds.length) fail();
    return freeze({ assessmentId, itemIds: freeze([...itemIds].sort()) });
}

// #1008: one review decision on a Not applicable answer of a submitted assessment.
function normaliseNcscApplicabilityDecision(input) {
    const row = record(detachInput(input), ['assessmentId', 'itemId', 'decision']);
    if (!['approved', 'rejected'].includes(row.decision)) fail();
    return freeze({ assessmentId: identifier(row.assessmentId), itemId: identifier(row.itemId), decision: row.decision });
}

function normaliseNcscPage(input) {
    const row = record(detachInput(input), ['limit', 'afterAssessmentId']);
    if (!Number.isSafeInteger(row.limit) || row.limit < 1 || row.limit > 100) fail();
    return freeze({ limit: row.limit, afterAssessmentId: row.afterAssessmentId === null
        ? null : identifier(row.afterAssessmentId) });
}
function normaliseReviewedAnswer(input) {
    const row = record(detachInput(input), ['assessmentId', 'revisionSha256', 'id', 'answer', 'expectedVersion', 'reviewed', 'reuse']);
    identifier(row.assessmentId); revision(row.expectedVersion); text(row.answer); identifier(row.id);
    if (row.reviewed !== true || typeof row.reuse !== 'boolean' || typeof row.revisionSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(row.revisionSha256) ||
        row.answer.length > 1000 || row.answer.trim() !== row.answer || /[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(row.answer)) fail();
    return freeze(row);
}
function normaliseNcscSelector(input) {
    const row = record(detachInput(input), ['assessmentId']);
    return freeze({ assessmentId: identifier(row.assessmentId) });
}
function requireNcscContext(input) {
    let context;
    try { context = requireTenantRequestContext(input); }
    catch { fail('ncsc_access_denied', 403); }
    if (!ID.test(context.scope.tenantId) || !ID.test(context.scope.organisationId)) {
        fail('ncsc_selected_scope_unsupported', 400);
    }
    return context;
}

// The durable adapter validates ownership, record hashes and submitted evaluator
// output before projection. These named public fields never include raw state.
function registryFor(state) {
    const context = readableNcscProfileContext(state.profileRef);
    if (!context) fail('ncsc_unavailable', 503);
    return context.registry;
}
function projectNcscSummary({ envelope, revisionSha256 }) {
    const state = envelope.state;
    // Keep a full 100-row page within the browser's bounded response budget.
    // Slice by code point so a label never ends in half an emoji/surrogate pair.
    const scopeCharacters = Array.from(envelope.scopePopulation.body.description);
    const scopeDescription = scopeCharacters.length > 160
        ? scopeCharacters.slice(0, 160).join('') + '…' : scopeCharacters.join('');
    return freeze({ assessmentId: state.assessmentId, moduleId: state.moduleId,
        profileRef: { frameworkId: state.profileRef.frameworkId, frameworkVersion: state.profileRef.frameworkVersion,
            profileId: state.profileRef.profileId, profileVersion: state.profileRef.profileVersion,
            catalogueSha256: state.profileRef.catalogueSha256, sourceCatalogueSha256: state.profileRef.sourceCatalogueSha256 },
        status: state.status, revision: state.revision, revisionSha256,
        createdAt: state.createdAt, updatedAt: state.updatedAt,
        scopePopulation: { description: scopeDescription },
        progress: getAssessmentProgress(state, registryFor(state)) });
}
function projectNcscDetail({ envelope, revisionSha256 }) {
    const summary = projectNcscSummary({ envelope, revisionSha256 }), state = envelope.state;
    const rationales = new Map(envelope.rationales.map(item => [item.itemId, item]));
    return freeze({ assessmentId: summary.assessmentId, moduleId: summary.moduleId, profileRef: summary.profileRef,
        status: summary.status, revision: summary.revision, revisionSha256: summary.revisionSha256,
        createdAt: summary.createdAt, updatedAt: summary.updatedAt, progress: summary.progress,
        scopePopulation: { description: envelope.scopePopulation.body.description },
        responses: state.responses.map(item => ({ itemId: item.itemId, optionId: item.optionId,
            rationale: item.applicabilityRationaleSha256 === null ? null
                : { text: rationales.get(item.itemId).body.text } })),
        submission: state.submission === null ? null : {
            revision: state.submission.revision, submittedAt: state.submission.submittedAt,
            responseSetSha256: state.submission.responseSetSha256,
            evaluation: JSON.parse(serialiseAssessmentEvaluation(envelope.submission.evaluation))
        } });
}

function createNcscAssessmentService(adapters) {
    if (!adapters || typeof adapters !== 'object' || types.isProxy(adapters) || Array.isArray(adapters) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(adapters))) fail();
    const descriptors = Object.getOwnPropertyDescriptors(adapters), keys = Reflect.ownKeys(adapters);
    if (keys.length !== 2 || keys.some(key => !['repository', 'requestContext'].includes(key) ||
        !Object.hasOwn(descriptors[key], 'value') || !descriptors[key].enumerable)) fail();
    const repository = descriptors.repository.value, requestContext = descriptors.requestContext.value;
    if (!repository || !requestContext || typeof requestContext.resolve !== 'function' ||
        ['listNcscAssessments', 'readNcscAssessment', 'executeNcscAssessment']
            .some(key => typeof repository[key] !== 'function')) fail();
    const resolve = requestContext.resolve.bind(requestContext);
    const list = repository.listNcscAssessments.bind(repository), read = repository.readNcscAssessment.bind(repository),
        execute = repository.executeNcscAssessment.bind(repository);
    const amend = typeof repository.amendNcscAssessment === 'function' ? repository.amendNcscAssessment.bind(repository) : null;
    const live = typeof repository.readNcscLive === 'function' ? repository.readNcscLive.bind(repository) : null;
    const confirm = typeof repository.confirmNcscAnswers === 'function' ? repository.confirmNcscAnswers.bind(repository) : null;
    const readReview = typeof repository.readNcscApplicability === 'function' ? repository.readNcscApplicability.bind(repository) : null;
    const decide = typeof repository.decideNcscApplicability === 'function' ? repository.decideNcscApplicability.bind(repository) : null;
    async function context(request) { return requireNcscContext(await resolve(request)); }
    return Object.freeze({
        async list(request, input) {
            const page = normaliseNcscPage(input);
            return list(await context(request), page);
        },
        async read(request, input, forReport) {
            const selector = normaliseNcscSelector(input);
            return read(await context(request), selector, ...(forReport === true ? [true] : []));
        },
        async execute(request, input) {
            const command = normaliseNcscCommand(input);
            return execute(await context(request), command);
        },
        async amend(request, input) {
            const command = normaliseNcscAmend(input);
            if (!amend) fail('ncsc_not_found', 404);
            return amend(await context(request), command);
        },
        async live(request, input) {
            const selector = normaliseNcscLiveSelector(input);
            if (!live) fail('ncsc_not_found', 404);
            return live(await context(request), selector);
        },
        async confirm(request, input) {
            const command = normaliseNcscConfirm(input);
            if (!confirm) fail('ncsc_not_found', 404);
            return confirm(await context(request), command);
        },
        async reviewed(request, input) {
            const selector = normaliseNcscSelector(input);
            return repository.readReviewedAnswers(await context(request), selector);
        },
        async reviewAnswer(request, input) {
            const command = normaliseReviewedAnswer(input);
            return repository.saveReviewedAnswer(await context(request), command);
        },
        // #1008: the Not applicable answers of a submitted assessment and their reviews.
        async applicability(request, input) {
            const selector = normaliseNcscSelector(input);
            if (!readReview) fail('ncsc_not_found', 404);
            return readReview(await context(request), selector);
        },
        async decideApplicability(request, input) {
            const command = normaliseNcscApplicabilityDecision(input);
            if (!decide) fail('ncsc_not_found', 404);
            return decide(await context(request), command);
        }
    });
}

module.exports = { normaliseReviewedAnswer, normaliseAssessmentWrite, NcscAssessmentError, normaliseNcscCommand, normaliseNcscAmend, normaliseNcscLiveSelector, normaliseNcscConfirm, normaliseNcscPage,
    normaliseNcscApplicabilityDecision, normaliseNcscSelector, requireNcscContext, projectNcscSummary, projectNcscDetail, createNcscAssessmentService };
