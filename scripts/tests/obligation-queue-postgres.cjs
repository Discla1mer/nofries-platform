'use strict';
// Composition check on the synthetic loopback CI database after 0049.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');
const { readMonthlyQueue, FEATURE } = require('../../api/shared/obligations/monthlyReviewQueue');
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
        const f = ncscFixture({ now: clock.now(), tenantId: 'synthetic-' + randomUUID(),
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
        await db.query(`INSERT INTO nofries.dashboard_obligation_reviews
            (tenant_id,organisation_id,requirement_id,obligation_id,edition,review_id,proof_kind,observed_at,reviewed_at)
            VALUES ($1,$2,$3,'example.contract.restore','1',$4,'self_reported','2028-01-01Z','2028-01-31Z')`,
        [tenantId,organisationId,ids[0],randomUUID()]);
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
        assert.deepEqual(due.proof, { kind: 'self_reported', observedOn: '2028-01-01', ageDays: 59,
            reviewedOn: '2028-01-31', reviewedBy: 'you' });
        assert.equal(events.length, 2);
        console.log('Passed restricted queue reads before and on the leap-day calendar anniversary.');
    } finally { try { await db.query('ROLLBACK'); } finally { await db.end(); } }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
