'use strict';
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const { applyMigrations } = require('../../scripts/db-migrate');
module.exports = function register({ connect, account, wipeTarget, tx, asRuntime, repository }) {
    test('G6 manual review history, parent links, scoping, wipe and safe inverse', async () => {
        const db = await connect(), table = 'nofries.dashboard_risk_reviews';
        const migration = '0065_dashboard_risk_reviews.sql';
        const rollback = fs.readFileSync(require.resolve('../../database/proposals/0065-risk-reviews-rollback.sql'), 'utf8');
        const inverse = () => tx(db, () => db.query(rollback));
        const ledger = async () => (await db.query('SELECT checksum_sha256 FROM nofries.schema_migrations WHERE migration_id=$1', [migration])).rows;
        const before = await ledger();
        expect(before).toHaveLength(1);
        expect((await db.query('SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid=$1::regclass', [table])).rows)
            .toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
        const a = await account(db), b = await account(db);
        const run = (person, work) => tx(db, () => asRuntime(db, person.c.actor, person.scope, work));
        const read = person => run(person, async () => (await db.query('SELECT * FROM ' + table + ' ORDER BY revision')).rows);
        const first = async person => {
            const { tenantId, organisationId } = person.scope;
            const ref = [tenantId, organisationId];
            const plan = (await db.query("SELECT plan_id, revision AS plan_revision, payload_sha256 AS plan_sha256, payload->'command'->>'actionId' AS action_id FROM nofries.dashboard_improvement_revisions WHERE tenant_id=$1 AND organisation_id=$2 AND revision=1", ref)).rows[0];
            const guide = (await db.query('SELECT requirement_id, obligation_id, edition FROM nofries.dashboard_obligation_links WHERE tenant_id=$1 AND organisation_id=$2', ref)).rows[0];
            return { tenant_id: tenantId, organisation_id: organisationId, risk_id: randomUUID(), revision: 1,
                operation_id: randomUUID(), description: 'Working files unavailable', owner_label: 'Operations lead', reviewer_label: 'Ari',
                treatment: 'Test a restore', reason: 'Check the recovery time', reviewed_on: '2026-01-01',
                next_review: '2026-05-01', ...plan, ...guide };
        };
        const insert = (client, row) => client.query('INSERT INTO ' + table + ' (' + Object.keys(row).join(',') +
            ') VALUES (' + Object.keys(row).map((_, i) => '$' + (i + 1)).join(',') + ')', Object.values(row));
        const add = (actor, row) => run(actor, () => insert(db, row));
        const root = await first(a), peer = await first(b);
        await add(a, root);
        expect(await read(b)).toEqual([]);
        expect(await read({ ...a, c: { actor: '' } })).toEqual([]);
        // Real sibling organisation in the same tenant.
        const sibling = { ...a, scope: { ...a.scope, organisationId: 'other-risk-scope' } };
        await db.query(`INSERT INTO nofries.dashboard_organisations (tenant_id,organisation_id,schema_version,revision,payload)
            SELECT tenant_id,$3,schema_version,revision,jsonb_set(payload,'{organisationId}',to_jsonb($3::text))
            FROM nofries.dashboard_organisations WHERE tenant_id=$1 AND organisation_id=$2`,
        [a.scope.tenantId, a.scope.organisationId, sibling.scope.organisationId]);
        expect(await read(sibling)).toEqual([]);
        await expect(add(sibling, { ...root, risk_id: randomUUID() })).rejects.toMatchObject({ code: '42501' });
        await expect(add(sibling, { ...root, organisation_id: sibling.scope.organisationId, parent_id: root.risk_id,
            risk_id: randomUUID() })).rejects.toMatchObject({ code: '23514' });
        expect(await read({ ...a, scope: { ...a.scope, organisationId: b.scope.organisationId } })).toEqual([]);
        expect(await read(a)).toMatchObject([{ likelihood: null, impact: null, recorded_by: a.c.actor }]);
        await expect(add(b, { ...root, risk_id: randomUUID() })).rejects.toMatchObject({ code: '42501' });
        await expect(add(b, { ...peer, parent_id: root.risk_id })).rejects.toMatchObject({ code: '23514' });
        await expect(add(b, { ...peer, requirement_id: root.requirement_id })).rejects.toMatchObject({ code: '23503' });
        await expect(add(b, { ...peer, plan_sha256: root.plan_sha256 })).rejects.toMatchObject({ code: '23503' });
        await expect(add(b, { ...peer, recorded_by: a.c.actor })).rejects.toMatchObject({ code: '42501' });
        for (const change of [{ owner_label: ' ' }, { impact: '' }, { likelihood: ' '.repeat(2) },
            { next_review: '2025-01-01' }, { reviewed_on: 'infinity' }, { reason: 'x'.repeat(241) },
            { edition: null }, { action_id: null }, { parent_id: peer.risk_id }]) {
            await expect(add(b, { ...peer, ...change })).rejects.toMatchObject({ code: '23514' });
        }
        await add(b, peer);
        await add(a, { ...await first(a), parent_id: root.risk_id });
        const later = { tenant_id: root.tenant_id, organisation_id: root.organisation_id, risk_id: root.risk_id, revision: 2,
            operation_id: randomUUID(), owner_label: 'Recovery lead', reviewer_label: 'Kim', treatment: 'Repeat monthly', reason: 'Shorten interruptions',
            reviewed_on: '2026-05-01', next_review: '2026-06-01', impact: 'One day of lost work' };
        for (const change of [{ revision: 3 }, { reviewed_on: '2025-01-01' }, { description: 'Replacement' }]) {
            await expect(add(a, { ...later, ...change })).rejects.toMatchObject({ code: '23514' });
        }
        await add(a, later);
        await expect(add(a, { ...later, operation_id: randomUUID() })).rejects.toMatchObject({ code: '23505' });
        await expect(add(a, { ...later, revision: 3 })).rejects.toMatchObject({ code: '23505' });
        const history = (await read(a)).filter(row => row.risk_id === root.risk_id);
        expect(history).toMatchObject([{ revision: 1, impact: null }, { revision: 2, impact: later.impact, likelihood: null }]);
        for (const sql of ['DELETE FROM ' + table, 'UPDATE ' + table + " SET reason='Replacement'"]) {
            await expect(run(a, () => db.query(sql))).rejects.toMatchObject({ code: '42501' });
        }
        // The business transaction can roll back an append if its audit writer fails.
        const third = { ...later, revision: 3, operation_id: randomUUID() };
        await expect(run(a, async () => {
            await insert(db, third);
            throw Error('synthetic audit unavailable');
        })).rejects.toThrow('synthetic audit unavailable');
        expect((await read(a)).filter(row => row.risk_id === root.risk_id)).toHaveLength(2);
        const other = await connect();
        const attempts = await Promise.allSettled([
            add(a, third),
            tx(other, () => asRuntime(other, a.c.actor, a.scope, () => insert(other, { ...third, operation_id: randomUUID() })))
        ]);
        expect(attempts.filter(entry => entry.status === 'fulfilled')).toHaveLength(1);
        expect(attempts.find(entry => entry.status === 'rejected').reason.code).toBe('23505');
        expect((await read(a)).filter(row => row.risk_id === root.risk_id)).toHaveLength(3);
        await expect(inverse()).rejects.toMatchObject({ code: '23514' });
        expect(await ledger()).toEqual(before);
        await expect(tx(db, async () => {
            await db.query('SET LOCAL ROLE nofries_account_wipe');
            await db.query('SELECT reason FROM ' + table);
        })).rejects.toMatchObject({ code: '42501' });
        const wipe = repository();
        await wipe.reset(wipeTarget(a));
        expect(await read(a)).toEqual([]);
        expect(await read(b)).toHaveLength(1);
        await wipe.delete(wipeTarget(b));
        await expect(tx(db, async () => {
            await db.query("UPDATE nofries.schema_migrations SET checksum_sha256=repeat('0',64) WHERE migration_id=$1", [migration]);
            await db.query(rollback);
        })).rejects.toThrow('risk_review_migration_mismatch');
        await inverse();
        expect(await ledger()).toEqual([]);
        expect((await applyMigrations({ client: db })).applied).toEqual([migration]);
        expect(await ledger()).toEqual(before);
        expect((await applyMigrations({ client: db })).applied).toEqual([]);
        expect(await read(a)).toEqual([]);
    }, 60000);
};
