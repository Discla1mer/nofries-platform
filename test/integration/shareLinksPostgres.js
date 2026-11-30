'use strict';

// Native checks of migration 0037 (#778 share links), registered by the disposable
// PostgreSQL suite. Each run creates and drops its own synthetic database and
// restricted role; no application database is selected.
const crypto = require('node:crypto');
const { applyMigrations } = require('../../scripts/db-migrate');

const SUBJECT = '70000000-0000-4000-8000-000000000001:70000000-0000-4000-8000-000000000002';
const OTHER = '71000000-0000-4000-8000-000000000001:71000000-0000-4000-8000-000000000002';
const INSERT = `INSERT INTO nofries.dashboard_share_links
    (share_id, tenant_id, organisation_id, token_sha256, summary, created_by, created_at, expires_at, view_count)
    VALUES ($1, $2, $3, $4, $5::jsonb, $6, date_trunc('milliseconds', clock_timestamp()), date_trunc('milliseconds', clock_timestamp()) + interval '90 days', 0)`;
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
        throw new Error('Share link proof requires an explicitly configured loopback-only disposable PostgreSQL server.');
    }
    return value;
}
const testUrl = localTestUrl();

module.exports = function registerShareLinkTests() {
(testUrl ? describe : describe.skip)('share links (0037) with restricted real PostgreSQL', () => {
    const run = crypto.randomBytes(8).toString('hex');
    const databaseName = `share_links_${run}`, role = `share_runtime_${run}`, password = `synthetic-local-share-${run}`;
    const tenantA = crypto.randomUUID(), tenantB = crypto.randomUUID(), orgA = crypto.randomUUID(), orgB = crypto.randomUUID();
    let controlPool, ownerPool, runtimePool, databaseCreated = false, roleCreated = false;
    const capture = promise => promise.then(value => ({ value }), error => ({ error }));
    async function asTenant(tenantId, work, bound = {}) {
        const client = await runtimePool.connect();
        try {
            await client.query('BEGIN');
            await client.query("SELECT set_config('nofries.tenant_id', $1, true), set_config('nofries.organisation_id', $2, true), set_config('nofries.subject_key', $3, true), set_config('nofries.share_token_sha256', $4, true)",
                [tenantId, bound.organisation ?? ({ [tenantA]: orgA, [tenantB]: orgB })[tenantId] ?? '', bound.subject ?? SUBJECT, bound.token ?? '']);
            const result = await capture(Promise.resolve().then(() => work(client)));
            await client.query(result.error ? 'ROLLBACK' : 'COMMIT');
            return result;
        } finally { client.release(); }
    }
    const digest = () => crypto.randomBytes(32).toString('hex');
    const summary = { organisationName: 'Synthetic organisation', framework: 'NCSC', overall: 72 };
    const create = (tenantId, organisationId, token, overrides = {}) => asTenant(tenantId, client =>
        client.query(INSERT, [overrides.id ?? crypto.randomUUID(), tenantId, organisationId, token, JSON.stringify(overrides.summary ?? summary), overrides.subject ?? SUBJECT]),
        { organisation: organisationId, subject: overrides.subject ?? SUBJECT });
    // A signed-out viewer: runtime with no tenant or organisation, presenting one token digest.
    async function viewer(token, work) {
        const client = await runtimePool.connect();
        try {
            await client.query('BEGIN');
            await client.query("SELECT set_config('nofries.share_token_sha256', $1, true)", [token]);
            const result = await capture(Promise.resolve().then(() => work(client)));
            await client.query(result.error ? 'ROLLBACK' : 'COMMIT');
            return result;
        } finally { client.release(); }
    }
    const VIEW = "UPDATE nofries.dashboard_share_links SET view_count = view_count + 1, last_viewed_at = date_trunc('milliseconds', clock_timestamp()) WHERE token_sha256 = $1 RETURNING summary, view_count";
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


    test('table forces RLS; runtime may read, insert and update only revoke/view columns; wipe deletes reading tenant_id', async () => {
        const rel = (await ownerPool.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='nofries.dashboard_share_links'::regclass")).rows[0];
        expect(rel).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
        const privileges = (await runtimePool.query(`SELECT ${['SELECT', 'INSERT', 'DELETE', 'TRUNCATE'].map(name =>
            `has_table_privilege(current_user,'nofries.dashboard_share_links','${name}') AS "${name}"`).join(',')}`)).rows[0];
        expect(privileges).toEqual({ SELECT: true, INSERT: true, DELETE: false, TRUNCATE: false });
        const updatable = (await runtimePool.query(`SELECT column_name FROM information_schema.columns WHERE table_schema='nofries' AND table_name='dashboard_share_links'
            AND has_column_privilege(current_user,'nofries.dashboard_share_links',column_name,'UPDATE') ORDER BY column_name`)).rows.map(r => r.column_name);
        expect(updatable).toEqual(['last_viewed_at', 'revoked_at', 'view_count']);
        const wipeGrants = (await ownerPool.query(`SELECT has_table_privilege('nofries_account_wipe','nofries.dashboard_share_links','DELETE') AS "delete",
            has_column_privilege('nofries_account_wipe','nofries.dashboard_share_links','tenant_id','SELECT') AS tenant,
            has_column_privilege('nofries_account_wipe','nofries.dashboard_share_links','summary','SELECT') AS summary,
            has_table_privilege('nofries_account_wipe','nofries.dashboard_share_links','INSERT,UPDATE,TRUNCATE') AS write`)).rows[0];
        expect(wipeGrants).toEqual({ delete: true, tenant: true, summary: false, write: false });
        const execute = (await ownerPool.query(`SELECT has_function_privilege('nofries_runtime','nofries.guard_share_link()','EXECUTE') AS runtime,
            has_function_privilege('public','nofries.guard_share_link()','EXECUTE') AS public`)).rows[0];
        expect(execute).toEqual({ runtime: false, public: false });
    });

    test('members create, list and revoke only their organisation\'s links; the creator is stamped', async () => {
        const token = digest();
        expect((await create(tenantA, orgA, token)).error).toBeUndefined();
        // Another tenant's member sees nothing and cannot revoke it.
        expect((await asTenant(tenantB, c => c.query('SELECT share_id FROM nofries.dashboard_share_links'))).value.rows).toEqual([]);
        expect((await asTenant(tenantB, c => c.query("UPDATE nofries.dashboard_share_links SET revoked_at = date_trunc('milliseconds', clock_timestamp())"))).value.rowCount).toBe(0);
        // Creating for another organisation or with someone else's subject is refused.
        expect(String((await asTenant(tenantA, c => c.query(INSERT, [crypto.randomUUID(), tenantA, orgA, digest(), '{}', SUBJECT]),
            { organisation: crypto.randomUUID() })).error)).toMatch(/row-level security/);
        expect(String((await asTenant(tenantA, c => c.query(INSERT, [crypto.randomUUID(), tenantA, orgA, digest(), '{}', OTHER])) ).error)).toMatch(/row-level security/);
        expect((await asTenant(tenantA, c => c.query('SELECT token_sha256 FROM nofries.dashboard_share_links'))).value.rows.map(r => r.token_sha256)).toContain(token);
        const revoked = await asTenant(tenantA, c => c.query("UPDATE nofries.dashboard_share_links SET revoked_at = date_trunc('milliseconds', clock_timestamp()) WHERE token_sha256 = $1", [token]));
        expect(revoked.value.rowCount).toBe(1);
        // Revoked once; a second revoke matches nothing.
        expect((await asTenant(tenantA, c => c.query("UPDATE nofries.dashboard_share_links SET revoked_at = date_trunc('milliseconds', clock_timestamp()) WHERE token_sha256 = $1", [token]))).value.rowCount).toBe(0);
    });

    test('a signed-out viewer sees exactly the live row for its digest and adds one view; revoked or expired shows nothing', async () => {
        const token = digest(), other = digest();
        await create(tenantA, orgA, token); await create(tenantB, orgB, other);
        const seen = await viewer(token, c => c.query(VIEW, [token]));
        expect(seen.value.rows).toEqual([{ summary, view_count: 1 }]);
        expect((await viewer(token, c => c.query('SELECT token_sha256 FROM nofries.dashboard_share_links'))).value.rows).toEqual([{ token_sha256: token }]);
        // Without the digest setting, or with a wrong one, nothing is visible.
        expect((await viewer('', c => c.query('SELECT 1 FROM nofries.dashboard_share_links'))).value.rows).toEqual([]);
        expect((await viewer(digest(), c => c.query('SELECT 1 FROM nofries.dashboard_share_links'))).value.rows).toEqual([]);
        // Cannot use one digest to touch another row.
        expect((await viewer(token, c => c.query(VIEW, [other]))).value.rowCount).toBe(0);
        await asTenant(tenantA, c => c.query("UPDATE nofries.dashboard_share_links SET revoked_at = date_trunc('milliseconds', clock_timestamp()) WHERE token_sha256 = $1", [token]));
        expect((await viewer(token, c => c.query(VIEW, [token]))).value.rowCount).toBe(0);
        const expiring = digest();
        await create(tenantA, orgA, expiring);
        // Backdating needs the trigger off; the CI owner is a superuser, so FORCE RLS does not apply to it.
        const owner = await ownerPool.connect();
        try {
            await owner.query('BEGIN');
            await owner.query('ALTER TABLE nofries.dashboard_share_links DISABLE TRIGGER guard_share_link');
            await owner.query("UPDATE nofries.dashboard_share_links SET created_at = created_at - interval '2 days', expires_at = clock_timestamp() - interval '1 second' WHERE token_sha256 = $1", [expiring]);
            await owner.query('ALTER TABLE nofries.dashboard_share_links ENABLE TRIGGER guard_share_link');
            await owner.query('COMMIT');
        } catch (error) { await owner.query('ROLLBACK'); throw error; } finally { owner.release(); }
        expect((await viewer(expiring, c => c.query(VIEW, [expiring]))).value.rowCount).toBe(0);
    });

    test('the guard refuses any other change, including a view that skips counts or edits the summary', async () => {
        const token = digest(); await create(tenantA, orgA, token);
        for (const sql of [
            "UPDATE nofries.dashboard_share_links SET view_count = view_count + 2, last_viewed_at = date_trunc('milliseconds', clock_timestamp()) WHERE token_sha256 = $1",
            "UPDATE nofries.dashboard_share_links SET view_count = view_count + 1 WHERE token_sha256 = $1",
            "UPDATE nofries.dashboard_share_links SET revoked_at = date_trunc('milliseconds', clock_timestamp()), view_count = view_count + 1 WHERE token_sha256 = $1"]) {
            expect(String((await viewer(token, c => c.query(sql, [token]))).error)).toMatch(/share_link_invalid/);
        }
        expect(String((await viewer(token, c => c.query("UPDATE nofries.dashboard_share_links SET summary = '{}'::jsonb WHERE token_sha256 = $1", [token]))).error)).toMatch(/permission denied/);
        // An insert must start unviewed and unrevoked.
        expect(String((await asTenant(tenantA, c => c.query(`INSERT INTO nofries.dashboard_share_links
            (share_id, tenant_id, organisation_id, token_sha256, summary, created_by, created_at, expires_at, view_count)
            VALUES ($1,$2,$3,$4,'{}'::jsonb,$5,date_trunc('milliseconds', clock_timestamp()),date_trunc('milliseconds', clock_timestamp()) + interval '1 day',5)`,
            [crypto.randomUUID(), tenantA, orgA, digest(), SUBJECT]))).error)).toMatch(/share_link_invalid/);
        // Expiry is capped at 366 days.
        expect(String((await asTenant(tenantA, c => c.query(`INSERT INTO nofries.dashboard_share_links
            (share_id, tenant_id, organisation_id, token_sha256, summary, created_by, created_at, expires_at, view_count)
            VALUES ($1,$2,$3,$4,'{}'::jsonb,$5,date_trunc('milliseconds', clock_timestamp()),date_trunc('milliseconds', clock_timestamp()) + interval '400 days',0)`,
            [crypto.randomUUID(), tenantA, orgA, digest(), SUBJECT]))).error)).toMatch(/check constraint/);
    });

    test('a viewer cannot revoke, a member cannot add views, a revoke cannot be undone, and expiry cannot be changed', async () => {
        const token = digest(); await create(tenantA, orgA, token);
        const REVOKE = "UPDATE nofries.dashboard_share_links SET revoked_at = date_trunc('milliseconds', clock_timestamp()) WHERE token_sha256 = $1";
        expect(String((await viewer(token, c => c.query(REVOKE, [token]))).error)).toMatch(/row-level security|share_link_invalid/);
        expect(String((await asTenant(tenantA, c => c.query(VIEW, [token]))).error)).toMatch(/row-level security/);
        expect(String((await asTenant(tenantA, c => c.query('UPDATE nofries.dashboard_share_links SET expires_at = expires_at + interval \'1 day\' WHERE token_sha256 = $1', [token]))).error)).toMatch(/permission denied/);
        expect((await asTenant(tenantA, c => c.query(REVOKE, [token]))).value.rowCount).toBe(1);
        // Un-revoking matches no row: the member policy covers live links only.
        expect((await asTenant(tenantA, c => c.query('UPDATE nofries.dashboard_share_links SET revoked_at = NULL WHERE token_sha256 = $1', [token]))).value.rowCount).toBe(0);
        const row = (await ownerPool.query('SELECT view_count, revoked_at IS NOT NULL AS revoked FROM nofries.dashboard_share_links WHERE token_sha256 = $1', [token])).rows[0];
        expect(row).toEqual({ view_count: 0, revoked: true });
    });

    test('the public page reader (sharePage) counts one view for a live token and finds nothing otherwise', async () => {
        const { createShareViewReader, tokenDigest } = require('../../api/shared/shareLinks/sharePage');
        const token = crypto.randomBytes(32).toString('base64url');
        expect((await create(tenantA, orgA, tokenDigest(token))).error).toBeUndefined();
        const view = createShareViewReader({ pool: runtimePool });
        const first = await view(token);
        expect(first.summary).toEqual(summary); expect(first.expires_at).toBeInstanceOf(Date);
        await view(token);
        expect((await ownerPool.query('SELECT view_count FROM nofries.dashboard_share_links WHERE token_sha256 = $1', [tokenDigest(token)])).rows[0].view_count).toBe(2);
        expect(await view(crypto.randomBytes(32).toString('base64url'))).toBeNull();
        await asTenant(tenantA, c => c.query("UPDATE nofries.dashboard_share_links SET revoked_at = date_trunc('milliseconds', clock_timestamp()) WHERE token_sha256 = $1", [tokenDigest(token)]));
        expect(await view(token)).toBeNull();
    });

    test('the account wipe role deletes one tenant\'s links and reads nothing else', async () => {
        const wipeRole = `share_wipe_${run}`;
        await controlPool.query(`CREATE ROLE ${quoteIdentifier(wipeRole)} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD ${quoteLiteral(password)}`);
        try {
            await controlPool.query(`GRANT nofries_account_wipe TO ${quoteIdentifier(wipeRole)}`);
            const { Pool } = require('pg');
            const wipe = new Pool({ connectionString: urlFor(testUrl, { database: databaseName, username: wipeRole, password }), max: 1 });
            try {
                await create(tenantA, orgA, digest()); await create(tenantB, orgB, digest());
                const client = await wipe.connect();
                try {
                    await client.query('BEGIN');
                    await client.query("SELECT set_config('nofries.wipe_tenant_id', $1, true)", [tenantA]);
                    await client.query('SAVEPOINT probe');
                    await expect(client.query('SELECT summary FROM nofries.dashboard_share_links')).rejects.toThrow(/permission denied/);
                    await client.query('ROLLBACK TO SAVEPOINT probe');
                    await client.query('DELETE FROM nofries.dashboard_share_links');
                    await client.query('COMMIT');
                } finally { client.release(); }
                const left = (await ownerPool.query('SELECT DISTINCT tenant_id FROM nofries.dashboard_share_links')).rows.map(r => r.tenant_id);
                expect(left).not.toContain(tenantA); expect(left).toContain(tenantB);
            } finally { await wipe.end(); }
        } finally { await controlPool.query(`DROP OWNED BY ${quoteIdentifier(wipeRole)}`); await controlPool.query(`DROP ROLE ${quoteIdentifier(wipeRole)}`); }
    });
});
};
