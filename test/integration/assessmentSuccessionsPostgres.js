'use strict';

// Native checks of migration 0041 (#948 live assessment successions), registered
// by the disposable PostgreSQL suite. Each run creates and drops its own synthetic
// database and restricted role; no application database is selected.
const crypto = require('node:crypto');
const { applyMigrations } = require('../../scripts/db-migrate');

const SUBJECT = '72000000-0000-4000-8000-000000000001:72000000-0000-4000-8000-000000000002';
const MODULE = 'ncsc-cyber-security';
const INSERT = `INSERT INTO nofries.dashboard_assessment_successions
    (tenant_id, organisation_id, module_id, assessment_id, supersedes_assessment_id, recorded_at, recorded_by)
    VALUES ($1, $2, $3, $4, $5, date_trunc('milliseconds', clock_timestamp()), $6)`;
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
        throw new Error('Assessment succession proof requires an explicitly configured loopback-only disposable PostgreSQL server.');
    }
    return value;
}
const testUrl = localTestUrl();

module.exports = function registerAssessmentSuccessionTests() {
(testUrl ? describe : describe.skip)('assessment successions (0041) with restricted real PostgreSQL', () => {
    const run = crypto.randomBytes(8).toString('hex');
    const databaseName = `successions_${run}`, role = `succession_runtime_${run}`, password = `synthetic-local-succession-${run}`;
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
    const link = (tenantId, organisationId, assessmentId, supersedes) =>
        asTenant(tenantId, c => c.query(INSERT, [tenantId, organisationId, MODULE, assessmentId, supersedes, SUBJECT]));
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
        const rel = (await ownerPool.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='nofries.dashboard_assessment_successions'::regclass")).rows[0];
        expect(rel).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
        const privileges = (await runtimePool.query(`SELECT ${['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'].map(name =>
            `has_table_privilege(current_user,'nofries.dashboard_assessment_successions','${name}') AS "${name}"`).join(',')}`)).rows[0];
        expect(privileges).toEqual({ SELECT: true, INSERT: true, UPDATE: false, DELETE: false, TRUNCATE: false });
        const wipe = (await ownerPool.query(`SELECT has_table_privilege('nofries_account_wipe','nofries.dashboard_assessment_successions','DELETE') AS "delete",
            has_column_privilege('nofries_account_wipe','nofries.dashboard_assessment_successions','tenant_id','SELECT') AS tenant,
            has_column_privilege('nofries_account_wipe','nofries.dashboard_assessment_successions','assessment_id','SELECT') AS assessment,
            has_table_privilege('nofries_account_wipe','nofries.dashboard_assessment_successions','INSERT,UPDATE,TRUNCATE') AS write`)).rows[0];
        expect(wipe).toEqual({ delete: true, tenant: true, assessment: false, write: false });
        const execute = (await ownerPool.query(`SELECT has_function_privilege('nofries_runtime','nofries.guard_assessment_succession()','EXECUTE') AS runtime,
            has_function_privilege('public','nofries.guard_assessment_succession()','EXECUTE') AS public`)).rows[0];
        expect(execute).toEqual({ runtime: false, public: false });
    });

    test('a chain grows one link at a time inside its own tenant and cannot fork, loop or point at itself', async () => {
        expect((await link(tenantA, orgA, 'a2', 'a1')).error).toBeUndefined();
        expect((await link(tenantA, orgA, 'a3', 'a2')).error).toBeUndefined();
        // Another tenant sees nothing and cannot write into tenant A.
        expect((await asTenant(tenantB, c => c.query('SELECT assessment_id FROM nofries.dashboard_assessment_successions'))).value.rows).toEqual([]);
        expect(String((await asTenant(tenantB, c => c.query(INSERT, [tenantA, orgA, MODULE, 'b9', 'a3', SUBJECT]))).error)).toMatch(/row-level security/);
        // a2 is already superseded by a3: a second successor is a fork.
        expect(String((await link(tenantA, orgA, 'a3-fork', 'a2')).error)).toMatch(/duplicate key/);
        // a1 already supersedes nothing new; making a2 again (already superseded) is refused.
        expect(String((await link(tenantA, orgA, 'a1', 'a3')).error)).toMatch(/assessment_succession_invalid/);
        expect(String((await link(tenantA, orgA, 'a4', 'a4')).error)).toMatch(/check constraint/);
        // Same IDs in another module or tenant are independent chains.
        expect((await asTenant(tenantA, c => c.query(INSERT, [tenantA, orgA, 'iso27001-readiness', 'a2', 'a1', SUBJECT]))).error).toBeUndefined();
        expect((await link(tenantB, orgB, 'a2', 'a1')).error).toBeUndefined();
        const rows = (await asTenant(tenantA, c => c.query("SELECT assessment_id, supersedes_assessment_id FROM nofries.dashboard_assessment_successions WHERE module_id = $1 ORDER BY recorded_at, assessment_id", [MODULE]))).value.rows;
        expect(rows).toEqual([{ assessment_id: 'a2', supersedes_assessment_id: 'a1' }, { assessment_id: 'a3', supersedes_assessment_id: 'a2' }]);
    });

    test('two concurrent opposite links cannot both commit a cycle', async () => {
        // Connection one inserts c2 -> c1 and holds its transaction open; connection
        // two inserts c1 -> c2 and must wait on the chain lock, then see c2 -> c1.
        const first = await runtimePool.connect(), second = await runtimePool.connect();
        try {
            for (const client of [first, second]) {
                await client.query('BEGIN');
                await client.query("SELECT set_config('nofries.tenant_id', $1, true), set_config('nofries.organisation_id', $2, true), set_config('nofries.subject_key', $3, true)",
                    [tenantA, orgA, SUBJECT]);
            }
            await first.query(INSERT, [tenantA, orgA, MODULE, 'c2', 'c1', SUBJECT]);
            const racing = capture(second.query(INSERT, [tenantA, orgA, MODULE, 'c1', 'c2', SUBJECT]));
            // The second insert is blocked on the lock, not finished.
            const early = await Promise.race([racing.then(() => 'done'), new Promise(resolve => setTimeout(() => resolve('waiting'), 300))]);
            expect(early).toBe('waiting');
            await first.query('COMMIT');
            expect(String((await racing).error)).toMatch(/assessment_succession_invalid/);
            await second.query('ROLLBACK');
        } finally { first.release(); second.release(); }
        const rows = (await asTenant(tenantA, c => c.query("SELECT assessment_id FROM nofries.dashboard_assessment_successions WHERE assessment_id IN ('c1','c2') ORDER BY 1"))).value.rows;
        expect(rows).toEqual([{ assessment_id: 'c2' }]);
    });

    test('the signed-in organisation and subject bind every read and write; REPEATABLE READ is refused', async () => {
        const orgA2 = crypto.randomUUID();
        await ownerPool.query('INSERT INTO nofries.dashboard_organisations (tenant_id,organisation_id,schema_version,revision,payload) VALUES ($1,$2,1,0,$3::jsonb)',
            [tenantA, orgA2, JSON.stringify({ schemaVersion: 1, tenantId: tenantA, organisationId: orgA2, displayName: 'Synthetic organisation 2',
                domains: [], recordStatus: 'active', revision: 0 })]);
        // Signed in to org A: cannot write a link for org A2 in the same tenant, nor as another subject.
        expect(String((await asTenant(tenantA, c => c.query(INSERT, [tenantA, orgA2, MODULE, 'o2', 'o1', SUBJECT]))).error)).toMatch(/row-level security/);
        const other = '72000000-0000-4000-8000-000000000003:72000000-0000-4000-8000-000000000004';
        expect(String((await asTenant(tenantA, c => c.query(INSERT, [tenantA, orgA, MODULE, 'o2', 'o1', other]))).error)).toMatch(/row-level security/);
        expect(String((await asTenant(tenantA, c => c.query(INSERT, [tenantA, orgA, MODULE, 'o2', 'o1', 'not-a-subject']), orgA, 'not-a-subject')).error)).toMatch(/check constraint/);
        // Org A2's own link is invisible from org A.
        expect((await asTenant(tenantA, c => c.query(INSERT, [tenantA, orgA2, MODULE, 'p2', 'p1', SUBJECT]), orgA2)).error).toBeUndefined();
        expect((await asTenant(tenantA, c => c.query("SELECT 1 FROM nofries.dashboard_assessment_successions WHERE assessment_id = 'p2'"))).value.rows).toEqual([]);
        expect(String((await asTenant(tenantA, c => c.query(INSERT, [tenantA, orgA, MODULE, 'r2', 'r1', SUBJECT]), orgA, SUBJECT, 'REPEATABLE READ')).error))
            .toMatch(/assessment_succession_isolation/);
    });

    test('rows are write-once and stamped now', async () => {
        await link(tenantA, orgA, 'w2', 'w1');
        expect(String((await asTenant(tenantA, c => c.query("UPDATE nofries.dashboard_assessment_successions SET supersedes_assessment_id = 'w0' WHERE assessment_id = 'w2'"))).error)).toMatch(/permission denied/);
        expect(String((await asTenant(tenantA, c => c.query("DELETE FROM nofries.dashboard_assessment_successions WHERE assessment_id = 'w2'"))).error)).toMatch(/permission denied/);
        expect(String((await asTenant(tenantA, c => c.query(`INSERT INTO nofries.dashboard_assessment_successions
            (tenant_id, organisation_id, module_id, assessment_id, supersedes_assessment_id, recorded_at, recorded_by)
            VALUES ($1, $2, $3, 'w9', 'w8', date_trunc('milliseconds', clock_timestamp()) - interval '1 day', $4)`, [tenantA, orgA, MODULE, SUBJECT]))).error))
            .toMatch(/assessment_succession_invalid/);
        // The owner cannot rewrite a row either: the guard refuses every update.
        await expect(ownerPool.query("UPDATE nofries.dashboard_assessment_successions SET recorded_by = 'x' WHERE assessment_id = 'w2'"))
            .rejects.toThrow(/assessment_succession_invalid/);
    });

    test('the wipe role deletes only the tenant it names', async () => {
        await link(tenantA, orgA, 'y2', 'y1');
        await link(tenantB, orgB, 'z2', 'z1');
        const before = (await ownerPool.query('SELECT count(*)::int AS n FROM nofries.dashboard_assessment_successions WHERE tenant_id = $1', [tenantB])).rows[0].n;
        const client = await ownerPool.connect();
        try {
            await client.query('BEGIN');
            await client.query('SET LOCAL ROLE nofries_account_wipe');
            await client.query("SELECT set_config('nofries.wipe_tenant_id', $1, true)", [tenantB]);
            const removed = await client.query('DELETE FROM nofries.dashboard_assessment_successions WHERE tenant_id = $1', [tenantB]);
            expect(removed.rowCount).toBe(before);
            expect((await client.query('DELETE FROM nofries.dashboard_assessment_successions WHERE tenant_id = $1', [tenantA])).rowCount).toBe(0);
            await client.query('COMMIT');
        } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
        expect((await ownerPool.query('SELECT count(*)::int AS n FROM nofries.dashboard_assessment_successions WHERE tenant_id = $1', [tenantA])).rows[0].n).toBeGreaterThan(0);
    });
});
};
