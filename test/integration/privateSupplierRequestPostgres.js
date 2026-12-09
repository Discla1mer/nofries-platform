'use strict';

const { randomUUID } = require('node:crypto');
const { prepareSupplierRequest, confirmSupplierRequest } = require('../../api/shared/healthPack/confirmSupplierRequest');
const { readHealthProofPack } = require('../../api/shared/healthPack/privateProofReader');
const { supplierRule, prompts } = require('../../api/shared/healthPack/supplierRequest');
const { createObligationCatalogue } = require('../../api/shared/obligations/catalogue');
const { fields } = require('../../api/shared/obligations/applicability');
const { tuples } = require('../../api/shared/appLifecycle/paidFrameworkDecisions');
const { createContext } = require('../fixtures/ncscAssessmentFixture');

module.exports = withFixture => {
    test('0052 private supplier request binds the reviewed prompts and writes once under current paid authority',
        () => withFixture(async ({ db, a, b, c, reference, clock, audit, catalogue, rule, setAfterAudit }) => {
            const deps = f => ({ database: f.database, clock: clock.now, audit, catalogue });
            const input = f => ({ serviceId: reference.serviceId, requirementId: f.requirementId, id: rule.id,
                version: rule.version, topics: ['backups', 'mfa'] });
            const preview = f => prepareSupplierRequest(deps(f), f.context, input(f));
            const confirm = (f, review, changes, actor = f.context) => confirmSupplierRequest(deps(f), actor,
                { ...input(f), confirmed: true, review, ...changes });
            const rows = async id => (await db.query('SELECT * FROM nofries.dashboard_health_documents WHERE document_id=$1', [id])).rows;
            const writes = async () => (await db.query("SELECT count(*)::int AS n FROM pg_temp.reader_audit WHERE payload->>'action'='assessment.write'")).rows[0].n;
            const args = [a.scope.tenantId, a.scope.organisationId, reference.serviceId];
            const { draft, source, review } = await preview(a);
            expect(draft.questions).toEqual([prompts.mfa, prompts.backups]);
            expect(source).toEqual({ id: rule.id, version: rule.version, sourceType: 'guidance', citation: supplierRule.citation });
            expect(await rows(review.documentId)).toHaveLength(0);
            for (const f of [b, c]) {
                await expect(confirm(f, review)).rejects.toMatchObject({ statusCode: 409 });
                await expect(confirm(f, review, { requirementId: a.requirementId })).rejects.toMatchObject({ statusCode: 403 });
            }
            const changedCatalogue = createObligationCatalogue({ editions: [{ ...rule,
                citation: { ...rule.citation, label: 'Updated synthetic source' } }], controls: [], mappings: [] }, fields);
            const changedSession = { withTenantTransaction: (tenant, work) =>
                a.database.withTenantTransaction(tenant, tx => work(tx, 'e'.repeat(64))) };
            for (const change of [{ catalogue: changedCatalogue }, { database: changedSession }]) {
                await expect(confirmSupplierRequest({ ...deps(a), ...change }, a.context, { ...input(a), confirmed: true, review }))
                    .rejects.toMatchObject({ statusCode: 409 });
            }
            const foreign = await createContext(a.scope, clock, randomUUID() + ':' + randomUUID());
            await expect(confirm(a, review, {}, foreign)).rejects.toMatchObject({ statusCode: 403 });
            await expect(confirm(a, review, { topics: ['mfa', 'offshore'] })).rejects.toMatchObject({ statusCode: 409 });
            await expect(confirm(a, review, { serviceId: randomUUID() })).rejects.toMatchObject({ statusCode: 403 });
            await db.query(`UPDATE nofries.dashboard_tool_records SET payload=jsonb_set(payload,'{decision}','"approved"')
                WHERE tenant_id=$1 AND organisation_id=$2 AND record_id=$3`, args);
            await expect(confirm(a, review)).rejects.toMatchObject({ statusCode: 409 });
            const next = (await preview(a)).review;
            const profile = 'UPDATE nofries.dashboard_obligation_profiles SET revision=revision+1, sector=$3 WHERE tenant_id=$1 AND organisation_id=$2';
            await db.query(profile, [...args.slice(0,2), 'retail']);
            await expect(confirm(a, next)).rejects.toMatchObject({ statusCode: 403 });
            await db.query(profile, [...args.slice(0,2), 'health']);
            await expect(confirm(a, next)).rejects.toMatchObject({ statusCode: 409 });
            const fresh = (await preview(a)).review;
            setAfterAudit(() => { throw new Error('synthetic audit failure'); });
            await expect(confirm(a, fresh)).rejects.toMatchObject({ code: 'health_supplier_request_unavailable' });
            setAfterAudit(null);
            expect(await writes()).toBe(0);
            expect(await rows(fresh.documentId)).toHaveLength(0);
            const receipt = await confirm(a, fresh);
            expect(receipt).toEqual({ documentId: fresh.documentId });
            expect(await rows(receipt.documentId)).toMatchObject([{ tenant_id: a.scope.tenantId, organisation_id: a.scope.organisationId,
                service_id: reference.serviceId, requirement_id: a.requirementId, approved_by: a.subjectKey, obligation_id: rule.id,
                edition: rule.version, kind: 'request', mfa: 'requested', backup: 'requested', access: null, logging: null,
                restore: null, offshore: null, breach: null, lifetime_days: null, revoked_at: null }]);
            await db.query(profile, [...args.slice(0,2), 'health']);
            expect(await confirm(a, fresh)).toEqual(receipt);
            expect(await writes()).toBe(1);
            await expect(confirm(a, fresh, { topics: ['mfa'] })).rejects.toMatchObject({ statusCode: 409 });
            await expect(readHealthProofPack(deps(a), a.context, { serviceId: args[2], documentId: receipt.documentId }))
                .rejects.toMatchObject({ statusCode: 403 });
            const archive = 'UPDATE nofries.dashboard_tool_records SET archived=$4 WHERE tenant_id=$1 AND organisation_id=$2 AND record_id=$3';
            await db.query(archive, [...args, true]);
            await expect(confirm(a, fresh)).rejects.toMatchObject({ statusCode: 403 });
            await db.query(archive, [...args, false]);
            const pending = (await preview(a)).review;
            const pin = tuples[0];
            await db.query(`INSERT INTO nofries.dashboard_paid_framework_access
                (tenant_id,organisation_id,product_grant_id,module_id,profile_id,version,revision,granted,operation_id,operator_subject,reason_sha256)
                VALUES ($1,$2,'synthetic-product',$3,$4,$5,1,false,$6,$7,$8)`,
            [...args.slice(0,2), pin.moduleId,pin.profileId,pin.version,randomUUID(),a.subjectKey,'0'.repeat(64)]);
            await expect(confirm(a, pending)).rejects.toMatchObject({ statusCode: 403 });
            await expect(confirm(a, fresh)).rejects.toMatchObject({ statusCode: 403 });
            await expect(preview(a)).rejects.toMatchObject({ statusCode: 403 });
            expect(await rows(pending.documentId)).toHaveLength(0);
            expect(await writes()).toBe(1);
            expect((await preview(c)).draft.questions).toEqual(draft.questions);
        }, supplierRule.id));
};
