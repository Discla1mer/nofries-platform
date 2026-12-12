'use strict';

const { tuples, sameTuple, withHealth } = require('../appLifecycle/paidFrameworkDecisions');
const accessReview = require('../adminReports/accessReview');
const adminReports = require('../adminReports/confirmedImport');
const deviceHealth = require('../integrations/dattoDeviceHealthImport');
const microsoft365 = require('../integrations/microsoft365Connection');
const googleWorkspace = require('../integrations/googleWorkspaceConnection');
// Confirmed evidence imports share one review-then-confirm authority path.
const REPORTS = Object.freeze({ [accessReview.operation]: accessReview, [adminReports.operation]: adminReports, [deviceHealth.operation]: deviceHealth,
    [microsoft365.operation]: microsoft365, [googleWorkspace.operation]: googleWorkspace });
const isReport = name => Object.hasOwn(REPORTS, name);
const serverTiming = require('../serverTiming');
const TIMING_STAGES = Object.freeze({ captureRequest: 'session', readExternalRuntimeEpoch: 'epoch' });

// Fixed, uninstalled request capability. Only trusted composition receives it.
const { types: { isProxy, isPromise } } = require('node:util');
const { createPostgresDatabase, PostgresDatabaseError } = require('./postgres');
const domain = require('../appLifecycle/dashboardOnboardingDomain');
const { DashboardPersistenceError, dataStorage } = require('../appLifecycle/postgresDashboardBootstrap');
const { createDashboardAudit } = require('../appLifecycle/dashboardAudit');
const { requireTenantRequestContext } = require('../appLifecycle/tenantRequestContext');
const { MembershipDomainError, resolveActiveMembership, normaliseMembershipState } = require('../appLifecycle/membershipDomain');
const { AU_PRIVACY_FEATURES, resolveEntitlements, normaliseEntitlementState, currentProductGrant } = require('../appLifecycle/entitlementDomain');
const { resolveOrganisation } = require('../appLifecycle/tenantDomain');
const { resolvePortalPermission, normaliseAdvisorAssignment, PortalPermissionError } = require('../appLifecycle/portalPermissions');
const { createPostgresDashboardRepository } = require('../appLifecycle/postgresDashboardRepository');
const { createDashboardBufferedService } = require('../dashboardService');
const { readDashboardUserProfile } = require('../appLifecycle/dashboardUserProfile');
const { hostResourceForRoute, normaliseRuntimeReadAudit } = require('../appLifecycle/dashboardRuntimeEvents');
const registry = require('../protectedAssets/dashboardRegistry');
const { resolveNcscAccess, resolveEvidenceAccess } = require('../appLifecycle/dashboardResourceAuthority');
const { EvidenceMetadataError } = require('../evidenceMetadataService');
const { NcscAssessmentError } = require('../ncscAssessmentService');
const { ImprovementPlanServiceError } = require('../improvementPlan/improvementPlanService');
const { ImprovementActionListError } = require('../improvementPlan/improvementActionListProjection');
const { resolveImprovementAccess } = require('../improvementPlan/improvementPlanAccess');
const { paidAccess, PaidAssessmentError, requirePublication } = require('../assessmentLifecycle/paidAssessments');
const paidStatus = require('../assessmentLifecycle/paidFrameworkStatus');
const { ContactRequestError, CONTACT_AUDIT, resolveContactAccess } = require('../contactRequests');
const { createNcscQuestionnaireMetadata, createNcscQuestionnaireMetadataV2 } = require('../ncscQuestionnaireMetadata');
const { listsEnabledNcscProfile, ncscProfileV2Enabled } = require('../assessmentEngine/ncscProfileSet');
const records = require('../appLifecycle/dashboardRuntimeRecords');
const { copy, fields, freeze, canonical, hash, equal, uuid, digest, revision, instant, scope,
    CURRENT_COLUMNS, prepareCurrentRow, normaliseSessionRow, normaliseInstanceRow,
    normaliseBindingRow, normaliseAdmissionRow, normaliseAdmissionRows } = records;

const MAX_SMALL = 16384, MAX_ENVELOPE = 524288;
const CAPTURE_FIELDS = ['requestId', 'deadline', 'sessionSha256', 'kind', 'identityPayload', 'instanceId',
    'restoreEpoch', 'issuedAt', 'expiresAt', 'operatorIssuanceProof', 'discovery'];
const SETTINGS = ['tenant_id', 'organisation_id', 'runtime_instance_id', 'session_sha256', 'session_kind',
    'identity_sha256', 'subject_key', 'case_id', 'binding_id', 'authority_id', 'capability_sha256', 'request_id'];
const TABLES = Object.freeze({ instance: 'dashboard_runtime_instance', session: 'dashboard_session_gates',
    binding: 'dashboard_identity_bindings', authority: 'dashboard_admission_authorities', admission: 'dashboard_admission_decisions' });
const AUDIT_COLUMNS = 'event_id session_sha256 instance_id authority_id request_id tenant_id organisation_id scope_json occurred_at event_type event_sha256 operation_id payload'.split(' ');
const EVENT_FIELDS = ['schemaVersion', 'eventType', 'eventId', 'requestId', 'actorSubjectKey', 'tenantId',
    'organisationId', 'action', 'module', 'result', 'occurredAt'];
const QUOTA_SELECTION = ['tenantId', 'organisationId', 'assessmentId', 'actorSubjectKey', 'moduleId', 'profileRef',
    'productGrantId', 'agreementRef', 'expectedRevision', 'submissionRevision', 'at'];
const QUOTA_POLICY = ['schemaVersion', 'tenantId', 'organisationId', 'productGrantId', 'agreementRef', 'moduleId',
    'profileRef', 'policyId', 'policyRevision', 'validFrom', 'validUntil', 'limit', 'amount'];
const OPERATIONS = ['admission.read', 'ncsc.list', 'ncsc.read', 'ncsc.execute', 'ncsc.review', 'evidence.read'];
// Evidence file upload (#999): only with the exact-true evidenceUploadsEnabled setting.
const EVIDENCE_UPLOAD = 'evidence.upload';
const PAID_OPERATIONS = ['framework.read', 'framework.write'];
const NCSC_OPERATIONS = ['ncsc.list', 'ncsc.read', 'ncsc.execute', 'ncsc.review'];
const RISK_LINKS = ['risk.link.read', 'risk.link.write'];
const RISKS = ['risk.read', 'risk.write', ...RISK_LINKS];
const improvementWrite = name => ['improvement.execute', 'risk.write', 'risk.link.write'].includes(name);
const IMPROVEMENT_OPERATIONS = ['improvement.list', 'improvement.execute', ...RISKS];
const CONTACT_OPERATION = 'contact.request';
const DETAILS_OPERATIONS = ['representative.read', 'representative.record'];
// Organisation profile (#608): any member reads; saving needs organisation.manage.
const PROFILE_OPERATIONS = ['organisation.profile.read', 'organisation.profile.write'];
// Share links (#778): any member lists; creating or revoking needs organisation.manage.
const SHARE_OPERATIONS = ['share.link.read', 'share.link.write'];
// Assigned consultants (#765 B): any member reads; removing needs organisation.manage.
const CONSULTANT_OPERATIONS = ['consultant.read', 'consultant.remove'];
// Own activity (#734 B): any member reads their own changes; nothing writes.
const ACTIVITY_OPERATIONS = ['activity.read'];
// Monthly obligation review (#1290): reads and self-reported reviews on the paid plan.
const OBLIGATION_OPERATIONS = ['obligation.read', 'obligation.write', ...RISK_LINKS];
const { checkAccess: obligationAccess, ReviewQueueError } = require('../obligations/reviewAccess');
// Health proof packs (#1273): read, preview and confirm on the paid plan with the health_proof_pack switch.
// Supplier proof requests (#1279) are editor-only and use the health_supplier_request switch.
const HEALTH_OPERATIONS = ['health.pack.read', 'health.pack.write', 'health.request.read', 'health.request.write'];
const HEALTH_WRITES = ['health.pack.write', 'health.request.write'];
const { access: healthAccess, HealthProofError } = require('../healthPack/proofPackAccess');
// Read-only API v1 keys (#1409): organisation admins on the paid plan list, create and revoke.
const API_KEY_OPERATIONS = ['api.key.read', 'api.key.write'];
const { ApiKeyError, apiKeyAccess } = require('../apiKeys/apiKeyAccess');
// Signed webhooks (#1419): the same admin and paid-plan rule, with its own switch.
const WEBHOOK_OPERATIONS = ['webhook.read', 'webhook.write'];
const INTEGRATION_OPERATIONS = [...API_KEY_OPERATIONS, ...WEBHOOK_OPERATIONS];
const { WebhookError, webhookAccess } = require('../webhooks/webhookAccess');
const WRITE_MANAGE_OPERATIONS = ['organisation.profile.write', 'share.link.write', 'consultant.remove'];
const { MODULES: TOOL_MODULES, READINESS_MODULES, PAID_WORKFLOW_MODULES, toolEnabled } = require('../dashboardTools/toolModules');
const TOOL_OPERATIONS = TOOL_MODULES.flatMap(key => ['tool.' + key + '.read', 'tool.' + key + '.write']);
const toolModuleOf = name => name.split('.')[1];
// #1419: what a successful write tells the organisation's verified webhook endpoints.
// Only the type and module leave No Fries; receivers read the detail through API v1.
function webhookChange(name, action) {
    if (!['assessment.write', 'improvement.write', 'evidence.link'].includes(action)) return null;
    if (name === 'tool.people.write') return null;
    if (TOOL_OPERATIONS.includes(name)) return ['registers.updated', toolModuleOf(name)];
    if (name === 'obligation.write') return ['obligations.reviewed', 'obligations'];
    if (name === 'framework.write' || name === 'ncsc.execute') return ['assessment.updated', 'cyber_security'];
    if (name === 'improvement.execute') return ['actions.updated', 'improvement_plan'];
    // A new Health proof pack or supplier confirmation; an exact retry audits as a read and queues nothing.
    if (HEALTH_WRITES.includes(name)) return ['health.updated', 'health'];
    if (name === accessReview.operation) return null; // Only the reviewer keeps the file.
    if (name === EVIDENCE_UPLOAD || isReport(name)) return ['evidence.updated', 'evidence'];
    return null;
}
const WEBHOOK_TARGETS = `FROM nofries.dashboard_webhook_endpoints WHERE tenant_id = $1 AND organisation_id = $2
    AND disabled_at IS NULL AND verified_at IS NOT NULL AND $3 = ANY (events)`;
const WEBHOOK_COUNT_SQL = `SELECT count(*)::int AS n ${WEBHOOK_TARGETS}`;
const WEBHOOK_QUEUE_SQL = `INSERT INTO nofries.dashboard_webhook_events (event_id, endpoint_id, tenant_id, organisation_id, event_type, module)
    SELECT gen_random_uuid(), endpoint_id, tenant_id, organisation_id, $3, $4 ${WEBHOOK_TARGETS}`;
// Queue in the write's own transaction, only while the organisation keeps the paid plan
// with both paid profiles and has not switched webhooks off.
async function queueWebhookEvents(inv, c, authority, change, at) {
    const pair = [c.scope.tenantId, c.scope.organisationId];
    const found = rows(inv, await inv.query(c.tx, WEBHOOK_COUNT_SQL, [...pair, change[0]]));
    if (!found || !Number.isSafeInteger(found.n) || found.n === 0) return;
    if (!authority || authority.flags.enabled.webhooks === false) return;
    const paid = await require('../appLifecycle/paidFrameworkDecisions').paidSnapshot(
        Object.freeze({ query: (sql, params) => inv.query(c.tx, sql, params) }), c.scope, authority, at);
    const product = currentProductGrant(paid.entitlementState.grants, at);
    if (!product || !tuples.every(pin => product.frameworks.some(row => sameTuple(row, pin)) &&
        paid.flags.frameworks.some(row => sameTuple(row, pin)))) return;
    await inv.query(c.tx, WEBHOOK_QUEUE_SQL, [...pair, ...change]);
}
// Supplier reviews and own requirements (#1055) share one paid workflow authority path.
const supplierReviewOperation = name => PAID_WORKFLOW_MODULES.some(key => name === 'tool.' + key + '.read' || name === 'tool.' + key + '.write');
const { RepresentativeDetailsError } = require('../customerSignup/deferredRepresentativeDetails');
const { OrganisationProfileError, readProfileNames } = require('../organisationProfile/organisationProfileService');
const { ShareLinkError } = require('../shareLinks/shareLinksService');
const { ConsultantAssignmentError } = require('../consultantAssignments/consultantAssignmentService');
const { ActivityLogError } = require('../activityLog/activityLogService');
const { ToolRecordsError } = require('../dashboardTools/toolRecordsService');
const SNAPSHOT_FIELDS = ['tenantAggregate', 'membershipState', 'entitlementState', 'flags', 'advisorAssignments', 'summary'];
const deniedErrors = new WeakSet();
const unavailableErrors = new WeakSet();
const subjectOf = identity => identity.identityTenantId + ':' + identity.oid;

function privateError(denied) {
    const error = new Error(denied ? 'Private dashboard request denied' : 'Private dashboard request unavailable');
    (denied ? deniedErrors : unavailableErrors).add(error);
    return error;
}
function mapped(error, operation = 'admission.read', denial = null) {
    if (error instanceof PostgresDatabaseError &&
        ['postgres_commit_failed', 'postgres_rollback_failed'].includes(error.code)) return error;
    const isDenied = deniedErrors.has(error) || denial && deniedErrors.has(denial);
    if (operation === 'improvement.list') {
        if (isDenied) return new ImprovementActionListError('improvement_list_access_denied', 403);
        if (error instanceof ImprovementActionListError) return error;
        if (error instanceof ImprovementPlanServiceError) return error;
        return new ImprovementActionListError();
    }
    if (operation === 'improvement.execute' || RISKS.includes(operation)) {
        if (isDenied) return new ImprovementPlanServiceError('improvement_access_denied', 403);
        if (error instanceof ImprovementPlanServiceError) return error;
        return new ImprovementPlanServiceError();
    }
    if (PAID_OPERATIONS.includes(operation)) {
        if (isDenied) return new PaidAssessmentError('access_denied');
        return error instanceof PaidAssessmentError ? error : new PaidAssessmentError();
    }
    if (DETAILS_OPERATIONS.includes(operation)) {
        if (isDenied) return new RepresentativeDetailsError('representative_details_access_denied', 403);
        return error instanceof RepresentativeDetailsError ? error : new RepresentativeDetailsError();
    }
    if (PROFILE_OPERATIONS.includes(operation)) {
        if (isDenied) return new OrganisationProfileError('organisation_profile_access_denied', 403);
        return error instanceof OrganisationProfileError ? error : new OrganisationProfileError();
    }
    if (TOOL_OPERATIONS.includes(operation)) {
        if (isDenied) return new ToolRecordsError('tool_records_access_denied', 403);
        return error instanceof ToolRecordsError ? error : new ToolRecordsError();
    }
    if (SHARE_OPERATIONS.includes(operation)) {
        if (isDenied) return new ShareLinkError('share_links_access_denied', 403);
        return error instanceof ShareLinkError ? error : new ShareLinkError();
    }
    if (ACTIVITY_OPERATIONS.includes(operation)) {
        if (isDenied) return new ActivityLogError('activity_access_denied', 403);
        return error instanceof ActivityLogError ? error : new ActivityLogError();
    }
    if (CONSULTANT_OPERATIONS.includes(operation)) {
        if (isDenied) return new ConsultantAssignmentError('consultant_access_denied', 403);
        return error instanceof ConsultantAssignmentError ? error : new ConsultantAssignmentError();
    }
    if (HEALTH_OPERATIONS.includes(operation)) {
        if (isDenied) return new HealthProofError('health_proof_denied', 403);
        return error instanceof HealthProofError ? error : new HealthProofError('health_proof_unavailable', 503);
    }
    if (OBLIGATION_OPERATIONS.includes(operation)) {
        if (isDenied) return new ReviewQueueError('obligation_review_denied', 403);
        return error instanceof ReviewQueueError ? error : new ReviewQueueError('obligation_review_unavailable', 503);
    }
    if (API_KEY_OPERATIONS.includes(operation)) {
        if (isDenied) return new ApiKeyError('api_key_denied', 403);
        return error instanceof ApiKeyError ? error : new ApiKeyError();
    }
    if (WEBHOOK_OPERATIONS.includes(operation)) {
        if (isDenied) return new WebhookError('webhook_denied', 403);
        return error instanceof WebhookError ? error : new WebhookError();
    }
    if (operation === CONTACT_OPERATION) {
        if (isDenied) return new ContactRequestError('contact_request_access_denied', 403);
        if (error instanceof ContactRequestError || error instanceof RepresentativeDetailsError) return error;
        return new ContactRequestError();
    }
    if (operation === 'evidence.read' || operation === EVIDENCE_UPLOAD || isReport(operation)) {
        if (isDenied) return new EvidenceMetadataError('evidence_access_denied', 403);
        if (error instanceof EvidenceMetadataError) return error;
        return new EvidenceMetadataError('evidence_unavailable', 503);
    }
    if (NCSC_OPERATIONS.includes(operation)) {
        if (isDenied) return new NcscAssessmentError('ncsc_access_denied', 403);
        if (error instanceof NcscAssessmentError) return error;
        return new NcscAssessmentError('ncsc_unavailable', 503);
    }
    if (operation === 'host.resource') return new DashboardPersistenceError(isDenied ? 'access_denied' : 'unavailable', isDenied ? 403 : 503);
    if (isDenied || error instanceof DashboardPersistenceError && error.statusCode === 404 ||
        error instanceof MembershipDomainError && error.statusCode === 403) {
        return new DashboardPersistenceError('access_denied', 403);
    }
    return new DashboardPersistenceError('unavailable', 503);
}
function configuration(input) {
    try {
        if (!input || isProxy(input)) throw new Error();
        const optional = ['paidFrameworksEnabled', 'ncscEnabled', 'improvementEnabled', 'contactRequestsEnabled', 'representativeDetailsEnabled', 'organisationProfileEnabled', 'shareLinksEnabled', 'consultantAssignmentsEnabled', 'activityLogEnabled', 'evidenceUploadsEnabled', 'moreToolsPagesEnabled', 'aiGovernanceEnabled', 'itOptimisationEnabled'].filter(key => Object.prototype.hasOwnProperty.call(input, key));
        fields(input, ['pool', 'clock', 'instanceId', 'historyBudget', 'captureRequest',
            'readExternalRuntimeEpoch', 'newId', 'resolveSubmissionQuota', ...optional]);
        if (optional.some(key => input[key] !== true)) throw new Error();
        if (!input.pool || isProxy(input.pool) || typeof input.pool.connect !== 'function' || typeof input.pool.end !== 'function') throw new Error();
        for (const key of ['clock', 'captureRequest', 'readExternalRuntimeEpoch', 'newId', 'resolveSubmissionQuota']) {
            if (typeof input[key] !== 'function') throw new Error();
        }
        uuid(input.instanceId);
        const budget = fields(copy(input.historyBudget, MAX_SMALL), ['maxRecords', 'maxBytes', 'maxDurationMs']);
        for (const [key, maximum] of [['maxRecords', 4096], ['maxBytes', 67108864], ['maxDurationMs', 60000]]) {
            revision(budget[key]); if (!budget[key] || budget[key] > maximum) throw new Error();
        }
        return Object.freeze({ ...input, historyBudget: freeze(budget) });
    } catch (_) { throw new DashboardPersistenceError('dependencies_invalid', 400); }
}

function assertOperationAt(active, at) {
    if (!active.assertCurrentAt) return;
    if (active.assertionFailure) throw active.assertionFailure;
    if (active.asserting) {
        active.assertionFailure = privateError(false);
        throw active.assertionFailure;
    }
    active.asserting = true;
    try {
        const result = active.assertCurrentAt(at);
        if (result !== undefined) {
            // A trusted assertion is synchronous. Observe a returned native
            // promise's rejection without awaiting or admitting its result.
            if (isPromise(result)) Promise.prototype.then.call(result, undefined, () => {});
            throw privateError(false);
        }
        if (active.assertionFailure) throw active.assertionFailure;
    } catch (error) {
        if (!active.assertionFailure) active.assertionFailure = !isProxy(error) && error instanceof ImprovementPlanServiceError
            ? error : privateError(false);
        throw active.assertionFailure;
    } finally { active.asserting = false; }
}

function invocation(options, request, expectedGeneration, nativeAsset = false) {
    let last, deadline, count = 0, bytes = 0;
    const inv = { options, request, expectedGeneration, nativeAsset, capture: null, external: null, owner: null, failure: null };
    inv.deny = () => {
        const error = privateError(true);
        if (inv.owner) inv.owner.denial = error;
        throw error;
    };
    inv.unavailable = () => { if (!inv.failure) inv.failure = privateError(false); throw inv.failure; };
    inv.now = () => {
        if (inv.failure) throw inv.failure;
        let value; try { value = instant(options.clock()); } catch (_) { inv.unavailable(); }
        if (last && value < last) inv.unavailable();
        last = value;
        if (deadline && value >= deadline) inv.unavailable();
        const active = inv.owner && inv.owner.active;
        if (active && active.finalAuthority) {
            if (active.finalFailure) throw active.finalFailure;
            try { currentAuthorityAt(inv, inv.owner, active.finalAuthority, value); }
            catch (error) { active.finalFailure = error; throw error; }
        }
        if (active && active.phase === 'finalizing') assertOperationAt(active, value);
        return value;
    };
    const start = inv.now();
    try {
        const end = Date.parse(start) + options.historyBudget.maxDurationMs;
        if (!Number.isSafeInteger(end)) inv.unavailable();
        deadline = instant(new Date(end).toISOString());
    } catch (_) { inv.unavailable(); }
    inv.intersect = value => { if (value < deadline) deadline = value; inv.now(); };
    inv.remainingMs = at => {
        const remaining = Date.parse(deadline) - Date.parse(at);
        if (!Number.isSafeInteger(remaining) || remaining <= 0) inv.unavailable();
        return Math.min(remaining, options.historyBudget.maxDurationMs);
    };
    inv.inspect = work => {
        inv.now();
        let result; try { result = work(); } catch (error) {
            if (deniedErrors.has(error) || unavailableErrors.has(error)) throw error;
            inv.unavailable();
        }
        inv.now(); return result;
    };
    inv.charge = (value, envelopes = 1) => {
        inv.now();
        const bounded = inv.inspect(() => copy(value, MAX_ENVELOPE * envelopes));
        count += envelopes; bytes += Buffer.byteLength(canonical(bounded), 'utf8');
        if (count > options.historyBudget.maxRecords || bytes > options.historyBudget.maxBytes) inv.unavailable();
        inv.now(); return bounded;
    };
    inv.query = async (tx, sql, params = []) => {
        inv.now();
        let result;
        try { result = await serverTiming.measure('db', () => tx.query(sql, params)); }
        catch (error) { throw error instanceof PostgresDatabaseError ? error : new PostgresDatabaseError('postgres_query_failed'); }
        inv.now(); return result;
    };
    inv.provider = async name => {
        inv.now(); let value;
        try { value = await serverTiming.measure(TIMING_STAGES[name] || 'provider', () => options[name](...(name === 'captureRequest' ? [request] : []))); }
        catch (_) { inv.unavailable(); }
        inv.now(); return value;
    };
    return inv;
}

async function capture(inv) {
    const raw = await inv.provider('captureRequest');
    if (raw === null) inv.deny();
    const value = inv.inspect(() => {
        const v = fields(copy(raw, MAX_SMALL), CAPTURE_FIELDS);
        uuid(v.requestId); instant(v.deadline); digest(v.sessionSha256); uuid(v.instanceId); uuid(v.restoreEpoch);
        instant(v.issuedAt); instant(v.expiresAt);
        if (v.issuedAt >= v.expiresAt) throw new Error();
        v.identityPayload = domain.normaliseStableIdentity(v.identityPayload);
        if (!['operator_dashboard', 'customer', 'onboarding_discovery'].includes(v.kind)) throw new Error();
        if (v.instanceId !== inv.options.instanceId || v.kind === 'onboarding_discovery') inv.deny();
        if (v.discovery !== null) throw new Error();
        if (v.kind === 'operator_dashboard') {
            if (v.operatorIssuanceProof === null) inv.deny();
            v.operatorIssuanceProof = domain.normaliseOperatorIssuanceProof(v.operatorIssuanceProof);
            const p = v.operatorIssuanceProof;
            if (p.sessionSha256 !== v.sessionSha256 || p.identitySha256 !== hash(v.identityPayload) ||
                p.instanceId !== v.instanceId || p.restoreEpoch !== v.restoreEpoch ||
                p.issuedAt !== v.issuedAt || p.expiresAt !== v.expiresAt) inv.deny();
        } else if (v.operatorIssuanceProof !== null) throw new Error();
        return freeze(v);
    });
    if (inv.capture && !equal(inv.capture, value)) inv.deny();
    inv.capture = value; inv.intersect(value.deadline);
    const at = inv.now(); if (at < value.issuedAt || at >= value.expiresAt) inv.deny();
    return value;
}
async function externalEpoch(inv) {
    const raw = await inv.provider('readExternalRuntimeEpoch');
    const value = inv.inspect(() => {
        const v = fields(copy(raw, MAX_SMALL), ['instanceId', 'restoreEpoch']); uuid(v.instanceId); uuid(v.restoreEpoch); return freeze(v);
    });
    if (value.instanceId !== inv.options.instanceId || value.restoreEpoch !== inv.capture.restoreEpoch ||
        inv.external && !equal(value, inv.external)) inv.deny();
    inv.external = value;
}
async function settings(inv, tx, target = null, bindingId = '', authorityId = '') {
    const c = inv.capture;
    const values = { tenant_id: target ? target.tenantId : '', organisation_id: target ? target.organisationId : '',
        runtime_instance_id: inv.options.instanceId, session_sha256: c.sessionSha256, session_kind: c.kind,
        identity_sha256: hash(c.identityPayload), subject_key: subjectOf(c.identityPayload), request_id: c.requestId,
        binding_id: bindingId, authority_id: authorityId, case_id: '', capability_sha256: '' };
    await inv.query(tx, 'SELECT ' + SETTINGS.map((key, i) => `set_config('nofries.${key}', $${i + 1}, true)`).join(', '), SETTINGS.map(key => values[key]));
}
async function enter(inv, tx, target = null, bindingId = '') {
    await inv.query(tx, 'SET LOCAL ROLE nofries_runtime');
    await settings(inv, tx, target, bindingId);
}
async function fence(inv, tx, family, key) {
    await inv.query(tx, 'SELECT pg_advisory_xact_lock_shared($1::integer, hashtext($2))', [family, key]);
}
async function firstFences(inv, tx) {
    await fence(inv, tx, 71001, inv.capture.sessionSha256);
    await fence(inv, tx, 71002, inv.options.instanceId);
}
function rows(inv, result) {
    if (!result || isProxy(result)) inv.unavailable();
    const descriptor = Object.getOwnPropertyDescriptor(result, 'rows');
    if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, 'value') || !Array.isArray(descriptor.value) ||
        isProxy(descriptor.value) || descriptor.value.length > 1) inv.unavailable();
    if (!descriptor.value.length) return null;
    const row = Object.getOwnPropertyDescriptor(descriptor.value, '0');
    if (!row || !Object.prototype.hasOwnProperty.call(row, 'value')) inv.unavailable();
    return row.value;
}
async function readRow(inv, tx, kind, where, values) {
    return rows(inv, await inv.query(tx, `SELECT ${CURRENT_COLUMNS[kind].join(', ')} FROM nofries.${TABLES[kind]} WHERE ${where}`, values));
}
function preparedRow(inv, kind, raw) {
    if (!raw) return null;
    const prepared = inv.inspect(() => prepareCurrentRow(kind, raw));
    return inv.charge(prepared.row);
}
function decodedRow(inv, kind, raw, codec) {
    if (!raw) return null;
    const prepared = preparedRow(inv, kind, raw);
    return inv.inspect(() => codec(prepared));
}
async function loadGate(inv, tx) {
    return decodedRow(inv, 'session', await readRow(inv, tx, 'session', 'session_sha256 = $1', [inv.capture.sessionSha256]), normaliseSessionRow);
}
async function loadInstance(inv, tx) {
    return decodedRow(inv, 'instance', await readRow(inv, tx, 'instance', 'instance_id = $1', [inv.options.instanceId]), normaliseInstanceRow);
}
async function loadBinding(inv, tx, bindingId) {
    return decodedRow(inv, 'binding', await readRow(inv, tx, 'binding', 'binding_id = $1', [bindingId]), normaliseBindingRow);
}
async function loadAdmissions(inv, tx, binding, target) {
    const ref = binding.authorityRef;
    const head = preparedRow(inv, 'authority', await readRow(inv, tx, 'authority', 'authority_id = $1', [ref.authorityId]));
    if (!head) inv.deny();
    const decision = preparedRow(inv, 'admission', await readRow(inv, tx, 'admission', 'authority_id = $1 AND revision = $2', [ref.authorityId, head.head_revision]));
    if (!decision) inv.unavailable();
    const pair = inv.charge({ head, decision }, 2);
    const current = inv.inspect(() => normaliseAdmissionRows(pair));
    const birth = decodedRow(inv, 'admission', await readRow(inv, tx, 'admission', 'authority_id = $1 AND revision = $2', [ref.authorityId, ref.revision]), normaliseAdmissionRow);
    if (!birth || birth.authorityId !== ref.authorityId || birth.revision !== ref.revision ||
        birth.decisionSha256 !== ref.sha256 || !equal(birth.scope, target)) inv.unavailable();
    return { current, birth };
}
function currentInstance(inv, found, at) {
    if (!found || found.record.instanceId !== inv.options.instanceId || found.record.restoreEpoch !== inv.external.restoreEpoch ||
        found.record.restoreEpoch !== inv.capture.restoreEpoch || found.record.ingressStatus !== 'enabled' || at < found.record.changedAt) inv.deny();
}
function currentGate(inv, gate, at) {
    const c = inv.capture;
    if (!gate || gate.sessionSha256 !== c.sessionSha256 || gate.kind !== c.kind ||
        !equal(gate.identityPayload, c.identityPayload) || gate.instanceId !== c.instanceId || gate.restoreEpoch !== c.restoreEpoch ||
        gate.issuedAt !== c.issuedAt || gate.expiresAt !== c.expiresAt || gate.status !== 'active' ||
        at < c.issuedAt || at < gate.updatedAt || at >= gate.expiresAt || !gate.selectedBindingId ||
        (!(inv.nativeAsset && inv.expectedGeneration === null) && gate.generationToken !== inv.expectedGeneration)) inv.deny();
    if (c.kind === 'operator_dashboard' && gate.operatorIssuanceSha256 !== hash(c.operatorIssuanceProof)) inv.deny();
    // The native asset exception omits transport only. Pin the first fully
    // checked selected gate once; every later fence checks that same generation.
    if (inv.nativeAsset && inv.expectedGeneration === null) inv.expectedGeneration = gate.generationToken;
}
// Accounts do not expire (owner decision, 10 November 2026): the recorded
// validUntil of a binding, admission, membership or dashboard product stays in
// its row and digests but is not enforced here. Status, withdrawal, identity
// and the session gate's own expiry still deny.
function currentBinding(inv, binding, target, at) {
    if (!binding || !equal(binding.scope, target) || binding.status !== 'active' ||
        !equal(binding.identity, inv.capture.identityPayload) || binding.subjectKey !== subjectOf(inv.capture.identityPayload) ||
        at < binding.updatedAt || at < binding.validFrom) inv.deny();
}
function currentAdmission(inv, admissions, target, binding, at) {
    const a = admissions.current, birth = admissions.birth, p = a.payload;
    if (!equal(a.scope, target) || a.authorityId !== binding.authorityRef.authorityId ||
        p.decision !== 'eligible' || at < p.occurredAt || at < p.validFrom ||
        p.identityPolicyRef.policyId !== binding.identity.policyId || p.identityPolicyRef.policyRevision !== binding.identity.policyRevision ||
        p.approvedEffectSha256 !== birth.payload.approvedEffectSha256) inv.deny();
}
function currentMember(inv, authority, binding, at) {
    let member;
    try {
        member = resolveActiveMembership(authority.membershipState, authority.tenantAggregate,
            { ...binding.scope, subjectKey: binding.subjectKey }, at);
        resolveEntitlements(authority.entitlementState, authority.tenantAggregate, binding.scope, at, authority.flags);
    } catch (_) { inv.deny(); }
    for (const key of ['membershipId', 'invitationId', 'grantEvidenceId', 'validFrom', 'validUntil']) {
        if (member[key] !== binding[key]) inv.deny();
    }
}
function currentImprovement(inv, operation, authority, at) {
    if (!IMPROVEMENT_OPERATIONS.includes(operation.name)) return;
    if (RISKS.includes(operation.name) && inv.capture.kind !== 'customer') inv.deny();
    try { resolveImprovementAccess(authority, operation.context,
        improvementWrite(operation.name) ? 'improvement.write' : 'improvement.read', at); }
    catch (_) { inv.deny(); }
}
function currentPaidAccess(inv, operation, authority, at) {
    if (!PAID_OPERATIONS.includes(operation.name)) return;
    let decision;
    try { decision = paidAccess(authority, operation.context, operation.name === 'framework.write', operation.profileRef, at); }
    catch { inv.deny(); }
    if (operation.grantId && decision.product.grantId !== operation.grantId) inv.deny();
    operation.grantId = decision.product.grantId;
}
function paidEvidenceUploads(inv, authority, scope, resolvedAt, at) {
    if (inv.options.paidFrameworksEnabled !== true) return false;
    const context = { scope, identity: { authenticated: true, subjectKey: subjectOf(inv.capture.identityPayload) }, resolvedAt };
    return paidStatus.PINS.some(pin => {
        try { paidAccess(authority, context, false, statusRef(pin), at); return true; } catch { return false; }
    });
}
// Every tuple that contributed a status row must still be exactly entitled
// and readable. An empty assessment history is still a disclosed status.
function currentPaidStatus(inv, operation, authority, at) {
    if (operation.name !== 'framework.status') return;
    for (const ref of operation.profileRefs) {
        try { paidAccess(authority, operation.context, false, ref, at); } catch { inv.deny(); }
    }
}
// The same paid-plan and feature rule the obligation services apply, pinned to one product term.
function currentObligation(inv, operation, authority, at) {
    if (!OBLIGATION_OPERATIONS.includes(operation.name)) return;
    if (inv.capture.kind !== 'customer') inv.deny();
    let decision;
    try { decision = obligationAccess(authority, operation.context, at, operation.name === 'obligation.write' ? 'assessment.write' : 'assessment.read'); }
    catch { inv.deny(); }
    if (decision.product.grantId !== operation.grantId) inv.deny();
}
function currentHealth(inv, operation, authority, at) {
    if (!HEALTH_OPERATIONS.includes(operation.name)) return;
    if (inv.capture.kind !== 'customer') inv.deny();
    let grant;
    try {
        const request = operation.name.startsWith('health.request.');
        const feature = request ? 'health_supplier_request' : undefined;
        grant = healthAccess(authority, operation.context, at, 'assessment.read', feature);
        if ((request || operation.name === 'health.pack.write') &&
            healthAccess(authority, operation.context, at, 'assessment.write', feature) !== grant) throw new Error();
    } catch { inv.deny(); }
    if (grant !== operation.grantId) inv.deny();
}
// The same admin, paid-plan and switch rule the key service applies, pinned to one product term.
function currentApiKeys(inv, operation, authority, at) {
    if (!INTEGRATION_OPERATIONS.includes(operation.name)) return;
    if (inv.capture.kind !== 'customer') inv.deny();
    let grant;
    try { grant = (WEBHOOK_OPERATIONS.includes(operation.name) ? webhookAccess : apiKeyAccess)(authority, operation.context, at); } catch { inv.deny(); }
    if (grant !== operation.grantId) inv.deny();
}
function currentContact(inv, operation, authority, at) {
    if (operation.name !== CONTACT_OPERATION && !DETAILS_OPERATIONS.includes(operation.name)) return;
    try {
        resolveContactAccess(authority, operation.context, at);
        if (operation.name === 'representative.record') resolvePortalPermission(authority.membershipState, authority.tenantAggregate,
            { ...operation.context.scope, subjectKey: operation.context.identity.subjectKey, permission: 'representative.record', module: 'overview' }, null, at);
    } catch (_) { inv.deny(); }
}
function currentProfile(inv, operation, authority, at) {
    if (!PROFILE_OPERATIONS.includes(operation.name) && !SHARE_OPERATIONS.includes(operation.name) && !CONSULTANT_OPERATIONS.includes(operation.name) &&
        !ACTIVITY_OPERATIONS.includes(operation.name)) return;
    try {
        if (at < operation.context.resolvedAt) throw new Error();
        resolvePortalPermission(authority.membershipState, authority.tenantAggregate, { ...operation.context.scope,
            subjectKey: operation.context.identity.subjectKey,
            permission: WRITE_MANAGE_OPERATIONS.includes(operation.name) ? 'organisation.manage' : 'overview.read', module: 'overview' }, null, at);
    } catch (_) { inv.deny(); }
}
function currentTools(inv, operation, authority, at, gate) {
    if (!TOOL_OPERATIONS.includes(operation.name)) return;
    const moduleKey = toolModuleOf(operation.name);
    if (moduleKey === 'people') {
        const { context, account } = operation;
        if (inv.capture.kind !== 'customer' || gate.kind !== 'customer' || account?.accountType !== 'company' ||
            account.bindingId !== gate.selectedBindingId || !equal(account.scope, context.scope)) inv.deny();
        try {
            resolvePortalPermission(authority.membershipState, authority.tenantAggregate, { ...context.scope,
                subjectKey: context.identity.subjectKey, permission: 'organisation.manage', module: 'overview' }, null, at);
            resolveNcscAccess(authority, context, 'assessment.write', at);
        } catch { inv.deny(); }
        return;
    }
    if (PAID_WORKFLOW_MODULES.includes(moduleKey)) {
        if (inv.capture.kind !== 'customer') inv.deny();
        try {
            const permission = operation.name.endsWith('.write') ? 'assessment.write' : 'assessment.read';
            const { requireReviewAccess } = require('../supplierReview/access');
            // Every success and conflict carries the scoped register, including saves.
            const decision = requireReviewAccess(authority, operation.context, 'assessment.read', at, moduleKey);
            if (decision.product.grantId !== operation.grantId) inv.deny();
            if (permission === 'assessment.write') requireReviewAccess(authority, operation.context, permission, at, moduleKey);
            else {
                try {
                    requireReviewAccess(authority, operation.context, 'assessment.write', at, moduleKey);
                    operation.supplierReviewCanWrite = true;
                } catch { operation.supplierReviewCanWrite = false; }
            }
        } catch { inv.deny(); }
        return;
    }
    const readiness = READINESS_MODULES.includes(moduleKey);
    if (readiness && inv.capture.kind !== 'customer') inv.deny();
    try {
        if (at < operation.context.resolvedAt) throw new Error();
        resolvePortalPermission(authority.membershipState, authority.tenantAggregate, { ...operation.context.scope,
            subjectKey: operation.context.identity.subjectKey,
            permission: operation.name.endsWith('.write') ? 'assessment.write' : 'assessment.read', module: readiness ? 'cyber_security' : moduleKey }, null, at);
    } catch (_) { inv.deny(); }
}
function currentReport(inv, operation, authority, gate, at) {
    if (!isReport(operation.name)) return;
    let digest;
    try { digest = REPORTS[operation.name].reviewScope(authority, operation.context, operation.account, gate, at); }
    catch { inv.deny(); }
    if (operation.reviewScope && digest !== operation.reviewScope) inv.deny();
    operation.reviewScope = digest;
}
async function locator(inv) {
    let client, started = false, discard = false;
    inv.now();
    try { client = checkedClient(inv, await serverTiming.measure('connect', () => inv.options.pool.connect())); } catch (_) { inv.unavailable(); }
    try {
        inv.now();
        try { await client.query('BEGIN READ ONLY'); started = true; }
        catch (_) { discard = true; inv.unavailable(); }
        await enter(inv, client); await firstFences(inv, client);
        const instance = await loadInstance(inv, client), gate = await loadGate(inv, client), at = inv.now();
        currentInstance(inv, instance, at); currentGate(inv, gate, at);
        const selected = inv.inspect(() => freeze(scope({ tenantId: gate.selectedTenantId, organisationId: gate.selectedOrganisationId })));
        inv.now();
        try { await client.query('COMMIT'); started = false; }
        catch (_) { inv.unavailable(); }
        inv.now(); return { gate, instance, scope: selected };
    } finally {
        if (started) { try { await client.query('ROLLBACK'); } catch (_) { discard = true; } }
        try { client.release(discard); } catch (_) { /* No driver detail crosses the boundary. */ }
    }
}
async function businessContext(inv, tx, routing) {
    const bindingId = routing.portfolio ? routing.bindingId : routing.gate.selectedBindingId;
    await enter(inv, tx, routing.scope, bindingId); await firstFences(inv, tx);
    const instance = await loadInstance(inv, tx), gate = await loadGate(inv, tx);
    currentInstance(inv, instance, inv.now()); currentGate(inv, gate, inv.now());
    if (!equal(gate, routing.gate) || !equal(instance, routing.instance)) inv.deny();
    const hint = await loadBinding(inv, tx, bindingId);
    currentBinding(inv, hint, routing.scope, inv.now());
    await settings(inv, tx, routing.scope, bindingId, hint.authorityRef.authorityId);
    await fence(inv, tx, 71003, hint.authorityRef.authorityId);
    const admissions = await loadAdmissions(inv, tx, hint, routing.scope);
    const binding = await loadBinding(inv, tx, bindingId);
    if (!equal(binding, hint)) inv.deny();
    const at = inv.now(); currentBinding(inv, binding, routing.scope, at); currentAdmission(inv, admissions, routing.scope, binding, at);
    return { tx, gate, instance, binding, admissions, scope: routing.scope };
}
// Own requirement imports take the exclusive tenant lock so overlapping imports see each other's rows (#1394).
async function loadAuthority(inv, operation, context, shared = false) {
    try {
        const snapshot = await (!shared && (['framework.write', 'ncsc.execute', 'ncsc.review', 'evidence.read', EVIDENCE_UPLOAD, 'consultant.remove', 'tool.own_requirements.write', 'obligation.write', 'api.key.write', 'webhook.write', ...HEALTH_WRITES, ...IMPROVEMENT_OPERATIONS].includes(operation.name) || isReport(operation.name)) ? dataStorage.loadSnapshotForUpdate : dataStorage.loadSnapshotForShare)(
            Object.freeze({ query: (sql, params) => inv.query(context.tx, sql, params) }), context.scope,
            operation.name === 'host.resource' && operation.resource.requiresGeneration);
        if (supplierReviewOperation(operation.name) || OBLIGATION_OPERATIONS.includes(operation.name) || HEALTH_OPERATIONS.includes(operation.name) || INTEGRATION_OPERATIONS.includes(operation.name) ||
            inv.options.paidFrameworksEnabled === true && (['framework.read', 'framework.write', 'framework.status', EVIDENCE_UPLOAD].includes(operation.name) || isReport(operation.name))) {
            const tx = { query: (sql, params) => inv.query(context.tx, sql, params) };
            const at = inv.now();
            if (supplierReviewOperation(operation.name) || OBLIGATION_OPERATIONS.includes(operation.name) || HEALTH_OPERATIONS.includes(operation.name) || INTEGRATION_OPERATIONS.includes(operation.name)) {
                // The staff decisions loaded below belong to exactly this product term.
                const product = currentProductGrant(snapshot.entitlementState.grants, at);
                if (!product || operation.grantId && operation.grantId !== product.grantId) inv.deny();
                operation.grantId = product.grantId;
            }
            return await require('../appLifecycle/paidFrameworkDecisions').paidSnapshot(tx, context.scope, snapshot, at, isReport(operation.name));
        }
        return snapshot;
    } catch (error) {
        if (error instanceof DashboardPersistenceError && error.statusCode === 404) inv.deny();
        throw error;
    }
}
async function finalCheck(inv, operation, context, resolvedAt) {
    await capture(inv); await externalEpoch(inv);
    const instance = await loadInstance(inv, context.tx), gate = await loadGate(inv, context.tx);
    const binding = await loadBinding(inv, context.tx, context.binding.bindingId);
    if (!equal(gate, context.gate) || !equal(instance, context.instance) || !equal(binding, context.binding)) inv.deny();
    const admissions = await loadAdmissions(inv, context.tx, binding, context.scope);
    if (!equal(admissions, context.admissions)) inv.deny();
    const authority = await loadAuthority(inv, operation, context);
    // Retain only this attempt's final validated evidence. Later clock samples,
    // including control settlement/disclosure, must use these same predicates.
    operation.active.finalAuthority = Object.freeze({ instance, gate, binding, admissions, authority,
        scope: context.scope, resolvedAt, quota: operation.quota });
    inv.now();
    inv.now();
}
function currentAuthorityAt(inv, operation, evidence, at) {
    if (operation.name === 'portfolio.finish') {
        currentInstance(inv, evidence.instance, at); currentGate(inv, evidence.gate, at);
        for (const target of evidence.targets) currentAuthorityAt(inv, target.operation, target.evidence, at);
        return;
    }
    if (operation.name === 'host.resource') return hostAuthorityAt(inv, operation, evidence, at);
    const { instance, gate, binding, admissions, authority, scope: target, resolvedAt, quota } = evidence;
    currentInstance(inv, instance, at); currentGate(inv, gate, at);
    currentBinding(inv, binding, target, at); currentAdmission(inv, admissions, target, binding, at);
    currentMember(inv, authority, binding, at);
    currentImprovement(inv, operation, authority, at);
    currentContact(inv, operation, authority, at);
    currentProfile(inv, operation, authority, at);
    currentTools(inv, operation, authority, at, gate);
    currentObligation(inv, operation, authority, at);
    currentHealth(inv, operation, authority, at);
    currentApiKeys(inv, operation, authority, at);
    currentPaidAccess(inv, operation, authority, at);
    currentPaidStatus(inv, operation, authority, at);
    currentReport(inv, operation, authority, gate, at);
    if (operation.name === 'evidence.read' || operation.name === EVIDENCE_UPLOAD) {
        try { resolveEvidenceAccess(authority, { scope: target,
            identity: { authenticated: true, subjectKey: subjectOf(inv.capture.identityPayload) }, resolvedAt }, at,
        operation.name === EVIDENCE_UPLOAD ? 'evidence.link' : 'evidence.read'); }
        catch (_) { inv.deny(); }
        // #1103 (owner decision, 6 Dec 2026): uploads cost storage and scanning,
        // so only an organisation with current paid NIST or ISO access may upload.
        // Reading files already stored stays available to the free plan.
        if (operation.name === EVIDENCE_UPLOAD && !paidEvidenceUploads(inv, authority, target, resolvedAt, at)) inv.deny();
    }
    if (NCSC_OPERATIONS.includes(operation.name)) {
        let decision;
        try { decision = resolveNcscAccess(authority, { scope: target,
            identity: { authenticated: true, subjectKey: subjectOf(inv.capture.identityPayload) }, resolvedAt },
        ['ncsc.execute', 'ncsc.review'].includes(operation.name) ? 'assessment.write' : 'assessment.read', at); }
        catch (_) { inv.deny(); }
        if (quota) {
            const { selection, policy } = quota;
            const product = authority.entitlementState.grants.find(item => item.grantId === selection.productGrantId);
            if (!product || decision.product.grantId !== selection.productGrantId || product.agreementRef !== selection.agreementRef ||
                policy.productGrantId !== product.grantId || policy.agreementRef !== product.agreementRef ||
                product.validFrom > at || !(policy.validFrom <= at && at < policy.validUntil)) inv.deny();
        }
    }
}

function checkedClient(inv, client) {
    // Own each timeout SET and its target as one FIFO unit. The setter bypasses
    // this boundary; queued work calculates allowance only when it can run.
    let tail = Promise.resolve(), queued = 0, inTransaction = false;
    let releaseRequested = false, released = false, discardRequested = false;
    const releaseWhenSettled = () => {
        if (!releaseRequested || queued || released) return;
        released = true;
        try { client.release(discardRequested); } catch (_) { /* No driver detail crosses the boundary. */ }
    };
    async function dispatch(sql, params) {
        if (sql === 'ROLLBACK') {
            try { await client.query('SET LOCAL statement_timeout = 0'); }
            catch (_) { /* An aborted transaction can reject SET; always attempt actual rollback. */ }
            const result = await client.query(sql, params);
            inTransaction = false;
            return result;
        }
        const active = inv.owner && inv.owner.active;
        const begin = sql === 'BEGIN' || sql === 'BEGIN READ ONLY', commit = sql === 'COMMIT';
        try {
            const at = inv.now();
            if (inTransaction) {
                const remaining = inv.remainingMs(at);
                try { await client.query("SELECT set_config('statement_timeout', $1, true)", [String(remaining)]); }
                catch (_) { inv.unavailable(); }
            }
            // In particular, recheck final authority after awaited preparation,
            // immediately before actual COMMIT. No await separates this dispatch.
            inv.now();
        } catch (error) {
            if (commit && active) active.commitNotSent = error;
            throw error;
        }
        if (commit && active) active.commitNotSent = null;
        let result;
        try { result = await client.query(sql, params); }
        catch (error) {
            // A real control response failure keeps its uncertainty even when
            // a later sample also latches an authority or invocation failure.
            try { inv.now(); } catch (_) { /* The original response failure wins. */ }
            throw error;
        }
        if (begin) inTransaction = true;
        else if (commit) inTransaction = false;
        if (begin || commit) {
            // The helper must learn that BEGIN/COMMIT actually succeeded. The
            // next dispatch/disclosure observes the latched failure instead.
            try { inv.now(); } catch (_) { /* Preserve known transaction ownership. */ }
        } else inv.now();
        return result;
    }
    return Object.freeze({
        query(sql, params) {
            if (releaseRequested) return Promise.reject(privateError(false));
            queued++;
            const pending = tail.then(() => dispatch(sql, params));
            const settled = () => { queued--; releaseWhenSettled(); };
            tail = pending.then(settled, settled);
            // Cleanup/FIFO ownership must not create an unobserved rejection
            // if a trusted caller returns before awaiting its query result.
            pending.catch(() => {});
            return pending;
        },
        release(discard) {
            releaseRequested = true; discardRequested = discardRequested || Boolean(discard);
            releaseWhenSettled();
        }
    });
}

function checkedDatabase(inv) {
    // The unchanged helper owns transaction control. This private pool view only
    // checks the same invocation around its otherwise hidden acquire/control I/O.
    const pool = Object.freeze({
        async connect() {
            inv.now();
            const client = await serverTiming.measure('connect', () => inv.options.pool.connect());
            try { inv.now(); }
            catch (error) {
                try { client.release(false); } catch (_) { /* The borrow settled. */ }
                throw error;
            }
            return checkedClient(inv, client);
        },
        end() { throw privateError(false); }
    });
    return createPostgresDatabase({ pool });
}

function auditProjection(inv, context, event) {
    const envelope = { sessionSha256: inv.capture.sessionSha256, instanceId: inv.options.instanceId,
        authorityId: context.binding.authorityRef.authorityId, event };
    return { envelope, row: { event_id: event.eventId, session_sha256: envelope.sessionSha256, instance_id: envelope.instanceId,
        authority_id: envelope.authorityId, request_id: event.requestId, tenant_id: event.tenantId, organisation_id: event.organisationId,
        scope_json: { tenantId: event.tenantId, organisationId: event.organisationId }, occurred_at: event.occurredAt,
        event_type: event.eventType, event_sha256: hash(envelope), operation_id: null, payload: event } };
}
function readAuditRow(inv, raw) {
    return inv.inspect(() => {
        fields(raw, AUDIT_COLUMNS);
        const descriptor = Object.getOwnPropertyDescriptor(raw, 'occurred_at');
        const time = descriptor.value instanceof Date && !isProxy(descriptor.value) ? descriptor.value.toISOString() : descriptor.value;
        const row = copy({ ...raw, occurred_at: instant(time) }, MAX_ENVELOPE);
        inv.charge(row); return row;
    });
}
async function writeAudit(inv, operation, event) {
    const active = operation.active;
    if (inv.owner !== operation || operation.finished || !active || active.phase !== 'work' || !operation.events.has(event)) throw privateError(false);
    const c = active.context, value = inv.inspect(() => fields(copy(event, MAX_SMALL), EVENT_FIELDS));
    if (value.requestId !== inv.capture.requestId || value.actorSubjectKey !== subjectOf(inv.capture.identityPayload) ||
        value.tenantId !== c.scope.tenantId || value.organisationId !== c.scope.organisationId) inv.deny();
    const evidenceRead = operation.name === 'evidence.read', evidenceUpload = operation.name === EVIDENCE_UPLOAD || isReport(operation.name);
    const improvement = IMPROVEMENT_OPERATIONS.includes(operation.name), contact = operation.name === CONTACT_OPERATION, details = operation.name === 'representative.record';
    const profile = WRITE_MANAGE_OPERATIONS.includes(operation.name) || operation.name === 'api.key.write' || operation.name === 'webhook.write';
    const toolWrite = TOOL_OPERATIONS.includes(operation.name) && operation.name.endsWith('.write');
    // #948 extras: an NCSC Still true confirmation has no receipt, so it audits here as a write.
    // An exact health confirmation retry discloses the original receipt and audits as a read.
    const action = toolWrite || ['framework.write', 'ncsc.execute', 'ncsc.review', 'obligation.write'].includes(operation.name) ||
        HEALTH_WRITES.includes(operation.name) && value.action !== 'assessment.read' ? 'assessment.write' : improvement ? improvementWrite(operation.name) ? 'improvement.write' : 'improvement.read'
        : profile ? 'organisation.manage' : details ? 'representative.record' : contact ? CONTACT_AUDIT.action : evidenceRead ? 'evidence.read' : evidenceUpload ? 'evidence.link' : 'assessment.read';
    if (!['ncsc.list', 'ncsc.read', 'ncsc.execute', 'ncsc.review', 'evidence.read', EVIDENCE_UPLOAD, ...Object.keys(REPORTS), ...PAID_OPERATIONS, 'representative.record', ...WRITE_MANAGE_OPERATIONS, CONTACT_OPERATION, ...IMPROVEMENT_OPERATIONS, ...OBLIGATION_OPERATIONS, ...HEALTH_OPERATIONS, 'api.key.write', 'webhook.write'].includes(operation.name) && !toolWrite ||
        value.schemaVersion !== 1 || value.eventType !== 'dashboard.operation' || value.action !== action ||
        value.module !== (toolWrite ? toolModuleOf(operation.name) : improvement ? 'improvement_plan' : details || profile ? 'overview' : contact ? CONTACT_AUDIT.module : evidenceRead || evidenceUpload ? 'evidence' : 'cyber_security') ||
        value.result !== 'succeeded') inv.unavailable();
    const current = () => {
        if (inv.owner !== operation || operation.finished || operation.active !== active || active.phase !== 'work') throw privateError(false);
        const at = inv.now(); currentInstance(inv, c.instance, at); currentGate(inv, c.gate, at);
        currentBinding(inv, c.binding, c.scope, at); currentAdmission(inv, c.admissions, c.scope, c.binding, at);
        if (at < value.occurredAt || value.occurredAt < operation.resolvedAt) inv.unavailable();
    };
    current();
    const projected = inv.inspect(() => auditProjection(inv, c, value));
    inv.inspect(() => copy(projected.envelope, MAX_SMALL));
    const report = isReport(operation.name);
    const found = !report && rows(inv, await inv.query(c.tx, `SELECT ${AUDIT_COLUMNS.join(', ')} FROM nofries.dashboard_runtime_audit WHERE event_id = $1`, [value.eventId]));
    current();
    if (found) {
        if (!equal(readAuditRow(inv, found), projected.row)) inv.unavailable();
        current(); return;
    }
    const measured = rows(inv, await inv.query(c.tx, 'SELECT octet_length($1::jsonb::text) AS payload_bytes', [JSON.stringify(value)]));
    inv.inspect(() => {
        fields(measured, ['payload_bytes']);
        if (!Number.isSafeInteger(measured.payload_bytes) || measured.payload_bytes <= 0 || measured.payload_bytes > MAX_SMALL) throw new Error();
    });
    current();
    const parameters = AUDIT_COLUMNS.map(key => ['payload', 'scope_json'].includes(key) ? JSON.stringify(projected.row[key]) : projected.row[key]);
    const sql = `INSERT INTO nofries.dashboard_runtime_audit (${AUDIT_COLUMNS.join(', ')}) VALUES (${AUDIT_COLUMNS.map((_, i) => '$' + (i + 1)).join(', ')})`;
    const saved = await inv.query(c.tx, report ? sql + ' ON CONFLICT (event_id) DO NOTHING' : sql, parameters);
    if (report && saved.rowCount !== 1) {
        // A reset retains the scoped acceptance event, including when RLS hides its original editor.
        active.failure = new EvidenceMetadataError('evidence_import_conflict', 409);
        throw active.failure;
    }
    const change = webhookChange(operation.name, action);
    if (change) { active.webhookQueued = true; await queueWebhookEvents(inv, c, active.authority, change, value.occurredAt); }
    current();
}

function operationPair(inv, database, routing, resolvedAt, name, context, target) {
    const paid = PAID_OPERATIONS.includes(name);
    const report = isReport(name);
    const supplierReview = supplierReviewOperation(name);
    let disclosureEvidence = null;
    const contact = name === CONTACT_OPERATION;
    const details = DETAILS_OPERATIONS.includes(name);
    const share = SHARE_OPERATIONS.includes(name), consultant = CONSULTANT_OPERATIONS.includes(name), activity = ACTIVITY_OPERATIONS.includes(name);
    const profile = PROFILE_OPERATIONS.includes(name) || share || consultant || activity;
    const tool = TOOL_OPERATIONS.includes(name);
    const people = tool && toolModuleOf(name) === 'people';
    const obligation = OBLIGATION_OPERATIONS.includes(name), health = HEALTH_OPERATIONS.includes(name);
    const apiKey = INTEGRATION_OPERATIONS.includes(name);
    const known = report || OPERATIONS.includes(name) || name === EVIDENCE_UPLOAD || IMPROVEMENT_OPERATIONS.includes(name) || contact || details || profile || paid || tool || obligation || health || apiKey;
    if (!known || (paid || report || obligation || health || apiKey) && inv.options.paidFrameworksEnabled !== true || IMPROVEMENT_OPERATIONS.includes(name) && inv.options.improvementEnabled !== true ||
        contact && inv.options.contactRequestsEnabled !== true || details && inv.options.representativeDetailsEnabled !== true || profile && !share && !consultant && !activity && inv.options.organisationProfileEnabled !== true || share && inv.options.shareLinksEnabled !== true ||
        consultant && inv.options.consultantAssignmentsEnabled !== true || tool && !toolEnabled(toolModuleOf(name), inv.options) || activity && inv.options.activityLogEnabled !== true ||
        name === EVIDENCE_UPLOAD && inv.options.evidenceUploadsEnabled !== true || inv.owner ||
        routing.portfolio && name !== 'improvement.list') {
        throw mapped(privateError(false), known ? name : 'admission.read');
    }
    try { inv.now(); } catch (error) { throw mapped(error, name); }
    if (IMPROVEMENT_OPERATIONS.includes(name) || contact || details || profile || paid || tool || report || obligation || health || apiKey) {
        try {
            requireTenantRequestContext(context);
            if (context.requestId !== inv.capture.requestId || !equal(context.scope, routing.scope) ||
                context.identity.subjectKey !== subjectOf(inv.capture.identityPayload) || context.resolvedAt !== resolvedAt) throw privateError(true);
        } catch (_) { throw mapped(privateError(true), name); }
    }
    const operation = { name, context, profileRef: paid ? target : null, active: null, finished: false, denial: null, quota: null, events: new WeakSet(), resolvedAt };
    if (report || people) operation.account = target?.account;
    inv.owner = operation;
    const available = () => {
        if (inv.owner !== operation || operation.finished) throw privateError(false);
    };
    const clock = () => {
        try { available(); return inv.now(); } catch (error) { throw mapped(error, name, operation.denial); }
    };
    const auditFactory = createDashboardAudit({ clock,
        createEventId: () => inv.inspect(() => report ? REPORTS[name].auditEventId(context.scope, target.operationId) : uuid(inv.options.newId())),
        writeEvent: event => writeAudit(inv, operation, event)
    });
    const audit = Object.freeze({
        createEvent(context, action) {
            try {
                available();
                if (!operation.active || operation.active.phase !== 'work') throw privateError(false);
                requireTenantRequestContext(context);
                if (context.requestId !== inv.capture.requestId || !equal(context.scope, routing.scope) ||
                    context.identity.subjectKey !== subjectOf(inv.capture.identityPayload) || context.resolvedAt !== resolvedAt) inv.deny();
                const event = auditFactory.createEvent(context, action); operation.events.add(event);
                if (action && action.action === 'assessment.write') operation.active.ncscWrite = true;
                return event;
            } catch (error) { throw mapped(error, name, operation.denial); }
        },
        writeEvent(event) {
            try { available(); } catch (error) { return Promise.reject(mapped(error, name)); }
            const active = operation.active;
            if (!active || active.phase !== 'work' || !operation.events.has(event)) return Promise.reject(mapped(privateError(false), name));
            const pending = auditFactory.writeEvent(event)
                .catch(error => {
                    if (report && active.failure instanceof EvidenceMetadataError) throw active.failure;
                    if (!active.failure) active.failure = error;
                    throw error;
                })
                .finally(() => active.pending.delete(pending));
            active.pending.add(pending);
            // A premature callback return cannot create an unobserved rejection
            // while the owning transaction drains its still-pending work.
            pending.catch(() => {});
            return pending;
        }
    });
    const guardedDatabase = Object.freeze({
        async withTenantTransaction(tenantId, work, assertCurrentAt) {
            try { available(); } catch (error) { throw mapped(error, name); }
            if (operation.active || typeof work !== 'function') throw mapped(privateError(false), name);
            if (assertCurrentAt !== undefined && (!IMPROVEMENT_OPERATIONS.includes(name) || typeof assertCurrentAt !== 'function')) {
                throw mapped(privateError(false), name);
            }
            if (tenantId !== routing.scope.tenantId) { try { inv.deny(); } catch (error) { throw mapped(error, name, operation.denial); } }
            const active = { phase: 'entering', context: null, pending: new Set(), failure: null,
                commitNotSent: null, finalAuthority: null, finalFailure: null, authority: null, ncscWrite: false, webhookQueued: false,
                assertCurrentAt: null, assertionFailure: null, asserting: false };
            operation.active = active; operation.quota = null; operation.quotaPending = false; operation.denial = null;
            try {
                inv.now();
                const result = await database.withTenantTransaction(tenantId, async tx => {
                    await capture(inv); await externalEpoch(inv);
                    active.context = await businessContext(inv, tx, routing);
                    // Take the final lock mode directly; no SHARE-to-UPDATE
                    // upgrade. Exact retained membership lineage gates all DATA
                    // work, including quota providers and audit construction.
                    const authority = await loadAuthority(inv, operation, active.context);
                    active.authority = authority;
                    const at = inv.now();
                    currentInstance(inv, active.context.instance, at); currentGate(inv, active.context.gate, at);
                    currentBinding(inv, active.context.binding, routing.scope, at);
                    currentAdmission(inv, active.context.admissions, routing.scope, active.context.binding, at);
                    currentMember(inv, authority, active.context.binding, at);
                    currentImprovement(inv, operation, authority, at);
                    currentContact(inv, operation, authority, at);
                    currentProfile(inv, operation, authority, at);
                    currentTools(inv, operation, authority, at, active.context.gate);
                    currentObligation(inv, operation, authority, at);
                    currentHealth(inv, operation, authority, at);
                    currentApiKeys(inv, operation, authority, at);
                    currentReport(inv, operation, authority, active.context.gate, at);
                    currentPaidAccess(inv, operation, authority, at);
                    // #1103: refuse before the callback can store a file; finalCheck repeats it.
                    if (operation.name === EVIDENCE_UPLOAD && !paidEvidenceUploads(inv, authority, routing.scope, resolvedAt, at)) inv.deny();
                    active.phase = 'work';
                    const client = Object.freeze({
                        query(sql, params) {
                            if (operation.active !== active || inv.owner !== operation || operation.finished || active.phase !== 'work') return Promise.reject(mapped(privateError(false), name));
                            if (active.failure) return Promise.reject(active.failure);
                            // Portfolio consumers receive retained-read ports only.
                            // The separately paired audit sink owns its fixed INSERT.
                            if (routing.portfolio && (typeof sql !== 'string' || !/^\s*SELECT\b/i.test(sql) || sql.includes(';'))) {
                                active.failure = mapped(privateError(false), name);
                                return Promise.reject(active.failure);
                            }
                            const pending = inv.query(tx, sql, params)
                                .catch(error => { if (!active.failure) active.failure = error; throw error; })
                                .finally(() => active.pending.delete(pending));
                            active.pending.add(pending);
                            pending.catch(() => {});
                            return pending;
                        }
                    });
                    let value, failure;
                    try {
                        if (report) value = await work(client, operation.reviewScope);
                        // Health confirmations bind their review to this session, selection generation, binding and organisation.
                        else if (health) value = await work(client, hash({ purpose: 'health-proof-binding-v1', session: inv.capture.sessionSha256,
                            generation: inv.expectedGeneration, bindingId: active.context.binding.bindingId, scope: routing.scope,
                            subject: subjectOf(inv.capture.identityPayload) }));
                        else value = paid ? await work(client, authority) : await work(client);
                    } catch (error) { failure = error; }
                    // A callback cannot return a client while its continuation is still pending.
                    active.phase = 'finalizing';
                    if (active.pending.size) {
                        await Promise.allSettled([...active.pending]);
                        if (!failure) failure = privateError(false);
                    }
                    if (failure || active.failure) throw failure || active.failure;
                    // A receipt-backed NCSC write keeps its audit event inside the receipt, so it never
                    // reaches writeAudit: queue its webhook events here, once, in the same transaction.
                    // A receipt replay creates no event, so it queues nothing (#1419).
                    if (name === 'ncsc.execute' && active.ncscWrite && !active.webhookQueued) {
                        active.webhookQueued = true;
                        await queueWebhookEvents(inv, active.context, authority, webhookChange(name, 'assessment.write'), inv.now());
                    }
                    // Source-derived command/owner predicates join every final
                    // clock sample, including after awaited timeout preparation
                    // immediately before COMMIT and after transaction settlement.
                    active.assertCurrentAt = assertCurrentAt || null;
                    await finalCheck(inv, operation, active.context, resolvedAt);
                    inv.now(); return value;
                });
                inv.now();
                if (people || paid || report || supplierReview || obligation || health || apiKey || RISKS.includes(name)) disclosureEvidence = active.finalAuthority;
                if (routing.portfolio) routing.readContext = context;
                return result;
            } catch (error) {
                // A later invocation failure outranks this attempt's final
                // authority latch, but never erases real control uncertainty.
                const finalUnavailable = active.finalAuthority && inv.failure;
                const denial = finalUnavailable ? null : operation.denial;
                if (active.commitNotSent && error instanceof PostgresDatabaseError && error.code === 'postgres_commit_failed') {
                    throw mapped(finalUnavailable || active.commitNotSent, name, denial);
                }
                throw mapped(error instanceof PostgresDatabaseError ? error : finalUnavailable || error, name, denial);
            }
            finally {
                active.phase = 'settled';
                active.finalAuthority = null; active.finalFailure = null;
                active.assertCurrentAt = null; active.assertionFailure = null;
                if (operation.active === active) operation.active = null;
            }
        }
    });
    function resolveSubmissionQuota(selectionInput) {
        try {
            available();
            const active = operation.active;
            if (!active || active.phase !== 'work' || name !== 'ncsc.execute' || operation.quota || operation.quotaPending) throw privateError(false);
            inv.now();
            const selection = inv.inspect(() => freeze(fields(copy(selectionInput, MAX_SMALL), QUOTA_SELECTION)));
            if (selection.tenantId !== routing.scope.tenantId || selection.organisationId !== routing.scope.organisationId ||
                selection.actorSubjectKey !== subjectOf(inv.capture.identityPayload)) inv.deny();
            operation.quotaPending = true;
            function failed(error) {
                // No-policy is a concrete pre-write refusal. Other provider
                // failures disclose no details and remain unavailable.
                inv.now();
                if (!isProxy(error) && error instanceof Error && error.message === 'ncsc_submission_policy_unavailable' &&
                    Object.getOwnPropertyDescriptor(error, 'code')?.value === 'ncsc_submission_unavailable')
                    throw new NcscAssessmentError('ncsc_submission_unavailable', 409);
                inv.unavailable();
            }
            function complete(result) {
                available();
                if (operation.active !== active || active.phase !== 'work' || !operation.quotaPending) throw privateError(false);
                inv.now();
                const policy = inv.inspect(() => freeze(fields(copy(result, MAX_SMALL), QUOTA_POLICY)));
                const at = inv.now(), context = active.context;
                currentInstance(inv, context.instance, at); currentGate(inv, context.gate, at);
                currentBinding(inv, context.binding, routing.scope, at);
                currentAdmission(inv, context.admissions, routing.scope, context.binding, at);
                operation.quotaPending = false; operation.quota = { selection, policy }; return policy;
            }
            let result;
            try { result = inv.options.resolveSubmissionQuota(selection); } catch (error) { return failed(error); }
            if (!isPromise(result)) return complete(result);
            // Bound the external read independently of SQL timeouts. Register
            // pending work so a caller cannot commit without awaiting it.
            const maximumMs = Math.min(10000, inv.remainingMs(inv.now()));
            const observed = new Promise((resolve, reject) => {
                let settled = false;
                const settle = (work) => {
                    if (settled) return;
                    settled = true; clearTimeout(timer);
                    try { resolve(work()); } catch (error) { reject(mapped(error, name, operation.denial)); }
                };
                const timer = setTimeout(() => settle(() => inv.unavailable()), maximumMs);
                Promise.prototype.then.call(result, value => settle(() => complete(value)), error => settle(() => failed(error)));
            });
            const pending = observed.catch(error => { if (!active.failure) active.failure = error; throw error; })
                .finally(() => active.pending.delete(pending));
            active.pending.add(pending); pending.catch(() => {}); return pending;
        } catch (error) { throw mapped(error, name, operation.denial); }
    }
    function finish() {
        if (inv.owner !== operation || operation.finished || operation.active) throw mapped(privateError(false), name);
        operation.finished = true; operation.quota = null; inv.owner = null;
    }
    function assertDisclosure(advertisesReviewWrite = false) {
        try {
            if (!disclosureEvidence) throw privateError(false);
            currentAuthorityAt(inv, operation, disclosureEvidence, inv.now());
            if (supplierReview && advertisesReviewWrite && !operation.supplierReviewCanWrite) inv.deny();
        } catch (error) { throw mapped(error, name, operation.denial); }
    }
    return Object.freeze({ database: guardedDatabase, audit, clock, resolveSubmissionQuota, finish,
        ...(people ? { assertPeopleDisclosure: assertDisclosure } : {}),
        ...(supplierReview ? { assertReviewDisclosure: assertDisclosure } : {}),
        ...(RISKS.includes(name) ? { assertRiskDisclosure: assertDisclosure } : {}),
        ...(obligation && !RISKS.includes(name) ? { assertObligationDisclosure: assertDisclosure } : {}),
        ...(health ? { assertHealthDisclosure: assertDisclosure } : {}),
        ...(apiKey ? WEBHOOK_OPERATIONS.includes(name) ? { assertWebhookDisclosure: assertDisclosure } : { assertApiKeyDisclosure: assertDisclosure } : {}),
        ...(supplierReview && name.endsWith('.read') ? { reviewWritable: () => operation.supplierReviewCanWrite === true } : {}),
        ...(paid ? { assertPaidDisclosure: assertDisclosure } : {}), ...(report ? { assertReportDisclosure: assertDisclosure } : {}) });
}

function hostBaseFacts(inv, context, input) {
    const snapshot = inv.charge(input);
    return inv.inspect(() => {
        const at = inv.now(), target = context.scope;
        const organisation = resolveOrganisation(inv.charge(snapshot.tenantAggregate), target);
        const state = normaliseMembershipState(inv.charge(snapshot.membershipState));
        if (state.tenantId !== target.tenantId || state.organisationId !== target.organisationId || state.updatedAt > at) throw privateError(false);
        // Validate the entire grant/flag input, including absence and future
        // products. A domain exception is never a base-refusal witness here.
        const retained = inv.charge({ state: snapshot.entitlementState, aggregate: snapshot.tenantAggregate,
            scope: target, flags: snapshot.flags });
        resolveEntitlements(retained.state, retained.aggregate, retained.scope, at, retained.flags);
        const grants = normaliseEntitlementState(inv.charge(snapshot.entitlementState), inv.charge(snapshot.tenantAggregate)).grants;
        if (snapshot.tenantAggregate.tenant.recordStatus !== 'active' || organisation.recordStatus !== 'active') inv.deny();
        const member = state.memberships.find(row => row.subjectKey === context.binding.subjectKey && row.status === 'active' &&
            row.validFrom <= at);
        if (!member) inv.deny();
        for (const key of ['membershipId', 'invitationId', 'grantEvidenceId', 'validFrom', 'validUntil']) {
            if (member[key] !== context.binding[key]) inv.deny();
        }
        return { snapshot, state, member, grants };
    });
}

function prepareHostFacts(inv, context, input, resource, writeAuthority = null, currentUserProfile = null, organisationDisplayName = null) {
    const value = inv.inspect(() => fields(inv.charge(input), SNAPSHOT_FIELDS));
    // This fixed DATA method supplies no summary rows. Its source-owned null
    // cannot become a new unbounded display/history input to this guard.
    if (value.summary !== null) inv.unavailable();
    const base = hostBaseFacts(inv, context, value);
    const snapshot = freeze({ ...base.snapshot, currentUserProfile, ...(organisationDisplayName === null ? {} : { organisationDisplayName }) });
    const advisors = {}, normal = {}, at = inv.now();
    let ncscNormalWrite = false, ncscWriteAdvisors = [];
    inv.inspect(() => {
        fields(snapshot.advisorAssignments, Object.keys(snapshot.advisorAssignments));
        if (Object.keys(snapshot.advisorAssignments).some(key => !registry.modules.some(item => item.key === key))) throw privateError(false);
        for (const item of registry.modules) {
            const raw = snapshot.advisorAssignments[item.key] ?? null;
            const assignment = raw === null ? null : normaliseAdvisorAssignment(inv.charge(raw));
            if (assignment && (assignment.tenantId !== context.scope.tenantId || assignment.organisationId !== context.scope.organisationId)) throw privateError(false);
            advisors[item.key] = assignment;
            // A normal-role permission is retained only from the real resolver.
            // Null deliberately excludes advisor authority from this proof.
            const supplied = inv.charge({ state: base.state, aggregate: snapshot.tenantAggregate,
                selector: { ...context.scope, subjectKey: context.binding.subjectKey, permission: item.permission, module: item.key } });
            try {
                const decision = resolvePortalPermission(supplied.state, supplied.aggregate, supplied.selector, null, at);
                normal[item.key] = ['admin', 'editor', 'viewer'].includes(decision.role);
            } catch (error) {
                if (!(error instanceof PortalPermissionError)) throw error;
                normal[item.key] = false;
            }
        }
        if (inv.options.ncscEnabled === true && resource.moduleKey === 'cyber_security') {
            // The typed admission snapshot selects a READ grant. A distinct
            // WRITE grant is valid and must come from the same locked canonical
            // source, never from the read assignment's permission list.
            const authority = fields(inv.charge(writeAuthority),
                ['tenantAggregate', 'membershipState', 'entitlementState', 'flags', 'advisorAssignments', 'usage']);
            for (const key of ['tenantAggregate', 'membershipState', 'entitlementState', 'flags']) {
                if (!equal(authority[key], snapshot[key])) throw privateError(false);
            }
            if (!Array.isArray(authority.advisorAssignments)) throw privateError(false);
            const assignments = authority.advisorAssignments.map(row => normaliseAdvisorAssignment(row));
            if (new Set(assignments.map(row => row.assignmentId)).size !== assignments.length) throw privateError(false);
            for (const row of assignments) {
                if (row.tenantId !== context.scope.tenantId || row.organisationId !== context.scope.organisationId ||
                    !base.state.memberships.some(member => member.membershipId === row.membershipId && member.subjectKey === row.subjectKey)) throw privateError(false);
            }
            for (const row of Object.values(advisors)) {
                if (row !== null && !assignments.some(candidate => equal(candidate, row))) throw privateError(false);
            }
            // Retain future candidates too: later clock samples must observe
            // both activation and ambiguity without new I/O or policy calls.
            ncscWriteAdvisors = assignments.filter(row => row.subjectKey === base.member.subjectKey &&
                row.membershipId === base.member.membershipId && row.modules.includes('cyber_security') &&
                row.permissions.includes('assessment.write'));
            try {
                const decision = resolvePortalPermission(base.state, snapshot.tenantAggregate,
                    { ...context.scope, subjectKey: context.binding.subjectKey, permission: 'assessment.write', module: 'cyber_security' }, null, at);
                ncscNormalWrite = ['admin', 'editor', 'viewer'].includes(decision.role);
            } catch (error) { if (!(error instanceof PortalPermissionError)) throw error; }
        }
    });
    return freeze({ capture: inv.capture, instance: context.instance.record, gate: context.gate, binding: context.binding,
        admission: context.admissions.current.payload, scope: context.scope, member: base.member,
        membershipUpdatedAt: base.state.updatedAt, grants: base.grants, flags: snapshot.flags,
        advisors, normal, resource, snapshot, jobTitle: currentUserProfile?.jobTitle ?? null,
        ncscEnabled: inv.options.ncscEnabled === true, ncscNormalWrite, ncscWriteAdvisors,
        paidFrameworksEnabled: inv.options.paidFrameworksEnabled === true,
        improvementEnabled: inv.options.improvementEnabled === true,
        moreToolsPagesEnabled: inv.options.moreToolsPagesEnabled === true,
        aiGovernanceEnabled: inv.options.aiGovernanceEnabled === true, itOptimisationEnabled: inv.options.itOptimisationEnabled === true });
}

function hostProjectionAt(frame, at, configured = true) {
    const projected = baseHostProjectionAt(frame, at, configured);
    if (!frame.frameworkDecisions || !Array.isArray(projected.vector?.paidFrameworks)) return projected;
    const product = currentProductGrant(frame.grants, at);
    if (product?.grantId !== frame.frameworkDecisions.productGrantId) return projected;
    const paidFrameworks = tuples.filter(tuple => {
        const decision = frame.frameworkDecisions.rows.find(row => sameTuple(tuple, row));
        return decision ? decision.granted && frame.flags.frameworks.some(row => sameTuple(tuple, row))
            : projected.vector.paidFrameworks.some(row => sameTuple(tuple, row));
    });
    return { ...projected, vector: { ...projected.vector, paidFrameworks: withHealth(paidFrameworks) } };
}

function baseHostProjectionAt(frame, at, configured = true) {
    const live = grant => grant.status === 'active' && grant.validFrom <= at && at < grant.validUntil;
    const product = currentProductGrant(frame.grants, at);
    const service = code => code !== 'managed_it_core' && frame.grants.some(grant => grant.code === code && live(grant));
    const fractional = service('fractional_advisory') && frame.flags.enabled['service:fractional_advisory'] === true;
    const ncscReady = configured && frame.ncscEnabled && Boolean(product && listsEnabledNcscProfile(product.frameworks.filter(ref =>
        frame.flags.frameworks.some(flag => flag.moduleId === ref.moduleId && flag.profileId === ref.profileId && flag.version === ref.version))));
    const improvementReady = configured && frame.improvementEnabled;
    let presentationMode = null;
    const modules = registry.modules.map(item => {
        // Mirrors entitlementDomain's free tools: a plan that does not list Evidence or Board
        // Reports gets it while the module it reads from is ordered and switched on; the AI use
        // check and IT review are free on every plan that does not list them while Overview is on.
        const source = { evidence: 'improvement_plan', board_reports: 'cyber_security', ai_governance: 'overview', it_optimisation: 'overview' }[item.key];
        const check = ['ai_governance', 'it_optimisation'].includes(item.key);
        const free = Boolean(product && source && (check || ['dashboard_score', 'dashboard_govern'].includes(product.code)) &&
            !product.modules.includes(item.key) && product.modules.includes(source) && frame.flags.enabled[source] === true);
        const entitled = Boolean(product && (product.modules.includes(item.key) || free));
        const profile = free || !['ai_governance', 'cyber_security', 'it_optimisation'].includes(item.key) || Boolean(product &&
            product.frameworks.some(reference => reference.moduleId === item.key && frame.flags.frameworks.some(flag =>
                flag.moduleId === reference.moduleId && flag.profileId === reference.profileId && flag.version === reference.version)));
        const eligible = entitled && frame.flags.enabled.dashboard === true && (frame.flags.enabled[item.key] === true || free) && profile;
        const assignment = frame.advisors[item.key], member = frame.member;
        const advisor = member.roles.includes('fractional_advisor') && fractional && assignment !== null &&
            assignment.status === 'active' && assignment.tenantId === frame.scope.tenantId && assignment.organisationId === frame.scope.organisationId &&
            assignment.subjectKey === member.subjectKey && assignment.membershipId === member.membershipId && assignment.updatedAt <= at &&
            assignment.validFrom >= member.validFrom && assignment.validUntil <= member.validUntil &&
            assignment.validFrom <= at && at < assignment.validUntil && assignment.modules.includes(item.key) && assignment.permissions.includes(item.permission);
        const permitted = frame.normal[item.key] || advisor;
        if (item.key === 'cyber_security' && ncscReady && eligible && permitted && frame.resource.moduleKey === item.key) {
            const writeAdvisors = member.roles.includes('fractional_advisor') && fractional
                ? frame.ncscWriteAdvisors.filter(row => row.status === 'active' && row.updatedAt <= at &&
                    row.validFrom >= member.validFrom && row.validUntil <= member.validUntil &&
                    row.validFrom <= at && at < row.validUntil) : [];
            presentationMode = frame.ncscNormalWrite || writeAdvisors.length === 1 ? 'editable' : 'read-only';
        }
        return { key: item.key, entitled, eligible, permitted, state: !eligible ? 'disabled' :
            ['overview', 'services'].includes(item.key) || item.key === 'cyber_security' && ncscReady ||
                item.key === 'improvement_plan' && improvementReady ||
                // #1084: the Evidence and Board Reports pages read the plan and the NCSC check.
                item.key === 'evidence' && improvementReady && frame.moreToolsPagesEnabled === true ||
                item.key === 'board_reports' && ncscReady && frame.moreToolsPagesEnabled === true ||
                item.key === 'ai_governance' && configured && frame.aiGovernanceEnabled === true ||
                item.key === 'it_optimisation' && configured && frame.itOptimisationEnabled === true ? 'ready' : 'planned' };
    });
    const readable = item => item.eligible && item.permitted;
    const succeeded = Boolean(product && frame.flags.enabled.dashboard === true && (frame.resource.moduleKey === null
        ? modules.some(readable) : modules.some(item => item.key === frame.resource.moduleKey && readable(item))));
    if (!succeeded) return { outcome: 'denied', vector: null };
    const assets = !frame.resource.requiresGeneration;
    const selected = frame.resource.moduleKey;
    const included = assets ? [] : modules.filter(item => item.entitled && item.permitted && (selected === null || item.key === selected))
        .map(item => ({ key: item.key, state: item.state }));
    // #1237: the signed-in tools follow Overview on every plan. Their routes
    // accept normal cyber assessment readers, with no advisor assignment.
    if (configured && !assets && selected === null && frame.capture.kind === 'customer' &&
        frame.normal.cyber_security && modules.some(item => item.key === 'overview' && readable(item))) {
        included.push(...READINESS_MODULES.map(key => ({ key, state: 'ready' })));
    }
    // Paid workflows (#1263, #1056) follow the same plan rule; each has its own organisation switch.
    if (configured && !assets && selected === null && frame.capture.kind === 'customer' &&
        frame.frameworkDecisions?.productGrantId === product.grantId && frame.flags.enabled.cyber_security === true &&
        modules.some(item => item.key === 'cyber_security' && item.entitled && item.permitted) && tuples.every(tuple => {
            if (!frame.flags.frameworks.some(row => sameTuple(row, tuple))) return false;
            const decision = frame.frameworkDecisions.rows.find(row => sameTuple(row, tuple));
            return decision ? decision.granted : product.frameworks.some(row => sameTuple(row, tuple));
        })) {
        included.push(...PAID_WORKFLOW_MODULES.filter(key => frame.flags.enabled[key] !== false).map(key => ({ key, state: 'ready' })));
    }
    const showServices = !assets && (selected === null || selected === 'services') && modules.some(item => item.key === 'services' && readable(item));
    const services = showServices ? registry.services.map(item => {
        const entitled = service(item.key), enabled = entitled && frame.flags.enabled['service:' + item.key] === true;
        return { key: item.key, state: !entitled ? 'not_included' : !enabled ? 'disabled' : 'setup_required', operational: false };
    }) : [];
    // Display only. Re-evaluate the exact current grant and activation at each
    // authority witness, including when the product changes during the read.
    const paidFrameworks = presentationMode !== null && frame.paidFrameworksEnabled
        ? withHealth(tuples.filter(ref => product.frameworks.some(row => sameTuple(ref, row)) &&
            frame.flags.frameworks.some(row => sameTuple(ref, row)))) : null;
    return { outcome: 'succeeded', vector: { subscription: !assets && selected === null
        ? product.code === 'dashboard_govern' ? 'Govern' : 'Score' : null,
        jobTitle: !assets && selected === null ? frame.jobTitle : null, modules: included, services, presentationMode, paidFrameworks } };
}
// Project privacy workflow opt-outs after staff framework decisions have been folded into the current plan.
function workflowHostProjectionAt(frame, at, configured = true) {
    const result = hostProjectionAt(frame, at, configured);
    const vector = result.vector;
    if (!configured || frame.capture.kind !== 'customer' || !frame.ncscNormalWrite ||
        vector?.presentationMode !== 'editable' || !Array.isArray(vector.paidFrameworks) ||
        !tuples.every(pin => vector.paidFrameworks.some(row => sameTuple(pin, row)))) return result;
    const features = AU_PRIVACY_FEATURES.filter(key => frame.flags.enabled[key] !== false);
    const nzDrill = frame.flags.enabled.nz_privacy_breach_drill !== false;
    if (!features.length && !nzDrill) return result;
    return { ...result, vector: { ...vector, ...(features.length ? { auPrivacyWorkflows: features } : {}),
        ...(nzDrill ? { nzPrivacyBreachDrill: true } : {}) } };
}
function sameHostVector(left, right) {
    if (left === null || right === null) return left === right;
    return left.nzPrivacyBreachDrill === right.nzPrivacyBreachDrill && left.subscription === right.subscription && left.jobTitle === right.jobTitle &&
        (left.paidFrameworks === right.paidFrameworks || left.paidFrameworks !== null && right.paidFrameworks !== null &&
            left.paidFrameworks.length === right.paidFrameworks.length &&
            left.paidFrameworks.every((ref, i) => registry.sameFramework(ref, right.paidFrameworks[i]))) &&
        (left.auPrivacyWorkflows || []).join(',') === (right.auPrivacyWorkflows || []).join(',') &&
        left.presentationMode === right.presentationMode && left.modules.length === right.modules.length &&
        left.modules.every((item, i) => item.key === right.modules[i].key && item.state === right.modules[i].state) &&
        left.services.length === right.services.length && left.services.every((item, i) =>
            item.key === right.services[i].key && item.state === right.services[i].state && item.operational === right.services[i].operational);
}
function bufferedHostVector(resource, buffered) {
    if (buffered.outcome === 'denied') return null;
    if (!resource.requiresGeneration) return { subscription: null, jobTitle: null, modules: [], services: [], presentationMode: null, paidFrameworks: null };
    const body = buffered.response.body;
    return { paidFrameworks: body.paidFrameworks ?? null, subscription: resource.moduleKey === null ? body.subscription : null,
        nzPrivacyBreachDrill: body.nzPrivacyBreachDrill, auPrivacyWorkflows: body.auPrivacyWorkflows,
        jobTitle: resource.moduleKey === null ? body.currentUser?.jobTitle ?? null : null, presentationMode: body.presentationMode ?? null,
        modules: (resource.moduleKey === null ? body.modules : [body.module]).map(item => ({ key: item.key, state: item.state })),
        services: body.services.map(item => ({ key: item.key, state: item.state, operational: item.operational })) };
}
function hostBaseAt(inv, frame, at) {
    const c = frame.capture, g = frame.gate, b = frame.binding, a = frame.admission, m = frame.member;
    if (at < c.issuedAt || at < frame.instance.changedAt || at < g.updatedAt || at >= g.expiresAt ||
        at < b.updatedAt || at < b.validFrom || at < a.occurredAt ||
        at < a.validFrom || at < frame.membershipUpdatedAt || at < m.validFrom) inv.deny();
}
function hostAuthorityAt(inv, operation, frame, at) {
    // Every identity/shape/hash agreement was proved before sealing. Later
    // samples use only these bounded facts: no codec, policy call, I/O or hash.
    hostBaseAt(inv, frame, at);
    const current = workflowHostProjectionAt(frame, at);
    if (current.outcome !== frame.originalOutcome) {
        if (frame.recovery && frame.originalOutcome === 'succeeded' && current.outcome === 'denied') inv.deny();
        throw privateError(false);
    }
    if (current.outcome === 'succeeded' && !sameHostVector(current.vector, frame.vector)) throw privateError(false);
}

function hostAuditProjection(envelope) {
    const event = envelope.event;
    return { event_id: event.eventId, session_sha256: envelope.sessionSha256, instance_id: envelope.instanceId,
        authority_id: envelope.authorityId, request_id: event.requestId, tenant_id: event.scope.tenantId,
        organisation_id: event.scope.organisationId, scope_json: event.scope, occurred_at: event.occurredAt,
        event_type: event.eventType, event_sha256: hash(envelope), operation_id: null, payload: event };
}
function hostEvent(inv, context, resource, outcome) {
    const eventId = inv.inspect(() => uuid(inv.options.newId())), occurredAt = inv.now();
    return inv.inspect(() => normaliseRuntimeReadAudit(inv.charge({ sessionSha256: inv.capture.sessionSha256,
        instanceId: inv.options.instanceId, authorityId: context.binding.authorityRef.authorityId,
        event: { schemaVersion: 1, eventType: 'dashboard.runtime', eventId, requestId: inv.capture.requestId,
            occurredAt, actorSubjectKey: subjectOf(inv.capture.identityPayload), scope: context.scope,
            action: resource.action, outcome, resourceKey: resource.resourceKey, operationId: null } })));
}
async function hostAudit(inv, operation, recovery) {
    const active = operation.active, context = active.context, envelope = operation.event;
    const current = () => {
        if (inv.owner !== operation || operation.finished || operation.active !== active || active.phase !== 'work') throw privateError(false);
        const at = inv.now();
        currentInstance(inv, context.instance, at); currentGate(inv, context.gate, at);
        currentBinding(inv, context.binding, context.scope, at);
        currentAdmission(inv, context.admissions, context.scope, context.binding, at);
        if (envelope.sessionSha256 !== inv.capture.sessionSha256 || envelope.instanceId !== inv.options.instanceId ||
            envelope.authorityId !== context.binding.authorityRef.authorityId || envelope.event.requestId !== inv.capture.requestId ||
            envelope.event.actorSubjectKey !== subjectOf(inv.capture.identityPayload) || !equal(envelope.event.scope, context.scope) ||
            envelope.event.occurredAt > at) inv.unavailable();
    };
    current();
    const expected = inv.inspect(() => hostAuditProjection(envelope));
    const found = rows(inv, await inv.query(context.tx,
        `SELECT ${AUDIT_COLUMNS.join(', ')} FROM nofries.dashboard_runtime_audit WHERE event_id = $1`, [envelope.event.eventId]));
    current();
    if (found) {
        const row = readAuditRow(inv, found);
        const retained = inv.inspect(() => normaliseRuntimeReadAudit(inv.charge({ sessionSha256: row.session_sha256,
            instanceId: row.instance_id, authorityId: row.authority_id, event: row.payload })));
        if (!equal(inv.inspect(() => hostAuditProjection(retained)), row) || !equal(retained, envelope) || !equal(row, expected)) inv.unavailable();
        current(); return;
    }
    if (recovery) throw new DashboardPersistenceError('outcome_ambiguous', 503);
    const measured = rows(inv, await inv.query(context.tx, 'SELECT octet_length($1::jsonb::text) AS payload_bytes', [JSON.stringify(envelope.event)]));
    inv.inspect(() => {
        fields(measured, ['payload_bytes']);
        if (!Number.isSafeInteger(measured.payload_bytes) || measured.payload_bytes <= 0 || measured.payload_bytes > MAX_SMALL) throw new Error();
    });
    current();
    const parameters = AUDIT_COLUMNS.map(key => ['payload', 'scope_json'].includes(key) ? JSON.stringify(expected[key]) : expected[key]);
    await inv.query(context.tx, `INSERT INTO nofries.dashboard_runtime_audit (${AUDIT_COLUMNS.join(', ')}) VALUES (${AUDIT_COLUMNS.map((_, i) => '$' + (i + 1)).join(', ')})`, parameters);
    current();
}

async function refreshHostContext(inv, context) {
    await capture(inv); await externalEpoch(inv);
    const instance = await loadInstance(inv, context.tx), gate = await loadGate(inv, context.tx);
    const binding = await loadBinding(inv, context.tx, context.gate.selectedBindingId);
    if (!equal(instance, context.instance) || !equal(gate, context.gate) || !equal(binding, context.binding)) inv.deny();
    const admissions = await loadAdmissions(inv, context.tx, binding, context.scope);
    if (!equal(admissions, context.admissions)) inv.deny();
    const at = inv.now();
    currentInstance(inv, instance, at); currentGate(inv, gate, at);
    currentBinding(inv, binding, context.scope, at); currentAdmission(inv, admissions, context.scope, binding, at);
    return { ...context, instance, gate, binding, admissions };
}

async function bufferedHost(inv, operation, facts) {
    const active = operation.active, identity = Object.freeze({ authenticated: true, subjectKey: facts.binding.subjectKey });
    const current = () => {
        if (inv.owner !== operation || operation.finished || operation.active !== active || active.phase !== 'work') throw privateError(false);
        const at = inv.now(); hostBaseAt(inv, facts, at); return at;
    };
    let evaluatedAt;
    const service = createDashboardBufferedService({
        authenticate(request) {
            current(); if (request !== inv.request) inv.deny(); return identity;
        },
        resolveScope(request, principal) {
            current(); if (request !== inv.request || !equal(principal, identity)) inv.deny(); return facts.scope;
        },
        loadSnapshot(target, principal) {
            current(); if (!equal(target, facts.scope) || !equal(principal, identity)) inv.deny();
            // Charge the complete supplied typed-service envelope at this real
            // boundary; its unchanged internal normalizers need no hooks.
            return inv.charge(facts.snapshot);
        },
        clock() { evaluatedAt = current(); return evaluatedAt; }
    });
    let buffered = await service.handleResource(inv.request, operation.resource.route);
    // No clock or retained-input normalization between the genuine decision and
    // sealing. The next sampler observes the already checked final facts.
    if (typeof evaluatedAt !== 'string') throw privateError(false);
    // First prove the unchanged typed admission projection against independent facts.
    const original = bufferedHostVector(operation.resource, buffered), baseline = hostProjectionAt(facts, evaluatedAt, false);
    if (baseline.outcome !== buffered.outcome || !sameHostVector(baseline.vector, original)) throw privateError(false);
    const projected = workflowHostProjectionAt(facts, evaluatedAt);
    if (buffered.outcome === 'succeeded' && operation.resource.requiresGeneration && (facts.capture.kind === 'customer' || facts.ncscEnabled || facts.improvementEnabled || facts.aiGovernanceEnabled || facts.itOptimisationEnabled)) {
        const body = copy(buffered.response.body, MAX_ENVELOPE);
        const modules = operation.resource.moduleKey === null ? body.modules : [body.module];
        for (const item of modules) {
            const expected = projected.vector.modules.find(row => row.key === item.key);
            if (['cyber_security', 'improvement_plan', 'evidence', 'board_reports', 'ai_governance', 'it_optimisation'].includes(item.key) && expected.state === 'ready') item.state = 'ready';
        }
        if (operation.resource.moduleKey === null) {
            body.modules.push(...projected.vector.modules.filter(item => READINESS_MODULES.includes(item.key) || PAID_WORKFLOW_MODULES.includes(item.key)));
        }
        if (projected.vector.presentationMode !== null) {
            if (projected.vector.nzPrivacyBreachDrill) body.nzPrivacyBreachDrill = true;
            if (projected.vector.paidFrameworks !== null) body.paidFrameworks = projected.vector.paidFrameworks;
            if (projected.vector.auPrivacyWorkflows) body.auPrivacyWorkflows = projected.vector.auPrivacyWorkflows;
            body.metadata = createNcscQuestionnaireMetadata();
            body.presentationMode = projected.vector.presentationMode;
            // Scoring v2 (#399): display metadata for retained 2026-11-28.1
            // assessments, only while the flag is on. Flag off, the body is unchanged.
            if (ncscProfileV2Enabled()) body.profileMetadata = [createNcscQuestionnaireMetadataV2()];
        }
        buffered = freeze({ ...buffered, response: { ...buffered.response, body } });
    }
    const vector = freeze(bufferedHostVector(operation.resource, buffered));
    if (projected.outcome !== buffered.outcome || !sameHostVector(projected.vector, vector)) throw privateError(false);
    return { buffered, vector };
}

async function hostOperation(inv, routing, resource) {
    const operation = { name: 'host.resource', resource, active: null, finished: false, denial: null, event: null };
    inv.owner = operation;
    const database = checkedDatabase(inv);
    function retire() {
        if (operation.active) {
            operation.active.finalAuthority = null; operation.active.finalFailure = null;
        }
        operation.active = null; operation.denial = null;
    }
    function hostError(error, active) {
        if (error instanceof PostgresDatabaseError && ['postgres_commit_failed', 'postgres_rollback_failed'].includes(error.code)) {
            if (active.commitNotSent && error.code === 'postgres_commit_failed') {
                return mapped(inv.failure || active.commitNotSent, 'host.resource', inv.failure ? null : operation.denial);
            }
            return error;
        }
        if (error instanceof DashboardPersistenceError && error.code === 'dashboard_outcome_ambiguous') return error;
        const failed = inv.failure || active.failure;
        return mapped(failed || error, 'host.resource', failed && !deniedErrors.has(failed) ? null : operation.denial);
    }
    async function attempt(recovery) {
        const active = { phase: 'entering', context: null, pending: new Set(), failure: null, baseFacts: null,
            commitNotSent: null, finalAuthority: null, finalFailure: null, eventProved: false };
        operation.active = active;
        const guardedDatabase = Object.freeze({
            async withTenantTransaction(tenantId, work) {
                if (tenantId !== routing.scope.tenantId || typeof work !== 'function') inv.deny();
                return database.withTenantTransaction(tenantId, async tx => {
                    await capture(inv); await externalEpoch(inv);
                    active.context = await businessContext(inv, tx, routing);
                    // The exact canonical member is a precondition to DATA's
                    // advisor selection and to every audit or buffered decision.
                    const authority = await loadAuthority(inv, operation, active.context);
                    const base = hostBaseFacts(inv, active.context, authority);
                    active.baseFacts = { capture: inv.capture, instance: active.context.instance.record, gate: active.context.gate,
                        binding: active.context.binding, admission: active.context.admissions.current.payload,
                        membershipUpdatedAt: base.state.updatedAt, member: base.member };
                    hostBaseAt(inv, active.baseFacts, inv.now());
                    active.phase = 'work';
                    if (recovery) { await hostAudit(inv, operation, true); active.eventProved = true; }
                    const client = Object.freeze({
                        query(sql, params) {
                            if (operation.active !== active || inv.owner !== operation || operation.finished || active.phase !== 'work') return Promise.reject(privateError(false));
                            if (active.failure) return Promise.reject(active.failure);
                            const pending = inv.query(tx, sql, params)
                                .catch(error => { if (!active.failure) active.failure = error; throw error; })
                                .finally(() => active.pending.delete(pending));
                            active.pending.add(pending); pending.catch(() => {}); return pending;
                        }
                    });
                    async function dataWork() {
                        let snapshot, failure;
                        try { snapshot = await work(client); } catch (error) { failure = error; }
                        if (active.pending.size) {
                            await Promise.allSettled([...active.pending]);
                            if (!failure) failure = privateError(false);
                        }
                        if (failure || active.failure) throw failure || active.failure;
                        return snapshot;
                    }
                    async function presentationFacts() {
                        const snapshot = await dataWork();
                        const writeAuthority = inv.options.ncscEnabled === true && resource.moduleKey === 'cyber_security'
                            ? await loadAuthority(inv, operation, active.context) : null;
                        let profile = null;
                        if (resource.route === 'bootstrap') {
                            const binding = active.context.binding;
                            hostBaseAt(inv, active.baseFacts, inv.now());
                            profile = await readDashboardUserProfile({ async query(sql, params) {
                                const row = rows(inv, await inv.query(tx, sql, params));
                                return { rows: row === null ? [] : [inv.charge(row)] };
                            } }, { scope: active.context.scope, subjectKey: binding.subjectKey,
                                bindingId: binding.bindingId, authorityId: binding.authorityRef.authorityId,
                                ...Object.fromEntries(['membershipId', 'invitationId', 'grantEvidenceId', 'validFrom', 'validUntil']
                                    .map(key => [key, binding[key]])) }, inv.now());
                        }
                        // #922: the organisation name as the customer corrected it in Settings.
                        // Display only; the tenant record keeps the sign-up name.
                        let organisationName = null;
                        if (resource.requiresGeneration && inv.options.organisationProfileEnabled === true) {
                            hostBaseAt(inv, active.baseFacts, inv.now());
                            organisationName = (await readProfileNames({ async query(sql, params) {
                                const row = rows(inv, await inv.query(tx, sql, params));
                                return { rows: row === null ? [] : [inv.charge(row)] };
                            } }, active.context.scope)).displayName;
                        }
                        const facts = prepareHostFacts(inv, active.context, snapshot, resource, writeAuthority, profile, organisationName);
                        const paidPicker = inv.options.paidFrameworksEnabled === true && resource.moduleKey === 'cyber_security';
                        const reviewMenu = resource.moduleKey === null && facts.capture.kind === 'customer' &&
                            PAID_WORKFLOW_MODULES.some(key => facts.flags.enabled[key] !== false) &&
                            tuples.every(tuple => facts.flags.frameworks.some(row => sameTuple(row, tuple)));
                        if (!resource.requiresGeneration || !paidPicker && !reviewMenu) return facts;
                        const product = currentProductGrant(facts.grants, inv.now());
                        if (!product) return facts;
                        const decisions = await require('../appLifecycle/paidFrameworkDecisions').latestDecisions(
                            { query: (sql, params) => inv.query(tx, sql, params) }, active.context.scope, product.grantId);
                        return decisions.length || reviewMenu ? freeze({ ...facts, frameworkDecisions: { productGrantId: product.grantId, rows: decisions } }) : facts;
                    }
                    if (!recovery) {
                        const initial = await presentationFacts();
                        const decision = await bufferedHost(inv, operation, initial);
                        if (active.failure) throw active.failure;
                        operation.event = hostEvent(inv, active.context, resource, decision.buffered.outcome);
                        await hostAudit(inv, operation, false);
                    }
                    active.context = await refreshHostContext(inv, active.context);
                    const finalFacts = await presentationFacts();
                    active.baseFacts = finalFacts;
                    const final = await bufferedHost(inv, operation, finalFacts);
                    if (active.pending.size) {
                        active.phase = 'finalizing';
                        await Promise.allSettled([...active.pending]);
                        throw active.failure || privateError(false);
                    }
                    if (active.failure) throw active.failure;
                    const { snapshot: ignoredSnapshot, ...retained } = finalFacts;
                    active.finalAuthority = Object.freeze({ ...retained, originalOutcome: operation.event.event.outcome,
                        recovery, vector: final.vector });
                    active.phase = 'finalizing';
                    inv.now();
                    inv.now();
                    return final.buffered.response;
                });
            }
        });
        const clock = () => {
            if (operation.active !== active || operation.finished || active.phase !== 'work') throw privateError(false);
            const at = inv.now(); hostBaseAt(inv, active.baseFacts, at); return at;
        };
        const repository = createPostgresDashboardRepository({ database: guardedDatabase, clock, authoriseAdministration: () => false });
        try {
            inv.now();
            const response = await repository.readAdmissionSnapshot(routing.scope,
                Object.freeze({ authenticated: true, subjectKey: subjectOf(inv.capture.identityPayload) }), resource.requiresGeneration);
            // Keep the sealed frame through helper release and this last outer
            // disclosure observation. A known COMMIT never enables recovery.
            inv.now(); return response;
        } catch (error) {
            const result = hostError(error, active);
            // An authority denial cannot establish an uncertain commit's audit
            // outcome. Preserve ambiguity until the original event is proved.
            if (recovery && !(result instanceof PostgresDatabaseError) && !active.eventProved) {
                throw new DashboardPersistenceError('outcome_ambiguous', 503);
            }
            throw result;
        } finally { active.phase = 'settled'; }
    }
    try {
        try { return await attempt(false); }
        catch (error) {
            if (!(error instanceof PostgresDatabaseError) || !['postgres_commit_failed', 'postgres_rollback_failed'].includes(error.code)) throw error;
            // A rollback may have failed before any decision/event existed. No
            // invented slot can prove that uncertain transaction's outcome.
            if (!operation.event) throw new DashboardPersistenceError('outcome_ambiguous', 503);
            retire();
            try { return await attempt(true); }
            catch (recoveryError) {
                if (recoveryError instanceof PostgresDatabaseError) throw new DashboardPersistenceError('outcome_ambiguous', 503);
                throw recoveryError;
            }
        }
    } finally { retire(); operation.finished = true; inv.owner = null; }
}

// A portfolio invocation retains the original gate, not a synthetic selection.
// Routing identifiers come only from the subject-restricted directory and never
// turn a directory row into permission. Every read uses the ordinary scoped
// authority evaluator. Final disclosure rechecks all read targets under locks
// held in one transaction, so another target's awaited I/O cannot expose a
// previously revoked client's data.
async function portfolioParent(inv, tx, routing) {
    await capture(inv); await externalEpoch(inv);
    await enter(inv, tx); await firstFences(inv, tx);
    const instance = await loadInstance(inv, tx), gate = await loadGate(inv, tx), at = inv.now();
    currentInstance(inv, instance, at); currentGate(inv, gate, at);
    if (!equal(instance, routing.instance) || !equal(gate, routing.gate)) inv.deny();
    return { instance, gate };
}
async function portfolioTransaction(inv, routing, work, seal, name = 'improvement.list') {
    if (inv.owner) throw mapped(privateError(false), name);
    const operation = { name: 'portfolio.finish', active: { finalAuthority: null, finalFailure: null,
        phase: 'entering', commitNotSent: null }, finished: false, denial: null };
    inv.owner = operation;
    let client, started = false, discard = false;
    try {
        inv.now();
        client = checkedClient(inv, await serverTiming.measure('connect', () => inv.options.pool.connect())); inv.now();
        try { await client.query('BEGIN'); started = true; }
        catch (_) { discard = true; inv.unavailable(); }
        const parent = await portfolioParent(inv, client, routing);
        const result = await work(client, operation, parent);
        const finalParent = await portfolioParent(inv, client, routing);
        operation.active.finalAuthority = Object.freeze({ ...finalParent,
            targets: operation.active.finalAuthority?.targets || [] });
        operation.active.phase = 'finalizing'; inv.now();
        try { await client.query('COMMIT'); started = false; }
        catch (error) {
            if (operation.active.commitNotSent) throw operation.active.commitNotSent;
            throw error instanceof PostgresDatabaseError ? error : new PostgresDatabaseError('postgres_commit_failed');
        }
        inv.now();
        if (seal) seal(operation.active.finalAuthority);
        return result;
    } catch (error) { throw mapped(error, name, operation.denial); }
    finally {
        if (started && client) { try { await client.query('ROLLBACK'); } catch (_) { discard = true; } }
        if (client) { try { client.release(discard); } catch (_) { /* No driver detail crosses the boundary. */ } }
        operation.active.phase = 'settled'; operation.finished = true; inv.owner = null;
    }
}
// Routing identifiers only, from the subject-restricted directory. A row is a
// candidate and never permission; each consumer authorises it separately.
async function directoryPage(inv, tx, identity, page) {
    await inv.query(tx, 'SET LOCAL ROLE nofries_dashboard_subject_reader');
    const result = await inv.query(tx, 'SELECT binding_id, organisation_label, tenant_id, organisation_id, identity_sha256, subject_key ' +
        'FROM nofries.dashboard_identity_bindings WHERE identity_sha256 = $1 AND subject_key = $2 ' +
        'AND ($3::uuid IS NULL OR binding_id > $3::uuid) ORDER BY binding_id LIMIT $4',
    [hash(inv.capture.identityPayload), subjectOf(inv.capture.identityPayload), page.afterBindingId, page.limit + 1]);
    const selected = inv.inspect(() => {
        if (!result || isProxy(result)) throw new Error();
        const descriptor = Object.getOwnPropertyDescriptor(result, 'rows');
        if (!descriptor || !Object.hasOwn(descriptor, 'value') || isProxy(descriptor.value) ||
            !Array.isArray(descriptor.value) || descriptor.value.length > page.limit + 1) throw new Error();
        return copy(descriptor.value, MAX_SMALL * (page.limit + 1));
    });
    let after = page.afterBindingId;
    const admitted = selected.map(raw => inv.inspect(() => {
        const row = fields(raw, ['binding_id', 'organisation_label', 'tenant_id', 'organisation_id', 'identity_sha256', 'subject_key']);
        uuid(row.binding_id);
        const targetScope = freeze(scope({ tenantId: row.tenant_id, organisationId: row.organisation_id }));
        if (row.identity_sha256 !== hash(inv.capture.identityPayload) || row.subject_key !== identity.subjectKey ||
            after !== null && row.binding_id <= after || typeof row.organisation_label !== 'string' ||
            !row.organisation_label || row.organisation_label.length > 200 || /[\u0000-\u001f\u007f]/.test(row.organisation_label)) throw new Error();
        after = row.binding_id;
        inv.charge(row);
        return { bindingId: row.binding_id, organisationLabel: row.organisation_label, scope: targetScope };
    }));
    return admitted;
}
function portfolioBinding(inv, routing, resolvedAt) {
    const database = checkedDatabase(inv), targets = new Map();
    const identity = freeze({ authenticated: true, subjectKey: subjectOf(inv.capture.identityPayload) });
    let closed = false, busy = false, disclosure = null, disclosureFailure = null;
    function available() {
        if (closed || busy || inv.owner) throw mapped(privateError(false), 'improvement.list');
        try { inv.now(); } catch (error) { throw mapped(error, 'improvement.list'); }
    }
    return Object.freeze({ requestId: inv.capture.requestId, identity, resolvedAt,
        async listBindings(input) {
            available();
            let page;
            try {
                page = fields(copy(input, MAX_SMALL), ['afterBindingId', 'limit']);
                if (page.afterBindingId !== null) uuid(page.afterBindingId);
                if (!Number.isSafeInteger(page.limit) || page.limit < 1 || page.limit > 10) throw new Error();
            } catch (_) { throw new ImprovementActionListError('improvement_list_input_invalid', 400); }
            busy = true;
            try {
                return await portfolioTransaction(inv, routing, async tx => {
                    const admitted = await directoryPage(inv, tx, identity, page);
                    for (const target of admitted.slice(0, page.limit)) {
                        const previous = targets.get(target.bindingId);
                        if (previous && (!equal(previous.scope, target.scope) || previous.organisationLabel !== target.organisationLabel)) inv.deny();
                        if (!previous) targets.set(target.bindingId, { ...routing, ...target, portfolio: true, readContext: null });
                    }
                    return freeze({ schemaVersion: 1, bindings: admitted.slice(0, page.limit).map(({ bindingId, organisationLabel }) => ({ bindingId, organisationLabel })),
                        nextAfterBindingId: admitted.length > page.limit ? admitted[page.limit - 1].bindingId : null });
                });
            } finally { busy = false; }
        },
        async bindTarget(bindingId) {
            available();
            const target = targets.get(bindingId);
            if (!target) throw mapped(privateError(true), 'improvement.list');
            return Object.freeze({ requestId: inv.capture.requestId, identity, scope: target.scope, resolvedAt,
                createOperation(name, context) {
                    available();
                    return operationPair(inv, database, target, resolvedAt, name, context);
                } });
        },
        async finish() {
            available(); busy = true;
            try {
                await portfolioTransaction(inv, routing, async (tx, operation, parent) => {
                    const evidence = [];
                    const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
                    // Different consultants have different binding IDs for the
                    // same clients. Lock shared tenant rows in scope order.
                    const ordered = [...targets.values()].filter(value => value.readContext).sort((a, b) =>
                        compare(a.scope.tenantId, b.scope.tenantId) || compare(a.scope.organisationId, b.scope.organisationId) || compare(a.bindingId, b.bindingId));
                    for (const target of ordered) {
                        const child = { name: 'improvement.list', context: target.readContext, quota: null };
                        const context = await businessContext(inv, tx, target);
                        // Final disclosure only reads authority and never upgrades
                        // these locks. SHARE excludes mutations while remaining
                        // compatible with starter-client retries, which hold the
                        // consultant's parent SHARE before locking their client.
                        const authority = await loadAuthority(inv, child, context, true);
                        const frame = { instance: context.instance, gate: context.gate, binding: context.binding,
                            admissions: context.admissions, authority, scope: context.scope, resolvedAt, quota: null };
                        currentAuthorityAt(inv, child, frame, inv.now());
                        evidence.push({ operation: child, evidence: frame });
                        // Time predicates for earlier targets remain live during
                        // every later awaited read, through COMMIT and disclosure.
                        operation.active.finalAuthority = Object.freeze({ ...parent, targets: evidence.slice() });
                    }
                }, evidence => { disclosure = evidence; });
            } finally { busy = false; closed = true; }
        },
        assertDisclosure() {
            if (disclosureFailure) throw disclosureFailure;
            try {
                if (!closed || busy || !disclosure || inv.owner) throw privateError(false);
                const at = inv.now();
                currentAuthorityAt(inv, { name: 'portfolio.finish' }, disclosure, at);
                return at;
            } catch (error) {
                disclosureFailure = mapped(error, 'improvement.list');
                throw disclosureFailure;
            }
        }
    });
}

// Status-only paid portfolio read (docs/design/consultant-paid-framework-status.md).
// The directory names candidates only. Each contributing client needs a
// matching activated starter client scope, the ordinary scoped binding,
// admission and membership checks, and the paid reader's exact tuple decision.
// One transaction holds SHARE authority locks in scope order from the first
// read through a full recheck and COMMIT; the disclosure check repeats every
// time predicate at response time. Selection, records and usage never change.
const STATUS_NAME = 'framework.read';
const statusRef = pin => freeze({ profileId: pin.profileId, profileVersion: pin.version });
async function statusAudit(inv, tx, business, resolvedAt) {
    const occurredAt = inv.now();
    if (occurredAt < resolvedAt) inv.unavailable();
    const event = inv.inspect(() => freeze({ schemaVersion: 1, eventType: 'dashboard.operation', eventId: uuid(inv.options.newId()),
        requestId: inv.capture.requestId, actorSubjectKey: subjectOf(inv.capture.identityPayload),
        tenantId: business.scope.tenantId, organisationId: business.scope.organisationId,
        action: 'adviser.client_status.read', module: 'cyber_security', result: 'succeeded', occurredAt }));
    const projected = inv.inspect(() => auditProjection(inv, business, event));
    inv.inspect(() => copy(projected.envelope, MAX_SMALL));
    const parameters = AUDIT_COLUMNS.map(key => ['payload', 'scope_json'].includes(key) ? JSON.stringify(projected.row[key]) : projected.row[key]);
    await inv.query(tx, `INSERT INTO nofries.dashboard_runtime_audit (${AUDIT_COLUMNS.join(', ')}) VALUES (${AUDIT_COLUMNS.map((_, i) => '$' + (i + 1)).join(', ')})`, parameters);
}
async function starterProofs(inv, tx, subjectKey, bindingIds) {
    if (!bindingIds.length) return new Map();
    const result = await inv.query(tx, paidStatus.STARTER_PROOF_SQL, [subjectKey, bindingIds]);
    return inv.inspect(() => {
        if (!result || isProxy(result) || !Array.isArray(result.rows) || isProxy(result.rows) || result.rows.length > bindingIds.length) throw new Error();
        const found = new Map();
        for (const raw of copy(result.rows, MAX_SMALL * bindingIds.length)) {
            const row = fields(raw, ['binding_id', 'tenant_id', 'organisation_id', 'authority_id']);
            uuid(row.binding_id); uuid(row.authority_id);
            if (!bindingIds.includes(row.binding_id) || found.has(row.binding_id) ||
                typeof row.tenant_id !== 'string' || typeof row.organisation_id !== 'string') throw new Error();
            found.set(row.binding_id, freeze(row));
        }
        inv.charge([...found.values()]);
        return found;
    });
}
async function paidStatusRead(inv, routing, resolvedAt, page) {
    const identity = freeze({ authenticated: true, subjectKey: subjectOf(inv.capture.identityPayload) });
    const listed = await portfolioTransaction(inv, routing, tx => directoryPage(inv, tx, identity,
        { afterBindingId: page.afterBindingId, limit: paidStatus.PAGE_BINDINGS }), null, STATUS_NAME);
    const candidates = listed.slice(0, paidStatus.PAGE_BINDINGS);
    const order = new Map(candidates.map((target, index) => [target.bindingId, index]));
    const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
    const sorted = candidates.slice().sort((a, b) => compare(a.scope.tenantId, b.scope.tenantId) ||
        compare(a.scope.organisationId, b.scope.organisationId) || compare(a.bindingId, b.bindingId));
    let disclosure = null, disclosureFailure = null;
    const rows = await portfolioTransaction(inv, routing, async (tx, operation, parent) => {
        const contributions = [], evidence = [];
        const frameOf = (business, authority) => ({ instance: business.instance, gate: business.gate, binding: business.binding,
            admissions: business.admissions, authority, scope: business.scope, resolvedAt, quota: null });
        const proofs = await starterProofs(inv, tx, identity.subjectKey, sorted.map(target => target.bindingId));
        for (const target of sorted) {
            const proof = proofs.get(target.bindingId);
            if (!proof || proof.tenant_id !== target.scope.tenantId || proof.organisation_id !== target.scope.organisationId) continue;
            const context = freeze({ scope: target.scope, identity, resolvedAt });
            let business, frame, refs;
            try {
                business = await businessContext(inv, tx, { ...routing, ...target, portfolio: true });
                if (business.binding.authorityRef.authorityId !== proof.authority_id) inv.deny();
                const probe = { name: 'framework.status', context, profileRefs: [] };
                frame = frameOf(business, await loadAuthority(inv, probe, business, true));
                const at = inv.now();
                currentAuthorityAt(inv, probe, frame, at);
                refs = paidStatus.PINS.map(statusRef).filter(ref => {
                    try { paidAccess(frame.authority, context, false, ref, at); return true; } catch { return false; }
                });
            } catch (error) {
                // A client the adviser cannot currently read contributes no row.
                // Loss of an earlier contributing client still fails the page.
                if (!deniedErrors.has(error) || operation.active.finalFailure) throw error;
                operation.denial = null; continue;
            }
            if (!refs.length) continue;
            for (const ref of refs) requirePublication(ref.profileId, ref.profileVersion);
            const result = await inv.query(tx, paidStatus.STATUS_SQL, [target.scope.tenantId, target.scope.organisationId,
                refs.map(ref => ref.profileId), refs.map(ref => ref.profileVersion)]);
            const statuses = inv.inspect(() => paidStatus.statusRows(result, refs.map(ref => ({ profileId: ref.profileId, version: ref.profileVersion }))));
            await statusAudit(inv, tx, business, resolvedAt);
            evidence.push({ operation: { name: 'framework.status', context, profileRefs: refs }, evidence: frame });
            operation.active.finalAuthority = freeze({ ...parent, targets: evidence.slice() });
            contributions.push({ target, business, context, refs, statuses });
        }
        // Recheck every contributing client and tuple before release. Any
        // change now discards the whole page.
        if (contributions.length) {
            const again = await starterProofs(inv, tx, identity.subjectKey, contributions.map(item => item.target.bindingId));
            const rechecked = [];
            for (const item of contributions) {
                const proof = again.get(item.target.bindingId);
                if (!proof || proof.tenant_id !== item.target.scope.tenantId || proof.organisation_id !== item.target.scope.organisationId ||
                    proof.authority_id !== item.business.binding.authorityRef.authorityId) inv.deny();
                const business = await businessContext(inv, tx, { ...routing, ...item.target, portfolio: true });
                if (!equal(business.binding, item.business.binding) || !equal(business.admissions, item.business.admissions)) inv.deny();
                const child = { name: 'framework.status', context: item.context, profileRefs: item.refs };
                const frame = frameOf(business, await loadAuthority(inv, child, business, true));
                currentAuthorityAt(inv, child, frame, inv.now());
                rechecked.push({ operation: child, evidence: frame });
                operation.active.finalAuthority = freeze({ ...parent, targets: rechecked.concat(evidence.slice(rechecked.length)) });
            }
        }
        const output = contributions.sort((a, b) => order.get(a.target.bindingId) - order.get(b.target.bindingId))
            .flatMap(item => item.refs.map((ref, index) => freeze({ bindingId: item.target.bindingId, moduleId: 'cyber_security',
                profileId: ref.profileId, version: ref.profileVersion, status: item.statuses[index] })));
        if (output.length > paidStatus.MAX_ROWS) inv.unavailable();
        return freeze(output);
    }, sealed => { disclosure = sealed; }, STATUS_NAME);
    function assertDisclosure() {
        if (disclosureFailure) throw disclosureFailure;
        try {
            if (!disclosure || inv.owner) throw privateError(false);
            const at = inv.now();
            currentAuthorityAt(inv, { name: 'portfolio.finish' }, disclosure, at);
            return at;
        } catch (error) {
            disclosureFailure = mapped(error, STATUS_NAME);
            throw disclosureFailure;
        }
    }
    assertDisclosure();
    return Object.freeze({ result: freeze({ rows }), assertDisclosure });
}

function createDashboardRequestDatabase(input) {
    const options = configuration(input), requests = new WeakMap();
    function bindRequest(request, transport) {
        let expectedGeneration;
        try {
            if (!request || typeof request !== 'object') throw privateError(true);
            expectedGeneration = digest(fields(copy(transport, MAX_SMALL), ['expectedGeneration']).expectedGeneration);
        } catch (_) { return Promise.reject(new DashboardPersistenceError('access_denied', 403)); }
        const existing = requests.get(request);
        if (existing) return existing.mode === 'binding' && existing.expectedGeneration === expectedGeneration ? existing.promise :
            Promise.reject(new DashboardPersistenceError('access_denied', 403));
        let resolveBinding, rejectBinding;
        const entry = { mode: 'binding', expectedGeneration, promise: new Promise((resolve, reject) => { resolveBinding = resolve; rejectBinding = reject; }) };
        // Even an invalid first clock sample belongs to this original request.
        // Install before sampling so a reentrant trusted clock cannot reset it.
        requests.set(request, entry);
        let inv;
        try { inv = invocation(options, request, expectedGeneration); }
        catch (error) { rejectBinding(mapped(error)); return entry.promise; }
        Promise.resolve().then(async () => {
            try {
                await capture(inv); await externalEpoch(inv);
                const routing = await locator(inv), resolvedAt = inv.now();
                const database = checkedDatabase(inv);
                const identity = freeze({ authenticated: true, subjectKey: subjectOf(inv.capture.identityPayload) });
                return Object.freeze({ requestId: inv.capture.requestId, identity, scope: routing.scope, resolvedAt,
                    createOperation: (name, context, target) => operationPair(inv, database, routing, resolvedAt, name, context, target) });
            } catch (error) { throw mapped(error); }
        }).then(resolveBinding, rejectBinding);
        return entry.promise;
    }
    function bindPortfolioRequest(request, transport) {
        let expectedGeneration;
        try {
            if (!request || typeof request !== 'object' || isProxy(request) || options.improvementEnabled !== true) throw privateError(true);
            expectedGeneration = digest(fields(copy(transport, MAX_SMALL), ['expectedGeneration']).expectedGeneration);
        } catch (_) { return Promise.reject(mapped(privateError(true), 'improvement.list')); }
        const existing = requests.get(request);
        if (existing) return existing.mode === 'portfolio' && existing.expectedGeneration === expectedGeneration ? existing.promise :
            Promise.reject(mapped(privateError(true), 'improvement.list'));
        let resolveBinding, rejectBinding;
        const entry = { mode: 'portfolio', expectedGeneration, promise: new Promise((resolve, reject) => { resolveBinding = resolve; rejectBinding = reject; }) };
        requests.set(request, entry);
        let inv;
        try { inv = invocation(options, request, expectedGeneration); }
        catch (error) { rejectBinding(mapped(error, 'improvement.list')); return entry.promise; }
        Promise.resolve().then(async () => {
            try {
                await capture(inv);
                if (inv.capture.kind !== 'customer') inv.deny();
                await externalEpoch(inv);
                const routing = await locator(inv), resolvedAt = inv.now();
                return portfolioBinding(inv, routing, resolvedAt);
            } catch (error) { throw mapped(error, 'improvement.list'); }
        }).then(resolveBinding, rejectBinding);
        return entry.promise;
    }
    function handleHostResource(request, transport) {
        let selected, resource;
        try {
            if (!request || typeof request !== 'object' || isProxy(request)) throw privateError(true);
            selected = fields(copy(transport, MAX_SMALL), ['route', 'expectedGeneration']);
            resource = hostResourceForRoute(selected.route);
            if (resource.requiresGeneration) digest(selected.expectedGeneration);
            else if (selected.expectedGeneration !== null) throw privateError(true);
            selected = freeze(selected);
        } catch (_) { return Promise.reject(new DashboardPersistenceError('access_denied', 403)); }
        const existing = requests.get(request);
        if (existing) return existing.mode === 'host' && existing.route === selected.route && existing.expectedGeneration === selected.expectedGeneration
            ? existing.promise : Promise.reject(new DashboardPersistenceError('access_denied', 403));
        let resolveHost, rejectHost;
        const entry = { mode: 'host', route: selected.route, expectedGeneration: selected.expectedGeneration,
            promise: new Promise((resolve, reject) => { resolveHost = resolve; rejectHost = reject; }) };
        requests.set(request, entry);
        let inv;
        try { inv = invocation(options, request, selected.expectedGeneration, !resource.requiresGeneration); }
        catch (error) { rejectHost(mapped(error, 'host.resource')); return entry.promise; }
        Promise.resolve().then(async () => {
            try {
                await capture(inv); await externalEpoch(inv);
                const routing = await locator(inv);
                return await hostOperation(inv, routing, resource);
            } catch (error) {
                if (error instanceof DashboardPersistenceError &&
                    (error.code === 'dashboard_access_denied' && error.statusCode === 403 ||
                     ['dashboard_unavailable', 'dashboard_outcome_ambiguous'].includes(error.code) && error.statusCode === 503)) throw error;
                throw mapped(error, 'host.resource');
            }
        }).then(resolveHost, rejectHost);
        return entry.promise;
    }
    function readPaidFrameworkStatus(request, transport, input) {
        let expectedGeneration, page;
        try {
            if (options.paidFrameworksEnabled !== true || !request || typeof request !== 'object' || isProxy(request)) throw privateError(true);
            expectedGeneration = digest(fields(copy(transport, MAX_SMALL), ['expectedGeneration']).expectedGeneration);
            page = paidStatus.normalisePaidStatusPage(input);
        } catch (_) { return Promise.reject(mapped(privateError(true), STATUS_NAME)); }
        // One status read per request object; it never shares another mode's capability.
        if (requests.has(request)) return Promise.reject(mapped(privateError(true), STATUS_NAME));
        let resolveRead, rejectRead;
        const entry = { mode: 'paid-status', expectedGeneration, promise: new Promise((resolve, reject) => { resolveRead = resolve; rejectRead = reject; }) };
        requests.set(request, entry);
        let inv;
        try { inv = invocation(options, request, expectedGeneration); }
        catch (error) { rejectRead(mapped(error, STATUS_NAME)); return entry.promise; }
        Promise.resolve().then(async () => {
            try {
                await capture(inv);
                if (inv.capture.kind !== 'customer') inv.deny();
                await externalEpoch(inv);
                const routing = await locator(inv), resolvedAt = inv.now();
                return await paidStatusRead(inv, routing, resolvedAt, page);
            } catch (error) { throw mapped(error, STATUS_NAME); }
        }).then(resolveRead, rejectRead);
        return entry.promise;
    }
    return Object.freeze({ bindRequest, handleHostResource, bindPortfolioRequest,
        ...(options.paidFrameworksEnabled === true ? { readPaidFrameworkStatus } : {}) });
}

module.exports = { createDashboardRequestDatabase };
