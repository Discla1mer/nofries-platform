'use strict';

const { createPostgresDashboardRepository } = require('../../api/shared/appLifecycle/postgresDashboardRepository');
const { tuples } = require('../../api/shared/appLifecycle/paidFrameworkDecisions');
const { ACCEPTED_PROFILE_REF } = require('../../api/shared/assessmentEngine/ncscAssessmentEvaluator');
const route = 'tools/supplier-review';

module.exports = function supplierReviewCases({ httpSetup, httpJson, getOwnerPool, generationHeader, evidenceSeedDatabase, subject, nextId }) {
    const category = { identity: { result: 'unknown' }, data: { result: 'unknown' },
        sharing: { result: 'unknown' }, visibility: { result: 'unknown' }, recovery: { result: 'unknown' } };
    const payload = { vendor: 'Harbour Example', product: 'Canvas', plan: 'Starter', instance: 'Training',
        intendedUse: 'Fictional exercises', decision: 'needs_review', layers: { vendor: category, settings: category, outside: category } };
    const add = { action: 'add', kind: 'supplier_review', payload };
    async function setup({ role = 'editor', profiles = tuples, purchased = profiles, enabled, accountType, advisorWrites, advisorPermissions, assignmentEnd, productEnd } = {}) {
        const h = await httpSetup({ customerProvider: true, customerAccountType: accountType,
            prepareCanonical(s) {
                s.membershipState = { ...s.membershipState,
                    invitations: s.membershipState.invitations.map(row => ({ ...row, roles: [role] })),
                    memberships: s.membershipState.memberships.map(row => ({ ...row, roles: [role] })) };
                s.entitlementState = { ...s.entitlementState, grants: s.entitlementState.grants.map((grant, i) =>
                    i === 0 ? { ...grant, modules: ['cyber_security', 'overview'], frameworks: purchased } : grant) };
                if (productEnd) {
                    const [old, ...other] = s.entitlementState.grants;
                    s.entitlementState.grants = [{ ...old, validUntil: productEnd }, { ...old,
                        grantId: 'synthetic-successor', agreementRef: 'synthetic-successor-term', validFrom: productEnd }, ...other];
                }
                s.flags = { ...s.flags, frameworks: profiles, enabled: { ...s.flags.enabled, cyber_security: true,
                    ...(enabled === undefined ? {} : { supplier_review: enabled }) } };
                if (role === 'fractional_advisor') {
                    const member = s.membershipState.memberships[0];
                    const scope = { tenantId: member.tenantId, organisationId: member.organisationId };
                    const { validFrom, validUntil } = member;
                    s.entitlementState.grants = [...s.entitlementState.grants, { ...scope,
                        grantId: 'synthetic-service', code: 'fractional_advisory', status: 'active', validFrom, validUntil,
                        agreementRef: 'synthetic-service-agreement', modules: ['services'], frameworks: [], limits: {},
                        coverage: ['synthetic-target'], actions: ['view'] }];
                    s.flags.enabled['service:fractional_advisory'] = true;
                    s.advisorAssignments = [{ schemaVersion: 1, ...scope, assignmentId: 'synthetic-assignment',
                        membershipId: member.membershipId, subjectKey: member.subjectKey, status: 'active', validFrom, validUntil: assignmentEnd || validUntil,
                        modules: ['cyber_security'], permissions: advisorPermissions || (advisorWrites ? ['assessment.read', 'assessment.write'] : ['assessment.read']),
                        grantEvidenceId: 'synthetic-assignment-evidence', revision: 0, updatedAt: validFrom }];
                }
            } });
        await h.initialize();
        const session = await h.get('session');
        httpJson(session, 200);
        return { h, generation: session.body.generation };
    }
    async function revoke(h) {
        const scope = h.binding.scope;
        const actorSubjectKey = subject(h.principal);
        const repo = createPostgresDashboardRepository({ database: evidenceSeedDatabase(h), clock: () => h.state.now,
            authoriseAdministration: command => ['authority.read', 'flags.update'].includes(command.type) &&
                command.tenantId === scope.tenantId && command.organisationId === scope.organisationId &&
                command.actorSubjectKey === actorSubjectKey });
        const current = await repo.readAuthoritySnapshot(scope, { authenticated: true, subjectKey: actorSubjectKey });
        const flags = current.snapshot.flags;
        await repo.executeAuthorityCommand({ ...scope, actorSubjectKey, operationId: nextId(), type: 'flags.update',
            expectedRevisions: current.revisions, payload: { ...flags, revision: current.revisions.flags + 1,
                enabled: { ...flags.enabled, supplier_review: false } } });
    }
    describe('supplier review register through the bound customer HTTP path', () => {
        if (process.env.NOFRIES_TEST_SUPPLIER_REVIEW_BROWSER === '1') {
            test('a scoped read-only adviser sees export and no edit controls in the dashboard', async () => {
                const { h } = await setup({ role: 'fractional_advisor' });
                await require('../../scripts/tests/supplier-register-dashboard-browser.cjs')(h);
            }, 60000);
            test('local browser dashboard entry', async () => {
                const { h } = await setup();
                await require('../../scripts/tests/supplier-register-dashboard-browser.cjs')(h, () => revoke(h));
            }, 120000);
        }
        test.each(['editor', 'fractional_advisor'])('staff-decided profiles respect register and existing dashboard admission for %s', async role => {
            const { h, generation } = await setup({ role, purchased: [{ moduleId: 'cyber_security',
                profileId: ACCEPTED_PROFILE_REF.profileId, version: ACCEPTED_PROFILE_REF.profileVersion }] });
            for (const [pin, revision, granted] of [[tuples[0], 1, true], [tuples[1], 1, true], [tuples[1], 2, false]]) {
                await getOwnerPool().query(`INSERT INTO nofries.dashboard_paid_framework_access
                    (tenant_id, organisation_id, product_grant_id, module_id, profile_id, version, revision, granted, operation_id, operator_subject, reason_sha256)
                    VALUES ($1,$2,'synthetic-base-grant',$3,$4,$5,$6,$7,$8,$9,$10)`, [h.binding.scope.tenantId, h.binding.scope.organisationId,
                    pin.moduleId, pin.profileId, pin.version, revision, granted, nextId(), subject(h.principal), 'b'.repeat(64)]);
                const allowed = pin === tuples[1] && granted;
                expect((await h.get(route, generation)).status).toBe(allowed ? 200 : 403);
                const bootstrap = await h.get('bootstrap', generation);
                // #1388: this adviser's only raw module lacks an active profile for dashboard admission.
                if (role === 'fractional_advisor') httpJson(bootstrap, 403, 'dashboard_access_denied');
                else {
                    httpJson(bootstrap, 200);
                    expect(bootstrap.body.modules.some(row => row.key === 'supplier_review')).toBe(allowed);
                }
            }
        });
        test('paid editor can record one scoped review, with an audit and conflict protection', async () => {
            const { h, generation } = await setup();
            const get = () => h.get(route, generation);
            const post = command => h.post(route, command).set(generationHeader, generation);
            const menu = await h.get('bootstrap', generation);
            httpJson(menu, 200);
            expect(menu.body.modules).toContainEqual({ key: 'supplier_review', state: 'ready' });
            expect((await get()).body.canWrite).toBe(true);
            const created = await post(add);
            httpJson(created, 200);
            expect(created.body.records).toHaveLength(1);
            const row = created.body.records[0];
            expect(row.payload).toEqual(payload);
            const replay = await post(add);
            expect(replay.status).toBe(409);
            expect((await get()).body.records).toHaveLength(1);
            const risk = { tier: 'high', ownerRole: 'operations', dataShared: ['internal'], nextReview: '2027-04-01' };
            const update = { action: 'update', recordId: row.recordId, archived: false,
                expectedUpdatedAt: row.updatedAt, payload: { ...payload, decision: 'not_approved_for_this_use', risk } };
            httpJson(await post({ ...update, payload: { ...payload, risk: { ...risk, note: 'fixture' } } }),
                400, 'dashboard_input_invalid');
            const relabel = await post({ ...update, payload: { ...payload, plan: 'Another plan' } });
            httpJson(relabel, 400, 'tool_records_invalid');
            httpJson(await post(update), 200);
            expect((await get()).body.records[0].payload).toEqual(update.payload);
            expect((await post(update)).status).toBe(409);
            const audits = (await getOwnerPool().query("SELECT payload FROM nofries.dashboard_runtime_audit WHERE tenant_id=$1 AND payload->>'module'='supplier_review'", [h.binding.scope.tenantId])).rows;
            expect(audits).toHaveLength(2);
            expect(JSON.stringify(audits)).not.toContain(payload.vendor);
        });
        test.each([true, false])('adviser controls and writes follow effective write permission %s', async advisorWrites => {
            const { h, generation } = await setup({ role: 'fractional_advisor', advisorWrites });
            const view = await h.get(route, generation);
            httpJson(view, 200);
            expect(view.body.canWrite).toBe(advisorWrites);
            const result = await h.post(route, add).set(generationHeader, generation);
            expect(result.status).toBe(advisorWrites ? 200 : 403);
        });
        test('an adviser with write alone cannot save or receive register data', async () => {
            const { h, generation } = await setup({ role: 'fractional_advisor', advisorPermissions: ['assessment.write'] });
            httpJson(await h.get(route, generation), 403, 'tool_records_access_denied');
            httpJson(await h.post(route, add).set(generationHeader, generation), 403, 'tool_records_access_denied');
        });
        test.each(['assignmentEnd', 'productEnd'])('%s after conflict preparation withholds buffered register data', async boundary => {
            const expires = '2026-09-07T01:00:01.000Z';
            const { h, generation } = await setup({ role: 'fractional_advisor', advisorWrites: true, [boundary]: expires });
            const save = () => h.post(route, add).set(generationHeader, generation);
            httpJson(await save(), 200);
            // The host records the prepared conflict after the transaction and before final disclosure.
            const log = jest.spyOn(console, 'warn').mockImplementation(message => {
                if (message.includes('tool_records_conflict')) h.state.now = expires;
            });
            try {
                const denied = await save();
                httpJson(denied, 403, 'tool_records_access_denied');
                expect(JSON.stringify(denied.body)).not.toContain(payload.vendor);
            } finally { log.mockRestore(); }
        });
        test('switching selected organisation rejects retained generation reads and writes', async () => {
            const { h, generation } = await setup({ accountType: 'consultant' });
            const save = (gen, command) => h.post(route, command).set(generationHeader, gen);
            const stored = await save(generation, add);
            httpJson(stored, 200);
            const row = stored.body.records[0];
            const other = await h.addBinding({ tenantId: 'supplier-peer-' + nextId(), organisationId: 'supplier-org-' + nextId() });
            const next = await h.select(other, generation);
            const view = await h.get(route, next);
            httpJson(view, 200);
            expect(view.body.records).toEqual([]);
            httpJson(await h.get(route, generation), 403, 'tool_records_access_denied');
            httpJson(await save(generation, add), 403, 'tool_records_access_denied');
            httpJson(await save(next, { action: 'update', archived: false, recordId: row.recordId,
                expectedUpdatedAt: row.updatedAt, payload }), 404, 'tool_records_not_found');
            httpJson(await save(next, add), 200);
            const restored = await h.select(h.binding, next);
            expect((await h.get(route, restored)).body.records.map(item => item.recordId)).toEqual([row.recordId]);
        });
        test('revocation in an active customer session hides a retained review immediately', async () => {
            const { h, generation } = await setup();
            const save = () => h.post(route, add).set(generationHeader, generation);
            const stored = await save();
            httpJson(stored, 200);
            await revoke(h);
            const denied = await h.get(route, generation);
            expect(denied.status).toBe(403);
            expect(JSON.stringify(denied.body)).not.toContain(payload.vendor);
            expect((await save()).status).toBe(403);
            const menu = await h.get('bootstrap', generation);
            httpJson(menu, 200);
            expect(menu.body.modules.map(item => item.key)).not.toContain('supplier_review');
        });
        test.each([
            ['free plan', { profiles: [{ moduleId: 'cyber_security', profileId: ACCEPTED_PROFILE_REF.profileId, version: ACCEPTED_PROFILE_REF.profileVersion }] }], ['revoked feature', { enabled: false }],
            ['viewer permission', { role: 'viewer' }]
        ])('denies both operations for %s', async (_, options) => {
            const { h, generation } = await setup(options);
            const menu = await h.get('bootstrap', generation);
            httpJson(menu, 200);
            expect(menu.body.modules.map(item => item.key)).not.toContain('supplier_review');
            expect((await h.get(route, generation)).status).toBe(403);
            expect((await h.post(route, add).set(generationHeader, generation)).status).toBe(403);
        });
    });
};
