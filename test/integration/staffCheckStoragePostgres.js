'use strict';
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const { applyMigrations } = require('../../scripts/db-migrate');

module.exports = function register({ connect, account, wipeTarget, tx, asRuntime, repository }) {
    const inverse = fs.readFileSync(require.resolve('../../database/proposals/0066-staff-checks-rollback.sql'), 'utf8');
    test('0066 bounds staff fields and keeps active and archived records within the organisation and wipe', async () => {
        const db = await connect(), a = await account(db), b = await account(db);
        const run = (actor, work) => tx(db, () => asRuntime(db, actor.c.actor, actor.scope, work));
        const table = 'nofries.dashboard_tool_records';
        const pending = { staff: 'Staff-007', owner: 'Team lead', due: '2026-12-16', task: 'training', version: null, completed: null };
        const policy = { ...pending, task: 'acknowledgement', version: 'ACCESS-v2', completed: '2026-12-11' };
        let order = 0;
        const insert = (actor, payload, key = 'people', kind = 'staff_check') => db.query(
            `INSERT INTO ${table} (tenant_id,organisation_id,module_key,record_kind,record_id,display_order,payload,updated_by)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING record_id`,
            [actor.scope.tenantId, actor.scope.organisationId, key, kind, randomUUID(), ++order, payload, actor.c.actor]);
        const read = () => db.query(`SELECT record_id FROM ${table} WHERE module_key='people'`);
        const { record_id: id } = (await run(a, () => insert(a, pending))).rows[0];
        await run(a, () => insert(a, policy));
        await run(a, () => insert(a, { ...policy, version: 'ACCESS-v3' }));
        await expect(run(a, () => insert(a, pending))).rejects.toMatchObject({ code: '23505' });
        for (const change of [{ email: 'example@example.invalid' }, { staff: 'Example' }, { task: null }, { task: 'other' },
            { due: '2026-02-29' }, { completed: true }, { completed: '0000-01-01' }, { owner: 'Name' }, { owner: null },
            { version: 'ACCESS-v1' }, { task: 'acknowledgement' }, { task: 'acknowledgement', version: 'ACCESS' }]) {
            await expect(run(a, () => insert(a, { ...pending, ...change }))).rejects.toMatchObject({ code: '23514' });
        }
        await expect(run(a, () => insert(a, pending, 'people', 'answers'))).rejects.toMatchObject({ code: '23514' });
        await expect(run(a, () => insert(a, pending, 'ai_governance'))).rejects.toMatchObject({ code: '23514' });
        expect((await run(b, read)).rowCount).toBe(0);
        await expect(run(a, () => insert(b, pending))).rejects.toMatchObject({ code: '42501' });
        const archive = () => db.query(`UPDATE ${table} SET archived=true WHERE record_id=$1`, [id]);
        expect((await run(b, archive)).rowCount).toBe(0);
        expect((await run(a, archive)).rowCount).toBe(1);
        await run(a, () => insert(a, pending));
        await run(b, () => insert(b, pending));
        await repository().reset(wipeTarget(a));
        expect((await run(a, read)).rowCount).toBe(0);
        expect((await run(b, read)).rowCount).toBe(1);
        await run(b, () => db.query(`UPDATE ${table} SET archived=true WHERE module_key='people'`));
        await expect(tx(db, () => db.query(inverse))).rejects.toMatchObject({ code: '23514' });
        await repository().delete(wipeTarget(b));
        await tx(db, () => db.query(inverse));
        await expect(run(a, () => insert(a, pending))).rejects.toMatchObject({ code: '23514' });
        expect((await applyMigrations({ client: db })).applied).toEqual(['0066_staff_checks.sql']);
        expect((await applyMigrations({ client: db })).applied).toEqual([]);
    });
};
