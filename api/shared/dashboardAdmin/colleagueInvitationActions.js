'use strict';

// /operator: add a colleague to a company, cancel an unused invitation or remove a
// colleague who has joined (#1397).
// Same two steps as the Datto site link: "approve" computes a witness and records a
// 15-minute approval; "apply" consumes that approval once and writes the row. Audit
// records hold a digest of the colleague's email, never the address.
const { randomUUID } = require('node:crypto');
const { fields, copy, hash, equal, uuid, revision, instant } = require('../appLifecycle/dashboardRuntimeRecords');
const { normaliseSelector, DashboardAdminError } = require('./service');
const { readActionRecord, writeActionRecord } = require('./accountActionsStorage');
const { normaliseCustomerAuthoritySource, inspectCustomerAuthority } = require('./customerAuthorityRecords');
const { subjectHash } = require('../customerSignup/customerAuthority');
const { APPROVAL_AUTHORITY } = require('./accountActionsMembershipApproval');
const { colleagueEmail, ROLES } = require('../colleagueInvitations/colleagueIds');

const REASONS = Object.freeze(['customer_request', 'onboarding', 'support']);
function fail(status, code) { throw new DashboardAdminError(status, 'dashboard_admin_' + code); }
const emailOk = value => typeof value === 'string' && value.length > 3 && value.length <= 254 && value === value.trim() && !/[\s\x00-\x1f\x7f]/u.test(value);
function audited(command) {
    const { email, ...colleague } = command.colleague;
    return { ...command, colleague: { ...colleague, emailSha256: hash(email) } };
}

function createColleagueInvitationAction(options) {
    const { authorityContainer, auditContainer, readContext, createRepository, clock, identityPolicy } = options;
    const source = normaliseCustomerAuthoritySource(options.source);
    return async (actor, raw, invocation) => {
        let input;
        try {
            input = fields(copy(raw, 2048), ['selector', 'expectedMembershipRevision', 'confirmationEmail', 'colleagueEmail', 'reasonCode',
                'action', 'step', ...(raw?.action === 'add' ? ['role'] : []), ...(raw?.step === 'apply' ? ['operationId'] : [])]);
            input.colleagueEmail = colleagueEmail(input.colleagueEmail);
            if (!['add', 'cancel', 'remove'].includes(input.action) || !['approve', 'apply'].includes(input.step) || !REASONS.includes(input.reasonCode) ||
                !emailOk(input.confirmationEmail) || !input.colleagueEmail || input.action === 'add' && !ROLES.includes(input.role)) throw new Error();
            input.selector = normaliseSelector(input.selector);
            input.expectedMembershipRevision = revision(input.expectedMembershipRevision);
            input.operationId = input.step === 'approve' ? randomUUID() : uuid(input.operationId);
        } catch (_) { fail(400, 'input_invalid'); }
        const signal = AbortSignal.any([invocation.signal, AbortSignal.timeout(10000)]);
        const selector = input.selector, directory = 'dashboard-admin-colleague-invitation/' + input.operationId + '/';
        const audit = (name, record) => writeActionRecord(auditContainer, directory + name + '.json',
            { schemaVersion: 1, ...record }, { ifNoneMatch: '*' }, AbortSignal.timeout(5000));
        const blobName = 'customer-subjects/' + subjectHash(selector.subjectKey) + '.json';
        const colleague = input.action === 'add' ? { email: input.colleagueEmail, role: input.role } : { email: input.colleagueEmail };
        let binding, approval, command, last = null;
        function now() {
            const value = instant(clock());
            if (signal.aborted || last !== null && value < last) fail(503, 'unavailable');
            last = value; return value;
        }
        async function current() {
            now();
            const context = await readContext(actor, selector, { ...invocation, signal });
            if (context.operatorSubjectKey !== actor.subjectKey || context.identityPolicySha256 !== hash(identityPolicy)) fail(403, 'access_denied');
            const found = await readActionRecord(authorityContainer, blobName, signal);
            // As Paid assessment access: the sign-in record is checked against the account's own
            // organisation, and the target may be a consultant's client company. The repository
            // then requires this subject's active membership there, at the approved revision.
            const own = found.record ? { tenantId: found.record.tenantId, organisationId: found.record.organisationId } : selector;
            const observed = inspectCustomerAuthority({ source, blobName, ...found, observedAt: now() },
                { sourceSha256: hash(source), subjectKey: selector.subjectKey, tenantId: own.tenantId, organisationId: own.organisationId }, now());
            if (observed.status === 'revoked' || observed.status === 'missing' || !found.record || input.confirmationEmail !== found.record.email ||
                selector.provider !== (source.kind === 'external_starter' ? 'external' : 'legacy')) fail(403, 'access_denied');
            // The company's own sign-in email is never a colleague of the same company.
            if (String(found.record.email).toLowerCase() === colleague.email) fail(409, 'conflict');
            const next = { selector, expectedMembershipRevision: input.expectedMembershipRevision, actorSubjectKey: actor.subjectKey,
                action: input.action, reasonCode: input.reasonCode, operationId: input.operationId, colleague };
            if (command && !equal(command, next)) fail(403, 'access_denied');
            command = next;
            const fresh = { context, authoritySha256: hash(found.record), sourceSha256: hash(source),
                auditPolicySha256: hash(options.auditPolicy), auditContainer: auditContainer.url };
            if (binding && !equal(binding, fresh)) fail(403, 'access_denied');
            binding = fresh;
            if (approval && (now() < approval.approvedAt || now() >= approval.expiresAt)) fail(403, 'access_denied');
        }
        if (options.readApprovedAction) fail(403, 'access_denied');
        await current();
        const repo = createRepository(current, candidate => equal(candidate, command), binding.context);
        if (input.step === 'approve') {
            const witness = await repo.colleagueInvitation(command, null);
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
        try { result = await repo.colleagueInvitation(command, approval.witness); }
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
module.exports = { createColleagueInvitationAction, REASONS };
