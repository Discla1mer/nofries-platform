'use strict';

const crypto = require('node:crypto');
const { resolveAppServiceHostConfig } = require('./hostStartup');
const { createPostgresPool } = require('../api/shared/database/postgres');
const { createBrowserSessionStore } = require('../api/shared/browserSessionStore');
const { createDashboardAuthorityStore } = require('../api/shared/dashboardAuthorityStore');
const { createNcscSubmissionQuotaResolver, createDurableNcscSubmissionQuotaResolver } = require('./ncscSubmissionPolicy');
const { createNcscPolicyReader } = require('../api/shared/customerSignup/ncscPolicyStore');
const { uuid, id, revision } = require('../api/shared/appLifecycle/dashboardRuntimeRecords');
const { createContactRequestNotifier, isContactRequestEmailEnabled } = require('../api/shared/contactRequestEmail');
const { createEvidenceBlobStoreFromEnvironment } = require('../api/shared/evidenceLifecycle/evidenceContent');

const fail = () => { throw new Error('dashboard_production_configuration_invalid'); };
function container(value) {
    if (typeof value !== 'string' || !/^(?!.*--)[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/.test(value)) fail();
    return value;
}

function createProductionDashboardConfiguration(env = process.env, dependencies = {}) {
    const enabled = env.NOFRIES_DASHBOARD_RUNTIME_ENABLED;
    if (enabled === undefined || enabled === '' || enabled === 'false') return null;
    if (enabled !== 'true') fail();
    try {
        resolveAppServiceHostConfig(env);
        const improvementEnabled = env.NOFRIES_DASHBOARD_IMPROVEMENT_ENABLED;
        if (![undefined, '', 'false', 'true'].includes(improvementEnabled)) fail();
        const ncscEnabled = env.NOFRIES_DASHBOARD_NCSC_ENABLED;
        if (![undefined, '', 'false', 'true'].includes(ncscEnabled)) fail();
        // Keep the packaged path for legacy/operator-only composition. Customer
        // composition reads approved per-organisation records through Reader IAM.
        let ncsc = ncscEnabled === 'true' ? Object.freeze({
            resolveSubmissionQuota: createNcscSubmissionQuotaResolver(
                Object.prototype.hasOwnProperty.call(dependencies, 'ncscPolicies')
                    ? dependencies.ncscPolicies : require('./ncscSubmissionPolicies.json'))
        }) : null;
        const instanceId = uuid(env.NOFRIES_DASHBOARD_INSTANCE_ID);
        const policyId = id(env.NOFRIES_DASHBOARD_IDENTITY_POLICY_ID);
        if (!/^(0|[1-9][0-9]*)$/.test(env.NOFRIES_DASHBOARD_IDENTITY_POLICY_REVISION || '')) fail();
        const policyRevision = Number(env.NOFRIES_DASHBOARD_IDENTITY_POLICY_REVISION); revision(policyRevision);
        const tenant = uuid(env.NOFRIES_ENTRA_TENANT_ID), audience = uuid(env.NOFRIES_ENTRA_CLIENT_ID);
        const proofName = container(env.NOFRIES_DASHBOARD_PROOF_CONTAINER);
        const epochName = container(env.NOFRIES_DASHBOARD_EPOCH_CONTAINER);
        const sessionName = container(env.NOFRIES_BROWSER_AUTH_CONTAINER || 'nofries-browser-auth');
        if (new Set([proofName, epochName, sessionName]).size !== 3) fail();
        if (!/^[a-z0-9-]+\.postgres\.database\.azure\.com$/.test(env.NOFRIES_POSTGRES_HOST || '') ||
            env.NOFRIES_DATABASE_URL || env.DATABASE_URL) fail();
        const identityClientId = env.NOFRIES_MANAGED_IDENTITY_CLIENT_ID;
        if (identityClientId) uuid(identityClientId);
        const ManagedIdentityCredential = dependencies.ManagedIdentityCredential || require('@azure/identity').ManagedIdentityCredential;
        const credential = identityClientId ? new ManagedIdentityCredential({ clientId: identityClientId }) : new ManagedIdentityCredential();
        const BlobServiceClient = dependencies.BlobServiceClient || require('@azure/storage-blob').BlobServiceClient;
        const service = new BlobServiceClient(`https://${env.NOFRIES_BROWSER_AUTH_STORAGE_ACCOUNT}.blob.core.windows.net`, credential,
            { retryOptions: { maxTries: 2, tryTimeoutInMs: 4000 } });
        if (ncsc && env.NOFRIES_CUSTOMER_SIGNUP_ENABLED === 'true' && !Object.hasOwn(dependencies, 'ncscPolicies')) {
            const account = env.AZURE_STORAGE_ACCOUNT_NAME;
            const authorityName = container(env.NOFRIES_CUSTOMER_AUTHORITY_CONTAINER);
            if (typeof account !== 'string' || !/^[a-z0-9]{3,24}$/.test(account) ||
                account === env.NOFRIES_BROWSER_AUTH_STORAGE_ACCOUNT ||
                [proofName, epochName, sessionName].includes(authorityName)) fail();
            const authorityService = new BlobServiceClient(`https://${account}.blob.core.windows.net`, credential,
                { retryOptions: { maxTries: 2, tryTimeoutInMs: 4000 } });
            ncsc = Object.freeze({ resolveSubmissionQuota: createDurableNcscSubmissionQuotaResolver(
                createNcscPolicyReader({ authorityContainer: authorityService.getContainerClient(authorityName) })) });
        }
        const authority = createDashboardAuthorityStore({ proofContainer: service.getContainerClient(proofName),
            epochContainer: service.getContainerClient(epochName), instanceId });
        const store = (dependencies.createBrowserSessionStore || createBrowserSessionStore)({ env, credential, serviceClient: service });
        // #1447: the dashboard opens up to six reads at once and each holds two
        // clients, so 5 left reads queueing for a client (~1.1 s seen live). No
        // poolMax here: the shared default (10) applies, tunable with
        // NOFRIES_POSTGRES_POOL_MAX (1-20) without a release.
        const pool = (dependencies.createPostgresPool || createPostgresPool)({ env, credential,
            statementTimeoutMs: 15000, connectionTimeoutMs: 5000, applicationName: 'nofries-dashboard' });
        // Preserve the explicit environment used by the host's other existing
        // routes. It is detached by createNoFriesApp and never emitted to clients.
        return Object.freeze({ browserAuthOptions: { env, store,
            ...Object.fromEntries(['clientApplication', 'cryptoProvider'].filter(key => Object.hasOwn(dependencies, key)).map(key => [key, dependencies[key]])) },
            identityPolicy: { policyId, policyRevision, issuer: `https://login.microsoftonline.com/${tenant}/v2.0`,
                identityTenantId: tenant, audience }, ...authority,
            clock: dependencies.clock || (() => new Date().toISOString()), instanceId,
            newRequestId: crypto.randomUUID, newId: crypto.randomUUID, newOperationId: crypto.randomUUID,
            newGenerationToken: () => crypto.randomBytes(32).toString('hex'), requestBudgetMs: 60000,
            historyBudget: { maxRecords: 4096, maxBytes: 67108864, maxDurationMs: 60000 }, pool,
            ...(env.NOFRIES_PAID_FRAMEWORKS_ENABLED === 'true' ? { paidFrameworksEnabled: true } : {}),
            ...(improvementEnabled === 'true' ? { improvementEnabled: true } : {}),
            // Deferred representative details (#465): exactly 'true' enables the
            // details route, session capability, gates and contact-request check.
            // Unset/other values keep today's dashboard byte-for-byte (no 0028
            // reads). Once any account has enrolled, keep this 'true': turning it
            // off would also drop the retained cohort's gates.
            ...(env.NOFRIES_DEFER_STARTER_DETAILS === 'true' ? { representativeDetailsEnabled: true, questionnaireExportGateEnabled: true } : {}),
            // Organisation profile (#608): exactly 'true' enables the route and session flag.
            // Needs migration 0035 applied first. Anything else leaves the route a 404.
            ...(env.NOFRIES_ORGANISATION_PROFILE_ENABLED === 'true' ? { organisationProfileEnabled: true } : {}),
            // Share links (#778): exactly 'true' enables the route. Needs migration 0037 applied first.
            ...(env.NOFRIES_SHARE_LINKS_ENABLED === 'true' ? { shareLinksEnabled: true } : {}),
            // Consultant assignments (#765 B): exactly 'true' enables activation on sign-in. Needs migration 0038.
            ...(env.NOFRIES_CONSULTANT_ASSIGNMENTS_ENABLED === 'true' ? { consultantAssignmentsEnabled: true } : {}),
            ...(env.NOFRIES_ACTIVITY_LOG_ENABLED === 'true' ? { activityLogEnabled: true } : {}),
            // Live assessment (#948): exactly 'true' enables the amend route and session flag. Needs migration 0041.
            ...(env.NOFRIES_LIVE_ASSESSMENT_ENABLED === 'true' ? { liveAssessmentEnabled: true } : {}),
            // Review of not applicable answers (#1008): exactly 'true' enables the route. Needs migration 0044.
            ...(env.NOFRIES_NA_REVIEW_ENABLED === 'true' ? { naReviewEnabled: true } : {}),
            // Downloadable assessment report (#1041): exactly 'true' enables the report route. No migration.
            ...(env.NOFRIES_ASSESSMENT_REPORT_DOWNLOAD_ENABLED === 'true' ? { assessmentReportEnabled: true } : {}),
            // Evidence and Board Reports pages (#1084): exactly 'true' marks those modules ready. No migration.
            ...(env.NOFRIES_MORE_TOOLS_PAGES_ENABLED === 'true' ? { moreToolsPagesEnabled: true } : {}),
            // AI use check and IT review data (#1082, #1083): exactly 'true' enables that tools route. Needs migration 0047.
            ...(env.NOFRIES_AI_GOVERNANCE_ENABLED === 'true' ? { aiGovernanceEnabled: true } : {}),
            ...(env.NOFRIES_IT_OPTIMISATION_ENABLED === 'true' ? { itOptimisationEnabled: true } : {}),
            // Recurring evidence reviews: exactly 'true' accepts a review of completed work. No migration.
            ...(env.NOFRIES_EVIDENCE_REVIEWS_ENABLED === 'true' ? { evidenceReviewsEnabled: true } : {}),
            // Evidence file uploads (#999): exactly 'true' enables upload and download. Needs the
            // private nofries-evidence container, Defender malware scanning and NOFRIES_EVIDENCE_BLOB_ENDPOINT.
            ...(env.NOFRIES_EVIDENCE_UPLOADS_ENABLED === 'true'
                ? { evidenceUploads: (dependencies.createEvidenceBlobStore || createEvidenceBlobStoreFromEnvironment)(env) } : {}),
            // Contact requests (#409): exactly 'true' enables; anything else leaves the route a 404.
            ...(env.NOFRIES_CONTACT_REQUESTS_ENABLED === 'true' ? { contactRequestsEnabled: true } : {}),
            // Staff email for a newly stored contact request: its own flag, also exactly 'true'.
            ...(env.NOFRIES_CONTACT_REQUESTS_ENABLED === 'true' && isContactRequestEmailEnabled(env)
                ? { contactRequestEmail: (dependencies.createContactRequestNotifier || createContactRequestNotifier)({ env }) } : {}),
            ...(ncsc ? { ncsc } : {}) });
    } catch (_) { fail(); }
}

module.exports = { createProductionDashboardConfiguration };
