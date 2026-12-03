'use strict';

// /operator: assign or unassign a No Fries consultant for a company (#765 B).
// Same two steps as paid framework access: "approve" computes a witness and
// records a 15-minute approval; "apply" consumes that approval once and runs
// the guarded transaction. Audit records hold a reason code and a digest of
// the display name, never free text.
const { randomUUID } = require('node:crypto');
const { fields, copy, hash, equal, uuid, revision, instant } = require('../appLifecycle/dashboardRuntimeRecords');
const { normaliseSelector, DashboardAdminError } = require('./service');
const { readActionRecord, writeActionRecord } = require('./accountActionsStorage');
const { normaliseCustomerAuthoritySource, inspectCustomerAuthority } = require('./customerAuthorityRecords');
const { subjectHash } = require('../customerSignup/customerAuthority');
const { starterAccountKey } = require('../customerSignup/starterAccountAllocation');
const { AzureStarterAccountStore } = require('../customerSignup/azureStarterAccountStore');
const { APPROVAL_AUTHORITY } = require('./accountActionsMembershipApproval');

const REASONS = Object.freeze(['customer_request', 'onboarding', 'support']);
const SUBJECT = /^[a-f0-9-]{36}:[a-f0-9-]{36}$/;
function fail(status, code) { throw new DashboardAdminError(status, 'dashboard_admin_' + code); }
// Audit records carry a digest of the staff-typed display name, never the text.
function audited(command) {
    const { displayName, ...consultant } = command.consultant;
    return { ...command, consultant: { ...consultant, displayNameSha256: hash(displayName), displayNameLength: displayName.length } };
}
const emailOk = value => typeof value === 'string' && value.length > 3 && value.length <= 254 && value === value.trim() && !/[\s\x00-\x1f\x7f]/u.test(value);
const nameOk = value => typeof value === 'string' && value.length >= 1 && value.length <= 80 && value === value.trim() && !/[\x00-\x1f\x7f-\x9f]/u.test(value);

function createConsultantAssignmentAction(options) {
    const { authorityContainer, auditContainer, readContext, createRepository, clock, identityPolicy } = options;
    const source = normaliseCustomerAuthoritySource(options.source);
    const accounts = options.accountStore || new AzureStarterAccountStore(authorityContainer);
    return async (actor, raw, invocation) => {
        let input;
        try {
            input = fields(copy(raw, 2048), ['selector', 'expectedMembershipRevision', 'confirmationEmail', 'consultantEmail',
                'displayName', 'reasonCode', 'action', 'step', ...(raw?.step === 'apply' ? ['operationId'] : [])]);
            if (!['assign', 'unassign'].includes(input.action) || !['approve', 'apply'].includes(input.step) || !REASONS.includes(input.reasonCode) ||
                !emailOk(input.confirmationEmail) || !emailOk(input.consultantEmail) || !nameOk(input.displayName)) throw new Error();
            input.selector = normaliseSelector(input.selector);
            input.expectedMembershipRevision = revision(input.expectedMembershipRevision);
            input.operationId = input.step === 'approve' ? randomUUID() : uuid(input.operationId);
        } catch (_) { fail(400, 'input_invalid'); }
        const signal = AbortSignal.any([invocation.signal, AbortSignal.timeout(10000)]);
        const selector = input.selector, directory = 'dashboard-admin-consultant-assignment/' + input.operationId + '/';
        const audit = (name, record) => writeActionRecord(auditContainer, directory + name + '.json',
            { schemaVersion: 1, ...record }, { ifNoneMatch: '*' }, AbortSignal.timeout(5000));
        let binding, approval, command, last = null;
        function now() {
            const value = instant(clock());
            if (signal.aborted || last !== null && value < last) fail(503, 'unavailable');
            last = value; return value;
        }
        async function authority(subjectKey, scope) {
            const found = await readActionRecord(authorityContainer, 'customer-subjects/' + subjectHash(subjectKey) + '.json', signal);
            const observed = inspectCustomerAuthority({ source, blobName: 'customer-subjects/' + subjectHash(subjectKey) + '.json', ...found, observedAt: now() },
                { sourceSha256: hash(source), subjectKey, tenantId: scope.tenantId, organisationId: scope.organisationId }, now());
            if (observed.status === 'revoked' || observed.status === 'missing') fail(403, 'access_denied');
            return found.record;
        }
        // The consultant is named by email. To assign, it must be an activated
        // consultant account whose own sign-in record is live. To unassign, the
        // account only has to identify the live row (the repository checks it),
        // so a consultant who has left can still be removed.
        async function consultant() {
            let loaded;
            try { loaded = await accounts.load(starterAccountKey(input.consultantEmail)); } catch (_) { fail(503, 'unavailable'); }
            const account = loaded?.record;
            const subjectKey = account?.activation?.subjectKey ?? account?.identitySubjectKey ?? null;
            if (!account || account.accountType !== 'consultant' || typeof subjectKey !== 'string' || !SUBJECT.test(subjectKey) ||
                String(account.email).toLowerCase() !== input.consultantEmail.toLowerCase()) fail(409, 'conflict');
            let accountId;
            try { accountId = uuid(account.accountId); } catch (_) { fail(409, 'conflict'); }
            if (input.action === 'assign') {
                const own = Array.isArray(account.organisations) ? account.organisations[0] : null;
                if (!account.activation || !own || typeof own.tenantId !== 'string' || typeof own.organisationId !== 'string') fail(409, 'conflict');
                const record = await authority(subjectKey, own);
                if (String(record.email).toLowerCase() !== input.consultantEmail.toLowerCase()) fail(409, 'conflict');
            }
            return { accountId, subjectKey, displayName: input.displayName };
        }
        async function current() {
            now();
            const context = await readContext(actor, selector, { ...invocation, signal });
            if (context.operatorSubjectKey !== actor.subjectKey || context.identityPolicySha256 !== hash(identityPolicy)) fail(403, 'access_denied');
            const record = await authority(selector.subjectKey, selector);
            if (input.confirmationEmail !== record.email || selector.provider !== (source.kind === 'external_starter' ? 'external' : 'legacy')) fail(403, 'access_denied');
            const next = { selector, expectedMembershipRevision: input.expectedMembershipRevision, actorSubjectKey: actor.subjectKey,
                action: input.action, reasonCode: input.reasonCode, operationId: input.operationId, consultant: await consultant() };
            if (command && !equal(command, next)) fail(403, 'access_denied');
            command = next;
            const fresh = { context, authoritySha256: hash(record), sourceSha256: hash(source),
                auditPolicySha256: hash(options.auditPolicy), auditContainer: auditContainer.url };
            if (binding && !equal(binding, fresh)) fail(403, 'access_denied');
            binding = fresh;
            if (approval && (now() < approval.approvedAt || now() >= approval.expiresAt)) fail(403, 'access_denied');
        }
        if (options.readApprovedAction) fail(403, 'access_denied');
        await current();
        const repo = createRepository(current, candidate => equal(candidate, command), binding.context);
        if (input.step === 'approve') {
            const witness = await repo.consultantAssignment(command, null);
            await current();
            const approvedAt = now(), expiresAt = new Date(Date.parse(approvedAt) + 900000).toISOString();
            await audit('approval', { approvalAuthority: APPROVAL_AUTHORITY, command: audited(command), binding, witness, approvedAt, expiresAt });
            return { operationId: command.operationId, approvalExpiresAt: expiresAt, action: command.action, witness };
        }
        try { approval = (await readActionRecord(auditContainer, directory + 'approval.json', signal)).record; }
        catch (error) { if (error.statusCode === 404) fail(403, 'access_denied'); throw error; }
        if (approval.schemaVersion !== 1 || approval.approvalAuthority !== APPROVAL_AUTHORITY || !equal(approval.command, audited(command)) ||
            !equal(approval.binding, binding) || Date.parse(instant(approval.expiresAt)) - Date.parse(instant(approval.approvedAt)) !== 900000) fail(403, 'access_denied');
        await current();
        // The create-only attempt consumes this approval across all processes before any mutation.
        const event = { command: audited(command), approvalSha256: hash(approval), before: approval.witness };
        try { await audit('attempt', { ...event, at: now() }); }
        catch (error) { if (error.statusCode === 409 || error.statusCode === 412) fail(409, 'conflict'); throw error; }
        let result;
        try { result = await repo.consultantAssignment(command, approval.witness); }
        catch (error) {
            const notApplied = error.statusCode === 503 && error.notApplied === 'operator_capability_unbound';
            await audit('outcome', { ...event, outcome: notApplied ? 'not_applied' : error.statusCode === 409 || error.statusCode === 403 ? 'refused' : 'uncertain',
                ...(notApplied ? { code: error.notApplied } : {}), at: instant(clock()) });
            throw error;
        }
        await audit('outcome', { ...event, result, outcome: 'succeeded', at: instant(clock()) });
        return { operationId: command.operationId, outcome: 'succeeded', ...result };
    };
}
module.exports = { createConsultantAssignmentAction, REASONS };
