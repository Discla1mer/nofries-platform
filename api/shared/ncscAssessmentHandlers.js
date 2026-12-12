'use strict';

const { types } = require('node:util');
const { apiSecurityHeaders } = require('./securityHeaders');
const { TenantRequestContextError } = require('./appLifecycle/tenantRequestContext');
const { renderSubmittedAssessmentReportHtml } = require('./reporting/boardReportPreview');
const { NcscAssessmentError, normaliseNcscCommand, normaliseNcscAmend, normaliseNcscLiveSelector, normaliseNcscConfirm, normaliseNcscPage,
    normaliseReviewedAnswer, normaliseNcscApplicabilityDecision, normaliseNcscSelector } = require('./ncscAssessmentService');

const PUBLIC_ERRORS = Object.freeze({
    ncsc_input_invalid: 400, ncsc_selected_scope_unsupported: 400, ncsc_access_denied: 403,
    ncsc_not_found: 404, ncsc_report_unavailable: 404, ncsc_method_not_allowed: 405, ncsc_request_too_large: 413,
    ncsc_revision_conflict: 409, ncsc_idempotency_conflict: 409, ncsc_state_conflict: 409,
    ncsc_quota_exceeded: 409, ncsc_submission_unavailable: 409,
    // #1008 step 2: the change gives a reviewer-rejected Not applicable answer its rejected reason again.
    ncsc_not_applicable_rejected: 409, ncsc_unavailable: 503, ncsc_outcome_ambiguous: 503
});
function invalid() { throw new NcscAssessmentError('ncsc_input_invalid', 400); }
function record(value, required, optional = []) {
    if (!value || typeof value !== 'object' || types.isProxy(value) || Array.isArray(value) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid();
    const keys = Reflect.ownKeys(value), allowed = [...required, ...optional];
    if (keys.length > allowed.length) invalid();
    const descriptors = Object.getOwnPropertyDescriptors(value);
    if (keys.some(key => !allowed.includes(key) || !Object.hasOwn(descriptors[key], 'value') ||
        !descriptors[key].enumerable) || required.some(key => !Object.hasOwn(descriptors, key))) invalid();
    return Object.fromEntries(keys.map(key => [key, descriptors[key].value]));
}
function requestField(request, key) {
    if (!request || typeof request !== 'object' || types.isProxy(request)) invalid();
    const descriptor = Object.getOwnPropertyDescriptor(request, key);
    if (!descriptor) return undefined;
    if (!Object.hasOwn(descriptor, 'value')) invalid();
    return descriptor.value;
}
function response(status, body, headers = {}) {
    return { status, headers: apiSecurityHeaders({ 'Content-Type': 'application/json; charset=utf-8', ...headers }),
        body, isRaw: false };
}
function errorResponse(error) {
    if (error instanceof TenantRequestContextError) return response(403, { code: 'ncsc_access_denied' });
    const code = error instanceof NcscAssessmentError && Object.hasOwn(PUBLIC_ERRORS, error.code)
        ? error.code : 'ncsc_unavailable';
    return response(PUBLIC_ERRORS[code], { code });
}
// #1041: the signed-in reader's own submitted assessment as a standalone HTML
// attachment. Inline styles only; the sandbox blocks scripts, forms and links.
function reportResponse(result, now) {
    const detail = result && result.schemaVersion === 1 ? result.assessment : null;
    if (!detail || !detail.submission || !detail.submission.evaluation) throw new NcscAssessmentError('ncsc_report_unavailable', 404);
    const generatedAt = new Date(now()).toISOString();
    const html = renderSubmittedAssessmentReportHtml(detail.submission.evaluation, { generatedAt }, result.organisationName);
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland', year: 'numeric', month: '2-digit', day: '2-digit' })
        .format(new Date(generatedAt));
    return Object.freeze({ status: 200, body: html, isRaw: true, headers: Object.freeze(apiSecurityHeaders({
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Disposition': `attachment; filename="no-fries-assessment-report-${day}.html"`,
        'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
        'Cache-Control': 'private, no-store, max-age=0', 'Cross-Origin-Resource-Policy': 'same-origin' })) });
}
function routeSelection(relativeRoute, amendEnabled, reviewEnabled, reportEnabled) {
    if (relativeRoute === '') return { kind: 'collection', allow: 'GET, POST' };
    if (typeof relativeRoute !== 'string' || relativeRoute.length > 134) return null; // a 120-character id plus '/applicability'
    const match = /^([A-Za-z0-9][A-Za-z0-9._:-]{0,119})(?:\/(save|submit|amend|confirm|applicability|reviewed|report))?$/.exec(relativeRoute);
    if (!match || (['amend', 'confirm'].includes(match[2]) && !amendEnabled) || (match[2] === 'applicability' && !reviewEnabled) ||
        (match[2] === 'report' && !reportEnabled)) return null;
    if (match[2] === 'reviewed') return { assessmentId: match[1], kind: 'reviewed', allow: 'GET, POST' };
    if (match[2] === 'report') return { assessmentId: match[1], kind: 'report', allow: 'GET' };
    // #1008: GET lists the Not applicable answers and their reviews; POST records one decision.
    if (match[2] === 'applicability') return { assessmentId: match[1], kind: 'applicability', allow: 'GET, POST' };
    return { assessmentId: match[1], kind: match[2] || 'item', allow: match[2] ? 'POST' : 'GET' };
}
function page(query) {
    const values = record(query, [], ['limit', 'afterAssessmentId']);
    let limit = 50;
    if (Object.hasOwn(values, 'limit')) {
        if (typeof values.limit !== 'string' || !/^(?:[1-9][0-9]?|100)$/.test(values.limit)) invalid();
        limit = Number(values.limit);
    }
    return normaliseNcscPage({ limit,
        afterAssessmentId: Object.hasOwn(values, 'afterAssessmentId') ? values.afterAssessmentId : null });
}
function mutationCommand(request, selected) {
    const suppliedQuery = requestField(request, 'query');
    record(suppliedQuery === undefined ? {} : suppliedQuery, []);
    if (selected.kind === 'reviewed') {
        const body = record(requestField(request, 'body'), ['revisionSha256', 'id', 'answer', 'expectedVersion', 'reviewed', 'reuse']);
        return normaliseReviewedAnswer({ assessmentId: selected.assessmentId, ...body });
    }
    if (selected.kind === 'applicability') {
        const envelope = record(requestField(request, 'body'), ['schemaVersion', 'itemId', 'decision']);
        if (envelope.schemaVersion !== 1) invalid();
        return normaliseNcscApplicabilityDecision({ assessmentId: selected.assessmentId, itemId: envelope.itemId, decision: envelope.decision });
    }
    if (selected.kind === 'confirm') {
        // #948 extras: the route names the current assessment; the body names its answers.
        const envelope = record(requestField(request, 'body'), ['schemaVersion', 'itemIds']);
        if (envelope.schemaVersion !== 1) invalid();
        return normaliseNcscConfirm({ assessmentId: selected.assessmentId, itemIds: envelope.itemIds });
    }
    if (selected.kind === 'amend') {
        // #948: the route names the superseded assessment; the body names the new one.
        const envelope = record(requestField(request, 'body'), ['assessmentId', 'idempotencyKey', 'expectedRevision', 'payload']);
        return normaliseNcscAmend({ supersedesAssessmentId: selected.assessmentId, assessmentId: envelope.assessmentId,
            idempotencyKey: envelope.idempotencyKey, expectedRevision: envelope.expectedRevision, payload: envelope.payload });
    }
    const create = selected.kind === 'collection';
    const envelope = record(requestField(request, 'body'), create
        ? ['assessmentId', 'idempotencyKey', 'expectedRevision', 'payload']
        : ['idempotencyKey', 'expectedRevision', 'payload']);
    return normaliseNcscCommand({ assessmentId: create ? envelope.assessmentId : selected.assessmentId,
        action: create ? 'create' : selected.kind, idempotencyKey: envelope.idempotencyKey,
        expectedRevision: envelope.expectedRevision, payload: envelope.payload });
}

/** Dormant source adapter. The separately composed host supplies both branded
 * request context and its complete browser mutation/CSRF policy. No route,
 * environment, session or permissive mutation policy is installed here.
 */
function createNcscAssessmentHandlers(adapters) {
    const { service, guardMutation, amendEnabled = false, reviewEnabled = false, reportEnabled = false, now = Date.now } =
        record(adapters, ['service', 'guardMutation'], ['amendEnabled', 'reviewEnabled', 'reportEnabled', 'now']);
    if (!service || typeof guardMutation !== 'function' || typeof amendEnabled !== 'boolean' || typeof reviewEnabled !== 'boolean' ||
        typeof reportEnabled !== 'boolean' || typeof now !== 'function' ||
        (reviewEnabled && (typeof service.applicability !== 'function' || typeof service.decideApplicability !== 'function')) ||
        ['list', 'read', 'execute'].some(key => typeof service[key] !== 'function') ||
        (amendEnabled && typeof service.amend !== 'function')) invalid();
    const confirm = amendEnabled && typeof service.confirm === 'function' ? service.confirm.bind(service) : null;
    const list = service.list.bind(service), read = service.read.bind(service), execute = service.execute.bind(service);
    const amend = amendEnabled ? service.amend.bind(service) : null;
    const live = amendEnabled && typeof service.live === 'function' ? service.live.bind(service) : null;
    return Object.freeze({
        async handleRequest(request, relativeRoute) {
            const selected = routeSelection(relativeRoute, amendEnabled, reviewEnabled, reportEnabled);
            if (!selected) return response(404, { code: 'ncsc_not_found' });
            try {
                const method = requestField(request, 'method');
                if (!selected.allow.split(', ').includes(method)) {
                    return response(405, { code: 'ncsc_method_not_allowed' }, { Allow: selected.allow });
                }
                if (method === 'POST') {
                    // Retain initial intent before the trusted guard can await or
                    // mutate its host request. Denial still takes precedence over
                    // a captured input failure, and no service runs before approval.
                    let command, parseError;
                    try { command = mutationCommand(request, selected); } catch (error) { parseError = error; }
                    let allowed = false;
                    try { allowed = await guardMutation(request); } catch { /* Fail closed without exposing the guard. */ }
                    if (allowed !== true) return response(403, { code: 'ncsc_access_denied' });
                    if (parseError) throw parseError;
                    if (selected.kind === 'reviewed') return response(200, await service.reviewAnswer(request, command));
                    if (selected.kind === 'amend') return response(200, await amend(request, command));
                    if (selected.kind === 'applicability') return response(200, await service.decideApplicability(request, command));
                    if (selected.kind === 'confirm') {
                        if (!confirm) return response(404, { code: 'ncsc_not_found' });
                        return response(200, await confirm(request, command));
                    }
                    return response(selected.kind === 'collection' ? 201 : 200, await execute(request, command));
                }
                const suppliedQuery = requestField(request, 'query');
                const query = suppliedQuery === undefined ? {} : suppliedQuery;
                const body = requestField(request, 'body');
                if (body !== undefined) invalid();
                // #948: ?view=current or ?view=history[&before=<id>] while the live assessment is on.
                if (selected.kind === 'collection' && live && query && typeof query === 'object' && Object.hasOwn(query, 'view')) {
                    const values = record(query, ['view'], ['before']);
                    return response(200, await live(request, normaliseNcscLiveSelector(values)));
                }
                if (selected.kind === 'collection') return response(200, await list(request, page(query)));
                record(query, []);
                if (selected.kind === 'applicability') {
                    return response(200, await service.applicability(request, normaliseNcscSelector({ assessmentId: selected.assessmentId })));
                }
                const selector = normaliseNcscSelector({ assessmentId: selected.assessmentId });
                if (selected.kind === 'reviewed') return response(200, await service.reviewed(request, selector));
                if (selected.kind === 'report') return reportResponse(await read(request, selector, true), now);
                return response(200, await read(request, selector));
            } catch (error) { return errorResponse(error); }
        }
    });
}

module.exports = { createNcscAssessmentHandlers };
