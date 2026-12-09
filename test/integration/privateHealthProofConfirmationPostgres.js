'use strict';

const { randomUUID } = require('node:crypto');
const { prepareHealthProofPack, confirmHealthProofPack } = require('../../api/shared/healthPack/confirmProofPack');
const { readHealthProofPack } = require('../../api/shared/healthPack/privateProofReader');
const { tuples } = require('../../api/shared/appLifecycle/paidFrameworkDecisions');
const { createContext } = require('../fixtures/ncscAssessmentFixture');

module.exports = withFixture => {
    test('0052 manual confirmation requires a current scoped preview and audits the immutable selection once',
        () => withFixture(async ({ db,a,b,c,reference,clock,audit,catalogue,rule,setAfterAudit }) => {
            await db.query(`CREATE TEMP TABLE confirm_source (tenant_id text,organisation_id text,service_id uuid,
                requirement_id uuid,revision text,restore text,mfa text, PRIMARY KEY(tenant_id,organisation_id,service_id,requirement_id)) ON COMMIT DROP`);
            await db.query('GRANT SELECT, UPDATE(revision) ON pg_temp.confirm_source TO nofries_runtime');
            for (const [f,status] of [[a,'reviewed'],[b,'gap'],[c,'unknown']]) {
                await db.query('INSERT INTO pg_temp.confirm_source VALUES ($1,$2,$3,$4,$5,$6,$7)',
                    [f.scope.tenantId,f.scope.organisationId,reference.serviceId,f.requirementId,'1'.repeat(64),status,'unknown']);
            }
            const loadEvidence = async (tx,scope,pin,topics) => {
                expect(pin).toMatchObject({ id: rule.id, version: rule.version });
                const { rows } = await tx.query(`SELECT revision,
                    CASE WHEN 'restore'=ANY($4::text[]) THEN restore END AS restore,
                    CASE WHEN 'mfa'=ANY($4::text[]) THEN mfa END AS mfa
                    FROM pg_temp.confirm_source WHERE tenant_id=$1 AND organisation_id=$2 AND service_id=$3 AND requirement_id=$5 FOR SHARE`,
                [scope.tenantId,scope.organisationId,scope.serviceId,topics,pin.requirementId]);
                return rows[0] && { scope, pin, revision: rows[0].revision, statuses: Object.fromEntries(topics.map(t => [t,rows[0][t]])) };
            };
            const deps = f => ({ database: f.database, clock: clock.now, audit, catalogue, loadEvidence });
            const select = f => ({ serviceId: reference.serviceId, requirementId: f.requirementId, id: rule.id,
                version: rule.version, days: 7, topics: ['restore'] });
            const prepare = (f,input = select(f)) => prepareHealthProofPack(deps(f),f.context,input);
            const confirm = (f,review,changes,context = f.context) => confirmHealthProofPack(deps(f),context,
                { ...select(f), confirmed: true, review, ...changes });
            const docs = async review => (await db.query('SELECT * FROM nofries.dashboard_health_documents WHERE document_id=$1',
                [review.documentId])).rows;
            const writes = async () => (await db.query("SELECT payload FROM pg_temp.reader_audit WHERE payload->>'action'='assessment.write'")).rows;
            for (const corrupt of [
                source => ({ ...source, scope: { ...source.scope, tenantId: b.scope.tenantId } }),
                source => ({ ...source, pin: { ...source.pin, requirementId: b.requirementId } }),
                source => ({ ...source, statuses: { ...source.statuses, mfa: 'gap' } }),
                source => ({ ...source, notes: 'synthetic extra field' })
            ]) {
                const unsafe = { ...deps(a), loadEvidence: async (...args) => corrupt(await loadEvidence(...args)) };
                await expect(prepareHealthProofPack(unsafe,a.context,select(a))).rejects.toThrow();
            }
            const { items, review } = await prepare(a);
            expect(items).toEqual([{ topic: 'Restore test', status: 'Evidence reviewed' }]);
            expect(await docs(review)).toHaveLength(0);
            expect(await writes()).toHaveLength(0);
            for (const change of [{ confirmed: false }, { statuses: { restore: 'gap' } }, { topics: [] }, { tenantId: 'fixture' }]) {
                await expect(confirm(a,review,change)).rejects.toMatchObject({ statusCode: 400 });
            }
            for (const change of [{ days: 1 }, { topics: ['restore','mfa'] }, { review: { ...review, nonce: randomUUID() } }]) {
                await expect(confirm(a,review,change)).rejects.toMatchObject({ statusCode: 409 });
            }
            await expect(confirm(b,review)).rejects.toMatchObject({ statusCode: 409 });
            await expect(confirm(c,review)).rejects.toMatchObject({ statusCode: 409 });
            await expect(confirm(a,review,{ requirementId: b.requirementId })).rejects.toMatchObject({ statusCode: 403 });
            await expect(confirm(a,review,{ serviceId: randomUUID() })).rejects.toMatchObject({ statusCode: 403 });
            const other = await createContext(a.scope,clock,randomUUID() + ':' + randomUUID());
            await expect(confirm(a,review,{},other)).rejects.toMatchObject({ statusCode: 403 });
            const setRestore = status => db.query('UPDATE pg_temp.confirm_source SET restore=$1 WHERE tenant_id=$2 AND organisation_id=$3',
                [status,a.scope.tenantId,a.scope.organisationId]);
            await setRestore('gap');
            await expect(confirm(a,review)).rejects.toMatchObject({ statusCode: 409 });
            await setRestore('reviewed');
            const setRevision = rev => db.query('UPDATE pg_temp.confirm_source SET revision=$1 WHERE tenant_id=$2 AND organisation_id=$3',
                [rev.repeat(64),a.scope.tenantId,a.scope.organisationId]);
            const switchBinding = { ...deps(a), database: { withTenantTransaction: (tenant, work) =>
                a.database.withTenantTransaction(tenant, tx => work(tx,'e'.repeat(64))) } };
            const changedSession = review => confirmHealthProofPack(switchBinding,a.context,{ ...select(a), confirmed: true, review });
            await expect(changedSession(review)).rejects.toMatchObject({ statusCode: 409 });
            await setRevision('2');
            await expect(confirm(a,review)).rejects.toMatchObject({ statusCode: 409 });
            expect(await docs(review)).toHaveLength(0);
            const earlierProfile = (await prepare(a)).review;
            await db.query('UPDATE nofries.dashboard_obligation_profiles SET revision=revision+1 WHERE tenant_id=$1 AND organisation_id=$2',
                [a.scope.tenantId,a.scope.organisationId]);
            await expect(confirm(a,earlierProfile)).rejects.toMatchObject({ statusCode: 409 });
            const fresh = (await prepare(a)).review;
            setAfterAudit(() => { throw new Error('synthetic audit failure'); });
            await expect(confirm(a,fresh)).rejects.toMatchObject({ message: 'health_proof_unavailable' });
            setAfterAudit(null);
            expect(await docs(fresh)).toHaveLength(0);
            expect(await writes()).toHaveLength(0);
            const receipt = await confirm(a,fresh);
            const { documentId, ...projection } = receipt;
            expect(receipt).toEqual({ documentId: fresh.documentId, expiresAt: expect.any(String), items });
            expect(await readHealthProofPack(deps(a),a.context,{ serviceId: reference.serviceId,documentId })).toEqual(projection);
            expect(await docs(fresh)).toMatchObject([{ approved_by: a.subjectKey, requirement_id: a.requirementId,
                lifetime_days: 7, restore: 'reviewed', mfa: null, access: null, logging: null, backup: null, offshore: null, breach: null }]);
            await expect(changedSession(fresh)).rejects.toMatchObject({ statusCode: 409 });
            await setRevision('3');
            expect(await confirm(a,fresh)).toEqual(receipt);
            await expect(confirm(a,fresh,{ days: 30 })).rejects.toMatchObject({ statusCode: 409 });
            expect(await writes()).toHaveLength(1);
            expect(JSON.stringify(await writes())).not.toContain(documentId);
            const revokeOrExpire = async (column, value) => {
                const preview = await prepare(a);
                await confirm(a,preview.review);
                await db.query(`UPDATE nofries.dashboard_health_documents SET ${column}=${value} WHERE document_id=$1`, [preview.review.documentId]);
                await expect(confirm(a,preview.review)).rejects.toMatchObject({ statusCode: 409 });
                expect(await docs(preview.review)).toHaveLength(1);
            };
            await revokeOrExpire('revoked_at','clock_timestamp()');
            await revokeOrExpire('approved_at',"clock_timestamp()-interval '8 days'");
            const pin = tuples[0];
            await db.query(`INSERT INTO nofries.dashboard_paid_framework_access
                (tenant_id,organisation_id,product_grant_id,module_id,profile_id,version,revision,granted,operation_id,operator_subject,reason_sha256)
                VALUES ($1,$2,'synthetic-product',$3,$4,$5,1,false,$6,$7,$8)`,
            [a.scope.tenantId,a.scope.organisationId,pin.moduleId,pin.profileId,pin.version,randomUUID(),a.subjectKey,'0'.repeat(64)]);
            await expect(confirm(a,fresh)).rejects.toMatchObject({ statusCode: 403 });
            await expect(prepare(a)).rejects.toMatchObject({ statusCode: 403 });
            expect((await prepare(b)).items[0].status).toBe('Follow-up needed');
        }));
};
