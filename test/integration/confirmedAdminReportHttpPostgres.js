'use strict';

const { tuples } = require('../../api/shared/appLifecycle/paidFrameworkDecisions');

module.exports = function register({ httpSetup, httpJson, getOwnerPool, nextId, generationHeader, evidenceSeedDatabase, subject }) {
    const { ACCEPTED_PROFILE_REF } = require('../../api/shared/assessmentEngine/ncscAssessmentEvaluator');
    const freePin = { moduleId: 'cyber_security', profileId: ACCEPTED_PROFILE_REF.profileId, version: ACCEPTED_PROFILE_REF.profileVersion };
    const path = 'evidence/admin-reports';
    const table = 'nofries.dashboard_admin_report_imports';
    const rows = [{ source: 'admin_csv', check: 'mfa_registered', covered: 2, total: 5, observedAt: '2026-09-06T00:00:00.000Z' }];
    const review = () => ({ action: 'review', operationId: nextId(), rows });
    const confirm = (command, result) => ({ ...command, action: 'confirm', confirmed: true, reviewDigest: result.body.reviewDigest });
    const stored = async () => (await getOwnerPool().query('SELECT * FROM ' + table)).rows;
    const audits = async () => (await getOwnerPool().query("SELECT payload FROM nofries.dashboard_runtime_audit WHERE payload->>'action'='evidence.link'")).rows;
    async function setup({ account = 'company', role = 'editor', pins = tuples, customer = true, scope, secondOid } = {}) {
        const h = await httpSetup({ customerProvider: customer, customerAccountType: account, paidFrameworksEnabled: true, scope,
            prepareCanonical(initial) {
                initial.membershipState = { ...initial.membershipState,
                    invitations: initial.membershipState.invitations.map(row => ({ ...row, roles: [role] })),
                    memberships: initial.membershipState.memberships.map(row => ({ ...row, roles: [role] })) };
                if (secondOid) {
                    const { applyMembershipCommand } = require('../../api/shared/appLifecycle/membershipDomain');
                    const first = initial.membershipState.memberships[0];
                    const subjectKey = first.subjectKey.split(':')[0] + ':' + secondOid;
                    const mutate = (action, actorSubjectKey, payload) => {
                        initial.membershipState = applyMembershipCommand(initial.membershipState, initial.tenantAggregate, {
                            tenantId: first.tenantId, organisationId: first.organisationId, now: first.createdAt,
                            expectedRevision: initial.membershipState.revision, action, actorSubjectKey, payload });
                    };
                    mutate('invite', first.subjectKey, { invitationId: 'second-invite', roles: ['editor'], subjectKey, validFrom: first.validFrom,
                        validUntil: first.validUntil, grantEvidenceId: 'second-approved', expiresAt: first.validUntil });
                    mutate('accept', subjectKey, { invitationId: 'second-invite', membershipId: 'second-member' });
                }
                initial.entitlementState.grants[0].modules = ['cyber_security', 'evidence', 'overview'];
                initial.entitlementState.grants[0].frameworks = pins;
                initial.flags = { ...initial.flags, enabled: { ...initial.flags.enabled, cyber_security: true, evidence: true }, frameworks: pins };
            } });
        await h.initialize();
        h.generation = customer ? (await h.get('session')).body.generation : await h.select();
        h.report = (command, generation = h.generation) => h.post(path, command).set(generationHeader, generation);
        return h;
    }

    describe('HTTP policy versions', () => {
        const send = (h, command) => h.post('evidence/policies', command).set(generationHeader, h.generation);
        const create = () => ({ action: 'save', id: nextId(), version: 1, revision: 0, title: 'Backup', body: 'Synthetic private text',
            due: '2027-06-01', owner: 'Lead', approver: 'Director', controls: ['NF-NCSC-MCSS-DR-01'] });
        test('admin reviews the exact draft before publication and the next draft stays private', async () => {
            const h = await setup({ role: 'admin', pins: [freePin] }), draft = create(), { id } = draft;
            const post = async (input, status = 200) => {
                const result = await send(h, input);
                expect(result.status).toBe(status);
                return result.body;
            };
            await post({ ...draft, due: '2027-02-29' }, 400);
            await post({ ...draft, approved: true }, 400);
            await post(draft);
            expect((await post({ action: 'list' })).policies[0]).toMatchObject({ id, published: false });
            await post({ action: 'published', id }, 409);
            const review = async () => ({ action: 'publish', id, version: 1, confirmed: true,
                review: (await post({ action: 'draft', id })).review });
            const old = await review();
            await post({ ...draft, revision: 1, body: 'Reviewed' });
            await post({ ...old, revision: 2 }, 409);
            await post({ ...await review(), revision: 2 });
            await post({ ...draft, version: 2 });
            const current = await post({ action: 'published', id });
            expect(current.policy).toMatchObject({ body: 'Reviewed', version: 1 });
            expect(JSON.stringify(current)).not.toContain('Synthetic private text');
            expect(JSON.stringify(await audits())).not.toContain('Synthetic private text');
        }, 60000);
        test('editors cannot approve and read-only roles cannot access drafts', async () => {
            const h = await setup(), draft = create();
            expect((await send(h, draft)).status).toBe(200);
            expect((await send(h, { action: 'publish', confirmed: true, id: draft.id, version: 1,
                revision: 1, review: 'a'.repeat(64) })).status).toBe(403);
            expect((await send(await setup({ role: 'viewer' }), { action: 'list' })).status).toBe(403);
        }, 60000);
    });

    describe('Microsoft 365 access review', () => {
        const post = (h, input) => h.post('evidence/access-reviews', input).set(generationHeader, h.generation);
        const start = () => ({ action: 'start', operationId: nextId() });
        const sign = ({ body }) => ({ action: 'sign', confirmed: true, operationId: body.operationId,
            reviewDigest: body.reviewDigest, recordSha256: 'e'.repeat(64) });

        test('links the local record once and returns the original receipt on retry', async () => {
            const h = await setup(), first = await post(h, start());
            httpJson(first, 200);
            expect(await audits()).toEqual([]);
            expect(first.body.reviewerCode).toMatch(/^[a-f0-9]{16}$/);
            const input = sign(first);
            for (const change of [{ confirmed: false }, { accounts: [] }, { reviewer: 'user' }, { recordSha256: 'invalid' }]) {
                httpJson(await post(h, { ...input, ...change }), 400, 'dashboard_input_invalid');
            }
            httpJson(await post(h, { ...input, operationId: nextId() }), 409, 'evidence_import_conflict');
            const receipt = await post(h, input);
            httpJson(receipt, 200);
            expect((await post(h, input)).body).toEqual(receipt.body);
            expect(await audits()).toEqual([{ payload: expect.objectContaining({ ...h.binding.scope,
                actorSubjectKey: subject(h.principal), eventId: receipt.body.eventId, occurredAt: receipt.body.signedAt }) }]);
            expect(JSON.stringify(await audits())).not.toContain(input.recordSha256);
            expect(await stored()).toEqual([]);
        });

        test('a fresh session requires a new review and a stale generation cannot sign', async () => {
            const h = await setup(), input = start(), first = await post(h, input);
            httpJson(first, 200);
            await h.login();
            await h.initialize();
            httpJson(await post(h, sign(first)), 403, 'evidence_access_denied');
            h.generation = (await h.get('session')).body.generation;
            httpJson(await post(h, sign(first)), 409, 'evidence_import_conflict');
            expect(await audits()).toEqual([]);
        });

        test('the same organisation ID in another tenant cannot use the first review', async () => {
            const h = await setup(), input = start(), first = await post(h, input);
            httpJson(first, 200);
            h.binding = await h.addBinding({ tenantId: nextId(), organisationId: h.binding.scope.organisationId });
            httpJson(await post(h, sign(first)), 403, 'evidence_access_denied');
            h.generation = await h.select(h.binding, h.generation);
            httpJson(await post(h, sign(first)), 409, 'evidence_import_conflict');
            const second = await post(h, input);
            httpJson(second, 200);
            expect(second.body.organisationCode).not.toBe(first.body.organisationCode);
            expect(second.body.reviewerCode).not.toBe(first.body.reviewerCode);
            expect(await audits()).toEqual([]);
        });

        test.each([{ role: 'viewer' }, { account: 'consultant' }, { customer: false }, { pins: [freePin] }])(
            'refuses start and sign for %j', async options => {
                const h = await setup(options), input = start();
                expect((await post(h, input)).status).toBe(403);
                expect((await post(h, sign({ body: { ...input, reviewDigest: 'a'.repeat(64) } }))).status).toBe(403);
                expect(await audits()).toEqual([]);
            });
    });

    describe('HTTP confirmed aggregate CSV', () => {
        test('review is transient and explicit confirmation atomically returns one scoped receipt for concurrent retries', async () => {
            const h = await setup(), input = review();
            const first = await h.report(input);
            httpJson(first, 200);
            expect(first.body).toEqual({ operationId: input.operationId, rows, reviewDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
            expect(await stored()).toEqual([]);
            expect(await audits()).toEqual([]);
            const accepted = confirm(input, first);
            httpJson(await h.report({ ...input, padding: 'x'.repeat(2048) }), 413, 'dashboard_request_too_large');
            httpJson(await h.report({ ...input, rows: [{ ...rows[0], observedAt: '2126-09-06T00:00:00.000Z' }] }), 400, 'evidence_input_invalid');
            for (const change of [{ confirmed: false }, { filename: 'sample.csv' }, { rows: [{ ...rows[0], source: 'sample' }] },
                { rows: [{ ...rows[0], message: 'synthetic' }] }, { rows: [rows[0], rows[0]] }, { rows: [{ ...rows[0], observedAt: '0000-01-01T00:00:00.000Z' }] }]) {
                httpJson(await h.report({ ...accepted, ...change }), 400, 'dashboard_input_invalid');
            }
            httpJson(await h.report({ ...accepted, rows: [{ ...rows[0], covered: 3 }] }), 409, 'evidence_import_conflict');
            httpJson(await h.report({ ...accepted, operationId: nextId() }), 409, 'evidence_import_conflict');
            httpJson(await h.report(accepted, '0'.repeat(64)), 403, 'evidence_access_denied');
            expect(await stored()).toEqual([]);
            const [a, b] = await Promise.all([h.report(accepted), h.report(accepted)]);
            for (const result of [a, b]) httpJson(result, 200);
            expect(b.body).toEqual(a.body);
            expect(a.body).toEqual({ operationId: input.operationId, acceptedAt: expect.any(String), rows, status: { mfa_registered: 'reported', devices_managed: 'unknown' } });
            expect(await stored()).toHaveLength(1);
            const audit = await audits();
            expect(audit).toHaveLength(1);
            const { auditEventId } = require('../../api/shared/adminReports/confirmedImport');
            expect(audit[0].payload).toMatchObject({ ...h.binding.scope, eventId: auditEventId(h.binding.scope, input.operationId), action: 'evidence.link', module: 'evidence' });
            expect(JSON.stringify(audit)).not.toMatch(/mfa_registered|covered|observedAt|reviewDigest/);
            for (const collision of [review(), { ...input, rows: [{ ...rows[0], covered: 1 }] }]) {
                const updated = await h.report(collision);
                httpJson(updated, 200);
                httpJson(await h.report(confirm(collision, updated)), 409, 'evidence_import_conflict');
            }
            expect(await audits()).toEqual(audit);
        });

        test.each([
            ['viewer', { role: 'viewer' }], ['adviser', { role: 'fractional_advisor' }],
            ['consultant', { account: 'consultant' }], ['operator', { customer: false }],
            ['free', { pins: [freePin] }], ['single paid framework', { pins: [tuples[0]] }]
        ])('%s cannot review or confirm', async (_, options) => {
            const h = await setup(options), input = review();
            expect((await h.report(input)).status).toBe(403);
            expect((await h.report({ ...input, action: 'confirm', confirmed: true, reviewDigest: '0'.repeat(64) })).status).toBe(403);
            expect(await stored()).toEqual([]);
            expect(await audits()).toEqual([]);
        });

        test('a replaced product term invalidates review and prior actor receipts are private', async () => {
            const h = await setup(), input = review(), actor = subject(h.principal);
            const first = await h.report(input); httpJson(first, 200);
            const scope = h.binding.scope;
            const { createPostgresDashboardRepository } = require('../../api/shared/appLifecycle/postgresDashboardRepository');
            const repository = createPostgresDashboardRepository({ database: evidenceSeedDatabase(h), clock: () => h.state.now,
                authoriseAdministration: cmd => ['authority.read', 'entitlement.update'].includes(cmd.type) &&
                    cmd.tenantId === scope.tenantId && cmd.organisationId === scope.organisationId && cmd.actorSubjectKey === actor });
            const { revisions, snapshot } = await repository.readAuthoritySnapshot(scope, { authenticated: true, subjectKey: actor });
            const old = snapshot.entitlementState.grants[0];
            const next = { ...old, grantId: 'synthetic-successor', agreementRef: 'synthetic-next-term', validFrom: h.state.now };
            await repository.executeAuthorityCommand({ ...scope, operationId: nextId(), actorSubjectKey: actor, type: 'entitlement.update',
                expectedRevisions: revisions, payload: { ...snapshot.entitlementState, revision: snapshot.entitlementState.revision + 1,
                    grants: [{ ...old, status: 'revoked' }, next] } });
            httpJson(await h.report(confirm(input, first)), 409, 'evidence_import_conflict');
            expect(await stored()).toEqual([]);
            const renewed = await h.report(input); httpJson(renewed, 200);
            const digest = require('../../api/shared/adminReports/confirmedImport').command(input).reportDigest;
            await getOwnerPool().query(`INSERT INTO ${table} (tenant_id,organisation_id,operation_id,report_sha256,accepted_by,
                mfa_registered,mfa_total,mfa_observed_at) VALUES ($1,$2,$3,$4,$5,2,5,$6)`, [scope.tenantId, scope.organisationId,
                input.operationId, digest, nextId() + ':' + nextId(), rows[0].observedAt]);
            httpJson(await h.report(confirm(input, renewed)), 409, 'evidence_import_conflict');
            expect(await audits()).toEqual([]);
        });

        test('stale and empty counts are unknown, and a retry after a data reset cannot restore the report', async () => {
            const secondOid = nextId();
            const h = await setup({ secondOid }), input = { ...review(), rows: [
                { ...rows[0], observedAt: new Date(Date.parse(h.state.now) - 7 * 86400000).toISOString() },
                { ...rows[0], check: 'devices_managed', covered: 0, total: 0 }
            ] };
            const first = await h.report(input); httpJson(first, 200);
            const accepted = confirm(input, first);
            const result = await h.report(accepted); httpJson(result, 200);
            expect(result.body.status).toEqual({ mfa_registered: 'unknown', devices_managed: 'unknown' });
            const db = await getOwnerPool().connect();
            try {
                await db.query('BEGIN');
                await db.query('SET LOCAL ROLE nofries_account_wipe');
                await db.query("SELECT set_config('nofries.wipe_tenant_id',$1,true)", [h.binding.scope.tenantId]);
                expect((await db.query('DELETE FROM ' + table + ' WHERE tenant_id=$1', [h.binding.scope.tenantId])).rowCount).toBe(1);
                await db.query('COMMIT');
            } finally { await db.query('ROLLBACK'); db.release(); }
            httpJson(await h.report(accepted), 409, 'evidence_import_conflict');
            expect(await stored()).toEqual([]);
            expect(await audits()).toHaveLength(1);
            const { prepared } = h.binding;
            h.principal.oid = secondOid;
            const effect = { ...prepared.approvedEffect, bindingId: nextId(), identity: { ...h.principal }, membershipId: 'second-member',
                invitationId: 'second-invite', grantEvidenceId: 'second-approved' };
            const { hash } = require('../../api/shared/appLifecycle/dashboardRuntimeRecords');
            const approval = await h.f.maintenance.publishAdmissionDecision({ ...prepared.admissionInput, operationId: nextId(), authorityId: nextId(),
                payload: { ...prepared.admissionInput.payload, approvedEffectSha256: hash(effect) } });
            const { operationType, schemaVersion, ...binding } = effect;
            await h.f.repository.publishExistingMembershipBinding(h.f.operator(), { ...binding, operationId: nextId(),
                authorityRef: { authorityId: approval.record.authorityId, revision: approval.record.revision, sha256: approval.record.decisionSha256 } });
            h.binding = binding;
            await h.login(); await h.initialize();
            h.generation = (await h.get('session')).body.generation;
            const secondReview = await h.report(input); httpJson(secondReview, 200);
            httpJson(await h.report(confirm(input, secondReview)), 409, 'evidence_import_conflict');
            expect(await stored()).toEqual([]);
            const fresh = { ...input, operationId: nextId() };
            httpJson(await h.report(confirm(fresh, await h.report(fresh))), 200);
        });

        test('changing the approved company binding invalidates review even with the same organisation ID', async () => {
            const h = await setup(), input = review();
            const first = await h.report(input); httpJson(first, 200);
            const other = await h.addBinding({ tenantId: nextId(), organisationId: h.binding.scope.organisationId });
            h.binding = other;
            // The activation provider now names another binding while the old selection is still current.
            httpJson(await h.report(confirm(input, first)), 403, 'evidence_access_denied');
            h.generation = await h.select(other, h.generation);
            httpJson(await h.report(confirm(input, first)), 409, 'evidence_import_conflict');
            expect(await stored()).toEqual([]);
            const second = await h.report(input); httpJson(second, 200);
            httpJson(await h.report(confirm(input, second)), 200);
            expect(await stored()).toMatchObject([{ tenant_id: other.scope.tenantId, organisation_id: other.scope.organisationId }]);
        });

        test('revoking and restoring one paid decision requires a fresh review', async () => {
            const h = await setup(), input = review(), pin = tuples[1];
            const first = await h.report(input); httpJson(first, 200);
            for (const [revision, granted] of [[1, false], [2, true]]) {
                await getOwnerPool().query(`INSERT INTO nofries.dashboard_paid_framework_access
                    (tenant_id, organisation_id, product_grant_id, module_id, profile_id, version, revision, granted, operation_id, operator_subject, reason_sha256)
                    VALUES ($1,$2,'synthetic-base-grant',$3,$4,$5,$6,$7,$8,$9,$10)`, [h.binding.scope.tenantId, h.binding.scope.organisationId,
                    pin.moduleId, pin.profileId, pin.version, revision, granted, nextId(), h.principal.identityTenantId + ':' + h.principal.oid, 'a'.repeat(64)]);
                const result = await h.report(confirm(input, first));
                if (granted) httpJson(result, 409, 'evidence_import_conflict');
                else httpJson(result, 403, 'evidence_access_denied');
            }
            expect(await stored()).toEqual([]);
            const next = await h.report(input); httpJson(next, 200);
            httpJson(await h.report(confirm(input, next)), 200);
        });

        test('signed-out, cross-origin and revoked-in-flight confirmations retain neither a row nor an audit event', async () => {
            const h = await setup(), input = review();
            const first = await h.report(input); httpJson(first, 200);
            const accepted = confirm(input, first);
            httpJson(await h.post(path, accepted, null).set(generationHeader, h.generation), 401, 'dashboard_authentication_required');
            httpJson(await h.report(accepted).set('Origin', 'https://synthetic-other.example'), 403, 'dashboard_access_denied');
            let revoked = false;
            h.f.state.hook = async event => {
                if (!revoked && event.phase === 'after' && event.sql.startsWith('INSERT INTO ' + table)) {
                    revoked = true;
                    await getOwnerPool().query("UPDATE nofries.dashboard_identity_bindings SET status='revoked', revision=revision+1, updated_at=$1 WHERE binding_id=$2",
                        [h.state.now, h.binding.bindingId]);
                }
            };
            try { httpJson(await h.report(accepted), 403, 'evidence_access_denied'); } finally { h.f.state.hook = null; }
            expect(revoked).toBe(true);
            expect(await stored()).toEqual([]);
            expect(await audits()).toEqual([]);
        });

        test('a new parent session cannot use a prior review and an audit write failure rolls back the import', async () => {
            const h = await setup({ role: 'admin' }), input = review();
            const first = await h.report(input); httpJson(first, 200);
            await h.login();
            await h.initialize();
            h.generation = (await h.get('session')).body.generation;
            httpJson(await h.report(confirm(input, first)), 409, 'evidence_import_conflict');
            const next = await h.report(input); httpJson(next, 200);
            const accepted = confirm(input, next);
            let failed = false;
            h.f.state.hook = event => {
                if (!failed && event.sql.startsWith('INSERT INTO nofries.dashboard_runtime_audit')) {
                    failed = true;
                    throw new Error('synthetic audit unavailable');
                }
            };
            try { expect((await h.report(accepted)).status).toBe(503); } finally { h.f.state.hook = null; }
            expect(failed).toBe(true);
            expect(await stored()).toEqual([]);
            expect(await audits()).toEqual([]);
            httpJson(await h.report(accepted), 200);
        });
    });

    require('./accessReviewReceiptStoragePostgres')({ setup, review, confirm, getOwnerPool, nextId, subject });
};
