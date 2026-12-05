'use strict';

// Native checks of migration 0044 (#1008 review of not applicable answers), registered
// by the disposable PostgreSQL suite. Each run creates and drops its own synthetic
// database and restricted role; no application database is selected.
const crypto = require('node:crypto');
const { applyMigrations } = require('../../scripts/db-migrate');

const SUBJECT = '72000000-0000-4000-8000-000000000001:72000000-0000-4000-8000-000000000002';
const MODULE = 'ncsc-cyber-security';
const REASON = 'a'.repeat(64);
// Parameters keep the 0042 order: tenant, organisation, module, item, decision, assessment, subject.
const INSERT = `INSERT INTO nofries.dashboard_applicability_reviews
    (tenant_id, organisation_id, module_id, item_id, decision, assessment_id, decided_at, decided_by, rationale_sha256)
    VALUES ($1, $2, $3, $4, $5, $6, date_trunc('milliseconds', clock_timestamp()), $7, '${REASON}')`;
const TABLE = 'nofries.dashboard_applicability_reviews';
const quoteIdentifier = value => `"${String(value).replace(/"/g, '""')}"`;
const quoteLiteral = value => `'${String(value).replace(/'/g, "''")}'`;
function urlFor(value, overrides = {}) {
    const parsed = new URL(value);
    if (overrides.database) parsed.pathname = `/${overrides.database}`;
    if (overrides.username) parsed.username = overrides.username;
    if (overrides.password) parsed.password = overrides.password;
    return parsed.toString();
}
function localTestUrl(env = process.env) {
    const value = String(env.NOFRIES_TEST_DATABASE_URL || '').trim();
    if (!value) return null;
    const parsed = new URL(value);
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) || parsed.search || parsed.hash) {
        throw new Error('Applicability review proof requires an explicitly configured loopback-only disposable PostgreSQL server.');
    }
    return value;
}
const testUrl = localTestUrl();

module.exports = function registerApplicabilityReviewTests() {
(testUrl ? describe : describe.skip)('applicability reviews (0044) with restricted real PostgreSQL', () => {
    const run = crypto.randomBytes(8).toString('hex');
    const databaseName = `applicability_reviews_${run}`, role = `applicability_reviews_runtime_${run}`, password = `synthetic-local-applicability-reviews-${run}`;
    const tenantA = crypto.randomUUID(), tenantB = crypto.randomUUID(), orgA = crypto.randomUUID(), orgB = crypto.randomUUID();
    let controlPool, ownerPool, runtimePool, databaseCreated = false, roleCreated = false;
    const capture = promise => promise.then(value => ({ value }), error => ({ error }));
    const orgOf = tenantId => tenantId === tenantA ? orgA : orgB;
    async function asTenant(tenantId, work, organisationId = orgOf(tenantId), subject = SUBJECT, isolation = 'READ COMMITTED') {
        const client = await runtimePool.connect();
        try {
            await client.query(`BEGIN ISOLATION LEVEL ${isolation}`);
            await client.query("SELECT set_config('nofries.tenant_id', $1, true), set_config('nofries.organisation_id', $2, true), set_config('nofries.subject_key', $3, true)",
                [tenantId, organisationId, subject]);
            const result = await capture(Promise.resolve().then(() => work(client)));
            await client.query(result.error ? 'ROLLBACK' : 'COMMIT');
            return result;
        } finally { client.release(); }
    }
    const event = (tenantId, organisationId, itemId, kind = 'approved', assessmentId = 'a1') =>
        asTenant(tenantId, c => c.query(INSERT, [tenantId, organisationId, MODULE, itemId, kind, assessmentId, SUBJECT]));
    beforeAll(async () => {
        const { Pool } = require('pg');
        controlPool = new Pool({ connectionString: testUrl, max: 2 });
        await controlPool.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`); databaseCreated = true;
        ownerPool = new Pool({ connectionString: urlFor(testUrl, { database: databaseName }), max: 4 });
        await applyMigrations({ pool: ownerPool });
        await controlPool.query(`CREATE ROLE ${quoteIdentifier(role)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD ${quoteLiteral(password)}`);
        roleCreated = true;
        await controlPool.query(`GRANT nofries_runtime TO ${quoteIdentifier(role)}`);
        runtimePool = new Pool({ connectionString: urlFor(testUrl, { database: databaseName, username: role, password }),
            max: 4, statement_timeout: 15000 });
        for (const [tenantId, organisationId] of [[tenantA, orgA], [tenantB, orgB]]) {
            await ownerPool.query('INSERT INTO nofries.dashboard_tenants (tenant_id,schema_version,revision,payload) VALUES ($1,1,0,$2::jsonb)',
                [tenantId, JSON.stringify({ schemaVersion: 1, tenantId, displayName: 'Synthetic tenant', recordStatus: 'active', revision: 0 })]);
            await ownerPool.query('INSERT INTO nofries.dashboard_organisations (tenant_id,organisation_id,schema_version,revision,payload) VALUES ($1,$2,1,0,$3::jsonb)',
                [tenantId, organisationId, JSON.stringify({ schemaVersion: 1, tenantId, organisationId, displayName: 'Synthetic organisation',
                    domains: [], recordStatus: 'active', revision: 0 })]);
        }
    }, 30000);
    afterAll(async () => {
        if (runtimePool) await runtimePool.end();
        if (ownerPool) await ownerPool.end();
        if (controlPool) {
            try {
                if (databaseCreated) await controlPool.query(`DROP DATABASE ${quoteIdentifier(databaseName)}`);
                if (roleCreated) await controlPool.query(`DROP ROLE ${quoteIdentifier(role)}`);
            } finally { await controlPool.end(); }
        }
    });

    test('table forces RLS; runtime may only read and insert; wipe deletes reading tenant_id', async () => {
        const rel = (await ownerPool.query(`SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='${TABLE}'::regclass`)).rows[0];
        expect(rel).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
        const privileges = (await runtimePool.query(`SELECT ${['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'].map(name =>
            `has_table_privilege(current_user,'${TABLE}','${name}') AS "${name}"`).join(',')}`)).rows[0];
        expect(privileges).toEqual({ SELECT: true, INSERT: true, UPDATE: false, DELETE: false, TRUNCATE: false });
        const wipe = (await ownerPool.query(`SELECT has_table_privilege('nofries_account_wipe','${TABLE}','DELETE') AS "delete",
            has_column_privilege('nofries_account_wipe','${TABLE}','tenant_id','SELECT') AS tenant,
            has_column_privilege('nofries_account_wipe','${TABLE}','item_id','SELECT') AS item,
            has_table_privilege('nofries_account_wipe','${TABLE}','INSERT,UPDATE,TRUNCATE') AS write`)).rows[0];
        expect(wipe).toEqual({ delete: true, tenant: true, item: false, write: false });
        const execute = (await ownerPool.query(`SELECT has_function_privilege('nofries_runtime','nofries.guard_applicability_review()','EXECUTE') AS runtime,
            has_function_privilege('public','nofries.guard_applicability_review()','EXECUTE') AS public`)).rows[0];
        expect(execute).toEqual({ runtime: false, public: false });
    });

    test('reviews stay inside their tenant, organisation and subject, and take only the two decisions', async () => {
        expect((await event(tenantA, orgA, 'q1')).error).toBeUndefined();
        expect((await event(tenantA, orgA, 'q1', 'rejected', 'a2')).error).toBeUndefined();
        expect((await asTenant(tenantB, c => c.query(`SELECT item_id FROM ${TABLE}`))).value.rows).toEqual([]);
        expect(String((await asTenant(tenantB, c => c.query(INSERT, [tenantA, orgA, MODULE, 'q9', 'approved', 'a1', SUBJECT]))).error)).toMatch(/row-level security/);
        const orgA2 = crypto.randomUUID();
        await ownerPool.query('INSERT INTO nofries.dashboard_organisations (tenant_id,organisation_id,schema_version,revision,payload) VALUES ($1,$2,1,0,$3::jsonb)',
            [tenantA, orgA2, JSON.stringify({ schemaVersion: 1, tenantId: tenantA, organisationId: orgA2, displayName: 'Synthetic organisation 2',
                domains: [], recordStatus: 'active', revision: 0 })]);
        expect(String((await asTenant(tenantA, c => c.query(INSERT, [tenantA, orgA2, MODULE, 'q2', 'approved', 'a1', SUBJECT]))).error)).toMatch(/row-level security/);
        const other = '72000000-0000-4000-8000-000000000003:72000000-0000-4000-8000-000000000004';
        expect(String((await asTenant(tenantA, c => c.query(INSERT, [tenantA, orgA, MODULE, 'q2', 'approved', 'a1', other]))).error)).toMatch(/row-level security/);
        expect(String((await event(tenantA, orgA, 'q3', 'accepted')).error)).toMatch(/check constraint/);
        expect((await asTenant(tenantA, c => c.query(INSERT, [tenantA, orgA2, MODULE, 'p1', 'approved', 'a1', SUBJECT]), orgA2)).error).toBeUndefined();
        expect((await asTenant(tenantA, c => c.query(`SELECT 1 FROM ${TABLE} WHERE item_id = 'p1'`))).value.rows).toEqual([]);
        const rows = (await asTenant(tenantA, c => c.query(`SELECT item_id, decision AS kind, assessment_id FROM ${TABLE} ORDER BY decision`))).value.rows;
        expect(rows).toEqual([{ item_id: 'q1', kind: 'approved', assessment_id: 'a1' }, { item_id: 'q1', kind: 'rejected', assessment_id: 'a2' }]);
    });

    test('rows are write-once and stamped now', async () => {
        await event(tenantA, orgA, 'w1');
        expect(String((await asTenant(tenantA, c => c.query(`UPDATE ${TABLE} SET decision = 'rejected' WHERE item_id = 'w1'`))).error)).toMatch(/permission denied/);
        expect(String((await asTenant(tenantA, c => c.query(`DELETE FROM ${TABLE} WHERE item_id = 'w1'`))).error)).toMatch(/permission denied/);
        expect(String((await asTenant(tenantA, c => c.query(`INSERT INTO ${TABLE}
            (tenant_id, organisation_id, module_id, item_id, decision, assessment_id, decided_at, decided_by, rationale_sha256)
            VALUES ($1, $2, $3, 'w9', 'approved', 'a1', date_trunc('milliseconds', clock_timestamp()) - interval '1 day', $4, '${REASON}')`, [tenantA, orgA, MODULE, SUBJECT]))).error))
            .toMatch(/applicability_review_invalid/);
        await expect(ownerPool.query(`UPDATE ${TABLE} SET decided_by = 'x' WHERE item_id = 'w1'`)).rejects.toThrow(/applicability_review_invalid/);
    });

    test('the wipe role deletes only the tenant it names', async () => {
        await event(tenantA, orgA, 'y1');
        await event(tenantB, orgB, 'z1');
        const before = (await ownerPool.query(`SELECT count(*)::int AS n FROM ${TABLE} WHERE tenant_id = $1`, [tenantB])).rows[0].n;
        const client = await ownerPool.connect();
        try {
            await client.query('BEGIN');
            await client.query('SET LOCAL ROLE nofries_account_wipe');
            await client.query("SELECT set_config('nofries.wipe_tenant_id', $1, true)", [tenantB]);
            expect((await client.query(`DELETE FROM ${TABLE} WHERE tenant_id = $1`, [tenantB])).rowCount).toBe(before);
            expect((await client.query(`DELETE FROM ${TABLE} WHERE tenant_id = $1`, [tenantA])).rowCount).toBe(0);
            await client.query('COMMIT');
        } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
        expect((await ownerPool.query(`SELECT count(*)::int AS n FROM ${TABLE} WHERE tenant_id = $1`, [tenantA])).rows[0].n).toBeGreaterThan(0);
    });
});
};
