'use strict';
// Composition check on the synthetic loopback CI database after 0049.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');
const { saveReviewScope, readReviewScope, linkReviewRequirement } = require('../../api/shared/obligations/reviewSetup');
const { recordSelfReportedReview } = require('../../api/shared/obligations/recordReview');
const { readMonthlyQueue, FEATURE } = require('../../api/shared/obligations/monthlyReviewQueue');
const { createObligationCatalogue } = require('../../api/shared/obligations/catalogue');
const { fields, evaluateObligation } = require('../../api/shared/obligations/applicability');
const { tuples } = require('../../api/shared/appLifecycle/paidFrameworkDecisions');
const { createPostgresDashboardRepository } = require('../../api/shared/appLifecycle/postgresDashboardRepository');
const { ncscFixture, createContext, createClock, createNcscAdapters, initialiseNcsc } = require('../../test/fixtures/ncscAssessmentFixture');

async function main() {
    const url = new URL(process.env.NOFRIES_TEST_DATABASE_URL);
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(url.pathname, '/nofries_ci');
    const db = new Client({ connectionString: url.href });
    await db.connect();
    try {
        await db.query('BEGIN');
        const clock = createClock('2028-02-28T23:00:00.000Z');
        const f = ncscFixture({ role: 'editor', now: clock.now(), tenantId: 'synthetic-' + randomUUID(),
            profileRefs: tuples.map(row => ({ profileId: row.profileId, profileVersion: row.version })) });
        const database = { withTenantTransaction: (tenant, work) => {
            assert.equal(tenant, f.scope.tenantId); return work(db);
        } };
        f.state.flags.enabled[FEATURE] = true;
        // Canonical grant ordering is checked by the bootstrap writer.
        f.state.entitlementState.grants[0].frameworks.sort((a,b) => a.profileId.localeCompare(b.profileId));
        const context = await createContext(f.scope, clock);
        const { tenantId, organisationId } = f.scope, subject = context.identity.subjectKey;
        await db.query("SELECT set_config('nofries.tenant_id',$1,true),set_config('nofries.organisation_id',$2,true),set_config('nofries.subject_key',$3,true)",
            [tenantId, organisationId, subject]);
        await db.query('SET LOCAL ROLE nofries_runtime');
        const bootstrap = createPostgresDashboardRepository({ database, clock: clock.now, authoriseAdministration: () => true });
        await initialiseNcsc(bootstrap, f, 'synthetic-queue-check');
        const ids = [randomUUID(), randomUUID()];
        for (const [order,id] of ids.entries()) {
            await db.query(`INSERT INTO nofries.dashboard_own_requirements
                (tenant_id,organisation_id,requirement_id,display_order,name,source,created_by)
                VALUES ($1,$2,$3,$4,'Restore a sample','Synthetic agreement',$5)`, [tenantId,organisationId,id,order,subject]);
            await db.query(`INSERT INTO nofries.dashboard_obligation_links
                (tenant_id,organisation_id,requirement_id,obligation_id,edition)
                VALUES ($1,$2,$3,'example.contract.restore','1')`, [tenantId,organisationId,id]);
        }
        // Only the fixture owner can set a historical review date.
        await db.query('RESET ROLE');
        const historical = randomUUID();
        await db.query(`INSERT INTO nofries.dashboard_obligation_reviews
            (tenant_id,organisation_id,requirement_id,obligation_id,edition,review_id,proof_kind,observed_at,reviewed_at)
            VALUES ($1,$2,$3,'example.contract.restore','1',$4,'self_reported','2028-01-01Z','2028-01-31Z')`,
        [tenantId,organisationId,ids[0],historical]);
        await db.query('SET LOCAL ROLE nofries_runtime');
        const { audit, events } = createNcscAdapters(clock);
        const deps = { database, clock: clock.now, audit, decide: (ref, profile, asOf) => {
            assert.deepEqual(profile, {}); return { ...ref, asOf, status: 'unknown' };
        } };
        const before = await readMonthlyQueue(deps, context);
        assert.deepEqual(before.items.map(row => row.requirementId), [ids[1]]);
        assert.equal(before.items[0].proof, null);
        clock.set('2028-02-29T00:00:00.000Z');
        const after = await readMonthlyQueue(deps, context);
        assert.equal(after.items.length, 2);
        const due = after.items.find(row => row.requirementId === ids[0]);
        assert.equal(due.dueOn, '2028-02-29');
        assert.deepEqual(due.proof, { reviewId: historical, kind: 'self_reported', observedOn: '2028-01-01', ageDays: 59,
            reviewedOn: '2028-01-31', reviewedBy: 'you' });
        assert.equal(events.length, 2);
        const op = { requirementId: ids[1], id: 'example.contract.restore', version: '1', expectedReviewId: null,
            reviewId: randomUUID(), observedOn: '2026-01-01' };
        await assert.rejects(recordSelfReportedReview(deps,context,op), { code: 'obligation_scope_unconfirmed' });
        const catalogue = createObligationCatalogue({ editions: [{
            id: op.id, version: op.version, title: 'Review a synthetic restore',
            sourceType: 'contract', citation: { label: 'Sample clause', url: null },
            effectiveOn: '2026-01-01', reviewOn: '2028-12-01', publication: 'published',
            appliesWhen: [], exceptions: [], requiredProof: ['Self-report']
        }], controls: [], mappings: [] }, fields);
        const writer = { ...deps, decide(ref, profile, asOf) {
            const edition = catalogue.edition(ref);
            return edition && evaluateObligation(edition, profile, asOf);
        } };
        for (const [setting, expected] of [['organisation_id', organisationId], ['subject_key', subject], ['tenant_id', tenantId]]) {
            await db.query("SELECT set_config($1,'synthetic-peer',true)", ['nofries.' + setting]);
            await assert.rejects(recordSelfReportedReview(writer,context,op));
            await db.query("SELECT set_config($1,$2,true)", ['nofries.' + setting, expected]);
        }
        await assert.rejects(recordSelfReportedReview(writer,context,{ ...op, requirementId: randomUUID() }),
            { code: 'obligation_link_not_found' });
        assert.deepEqual(await recordSelfReportedReview(writer,context,op), { reviewId: op.reviewId });
        assert.deepEqual(await recordSelfReportedReview(writer,context,op), { reviewId: op.reviewId });
        assert.equal(events.length, 3);
        await assert.rejects(recordSelfReportedReview(writer,context,{ ...op,observedOn: '2026-01-02' }), { statusCode: 409 });
        await assert.rejects(recordSelfReportedReview(writer,context,{ ...op,reviewId: randomUUID() }), { statusCode: 409 });
        await assert.rejects(recordSelfReportedReview(writer,context,{ ...op,proofKind: 'system_observed' }), { statusCode: 400 });
        await assert.rejects(recordSelfReportedReview(writer,context,{ ...op,expectedReviewId: randomUUID() }), { statusCode: 409 });
        const successor = { ...op, reviewId: randomUUID(), expectedReviewId: op.reviewId };
        assert.deepEqual(await recordSelfReportedReview(writer,context,successor), { reviewId: successor.reviewId });
        assert.deepEqual(await recordSelfReportedReview(writer,context,op), { reviewId: op.reviewId });
        assert.deepEqual(await recordSelfReportedReview(writer,context,successor), { reviewId: successor.reviewId });
        await assert.rejects(recordSelfReportedReview(writer,context,{ ...successor,expectedReviewId: null }), { statusCode: 409 });
        const stored = await db.query(`SELECT proof_kind, reviewed_by = $2 AS mine, reviewed_at >= observed_at AS dated
            FROM nofries.dashboard_obligation_reviews WHERE review_id = $1`, [op.reviewId, subject]);
        assert.deepEqual(stored.rows, [{ proof_kind: 'self_reported', mine: true, dated: true }]);
        assert.equal(events.length, 4);
        const newRef = { id: 'example.contract.second', version: '2', requirementId: ids[1] };
        const setup = { ...writer, vocabulary: { activities: ['supplier-management','online-sales'], auPresence: ['yes','no'] },
            catalogue: { edition: ref => ref.id === newRef.id && ref.version === newRef.version ? ref : null } };
        assert.deepEqual(await readReviewScope(setup,context), { revision: null, profile: {} });
        const claim = { expectedRevision: null, profile: { activities: ['supplier-management','online-sales'] } };
        const saved = await saveReviewScope(setup,context,claim);
        assert.equal(saved.revision, 1);
        assert.deepEqual(saved.profile.activities, ['online-sales','supplier-management']);
        const auditCount = events.length;
        assert.deepEqual(await saveReviewScope(setup,context,claim), saved);
        assert.equal(events.length, auditCount);
        await assert.rejects(saveReviewScope(setup,context,{ expectedRevision: null, profile: { auPresence: 'no' } }), { statusCode: 409 });
        assert.deepEqual(await saveReviewScope(setup,context,{ expectedRevision: 1, profile: { activities: [] } }),
            { revision: 2, profile: { activities: [] } });
        assert.deepEqual(await readReviewScope(setup,context), { revision: 2, profile: { activities: [] } });
        assert.deepEqual(await linkReviewRequirement(setup,context,newRef), newRef);
        const afterLink = events.length;
        assert.deepEqual(await linkReviewRequirement(setup,context,newRef), newRef);
        assert.equal(events.length, afterLink);
        await assert.rejects(linkReviewRequirement(setup,context,{ ...newRef,version: '3' }), { statusCode: 404 });
        await assert.rejects(linkReviewRequirement(setup,context,{ ...newRef,requirementId: randomUUID() }), { statusCode: 404 });
        console.log('Passed scoped profile revision, retry, edition linking and unknown requirement checks.');
        console.log('Passed restricted proof write, retry, conflict and provenance checks.');
        console.log('Passed restricted queue reads before and on the leap-day calendar anniversary.');
    } finally { try { await db.query('ROLLBACK'); } finally { await db.end(); } }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
