'use strict';
const { randomUUID } = require('node:crypto');

module.exports = function policyVersions({ connect, account, wipeTarget, tx, asRuntime, repository }) {
    const table = 'nofries.dashboard_policy_versions';
    const id = randomUUID(), approver = randomUUID() + ':' + randomUUID();
    function run(db, a, mode, work, revision = 1, actor = a.c.actor) {
        return tx(db, () => asRuntime(db, actor, a.scope, async () => {
            await db.query(`SELECT set_config('nofries.policy_mode',$1,true), set_config('nofries.policy_id',$2,true),
                set_config('nofries.policy_version','1',true), set_config('nofries.policy_revision',$3,true)`,
            [mode, id, String(revision)]);
            return work(db);
        }));
    }
    const insert = (a, version, body = 'First draft') => db => db.query(`INSERT INTO ${table}
        (tenant_id,organisation_id,policy_id,version,title,body,owner_role,approver_role,review_due,profile_version,control_ids)
        VALUES ($1,$2,$3,$4,'Backup',$5,'Operations','Director','2027-06-01','2026-09-02.1',ARRAY['NF-NCSC-MCSS-DR-01'])`,
    [a.scope.tenantId, a.scope.organisationId, id, version, body]);
    const read = async db => (await db.query(`SELECT body FROM ${table} ORDER BY version`)).rows.map(row => row.body);
    // Local reader contract. The application must supply the authorised scope.
    const published = (a, policyId) => async db => (await db.query(`SELECT title, body, version, owner_role,
        review_due::text, approved_at, profile_version, control_ids FROM ${table}
        WHERE tenant_id=$1 AND organisation_id=$2 AND policy_id=$3 AND published
        ORDER BY version DESC LIMIT 1`, [a.scope.tenantId, a.scope.organisationId, policyId])).rows[0];
    const approve = db => db.query(`UPDATE ${table} SET published=true RETURNING approved_by,approved_at,revision`);
    const edit = db => db.query(`UPDATE ${table} SET body='Reviewed'`);

    test('Policy versions isolate drafts, freeze approved text and follow reset and deletion', async () => {
        const db = await connect(), peer = await connect();
        const inverse = require('node:fs').readFileSync(require.resolve('../../database/proposals/0063-policy-versions-rollback.sql'), 'utf8');
        const { applyMigrations } = require('../../scripts/db-migrate');
        const migration = '0063_dashboard_policy_versions.sql';
        const a = await account(db), b = await account(db);
        await run(db, a, 'edit', insert(a, 1));
        await run(db, b, 'edit', insert(b, 1, 'Other'));
        await expect(run(db, a, 'edit', insert(a, 2))).rejects.toMatchObject({ code: '23503' });
        await expect(run(db, a, 'edit', insert(b, 2))).rejects.toMatchObject({ code: '42501' });
        await expect(run(db, a, 'read', insert(a, 2))).rejects.toMatchObject({ code: '42501' });
        await expect(run(db, a, 'edit', approve)).rejects.toMatchObject({ code: '42501' });
        expect(await run(db, a, 'read', read)).toEqual([]);
        expect(await run(db, a, '', read)).toEqual([]);
        expect(await run(db, a, 'edit', read, 1, '')).toEqual([]);
        expect(await run(db, { ...a, scope: { ...a.scope, organisationId: b.scope.organisationId } }, 'edit', read)).toEqual([]);
        expect((await run(db, a, 'edit', edit)).rowCount).toBe(1);
        expect((await run(db, a, 'approve', approve)).rowCount).toBe(0);
        await expect(run(db, a, 'approve', client => client.query(
            `UPDATE ${table} SET body='Different', published=true`), 2)).rejects.toMatchObject({ code: '23514' });
        await expect(run(db, a, 'approve', async client => {
            expect((await approve(client)).rowCount).toBe(1);
            throw new Error('audit_failure');
        }, 2)).rejects.toThrow('audit_failure');
        expect(await run(db, a, 'read', read)).toEqual([]);
        const results = await Promise.all([db,peer].map(client => run(client, a, 'approve', approve, 2, approver)));
        expect(results.flatMap(result => result.rows)).toEqual([{ approved_by: approver, approved_at: expect.any(Date), revision: 3 }]);
        expect((await run(db, a, 'edit', edit, 3)).rowCount).toBe(0);
        await run(db, a, 'edit', insert(a, 2, 'Next'));
        expect(await run(db, a, 'edit', read)).toEqual(['Reviewed','Next']);
        expect(await run(db, a, 'read', read)).toEqual(['Reviewed']);
        expect(await run(db, b, 'read', published(a, id))).toBeUndefined();
        expect(await run(db, a, 'read', published(a, randomUUID()))).toBeUndefined();
        expect(await run(db, a, 'read', published(a, id))).toEqual({
            title: 'Backup', body: 'Reviewed', version: 1, owner_role: 'Operations', review_due: '2027-06-01',
            approved_at: expect.any(Date), profile_version: '2026-09-02.1', control_ids: ['NF-NCSC-MCSS-DR-01']
        });
        await run(db, a, 'approve', async client => {
            await client.query("SELECT set_config('nofries.policy_version','2',true)");
            expect((await approve(client)).rowCount).toBe(1);
        }, 1, approver);
        expect(await run(db, a, 'read', published(a, id))).toMatchObject({ body: 'Next', version: 2 });
        await expect(run(db, a, 'edit', client => client.query(`DELETE FROM ${table}`))).rejects.toMatchObject({ code: '42501' });
        await expect(tx(db, () => db.query(inverse))).rejects.toThrow('policy_versions_in_use');
        await expect(tx(db, async () => {
            await db.query('SET LOCAL ROLE nofries_account_wipe');
            await db.query("SELECT set_config('nofries.wipe_tenant_id',$1,true)", [a.scope.tenantId]);
            await read(db);
        })).rejects.toMatchObject({ code: '42501' });
        await repository().reset(wipeTarget(a));
        expect(await read(db)).toEqual(['Other']);
        await repository().delete(wipeTarget(b));
        expect(await read(db)).toEqual([]);
        await expect(tx(db, async () => {
            await db.query('UPDATE nofries.schema_migrations SET checksum_sha256=$1 WHERE migration_id=$2', ['f'.repeat(64), migration]);
            await db.query(inverse);
        })).rejects.toThrow('policy_version_migration_mismatch');
        await tx(db, () => db.query(inverse));
        expect((await applyMigrations({ client: db })).applied).toEqual([migration]);
        expect((await applyMigrations({ client: db })).applied).toEqual([]);
    }, 60000);
};
