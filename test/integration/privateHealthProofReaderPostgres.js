'use strict';

const { randomUUID } = require('node:crypto');
const { readHealthProofPack } = require('../../api/shared/healthPack/privateProofReader');
const { createObligationCatalogue } = require('../../api/shared/obligations/catalogue');
const { fields } = require('../../api/shared/obligations/applicability');
const { supplierRule } = require('../../api/shared/healthPack/supplierRequest');
const { tuples } = require('../../api/shared/appLifecycle/paidFrameworkDecisions');
const { createPostgresDashboardRepository } = require('../../api/shared/appLifecycle/postgresDashboardRepository');
const { ncscFixture, createContext, createNcscAdapters, EMPTY_REVISIONS } = require('../fixtures/ncscAssessmentFixture');

module.exports = function privateHealthReader({ connect, asRuntime }) {
    async function withFixture(work, ruleId = 'fixture.health.proof') {
        const db = await connect(), reference = { serviceId: randomUUID(), documentId: randomUUID() };
        const clock = { now: () => new Date().toISOString() };
        // A fictional edition is effective across test dates, independent of the host calendar.
        const rule = { ...supplierRule, id: ruleId, effectiveOn: '2000-01-01' };
        const catalogue = createObligationCatalogue({ editions: [rule], controls: [], mappings: [] }, fields);
        const layers = Object.fromEntries(['vendor','settings','outside'].map(layer => [layer,
            Object.fromEntries(['identity','data','sharing','visibility','recovery'].map(k => [k, { result: 'unknown' }]))]));
        function transactionFor(f) {
            return { withTenantTransaction: async (tenant, work) => {
                expect(tenant).toBe(f.scope.tenantId);
                await db.query('SAVEPOINT health_operation');
                try {
                    const result = await asRuntime(db, f.subjectKey, f.scope, () => work(db, 'f'.repeat(64)));
                    await db.query('RELEASE SAVEPOINT health_operation');
                    return result;
                } catch (error) {
                    await db.query('ROLLBACK TO SAVEPOINT health_operation');
                    await db.query('RELEASE SAVEPOINT health_operation');
                    throw error;
                }
            } };
        }
        async function seed(status, tenantId, organisationId) {
            const f = ncscFixture({ role: 'editor', now: clock.now(), tenantId, organisationId,
                profileRefs: tuples.map(t => ({ profileId: t.profileId, profileVersion: t.version })) });
            f.state.entitlementState.grants[0].frameworks.sort((a,b) => a.profileId.localeCompare(b.profileId));
            const database = transactionFor(f);
            const repository = createPostgresDashboardRepository({ database, clock: clock.now, authoriseAdministration: () => true });
            const tenants = await db.query('SELECT revision::integer AS revision FROM nofries.dashboard_tenants WHERE tenant_id=$1', [tenantId]);
            await repository.initialiseOrganisation({ ...f.scope, type: 'organisation.initialise', operationId: randomUUID(),
                actorSubjectKey: f.subjectKey, expectedRevisions: { ...EMPTY_REVISIONS, tenant: tenants.rows[0]?.revision ?? null },
                payload: {} }, f.state);
            const scope = [tenantId, organisationId], req = randomUUID();
            await database.withTenantTransaction(tenantId, async () => {
                await db.query(`INSERT INTO nofries.dashboard_tool_records
                    (tenant_id,organisation_id,module_key,record_kind,record_id,display_order,payload,updated_by)
                    VALUES ($1,$2,'supplier_review','supplier_review',$3,1,$4,$5)`,
                [...scope,reference.serviceId,{ vendor: 'Example', product: 'Fixture', plan: 'Test', instance: 'One',
                    intendedUse: 'Review', decision: 'needs_review', layers },f.subjectKey]);
                await db.query(`INSERT INTO nofries.dashboard_obligation_profiles (tenant_id,organisation_id,sector,activities)
                    VALUES ($1,$2,'health',ARRAY['supplier-management'])`, scope);
                await db.query(`INSERT INTO nofries.dashboard_own_requirements
                    (tenant_id,organisation_id,requirement_id,display_order,name,source,created_by)
                    VALUES ($1,$2,$3,0,'Fixture','Synthetic',$4)`, [...scope,req,f.subjectKey]);
                await db.query(`INSERT INTO nofries.dashboard_obligation_links (tenant_id,organisation_id,requirement_id,obligation_id,edition)
                    VALUES ($1,$2,$3,$4,'1')`, [...scope, req, rule.id]);
                await db.query("SELECT set_config('nofries.health_service_id',$1,true),set_config('nofries.health_document_kind','pack',true)",
                    [reference.serviceId]);
                await db.query(`INSERT INTO nofries.dashboard_health_documents
                    (tenant_id,organisation_id,service_id,document_id,requirement_id,obligation_id,edition,kind,lifetime_days,restore)
                    VALUES ($1,$2,$3,$4,$5,$6,'1','pack',1,$7)`, [...scope,reference.serviceId,reference.documentId,req,rule.id,status]);
            });
            return { ...f, requirementId: req, database, context: await createContext(f.scope, clock) };
        }
        await db.query('BEGIN');
        try {
            await db.query('CREATE TEMP TABLE reader_audit (payload jsonb) ON COMMIT DROP');
            await db.query('GRANT INSERT ON pg_temp.reader_audit TO nofries_runtime');
            const a = await seed('reviewed', randomUUID(), 'fixture-org'), b = await seed('gap', randomUUID(), 'fixture-org');
            const c = await seed('unknown', a.scope.tenantId, 'other-org');
            let afterAudit;
            const { audit } = createNcscAdapters(clock, { writeEvent: async event => {
                await db.query('INSERT INTO pg_temp.reader_audit VALUES ($1)', [event]);
                if (afterAudit) await afterAudit();
            } });
            await work({ db, a, b, c, reference, clock, audit, catalogue, rule, setAfterAudit(fn) { afterAudit = fn; } });
        } finally { await db.query('ROLLBACK'); }
    }
    require('./privateHealthProofConfirmationPostgres')(withFixture);
    require('./privateSupplierRequestPostgres')(withFixture);
    test('0052 private reader isolates colliding scopes, audits atomically and denies a later paid-plan revocation',
        () => withFixture(async ({ db,a,b,c,reference,clock,audit,catalogue,setAfterAudit }) => {
            const read = (f, selected = reference, context = f.context) => readHealthProofPack({
                database: f.database, clock: clock.now, audit, catalogue
            }, context, selected);
            for (const [f,status] of [[a,'Evidence reviewed'],[b,'Follow-up needed'],[c,'Evidence not reviewed']]) {
                expect(await read(f)).toEqual({ expiresAt: expect.any(String), items: [{ topic: 'Restore test', status }] });
            }
            await expect(read(a, { ...reference, serviceId: randomUUID() })).rejects.toMatchObject({ statusCode: 403 });
            await expect(read(a, { ...reference, documentId: randomUUID() })).rejects.toMatchObject({ statusCode: 403 });
            // An authentic context for a second subject cannot borrow the editor's database session.
            const foreign = await createContext(a.scope, clock, randomUUID() + ':' + randomUUID());
            await expect(read(a, reference, foreign)).rejects.toMatchObject({ statusCode: 403 });
            setAfterAudit(async () => {
                await db.query("SELECT set_config('nofries.health_revoke_document_id',$1,true)", [reference.documentId]);
                expect((await db.query('UPDATE nofries.dashboard_health_documents SET revoked_at=statement_timestamp()')).rowCount).toBe(1);
            });
            await expect(read(a)).rejects.toMatchObject({ statusCode: 403 });
            setAfterAudit(null);
            const events = (await db.query('SELECT payload FROM pg_temp.reader_audit')).rows;
            expect(events).toHaveLength(3);
            expect(JSON.stringify(events)).not.toContain(reference.documentId);
            expect((await read(a)).items).toHaveLength(1);
            await db.query(`INSERT INTO nofries.dashboard_paid_framework_access
                (tenant_id,organisation_id,product_grant_id,module_id,profile_id,version,revision,granted,operation_id,operator_subject,reason_sha256)
                VALUES ($1,$2,'synthetic-product',$3,$4,$5,1,false,$6,$7,$8)`,
            [a.scope.tenantId,a.scope.organisationId,tuples[0].moduleId,tuples[0].profileId,tuples[0].version,randomUUID(),a.subjectKey,'0'.repeat(64)]);
            await expect(read(a)).rejects.toMatchObject({ statusCode: 403 });
            expect((await read(b)).items[0].status).toBe('Follow-up needed');
        }));
};
