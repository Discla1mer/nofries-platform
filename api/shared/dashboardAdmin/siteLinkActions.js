'use strict';

// /operator: link a managed company to its Datto RMM site (#1286). Same two steps as
// paid framework access: "approve" reads the site from Datto, computes a witness and
// records a 15-minute approval; "apply" consumes that approval once and appends the
// link. Audit records hold the site uid and a digest of its name, never the name.
const { randomUUID } = require('node:crypto');
const { fields, copy, hash, equal, uuid, revision, instant } = require('../appLifecycle/dashboardRuntimeRecords');
const { normaliseSelector, DashboardAdminError } = require('./service');
const { readActionRecord, writeActionRecord } = require('./accountActionsStorage');
const { normaliseCustomerAuthoritySource, inspectCustomerAuthority } = require('./customerAuthorityRecords');
const { subjectHash } = require('../customerSignup/customerAuthority');
const { APPROVAL_AUTHORITY } = require('./accountActionsMembershipApproval');

const REASONS = Object.freeze(['managed_it_onboarding', 'correction', 'offboarding']);
const SITE_UID = /^[A-Za-z0-9-]{8,64}$/;
function fail(status, code) { throw new DashboardAdminError(status, 'dashboard_admin_' + code); }
const emailOk = value => typeof value === 'string' && value.length > 3 && value.length <= 254 && value === value.trim() && !/[\s\x00-\x1f\x7f]/u.test(value);
function audited(command) {
    if (!command.site) return command;
    const { name, ...site } = command.site;
    return { ...command, site: { ...site, nameSha256: hash(name) } };
}

function createSiteLinkAction(options) {
    const { authorityContainer, auditContainer, readContext, createRepository, clock, identityPolicy } = options;
    const source = normaliseCustomerAuthoritySource(options.source);
    // Read-only Datto client from the service's own settings; tests pass one in.
    const datto = () => options.dattoClient || require('../integrations/dattoRmmClient').createDattoRmmClient();
    return async (actor, raw, invocation) => {
        let input;
        try {
            input = fields(copy(raw, 2048), ['selector', 'expectedMembershipRevision', 'confirmationEmail', 'reasonCode', 'action', 'step',
                ...(raw?.action === 'link' ? ['siteUid'] : []), ...(raw?.step === 'apply' ? ['operationId'] : [])]);
            if (!['link', 'unlink'].includes(input.action) || !['approve', 'apply'].includes(input.step) || !REASONS.includes(input.reasonCode) ||
                !emailOk(input.confirmationEmail) || input.action === 'link' && (typeof input.siteUid !== 'string' || !SITE_UID.test(input.siteUid))) throw new Error();
            input.selector = normaliseSelector(input.selector);
            input.expectedMembershipRevision = revision(input.expectedMembershipRevision);
            input.operationId = input.step === 'approve' ? randomUUID() : uuid(input.operationId);
        } catch (_) { fail(400, 'input_invalid'); }
        const signal = AbortSignal.any([invocation.signal, AbortSignal.timeout(20000)]);
        const selector = input.selector, directory = 'dashboard-admin-provider-site-link/' + input.operationId + '/';
        const audit = (name, record) => writeActionRecord(auditContainer, directory + name + '.json',
            { schemaVersion: 1, ...record }, { ifNoneMatch: '*' }, AbortSignal.timeout(5000));
        const blobName = 'customer-subjects/' + subjectHash(selector.subjectKey) + '.json';
        let binding, approval, command, last = null;
        function now() {
            const value = instant(clock());
            if (signal.aborted || last !== null && value < last) fail(503, 'unavailable');
            last = value; return value;
        }
        // The site must exist in No Fries' own Datto account. Its name and device count go
        // in the witness so staff confirm the right customer before applying.
        let site = null, deviceCount = null;
        if (input.action === 'link') {
            let snapshot;
            try {
                const client = datto();
                if (client.status().configured !== true) throw new Error();
                snapshot = await client.getSiteSnapshot(input.siteUid);
            } catch (_) { fail(409, 'conflict'); }
            if (signal.aborted || snapshot?.site?.siteUid !== input.siteUid || typeof snapshot.site.name !== 'string' || !snapshot.site.name) fail(409, 'conflict');
            site = { siteUid: input.siteUid, name: snapshot.site.name.slice(0, 200) };
            deviceCount = Number.isSafeInteger(snapshot.site.deviceCount) ? snapshot.site.deviceCount : null;
        }
        async function current() {
            now();
            const context = await readContext(actor, selector, { ...invocation, signal });
            if (context.operatorSubjectKey !== actor.subjectKey || context.identityPolicySha256 !== hash(identityPolicy)) fail(403, 'access_denied');
            const found = await readActionRecord(authorityContainer, blobName, signal);
            const observed = inspectCustomerAuthority({ source, blobName, ...found, observedAt: now() },
                { sourceSha256: hash(source), subjectKey: selector.subjectKey, tenantId: selector.tenantId, organisationId: selector.organisationId }, now());
            if (observed.status === 'revoked' || observed.status === 'missing' || input.confirmationEmail !== found.record.email ||
                selector.provider !== (source.kind === 'external_starter' ? 'external' : 'legacy')) fail(403, 'access_denied');
            const next = { selector, expectedMembershipRevision: input.expectedMembershipRevision, actorSubjectKey: actor.subjectKey,
                action: input.action, reasonCode: input.reasonCode, operationId: input.operationId, site };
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
            const witness = await repo.siteLink(command, null);
            await current();
            const approvedAt = now(), expiresAt = new Date(Date.parse(approvedAt) + 900000).toISOString();
            await audit('approval', { approvalAuthority: APPROVAL_AUTHORITY, command: audited(command), binding, witness: audited(witness), approvedAt, expiresAt });
            return { operationId: command.operationId, approvalExpiresAt: expiresAt, action: command.action, witness, deviceCount };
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
        // The approval stores the site name as a digest; the live witness carries the name.
        const witness = { ...approval.witness, site: command.site };
        if (!equal(audited(witness), approval.witness)) fail(403, 'access_denied');
        let result;
        try { result = await repo.siteLink(command, witness); }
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
module.exports = { createSiteLinkAction, REASONS };
