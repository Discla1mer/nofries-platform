'use strict';

// Trusted, uninstalled request composition. No HTTP/auth/environment factory.
const { AsyncLocalStorage } = require('node:async_hooks');
const { createDashboardRequestDatabase } = require('./database/dashboardRequestDatabase');
const { createTenantRequestContext, requireTenantRequestContext } = require('./appLifecycle/tenantRequestContext');
const { createPostgresDashboardRepository, DashboardPersistenceError } = require('./appLifecycle/postgresDashboardRepository');
const { NcscAssessmentError, normaliseNcscCommand, normaliseNcscAmend, normaliseNcscLiveSelector, normaliseNcscConfirm, normaliseNcscPage, normaliseNcscSelector,
    normaliseReviewedAnswer, normaliseNcscApplicabilityDecision } = require('./ncscAssessmentService');
const { copy, fields, freeze, equal, scope, subject, digest } = require('./appLifecycle/dashboardRuntimeRecords');
const { hostResourceForRoute } = require('./appLifecycle/dashboardRuntimeEvents');
const { createPostgresEvidenceMetadataRepository } = require('./appLifecycle/postgresEvidenceMetadataRepository');
const { EvidenceMetadataError, normaliseEvidenceMetadataSelector } = require('./evidenceMetadataService');
const { createImprovementActionPlanSource } = require('./improvementPlan/improvementActionPlanSource');
const { ImprovementPlanServiceError, normaliseImprovementCommand, normaliseImprovementSelector, serviceError } = require('./improvementPlan/improvementPlanService');
const { normaliseImprovementActionListSelector, normaliseImprovementPlanPage,
    actionListError } = require('./improvementPlan/improvementActionListService');
const { ImprovementActionListError } = require('./improvementPlan/improvementActionListProjection');
const { ConsultantWorkQueueError, normaliseConsultantWorkQueuePage,
    createConsultantWorkQueueService } = require('./improvementPlan/consultantWorkQueueService');
const { apiSecurityHeaders } = require('./securityHeaders');
const { prepareRequest, paidRequest, PaidAssessmentError } = require('./assessmentLifecycle/paidAssessments');
const { ContactRequestError, normaliseContactRequest, writeContactRequest } = require('./contactRequests');

const { representativeDetails, RepresentativeDetailsError } = require('./customerSignup/deferredRepresentativeDetails');
const { organisationProfile, OrganisationProfileError } = require('./organisationProfile/organisationProfileService');
const { shareLinks, ShareLinkError } = require('./shareLinks/shareLinksService');
const { consultantAssignments, ConsultantAssignmentError } = require('./consultantAssignments/consultantAssignmentService');
const { readActivity, ActivityLogError } = require('./activityLog/activityLogService');
const { MODULES: TOOL_MODULES, PAID_WORKFLOW_MODULES, toolEnabled } = require('./dashboardTools/toolModules');
const { toolRecords, ToolRecordsError } = require('./dashboardTools/toolRecordsService');
const { ownRequirements } = require('./ownRequirements/ownRequirementsService');
const denied = () => new DashboardPersistenceError('access_denied', 403);
const unavailable = () => new DashboardPersistenceError('unavailable', 503);
const ncscDenied = () => new NcscAssessmentError('ncsc_access_denied', 403);

function createDashboardResourceRuntime(options) {
    // The evidence Blob store stays here; the request database takes only its flag.
    // Recurring evidence reviews only change what the plan editor offers.
    const binder = createDashboardRequestDatabase(options && (Object.hasOwn(options, 'evidenceContent') || Object.hasOwn(options, 'evidenceReviewsEnabled'))
        ? Object.fromEntries(Object.entries(options).filter(([key]) => !['evidenceContent', 'evidenceReviewsEnabled'].includes(key))) : options);
    const evidenceReviewsEnabled = options.evidenceReviewsEnabled === true;
    // Capture the validated trusted opt-in before any request or await. The
    // production host forwards its explicit Improvement setting; each release
    // must qualify schema/audit readiness before enabling that setting.
    const improvementEnabled = options.improvementEnabled === true;
    const paidFrameworksEnabled = options.paidFrameworksEnabled === true;
    const contactRequestsEnabled = options.contactRequestsEnabled === true;
    const representativeDetailsEnabled = options.representativeDetailsEnabled === true;
    const organisationProfileEnabled = options.organisationProfileEnabled === true;
    const shareLinksEnabled = options.shareLinksEnabled === true;
    const consultantAssignmentsEnabled = options.consultantAssignmentsEnabled === true;
    const activityLogEnabled = options.activityLogEnabled === true;
    const toolModules = TOOL_MODULES.filter(key => toolEnabled(key, options));
    // Evidence file uploads (#999): the Blob store is the trusted opt-in.
    const evidenceContent = options.evidenceUploadsEnabled === true ? options.evidenceContent : null;
    const queueClock = options.clock;
    const requests = new WeakMap();
    // Correlation only. Authority and active SQL handles never enter this store.
    const correlation = new AsyncLocalStorage();

    function bound(request) {
        const entry = request && typeof request === 'object' && requests.get(request);
        if (!entry || !entry.binding) throw denied();
        return entry.binding;
    }
    function principal(input, expected) {
        let value;
        try {
            value = fields(copy(input, 16384), ['authenticated', 'subjectKey']);
            subject(value.subjectKey);
        } catch (_) { throw denied(); }
        if (value.authenticated !== true || value.subjectKey !== expected.subjectKey) throw denied();
        return freeze(value);
    }
    const resolver = createTenantRequestContext({
        authenticate: async request => bound(request).identity,
        resolveScope: async (request, identity) => {
            const binding = bound(request);
            principal(identity, binding.identity);
            return binding.scope;
        },
        createRequestId: () => bound(correlation.getStore()).requestId,
        clock: () => bound(correlation.getStore()).resolvedAt
    });

    function forRequest(request, transport) {
        let expectedGeneration;
        try {
            if (!request || typeof request !== 'object') throw denied();
            const selected = fields(copy(transport, 16384), ['expectedGeneration']);
            expectedGeneration = digest(selected.expectedGeneration);
        } catch (_) { return Promise.reject(denied()); }
        const existing = requests.get(request);
        if (existing) return existing.mode === 'binding' && existing.expectedGeneration === expectedGeneration ? existing.promise : Promise.reject(denied());

        const entry = { mode: 'binding', expectedGeneration, binding: null, promise: null };
        entry.promise = Promise.resolve().then(async () => {
            const binding = await binder.bindRequest(request, { expectedGeneration });
            entry.binding = binding;
            const context = await correlation.run(request, () => resolver.resolve(request));

            async function invoke(operation, method, args) {
                let pair;
                const ncsc = ['ncsc.list', 'ncsc.read', 'ncsc.execute', 'ncsc.review'].includes(operation);
                const evidence = operation === 'evidence.read' || operation === 'evidence.upload';
                try {
                    pair = binding.createOperation(operation);
                    const configured = { database: pair.database, clock: pair.clock, authoriseAdministration: () => false };
                    if (ncsc) configured.ncsc = { audit: pair.audit, resolveSubmissionQuota: pair.resolveSubmissionQuota };
                    const repository = evidence
                        ? createPostgresEvidenceMetadataRepository({ database: pair.database, clock: pair.clock, audit: pair.audit,
                            ...(evidenceContent ? { content: evidenceContent } : {}) })
                        : createPostgresDashboardRepository(configured);
                    return await repository[method](...args);
                } catch (error) {
                    if (evidence) {
                        if (error instanceof EvidenceMetadataError) throw error;
                        throw new EvidenceMetadataError('evidence_unavailable', 503);
                    }
                    if (ncsc) {
                        if (error instanceof NcscAssessmentError) throw error;
                        throw new NcscAssessmentError('ncsc_unavailable', 503);
                    }
                    if (error instanceof DashboardPersistenceError) {
                        if (error.statusCode === 404) throw denied();
                        throw error;
                    }
                    throw unavailable();
                } finally {
                    if (pair) pair.finish();
                }
            }
            function matchingContext(value) {
                if (value !== context) throw ncscDenied();
                try { requireTenantRequestContext(value); } catch (_) { throw ncscDenied(); }
                return value;
            }
            function sameRequest(value) {
                if (value !== request) throw denied();
                return context;
            }
            const requestContext = Object.freeze({
                resolve(value) {
                    try { return Promise.resolve(sameRequest(value)); } catch (error) { return Promise.reject(error); }
                },
                async authenticate(value) { return sameRequest(value).identity; },
                async resolveScope(value, identity) {
                    const selected = sameRequest(value);
                    principal(identity, selected.identity);
                    return selected.scope;
                }
            });
            async function improvement(method, input) {
                // Capture caller data before the first await or pair ownership.
                const execute = method === 'execute';
                const selected = execute ? normaliseImprovementCommand(input) : method === 'plans'
                    ? normaliseImprovementPlanPage(input) : method === 'editor'
                        ? normaliseImprovementSelector(input) : normaliseImprovementActionListSelector(input);
                let pair;
                try {
                    pair = binding.createOperation(execute ? 'improvement.execute' : 'improvement.list', context);
                    const source = createImprovementActionPlanSource({ database: pair.database,
                        clock: pair.clock, audit: pair.audit, requestContext, ...(evidenceReviewsEnabled ? { reviewsEnabled: true } : {}) });
                    const result = await source[method](request, selected);
                    // Include presentation and asynchronous resumption in this
                    // invocation's original monotonic request budget.
                    pair.clock();
                    return result;
                } catch (error) {
                    throw execute || method === 'editor' && error instanceof ImprovementPlanServiceError
                        ? serviceError(error) : actionListError(error);
                }
                finally { if (pair) pair.finish(); }
            }
            async function contactRequest(input, onStored) {
                // Capture caller data before the first await or pair ownership.
                const command = normaliseContactRequest(input);
                let pair;
                try {
                    pair = binding.createOperation('contact.request', context);
                    const result = await writeContactRequest({ database: pair.database, clock: pair.clock,
                        audit: pair.audit, context, representativeDetailsEnabled, ...(typeof onStored === 'function' ? { onStored } : {}) }, command);
                    pair.clock();
                    return result;
                } catch (error) {
                    if (error instanceof ContactRequestError || error instanceof RepresentativeDetailsError) throw error;
                    throw new ContactRequestError();
                } finally { if (pair) pair.finish(); }
            }
            async function details(input, enrolledScope) {
                let pair;
                try {
                    pair = binding.createOperation(input === undefined ? 'representative.read' : 'representative.record', context);
                    const result = await representativeDetails({ database: pair.database, clock: pair.clock, audit: pair.audit, context, enrolledScope }, input);
                    pair.clock(); return result;
                } catch (error) { throw error instanceof RepresentativeDetailsError ? error : new RepresentativeDetailsError(); }
                finally { if (pair) pair.finish(); }
            }
            async function profile(input) {
                let pair;
                try {
                    pair = binding.createOperation(input === undefined ? 'organisation.profile.read' : 'organisation.profile.write', context);
                    const result = await organisationProfile({ database: pair.database, clock: pair.clock, audit: pair.audit, context }, input);
                    pair.clock(); return result;
                } catch (error) { throw error instanceof OrganisationProfileError ? error : new OrganisationProfileError(); }
                finally { if (pair) pair.finish(); }
            }
            async function shares(input) {
                let pair;
                try {
                    pair = binding.createOperation(input === undefined ? 'share.link.read' : 'share.link.write', context);
                    const result = await shareLinks({ database: pair.database, audit: pair.audit, context }, input);
                    pair.clock(); return result;
                } catch (error) { throw error instanceof ShareLinkError ? error : new ShareLinkError(); }
                finally { if (pair) pair.finish(); }
            }
            async function consultants(input) {
                let pair;
                try {
                    pair = binding.createOperation(input === undefined ? 'consultant.read' : 'consultant.remove', context);
                    const result = await consultantAssignments({ database: pair.database, audit: pair.audit, clock: pair.clock, context }, input);
                    pair.clock(); return result;
                } catch (error) { throw error instanceof ConsultantAssignmentError ? error : new ConsultantAssignmentError(); }
                finally { if (pair) pair.finish(); }
            }
            async function tools(moduleKey, input, onDisclosure, account) {
                let pair;
                try {
                    if (!toolModules.includes(moduleKey)) throw new ToolRecordsError();
                    pair = binding.createOperation(`tool.${moduleKey}.${input === undefined ? 'read' : 'write'}`, context, moduleKey === 'people' ? { account } : undefined);
                    const result = moduleKey === 'own_requirements'
                        ? await ownRequirements({ database: pair.database, audit: pair.audit, context }, input)
                        : await toolRecords({ database: pair.database, clock: pair.clock, audit: pair.audit, context }, moduleKey, input);
                    pair.clock();
                    if (moduleKey === 'people') {
                        pair.assertPeopleDisclosure();
                        onDisclosure(pair.assertPeopleDisclosure);
                    }
                    if (PAID_WORKFLOW_MODULES.includes(moduleKey)) {
                        pair.assertReviewDisclosure();
                        const canWrite = input === undefined && pair.reviewWritable();
                        onDisclosure(() => pair.assertReviewDisclosure(canWrite));
                        if (input === undefined) return Object.freeze({ ...result, canWrite });
                    }
                    return result;
                } catch (error) { throw error instanceof ToolRecordsError ? error : new ToolRecordsError(); }
                finally { if (pair) pair.finish(); }
            }
            async function policyVersions(account, command, onDisclosure) {
                const policies = require('./policyVersions');
                const name = ['save','publish'].includes(command.action) ? 'policy.write' : 'policy.read';
                const pair = binding.createOperation(name, context, { account: { account, action: command.action } });
                try {
                    const result = await policies.execute(pair, context, command);
                    pair.assertReportDisclosure();
                    onDisclosure(pair.assertReportDisclosure);
                    return result;
                } finally { pair.finish(); }
            }
            async function accessReview(account, command, onDisclosure) {
                const reports = require('./adminReports/accessReview');
                const pair = binding.createOperation(reports.operation, context, { account, operationId: reports.auditKey(context, command) });
                try {
                    const result = await reports.review(pair, context, command);
                    pair.assertReportDisclosure();
                    onDisclosure(pair.assertReportDisclosure);
                    return result;
                } finally { pair.finish(); }
            }
            async function adminReport(account, command, onDisclosure) {
                const reports = require('./adminReports/confirmedImport');
                const pair = binding.createOperation(reports.operation, context, { account, operationId: command.operationId });
                try {
                    const result = await reports.importReport(pair, context, command);
                    pair.assertReportDisclosure();
                    onDisclosure(pair.assertReportDisclosure);
                    return result;
                } finally { pair.finish(); }
            }
            // #1286: live Datto device health. The client reads its settings per request; without
            // them, or without a staff site link, the route reports not_connected.
            async function deviceHealth(account, command, onDisclosure) {
                const health = require('./integrations/dattoDeviceHealthImport');
                const createReader = now => require('./integrations/dattoRmmClient').createDattoRmmClient({ now });
                const pair = binding.createOperation(health.operation, context, { account, operationId: command.operationId });
                try {
                    const result = await health.importDeviceHealth(pair, context, command, createReader);
                    pair.assertReportDisclosure();
                    onDisclosure(pair.assertReportDisclosure);
                    return result;
                } finally { pair.finish(); }
            }
            // #1287: Microsoft 365 connection. No Fries' own app credentials; no customer tokens.
            async function microsoft365(account, command, onDisclosure) {
                const m365 = require('./integrations/microsoft365Connection');
                const createClient = now => require('./integrations/microsoftGraphMfaClient').createGraphMfaClient({ now });
                const pair = binding.createOperation(m365.operation, context, { account, operationId: command.operationId });
                try {
                    const result = await m365.connection(pair, context, command, { createClient, secret: process.env.NOFRIES_M365_CLIENT_SECRET });
                    pair.assertReportDisclosure();
                    onDisclosure(pair.assertReportDisclosure);
                    return result;
                } finally { pair.finish(); }
            }
            // #1438: Google Workspace 2-Step Verification counts. One sign-in per reading; no Google token is kept.
            async function googleWorkspace(account, command, onDisclosure) {
                const google = require('./integrations/googleWorkspaceConnection');
                const createClient = now => require('./integrations/googleWorkspaceReportsClient').createGoogleReportsClient({ now });
                const pair = binding.createOperation(google.operation, context, { account, operationId: command.operationId });
                try {
                    const result = await google.connection(pair, context, command, { createClient, secret: process.env.NOFRIES_GOOGLE_CLIENT_SECRET });
                    pair.assertReportDisclosure();
                    onDisclosure(pair.assertReportDisclosure);
                    return result;
                } finally { pair.finish(); }
            }
            // #1290: monthly obligation review. The services own their authority checks;
            // the operation pins the product term and repeats the paid rule at disclosure.
            async function obligations(command, onDisclosure) {
                const host = require('./obligations/reviewHost');
                const { ReviewQueueError } = require('./obligations/reviewAccess');
                let pair;
                try {
                    pair = binding.createOperation(host.isWrite(command) ? 'obligation.write' : 'obligation.read', context);
                    const result = await host.obligationReview({ database: pair.database, clock: pair.clock, audit: pair.audit }, context, command);
                    pair.clock();
                    pair.assertObligationDisclosure();
                    onDisclosure(pair.assertObligationDisclosure);
                    return result;
                } catch (error) { throw error instanceof ReviewQueueError ? error : new ReviewQueueError('obligation_review_unavailable', 503); }
                finally { if (pair) pair.finish(); }
            }
            // #1273/#1279: Health proof packs and supplier requests. The services own their checks; the guard pins the
            // product term, binds the review to this session and rechecks at disclosure.
            async function healthPacks(command, onDisclosure) {
                const host = require('./healthPack/reviewHost');
                const { HealthProofError } = require('./healthPack/proofPackAccess');
                let pair;
                try {
                    pair = binding.createOperation(host.operationName(command), context);
                    const result = await host.healthProofPack({ database: pair.database, clock: pair.clock, audit: pair.audit }, context, command);
                    pair.clock();
                    pair.assertHealthDisclosure();
                    onDisclosure(pair.assertHealthDisclosure);
                    return result;
                } catch (error) { throw error instanceof HealthProofError ? error : new HealthProofError('health_proof_unavailable', 503); }
                finally { if (pair) pair.finish(); }
            }
            // #1409: read-only API v1 keys. The service owns its authority checks; the
            // operation pins the product term and repeats the admin rule at disclosure.
            // #1419: signed webhooks, the same pattern with its own switch and the deployment signing key.
            async function webhooks(command, onDisclosure) {
                const { webhooks: manage } = require('./webhooks/webhooksService');
                const { WebhookError } = require('./webhooks/webhookAccess');
                const { signingKey } = require('./webhooks/webhookSigning');
                let pair;
                try {
                    pair = binding.createOperation(command ? 'webhook.write' : 'webhook.read', context);
                    const result = await manage({ database: pair.database, clock: pair.clock, audit: pair.audit, key: signingKey() }, context, command);
                    pair.clock();
                    pair.assertWebhookDisclosure();
                    onDisclosure(pair.assertWebhookDisclosure);
                    return result;
                } catch (error) { throw error instanceof WebhookError ? error : new WebhookError(); }
                finally { if (pair) pair.finish(); }
            }
            async function apiKeys(command, onDisclosure) {
                const { apiKeys: manage } = require('./apiKeys/apiKeysService');
                const { ApiKeyError } = require('./apiKeys/apiKeyAccess');
                let pair;
                try {
                    pair = binding.createOperation(command ? 'api.key.write' : 'api.key.read', context);
                    const result = await manage({ database: pair.database, clock: pair.clock, audit: pair.audit }, context, command);
                    pair.clock();
                    pair.assertApiKeyDisclosure();
                    onDisclosure(pair.assertApiKeyDisclosure);
                    return result;
                } catch (error) { throw error instanceof ApiKeyError ? error : new ApiKeyError(); }
                finally { if (pair) pair.finish(); }
            }
            async function activity() {
                let pair;
                try {
                    pair = binding.createOperation('activity.read', context);
                    const result = await readActivity({ database: pair.database, context });
                    pair.clock(); return result;
                } catch (error) { throw error instanceof ActivityLogError ? error : new ActivityLogError(); }
                finally { if (pair) pair.finish(); }
            }
            return Object.freeze({
                requestContext,
                ...(consultantAssignmentsEnabled ? { consultantAssignments: consultants } : {}),
                ...(activityLogEnabled ? { activity } : {}),
                ...(organisationProfileEnabled ? { organisationProfile: profile } : {}),
                ...(paidFrameworksEnabled ? { policyVersions, accessReview, adminReport, deviceHealth, microsoft365, googleWorkspace, obligations, healthPacks, apiKeys, webhooks } : {}),
                toolRecords: tools,
                ...(shareLinksEnabled ? { shareLinks: shares } : {}),
                ...(paidFrameworksEnabled ? { async paid(route, body, cursor, onDisclosure) {
                    const request = prepareRequest(route, body, cursor);
                    const pair = binding.createOperation(body === undefined ? 'framework.read' : 'framework.write', context, request.profileRef);
                    try {
                        const result = await paidRequest(pair, context, request);
                        pair.assertPaidDisclosure();
                        if (onDisclosure) onDisclosure(pair.assertPaidDisclosure);
                        return result;
                    } finally { pair.finish(); }
                } } : {}),
                ...(representativeDetailsEnabled ? { representativeDetails: details } : {}),
                ...(contactRequestsEnabled ? { contact: Object.freeze({ request: (input, onStored) => contactRequest(input, onStored) }) } : {}),
                ...(improvementEnabled ? { improvement: Object.freeze({
                    plans: input => improvement('plans', input),
                    list: input => improvement('list', input),
                    view: input => improvement('view', input),
                    editor: input => improvement('editor', input),
                    execute: input => improvement('execute', input)
                }) } : {}),
                admission: Object.freeze({
                    async readAdmissionSnapshot(scopeInput, principalInput) {
                        let selected;
                        try { selected = freeze(scope(copy(scopeInput, 16384))); } catch (_) { throw denied(); }
                        const identity = principal(principalInput, binding.identity);
                        if (!equal(selected, binding.scope)) throw denied();
                        return invoke('admission.read', 'readAdmissionSnapshot', [selected, identity]);
                    }
                }),
                evidence: Object.freeze({
                    async readEvidenceMetadata(contextInput, selector) {
                        if (contextInput !== context) throw new EvidenceMetadataError('evidence_access_denied', 403);
                        try { requireTenantRequestContext(contextInput); }
                        catch (_) { throw new EvidenceMetadataError('evidence_access_denied', 403); }
                        const input = normaliseEvidenceMetadataSelector(selector);
                        return invoke('evidence.read', 'readEvidenceMetadata', [contextInput, input]);
                    },
                    ...(evidenceContent ? {
                        async uploadEvidence(contextInput, input) {
                            if (contextInput !== context) throw new EvidenceMetadataError('evidence_access_denied', 403);
                            try { requireTenantRequestContext(contextInput); }
                            catch (_) { throw new EvidenceMetadataError('evidence_access_denied', 403); }
                            return invoke('evidence.upload', 'uploadEvidence', [contextInput, input]);
                        },
                        async readEvidenceContent(contextInput, selector) {
                            if (contextInput !== context) throw new EvidenceMetadataError('evidence_access_denied', 403);
                            try { requireTenantRequestContext(contextInput); }
                            catch (_) { throw new EvidenceMetadataError('evidence_access_denied', 403); }
                            const input = normaliseEvidenceMetadataSelector(selector);
                            return invoke('evidence.read', 'readEvidenceContent', [contextInput, input]);
                        }
                    } : {})
                }),
                ncsc: Object.freeze({
                    async listNcscAssessments(contextInput, page) {
                        const selected = matchingContext(contextInput), input = normaliseNcscPage(page);
                        return invoke('ncsc.list', 'listNcscAssessments', [selected, input]);
                    },
                    async readNcscAssessment(contextInput, selector, forReport) {
                        const selected = matchingContext(contextInput), input = normaliseNcscSelector(selector);
                        return invoke('ncsc.read', 'readNcscAssessment', [selected, input, ...(forReport === true ? [true] : [])]);
                    },
                    async executeNcscAssessment(contextInput, command) {
                        const selected = matchingContext(contextInput), input = normaliseNcscCommand(command);
                        return invoke('ncsc.execute', 'executeNcscAssessment', [selected, input]);
                    },
                    // #948: one write operation that seals the amended assessment.
                    async amendNcscAssessment(contextInput, command) {
                        const selected = matchingContext(contextInput), input = normaliseNcscAmend(command);
                        return invoke('ncsc.execute', 'amendNcscAssessment', [selected, input]);
                    },
                    // #948: the current assessment and its chain of changes, as one read operation.
                    async readNcscLive(contextInput, selector) {
                        const selected = matchingContext(contextInput), input = normaliseNcscLiveSelector(selector);
                        return invoke('ncsc.read', 'readNcscLive', [selected, input]);
                    },
                    // #948 extras: record answers as still true, as one write operation.
                    async confirmNcscAnswers(contextInput, command) {
                        const selected = matchingContext(contextInput), input = normaliseNcscConfirm(command);
                        return invoke('ncsc.execute', 'confirmNcscAnswers', [selected, input]);
                    },
                    // #1008: Not applicable answers and their reviews, as one read operation.
                    async readReviewedAnswers(contextInput, selector) {
                        return invoke('ncsc.read', 'readReviewedAnswers', [matchingContext(contextInput), normaliseNcscSelector(selector)]);
                    },
                    async saveReviewedAnswer(contextInput, command) {
                        return invoke('ncsc.review', 'saveReviewedAnswer', [matchingContext(contextInput), normaliseReviewedAnswer(command)]);
                    },
                    async readNcscApplicability(contextInput, selector) {
                        const selected = matchingContext(contextInput), input = normaliseNcscSelector(selector);
                        return invoke('ncsc.read', 'readNcscApplicability', [selected, input]);
                    },
                    // #1008: one review decision, as one write operation.
                    async decideNcscApplicability(contextInput, command) {
                        const selected = matchingContext(contextInput), input = normaliseNcscApplicabilityDecision(command);
                        return invoke('ncsc.execute', 'decideNcscApplicability', [selected, input]);
                    }
                })
            });
        });
        requests.set(request, entry);
        return entry.promise;
    }
    function hostFailure(error) {
        let status = 503, code = 'dashboard_unavailable';
        if (error instanceof DashboardPersistenceError &&
            ((error.code === 'dashboard_access_denied' && error.statusCode === 403) ||
             (['dashboard_unavailable', 'dashboard_outcome_ambiguous'].includes(error.code) && error.statusCode === 503))) {
            status = error.statusCode; code = error.code;
        }
        return freeze({ status, headers: apiSecurityHeaders({ 'Content-Type': 'application/json; charset=utf-8' }),
            body: { code }, isRaw: false });
    }
    function readWorkQueue(request, transport, input) {
        let expectedGeneration, page;
        try {
            if (!improvementEnabled || !request || typeof request !== 'object') throw denied();
            expectedGeneration = digest(fields(copy(transport, 16384), ['expectedGeneration']).expectedGeneration);
            page = normaliseConsultantWorkQueuePage(input);
        } catch (error) { return Promise.reject(queueError(error)); }
        const key = JSON.stringify(page), existing = requests.get(request);
        if (existing) return existing.mode === 'portfolio' && existing.expectedGeneration === expectedGeneration && existing.key === key
            ? existing.promise.then(value => { assertWorkQueueDisclosure(request); return value; })
            : Promise.reject(new ConsultantWorkQueueError('work_queue_access_denied', 403));
        const entry = { mode: 'portfolio', expectedGeneration, key, promise: null, assertDisclosure: null };
        entry.promise = Promise.resolve().then(async () => {
            const portfolio = await binder.bindPortfolioRequest(request, { expectedGeneration });
            entry.assertDisclosure = () => portfolio.assertDisclosure();
            const targets = new Map();
            async function target(bindingId) {
                if (!targets.has(bindingId)) targets.set(bindingId, (async () => {
                    const binding = await portfolio.bindTarget(bindingId);
                    const requestContext = createTenantRequestContext({
                        authenticate: async candidate => { if (candidate !== request) throw denied(); return binding.identity; },
                        resolveScope: async (candidate, identity) => {
                            if (candidate !== request) throw denied(); principal(identity, binding.identity); return binding.scope;
                        },
                        createRequestId: () => binding.requestId, clock: () => binding.resolvedAt
                    });
                    const context = await requestContext.resolve(request);
                    return { binding, requestContext, context };
                })());
                return targets.get(bindingId);
            }
            async function read(bindingId, name, selected) {
                let pair;
                try {
                    const boundTarget = await target(bindingId);
                    pair = boundTarget.binding.createOperation('improvement.list', boundTarget.context);
                    const source = createImprovementActionPlanSource({ database: pair.database, clock: pair.clock,
                        audit: pair.audit, requestContext: boundTarget.requestContext });
                    const value = await source[name](request, selected);
                    pair.clock(); return value;
                } finally { if (pair) pair.finish(); }
            }
            const result = await createConsultantWorkQueueService({ generation: expectedGeneration, clock: queueClock,
                listBindings: pageInput => portfolio.listBindings(pageInput),
                plans: (bindingId, pageInput) => read(bindingId, 'plans', pageInput),
                list: (bindingId, selector) => read(bindingId, 'list', selector),
                finish: () => portfolio.finish(), assertDisclosure: () => portfolio.assertDisclosure() }).read(page);
            portfolio.assertDisclosure();
            return result;
        }).catch(error => { throw queueError(error); });
        requests.set(request, entry);
        return entry.promise;
    }
    function assertWorkQueueDisclosure(request) {
        try {
            const entry = requests.get(request);
            if (!entry || entry.mode !== 'portfolio' || !entry.assertDisclosure) throw denied();
            return entry.assertDisclosure();
        } catch (error) { throw queueError(error); }
    }
    function queueError(error) {
        if (error instanceof ConsultantWorkQueueError) return error;
        if ((error instanceof DashboardPersistenceError && error.code === 'dashboard_access_denied' ||
            error instanceof ImprovementActionListError && error.code === 'improvement_list_access_denied' ||
            error instanceof ImprovementPlanServiceError && error.code === 'improvement_access_denied') && error.statusCode === 403) {
            return new ConsultantWorkQueueError('work_queue_access_denied', 403);
        }
        return new ConsultantWorkQueueError();
    }
    function handleHostResource(request, transport) {
        let selected;
        try {
            if (!request || typeof request !== 'object') throw denied();
            selected = fields(copy(transport, 16384), ['route', 'expectedGeneration']);
            const resource = hostResourceForRoute(selected.route);
            if (resource.requiresGeneration) digest(selected.expectedGeneration);
            else if (selected.expectedGeneration !== null) throw denied();
            selected = freeze(selected);
        } catch (_) { return Promise.resolve(hostFailure(denied())); }
        const existing = requests.get(request);
        if (existing) return existing.mode === 'host' && existing.route === selected.route &&
            existing.expectedGeneration === selected.expectedGeneration ? existing.promise : Promise.resolve(hostFailure(denied()));
        // Install before entering the trusted binder, including reentrant calls
        // from its clock/ID/capture adapters. No host authority enters the ALS.
        const entry = { mode: 'host', route: selected.route, expectedGeneration: selected.expectedGeneration, promise: null };
        entry.promise = Promise.resolve().then(() => binder.handleHostResource(request, selected)).catch(hostFailure);
        requests.set(request, entry);
        return entry.promise;
    }
    // Status-only adviser view of client organisations. The binder enumerates,
    // authorises and rechecks every client; this layer adds no authority.
    async function readPaidFrameworkStatus(request, transport, input, onDisclosure) {
        let read;
        try { read = await binder.readPaidFrameworkStatus(request, transport, input); }
        catch (error) { throw error instanceof PaidAssessmentError ? error : new PaidAssessmentError(); }
        if (typeof onDisclosure === 'function') onDisclosure(() => read.assertDisclosure());
        return read.result;
    }
    return Object.freeze({ forRequest, handleHostResource, ...(improvementEnabled ? { readWorkQueue, assertWorkQueueDisclosure } : {}),
        ...(paidFrameworksEnabled ? { readPaidFrameworkStatus } : {}) });
}

module.exports = { createDashboardResourceRuntime };
