'use strict';

const { types: { isPromise } } = require('node:util');

const { transitionTenant, transitionOrganisation, resolveOrganisation } = require('./tenantDomain');
const { applyMembershipCommand, resolveActiveMembership } = require('./membershipDomain');
const { normaliseEntitlementState, resolveEntitlements, consumeEntitlementLimit, TIERS } = require('./entitlementDomain');
const { normaliseAdvisorAssignment, resolvePortalPermission } = require('./portalPermissions');
const { modules } = require('../protectedAssets/dashboardRegistry');
const { resolveNcscAccess: ncscAccess, normalRole, selectAdvisor } = require('./dashboardResourceAuthority');
const ncscStore = require('../assessmentLifecycle/postgresNcscAssessmentStore');
const outbox = require('../lifecycleEmail/outboxWriter');
const { MODULE_ID: NCSC_MODULE } = require('../assessmentEngine/ncscAssessmentEvaluator');
const { ACCEPTED_NCSC_CONTEXT, NCSC_V2_CONTEXT, listsNcscProfile, ncscProfileV2Enabled, readableNcscProfileContext } = require('../assessmentEngine/ncscProfileSet');
const { currentFrameworkVersion } = require('../assessmentEngine/frameworkVersionAliases');
const { NcscAssessmentError, normaliseNcscCommand, normaliseNcscAmend, normaliseNcscLiveSelector, normaliseNcscConfirm, normaliseNcscPage, normaliseNcscSelector,
    normaliseReviewedAnswer, normaliseNcscApplicabilityDecision, requireNcscContext } = require('../ncscAssessmentService');
const review = require('../assessmentLifecycle/applicabilityReview');
const { sealedApprovals } = require('../assessmentLifecycle/ncscAssessmentSubmission');
// #948: changes to answers an organisation can seal in any 24 hours, all modules together.
const AMENDMENTS_PER_DAY = 200;
// #948: changes returned per history page.
const HISTORY_PAGE = 20;
// #948: bytes of copied answers per internal save, well inside the 64 KiB request bound.
const AMEND_SAVE_BYTES = 32 * 1024;
// #948 extras: answers an organisation can confirm as still true in any 24 hours.
const CONFIRMATIONS_PER_DAY = 2000;
// #1008: Not applicable review decisions an organisation can record in any 24 hours.
const REVIEWS_PER_DAY = 500;
// #1580: checks have no plan limit on submissions; this is only an abuse guard on first
// submissions an organisation can make in any 24 hours, set like AMENDMENTS_PER_DAY.
const SUBMISSIONS_PER_DAY = 200;
// #948 extras: days shown on the score trend (the latest result of each NZ day).
const TREND_POINTS = 30;

const { DashboardPersistenceError, createBootstrapOperations, dataStorage, dataCodec } = require('./postgresDashboardBootstrap');
const { LIMIT_PERMISSIONS, AI_PERMISSIONS, LIMIT_MODULES, fail, own, fields, detach,
    freeze, hash, normaliseScope, subject, identifier, integer, instant,
    normaliseCommand, revisionVector, assertNext, equalScope, newUsage,
    validateUsage, assertReceiptIncluded, administer: administerWith } = dataCodec;
const { loadSnapshotForShare, loadSnapshotForUpdate, readOperationReceipt: receipt,
    saveOperationReceipt: saveReceipt } = dataStorage;

// Explicit trusted composition only. No environment selection or live factory.
function createPostgresDashboardRepository(options) {
    const configured = fields(options, ['database', 'clock', 'authoriseAdministration', 'ncsc'], false);
    const { database, clock, authoriseAdministration } = configured;
    if (!database || typeof database.withTenantTransaction !== 'function' || typeof clock !== 'function' ||
        typeof authoriseAdministration !== 'function') fail('dependencies_invalid');
    let ncsc = null;
    if (own(configured, 'ncsc')) {
        const setting = fields(configured.ncsc, ['audit', 'resolveSubmissionQuota']);
        const audit = fields(setting.audit, ['createEvent', 'writeEvent']);
        if (typeof audit.createEvent !== 'function' || typeof audit.writeEvent !== 'function' ||
            typeof setting.resolveSubmissionQuota !== 'function') fail('dependencies_invalid');
        ncsc = Object.freeze({ audit: Object.freeze(audit), resolveSubmissionQuota: setting.resolveSubmissionQuota });
    }
    // Lifecycle email enqueue at submit (#151), sampled once per composition.
    const lifecycleEmail = outbox.lifecycleEmailEnqueueEnabled();
    const lifecycleReminders = outbox.lifecycleRemindersEnabled();
    // #1008 step 2: reviewed Not applicable answers count when an assessment is amended.
    const naReviewScoring = review.applicabilityReviewEnabled();

    function now() { return instant(clock()); }
    const bootstrap = createBootstrapOperations({ clock, authoriseAdministration });
    function administer(command, snapshot) { return administerWith(authoriseAdministration, command, snapshot); }
    function load(tx, scope, lock) {
        if (lock === 'SHARE') return loadSnapshotForShare(tx, scope);
        if (lock === 'UPDATE') return loadSnapshotForUpdate(tx, scope);
        fail('dependencies_invalid');
    }

    async function readAdmissionSnapshot(scopeInput, principalInput, batch = false) {
        const scope = normaliseScope(detach(scopeInput));
        const principal = fields(detach(principalInput), ['authenticated', 'subjectKey']);
        if (principal.authenticated !== true) fail('authentication_required', 403);
        const subjectKey = subject(principal.subjectKey);
        return database.withTenantTransaction(scope.tenantId, async tx => {
            const snapshot = await loadSnapshotForShare(tx, scope, batch);
            const at = now();
            const member = resolveActiveMembership(snapshot.membershipState, snapshot.tenantAggregate, { ...scope, subjectKey }, at);
            const advisorAssignments = {};
            for (const module of modules) {
                if (normalRole(member, module.permission)) continue;
                const assignment = selectAdvisor(snapshot, member, module.key, module.permission, at);
                if (assignment) advisorAssignments[module.key] = assignment;
            }
            return freeze({ tenantAggregate: snapshot.tenantAggregate, membershipState: snapshot.membershipState,
                entitlementState: snapshot.entitlementState, flags: snapshot.flags, advisorAssignments, summary: null });
        });
    }

    async function readAuthoritySnapshot(scopeInput, principalInput) {
        const scope = normaliseScope(detach(scopeInput));
        const principal = fields(detach(principalInput), ['authenticated', 'subjectKey']);
        if (principal.authenticated !== true) fail('authentication_required', 403);
        const command = freeze({ ...scope, actorSubjectKey: subject(principal.subjectKey), type: 'authority.read' });
        return database.withTenantTransaction(scope.tenantId, async tx => {
            const snapshot = await load(tx, scope, 'SHARE');
            administer(command, snapshot);
            return freeze({ snapshot, revisions: revisionVector(snapshot), evaluatedAt: now() });
        });
    }

    async function run(command, prepared = null, initialMembership = false) {
        function authoriseReservation(snapshot, at) {
            if (initialMembership) {
                // This private port is for processing an exact independently
                // approved first membership. It is not an HTTP quota override.
                administer(command, snapshot);
                if (command.payload.limit !== 'memberships' || command.payload.amount !== 1 ||
                    command.payload.moduleId !== 'overview' || command.payload.framework !== null ||
                    snapshot.membershipState.memberships.length !== 1 ||
                    snapshot.membershipState.memberships[0].subjectKey !== command.actorSubjectKey) fail('quota_scope_invalid');
            }
            authoriseUsage(snapshot, command, at, initialMembership);
        }
        const digest = prepared ? null : hash({ command, initialState: null });
        const tenantId = prepared ? prepared.tenantId : command.tenantId;
        const attempt = async reconcile => database.withTenantTransaction(tenantId, async tx => {
            if (prepared) {
                const outcome = await (reconcile ? bootstrap.reconcileInTransaction(tx, prepared) : bootstrap.executeInTransaction(tx, prepared));
                return outcome.result;
            }
            const snapshot = await load(tx, command, 'UPDATE');
            const at = now();
            if (command.type === 'usage.reserve') authoriseReservation(snapshot, at);
            else administer(command, snapshot);
            const original = await receipt(tx, command, digest, snapshot);
            // Receipt I/O can cross a time boundary even though the tenant fence
            // prevents authority writers. Re-evaluate expiry before returning or
            // calculating a reservation with a freshly sampled trusted instant.
            const executionAt = now();
            if (command.type === 'usage.reserve') authoriseReservation(snapshot, executionAt);
            if (original) return original;
            if (reconcile) fail('commit_ambiguous', 503);
            if (hash(command.expectedRevisions) !== hash(revisionVector(snapshot))) fail('revision_conflict', 409);
            const next = detach(snapshot);
            let consumed = null;
            if (command.type === 'usage.reserve') {
                const payload = command.payload, current = snapshot.usage.find(item => item.grantId === payload.grantId);
                consumed = consumeEntitlementLimit(snapshot.entitlementState, snapshot.tenantAggregate, current,
                    { ...normaliseScope(command, false), ...payload, expectedEntitlementRevision: snapshot.entitlementState.revision,
                        expectedFlagRevision: snapshot.flags.revision, expectedUsageRevision: current.revision }, executionAt, snapshot.flags);
                await dataStorage.updateUsage(tx, consumed);
                next.usage = next.usage.map(item => item.grantId === consumed.grantId ? consumed : item);
            } else await mutate(tx, command, next, executionAt);
            return saveReceipt(tx, command, digest, next, now(), consumed);
        });
        try { return await attempt(false); } catch (error) {
            // The existing helper cannot distinguish a failed rollback following
            // COMMIT loss from one following an application error. Both must avoid
            // repeating the mutation and reconcile only immutable evidence.
            if (!['postgres_commit_failed', 'postgres_rollback_failed'].includes(error.code)) throw error;
            try { return await attempt(true); } catch (recovery) {
                if (recovery instanceof DashboardPersistenceError || (recovery.statusCode >= 400 && recovery.statusCode < 500)) throw recovery;
                fail('commit_ambiguous', 503);
            }
        }
    }

    async function mutate(tx, command, next, at) {
        const payload = command.payload;
        if (command.type === 'tenant.transition') {
            next.tenantAggregate.tenant = transitionTenant(next.tenantAggregate.tenant,
                { expectedRevision: next.tenantAggregate.tenant.revision, ...fields(payload, ['toStatus']) });
            await dataStorage.updateTenant(tx, next.tenantAggregate.tenant);
        } else if (command.type === 'organisation.transition') {
            next.tenantAggregate.organisations[0] = transitionOrganisation(next.tenantAggregate.organisations[0],
                { expectedRevision: next.tenantAggregate.organisations[0].revision, ...fields(payload, ['toStatus']) });
            await dataStorage.updateOrganisation(tx, next.tenantAggregate.organisations[0]);
        } else if (command.type === 'membership.command') {
            next.membershipState = applyMembershipCommand(next.membershipState, next.tenantAggregate,
                { ...normaliseScope(command, false), expectedRevision: next.membershipState.revision,
                    actorSubjectKey: command.actorSubjectKey, now: at, ...fields(payload, ['action', 'payload']) });
            await dataStorage.updateMembershipState(tx, next.membershipState);
        } else if (command.type === 'flags.update') {
            assertNext(payload, next.flags, command);
            resolveEntitlements(next.entitlementState, next.tenantAggregate, normaliseScope(command, false), at, payload);
            next.flags = payload;
            await dataStorage.updateFlags(tx, payload);
        } else if (command.type === 'entitlement.update') {
            const proposed = normaliseEntitlementState(payload, next.tenantAggregate);
            assertNext(proposed, next.entitlementState, command);
            for (const old of next.entitlementState.grants) {
                const replacement = proposed.grants.find(grant => grant.grantId === old.grantId);
                if (!replacement || hash({ ...old, status: null }) !== hash({ ...replacement, status: null }) ||
                    (old.status === 'revoked' && replacement.status !== 'revoked')) fail('grant_history_invalid', 409);
            }
            const added = proposed.grants.filter(grant => own(TIERS, grant.code) && !next.entitlementState.grants.some(old => old.grantId === grant.grantId));
            // Two products with one start cannot be ordered (grants record no
            // creation order). Stored pairs are kept; no new one may be created.
            if (added.some(grant => proposed.grants.some(other => other !== grant && own(TIERS, other.code) &&
                other.validFrom === grant.validFrom))) fail('product_start_ambiguous', 409);
            next.entitlementState = proposed;
            await dataStorage.updateEntitlementState(tx, proposed);
            for (const grant of added) {
                const usage = newUsage(grant); await dataStorage.insertUsage(tx, usage); next.usage.push(usage);
            }
        } else if (command.type === 'advisor.put') {
            // updatedAt is server-owned transition metadata. The submitted value
            // remains in the stable command intent, never a predicted commit time.
            const proposed = normaliseAdvisorAssignment({ ...payload, updatedAt: at });
            equalScope(proposed, command);
            const old = next.advisorAssignments.find(item => item.assignmentId === proposed.assignmentId);
            if (old) {
                assertNext(proposed, old, command);
                const immutable = row => ({ ...row, status: null, updatedAt: null, revision: null });
                if (hash(immutable(old)) !== hash(immutable(proposed)) || (old.status === 'revoked' && proposed.status !== 'revoked') ||
                    proposed.updatedAt < old.updatedAt) fail('assignment_history_invalid', 409);
            } else if (proposed.revision !== 0) fail('revision_conflict', 409);
            if (!next.membershipState.memberships.some(member => member.membershipId === proposed.membershipId &&
                member.subjectKey === proposed.subjectKey)) fail('assignment_owner_invalid', 409);
            next.advisorAssignments = [...next.advisorAssignments.filter(item => item.assignmentId !== proposed.assignmentId), proposed];
            await (old ? dataStorage.updateAdvisorAssignment(tx, proposed) : dataStorage.insertAdvisorAssignment(tx, proposed));
        } else fail('command_invalid');
    }

    function ncscFail(code = 'ncsc_unavailable', status = 503) { throw new NcscAssessmentError(code, status); }
    function ncscReady(context) {
        if (!ncsc) ncscFail();
        return requireNcscContext(context);
    }
    function ncscError(error) {
        if (error instanceof NcscAssessmentError) return error;
        return new NcscAssessmentError('ncsc_unavailable', 503);
    }
    async function ncscLoad(tx, scope, lock) {
        try { return await load(tx, scope, lock); }
        catch (error) {
            // Unknown selected ownership is an access denial, not a foreign-record oracle.
            if (error instanceof DashboardPersistenceError && error.statusCode === 404) ncscFail('ncsc_access_denied', 403);
            throw error;
        }
    }

    function quotaPolicy(policyInput, selection, product) {
        const policy = fields(detach(policyInput), ['schemaVersion', 'tenantId', 'organisationId', 'productGrantId',
            'agreementRef', 'moduleId', 'profileRef', 'policyId', 'policyRevision', 'validFrom', 'validUntil', 'limit', 'amount']);
        identifier(policy.policyId); integer(policy.policyRevision); integer(policy.amount);
        instant(policy.validFrom); instant(policy.validUntil);
        if (policy.schemaVersion !== 1 || policy.tenantId !== selection.tenantId || policy.organisationId !== selection.organisationId ||
            policy.productGrantId !== selection.productGrantId || policy.agreementRef !== selection.agreementRef ||
            policy.moduleId !== NCSC_MODULE || !ncscStore.same(policy.profileRef, selection.profileRef) ||
            policy.limit !== 'assessment_runs' || policy.amount < 1 ||
            !(policy.validFrom <= selection.at && selection.at < policy.validUntil) ||
            product.grantId !== policy.productGrantId || product.agreementRef !== policy.agreementRef ||
            // Accounts do not expire: the product's recorded end is not enforced.
            product.validFrom > selection.at) ncscFail();
        return freeze(policy);
    }
    // Scoring v2 (#399): a new assessment starts on the v2 profile only while
    // NOFRIES_NCSC_PROFILE_V2 is on and the product lists v2; otherwise on the
    // accepted profile, exactly as before. The flag is one-way once customers
    // hold v2 assessments (docs/launch-scope.md). Later versions keep the
    // profile their first version stored, whatever this returns.
    function createProfileContext(frameworks) {
        return ncscProfileV2Enabled() && listsNcscProfile(frameworks, NCSC_V2_CONTEXT.profileRef)
            ? NCSC_V2_CONTEXT : ACCEPTED_NCSC_CONTEXT;
    }
    // Quota, policy and entitlement are all chosen by the profile the assessment
    // itself stored; while the v2 flag is off that is always the accepted profile.
    function storedProfileRef(profileRef) {
        const profile = readableNcscProfileContext(profileRef);
        if (!profile) ncscFail();
        return profile.profileRef;
    }
    async function selectQuota(snapshot, context, command, decision, version, at) {
        const profileRef = storedProfileRef(version.envelope.state.profileRef);
        const selection = freeze({ ...context.scope, assessmentId: command.assessmentId,
            actorSubjectKey: context.identity.subjectKey, moduleId: NCSC_MODULE, profileRef,
            productGrantId: decision.product.grantId, agreementRef: decision.product.agreementRef,
            expectedRevision: command.expectedRevision, submissionRevision: version.envelope.revision, at });
        let selected;
        try {
            selected = ncsc.resolveSubmissionQuota(selection);
            // Only genuine Promises extend the trusted adapter; arbitrary
            // thenables remain data and are rejected by the closed policy codec.
            if (isPromise(selected)) selected = await new Promise((resolve, reject) =>
                Promise.prototype.then.call(selected, resolve, reject));
        } catch (error) {
            // A fixed empty policy set rejects submission before any assessment
            // write. Distinguish it from an unknown policy/provider failure,
            // whose mutation outcome must remain unavailable/ambiguous.
            if (error instanceof Error && Object.getOwnPropertyDescriptor(error, 'code')?.value === 'ncsc_submission_unavailable')
                ncscFail('ncsc_submission_unavailable', 409);
            ncscFail();
        }
        // Strict record validation also rejects thenable/getter-bearing results without invoking them.
        const product = snapshot.entitlementState.grants.find(row => row.grantId === decision.product.grantId);
        const policy = quotaPolicy(selected, selection, product);
        const before = snapshot.usage.find(row => row.grantId === policy.productGrantId);
        if (!before) ncscFail('ncsc_access_denied', 403);
        let after;
        try {
            after = consumeEntitlementLimit(snapshot.entitlementState, snapshot.tenantAggregate, before,
                { ...context.scope, grantId: policy.productGrantId, expectedEntitlementRevision: snapshot.entitlementState.revision,
                    expectedFlagRevision: snapshot.flags.revision, expectedUsageRevision: before.revision,
                    moduleId: NCSC_MODULE, limit: 'assessment_runs', amount: policy.amount,
                    framework: { profileId: profileRef.profileId, version: profileRef.profileVersion } }, at, snapshot.flags);
        } catch (error) {
            if (error.code === 'entitlement_limit_exceeded') ncscFail('ncsc_quota_exceeded', 409);
            ncscFail('ncsc_access_denied', 403);
        }
        return freeze({ selection, policy, policySha256: ncscStore.digest('policy', policy), productGrant: product, before, after });
    }
    function validateQuotaEvidence(receiptValue, snapshot) {
        if (receiptValue.action !== 'submit') return;
        const quota = fields(detach(receiptValue.quota), ['selection', 'policy', 'policySha256', 'productGrant', 'before', 'after']);
        const selection = fields(quota.selection, ['tenantId', 'organisationId', 'assessmentId', 'actorSubjectKey',
            'moduleId', 'profileRef', 'productGrantId', 'agreementRef', 'expectedRevision', 'submissionRevision', 'at']);
        const expectedSelection = { tenantId: receiptValue.tenantId, organisationId: receiptValue.organisationId,
            assessmentId: receiptValue.assessmentId, actorSubjectKey: receiptValue.actorSubjectKey, moduleId: NCSC_MODULE,
            profileRef: storedProfileRef(receiptValue.result.assessment.profileRef), productGrantId: quota.productGrant.grantId, agreementRef: quota.productGrant.agreementRef,
            expectedRevision: receiptValue.intent.expectedRevision, submissionRevision: receiptValue.resultRevision, at: receiptValue.executionAt };
        if (!ncscStore.same(selection, expectedSelection)) ncscFail();
        const policy = quotaPolicy(quota.policy, selection, quota.productGrant);
        if (quota.policySha256 !== ncscStore.digest('policy', policy)) ncscFail();
        const retained = snapshot.entitlementState.grants.find(row => row.grantId === policy.productGrantId);
        if (!retained || quota.productGrant.status !== 'active' ||
            !ncscStore.same({ ...retained, status: null }, { ...quota.productGrant, status: null })) ncscFail();
        const before = validateUsage(quota.before, snapshot.entitlementState), after = validateUsage(quota.after, snapshot.entitlementState);
        equalScope(before, receiptValue); equalScope(after, receiptValue);
        if (before.grantId !== policy.productGrantId || after.grantId !== policy.productGrantId ||
            !own(before.counters, 'assessment_runs') || !own(after.counters, 'assessment_runs') ||
            !ncscStore.same(after, { ...before, revision: before.revision + 1,
                counters: { ...before.counters, assessment_runs: before.counters.assessment_runs + policy.amount } })) ncscFail();
        const oldVector = receiptValue.expectedAuthority, resultVector = receiptValue.resultAuthority;
        const prior = oldVector.usage.find(row => row.grantId === policy.productGrantId);
        if (!prior || prior.revision !== before.revision || !ncscStore.same(resultVector,
            { ...oldVector, usage: oldVector.usage.map(row => row.grantId === policy.productGrantId ? { ...row, revision: after.revision } : row) })) ncscFail();
    }
    // #1580: submissions have no limit (assessment_runs is counted, never enforced), so there is
    // no allowance to show.
    function submissionAllowance() {
        return null;
    }
    async function ncscRead(contextInput, input, listing, forReport) {
        try {
            const context = ncscReady(contextInput);
            const selected = listing ? normaliseNcscPage(input) : normaliseNcscSelector(input);
            return await database.withTenantTransaction(context.scope.tenantId, async tx => {
                const snapshot = await ncscLoad(tx, context.scope, 'SHARE');
                const decision = ncscAccess(snapshot, context, 'assessment.read', now());
                let result;
                if (listing) {
                    const assessments = [];
                    let after = selected.afterAssessmentId, more = false, bound = false;
                    // #1163: a draft replaced by a scope change is not listed; its successor is.
                    // A page of only replaced drafts reads on (a few pages at most), so a cursor
                    // always names the last listed assessment and nothing visible is skipped.
                    for (let round = 0; round < 10 && !assessments.length; round += 1) {
                        const heads = await ncscStore.listHeads(tx, context.scope, { ...selected, afterAssessmentId: after });
                        let versions = 0, read = 0;
                        for (const head of heads.slice(0, selected.limit)) {
                            // listHeads validates all scoped head revisions first.
                            // A complete 129-version history always fits an empty
                            // page; never skip or partly validate an assessment.
                            if (versions + head.revision + 1 > ncscStore.PAGE_VERSION_BUDGET) break;
                            const scope = { ...context.scope, assessmentId: head.assessment_id };
                            const history = await ncscStore.readHistory(tx, scope, head, [], snapshot.tenantAggregate);
                            const summary = ncscStore.projectNcscSummary(history.get(head.revision));
                            versions += head.revision + 1; read += 1; after = summary.assessmentId;
                            if (summary.status !== 'submitted') {
                                if (!bound) { await bindSuccessionScope(tx, context); bound = true; }
                                if (await successorOf(tx, context.scope, NCSC_MODULE, summary.assessmentId) !== null) continue;
                            }
                            assessments.push(summary);
                        }
                        more = heads.length > read;
                        if (!more) break;
                    }
                    result = { schemaVersion: 1, assessments,
                        nextAfterAssessmentId: more && assessments.length ? assessments.at(-1).assessmentId : null,
                        submissionAllowance: submissionAllowance(snapshot, decision) };
                } else {
                    const scope = { ...context.scope, assessmentId: selected.assessmentId };
                    const head = await ncscStore.readHead(tx, scope);
                    const history = await ncscStore.readHistory(tx, scope, head, [], snapshot.tenantAggregate);
                    if (!head) ncscFail('ncsc_not_found', 404);
                    result = { schemaVersion: 1, assessment: ncscStore.projectNcscDetail(history.get(head.revision)) };
                    if (forReport === true) result.organisationName = resolveOrganisation(snapshot.tenantAggregate, context.scope).displayName;
                }
                ncscAccess(snapshot, context, 'assessment.read', now());
                const event = ncsc.audit.createEvent(context, { action: 'assessment.read', module: NCSC_MODULE, result: 'succeeded' });
                await ncsc.audit.writeEvent(event);
                ncscAccess(snapshot, context, 'assessment.read', now());
                return freeze(result);
            });
        } catch (error) { throw ncscError(error); }
    }
    // Runs on the submit transaction, so a failed enqueue fails the submit. RLS
    // shows only the signed-in subject's starter scopes; a scope that is not an
    // activated starter account of this subject has no recipient and queues nothing.
    async function enqueueSubmitEmails(tx, version, amended = false) {
        const e = version.envelope;
        const found = await tx.query('SELECT account_id FROM nofries.dashboard_starter_scopes WHERE tenant_id = $1 AND organisation_id = $2 AND activation IS NOT NULL',
            [e.tenantId, e.organisationId]);
        if (found.rows.length > 1) ncscFail();
        if (!found.rows.length) return;
        const scope = { tenantId: e.tenantId, organisationId: e.organisationId, accountId: found.rows[0].account_id };
        const counts = e.submission.evaluation.countsCompletion, at = version.command.now;
        await outbox.cancelPending(tx, { ...scope, types: ['nudge_unfinished', 'reassess_reminder'] });
        // #948: changing answers is not a new result; only the first seal sends the summary.
        if (!amended) await outbox.enqueue(tx, { ...scope, type: 'result_summary', dedupeKey: version.revisionSha256, notBefore: at,
            params: { assessmentId: e.assessmentId, gapCount: counts.no + counts.partial } });
        // Keyed by revision, never by assessment: a cancelled row keeps its key.
        // A reminder, so only while NOFRIES_LIFECYCLE_REMINDERS_ENABLED is on (#632);
        // the cancel above always runs.
        if (lifecycleReminders) await outbox.enqueue(tx, { ...scope, type: 'reassess_reminder', dedupeKey: version.revisionSha256,
            notBefore: new Date(Date.parse(at) + 90 * 86400000).toISOString(), params: {} });
    }
    // One NCSC write inside the caller's transaction. `options.createContext`
    // pins a new assessment's profile (an amendment keeps its source's profile);
    // `options.amended` marks the sealed step of an amendment (emails; no quota use);
    // `options.approvals` are the reviewer approvals its seal is scored with (#1008).
    async function writeNcsc(tx, context, command, intent, reconcile, options = {}) {
        const snapshot = await ncscLoad(tx, context.scope, 'UPDATE');
        ncscAccess(snapshot, context, 'assessment.write', now());
        const scope = { ...context.scope, assessmentId: command.assessmentId };
        const head = await ncscStore.readHead(tx, scope), receiptRow = await ncscStore.readReceipt(tx, scope, command.idempotencyKey);
        const history = await ncscStore.readHistory(tx, scope, head,
            receiptRow ? [receiptRow.result_revision, command.expectedRevision] : [], snapshot.tenantAggregate);
        const at = now(), decision = ncscAccess(snapshot, context, 'assessment.write', at);
        if (receiptRow) {
            const original = ncscStore.validateReceipt(receiptRow, intent, command.idempotencyKey, history, snapshot.tenantAggregate,
                { amended: options.amended === true });
            if (original.quota !== null) validateQuotaEvidence(original, snapshot);
            assertReceiptIncluded(snapshot, { resultRevisions: original.resultAuthority,
                reserved: original.quota !== null, usage: original.quota?.after ?? null });
            ncscAccess(snapshot, context, 'assessment.write', now());
            return freeze(original.result);
        }
        if (reconcile) ncscFail('ncsc_outcome_ambiguous', 503);
        if (command.action === 'create' && head) ncscFail('ncsc_state_conflict', 409);
        if (command.action !== 'create' && !head) ncscFail('ncsc_not_found', 404);
        // #1163: a draft replaced by a scope change takes no more writes (an older tab gets 409 and re-reads).
        if (command.action !== 'create') {
            await bindSuccessionScope(tx, context);
            if (await successorOf(tx, context.scope, NCSC_MODULE, command.assessmentId) !== null) ncscFail('ncsc_state_conflict', 409);
        }
        const version = ncscStore.makeVersion(intent, command.idempotencyKey,
            head ? history.get(head.revision) : null, snapshot.tenantAggregate, at,
            options.createContext || createProfileContext(decision.frameworks), options.approvals || []);
        // Every write needs the product to list the assessment's own profile.
        if (!listsNcscProfile(decision.frameworks, storedProfileRef(version.envelope.state.profileRef))) ncscFail('ncsc_access_denied', 403);
        await ncscStore.assertPersistableCandidate(tx, version);
        // The live assessment is edited in place: an amendment's sealed step
        // records no assessment_runs use (only a first submission counts).
        if (command.action === 'submit' && options.amended !== true &&
            await recentSubmissions(tx, context.scope, at) >= SUBMISSIONS_PER_DAY) ncscFail('ncsc_quota_exceeded', 409);
        const quota = command.action === 'submit' && options.amended !== true
            ? await selectQuota(snapshot, context, command, decision, version, at) : null;
        // Policy I/O must not let elapsed identity, membership or product
        // authority reach the first assessment write.
        ncscAccess(snapshot, context, 'assessment.write', now());
        const next = detach(snapshot);
        if (quota) next.usage = next.usage.map(row => row.grantId === quota.after.grantId ? quota.after : row);
        const event = ncsc.audit.createEvent(context, { action: 'assessment.write', module: NCSC_MODULE, result: 'succeeded' });
        const receiptValue = ncscStore.makeReceipt(intent, command.idempotencyKey, version, revisionVector(snapshot), revisionVector(next), quota, event);
        await ncscStore.appendVersion(tx, version);
        await ncscStore.moveHead(tx, version);
        if (quota) await dataStorage.updateUsage(tx, quota.after);
        if (lifecycleEmail && command.action === 'submit') await enqueueSubmitEmails(tx, version, options.amended === true);
        await ncscStore.insertReceipt(tx, receiptValue);
        const finalAt = now();
        const finalDecision = ncscAccess(snapshot, context, 'assessment.write', finalAt);
        if (quota && (finalDecision.product.grantId !== quota.policy.productGrantId ||
            quota.productGrant.validFrom > finalAt ||
            !(quota.policy.validFrom <= finalAt && finalAt < quota.policy.validUntil))) ncscFail('ncsc_access_denied', 403);
        return freeze(receiptValue.result);
    }
    // A commit whose outcome is unknown is retried once in reconcile mode, which
    // only replays stored receipts and never writes again.
    async function withNcscRecovery(tenantId, work) {
        const attempt = reconcile => database.withTenantTransaction(tenantId, tx => work(tx, reconcile));
        try { return await attempt(false); }
        catch (error) {
            if (!['postgres_commit_failed', 'postgres_rollback_failed'].includes(error.code)) throw ncscError(error);
            try { return await attempt(true); }
            catch (recovery) {
                if (recovery instanceof NcscAssessmentError && recovery.code === 'ncsc_access_denied') throw recovery;
                throw new NcscAssessmentError('ncsc_outcome_ambiguous', 503);
            }
        }
    }
    async function executeNcscAssessment(contextInput, input) {
        let context, command, intent;
        try {
            context = ncscReady(contextInput); command = normaliseNcscCommand(input);
            intent = ncscStore.stableIntent(context, command);
        } catch (error) { throw ncscError(error); }
        return withNcscRecovery(context.scope.tenantId, (tx, reconcile) => writeNcsc(tx, context, command, intent, reconcile));
    }
    // #948 live assessment. In one transaction: seal a new assessment with the
    // superseded one's scope, profile and answers plus the changes (create, save
    // and submit, each with its own receipt and its audit event but no quota use), then
    // record the succession. A retry with the same key replays the receipts; a
    // superseded source returns 409 so the caller re-reads the current one.
    async function amendNcscAssessment(contextInput, input) {
        let context, amend;
        try { context = ncscReady(contextInput); amend = normaliseNcscAmend(input); }
        catch (error) { throw ncscError(error); }
        return withNcscRecovery(context.scope.tenantId, async (tx, reconcile) => {
            const snapshot = await ncscLoad(tx, context.scope, 'UPDATE');
            const decision = ncscAccess(snapshot, context, 'assessment.write', now());
            await bindSuccessionScope(tx, context);
            const sourceScope = { ...context.scope, assessmentId: amend.supersedesAssessmentId };
            const head = await ncscStore.readHead(tx, sourceScope);
            if (!head) ncscFail('ncsc_not_found', 404);
            const source = (await ncscStore.readHistory(tx, sourceScope, head, [], snapshot.tenantAggregate)).get(head.revision);
            const successor = await successorOf(tx, context.scope, NCSC_MODULE, amend.supersedesAssessmentId);
            const replay = successor === amend.assessmentId;
            if (successor !== null && !replay) ncscFail('ncsc_state_conflict', 409);
            // #1163: an unsealed draft can change its scope only; its answers save as usual.
            const draft = source.envelope.state.status !== 'submitted';
            if (draft && (!['created', 'in-progress'].includes(source.envelope.state.status) ||
                !amend.payload.scopePopulation || amend.payload.responses.length)) ncscFail('ncsc_state_conflict', 409);
            if (!replay) {
                if (reconcile) ncscFail('ncsc_outcome_ambiguous', 503);
                if (head.revision !== amend.expectedRevision) ncscFail('ncsc_revision_conflict', 409);
                if (await recentAmendments(tx, context.scope) >= AMENDMENTS_PER_DAY) ncscFail('ncsc_quota_exceeded', 409);
            }
            const profileContext = readableNcscProfileContext(source.envelope.state.profileRef);
            if (!profileContext) ncscFail();
            // Like every write, an amendment needs the product to list the assessment's own profile.
            if (!listsNcscProfile(decision.frameworks, storedProfileRef(source.envelope.state.profileRef))) ncscFail('ncsc_access_denied', 403);
            const detail = ncscStore.projectNcscDetail(source);
            const answers = new Map(detail.responses.map(row => [row.itemId,
                { itemId: row.itemId, optionId: row.optionId, rationale: row.rationale && { text: row.rationale.text } }]));
            const changedItems = [];
            for (const change of amend.payload.responses) {
                const before = answers.get(change.itemId);
                if (!before) ncscFail('ncsc_input_invalid', 400);
                if (before.optionId !== change.optionId || (before.rationale?.text ?? null) !== (change.rationale?.text ?? null)) changedItems.push(change.itemId);
                answers.set(change.itemId, change);
            }
            const scopePopulation = amend.payload.scopePopulation ?? detail.scopePopulation;
            const scopeChanged = scopePopulation.description !== detail.scopePopulation.description;
            if (!changedItems.length && !scopeChanged) ncscFail('ncsc_input_invalid', 400);
            // #1008 step 2: reviews decided before now carry into the seal. An approved
            // Not applicable answer kept with its reason is scored as approved; a rejected
            // one goes back to needing an answer, as I don't know, unless this change
            // gives it that rejected reason again. A replay finds the same answers sealed.
            let approvals = [], reset = [];
            if (draft) { /* nothing is sealed, so no reviews carry */ } else if (replay) {
                const scope = { ...context.scope, assessmentId: amend.assessmentId }, sealedHead = await ncscStore.readHead(tx, scope);
                const sealed = sealedHead && (await ncscStore.readHistory(tx, scope, sealedHead, [], snapshot.tenantAggregate)).get(sealedHead.revision);
                const after = new Map((sealed ? sealed.envelope.state.responses : []).map(row => [row.itemId, row]));
                reset = [...answers.values()].filter(row => row.rationale && !changedItems.includes(row.itemId) &&
                    after.get(row.itemId)?.optionId === 'unknown').map(row => row.itemId);
            } else if (naReviewScoring) {
                const before = now();
                const carried = review.carriedReviews(amend.supersedesAssessmentId,
                    review.claimedNotApplicable(source.envelope, profileContext.questionIds),
                    await reviewRows(tx, context.scope, amend.supersedesAssessmentId, before), answers, before,
                    profileContext.approvesNotApplicable === true, sealedApprovals(source.envelope));
                if (carried.rejected.some(itemId => amend.payload.responses.some(row => row.itemId === itemId) ||
                    !profileContext.profile.questions.find(row => row.id === itemId).responseOptionIds.includes('unknown'))) {
                    ncscFail('ncsc_not_applicable_rejected', 409);
                }
                approvals = carried.decisions; reset = carried.rejected;
            }
            for (const itemId of reset) {
                answers.set(itemId, { itemId, optionId: 'unknown', rationale: null });
                changedItems.push(itemId);
            }
            const responses = [...answers.values()].sort((a, b) => a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0);
            // Copied answers can exceed one save request's size (they may have been
            // saved in several requests), so they are saved in bounded, deterministic
            // batches: the same source and change always give the same steps.
            const batches = [];
            let batch = [], bytes = 0;
            for (const response of responses) {
                const size = Buffer.byteLength(JSON.stringify(response), 'utf8');
                if (batch.length && bytes + size > AMEND_SAVE_BYTES) { batches.push(batch); batch = []; bytes = 0; }
                batch.push(response); bytes += size;
            }
            if (batch.length) batches.push(batch);
            const steps = [
                { action: 'create', key: '.c', expectedRevision: null, payload: { scopePopulation: { description: scopePopulation.description } } },
                ...batches.map((part, index) => ({ action: 'save', key: '.s' + (index ? index + 1 : ''), expectedRevision: index, payload: { responses: part } })),
                ...(draft ? [] : [{ action: 'submit', key: '.u', expectedRevision: batches.length, payload: {} }])];
            let result;
            for (const step of steps) {
                const command = normaliseNcscCommand({ assessmentId: amend.assessmentId, action: step.action,
                    idempotencyKey: amend.idempotencyKey + step.key, expectedRevision: step.expectedRevision, payload: step.payload });
                result = await writeNcsc(tx, context, command, ncscStore.stableIntent(context, command), reconcile,
                    { createContext: profileContext, amended: true, ...(step.action === 'submit' ? { approvals } : {}) });
            }
            if (!replay) {
                const inserted = await tx.query(`INSERT INTO nofries.dashboard_assessment_successions
                    (tenant_id, organisation_id, module_id, assessment_id, supersedes_assessment_id, recorded_at, recorded_by)
                    VALUES ($1, $2, $3, $4, $5, date_trunc('milliseconds', clock_timestamp()), $6)`, [context.scope.tenantId,
                    context.scope.organisationId, NCSC_MODULE, amend.assessmentId, amend.supersedesAssessmentId, context.identity.subjectKey]);
                if (inserted.rowCount !== 1) ncscFail();
                // Answer age (0042): each changed answer is new as of this assessment.
                if (changedItems.length) await recordAnswerEvents(tx, context, NCSC_MODULE, amend.assessmentId, 'changed', changedItems);
            }
            ncscAccess(snapshot, context, 'assessment.write', now());
            return freeze({ schemaVersion: 1, action: 'amend', supersedesAssessmentId: amend.supersedesAssessmentId,
                assessment: result.assessment });
        });
    }
    // #948 live view. Reads are fully validated through the store like any other
    // read; SQL only chooses which assessments to read.
    async function readNcscLive(contextInput, input) {
        try {
            const context = ncscReady(contextInput), selector = normaliseNcscLiveSelector(input);
            return await database.withTenantTransaction(context.scope.tenantId, async tx => {
                const snapshot = await ncscLoad(tx, context.scope, 'SHARE');
                ncscAccess(snapshot, context, 'assessment.read', now());
                await bindSuccessionScope(tx, context);
                const sealedBy = new Map();
                const detailOf = async assessmentId => {
                    const scope = { ...context.scope, assessmentId };
                    const head = await ncscStore.readHead(tx, scope);
                    if (!head) ncscFail();
                    const version = (await ncscStore.readHistory(tx, scope, head, [], snapshot.tenantAggregate)).get(head.revision);
                    sealedBy.set(assessmentId, version.envelope.state.updatedBy);
                    return ncscStore.projectNcscDetail(version);
                };
                const currentId = await liveHead(tx, context.scope, true);
                let result;
                if (selector.view === 'current') {
                    const current = currentId === null ? null : await detailOf(currentId);
                    const draftId = await liveHead(tx, context.scope, false, current ? current.updatedAt : null);
                    let draft = null;
                    if (draftId !== null) {
                        const scope = { ...context.scope, assessmentId: draftId }, head = await ncscStore.readHead(tx, scope);
                        draft = ncscStore.projectNcscSummary((await ncscStore.readHistory(tx, scope, head, [], snapshot.tenantAggregate)).get(head.revision));
                    }
                    result = { schemaVersion: 1, current, draft,
                        answeredAt: current ? await answeredAt(tx, context.scope, NCSC_MODULE, current, detailOf) : null };
                } else if (selector.view === 'trend') {
                    const current = currentId === null ? null : await detailOf(currentId);
                    const points = [];
                    for (const id of current ? await trendIds(tx, context.scope, current.updatedAt, current.profileRef) : []) {
                        const point = trendPoint(id === currentId ? current : await detailOf(id), current.profileRef);
                        if (point) points.push(point);
                    }
                    result = { schemaVersion: 1, points: points.reverse() };
                } else {
                    // The chain from the current assessment, or from `before` when it is a link of that chain.
                    let id = currentId;
                    if (selector.before !== null) {
                        // Any link of this organisation's NCSC chains: the current head, or an
                        // assessment that supersedes another. No distance limit, so every page
                        // the previous one advertised stays reachable.
                        if (selector.before !== currentId && (await predecessorOf(tx, context.scope, selector.before)) === null) ncscFail('ncsc_not_found', 404);
                        id = selector.before;
                    }
                    const changes = [];
                    let later = id === null ? null : await detailOf(id), more = false;
                    while (later) {
                        const earlierId = await predecessorOf(tx, context.scope, later.assessmentId);
                        if (earlierId === null) break;
                        if (changes.length === HISTORY_PAGE) { more = true; break; }
                        const earlier = await detailOf(earlierId);
                        // #1163: a draft replaced by a scope change is not a change of the live answers.
                        if (earlier.status !== 'submitted') break;
                        changes.push(answerChange(earlier, later, sealedBy.get(later.assessmentId) === context.identity.subjectKey));
                        later = earlier;
                    }
                    result = { schemaVersion: 1, changes, more };
                }
                ncscAccess(snapshot, context, 'assessment.read', now());
                const event = ncsc.audit.createEvent(context, { action: 'assessment.read', module: NCSC_MODULE, result: 'succeeded' });
                await ncsc.audit.writeEvent(event);
                ncscAccess(snapshot, context, 'assessment.read', now());
                return freeze(result);
            });
        } catch (error) { throw ncscError(error); }
    }
    // The newest head of this organisation that nothing supersedes: sealed, or
    // (for the first pass) unsealed and newer than `after`.
    async function liveHead(tx, scope, sealed, after = null) {
        const found = await tx.query(`SELECT h.assessment_id FROM nofries.dashboard_ncsc_assessments h
            JOIN nofries.dashboard_ncsc_assessment_revisions r ON r.tenant_id = h.tenant_id AND r.organisation_id = h.organisation_id
                AND r.assessment_id = h.assessment_id AND r.revision = h.revision
            WHERE h.tenant_id = $1 AND h.organisation_id = $2 AND (r.payload #>> '{state,status}' = 'submitted') = $3
                AND ($4::text IS NULL OR r.payload #>> '{state,updatedAt}' > $4)
                AND NOT EXISTS (SELECT 1 FROM nofries.dashboard_assessment_successions s WHERE s.tenant_id = h.tenant_id
                    AND s.organisation_id = h.organisation_id AND s.module_id = $5 AND s.supersedes_assessment_id = h.assessment_id)
            ORDER BY r.payload #>> '{state,updatedAt}' DESC, h.assessment_id COLLATE "C" DESC LIMIT 1`,
        [scope.tenantId, scope.organisationId, sealed, after, NCSC_MODULE]);
        return found.rows.length ? identifier(found.rows[0].assessment_id) : null;
    }
    async function predecessorOf(tx, scope, assessmentId) {
        const found = await tx.query(`SELECT supersedes_assessment_id FROM nofries.dashboard_assessment_successions
            WHERE tenant_id = $1 AND organisation_id = $2 AND module_id = $3 AND assessment_id = $4`,
        [scope.tenantId, scope.organisationId, NCSC_MODULE, assessmentId]);
        if (found.rows.length > 1) ncscFail();
        return found.rows.length ? identifier(found.rows[0].supersedes_assessment_id) : null;
    }
    function answerChange(earlier, later, byYou) {
        const before = new Map(earlier.responses.map(row => [row.itemId, row]));
        const answers = later.responses.filter(row => {
            const old = before.get(row.itemId);
            return !old || old.optionId !== row.optionId || (old.rationale?.text ?? null) !== (row.rationale?.text ?? null);
        }).map(row => ({ itemId: row.itemId, from: before.get(row.itemId)?.optionId ?? null, to: row.optionId }));
        return { assessmentId: later.assessmentId, supersedesAssessmentId: earlier.assessmentId,
            changedAt: later.submission.submittedAt, byYou, answers,
            scopeChanged: earlier.scopePopulation.description !== later.scopePopulation.description };
    }
    // #948 extras: confirm answers of the current assessment as still true. No
    // assessment changes; each answer gets a 'confirmed' event (0042).
    async function confirmNcscAnswers(contextInput, input) {
        try {
            const context = ncscReady(contextInput), confirm = normaliseNcscConfirm(input);
            return await database.withTenantTransaction(context.scope.tenantId, async tx => {
                const snapshot = await ncscLoad(tx, context.scope, 'UPDATE');
                const decision = ncscAccess(snapshot, context, 'assessment.write', now());
                await bindSuccessionScope(tx, context);
                if (await liveHead(tx, context.scope, true) !== confirm.assessmentId) ncscFail('ncsc_state_conflict', 409);
                const scope = { ...context.scope, assessmentId: confirm.assessmentId }, head = await ncscStore.readHead(tx, scope);
                if (!head) ncscFail();
                const version = (await ncscStore.readHistory(tx, scope, head, [], snapshot.tenantAggregate)).get(head.revision);
                // Like every write, a confirmation needs the product to list the assessment's own profile.
                if (!listsNcscProfile(decision.frameworks, storedProfileRef(version.envelope.state.profileRef))) ncscFail('ncsc_access_denied', 403);
                const current = ncscStore.projectNcscDetail(version);
                const known = new Set(current.responses.map(row => row.itemId));
                if (confirm.itemIds.some(itemId => !known.has(itemId))) ncscFail('ncsc_input_invalid', 400);
                if (await recentConfirmations(tx, context.scope) + confirm.itemIds.length > CONFIRMATIONS_PER_DAY) ncscFail('ncsc_quota_exceeded', 409);
                const confirmedAt = await recordAnswerEvents(tx, context, NCSC_MODULE, confirm.assessmentId, 'confirmed', confirm.itemIds);
                ncscAccess(snapshot, context, 'assessment.write', now());
                await ncsc.audit.writeEvent(ncsc.audit.createEvent(context, { action: 'assessment.write', module: NCSC_MODULE, result: 'succeeded' }));
                ncscAccess(snapshot, context, 'assessment.write', now());
                return freeze({ schemaVersion: 1, action: 'confirm', assessmentId: confirm.assessmentId, confirmedAt, itemIds: [...confirm.itemIds] });
            });
        } catch (error) { throw ncscError(error); }
    }
    // Pack reviews use assessment authority but never confirm or amend the check.
    async function reviewedAnswers(contextInput, input, save) {
        try {
            const context = ncscReady(contextInput);
            const command = save ? normaliseReviewedAnswer(input) : normaliseNcscSelector(input);
            const action = save ? 'assessment.write' : 'assessment.read';
            return await database.withTenantTransaction(context.scope.tenantId, async tx => {
                const snapshot = await ncscLoad(tx, context.scope, save ? 'UPDATE' : 'SHARE');
                const decision = ncscAccess(snapshot, context, action, now());
                await bindSuccessionScope(tx, context);
                const scope = { ...context.scope, assessmentId: command.assessmentId };
                if (await liveHead(tx, scope, true) !== command.assessmentId) ncscFail('ncsc_state_conflict', 409);
                const head = await ncscStore.readHead(tx, scope);
                const version = (await ncscStore.readHistory(tx, scope, head, [], snapshot.tenantAggregate)).get(head.revision);
                if (!listsNcscProfile(decision.frameworks, storedProfileRef(version.envelope.state.profileRef))) ncscFail('ncsc_access_denied', 403);
                const detail = ncscStore.projectNcscDetail(version);
                const pack = require('../reporting/questionnaireAnswerPack').buildQuestionnaireAnswerPack(detail);
                if (!pack.supported) ncscFail('ncsc_state_conflict', 409);
                const keys = [scope.tenantId, scope.organisationId];
                const drafts = await tx.query(`WITH latest AS (
                    SELECT DISTINCT ON (item_id) tenant_id, organisation_id, item_id, version, wording_version, assessment_id,
                    revision_sha256, submitted_at, source_question_id, question, original_answer, source_status,
                    follow_up, answer, reviewed_at FROM nofries.dashboard_reviewed_answers
                    WHERE tenant_id=$1 AND organisation_id=$2 AND item_id=ANY($3::text[])
                    ORDER BY item_id, version DESC)
                    SELECT latest.*, origin.reviewed_at AS wording_reviewed_at, origin.submitted_at AS wording_submitted_at
                    FROM latest LEFT JOIN nofries.dashboard_reviewed_answers origin
                        ON origin.tenant_id=latest.tenant_id AND origin.organisation_id=latest.organisation_id
                        AND origin.item_id=latest.item_id AND origin.version=latest.wording_version`, [...keys, pack.items.map(item => item.id)]);
                const answers = drafts.rows.map(row => ({
                    id: row.item_id, version: row.version, question: row.question, answer: row.answer,
                    sourceQuestionId: row.source_question_id, sourceAssessmentId: row.assessment_id,
                    sourceRevisionSha256: row.revision_sha256, submittedAt: new Date(row.submitted_at).toISOString(),
                    reviewedAt: new Date(row.reviewed_at).toISOString(), status: row.source_status,
                    originalAnswer: row.original_answer, followUp: row.follow_up,
                    wordingVersion: row.wording_version,
                    wordingReviewedAt: row.wording_reviewed_at && new Date(row.wording_reviewed_at).toISOString(),
                    wordingSubmittedAt: row.wording_submitted_at && new Date(row.wording_submitted_at).toISOString()
                }));
                if (save) {
                    const item = pack.items.find(row => row.id === command.id);
                    if (!item) ncscFail('ncsc_input_invalid', 400);
                    const previous = answers.find(row => row.id === command.id);
                    if (command.revisionSha256 !== detail.revisionSha256 || command.expectedVersion !== (previous?.version || 0))
                        ncscFail('ncsc_revision_conflict', 409);
                    if (command.reuse && (!previous || previous.question !== item.question || previous.sourceQuestionId !== item.sourceQuestionId))
                        ncscFail('ncsc_state_conflict', 409);
                    const recent = await tx.query(`SELECT count(*)::integer AS count FROM nofries.dashboard_reviewed_answers
                        WHERE tenant_id=$1 AND organisation_id=$2 AND reviewed_at > clock_timestamp() - interval '1 day'`, keys);
                    if (integer(recent.rows[0].count) >= REVIEWS_PER_DAY) ncscFail('ncsc_quota_exceeded', 409);
                    const inserted = await tx.query(`INSERT INTO nofries.dashboard_reviewed_answers
                        (tenant_id, organisation_id, item_id, version, assessment_id, revision, revision_sha256, submitted_at,
                         source_question_id, question, original_answer, source_status, follow_up, answer, reviewed_by, wording_version)
                        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
                    [...keys, item.id, command.expectedVersion + 1, detail.assessmentId, detail.revision, detail.revisionSha256,
                        detail.submission.submittedAt, item.sourceQuestionId, item.question, item.answer, item.status, item.followUp,
                        command.answer, context.identity.subjectKey, command.reuse ? previous.wordingVersion || previous.version : null]);
                    if (inserted.rowCount !== 1) ncscFail();
                }
                ncscAccess(snapshot, context, action, now());
                await ncsc.audit.writeEvent(ncsc.audit.createEvent(context, { action, module: NCSC_MODULE, result: 'succeeded' }));
                ncscAccess(snapshot, context, action, now());
                return freeze({ schemaVersion: 1, assessmentId: detail.assessmentId, revisionSha256: detail.revisionSha256,
                    ...(save ? { saved: command.id, version: command.expectedVersion + 1 } : { answers }) });
            });
        } catch (error) { throw ncscError(error); }
    }
    // #1008: the Not applicable answers of one submitted assessment, each with its
    // reason and the latest review that names that same reason (0044).
    async function readNcscApplicability(contextInput, input) {
        try {
            const context = ncscReady(contextInput), selector = normaliseNcscSelector(input);
            return await database.withTenantTransaction(context.scope.tenantId, async tx => {
                const snapshot = await ncscLoad(tx, context.scope, 'SHARE');
                ncscAccess(snapshot, context, 'assessment.read', now());
                await bindSuccessionScope(tx, context);
                const { claims } = await reviewSource(tx, context, snapshot, selector.assessmentId);
                const result = review.projectApplicabilityReview(selector.assessmentId, claims,
                    await reviewRows(tx, context.scope, selector.assessmentId), context.identity.subjectKey);
                ncscAccess(snapshot, context, 'assessment.read', now());
                await ncsc.audit.writeEvent(ncsc.audit.createEvent(context, { action: 'assessment.read', module: NCSC_MODULE, result: 'succeeded' }));
                ncscAccess(snapshot, context, 'assessment.read', now());
                return result;
            });
        } catch (error) { throw ncscError(reviewError(error)); }
    }
    // #1008: an authorised editor (assessment.write) approves or rejects one Not
    // applicable answer. Insert-only; the database stamps when and RLS binds who.
    async function decideNcscApplicability(contextInput, input) {
        try {
            const context = ncscReady(contextInput), command = normaliseNcscApplicabilityDecision(input);
            return await database.withTenantTransaction(context.scope.tenantId, async tx => {
                const snapshot = await ncscLoad(tx, context.scope, 'UPDATE');
                const decision = ncscAccess(snapshot, context, 'assessment.write', now());
                await bindSuccessionScope(tx, context);
                const { claims, profileRef } = await reviewSource(tx, context, snapshot, command.assessmentId);
                // Like every write, a decision needs the product to list the assessment's own profile.
                if (!listsNcscProfile(decision.frameworks, profileRef)) ncscFail('ncsc_access_denied', 403);
                const claim = review.selectDecisionClaim(claims, command);
                const recent = await tx.query(`SELECT count(*)::integer AS count FROM nofries.dashboard_applicability_reviews
                    WHERE tenant_id = $1 AND organisation_id = $2 AND decided_at > clock_timestamp() - interval '1 day'`,
                [context.scope.tenantId, context.scope.organisationId]);
                if (integer(recent.rows[0].count) >= REVIEWS_PER_DAY) ncscFail('ncsc_quota_exceeded', 409);
                const inserted = await tx.query(`INSERT INTO nofries.dashboard_applicability_reviews
                    (tenant_id, organisation_id, module_id, assessment_id, item_id, rationale_sha256, decision, decided_at, decided_by)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, date_trunc('milliseconds', clock_timestamp()), $8) RETURNING decided_at`,
                [context.scope.tenantId, context.scope.organisationId, NCSC_MODULE, command.assessmentId, claim.itemId,
                    claim.rationaleSha256, command.decision, context.identity.subjectKey]);
                if (inserted.rowCount !== 1) ncscFail();
                ncscAccess(snapshot, context, 'assessment.write', now());
                await ncsc.audit.writeEvent(ncsc.audit.createEvent(context, { action: 'assessment.write', module: NCSC_MODULE, result: 'succeeded' }));
                ncscAccess(snapshot, context, 'assessment.write', now());
                return freeze({ schemaVersion: 1, action: 'applicability', assessmentId: command.assessmentId, itemId: claim.itemId,
                    decision: command.decision, decidedAt: new Date(inserted.rows[0].decided_at).toISOString() });
            });
        } catch (error) { throw ncscError(reviewError(error)); }
    }
    async function reviewSource(tx, context, snapshot, assessmentId) {
        const scope = { ...context.scope, assessmentId }, head = await ncscStore.readHead(tx, scope);
        if (!head) ncscFail('ncsc_not_found', 404);
        const version = (await ncscStore.readHistory(tx, scope, head, [], snapshot.tenantAggregate)).get(head.revision);
        const profile = readableNcscProfileContext(version.envelope.state.profileRef);
        if (!profile) ncscFail();
        return { claims: review.claimedNotApplicable(version.envelope, profile.questionIds), profileRef: profile.profileRef };
    }
    async function reviewRows(tx, scope, assessmentId, before = null) {
        // The latest decision per item (made before `before`, when given), chosen
        // before the bound, so retained history never hides it.
        const found = await tx.query(`SELECT DISTINCT ON (item_id) item_id, rationale_sha256, decision, decided_at, decided_by
            FROM nofries.dashboard_applicability_reviews WHERE tenant_id = $1 AND organisation_id = $2 AND module_id = $3
            AND assessment_id = $4 AND ($5::timestamptz IS NULL OR decided_at < $5::timestamptz)
            ORDER BY item_id, decided_at DESC LIMIT 1000`, [scope.tenantId, scope.organisationId, NCSC_MODULE, assessmentId, before]);
        return found.rows.map(row => ({ itemId: identifier(row.item_id), rationaleSha256: row.rationale_sha256, decision: row.decision,
            decidedAt: new Date(row.decided_at).toISOString(), decidedBy: subject(row.decided_by) }));
    }
    function reviewError(error) {
        return error instanceof review.ApplicabilityReviewError ? new NcscAssessmentError(error.code, error.statusCode) : error;
    }
    // One row per answer, stamped by the database; returns the stamp.
    async function recordAnswerEvents(tx, context, moduleId, assessmentId, kind, itemIds) {
        const inserted = await tx.query(`INSERT INTO nofries.dashboard_answer_events
            (tenant_id, organisation_id, module_id, item_id, kind, assessment_id, occurred_at, recorded_by)
            SELECT $1, $2, $3, item, $4, $5, date_trunc('milliseconds', clock_timestamp()), $6 FROM unnest($7::text[]) AS item
            RETURNING occurred_at`, [context.scope.tenantId, context.scope.organisationId, moduleId, kind, assessmentId,
            context.identity.subjectKey, itemIds]);
        if (inserted.rowCount !== itemIds.length) ncscFail();
        return new Date(inserted.rows[0].occurred_at).toISOString();
    }
    async function recentConfirmations(tx, scope) {
        const found = await tx.query(`SELECT count(*)::integer AS count FROM nofries.dashboard_answer_events
            WHERE tenant_id = $1 AND organisation_id = $2 AND kind = 'confirmed' AND occurred_at > clock_timestamp() - interval '1 day'`,
        [scope.tenantId, scope.organisationId]);
        return integer(found.rows[0].count);
    }
    // When each answer of the current assessment was last changed or confirmed:
    // the newest event against this chain, else the chain's first seal.
    async function answeredAt(tx, scope, moduleId, current, detailOf) {
        const found = await tx.query(`WITH RECURSIVE chain(assessment_id, depth) AS (
                SELECT $4::text, 0
                UNION ALL SELECT s.supersedes_assessment_id, c.depth + 1 FROM chain c
                    JOIN nofries.dashboard_assessment_successions s ON s.tenant_id = $1 AND s.organisation_id = $2
                        AND s.module_id = $3 AND s.assessment_id = c.assessment_id
                    -- #1163: only sealed links; a draft replaced by a scope change ends the chain.
                    JOIN nofries.dashboard_ncsc_assessments h ON h.tenant_id = $1 AND h.organisation_id = $2
                        AND h.assessment_id = s.supersedes_assessment_id
                    JOIN nofries.dashboard_ncsc_assessment_revisions r ON r.tenant_id = h.tenant_id AND r.organisation_id = h.organisation_id
                        AND r.assessment_id = h.assessment_id AND r.revision = h.revision AND r.payload #>> '{state,status}' = 'submitted'
                    WHERE c.depth < 100000)
            SELECT (SELECT assessment_id FROM chain ORDER BY depth DESC LIMIT 1) AS root, e.item_id, max(e.occurred_at) AS at
            FROM (SELECT 1) one LEFT JOIN nofries.dashboard_answer_events e ON e.tenant_id = $1 AND e.organisation_id = $2
                AND e.module_id = $3 AND e.assessment_id IN (SELECT assessment_id FROM chain)
            GROUP BY e.item_id`, [scope.tenantId, scope.organisationId, moduleId, current.assessmentId]);
        if (!found.rows.length) ncscFail();
        const rootId = identifier(found.rows[0].root);
        const root = rootId === current.assessmentId ? current : await detailOf(rootId);
        if (!root.submission) ncscFail();
        const latest = new Map(found.rows.filter(row => row.item_id !== null).map(row => [row.item_id, new Date(row.at).toISOString()]));
        return Object.fromEntries(current.responses.map(row => {
            const event = latest.get(row.itemId);
            return [row.itemId, event && Date.parse(event) > Date.parse(root.submission.submittedAt) ? event : root.submission.submittedAt];
        }));
    }
    // The latest sealed NCSC assessment of each of the last TREND_POINTS NZ days
    // with one, within the year before the current one, newest first. Only the
    // current profile is selected, before the day pick and the limit, so another
    // profile's result never hides a day or uses up a point; trendPoint checks
    // the profile again on the validated read.
    async function trendIds(tx, scope, until, profileRef) {
        const found = await tx.query(`SELECT assessment_id FROM (
                SELECT DISTINCT ON (day) h.assessment_id, at, day FROM (
                    SELECT h.assessment_id, (r.payload #>> '{state,updatedAt}')::timestamptz AS at,
                        ((r.payload #>> '{state,updatedAt}')::timestamptz AT TIME ZONE 'Pacific/Auckland')::date AS day
                    FROM nofries.dashboard_ncsc_assessments h
                    JOIN nofries.dashboard_ncsc_assessment_revisions r ON r.tenant_id = h.tenant_id AND r.organisation_id = h.organisation_id
                        AND r.assessment_id = h.assessment_id AND r.revision = h.revision
                    WHERE h.tenant_id = $1 AND h.organisation_id = $2 AND r.payload #>> '{state,status}' = 'submitted'
                        AND r.payload #>> '{state,profileRef,profileId}' = $5 AND r.payload #>> '{state,profileRef,profileVersion}' = $6) h
                WHERE at > $4::timestamptz - interval '365 days' AND at <= $4::timestamptz
                ORDER BY day DESC, at DESC, h.assessment_id COLLATE "C" DESC) d
            ORDER BY day DESC LIMIT $3`, [scope.tenantId, scope.organisationId, TREND_POINTS, until, profileRef.profileId, profileRef.profileVersion]);
        return found.rows.map(row => identifier(row.assessment_id));
    }
    function trendPoint(detail, profileRef) {
        const attainment = detail.submission?.evaluation?.attainment;
        if (JSON.stringify(detail.profileRef) !== JSON.stringify(profileRef) || !attainment || attainment.status !== 'scored') return null;
        const percent = value => typeof value === 'string' && /^\d{1,3}\.\d%$/.test(value) ? Number(value.slice(0, -1)) : null;
        const lower = percent(attainment.lowerDisplay), upper = percent(attainment.upperDisplay);
        if (lower === null || upper === null) return null;
        return { assessmentId: detail.assessmentId, at: detail.submission.submittedAt, lower, upper };
    }
    // 0041 binds succession rows to the selected organisation and signed-in
    // subject. The dashboard request transaction already sets both; a bare
    // tenant transaction gets them from this request's own context. An existing
    // value is never replaced, so a mismatch fails closed under RLS.
    async function bindSuccessionScope(tx, context) {
        await tx.query(`SELECT set_config('nofries.organisation_id', COALESCE(NULLIF(current_setting('nofries.organisation_id', true), ''), $1), true),
            set_config('nofries.subject_key', COALESCE(NULLIF(current_setting('nofries.subject_key', true), ''), $2), true)`,
        [context.scope.organisationId, context.identity.subjectKey]);
    }
    async function successorOf(tx, scope, moduleId, assessmentId) {
        const found = await tx.query(`SELECT assessment_id FROM nofries.dashboard_assessment_successions
            WHERE tenant_id = $1 AND organisation_id = $2 AND module_id = $3 AND supersedes_assessment_id = $4`,
        [scope.tenantId, scope.organisationId, moduleId, assessmentId]);
        if (found.rows.length > 1) ncscFail();
        return found.rows.length ? identifier(found.rows[0].assessment_id) : null;
    }
    // #1580: submit receipts in the 24 hours before this write, by their recorded execution time.
    async function recentSubmissions(tx, scope, at) {
        const found = await tx.query(`SELECT count(*)::integer AS recent_submissions FROM nofries.dashboard_ncsc_assessment_receipts
            WHERE tenant_id = $1 AND organisation_id = $2 AND payload->>'action' = 'submit'
            AND (payload->>'executionAt')::timestamptz > $3::timestamptz - interval '1 day'`, [scope.tenantId, scope.organisationId, at]);
        return integer(found.rows[0].recent_submissions);
    }
    // Database time, like the 0041 stamp it counts.
    async function recentAmendments(tx, scope) {
        const found = await tx.query(`SELECT count(*)::integer AS count FROM nofries.dashboard_assessment_successions
            WHERE tenant_id = $1 AND organisation_id = $2 AND recorded_at > clock_timestamp() - interval '1 day'`,
        [scope.tenantId, scope.organisationId]);
        return integer(found.rows[0].count);
    }

    return Object.freeze({
        readAdmissionSnapshot,
        readAuthoritySnapshot,
        initialiseOrganisation(commandInput, initialInput) {
            return run(null, bootstrap.prepareInitialisation(commandInput, initialInput));
        },
        executeAuthorityCommand(commandInput) {
            const command = normaliseCommand(commandInput);
            if (['organisation.initialise', 'usage.reserve'].includes(command.type)) fail('command_invalid');
            return run(command);
        },
        reserveUsage(commandInput) { return run(normaliseCommand(commandInput, 'usage.reserve')); },
        reserveInitialMembership(commandInput) { return run(normaliseCommand(commandInput, 'usage.reserve'), null, true); },
        listNcscAssessments(context, page) { return ncscRead(context, page, true); },
        readNcscAssessment(context, selector, forReport) { return ncscRead(context, selector, false, forReport); },
        executeNcscAssessment,
        amendNcscAssessment,
        readNcscLive,
        confirmNcscAnswers,
        readReviewedAnswers(context, input) { return reviewedAnswers(context, input, false); },
        saveReviewedAnswer(context, input) { return reviewedAnswers(context, input, true); },
        readNcscApplicability,
        decideNcscApplicability
    });
}

function authoriseUsage(snapshot, command, at, initialMembership = false) {
    const payload = fields(command.payload, ['grantId', 'moduleId', 'limit', 'amount', 'framework']);
    identifier(payload.grantId); integer(payload.amount);
    if (!payload.amount || !own(LIMIT_MODULES, payload.limit) || !LIMIT_MODULES[payload.limit].includes(payload.moduleId)) fail('quota_scope_invalid');
    const scope = normaliseScope(command, false);
    const member = resolveActiveMembership(snapshot.membershipState, snapshot.tenantAggregate, { ...scope, subjectKey: command.actorSubjectKey }, at);
    const permission = payload.limit === 'ai_requests' ? AI_PERMISSIONS[payload.moduleId] : LIMIT_PERMISSIONS[payload.limit];
    const assignment = initialMembership || normalRole(member, permission) ? null : selectAdvisor(snapshot, member, payload.moduleId, permission, at);
    const permissionDecision = initialMembership ? { role: null } : resolvePortalPermission(snapshot.membershipState, snapshot.tenantAggregate,
        { ...scope, subjectKey: command.actorSubjectKey, permission, module: payload.moduleId }, assignment, at);
    const decision = resolveEntitlements(snapshot.entitlementState, snapshot.tenantAggregate, scope, at, snapshot.flags);
    if (permissionDecision.role === 'fractional_advisor' && decision.services.fractional_advisory.enabled !== true) fail('quota_denied', 403);
    const usage = snapshot.usage.find(item => item.grantId === payload.grantId);
    if (!decision.product || decision.product.grantId !== payload.grantId || !decision.modules[payload.moduleId].eligible ||
        !own(decision.product.limits, payload.limit) || !usage || !own(usage.counters, payload.limit) ||
        (payload.limit === 'ai_requests' && snapshot.flags.enabled.ai_drafting !== true)) fail('quota_denied', 403);
    if (payload.limit === 'assessment_runs') {
        const framework = fields(payload.framework, ['profileId', 'version']);
        identifier(framework.profileId); identifier(framework.version);
        if (!decision.frameworks.some(item => item.moduleId === payload.moduleId && item.profileId === framework.profileId &&
            currentFrameworkVersion(item.profileId, item.version) === framework.version)) fail('quota_denied', 403); // #729 alias
    } else if (payload.framework !== null) fail('quota_scope_invalid');
}

module.exports = { DashboardPersistenceError, createPostgresDashboardRepository, SUBMISSIONS_PER_DAY };
