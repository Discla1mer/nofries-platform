'use strict';

// Explicit internal composition. Merely importing this factory installs no
// routes, provider, runtime, publication capability or customer admission.
const { AsyncLocalStorage } = require('node:async_hooks');
const { IncomingMessage } = require('node:http');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { TextDecoder } = require('node:util');
const { isProxy } = require('node:util').types;
const { BrowserAuthError, createBrowserAuthService, assertExactSameOriginRequest } = require('./browserAuth');
const { createDashboardOperatorSession, createDashboardCustomerSession } = require('./dashboardOperatorSession');
const { createDashboardOperatorLogoutService } = require('./dashboardOperatorLogout');
const { createPostgresDashboardRuntimeRepository } = require('./appLifecycle/postgresDashboardRuntimeRepository');
const { createDashboardResourceRuntime } = require('./dashboardRuntime');
const { EvidenceMetadataError, normaliseEvidenceMetadataSelector, createEvidenceMetadataService, requireEvidenceContext } = require('./evidenceMetadataService');
const { EvidenceContentError, readEvidenceUpload } = require('./evidenceLifecycle/evidenceContent');
const { evidenceDownloadResponse } = require('./evidenceLifecycle/evidenceDownload');
const { preferredAssessmentId } = require('./protectedAssets/organisationPicture');
const { createNcscAssessmentService, NcscAssessmentError } = require('./ncscAssessmentService');
const { createNcscAssessmentHandlers } = require('./ncscAssessmentHandlers');
const { ImprovementPlanServiceError, normaliseImprovementCommand, normaliseImprovementSelector } = require('./improvementPlan/improvementPlanService');
const { ImprovementActionListError } = require('./improvementPlan/improvementActionListProjection');
const { normaliseImprovementActionListSelector, normaliseImprovementPlanPage } = require('./improvementPlan/improvementActionListService');
const { ConsultantWorkQueueError, normaliseConsultantWorkQueuePage } = require('./improvementPlan/consultantWorkQueueService');
const { DashboardPersistenceError } = require('./appLifecycle/postgresDashboardBootstrap');
const { TenantRequestContextError } = require('./appLifecycle/tenantRequestContext');
const { DashboardOnboardingError } = require('./appLifecycle/dashboardOnboardingDomain');
const { copy, fields, freeze, uuid, digest, instant } = require('./appLifecycle/dashboardRuntimeRecords');
const { hostResourceForRoute } = require('./appLifecycle/dashboardRuntimeEvents');
const { apiSecurityHeaders } = require('./securityHeaders');
const { OVERVIEW_PLAN_LIMIT } = require('./dashboardReadCost');
const { parsePaidRoute, PaidAssessmentError } = require('./assessmentLifecycle/paidAssessments');
const { ContactRequestError, normaliseContactRequest } = require('./contactRequests');
const { ActivityLogError } = require('./activityLog/activityLogService');
// Dashboards before the signed-in name advertise all three; they keep their exact session shape.
const CONTACT_CAPABILITIES = 'work-queue-v1 account-label-v1 contact-request-v1';
const DETAILS_CAPABILITIES = CONTACT_CAPABILITIES + ' starter-details-v1';
const QUESTIONNAIRE_CAPABILITIES = DETAILS_CAPABILITIES + ' questionnaire-details-v1';
const { RepresentativeDetailsError, normaliseRepresentativeDetails } = require('./customerSignup/deferredRepresentativeDetails');
const { OrganisationProfileError, normaliseOrganisationProfile } = require('./organisationProfile/organisationProfileService');
const { moduleForRoute, PAID_WORKFLOW_MODULES } = require('./dashboardTools/toolModules');
const { ToolRecordsError, normaliseToolCommand } = require('./dashboardTools/toolRecordsService');
const { normaliseOwnRequirementsCommand } = require('./ownRequirements/ownRequirementsService');
const { ReviewQueueError } = require('./obligations/reviewAccess');
const { normaliseObligationCommand } = require('./obligations/reviewHost');
const { HealthProofError } = require('./healthPack/proofPackAccess');
const { normaliseHealthCommand } = require('./healthPack/reviewHost');
const { ShareLinkError, normaliseShareLinkCommand } = require('./shareLinks/shareLinksService');
const { ApiKeyError } = require('./apiKeys/apiKeyAccess');
const { normaliseApiKeyCommand } = require('./apiKeys/apiKeysService');
const { WebhookError } = require('./webhooks/webhookAccess');
const { normaliseWebhookCommand } = require('./webhooks/webhooksService');
const { ConsultantAssignmentError, normaliseConsultantCommand } = require('./consultantAssignments/consultantAssignmentService');
const { colleagueEmail } = require('./colleagueInvitations/colleagueIds');

const CONFIG = ['browserAuthOptions', 'identityPolicy', 'proofStore', 'clock', 'readExternalRuntimeEpoch',
    'newRequestId', 'requestBudgetMs', 'pool', 'instanceId', 'historyBudget', 'newId', 'newGenerationToken', 'newOperationId'];
const AUTH = ['env', 'store', 'clientApplication', 'cryptoProvider', 'randomBytes'];
const STORE = ['createTransaction', 'consumeTransaction', 'deleteTransaction', 'createSession', 'loadSession', 'deleteSession'];
const rendererAssets = require('./paidRendererAssets');
const WITNESS = 'x-nofries-dashboard-witness';
const HEADER_NAMES = ['cookie', 'origin', 'sec-fetch-site', 'x-nofries-dashboard-generation', 'x-nofries-dashboard-purpose', WITNESS,
    'x-nofries-dashboard-capabilities', 'x-nofries-support-receipt', 'content-type', 'content-encoding'];
// Older dashboards send the shorter values and keep their exact session shape.
// The current dashboard adds account-identity-v1, which returns the signed-in name
// beside the email; it does not grant access.
const CURRENT_CAPABILITIES = QUESTIONNAIRE_CAPABILITIES + ' account-identity-v1';
// Display negotiation only: the status route performs its own authorisation.
const PAID_STATUS_CAPABILITIES = CURRENT_CAPABILITIES + ' paid-status-v1';
// A dashboard that can show the organisation profile (#608) says so; older
// dashboards keep their exact session shape.
const PROFILE_CAPABILITIES = PAID_STATUS_CAPABILITIES + ' organisation-profile-v1';
// A dashboard that can show share links (#778) says so.
const SHARE_CAPABILITIES = PROFILE_CAPABILITIES + ' share-links-v1';
// A dashboard that can show an assigned consultant (#765 B) says so.
const CONSULTANT_CAPABILITIES = SHARE_CAPABILITIES + ' consultants-v1';
// A dashboard that can show the person's own activity (#734 B) says so.
const ACTIVITY_CAPABILITIES = CONSULTANT_CAPABILITIES + ' activity-v1';
// A dashboard that can show the live assessment (#948) says so.
const LIVE_CAPABILITIES = ACTIVITY_CAPABILITIES + ' live-assessment-v1';
// A dashboard that can attach evidence files (#999) says so.
const EVIDENCE_CAPABILITIES = LIVE_CAPABILITIES + ' evidence-uploads-v1';
// A dashboard that can show the Not applicable review (#1008) says so.
const NA_REVIEW_CAPABILITIES = EVIDENCE_CAPABILITIES + ' na-review-v1';
// A dashboard that can save the assessment report file (#1041) says so.
const REPORT_CAPABILITIES = NA_REVIEW_CAPABILITIES + ' assessment-report-v1';
const QUEUE_CAPABILITY = 'work-queue-v1';
const LABEL_CAPABILITY = 'work-queue-v1 account-label-v1';
const IDENTITY_CAPABILITY = CONTACT_CAPABILITIES + ' account-identity-v1';
const MAX_WIRE = 524288;
const unavailable = () => new BrowserAuthError(503, 'browser_auth_dashboard_unavailable');
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
class HostError extends Error {
    constructor(status, code, headers = {}) { super(code); this.status = status; this.code = code; this.headers = headers; }
}
const fail = (status, code, headers) => { throw new HostError(status, code, headers); };
const bad = () => fail(400, 'dashboard_input_invalid');

function dataKeys(value) {
    if (!value || typeof value !== 'object' || isProxy(value)) throw unavailable();
    const keys = Reflect.ownKeys(value);
    fields(value, keys);
    return keys;
}
function environmentSnapshot(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || isProxy(value)) throw unavailable();
    // Node's native process.env has its own prototype. Retain only detached
    // enumerable data fields; never read inherited authority or invoke getters.
    const snapshot = {};
    for (const key of Reflect.ownKeys(value)) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (typeof key !== 'string' || !descriptor || !own(descriptor, 'value')) throw unavailable();
        if (descriptor.enumerable) Object.defineProperty(snapshot, key, { value: descriptor.value, enumerable: true });
    }
    return freeze(copy(snapshot, 32768));
}
function method(object, name, optional = false) {
    if (!object || typeof object !== 'object' || isProxy(object)) throw unavailable();
    let current = object;
    while (current !== null) {
        if (isProxy(current)) throw unavailable();
        const descriptor = Object.getOwnPropertyDescriptor(current, name);
        if (descriptor) {
            if (!own(descriptor, 'value') || typeof descriptor.value !== 'function' || isProxy(descriptor.value)) throw unavailable();
            return descriptor.value.bind(object);
        }
        current = Object.getPrototypeOf(current);
    }
    if (optional) return null;
    throw unavailable();
}
function response(status, body, extra = {}) {
    return freeze({ status, headers: apiSecurityHeaders({ 'Content-Type': 'application/json; charset=utf-8', ...extra }), body, isRaw: false });
}
// Only already-failed dashboard reads get a receipt. Never pass request material
// to this sink, and do not issue a reference if writing the log failed.
function supportReceipt(result, entry) {
    const marker = entry.transport.headers['x-nofries-support-receipt'];
    if (marker.length !== 1 || marker[0] !== '1' || entry.transport.method !== 'GET' || result.status < 500 || result.status > 599 || result.isRaw !== false) return result;
    try {
        const reference = 'NF-' + randomBytes(8).toString('hex').toUpperCase();
        const stage = ['session', 'bootstrap', 'overview', 'organisations', 'work-queue'].includes(entry.category) ? entry.category : 'dashboard';
        console.warn('Dashboard support: ' + JSON.stringify({ reference, stage, category: 'service_failure' }));
        return freeze({ ...result, headers: { ...result.headers, 'X-NoFries-Support-Reference': reference } });
    } catch (_) { return result; }
}
function logFailure(category, status, code) {
    try { console.warn('Dashboard request failed: ' + JSON.stringify({ route: category, status, code })); } catch (_) { /* Logging cannot grant access. */ }
}
function failure(error, category) {
    let status = 503, code = 'dashboard_unavailable', headers = {};
    if (error instanceof HostError) ({ status, code, headers } = error);
    else if (error instanceof DashboardOnboardingError) {
        const known = {
            onboarding_input_invalid: [400, 'dashboard_input_invalid'],
            onboarding_access_denied: [403, 'dashboard_access_denied'],
            onboarding_conflict: [409, 'dashboard_conflict'],
            onboarding_request_too_large: [413, 'dashboard_request_too_large'],
            onboarding_outcome_ambiguous: [503, 'dashboard_outcome_ambiguous']
        };
        if (own(known, error.code) && known[error.code][0] === error.statusCode) [status, code] = known[error.code];
    } else if (error instanceof EvidenceMetadataError) {
        const known = { evidence_input_invalid: 400, evidence_access_denied: 403,
            evidence_not_found: 404, evidence_import_conflict: 409, evidence_not_downloadable: 409, evidence_unavailable: 503 };
        if (own(known, error.code) && known[error.code] === error.statusCode) { status = error.statusCode; code = error.code; }
    } else if (error instanceof PaidAssessmentError) {
        status = error.statusCode; code = error.code;
    } else if (error instanceof RepresentativeDetailsError) {
        const known = { representative_details_invalid: 400, representative_details_access_denied: 403,
            representative_details_not_required: 409, representative_details_locked: 409, representative_details_result_required: 409,
            representative_details_required: 409, representative_details_unavailable: 503 };
        if (known[error.code] === error.statusCode) { status = error.statusCode; code = error.code; }
    } else if (error instanceof OrganisationProfileError) {
        const known = { organisation_profile_invalid: 400, organisation_profile_access_denied: 403,
            organisation_profile_conflict: 409, organisation_profile_unavailable: 503 };
        code = 'organisation_profile_unavailable';
        if (own(known, error.code) && known[error.code] === error.statusCode) { status = error.statusCode; code = error.code; }
    } else if (error instanceof ToolRecordsError) {
        const known = { tool_records_invalid: 400, tool_records_access_denied: 403, tool_records_not_found: 404,
            tool_records_full: 409, tool_records_unavailable: 503 };
        code = 'tool_records_unavailable';
        if (own(known, error.code) && known[error.code] === error.statusCode) { status = error.statusCode; code = error.code; }
    } else if (error instanceof ShareLinkError) {
        const known = { share_link_invalid: 400, share_links_access_denied: 403, share_link_not_found: 404,
            share_link_no_results: 409, share_link_limit: 409, share_links_unavailable: 503 };
        code = 'share_links_unavailable';
        if (own(known, error.code) && known[error.code] === error.statusCode) { status = error.statusCode; code = error.code; }
    } else if (error instanceof ConsultantAssignmentError) {
        const known = { consultant_invalid: 400, consultant_access_denied: 403, consultant_not_found: 404,
            consultant_conflict: 409, consultant_unavailable: 503 };
        code = 'consultant_unavailable';
        if (own(known, error.code) && known[error.code] === error.statusCode) { status = error.statusCode; code = error.code; }
    } else if (error instanceof HealthProofError) {
        const known = { health_proof_selection_invalid: 400, health_proof_denied: 403, health_proof_review_changed: 409, health_proof_unavailable: 503,
            health_supplier_selection_invalid: 400, health_supplier_review_changed: 409, health_supplier_request_unavailable: 503 };
        code = 'health_proof_unavailable';
        if (own(known, error.code) && known[error.code] === error.statusCode) { status = error.statusCode; code = error.code; }
    } else if (error instanceof ReviewQueueError) {
        const known = { obligation_review_input_invalid: 400, obligation_setup_input_invalid: 400, obligation_review_cursor_invalid: 400,
            obligation_review_denied: 403, obligation_edition_missing: 404, obligation_requirement_missing: 404, obligation_link_not_found: 404,
            obligation_review_conflict: 409, obligation_profile_conflict: 409, obligation_scope_unconfirmed: 409, obligation_review_unavailable: 503 };
        code = 'obligation_review_unavailable';
        if (own(known, error.code) && known[error.code] === error.statusCode) { status = error.statusCode; code = error.code; }
    } else if (error instanceof ApiKeyError) {
        const known = { api_key_input_invalid: 400, api_key_denied: 403, api_key_not_found: 404, api_key_limit: 409, api_key_unavailable: 503 };
        code = 'api_key_unavailable';
        if (own(known, error.code) && known[error.code] === error.statusCode) { status = error.statusCode; code = error.code; }
    } else if (error instanceof WebhookError) {
        const known = { webhook_input_invalid: 400, webhook_denied: 403, webhook_not_found: 404, webhook_limit: 409,
            webhook_test_pending: 409, webhook_unavailable: 503 };
        code = 'webhook_unavailable';
        if (own(known, error.code) && known[error.code] === error.statusCode) { status = error.statusCode; code = error.code; }
    } else if (error instanceof ActivityLogError) {
        const known = { activity_access_denied: 403, activity_unavailable: 503 };
        code = 'activity_unavailable';
        if (own(known, error.code) && known[error.code] === error.statusCode) { status = error.statusCode; code = error.code; }
    } else if (error instanceof ContactRequestError) {
        const known = { contact_request_input_invalid: 400, contact_request_access_denied: 403,
            contact_request_operation_conflict: 409, contact_request_unavailable: 503 };
        code = 'contact_request_unavailable';
        if (own(known, error.code) && known[error.code] === error.statusCode) { status = error.statusCode; code = error.code; }
    } else if (error instanceof ConsultantWorkQueueError) {
        const known = { work_queue_input_invalid: 400, work_queue_access_denied: 403,
            work_queue_changed: 409, work_queue_unavailable: 503 };
        code = 'work_queue_unavailable';
        if (own(known, error.code) && known[error.code] === error.statusCode) { status = error.statusCode; code = error.code; }
    } else if (error instanceof ImprovementPlanServiceError || error instanceof ImprovementActionListError) {
        const known = error instanceof ImprovementActionListError ? {
            improvement_list_input_invalid: 400, improvement_list_access_denied: 403,
            improvement_list_not_found: 404, improvement_list_scope_mismatch: 404,
            improvement_list_time_conflict: 409, improvement_list_unavailable: 503
        } : {
            improvement_input_invalid: 400, improvement_access_denied: 403, improvement_not_found: 404,
            improvement_action_not_found: 404, improvement_scope_mismatch: 404,
            improvement_operation_conflict: 409, improvement_state_conflict: 409,
            improvement_revision_conflict: 409, improvement_source_conflict: 409,
            improvement_owner_ineligible: 409, improvement_transition_invalid: 409,
            improvement_history_limit: 409, improvement_time_regression: 409,
            improvement_outcome_ambiguous: 503, improvement_unavailable: 503
        };
        code = error instanceof ImprovementActionListError ? 'improvement_list_unavailable' : 'improvement_unavailable';
        if (own(known, error.code) && known[error.code] === error.statusCode) { status = error.statusCode; code = error.code; }
    }
    // A fixed route category, status and code are the whole unauthenticated log.
    // No URL, input, cookie, identity, provider exception or driver data enters it.
    logFailure(category, status, code);
    return response(status, { code }, headers);
}

function createDashboardRuntimeHandlers(configuration) {
    const ledger = new AsyncLocalStorage(), requests = new WeakMap();
    const ACTIVATION_SHARE = 0.4;
    const ambiguousErrors = new WeakSet(), ambiguousResponses = new WeakSet();
    let supplied, authOptions, options, clock, budget, browser, operator, runtime, logout, resources, ncscQuota = null, customerBrowser = null, customerSession = null, customerLogout = null, activationBinding = null;
    let paidFrameworksEnabled = false;
    let representativeDetailsEnabled = false, questionnaireExportGateEnabled = false, organisationProfileEnabled = false, shareLinksEnabled = false, consultantAssignmentsEnabled = false, activityLogEnabled = false, liveAssessmentEnabled = false, naReviewEnabled = false, assessmentReportEnabled = false, evidenceReviewsEnabled = false, moreToolsPagesEnabled = false, aiGovernanceEnabled = false, itOptimisationEnabled = false, evidenceContent = null;
    let activationPort = null, adminSubjects = new Set(), customerIdentityProvider, improvementEnabled = false, contactRequestsEnabled = false, contactRequestEmail = null;
    let externalBrowser = null, externalSession = null, externalLogout = null, externalBinding = null, externalAuth = null;

    function hostClock() {
        const entry = ledger.getStore();
        if (!entry || entry.initialising || entry.settled || entry.expired) throw unavailable();
        try {
            const value = instant(clock()), at = Date.parse(value);
            if (at < entry.lastAt || at >= entry.deadline || entry.expired || entry.settled) throw unavailable();
            entry.lastAt = at;
            return value;
        } catch (_) { entry.expired = true; throw unavailable(); }
    }
    async function bounded(work, owner = null) {
        hostClock();
        let value, error, failed = false;
        try { value = await work(); } catch (caught) { error = caught; failed = true; }
        // Only the direct, privately constructed runtime call can establish this
        // provenance. Provider-supplied codes never enter these sets. Expiry may
        // withhold success, but cannot turn an unresolved commit into certainty.
        if (owner === 'runtime' && failed && error instanceof DashboardOnboardingError &&
            error.statusCode === 503 && error.code === 'onboarding_outcome_ambiguous') ambiguousErrors.add(error);
        if (owner === 'improvement' && failed && error instanceof ImprovementPlanServiceError &&
            error.statusCode === 503 && error.code === 'improvement_outcome_ambiguous') ambiguousErrors.add(error);
        if (owner === 'ncsc' && !failed && value && value.status === 503 && value.isRaw === false &&
            value.body && Object.keys(value.body).length === 1 && value.body.code === 'ncsc_outcome_ambiguous') ambiguousResponses.add(value);
        if (owner === 'resource' && !failed && value && value.status === 503 && value.isRaw === false &&
            value.body && Object.keys(value.body).length === 1 && value.body.code === 'dashboard_outcome_ambiguous') ambiguousResponses.add(value);
        try { hostClock(); }
        catch (closed) {
            if (failed && ambiguousErrors.has(error)) throw error;
            if (!failed && ambiguousResponses.has(value)) return value;
            if (owner === 'wire' && failed && ledger.getStore().wireFailure === error) throw error;
            throw closed;
        }
        if (failed) throw error;
        return value;
    }
    function provider(fn, { load = false, consume = false, transferTokenResult = false, customerStage = null } = {}) {
        return async (...args) => {
            hostClock();
            let value;
            try { value = await fn(...args); } catch (cause) {
                // Only known auth errors cross this trusted policy boundary.
                // Never log provider messages, token claims, cookies or emails.
                if (customerStage && cause instanceof BrowserAuthError) throw cause;
                const error = unavailable();
                if (customerStage) error.diagnosticStage = customerStage;
                throw error;
            }
            // Genuine completeLogin must own every successfully acquired token
            // result before its clock validation can fail. Its finally then
            // awaits token-cache cleanup, including after this host expires.
            if (transferTokenResult) return value;
            try {
                hostClock();
                if (load) {
                    if (value === undefined) throw unavailable();
                    return value === null ? null : freeze(copy(value, 16384));
                }
                return value;
            } catch (_) {
                const error = unavailable();
                // The original transaction has actually settled. A deadline
                // failure cannot make its one-use cookie useful again.
                if (consume && value) error.clearTransactionCookie = true;
                throw error;
            }
        };
    }
    function identifier(fn) {
        return () => { hostClock(); try { return fn(); } catch (_) { throw unavailable(); } };
    }
    try {
        const configurationKeys = dataKeys(configuration);
        fields(configuration, [...CONFIG, ...['ncsc', 'paidFrameworksEnabled', 'improvementEnabled', 'contactRequestsEnabled', 'representativeDetailsEnabled', 'questionnaireExportGateEnabled', 'organisationProfileEnabled', 'shareLinksEnabled', 'consultantAssignmentsEnabled', 'activityLogEnabled', 'liveAssessmentEnabled', 'naReviewEnabled', 'assessmentReportEnabled', 'evidenceReviewsEnabled', 'moreToolsPagesEnabled', 'aiGovernanceEnabled', 'itOptimisationEnabled', 'evidenceUploads', 'contactRequestEmail', 'customer', 'externalCustomer', 'activation'].filter(key => configurationKeys.includes(key))]);
        if (configurationKeys.includes('paidFrameworksEnabled')) {
            if (configuration.paidFrameworksEnabled !== true) throw unavailable();
            paidFrameworksEnabled = true;
        }
        if (configurationKeys.includes('improvementEnabled')) {
            if (configuration.improvementEnabled !== true) throw unavailable();
            improvementEnabled = true;
        }
        if (configurationKeys.includes('representativeDetailsEnabled')) {
            if (configuration.representativeDetailsEnabled !== true) throw unavailable();
            representativeDetailsEnabled = true;
        }
        // Organisation profile (#608): exactly true enables the route and session flag.
        if (configurationKeys.includes('organisationProfileEnabled')) {
            if (configuration.organisationProfileEnabled !== true) throw unavailable();
            organisationProfileEnabled = true;
        }
        // Share links (#778): exactly true enables the route. Needs migration 0037 applied first.
        if (configurationKeys.includes('shareLinksEnabled')) {
            if (configuration.shareLinksEnabled !== true) throw unavailable();
            shareLinksEnabled = true;
        }
        // Consultant assignments (#765 B): exactly true lets a signed-in consultant's
        // session activate staff-made assignments. Needs migration 0038 applied first.
        if (configurationKeys.includes('consultantAssignmentsEnabled')) {
            if (configuration.consultantAssignmentsEnabled !== true) throw unavailable();
            consultantAssignmentsEnabled = true;
        }
        // Own activity (#734 B): exactly true lists the signed-in person's own
        // recent changes in Settings. Needs migration 0040 applied first.
        // Live assessment (#948): exactly true enables the amend route and session
        // flag. Needs migration 0041 applied first.
        if (configurationKeys.includes('evidenceUploads')) {
            // Evidence file uploads (#999): the trusted Blob store is the opt-in.
            const store = configuration.evidenceUploads;
            if (!store || typeof store !== 'object' || isProxy(store) ||
                ['put', 'scanResult', 'open'].some(method => typeof store[method] !== 'function')) throw unavailable();
            evidenceContent = store;
        }
        if (configurationKeys.includes('liveAssessmentEnabled')) {
            if (configuration.liveAssessmentEnabled !== true) throw unavailable();
            liveAssessmentEnabled = true;
        }
        // Review of not applicable answers (#1008): exactly true enables the
        // applicability route. Needs migration 0044 applied first.
        if (configurationKeys.includes('naReviewEnabled')) {
            if (configuration.naReviewEnabled !== true) throw unavailable();
            naReviewEnabled = true;
        }
        if (configurationKeys.includes('evidenceReviewsEnabled')) {
            if (configuration.evidenceReviewsEnabled !== true) throw unavailable();
            evidenceReviewsEnabled = true;
        }
        // Downloadable assessment report (#1041): exactly true routes GET .../<id>/report.
        if (configurationKeys.includes('assessmentReportEnabled')) {
            if (configuration.assessmentReportEnabled !== true) throw unavailable();
            assessmentReportEnabled = true;
        }
        // Evidence and Board Reports pages (#1084): exactly true marks those modules ready. No migration.
        if (configurationKeys.includes('moreToolsPagesEnabled')) {
            if (configuration.moreToolsPagesEnabled !== true) throw unavailable();
            moreToolsPagesEnabled = true;
        }
        // AI use check and IT review data (#1082, #1083): exactly true enables that
        // module's tools route. Needs migration 0047 applied first.
        if (configurationKeys.includes('aiGovernanceEnabled')) {
            if (configuration.aiGovernanceEnabled !== true) throw unavailable();
            aiGovernanceEnabled = true;
        }
        if (configurationKeys.includes('itOptimisationEnabled')) {
            if (configuration.itOptimisationEnabled !== true) throw unavailable();
            itOptimisationEnabled = true;
        }
        if (configurationKeys.includes('activityLogEnabled')) {
            if (configuration.activityLogEnabled !== true) throw unavailable();
            activityLogEnabled = true;
        }
        if (configurationKeys.includes('questionnaireExportGateEnabled')) {
            if (configuration.questionnaireExportGateEnabled !== true || !representativeDetailsEnabled) throw unavailable();
            questionnaireExportGateEnabled = true;
        }
        if (configurationKeys.includes('contactRequestsEnabled')) {
            if (configuration.contactRequestsEnabled !== true) throw unavailable();
            contactRequestsEnabled = true;
        }
        if (configurationKeys.includes('contactRequestEmail')) {
            // Staff notification for a newly stored request; only with the route on.
            if (!contactRequestsEnabled || typeof configuration.contactRequestEmail !== 'function' ||
                isProxy(configuration.contactRequestEmail)) throw unavailable();
            contactRequestEmail = configuration.contactRequestEmail;
        }
        if (configurationKeys.includes('ncsc')) {
            fields(configuration.ncsc, ['resolveSubmissionQuota']);
            ncscQuota = configuration.ncsc.resolveSubmissionQuota;
            if (typeof ncscQuota !== 'function' || isProxy(ncscQuota)) throw unavailable();
        }
        supplied = Object.fromEntries(CONFIG.map(key => [key, configuration[key]]));
        const authKeys = dataKeys(supplied.browserAuthOptions);
        if (!authKeys.includes('env') || !authKeys.includes('store') || authKeys.some(key => !AUTH.includes(key))) throw unavailable();
        authOptions = Object.fromEntries(authKeys.map(key => [key, supplied.browserAuthOptions[key]]));
        authOptions.env = environmentSnapshot(authOptions.env);
        if (configurationKeys.includes('activation')) {
            fields(configuration.activation, ['read', 'writeCompletion']);
            activationPort = Object.freeze({ read: provider(method(configuration.activation, 'read')),
                writeCompletion: provider(method(configuration.activation, 'writeCompletion')) });
            const values = String(authOptions.env.NOFRIES_ADMIN_SUBJECTS || '').split(/[,;\n]/).map(value => value.trim().toLowerCase()).filter(Boolean);
            if (!values.length || values.some(value => !/^[0-9a-f-]{36}:[0-9a-f-]{36}$/.test(value))) throw unavailable();
            for (const value of values) value.split(':').forEach(uuid);
            adminSubjects = new Set(values);
        }
        if (String(authOptions.env.NOFRIES_REQUIRE_AUTH || '').trim().toLowerCase() === 'false') throw unavailable();
        const policy = freeze(copy(supplied.identityPolicy, 16384));
        fields(policy, ['policyId', 'policyRevision', 'issuer', 'identityTenantId', 'audience']);
        fields(supplied.proofStore, ['createOriginalProof', 'readOriginalProof']);
        const originalStore = Object.fromEntries(STORE.map(name => [name, method(authOptions.store, name)]));
        const setupFence = configurationKeys.includes('externalCustomer')
            ? Object.fromEntries(['cancelTransaction', 'settleTransaction', 'revokeTransaction']
                .map(name => [name, method(authOptions.store, name, true)]).filter(([, fn]) => fn)) : {};
        // #734: the per-person sign-out epoch, when the store keeps one. Both
        // methods or neither, so a session check never half-applies.
        const epochStore = Object.fromEntries(['loadSignOutEpoch', 'updateSignOutEpoch']
            .map(name => [name, method(authOptions.store, name, true)]).filter(([, fn]) => fn));
        if (Object.keys(epochStore).length === 1) throw unavailable();
        // #734: the person's session list for Settings, both methods or neither. Display only.
        const listStore = Object.fromEntries(['loadSessionList', 'updateSessionList']
            .map(name => [name, method(authOptions.store, name, true)]).filter(([, fn]) => fn));
        if (Object.keys(listStore).length === 1) throw unavailable();
        const proof = Object.fromEntries(['createOriginalProof', 'readOriginalProof'].map(name => [name, method(supplied.proofStore, name)]));
        const connect = method(supplied.pool, 'connect'), end = method(supplied.pool, 'end');
        clock = supplied.clock; budget = supplied.requestBudgetMs;
        for (const key of ['clock', 'readExternalRuntimeEpoch', 'newRequestId', 'newId', 'newGenerationToken', 'newOperationId']) {
            if (typeof supplied[key] !== 'function' || isProxy(supplied[key])) throw unavailable();
        }
        if (!Number.isSafeInteger(budget) || budget <= 0 || budget > 60000) throw unavailable();
        authOptions.store = Object.freeze({ ...Object.fromEntries(STORE.map(name => [name,
            provider(originalStore[name], { load: name === 'loadSession', consume: name === 'consumeTransaction' })])),
            ...Object.fromEntries(Object.entries(setupFence).map(([name, fn]) => [name, provider(fn)])),
            ...Object.fromEntries(Object.entries(epochStore).map(([name, fn]) => [name, provider(fn, { load: name === 'loadSignOutEpoch' })])),
            ...Object.fromEntries(Object.entries(listStore).map(([name, fn]) => [name, provider(fn, { load: name === 'loadSessionList' })])) });
        if (own(authOptions, 'clientApplication')) {
            const client = authOptions.clientApplication;
            const cache = method(client, 'getTokenCache', true);
            authOptions.clientApplication = Object.freeze({
                getAuthCodeUrl: provider(method(client, 'getAuthCodeUrl')),
                acquireTokenByCode: provider(method(client, 'acquireTokenByCode'), { transferTokenResult: true }),
                // This is genuine cleanup after a token response. It must still
                // settle after expiry; it cannot create dashboard authority.
                ...(cache ? { getTokenCache: cache } : {})
            });
        }
        if (own(authOptions, 'cryptoProvider')) authOptions.cryptoProvider = Object.freeze({
            generatePkceCodes: provider(method(authOptions.cryptoProvider, 'generatePkceCodes'))
        });
        if (own(authOptions, 'randomBytes')) {
            if (typeof authOptions.randomBytes !== 'function' || isProxy(authOptions.randomBytes)) throw unavailable();
            const random = authOptions.randomBytes;
            authOptions.randomBytes = size => { hostClock(); try { return random(size); } catch (_) { throw unavailable(); } };
        }
        Object.freeze(authOptions);
        const epoch = provider(supplied.readExternalRuntimeEpoch);
        operator = createDashboardOperatorSession({ browserAuthOptions: authOptions, identityPolicy: policy,
            proofStore: Object.freeze(Object.fromEntries(Object.entries(proof).map(([name, fn]) => [name, provider(fn)]))),
            clock: hostClock, readExternalRuntimeEpoch: epoch, newRequestId: identifier(supplied.newRequestId), requestBudgetMs: budget });
        browser = createBrowserAuthService({ ...authOptions, now: () => Date.parse(hostClock()) });
        if (configurationKeys.includes('customer')) {
            const customerKeys = dataKeys(configuration.customer);
            const hasIdentityProvider = customerKeys.includes('identityProvider');
            fields(configuration.customer, ['policy', 'resolveActivationBinding',
                ...(hasIdentityProvider ? ['identityProvider', 'identityPolicy'] : [])]);
            if (hasIdentityProvider) customerIdentityProvider = freeze(copy(configuration.customer.identityProvider, 16384));
            fields(configuration.customer.policy, ['begin', 'verify', 'recheck']);
            const customerPolicy = Object.freeze(Object.fromEntries(['begin', 'verify', 'recheck'].map(name =>
                [name, provider(method(configuration.customer.policy, name), { customerStage: 'customer_' + name })])));
            const customerAuth = Object.freeze({ ...authOptions, customerPolicy,
                ...(hasIdentityProvider ? { customerIdentityProvider } : {}) });
            activationBinding = provider(method(configuration.customer, 'resolveActivationBinding'));
            customerBrowser = createBrowserAuthService({ ...customerAuth, now: () => Date.parse(hostClock()) });
            customerSession = createDashboardCustomerSession({ browserAuthOptions: customerAuth,
                identityPolicy: hasIdentityProvider ? configuration.customer.identityPolicy :
                    { ...policy, audience: authOptions.env.NOFRIES_CUSTOMER_ENTRA_CLIENT_ID || policy.audience },
                proofStore: Object.freeze(Object.fromEntries(Object.entries(proof).map(([name, fn]) => [name, provider(fn)]))),
                clock: hostClock, readExternalRuntimeEpoch: epoch, newRequestId: identifier(supplied.newRequestId), requestBudgetMs: budget });
        }
        if (configurationKeys.includes('externalCustomer')) {
            const external = fields(configuration.externalCustomer,
                ['policy', 'resolveActivationBinding', 'identityProvider', 'identityPolicy', 'client']);
            const profile = freeze(copy(external.identityProvider, 16384));
            if (profile.kind !== 'external-id' || String(profile.clientId || '').toLowerCase() ===
                String(authOptions.env.NOFRIES_CUSTOMER_ENTRA_CLIENT_ID || '').trim().toLowerCase()) throw unavailable();
            const clientKeys = dataKeys(external.client);
            const assertion = clientKeys.includes('clientAssertion');
            fields(external.client, [assertion ? 'clientAssertion' : 'clientSecret', ...(clientKeys.includes('clientApplication') ? ['clientApplication'] : [])]);
            if (assertion && (typeof external.client.clientAssertion !== 'function' || isProxy(external.client.clientAssertion))) throw unavailable();
            fields(external.policy, ['begin', 'verify', 'recheck']);
            const customerPolicy = Object.freeze(Object.fromEntries(['begin', 'verify', 'recheck'].map(name =>
                [name, provider(method(external.policy, name), { customerStage: 'customer_' + name })])));
            const customerEnvironment = Object.fromEntries(Object.keys(authOptions.env)
                .filter(key => key !== 'NOFRIES_CUSTOMER_ENTRA_CLIENT_SECRET').map(key => [key, authOptions.env[key]]));
            customerEnvironment.NOFRIES_CUSTOMER_ENTRA_CLIENT_ID = profile.clientId;
            if (!assertion) customerEnvironment.NOFRIES_CUSTOMER_ENTRA_CLIENT_SECRET = external.client.clientSecret;
            const configured = { ...authOptions,
                env: environmentSnapshot(customerEnvironment),
                ...(assertion ? { clientAssertion: external.client.clientAssertion } : {}),
                customerPolicy, customerIdentityProvider: profile, customerTransport: 'external' };
            // Never inherit the staff/legacy client instance for the new app.
            delete configured.clientApplication;
            if (clientKeys.includes('clientApplication')) {
                const client = external.client.clientApplication, cache = method(client, 'getTokenCache', true);
                configured.clientApplication = Object.freeze({
                    getAuthCodeUrl: provider(method(client, 'getAuthCodeUrl')),
                    acquireTokenByCode: provider(method(client, 'acquireTokenByCode'), { transferTokenResult: true }),
                    ...(cache ? { getTokenCache: cache } : {})
                });
            }
            externalAuth = Object.freeze(configured);
            externalBinding = provider(method(external, 'resolveActivationBinding'));
            externalBrowser = createBrowserAuthService({ ...externalAuth, now: () => Date.parse(hostClock()) });
            externalSession = createDashboardCustomerSession({ browserAuthOptions: externalAuth,
                identityPolicy: external.identityPolicy,
                proofStore: Object.freeze(Object.fromEntries(Object.entries(proof).map(([name, fn]) => [name, provider(fn)]))),
                clock: hostClock, readExternalRuntimeEpoch: epoch, newRequestId: identifier(supplied.newRequestId), requestBudgetMs: budget });
        }
        options = Object.freeze({ pool: Object.freeze({ async connect() {
            hostClock();
            // The repository owns a returned client, including when its next
            // clock check fails. Never throw here after successful acquisition.
            try { return await connect(); } catch (_) { throw unavailable(); }
        }, end }), clock: hostClock, instanceId: supplied.instanceId, historyBudget: freeze(copy(supplied.historyBudget, 16384)),
        readExternalRuntimeEpoch: epoch, newId: identifier(supplied.newId),
        readVerifiedOnboardingProof: async () => null, readPreparedCaseCapability: async () => null,
        authoriseOperatorOperation: facts => activationPort !== null && facts.operationType === 'customerActivation' &&
            ['prepare', 'activate'].includes(facts.phase) && facts.capture?.kind === 'operator_dashboard' &&
            adminSubjects.has(facts.capture.identityPayload.identityTenantId + ':' + facts.capture.identityPayload.oid),
        newGenerationToken: identifier(supplied.newGenerationToken) });
        runtime = createPostgresDashboardRuntimeRepository({ ...options, captureRequest,
            ...(activationPort ? { readCustomerActivation: (_request, id) => activationPort.read(id) } : {}),
            ...(consultantAssignmentsEnabled ? { consultantAssignmentsEnabled: true } : {}) });
        logout = createDashboardOperatorLogoutService({ browserAuthOptions: authOptions, captureRequest,
            runtimeOptions: options, newOperationId: identifier(supplied.newOperationId) });
        if (customerBrowser) customerLogout = createDashboardOperatorLogoutService({
            browserAuthOptions: { ...authOptions, customerPolicy: configuration.customer.policy,
                ...(customerIdentityProvider ? { customerIdentityProvider } : {}) }, captureRequest,
            runtimeOptions: options, newOperationId: identifier(supplied.newOperationId) });
        if (externalBrowser) externalLogout = createDashboardOperatorLogoutService({
            browserAuthOptions: externalAuth, captureRequest,
            runtimeOptions: options, newOperationId: identifier(supplied.newOperationId) });
        resources = createDashboardResourceRuntime({ pool: options.pool, clock: hostClock, instanceId: options.instanceId,
            historyBudget: options.historyBudget, captureRequest, readExternalRuntimeEpoch: epoch,
            newId: options.newId, resolveSubmissionQuota: ncscQuota || (() => null),
            ...(ncscQuota ? { ncscEnabled: true } : {}), ...(improvementEnabled ? { improvementEnabled: true } : {}),
            ...(paidFrameworksEnabled ? { paidFrameworksEnabled: true } : {}),
            ...(contactRequestsEnabled ? { contactRequestsEnabled: true } : {}),
            ...(representativeDetailsEnabled ? { representativeDetailsEnabled: true } : {}),
            ...(organisationProfileEnabled ? { organisationProfileEnabled: true } : {}),
            ...(shareLinksEnabled ? { shareLinksEnabled: true } : {}),
            ...(consultantAssignmentsEnabled ? { consultantAssignmentsEnabled: true } : {}),
            ...(activityLogEnabled ? { activityLogEnabled: true } : {}),
            ...(evidenceContent ? { evidenceUploadsEnabled: true, evidenceContent } : {}),
            ...(evidenceReviewsEnabled ? { evidenceReviewsEnabled: true } : {}),
            ...(moreToolsPagesEnabled ? { moreToolsPagesEnabled: true } : {}),
            ...(aiGovernanceEnabled ? { aiGovernanceEnabled: true } : {}),
            ...(itOptimisationEnabled ? { itOptimisationEnabled: true } : {}) });
    } catch (_) { throw unavailable(); }

    function selectedCustomer(cookie) {
        const legacy = !!customerBrowser && /(?:^|;\s*)__Host-nofries-customer=/.test(cookie || '');
        const external = !!externalBrowser && /(?:^|;\s*)__Host-nofries-external-customer=/.test(cookie || '');
        // Do not probe readers: a failed reader may delete the other parent's
        // record. Ambiguous customer selection has no storage side effects.
        if (legacy && external) fail(401, 'dashboard_authentication_required');
        if (external) return { browser: externalBrowser, session: externalSession, logout: externalLogout, binding: externalBinding };
        if (legacy) return { browser: customerBrowser, session: customerSession, logout: customerLogout, binding: activationBinding };
        return null;
    }
    function isCustomer(cookie) { return selectedCustomer(cookie) !== null; }
    async function captureRequest(request) {
        const selected = selectedCustomer(request.headers.cookie);
        if (selected) return selected.session.captureRequest(request);
        return operator.captureRequest(request);
    }

    function start(entry, original = null) {
        try {
            const at = Date.parse(instant(clock())), deadline = at + budget;
            if (!Number.isSafeInteger(deadline)) throw unavailable();
            instant(new Date(deadline).toISOString());
            Object.assign(entry, { startedAt: at, deadline, lastAt: at, expired: false, settled: false, phase: 'starting' });
            entry.timer = setTimeout(() => {
                if (entry.settled) return;
                entry.expired = true;
                if (entry.phase === 'wire' && original && !original.readableEnded && !original.destroyed) original.destroy(unavailable());
            }, budget);
            if (entry.timer.unref) entry.timer.unref();
            if (original) {
                entry.abort = () => { entry.expired = true; };
                original.once('aborted', entry.abort);
                if (original.socket) original.socket.once('close', entry.abort);
            }
        } catch (_) { entry.expired = true; throw unavailable(); }
    }
    function settle(entry, original = null) {
        entry.settled = true;
        clearTimeout(entry.timer);
        if (original && entry.abort) {
            original.removeListener('aborted', entry.abort);
            if (original.socket) original.socket.removeListener('close', entry.abort);
        }
    }
    function transport(original) {
        if (!(original instanceof IncomingMessage) || isProxy(original)) throw unavailable();
        const methodValue = original.method, url = original.originalUrl === undefined ? original.url : original.originalUrl;
        if (typeof methodValue !== 'string' || typeof url !== 'string' || !Array.isArray(original.rawHeaders)) bad();
        const headers = Object.fromEntries(HEADER_NAMES.map(name => [name, []]));
        const raw = original.rawHeaders.slice();
        if (raw.length % 2) bad();
        for (let i = 0; i < raw.length; i += 2) {
            if (typeof raw[i] !== 'string' || typeof raw[i + 1] !== 'string') bad();
            const key = raw[i].toLowerCase();
            if (own(headers, key)) headers[key].push(raw[i + 1]);
        }
        return freeze({ method: methodValue, url, headers });
    }
    function routeFor(snapshot, entry) {
        const split = snapshot.url.indexOf('?'), path = split < 0 ? snapshot.url : snapshot.url.slice(0, split);
        const query = split < 0 ? null : snapshot.url.slice(split + 1);
        const prefix = '/api/dashboard/';
        const pathRoute = path.startsWith(prefix) ? path.slice(prefix.length) : '';
        const asset = paidFrameworksEnabled && rendererAssets.parseAsset(pathRoute, query);
        if (asset) {
            entry.category = 'framework-asset';
            if (snapshot.method !== 'GET') fail(405, 'dashboard_method_not_allowed', { Allow: 'GET' });
            return freeze({ route: 'framework-asset', asset, resource: null, improvementRoute: null, ncscRoute: null });
        }
        const firstPaint = ncscQuota && pathRoute === 'modules/overview' && (query === 'view=first-paint' ||
            improvementEnabled && query === 'view=first-paint&actions=1');
        const route = firstPaint ? 'overview' : pathRoute;
        const workQueue = improvementEnabled && route === 'work-queue';
        // Default off: without the flag this path stays an unknown route (404), before any body is read.
        const contact = contactRequestsEnabled && route === 'contact-requests';
        const paid = paidFrameworksEnabled && parsePaidRoute(route, liveAssessmentEnabled);
        // Default off: without the flag this path stays an unknown route (404) before any directory read.
        const paidStatusRoute = paidFrameworksEnabled && route === 'organisations/paid-framework-status';
        let paidCursor = null, paidStatus = null;
        const details = representativeDetailsEnabled && route === 'representative-details';
        // Default off: without the flag this path stays an unknown route (404), before any body is read.
        const profile = organisationProfileEnabled && route === 'organisation-profile';
        const shares = shareLinksEnabled && route === 'share-links';
        // Default off (#765 B): without the flag this path stays an unknown route (404).
        const consultants = consultantAssignmentsEnabled && route === 'consultants';
        // Default off (#734 B): without the flag this path stays an unknown route (404).
        const activity = activityLogEnabled && route === 'activity';
        const toolModule = moduleForRoute(route, { aiGovernanceEnabled, itOptimisationEnabled });
        let resource = null, ncscRoute = null, improvementRoute = null;
        if (improvementEnabled && ['improvement/plans', 'improvement/list', 'improvement/view', 'improvement/editor', 'improvement/execute', 'improvement/risks'].includes(route)) {
            improvementRoute = route.slice('improvement/'.length);
        }
        if (ncscQuota && (route === 'ncsc/assessments' || route.startsWith('ncsc/assessments/'))) {
            ncscRoute = route === 'ncsc/assessments' ? '' : route.slice('ncsc/assessments/'.length);
            if (route.endsWith('/')) fail(404, 'dashboard_not_found');
            if (ncscRoute) {
                const parts = ncscRoute.split('/');
                let id;
                try { id = decodeURIComponent(parts[0]); } catch (_) { fail(404, 'dashboard_not_found'); }
                if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(id) || encodeURIComponent(id) !== parts[0] ||
                    parts.length > 2 || parts.length === 2 && !['save', 'submit', 'reviewed', ...(liveAssessmentEnabled ? ['amend', 'confirm'] : []), ...(naReviewEnabled ? ['applicability'] : []), ...(assessmentReportEnabled ? ['report'] : [])].includes(parts[1])) fail(404, 'dashboard_not_found');
                ncscRoute = id + (parts.length === 2 ? '/' + parts[1] : '');
            }
        }
        const methods = { ...(firstPaint ? { overview: ['GET'] } : {}), session: ['GET', 'POST'], organisations: ['GET'], selection: ['POST'], logout: ['POST'], evidence: ['GET'],
            ...(paidFrameworksEnabled ? { 'evidence/access-reviews': ['POST'], 'evidence/admin-reports': ['POST'], 'evidence/device-health': ['POST'], 'evidence/microsoft-365': ['POST'], 'evidence/google-workspace': ['POST'], obligations: ['GET', 'POST'], 'health/proof-packs': ['POST'], 'api-keys': ['GET', 'POST'], webhooks: ['GET', 'POST'] } : {}),
            ...(evidenceContent ? { 'evidence/upload': ['POST'], 'evidence/content': ['GET'] } : {}) };
        if (!workQueue && !contact && !details && !profile && !toolModule && !shares && !consultants && !activity && !paid && !paidStatusRoute && ncscRoute === null && improvementRoute === null && !own(methods, route)) {
            try { resource = hostResourceForRoute(route); } catch (_) { fail(404, 'dashboard_not_found'); }
        }
        entry.category = toolModule ? 'tools' : profile ? 'organisation-profile' : shares ? 'share-links' : consultants ? 'consultants' : activity ? 'activity' : paid || paidStatusRoute ? 'frameworks' : improvementRoute !== null ? 'improvement' : ncscRoute === null ? route : 'ncsc';
        const allow = paid ? (paid.mutation ? ['POST'] : paid.assessmentId ? ['GET'] : ['GET', 'POST']) : details || profile || toolModule || shares || consultants ? ['GET', 'POST'] : workQueue || paidStatusRoute || activity ? ['GET'] : contact ? ['POST'] : improvementRoute !== null ? ['execute', 'risks'].includes(improvementRoute) ? ['POST'] : ['GET']
            : ncscRoute !== null ? (ncscRoute === '' || ncscRoute.endsWith('/applicability') || ncscRoute.endsWith('/reviewed') ? ['GET', 'POST'] : ncscRoute.endsWith('/report') ? ['GET'] : ncscRoute.includes('/') ? ['POST'] : ['GET']) : resource ? ['GET'] : methods[route];
        if (!allow.includes(snapshot.method)) fail(405, 'dashboard_method_not_allowed', { Allow: allow.join(', ') });
        const directory = { limit: 50, afterBindingId: null };
        let evidenceSelector = null, evidenceUpload = null, evidenceDownload = false;
        let improvementSelector = null;
        let workQueueSelector = null;
        const ncscQuery = {};
        if (paid && !paid.assessmentId && snapshot.method === 'GET' && query !== null && liveAssessmentEnabled && query.startsWith('view=')) {
            // #948 live view: ?view=current, or ?view=history with an optional before=<id>.
            const match = /^view=(current|history)(?:&before=([^&=]+))?$/.exec(query);
            if (!match || (match[2] !== undefined && match[1] !== 'history')) bad();
            let before = null;
            if (match[2] !== undefined) {
                try { before = decodeURIComponent(match[2]); } catch { bad(); }
                if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(before) || encodeURIComponent(before) !== match[2]) bad();
            }
            paid.live = { view: match[1], before };
        } else if (paid && !paid.assessmentId && snapshot.method === 'GET' && query !== null) {
            const match = /^afterAssessmentId=([^&=]+)$/.exec(query);
            if (!match) bad();
            try { paidCursor = decodeURIComponent(match[1]); } catch { bad(); }
            if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(paidCursor) || encodeURIComponent(paidCursor) !== match[1]) bad();
        } else if (paidStatusRoute) {
            // Only the chooser's own directory position. No subject, tenant,
            // organisation, framework or version can be supplied.
            let afterBindingId = null;
            if (query !== null) {
                const match = /^afterBindingId=([0-9a-f-]{36})$/.exec(query);
                if (!match) bad();
                try { afterBindingId = uuid(match[1]); } catch (_) { bad(); }
            }
            paidStatus = freeze({ afterBindingId });
        } else if (workQueue) {
            const values = {};
            if (query !== null) {
                if (!query || query.length > 3072) bad();
                for (const pair of query.split('&')) {
                    const pieces = pair.split('=');
                    if (pieces.length !== 2 || !['limit', 'cursor'].includes(pieces[0]) || own(values, pieces[0])) bad();
                    let decoded;
                    try { decoded = decodeURIComponent(pieces[1]); } catch (_) { bad(); }
                    if (encodeURIComponent(decoded) !== pieces[1]) bad();
                    values[pieces[0]] = decoded;
                }
            }
            if (own(values, 'limit') && !/^(?:[1-9]|[1-4][0-9]|50)$/.test(values.limit)) bad();
            workQueueSelector = normaliseConsultantWorkQueuePage({ limit: own(values, 'limit') ? Number(values.limit) : 50,
                cursor: values.cursor ?? null });
        } else if (improvementRoute === 'plans') {
            const values = {};
            if (query !== null) {
                if (!query || query.length > 2048) bad();
                for (const pair of query.split('&')) {
                    const pieces = pair.split('=');
                    if (pieces.length !== 2 || !['limit', 'afterPlanId'].includes(pieces[0]) || own(values, pieces[0])) bad();
                    let decoded;
                    try { decoded = decodeURIComponent(pieces[1]); } catch (_) { bad(); }
                    if (encodeURIComponent(decoded) !== pieces[1]) bad();
                    values[pieces[0]] = decoded;
                }
            }
            if (own(values, 'limit') && !/^(?:[1-9]|[1-4][0-9]|50)$/.test(values.limit)) bad();
            improvementSelector = normaliseImprovementPlanPage({ limit: own(values, 'limit') ? Number(values.limit) : 20,
                afterPlanId: values.afterPlanId ?? null });
        } else if (improvementRoute !== null && !['execute', 'risks'].includes(improvementRoute)) {
            // One canonical encoding per value; no form aliases, repeated keys
            // or tenant/identity inputs. Defaults match the retained list codec.
            if (!query || query.length > 2048) bad();
            const values = {};
            for (const pair of query.split('&')) {
                const pieces = pair.split('=');
                const keys = improvementRoute === 'editor' ? ['planId'] : ['planId', 'status', 'owner', 'overdueOnly'];
                if (pieces.length !== 2 || !keys.includes(pieces[0]) || own(values, pieces[0])) bad();
                let decoded;
                try { decoded = decodeURIComponent(pieces[1]); } catch (_) { bad(); }
                if (encodeURIComponent(decoded) !== pieces[1]) bad();
                values[pieces[0]] = decoded;
            }
            if (!own(values, 'planId') || own(values, 'overdueOnly') && !['true', 'false'].includes(values.overdueOnly)) bad();
            improvementSelector = improvementRoute === 'editor' ? normaliseImprovementSelector({ planId: values.planId })
                : normaliseImprovementActionListSelector({ planId: values.planId,
                filters: { status: values.status ?? 'all', owner: values.owner ?? 'all', overdueOnly: values.overdueOnly === 'true' } });
        } else if (ncscRoute === '' && snapshot.method === 'GET' && query !== null) {
            if (!query) bad();
            for (const pair of query.split('&')) {
                const pieces = pair.split('=');
                if (pieces.length !== 2 || !['limit', 'afterAssessmentId', ...(liveAssessmentEnabled ? ['view', 'before'] : [])].includes(pieces[0]) || own(ncscQuery, pieces[0])) bad();
                const [key, value] = pieces;
                if (key === 'limit') {
                    if (!/^(?:[1-9][0-9]?|100)$/.test(value)) bad();
                    ncscQuery[key] = value;
                } else if (key === 'view') {
                    // #948 live view: ?view=current or ?view=trend, or ?view=history with an optional before=<id>.
                    if (!['current', 'history', 'trend'].includes(value)) bad();
                    ncscQuery[key] = value;
                } else {
                    let id;
                    try { id = decodeURIComponent(value); } catch (_) { bad(); }
                    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(id) || encodeURIComponent(id) !== value) bad();
                    ncscQuery[key] = id;
                }
            }
            if (own(ncscQuery, 'view') ? own(ncscQuery, 'limit') || own(ncscQuery, 'afterAssessmentId') ||
                own(ncscQuery, 'before') && ncscQuery.view !== 'history' : own(ncscQuery, 'before')) bad();
        } else if (route === 'evidence/upload') {
            // ?level=<Internal|Confidential|Restricted>[&tags=personal[,high-risk-personal]], nothing else.
            const match = query === null ? null : /^level=(Internal|Confidential|Restricted)(?:&tags=(personal|personal%2Chigh-risk-personal))?$/.exec(query);
            if (!match) bad();
            const tags = match[2] ? decodeURIComponent(match[2]).split(',') : [];
            const expected = { Internal: 0, Confidential: 1, Restricted: 2 }[match[1]];
            // Personal needs at least Confidential; high-risk personal needs Restricted.
            if (tags.length > expected || match[1] === 'Restricted' && tags.length === 1) bad();
            evidenceUpload = freeze({ level: match[1], tags });
        } else if (route === 'evidence' || route === 'evidence/content') {
            // One canonical encoded opaque identifier; no alternate keys, form
            // aliases or repeated decoding. It never becomes a path or log field.
            if (query === null || !query.startsWith('artefactId=')) bad();
            const encoded = query.slice('artefactId='.length);
            // At most 180 UTF-16 units, each needing at most nine URL bytes.
            if (!encoded || encoded.length > 1620) bad();
            try {
                const artefactId = decodeURIComponent(encoded);
                if (encodeURIComponent(artefactId) !== encoded) bad();
                evidenceSelector = normaliseEvidenceMetadataSelector({ artefactId });
            } catch (_) { bad(); }
            evidenceDownload = route === 'evidence/content';
        } else if (route === 'organisations' && query !== null) {
            if (!query) bad();
            const seen = new Set();
            for (const pair of query.split('&')) {
                const pieces = pair.split('=');
                if (pieces.length !== 2 || !['limit', 'afterBindingId'].includes(pieces[0]) || seen.has(pieces[0])) bad();
                const [key, value] = pieces; seen.add(key);
                if (key === 'limit') {
                    if (!/^(?:[1-9]|[1-9][0-9]|100)$/.test(value)) bad();
                    directory.limit = Number(value);
                } else { try { directory.afterBindingId = uuid(value); } catch (_) { bad(); } }
            }
        } else if (['app.js', 'dashboard.css'].includes(route) && query !== null) {
            if (!/^v=[A-Za-z0-9_-]{43}$/.test(query)) bad();
        } else if (!firstPaint && query !== null) bad();
        return freeze({ route, paid, paidCursor, paidStatus, contact, details, profile, toolModule, shares, consultants, activity, resource, overviewActions: firstPaint && query === 'view=first-paint&actions=1', assetVersion: ['app.js', 'dashboard.css'].includes(route) && query ? query.slice(2) : null, directory, evidenceSelector, evidenceUpload, evidenceDownload, ncscRoute, ncscQuery, improvementRoute, improvementSelector, workQueueSelector });
    }
    async function readWire(original, entry, snapshot, limit) {
        entry.phase = 'wire';
        if (original.readableEncoding || original.readableEnded || own(original, 'body') && original.body !== undefined) bad();
        if (original.aborted || original.destroyed && !original.readableEnded) throw unavailable();
        let mediaFailure = false;
        if (snapshot.method === 'POST') {
            const types = snapshot.headers['content-type'], encodings = snapshot.headers['content-encoding'];
            mediaFailure = types.length !== 1 || !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?\s*$/i.test(types[0]) ||
                encodings.length > 1 || encodings.length === 1 && encodings[0].trim().toLowerCase() !== 'identity';
        }
        const bytes = await new Promise((resolve, reject) => {
            let count = 0, chunks = [], finished = false;
            function cleanup() {
                original.removeListener('data', onData); original.removeListener('end', onEnd);
                original.removeListener('error', onError); original.removeListener('close', onClose);
            }
            function done(error) {
                if (finished) return;
                finished = true; cleanup();
                if (entry.wireFailure) reject(entry.wireFailure);
                else if (error) reject(error);
                else if (snapshot.method === 'GET' && count) reject(new HostError(400, 'dashboard_input_invalid'));
                else resolve(Buffer.concat(chunks, count));
                chunks = [];
            }
            function onData(chunk) {
                if (!Buffer.isBuffer(chunk)) { done(new HostError(400, 'dashboard_input_invalid')); return; }
                count += chunk.length;
                if (count > limit && !entry.wireFailure) entry.wireFailure = new HostError(413, 'dashboard_request_too_large');
                if (count <= limit && !(snapshot.method === 'GET' && count)) chunks.push(chunk);
                else chunks = [];
            }
            function onEnd() { done(); }
            function onError() { done(unavailable()); }
            function onClose() { if (!original.readableEnded) done(unavailable()); }
            original.on('data', onData); original.once('end', onEnd); original.once('error', onError); original.once('close', onClose);
            if (original.readableEnded) done();
        });
        entry.phase = 'validated-wire';
        if (mediaFailure) fail(415, 'dashboard_unsupported_media_type');
        if (snapshot.method === 'GET') return undefined;
        let value;
        try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)); }
        catch (_) { bad(); }
        if (!value || typeof value !== 'object' || Array.isArray(value)) bad();
        return value;
    }
    function commandFor({ route, toolModule }, input) {
        try {
            if (route === 'session' && input.action === 'customer_activation') {
                fields(input, ['action', 'activationId', 'phase']); uuid(input.activationId);
                if (!['prepare', 'activate'].includes(input.phase)) bad();
            }
            else if (route === 'session') { fields(input, ['operationId']); uuid(input.operationId); }
            else if (route === 'selection') { fields(input, ['bindingId', 'expectedGeneration', 'operationId']); uuid(input.bindingId); digest(input.expectedGeneration); uuid(input.operationId); }
            else if (route === 'logout') fields(input, []);
            else if (route === 'representative-details') return normaliseRepresentativeDetails(input);
            else if (route === 'organisation-profile') return normaliseOrganisationProfile(input);
            else if (route === 'evidence/access-reviews') return require('./adminReports/accessReview').command(input);
            else if (route === 'evidence/admin-reports') return require('./adminReports/confirmedImport').command(input);
            else if (route === 'evidence/device-health') return require('./integrations/dattoDeviceHealthImport').command(input);
            else if (route === 'evidence/microsoft-365') return require('./integrations/microsoft365Connection').command(input);
            else if (route === 'evidence/google-workspace') return require('./integrations/googleWorkspaceConnection').command(input);
            else if (route === 'improvement/risks') return require('./improvementPlan/riskReviews').command(input);
            else if (route === 'obligations') return normaliseObligationCommand(input);
            else if (route === 'health/proof-packs') return normaliseHealthCommand(input);
            else if (route === 'api-keys') return normaliseApiKeyCommand(input);
            else if (route === 'webhooks') return normaliseWebhookCommand(input);
            else if (toolModule === 'own_requirements') return normaliseOwnRequirementsCommand(input);
            else if (toolModule) return normaliseToolCommand(toolModule, input);
            else if (route === 'share-links') return normaliseShareLinkCommand(input);
            else if (route === 'consultants') return normaliseConsultantCommand(input);
            else if (route === 'contact-requests') return normaliseContactRequest(input);
            return freeze(copy(input, MAX_WIRE));
        } catch (_) { bad(); }
    }
    async function authenticated(cookie) {
        const selected = selectedCustomer(cookie);
        let result;
        try { result = await bounded(() => (selected?.browser || browser).readSessionDetails(cookie)); }
        catch (error) {
            // Check the original host budget before turning an awaited genuine
            // invalid parent into a sign-in requirement.
            hostClock();
            if (error instanceof BrowserAuthError && (error.statusCode === 401 ||
                error.statusCode === 400 && error.code === 'browser_auth_email_invalid')) fail(401, 'dashboard_authentication_required');
            throw unavailable();
        }
        if (!result) fail(401, 'dashboard_authentication_required');
    }
    // #1397: bindings held through joined colleague rows; none when the runtime lacks the read.
    async function colleagueBindingsOf(privateRequest) {
        if (typeof runtime.colleagueBindings !== 'function') return [];
        const value = await bounded(() => runtime.colleagueBindings(privateRequest), 'runtime');
        if (!Array.isArray(value) || value.length > 100) fail(503, 'dashboard_unavailable');
        return value.map(item => uuid(item));
    }
    async function approvedCustomerBinding(req) {
        const selected = selectedCustomer(req.headers.cookie);
        if (!selected) fail(403, 'dashboard_access_denied');
        const binding = await bounded(() => selected.binding(req));
        try {
            const value = copy(binding, 8192);
            fields(value, ['bindingId', 'scope', ...(own(value, 'accountLabel') ? ['accountLabel'] : []), ...(own(value, 'accountName') ? ['accountName'] : []), ...(own(value, 'accountType') ? ['accountType'] : []),
                ...(own(value, 'ownDeferredAgreement') ? ['ownDeferredAgreement'] : []), ...(own(value, 'clientSetupAvailable') ? ['clientSetupAvailable'] : [])]);
            if (own(value, 'accountLabel') && (typeof value.accountLabel !== 'string' || !value.accountLabel.trim() || value.accountLabel.length > 254 || /[\u0000-\u001f\u007f-\u009f]/u.test(value.accountLabel))) throw new Error();
            if (own(value, 'accountName') && (typeof value.accountName !== 'string' || value.accountName !== value.accountName.trim() || !value.accountName || value.accountName.length > 160 || /[\u0000-\u001f\u007f-\u009f\p{Cf}]/u.test(value.accountName))) throw new Error();
            uuid(value.bindingId); fields(value.scope, ['tenantId', 'organisationId']);
            if (own(value, 'accountType') && !['company', 'consultant'].includes(value.accountType)) throw new Error();
            if (own(value, 'ownDeferredAgreement') && (value.ownDeferredAgreement !== true || value.accountType !== 'company')) throw new Error();
            if (own(value, 'clientSetupAvailable') && (value.clientSetupAvailable !== true || value.accountType !== 'consultant')) throw new Error();
            return freeze(value);
        } catch (_) { fail(403, 'dashboard_access_denied'); }
    }
    async function evidenceBinding(privateRequest, expectedGeneration) {
        let bound;
        try { bound = await resources.forRequest(privateRequest, { expectedGeneration }); }
        catch (error) {
            if (error instanceof DashboardPersistenceError && error.code === 'dashboard_access_denied' && error.statusCode === 403) {
                throw new EvidenceMetadataError('evidence_access_denied', 403);
            }
            throw new EvidenceMetadataError();
        }
        let context;
        try { context = requireEvidenceContext(await bound.requestContext.resolve(privateRequest)); }
        catch (error) {
            if (error instanceof EvidenceMetadataError) throw error;
            throw new EvidenceMetadataError();
        }
        return { bound, context };
    }
    async function execute(original, entry) {
        const selected = routeFor(entry.transport, entry);
        entry.category = selected.paid || selected.paidStatus ? 'frameworks' : selected.improvementRoute !== null ? 'improvement' : selected.ncscRoute === null ? selected.route : 'ncsc';
        entry.resource = selected.resource !== null;
        const snapshot = entry.transport;
        const purposes = snapshot.headers['x-nofries-dashboard-purpose'];
        const expectedOperator = purposes.length !== 0;
        if (expectedOperator) {
            if (selected.route !== 'session' || purposes.length !== 1 || purposes[0] !== 'operator_dashboard') bad();
            // This header restricts the expected purpose; it cannot override a
            // competing customer cookie or select a different parent session.
            // Reject before any customer authentication, cleanup or activation.
            if (snapshot.headers.cookie.some(value => /(?:^|;)\s*__Host-nofries-(?:external-)?customer\s*=/.test(value))) {
                fail(403, 'dashboard_access_denied');
            }
        }
        // An evidence file body is read only after sign-in is checked (#999).
        const wireLimit = selected.route === 'evidence/access-reviews' || selected.route === 'evidence/admin-reports' ? 2048 : selected.route === 'evidence/device-health' ? 512 : selected.route === 'evidence/microsoft-365' || selected.route === 'evidence/google-workspace' ? 6144 : MAX_WIRE;
        const input = selected.evidenceUpload ? undefined : await bounded(() => readWire(original, entry, snapshot, wireLimit), 'wire');
        const command = snapshot.method === 'POST' && !selected.evidenceUpload ? commandFor(selected, input) : undefined;
        if (expectedOperator && command?.action) bad();
        const privateRequest = Object.freeze({ method: snapshot.method,
            ...(selected.ncscRoute !== null ? { query: selected.ncscQuery, ...(command === undefined ? {} : { body: command }) } : {}), headers: Object.freeze({ cookie: snapshot.headers.cookie.join('; '),
            origin: snapshot.headers.origin.join(', '), 'sec-fetch-site': snapshot.headers['sec-fetch-site'].join(', ') }) });
        if (snapshot.method === 'POST') await bounded(async () => {
            try { assertExactSameOriginRequest(privateRequest, authOptions.env); } catch (_) { fail(403, 'dashboard_access_denied'); }
            return true;
        });
        entry.phase = 'providers';
        await authenticated(privateRequest.headers.cookie);
        if (selected.asset) {
            const asset = selected.asset;
            const session = await bounded(() => runtime.readSession(privateRequest), 'runtime');
            if (!session.selectedBindingId || !rendererAssets.matchesSelection(asset, session.generation)) fail(403, 'dashboard_access_denied');
            let bound;
            try { bound = await bounded(() => resources.forRequest(privateRequest, { expectedGeneration: session.generation })); }
            catch (error) {
                if (error instanceof DashboardPersistenceError && error.code === 'dashboard_access_denied' && error.statusCode === 403) {
                    fail(403, 'dashboard_access_denied');
                }
                throw error;
            }
            // #507 supplies the registered-publication read and all its guards.
            if (typeof bound.paid !== 'function') fail(404, 'dashboard_not_found');
            const file = rendererAssets.packagedAsset(asset);
            if (!file) fail(404, 'dashboard_not_found');
            await bounded(() => bound.paid({ profileId: asset.ref.profileId, version: asset.ref.version,
                assessmentId: null, mutation: null }, undefined, null, check => { entry.disclosureCheck = check; }));
            if (typeof entry.disclosureCheck !== 'function') fail(403, 'dashboard_access_denied');
            return file;
        }
        if (selected.route === 'session' && command?.action === 'customer_activation') {
            if (!activationPort || isCustomer(privateRequest.headers.cookie)) fail(403, 'dashboard_access_denied');
            const result = await bounded(() => runtime.customerActivation(privateRequest,
                { activationId: command.activationId, phase: command.phase }), 'runtime');
            if (result.phase === 'activated') await bounded(() => activationPort.writeCompletion(result));
            return response(200, { schemaVersion: 1, phase: result.phase,
                next: result.phase === 'prepared' ? 'customer_terms' : 'owner_finalisation' });
        }
        let expectedGeneration = null;
        if (selected.route === 'overview' || selected.route === 'evidence/access-reviews' || selected.route === 'evidence/admin-reports' || selected.route === 'evidence/device-health' || selected.route === 'evidence/microsoft-365' || selected.route === 'evidence/google-workspace' || selected.route === 'obligations' || selected.route === 'health/proof-packs' || selected.route === 'api-keys' || selected.route === 'webhooks' || selected.paid || selected.paidStatus || selected.contact || selected.details || selected.profile || selected.toolModule || selected.shares || selected.consultants || selected.activity || selected.workQueueSelector || selected.improvementRoute !== null || selected.ncscRoute !== null || selected.evidenceSelector || selected.evidenceUpload || selected.resource && selected.resource.requiresGeneration) {
            const generations = snapshot.headers['x-nofries-dashboard-generation'];
            try { if (generations.length !== 1) throw new Error(); expectedGeneration = digest(generations[0]); }
            catch (_) { fail(403, 'dashboard_access_denied'); }
        }
        if (selected.route === 'overview') {
            // The binder memoizes by request identity. Give each subread its own
            // request so it performs all three session captures, as a separate GET would.
            // Only a binding denial is a confirmed loss of dashboard access.
            const bind = async request => {
                try { return await resources.forRequest(request, { expectedGeneration }); }
                catch (error) {
                    if (error instanceof DashboardPersistenceError && error.code === 'dashboard_access_denied' && error.statusCode === 403) {
                        fail(403, 'dashboard_access_denied');
                    }
                    throw unavailable();
                }
            };
            // An assessment refusal answers as the separate NCSC route does, so the
            // browser keeps its picture-local refusal instead of clearing the dashboard.
            const assessment = (method, selector) => bounded(async () => {
                const request = Object.freeze({ ...privateRequest });
                const bound = await bind(request);
                try {
                    return await createNcscAssessmentService({ repository: bound.ncsc, requestContext: bound.requestContext })[method](request, selector);
                } catch (error) {
                    if (error instanceof TenantRequestContextError ||
                        error instanceof NcscAssessmentError && error.code === 'ncsc_access_denied' && error.statusCode === 403) fail(403, 'ncsc_access_denied');
                    throw unavailable();
                }
            });
            const page = await assessment('list', { limit: 50, afterAssessmentId: null });
            const assessmentId = preferredAssessmentId(page.assessments);
            const detail = assessmentId ? await assessment('read', { assessmentId }) : null;
            let actions = null;
            if (selected.overviewActions) {
                const improvement = work => bounded(async () => {
                    const bound = await bind(Object.freeze({ ...privateRequest }));
                    return work(bound.improvement);
                });
                let index = null, lists = null;
                try {
                    index = await improvement(service => service.plans({ limit: OVERVIEW_PLAN_LIMIT, afterPlanId: null }));
                    if (index.plans.length <= OVERVIEW_PLAN_LIMIT) {
                        lists = [];
                        for (const plan of index.plans) {
                            lists.push(await improvement(service => service.list({ planId: plan.planId,
                                filters: { status: 'all', owner: 'all', overdueOnly: false } })));
                        }
                    }
                } catch (error) {
                    if (error instanceof HostError) throw error;
                    // An expired request budget still fails the whole bundle.
                    hostClock();
                    // Omit the optional Actions card only for a proven availability
                    // failure, as the separate reads allow. A refusal may mean access
                    // was revoked mid-bundle, so no earlier read is returned.
                    const availability = (error instanceof ImprovementActionListError && error.code === 'improvement_list_unavailable' ||
                        error instanceof ImprovementPlanServiceError && error.code === 'improvement_unavailable' ||
                        error instanceof BrowserAuthError && error.code === 'browser_auth_dashboard_unavailable') && error.statusCode === 503;
                    if (!availability) {
                        if (error && error.statusCode === 403 || error instanceof TenantRequestContextError) fail(403, 'improvement_list_access_denied');
                        throw unavailable();
                    }
                    index = null; lists = null;
                }
                if (index !== null) {
                    // An inconsistent index or plan revision is not a partial answer.
                    if (lists === null || lists.some((list, i) => list.scope.planId !== index.plans[i].planId ||
                        list.planRevision !== index.plans[i].planRevision)) throw unavailable();
                    actions = { lists, more: index.nextAfterPlanId !== null };
                }
            }
            return withWitness(response(200, { page, detail, actions }));
        }
        if (selected.workQueueSelector) {
            if (!isCustomer(privateRequest.headers.cookie)) fail(403, 'dashboard_access_denied');
            const approved = await approvedCustomerBinding(privateRequest);
            if (approved.accountType !== 'consultant') fail(403, 'dashboard_access_denied');
            entry.disclosureCheck = () => resources.assertWorkQueueDisclosure(privateRequest);
            return response(200, await bounded(() => resources.readWorkQueue(privateRequest,
                { expectedGeneration }, selected.workQueueSelector)));
        }
        if (selected.paidStatus) {
            if (!isCustomer(privateRequest.headers.cookie) || typeof resources.readPaidFrameworkStatus !== 'function') fail(403, 'dashboard_access_denied');
            const approved = await approvedCustomerBinding(privateRequest);
            if (approved.accountType !== 'consultant') fail(403, 'dashboard_access_denied');
            const value = await bounded(() => resources.readPaidFrameworkStatus(privateRequest, { expectedGeneration },
                selected.paidStatus, check => { entry.disclosureCheck = check; }));
            if (typeof entry.disclosureCheck !== 'function') throw new PaidAssessmentError();
            const page = response(200, value);
            return selected.paidStatus.afterBindingId === null ? withWitness(page) : page;
        }
        if (selected.paid) {
            return response(200, await bounded(async () => {
                let bound;
                try { bound = await resources.forRequest(privateRequest, { expectedGeneration }); }
                catch (error) {
                    const denied = error instanceof DashboardPersistenceError && error.code === 'dashboard_access_denied' && error.statusCode === 403;
                    throw new PaidAssessmentError(denied ? 'access_denied' : 'unavailable');
                }
                const value = await bound.paid(selected.paid, command, selected.paidCursor, check => { entry.disclosureCheck = check; });
                if (typeof entry.disclosureCheck !== 'function') throw new PaidAssessmentError();
                return value;
            }));
        }
        if (selected.details) {
            if (!isCustomer(privateRequest.headers.cookie)) fail(403, 'dashboard_access_denied');
            return response(200, await bounded(async () => {
                let bound;
                try { bound = await resources.forRequest(privateRequest, { expectedGeneration }); }
                catch (error) {
                    const denied = error instanceof DashboardPersistenceError && error.code === 'dashboard_access_denied' && error.statusCode === 403;
                    throw new RepresentativeDetailsError(denied ? 'representative_details_access_denied' : 'representative_details_unavailable', denied ? 403 : 503);
                }
                // Only the read projection uses the authenticated enrolled scope.
                // Writes retain their existing authority and evidence checks.
                const account = command === undefined && questionnaireExportGateEnabled
                    ? await approvedCustomerBinding(privateRequest) : null;
                return bound.representativeDetails(command, account?.ownDeferredAgreement ? account.scope : null);
            }));
        }
        if (selected.profile) {
            // Customer sessions only: staff do not edit an organisation's own profile here.
            if (!isCustomer(privateRequest.headers.cookie)) fail(403, 'dashboard_access_denied');
            const result = await bounded(async () => {
                let bound;
                try { bound = await resources.forRequest(privateRequest, { expectedGeneration }); }
                catch (error) {
                    const denied = error instanceof DashboardPersistenceError && error.code === 'dashboard_access_denied' && error.statusCode === 403;
                    throw new OrganisationProfileError(denied ? 'organisation_profile_access_denied' : 'organisation_profile_unavailable', denied ? 403 : 503);
                }
                return bound.organisationProfile(command);
            });
            // A stale save: the transaction finished its final checks, so the
            // current profile may be shown for the person to review.
            if (result && result.conflict) {
                logFailure(entry.category, 409, 'organisation_profile_conflict');
                return response(409, { code: 'organisation_profile_conflict', profile: result.conflict });
            }
            return response(200, result);
        }
        if (['evidence/access-reviews', 'evidence/admin-reports', 'evidence/device-health', 'evidence/microsoft-365', 'evidence/google-workspace'].includes(selected.route)) {
            const account = await approvedCustomerBinding(privateRequest);
            if (account.accountType !== 'company') fail(403, 'dashboard_access_denied');
            const { bound } = await evidenceBinding(privateRequest, expectedGeneration);
            const method = { 'evidence/access-reviews': 'accessReview', 'evidence/admin-reports': 'adminReport', 'evidence/device-health': 'deviceHealth', 'evidence/microsoft-365': 'microsoft365', 'evidence/google-workspace': 'googleWorkspace' }[selected.route];
            const result = await bounded(() => bound[method](account, command, check => { entry.disclosureCheck = check; }));
            if (typeof entry.disclosureCheck !== 'function') throw new EvidenceMetadataError();
            return response(200, result);
        }
        if (selected.route === 'health/proof-packs') {
            // Customer sessions only. Each service re-checks the paid plan, the health switch and assessment permission.
            if (!isCustomer(privateRequest.headers.cookie)) fail(403, 'dashboard_access_denied');
            const result = await bounded(async () => {
                let bound;
                try { bound = await resources.forRequest(privateRequest, { expectedGeneration }); }
                catch (error) {
                    const denied = error instanceof DashboardPersistenceError && error.code === 'dashboard_access_denied' && error.statusCode === 403;
                    throw new HealthProofError(denied ? 'health_proof_denied' : 'health_proof_unavailable', denied ? 403 : 503);
                }
                if (typeof bound.healthPacks !== 'function') throw new HealthProofError('health_proof_unavailable', 503);
                return bound.healthPacks(command, check => { entry.disclosureCheck = check; });
            });
            if (typeof entry.disclosureCheck !== 'function') throw new HealthProofError('health_proof_unavailable', 503);
            return response(200, result);
        }
        if (selected.route === 'obligations') {
            // Customer sessions only. Each service re-checks the paid plan and assessment permission.
            if (!isCustomer(privateRequest.headers.cookie)) fail(403, 'dashboard_access_denied');
            const result = await bounded(async () => {
                let bound;
                try { bound = await resources.forRequest(privateRequest, { expectedGeneration }); }
                catch (error) {
                    const denied = error instanceof DashboardPersistenceError && error.code === 'dashboard_access_denied' && error.statusCode === 403;
                    throw new ReviewQueueError(denied ? 'obligation_review_denied' : 'obligation_review_unavailable', denied ? 403 : 503);
                }
                if (typeof bound.obligations !== 'function') throw new ReviewQueueError('obligation_review_unavailable', 503);
                return bound.obligations(command === undefined ? null : command, check => { entry.disclosureCheck = check; });
            });
            if (typeof entry.disclosureCheck !== 'function') throw new ReviewQueueError('obligation_review_unavailable', 503);
            return response(200, result);
        }
        if (selected.route === 'api-keys') {
            // Customer sessions only. The service re-checks the admin role, the paid plan and the api_access switch.
            if (!isCustomer(privateRequest.headers.cookie)) fail(403, 'dashboard_access_denied');
            const result = await bounded(async () => {
                let bound;
                try { bound = await resources.forRequest(privateRequest, { expectedGeneration }); }
                catch (error) {
                    const denied = error instanceof DashboardPersistenceError && error.code === 'dashboard_access_denied' && error.statusCode === 403;
                    throw new ApiKeyError(denied ? 'api_key_denied' : 'api_key_unavailable', denied ? 403 : 503);
                }
                if (typeof bound.apiKeys !== 'function') throw new ApiKeyError();
                return bound.apiKeys(command === undefined ? null : command, check => { entry.disclosureCheck = check; });
            });
            if (typeof entry.disclosureCheck !== 'function') throw new ApiKeyError();
            return response(200, result);
        }
        if (selected.route === 'webhooks') {
            // Customer sessions only. The service re-checks the admin role, the paid plan and the webhooks switch.
            if (!isCustomer(privateRequest.headers.cookie)) fail(403, 'dashboard_access_denied');
            const result = await bounded(async () => {
                let bound;
                try { bound = await resources.forRequest(privateRequest, { expectedGeneration }); }
                catch (error) {
                    const denied = error instanceof DashboardPersistenceError && error.code === 'dashboard_access_denied' && error.statusCode === 403;
                    throw new WebhookError(denied ? 'webhook_denied' : 'webhook_unavailable', denied ? 403 : 503);
                }
                if (typeof bound.webhooks !== 'function') throw new WebhookError();
                return bound.webhooks(command === undefined ? null : command, check => { entry.disclosureCheck = check; });
            });
            if (typeof entry.disclosureCheck !== 'function') throw new WebhookError();
            return response(200, result);
        }
        if (selected.toolModule) {
            // Customer sessions only. The transaction re-checks assessment.read, or assessment.write to save.
            if (!isCustomer(privateRequest.headers.cookie)) fail(403, 'dashboard_access_denied');
            const result = await bounded(async () => {
                let bound;
                try { bound = await resources.forRequest(privateRequest, { expectedGeneration }); }
                catch (error) {
                    const denied = error instanceof DashboardPersistenceError && error.code === 'dashboard_access_denied' && error.statusCode === 403;
                    throw new ToolRecordsError(denied ? 'tool_records_access_denied' : 'tool_records_unavailable', denied ? 403 : 503);
                }
                if (selected.toolModule === 'people') {
                    const account = await approvedCustomerBinding(privateRequest);
                    if (account.accountType !== 'company') fail(403, 'dashboard_access_denied');
                    const checks = await bound.toolRecords('people', command, check => { entry.disclosureCheck = check; }, account);
                    if (typeof entry.disclosureCheck !== 'function') throw new ToolRecordsError();
                    return checks;
                }
                if (PAID_WORKFLOW_MODULES.includes(selected.toolModule)) {
                    const review = await bound.toolRecords(selected.toolModule, command, check => { entry.disclosureCheck = check; });
                    if (typeof entry.disclosureCheck !== 'function') throw new ToolRecordsError();
                    return review;
                }
                return bound.toolRecords(selected.toolModule, command);
            });
            // A stale save: the transaction finished its final checks, so the current data may be shown.
            if (result && result.conflict) {
                logFailure(entry.category, 409, 'tool_records_conflict');
                return response(409, { code: 'tool_records_conflict', tools: result.conflict });
            }
            return response(200, result);
        }
        if (selected.shares) {
            // Customer sessions only: staff do not publish an organisation's results.
            if (!isCustomer(privateRequest.headers.cookie)) fail(403, 'dashboard_access_denied');
            const result = await bounded(async () => {
                let bound;
                try { bound = await resources.forRequest(privateRequest, { expectedGeneration }); }
                catch (error) {
                    const denied = error instanceof DashboardPersistenceError && error.code === 'dashboard_access_denied' && error.statusCode === 403;
                    throw new ShareLinkError(denied ? 'share_links_access_denied' : 'share_links_unavailable', denied ? 403 : 503);
                }
                return bound.shareLinks(command);
            });
            // Older dashboards check exact list fields. Keep every link revocable
            // there even when a newer dashboard has created a review link.
            const offered = snapshot.headers['x-nofries-dashboard-capabilities'];
            if (command?.action === 'createReview' || (offered.length === 1 && offered[0] === 'review-links-v1')) {
                return response(200, result);
            }
            return response(200, { ...result, links: result.links.map(({ review, ...link }) => link) });
        }
        if (selected.activity) {
            // Customer sessions only: a person's own changes in this organisation.
            if (!isCustomer(privateRequest.headers.cookie)) fail(403, 'dashboard_access_denied');
            return response(200, await bounded(async () => {
                let bound;
                try { bound = await resources.forRequest(privateRequest, { expectedGeneration }); }
                catch (error) {
                    const denied = error instanceof DashboardPersistenceError && error.code === 'dashboard_access_denied' && error.statusCode === 403;
                    throw new ActivityLogError(denied ? 'activity_access_denied' : 'activity_unavailable', denied ? 403 : 503);
                }
                return bound.activity();
            }));
        }
        if (selected.consultants) {
            // Customer sessions only: staff assign and unassign through /operator.
            if (!isCustomer(privateRequest.headers.cookie)) fail(403, 'dashboard_access_denied');
            return response(200, await bounded(async () => {
                let bound;
                try { bound = await resources.forRequest(privateRequest, { expectedGeneration }); }
                catch (error) {
                    const denied = error instanceof DashboardPersistenceError && error.code === 'dashboard_access_denied' && error.statusCode === 403;
                    throw new ConsultantAssignmentError(denied ? 'consultant_access_denied' : 'consultant_unavailable', denied ? 403 : 503);
                }
                return bound.consultantAssignments(command);
            }));
        }
        if (selected.contact) {
            // Customer sessions only: a staff operator cannot ask on a customer's behalf.
            if (!isCustomer(privateRequest.headers.cookie)) fail(403, 'dashboard_access_denied');
            return response(200, await bounded(async () => {
                let bound;
                try { bound = await resources.forRequest(privateRequest, { expectedGeneration }); }
                catch (error) {
                    const denied = error instanceof DashboardPersistenceError && error.code === 'dashboard_access_denied' && error.statusCode === 403;
                    throw new ContactRequestError(denied ? 'contact_request_access_denied' : 'contact_request_unavailable', denied ? 403 : 503);
                }
                return bound.contact.request(command, contactRequestEmail);
            }));
        }
        if (selected.improvementRoute === 'risks') {
            if (!isCustomer(privateRequest.headers.cookie) || (command.links || command.obligation) && !paidFrameworksEnabled) {
                fail(403, 'improvement_access_denied');
            }
            const result = await bounded(async () => {
                let bound;
                try { bound = await resources.forRequest(privateRequest, { expectedGeneration }); }
                catch (error) {
                    if (error instanceof DashboardPersistenceError && error.statusCode === 403) fail(403, 'improvement_access_denied');
                    throw new ImprovementPlanServiceError();
                }
                return bound.improvement.risks(command, check => { entry.disclosureCheck = check; });
            }, 'improvement');
            if (typeof entry.disclosureCheck !== 'function') throw new ImprovementPlanServiceError();
            return response(200, result);
        }
        if (selected.improvementRoute !== null) {
            return response(200, await bounded(async () => {
                const execute = selected.improvementRoute === 'execute';
                const selection = execute ? normaliseImprovementCommand(command) : selected.improvementSelector;
                // Recurring evidence reviews stay off until their setting is on.
                if (execute && !evidenceReviewsEnabled && selection.type === 'complete' &&
                    Object.hasOwn(selection.payload, 'review')) throw new ImprovementPlanServiceError('improvement_input_invalid', 400);
                let bound;
                try { bound = await resources.forRequest(privateRequest, { expectedGeneration }); }
                catch (error) {
                    const denied = error instanceof DashboardPersistenceError && error.code === 'dashboard_access_denied' && error.statusCode === 403;
                    if (execute) throw new ImprovementPlanServiceError(denied ? 'improvement_access_denied' : 'improvement_unavailable', denied ? 403 : 503);
                    throw new ImprovementActionListError(denied ? 'improvement_list_access_denied' : 'improvement_list_unavailable', denied ? 403 : 503);
                }
                return bound.improvement[selected.improvementRoute](selection);
            }, 'improvement'));
        }
        if (selected.ncscRoute !== null) {
            const value = await bounded(async () => {
                let bound;
                try { bound = await resources.forRequest(privateRequest, { expectedGeneration }); }
                catch (error) {
                    if (error instanceof DashboardPersistenceError && error.code === 'dashboard_access_denied' && error.statusCode === 403) {
                        return response(403, { code: 'ncsc_access_denied' });
                    }
                    return response(503, { code: 'ncsc_unavailable' });
                }
                const service = createNcscAssessmentService({ repository: bound.ncsc, requestContext: bound.requestContext });
                // Exact-origin policy was checked above on this same immutable
                // request, before any provider; no caller can supply this guard.
                const handlers = createNcscAssessmentHandlers({ service, guardMutation: candidate => candidate === privateRequest,
                    ...(liveAssessmentEnabled ? { amendEnabled: true } : {}), ...(naReviewEnabled ? { reviewEnabled: true } : {}),
                    ...(assessmentReportEnabled ? { reportEnabled: true, now: () => Date.parse(instant(clock())) } : {}) });
                return handlers.handleRequest(privateRequest, selected.ncscRoute);
            }, 'ncsc');
            if (value.status >= 400) logFailure('ncsc', value.status, value.body.code);
            if (selected.ncscRoute === '' && ['50', '100'].includes(selected.ncscQuery.limit) &&
                !selected.ncscQuery.afterAssessmentId) return withWitness(value);
            return value;
        }
        if (selected.evidenceUpload) {
            const types = snapshot.headers['content-type'], encodings = snapshot.headers['content-encoding'];
            if (types.length !== 1 || encodings.length > 1 || encodings.length === 1 && encodings[0].trim().toLowerCase() !== 'identity') {
                fail(415, 'evidence_upload_type_invalid');
            }
            if (original.readableEncoding || original.readableEnded || own(original, 'body') && original.body !== undefined) bad();
            const lengths = original.headers['content-length'];
            const contentLength = lengths === undefined ? null : /^(?:0|[1-9][0-9]{0,8})$/.test(lengths) ? Number(lengths) : bad();
            // The wire phase lets the request budget timer end a stalled upload.
            entry.phase = 'wire';
            const upload = await bounded(async () => {
                try { return await readEvidenceUpload(original, { contentType: types[0], contentLength }); }
                catch (error) {
                    if (error instanceof EvidenceContentError && [400, 413, 415].includes(error.statusCode)) fail(error.statusCode, error.code);
                    throw unavailable();
                }
            }, 'wire');
            entry.phase = 'validated-wire';
            const value = await bounded(async () => {
                const { bound, context } = await evidenceBinding(privateRequest, expectedGeneration);
                if (typeof bound.evidence.uploadEvidence !== 'function') throw new EvidenceMetadataError();
                const id = randomUUID();
                return bound.evidence.uploadEvidence(context, { artefactId: 'ev-' + id, versionId: 'upload-' + id,
                    operationId: 'evidence-upload:' + id, classification: { level: selected.evidenceUpload.level,
                        tags: [...selected.evidenceUpload.tags] }, upload });
            });
            return response(201, value);
        }
        if (selected.evidenceSelector && selected.evidenceDownload) {
            const value = await bounded(async () => {
                const { bound, context } = await evidenceBinding(privateRequest, expectedGeneration);
                if (typeof bound.evidence.readEvidenceContent !== 'function') throw new EvidenceMetadataError();
                return bound.evidence.readEvidenceContent(context, selected.evidenceSelector);
            });
            return evidenceDownloadResponse(value);
        }
        if (selected.evidenceSelector) {
            const value = await bounded(async () => {
                let bound;
                try { bound = await resources.forRequest(privateRequest, { expectedGeneration }); }
                catch (error) {
                    if (error instanceof DashboardPersistenceError && error.code === 'dashboard_access_denied' && error.statusCode === 403) {
                        throw new EvidenceMetadataError('evidence_access_denied', 403);
                    }
                    throw new EvidenceMetadataError();
                }
                const service = createEvidenceMetadataService({ repository: bound.evidence, requestContext: bound.requestContext });
                return service.read(privateRequest, selected.evidenceSelector);
            });
            return response(200, value);
        }
        if (selected.resource) {
            const value = await bounded(() => resources.handleHostResource(privateRequest, {
                route: selected.route, expectedGeneration
            }), 'resource');
            // Only public-to-the-signed-in-app source bytes are cached, after every existing guard.
            // Never cache denied responses, personalised JSON, or bytes under a stale content URL.
            if (selected.assetVersion && value.status === 200 && value.isRaw === true && typeof value.body === 'string') {
                if (createHash('sha256').update(value.body, 'utf8').digest('base64url') !== selected.assetVersion) {
                    return response(404, { code: 'dashboard_asset_version_not_found' });
                }
                const headers = { ...value.headers, 'Cache-Control': 'private, max-age=31536000, immutable' };
                delete headers.Pragma;
                return freeze({ ...value, headers });
            }
            return value;
        }
        // #1447. A first page can carry the closing session check. Run the
        // same audited read on a separate request, after the scoped page read.
        // The marker is display-only. No client-supplied value admits a read.
        function wantsWitness() {
            return snapshot.method === 'GET' && snapshot.headers[WITNESS].length === 1 && snapshot.headers[WITNESS][0] === '1' &&
                snapshot.headers['x-nofries-dashboard-capabilities'].length === 1 &&
                snapshot.headers['x-nofries-dashboard-capabilities'][0] === REPORT_CAPABILITIES;
        }
        async function withWitness(page) {
            if (page.status !== 200 || !wantsWitness() || !isCustomer(privateRequest.headers.cookie)) return page;
            const fresh = await sessionResponse(Object.freeze({ method: 'GET', headers: privateRequest.headers }));
            const marker = fresh.headers[WITNESS];
            if (!marker || fresh.body.generation !== expectedGeneration) {
                fail(403, selected.paidStatus ? 'framework_access_denied' : selected.ncscRoute !== null ? 'ncsc_access_denied' : 'dashboard_access_denied');
            }
            return freeze({ ...page, headers: { ...page.headers, [WITNESS]: marker } });
        }
        async function sessionResponse(privateRequest) {
            const value = await bounded(() => runtime.readSession(privateRequest), 'runtime');
            if (value.state === 'initialization_required') return response(409, { code: 'dashboard_initialization_required' });
            const customerAccount = value.purpose === 'customer' ? await approvedCustomerBinding(privateRequest) : null;
            const admin = activationPort && value.purpose === 'operator_dashboard' ? await bounded(() => captureRequest(privateRequest)) : null;
            const activationAvailable = admin && adminSubjects.has(admin.identityPayload.identityTenantId + ':' + admin.identityPayload.oid);
            const offered = snapshot.headers['x-nofries-dashboard-capabilities'].length === 1 ? snapshot.headers['x-nofries-dashboard-capabilities'][0] : null;
            const paidStatusOffered = [PAID_STATUS_CAPABILITIES, PROFILE_CAPABILITIES, SHARE_CAPABILITIES, CONSULTANT_CAPABILITIES, ACTIVITY_CAPABILITIES, LIVE_CAPABILITIES, EVIDENCE_CAPABILITIES, NA_REVIEW_CAPABILITIES, REPORT_CAPABILITIES].includes(offered);
            const capabilities = paidStatusOffered ? CURRENT_CAPABILITIES : offered;
            const body = { schemaVersion: 1, authenticated: true, purpose: value.purpose, expiresAt: value.expiresAt,
                generation: value.generation, selectedBindingId: value.selectedBindingId,
                ...(customerAccount?.accountType ? { accountType: customerAccount.accountType } : {}),
                ...([LABEL_CAPABILITY, CONTACT_CAPABILITIES, IDENTITY_CAPABILITY, DETAILS_CAPABILITIES, QUESTIONNAIRE_CAPABILITIES, CURRENT_CAPABILITIES].includes(capabilities) &&
                    customerAccount?.accountLabel ? { accountLabel: customerAccount.accountLabel } : {}),
                // The signed-in name is display only, for the current dashboard's exact value.
                ...([IDENTITY_CAPABILITY, CURRENT_CAPABILITIES].includes(capabilities) && customerAccount?.accountName ? { accountName: customerAccount.accountName } : {}),
                // Existing open dashboards validate an exact session shape.
                // Negotiate display metadata; this does not grant queue access.
                ...([QUEUE_CAPABILITY, LABEL_CAPABILITY, CONTACT_CAPABILITIES, IDENTITY_CAPABILITY, DETAILS_CAPABILITIES, QUESTIONNAIRE_CAPABILITIES, CURRENT_CAPABILITIES].includes(capabilities) &&
                    improvementEnabled && customerAccount?.accountType === 'consultant' ? { workQueueAvailable: true } : {}),
                // Display only (#409): every customer member role holds
                // contact.request; the browser hides it for an advisor-only
                // projection and the POST route re-checks the locked membership.
                ...([DETAILS_CAPABILITIES, QUESTIONNAIRE_CAPABILITIES, CURRENT_CAPABILITIES].includes(capabilities) && representativeDetailsEnabled && customerAccount ? { representativeDetailsAvailable: true } : {}),
                ...([QUESTIONNAIRE_CAPABILITIES, CURRENT_CAPABILITIES].includes(capabilities) && questionnaireExportGateEnabled && customerAccount?.ownDeferredAgreement &&
                    customerAccount.bindingId === value.selectedBindingId ? { questionnaireExportGateAvailable: true } : {}),
                ...([CONTACT_CAPABILITIES, IDENTITY_CAPABILITY, DETAILS_CAPABILITIES, QUESTIONNAIRE_CAPABILITIES, CURRENT_CAPABILITIES].includes(capabilities) && contactRequestsEnabled && customerAccount ? { contactRequestsAvailable: true } : {}),
                // Display only (#608): the route re-checks membership and, to save, organisation.manage.
                ...([PROFILE_CAPABILITIES, SHARE_CAPABILITIES, CONSULTANT_CAPABILITIES, ACTIVITY_CAPABILITIES, LIVE_CAPABILITIES, EVIDENCE_CAPABILITIES, NA_REVIEW_CAPABILITIES, REPORT_CAPABILITIES].includes(offered) && organisationProfileEnabled && customerAccount ? { organisationProfileAvailable: true } : {}),
                // Display only (#778): the route re-checks membership and, to create or revoke, organisation.manage.
                ...([SHARE_CAPABILITIES, CONSULTANT_CAPABILITIES, ACTIVITY_CAPABILITIES, LIVE_CAPABILITIES, EVIDENCE_CAPABILITIES, NA_REVIEW_CAPABILITIES, REPORT_CAPABILITIES].includes(offered) && shareLinksEnabled && customerAccount ? { shareLinksAvailable: true } : {}),
                // Display only (#765 B): company workspaces; the route re-checks membership and, to remove, organisation.manage.
                ...([CONSULTANT_CAPABILITIES, ACTIVITY_CAPABILITIES, LIVE_CAPABILITIES, EVIDENCE_CAPABILITIES, NA_REVIEW_CAPABILITIES, REPORT_CAPABILITIES].includes(offered) && consultantAssignmentsEnabled && customerAccount?.accountType === 'company' ? { consultantsAvailable: true } : {}),
                // Display only (#734 B): the route re-checks membership and reads only the caller's own events.
                ...([ACTIVITY_CAPABILITIES, LIVE_CAPABILITIES, EVIDENCE_CAPABILITIES, NA_REVIEW_CAPABILITIES, REPORT_CAPABILITIES].includes(offered) && activityLogEnabled && customerAccount ? { activityAvailable: true } : {}),
                // Display only (#948): the amend route re-checks membership and assessment.write.
                ...([LIVE_CAPABILITIES, EVIDENCE_CAPABILITIES, NA_REVIEW_CAPABILITIES, REPORT_CAPABILITIES].includes(offered) && liveAssessmentEnabled && customerAccount ? { liveAssessmentAvailable: true } : {}),
                // Display only (#999): upload re-checks membership and evidence.link; download, evidence.read and a clean scan.
                ...([EVIDENCE_CAPABILITIES, NA_REVIEW_CAPABILITIES, REPORT_CAPABILITIES].includes(offered) && evidenceContent && customerAccount ? { evidenceUploadsAvailable: true } : {}),
                // Display only (#1008): the applicability route re-checks assessment.read and, to decide, assessment.write.
                ...([NA_REVIEW_CAPABILITIES, REPORT_CAPABILITIES].includes(offered) && naReviewEnabled && customerAccount ? { naReviewAvailable: true } : {}),
                // Display only (#1041): the report route re-checks membership and assessment.read.
                ...(offered === REPORT_CAPABILITIES && assessmentReportEnabled && customerAccount ? { assessmentReportAvailable: true } : {}),
                ...(paidStatusOffered && paidFrameworksEnabled && customerAccount?.accountType === 'consultant' ? { paidFrameworkStatusAvailable: true } : {}),
                ...(customerAccount?.clientSetupAvailable ? { clientSetupAvailable: true } : {}), ...(activationAvailable ? { activationAvailable: true } : {}) };
            return response(200, body, customerAccount && value.selectedBindingId && wantsWitness()
                ? { [WITNESS]: createHash('sha256').update(JSON.stringify(body)).digest('hex') } : {});
        }
        if (selected.route === 'session' && snapshot.method === 'GET') return sessionResponse(privateRequest);
        if (selected.route === 'session') {
            if (isCustomer(privateRequest.headers.cookie)) {
                const binding = await approvedCustomerBinding(privateRequest);
                await bounded(() => runtime.activateCustomerSession(privateRequest, { ...command, bindingId: binding.bindingId, scope: binding.scope }), 'runtime');
            } else await bounded(() => runtime.initializeOperatorSession(privateRequest, command), 'runtime');
            return response(200, { schemaVersion: 1, initialized: true });
        }
        if (selected.route === 'organisations') {
            let directory = selected.directory;
            if (isCustomer(privateRequest.headers.cookie)) {
                const approved = await approvedCustomerBinding(privateRequest);
                // The subject-scoped SQL directory still filters immutable identity.
                // Each selected binding rechecks its own current membership.
                if (approved.accountType !== 'consultant') {
                    directory = { ...directory, bindingId: approved.bindingId };
                    // #1397: a company account's first directory page first joins any company whose
                    // staff added this verified email. Logged and retried next time; never blocks the list.
                    const email = colleagueEmail(approved.accountLabel);
                    if (email && !directory.afterBindingId && typeof runtime.activateColleagueInvitations === 'function') {
                        try {
                            const entry = ledger.getStore(), at = Date.parse(hostClock());
                            const deadline = new Date(at + Math.floor((entry.deadline - at) * ACTIVATION_SHARE)).toISOString();
                            const result = await bounded(() => runtime.activateColleagueInvitations(privateRequest, { deadline, email }), 'runtime');
                            for (const item of result.failed) console.warn('Colleague activation failed: ' + JSON.stringify(item));
                        } catch (error) {
                            try { console.warn('Colleague activation failed: ' + JSON.stringify({ code: error?.code || 'unavailable' })); }
                            catch (_) { /* Logging cannot grant access. */ }
                        }
                    }
                }
                // #765 B: a consultant's first directory page first picks up assignments staff made.
                // A failed activation is logged and retried next time; it never blocks the list.
                else if (consultantAssignmentsEnabled && !directory.afterBindingId) {
                    try {
                        // At most 40% of what is left, so a slow or locked company cannot use up the
                        // time the organisation list itself needs (#765 B).
                        const entry = ledger.getStore(), at = Date.parse(hostClock());
                        const deadline = new Date(at + Math.floor((entry.deadline - at) * ACTIVATION_SHARE)).toISOString();
                        const result = await bounded(() => runtime.activateConsultantAssignments(privateRequest, { deadline }), 'runtime');
                        for (const item of result.failed) console.warn('Consultant assignment activation failed: ' + JSON.stringify(item));
                    } catch (error) {
                        try { console.warn('Consultant assignment activation failed: ' + JSON.stringify({ code: error?.code || 'unavailable' })); }
                        catch (_) { /* Logging cannot grant access. */ }
                    }
                }
            }
            // #1397: a company account also lists the companies it joined as a staff-added colleague.
            const joined = directory.bindingId ? await colleagueBindingsOf(privateRequest) : [];
            if (joined.length) {
                // Filtered in the query, before LIMIT, so nextAfterBindingId is always the last listed row.
                const { bindingId: ownBinding, ...open } = directory;
                directory = { ...open, bindingIds: [...new Set([ownBinding, ...joined])] };
            }
            const value = await bounded(() => runtime.discoverBindings(privateRequest, directory), 'runtime');
            return response(200, { schemaVersion: 1, bindings: value.bindings, nextAfterBindingId: value.nextAfterBindingId });
        }
        if (selected.route === 'selection') {
            if (isCustomer(privateRequest.headers.cookie)) {
                const approved = await approvedCustomerBinding(privateRequest);
                if (approved.accountType !== 'consultant' && approved.bindingId !== command.bindingId &&
                    !(await colleagueBindingsOf(privateRequest)).includes(command.bindingId)) fail(403, 'dashboard_access_denied');
            }
            const value = await bounded(() => runtime.selectBinding(privateRequest, command), 'runtime');
            return response(200, { schemaVersion: 1, generation: value.record.generationToken, selectedBindingId: value.record.selectedBindingId });
        }
        const value = await bounded(() => (selectedCustomer(privateRequest.headers.cookie)?.logout || logout).logout({ cookieHeader: privateRequest.headers.cookie, returnTo: '/' }));
        return response(200, { schemaVersion: 1, loggedOut: true, ...(typeof value.providerSignOutUrl === 'string' ? { signOutUrl: value.providerSignOutUrl } : {}) },
            { 'Set-Cookie': value.cookie });
    }
    function handleRequest(original) {
        let snapshot, entry;
        try { snapshot = transport(original); }
        catch (error) { return Promise.resolve(failure(error, 'unknown')); }
        entry = requests.get(original);
        if (entry) {
            if (entry.initialising || JSON.stringify(entry.transport) !== JSON.stringify(snapshot)) return Promise.resolve(failure(new HostError(403, 'dashboard_access_denied'), 'unknown'));
            return entry.promise;
        }
        entry = { initialising: true, transport: snapshot, category: 'unknown', promise: null };
        requests.set(original, entry);
        try { ledger.run(entry, () => start(entry, original)); }
        catch (error) { entry.promise = Promise.resolve(failure(error, 'unknown')); settle(entry, original); entry.initialising = false; return entry.promise; }
        entry.promise = Promise.resolve().then(() => ledger.run(entry, async () => {
            try {
                hostClock(); const value = await execute(original, entry);
                try { hostClock(); } catch (error) { if (!ambiguousResponses.has(value)) throw error; }
                if (entry.disclosureCheck) entry.disclosureCheck();
                if (entry.resource && value.status >= 400) {
                    const code = value.body && value.body.code;
                    if (value.status === 403 && code === 'dashboard_access_denied' || value.status === 503 &&
                        ['dashboard_unavailable', 'dashboard_outcome_ambiguous'].includes(code)) logFailure(entry.category, value.status, code);
                    else logFailure(entry.category, 503, 'dashboard_unavailable');
                }
                return value;
            }
            catch (error) { return failure(error, entry.category); }
            finally { entry.disclosureCheck = null; settle(entry, original); }
        })).then(result => supportReceipt(result, entry));
        entry.initialising = false;
        return entry.promise;
    }
    function service(work, callback = false) {
        return input => {
            const active = ledger.getStore();
            async function invoke() {
                let returned = false;
                try { hostClock(); const value = await work(input); returned = true; hostClock(); return value; }
                catch (error) {
                    try { hostClock(); }
                    catch (_) {
                        const closed = unavailable();
                        if (callback && (returned || error && error.clearTransactionCookie === true)) closed.clearTransactionCookie = true;
                        throw closed;
                    }
                    // Genuine callback errors retain their consumed-cookie flag.
                    throw error;
                }
            }
            if (active) return active.initialising || active.settled ? Promise.reject(unavailable()) : invoke();
            const entry = { initialising: true };
            return ledger.run(entry, async () => {
                try { start(entry); entry.initialising = false; return await invoke(); }
                finally { settle(entry); }
            });
        };
    }
    async function completeForPurpose(adapter, input, chosenCookie) {
        const result = await adapter.callbackService.completeLogin(input);
        if (!customerBrowser && !externalBrowser) return result;
        // A successful explicit sign-in chooses the dashboard purpose. Clear
        // the competing credential so an expired cookie cannot trap the other
        // session behind cookie-name precedence.
        const competing = ['__Host-nofries-auth', ...(customerBrowser ? ['__Host-nofries-customer'] : []),
            ...(externalBrowser ? ['__Host-nofries-external-customer'] : [])].filter(name => name !== chosenCookie);
        const cookies = [...(result.cookies || (Array.isArray(result.cookie) ? result.cookie : [result.cookie])),
            ...competing.map(name =>
                `${name}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`)];
        return { ...result, cookie: cookies, cookies };
    }
    const authServices = Object.freeze({
        login: Object.freeze({ beginLogin: service(input => browser.beginLogin(input)) }),
        callback: Object.freeze({ completeLogin: service(input => completeForPurpose(operator, input, '__Host-nofries-auth'), true) }),
        logout: Object.freeze({ logout: service(input => logout.logout(input)) }),
        session: Object.freeze({ readSessionDetails: service(input => browser.readSessionDetails(input)) }),
        ...(customerBrowser ? { customer: Object.freeze({
            login: Object.freeze({ beginLogin: service(input => customerBrowser.beginLogin(input)) }),
            callback: Object.freeze({ completeLogin: service(input => completeForPurpose(customerSession, input, '__Host-nofries-customer'), true) }),
            session: Object.freeze({ readSessionDetails: service(input => customerBrowser.readSessionDetails(input)) }),
            security: Object.freeze({ signOutOthers: service(input => customerBrowser.signOutOthers(input)),
                status: service(input => customerBrowser.securityStatus(input)) })
        }) } : {}),
        ...(externalBrowser ? { externalCustomer: Object.freeze({
            login: Object.freeze({ beginLogin: service(input => externalBrowser.beginLogin(input)) }),
            callback: Object.freeze({ completeLogin: service(input => completeForPurpose(externalSession, input, '__Host-nofries-external-customer'), true) }),
            session: Object.freeze({ readSessionDetails: service(input => externalBrowser.readSessionDetails(input)) }),
            security: Object.freeze({ signOutOthers: service(input => externalBrowser.signOutOthers(input)),
                status: service(input => externalBrowser.securityStatus(input)) }),
            // Setup has no dashboard authority or dashboard logout capability.
            // This separate operation may end only a provisional app session.
            setupLogout: Object.freeze({ logout: service(input => externalBrowser.logoutSetup({ cookieHeader: input.cookieHeader })) })
        }) } : {})
    });
    return Object.freeze({ handleRequest, authServices });
}

module.exports = Object.freeze({ createDashboardRuntimeHandlers });
