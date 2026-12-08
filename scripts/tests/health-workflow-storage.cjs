'use strict';

// Run from the repository root against the disposable, migrated localhost test database.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Client } = require('pg');
const { ncscFixture, createContext, createClock, NOW } = require('../../test/fixtures/ncscAssessmentFixture');
const { paidSnapshot, sameTuple, tuples } = require('../../api/shared/appLifecycle/paidFrameworkDecisions');
const { resolveAssessmentAccess } = require('../../api/shared/appLifecycle/dashboardResourceAuthority');

const reference = 'nz.health.supplier-proof-review';
const id = '11000000-0000-4000-8000-000000000001';
const requestId = '11000000-0000-4000-8000-000000000002';
const end = new Date(Date.parse(NOW) + 86400000).toISOString();
const profileRefs = tuples.map(({ profileId, version }) => ({ profileId, profileVersion: version }));

async function run(db) {
    const query = (sql, values) => db.query(sql, values);
    const f = ncscFixture({ role: 'editor', profileRefs });
    const context = await createContext(f.scope, createClock());
    const { tenantId, organisationId } = f.scope;
    const otherTenant = 'second-tenant', otherOrg = 'second-org', service = 'service-one';
    const decisions = []; // Substitute the paid-decision query result; use the application access evaluators.
    async function authorise(permission) {
        const raw = structuredClone(f.state);
        const snapshot = await paidSnapshot({ query: async () => ({ rows: decisions }) }, f.scope, raw, NOW);
        resolveAssessmentAccess(snapshot, context, permission, NOW,
            active => tuples.every(pin => active.some(row => sameTuple(pin, row))));
    }
    async function scope(tenant, org, serviceId) {
        await query(`SELECT set_config('nofries.tenant_id',$1,true),set_config('nofries.organisation_id',$2,true),
            set_config('health_rehearsal.service_id',$3,true),set_config('nofries.subject_key',$4,true)`,
        [tenant, org, serviceId, f.subjectKey]);
    }
    async function approve(kind, documentId, selected, expiry, edition = '1') {
        await authorise('assessment.write');
        return query(`INSERT INTO pg_temp.health_document
            (tenant_id,organisation_id,service_id,document_id,requirement_id,obligation_id,edition,kind,
             approved_by,approved_at,expires_at,restore)
            VALUES (current_setting('nofries.tenant_id'), current_setting('nofries.organisation_id'),
                current_setting('health_rehearsal.service_id'),$1,'requirement',$2,$3,$4,
                current_setting('nofries.subject_key'),$5,$6,$7)`,
        [documentId, reference, edition, kind, NOW, expiry, selected]);
    }
    let projections = 0;
    async function project(at = NOW) {
        projections++;
        return (await query(`SELECT expires_at AS expiry, jsonb_strip_nulls(jsonb_build_object(
            'mfa',mfa,'access',access,'logging',logging,'backup',backup,'restore',restore,
            'offshore',offshore,'breach',breach)) AS fields FROM pg_temp.health_document
            WHERE kind='pack' AND document_id=$1 AND revoked_at IS NULL AND approved_at <= $2 AND $2 < expires_at`,
        [id, at])).rows;
    }
    async function review(at = NOW) {
        await authorise('assessment.read');
        return project(at);
    }
    async function rejectedStatement(work, code) {
        await query('SAVEPOINT invalid_input');
        await assert.rejects(work, { code });
        await query('ROLLBACK TO SAVEPOINT invalid_input');
        await query('RELEASE SAVEPOINT invalid_input');
    }
    const model = readFileSync(join(__dirname, 'fixtures/health-workflow-storage.sql'), 'utf8');
    await query(model);
    for (const [tenant, org] of [[tenantId, organisationId], [otherTenant, organisationId], [tenantId, otherOrg]]) {
        await query('INSERT INTO pg_temp.service_fixture VALUES ($1,$2,$3)', [tenant, org, service]);
        await query("INSERT INTO pg_temp.obligation_fixture VALUES ($1,$2,'requirement',$3,'1')", [tenant, org, reference]);
    }
    await query("INSERT INTO pg_temp.service_fixture VALUES ($1,$2,'other-service')", [tenantId, organisationId]);
    // Seed the same document ID in three neighbouring scopes. Only restore is selected.
    for (const [tenant, org, selectedService] of [[otherTenant, organisationId, service],
        [tenantId, otherOrg, service], [tenantId, organisationId, 'other-service']]) {
        await query(`INSERT INTO pg_temp.health_document
            (tenant_id,organisation_id,service_id,document_id,requirement_id,obligation_id,edition,
             kind,approved_by,approved_at,expires_at,restore)
            VALUES ($1,$2,$3,$4,'requirement',$5,'1','pack',$6,$7,$8,'gap')`,
        [tenant, org, selectedService, id, reference, f.subjectKey, NOW, end]);
    }
    await query('SET LOCAL ROLE nofries_runtime');
    assert.equal((await query("SELECT rolbypassrls OR rolsuper AS elevated FROM pg_roles WHERE rolname=current_user")).rows[0].elevated, false);
    await scope(tenantId, organisationId, service);
    assert.deepEqual(await review(), []);
    await rejectedStatement(() => approve('pack', id, null, end), '23514');
    await rejectedStatement(() => approve('pack', id, 'unbounded text', end), '23514');
    await rejectedStatement(() => approve('pack', id, 'reviewed', end, 'obsolete'), '23503');
    await approve('request', requestId, 'requested', null);
    assert.deepEqual(await review(), []);
    await approve('pack', id, 'reviewed', end);
    const approved = [{ expiry: new Date(end), fields: { restore: 'reviewed' } }];
    assert.deepEqual(await review(), approved);
    assert.deepEqual(await review(new Date(Date.parse(end) - 1).toISOString()), approved);
    assert.deepEqual(await review(end), []);
    await rejectedStatement(() => query("UPDATE pg_temp.health_document SET restore='gap'"), '42501');
    await rejectedStatement(() => query("UPDATE pg_temp.health_document SET revoked_at=NULL WHERE document_id=$1", [id]), '42501');
    const beforeLoss = projections;
    decisions.push({ ...tuples[0], granted: false });
    await assert.rejects(review, { statusCode: 403 });
    await assert.rejects(() => approve('request', requestId, 'requested', null), { statusCode: 403 });
    assert.equal(projections, beforeLoss);
    decisions.length = 0;
    // Exercise the database policy directly, independently of the editor fixture's tenant.
    for (const [tenant, org, selectedService] of [[otherTenant, organisationId, service],
        [tenantId, otherOrg, service], [tenantId, organisationId, 'other-service']]) {
        await scope(tenant, org, selectedService);
        assert.deepEqual(await project(), [{ expiry: new Date(end), fields: { restore: 'gap' } }]);
    }
    await scope(tenantId, organisationId, 'unknown-service');
    assert.deepEqual(await project(), []);
    await query("SELECT set_config('nofries.subject_key','',true)");
    await query("SELECT set_config('health_rehearsal.service_id',$1,true)", [service]);
    assert.deepEqual(await project(), []);
    await scope(tenantId, organisationId, service);
    const revoke = () => query('UPDATE pg_temp.health_document SET revoked_at=$2 WHERE document_id=$1 AND revoked_at IS NULL', [id, NOW]);
    await query('SAVEPOINT before_revoke');
    assert.equal((await revoke()).rowCount, 1);
    assert.deepEqual(await review(), []);
    assert.equal((await revoke()).rowCount, 0);
    await query('ROLLBACK TO SAVEPOINT before_revoke');
    assert.deepEqual(await review(), approved);
    assert.equal((await revoke()).rowCount, 1);
    await query('SET LOCAL ROLE nofries_account_wipe');
    await query("SELECT set_config('nofries.wipe_tenant_id',$1,true)", [tenantId]);
    assert.equal((await query('DELETE FROM pg_temp.health_document')).rowCount, 4);
    await query('SET LOCAL ROLE nofries_runtime');
    assert.equal((await query('SELECT count(*)::integer AS n FROM pg_temp.health_document')).rows[0].n, 0);
    await scope(otherTenant, organisationId, service);
    assert.deepEqual((await query('SELECT restore FROM pg_temp.health_document')).rows, [{ restore: 'gap' }]);
}

async function main() {
    const url = new URL(process.env.NOFRIES_TEST_DATABASE_URL || 'about:blank');
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== '127.0.0.1' ||
        url.pathname !== '/nofries_ci' || url.search || url.hash) throw new Error('Use the disposable localhost nofries_ci database.');
    const db = new Client({ connectionString: url.href, connectionTimeoutMillis: 3000 });
    await db.connect();
    try {
        await db.query('BEGIN');
        await run(db);
    } finally {
        try { await db.query('ROLLBACK'); } finally { await db.end(); }
    }
    console.log('Passed: manual selection, plan loss, private projection, scope isolation, expiry, revoke, rollback and tenant wipe.');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
