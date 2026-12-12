'use strict';

const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { ACCEPTED_NCSC_CONTEXT, NCSC_V2_CONTEXT, NCSC_V3_CONTEXT } = require('../../api/shared/assessmentEngine/ncscProfileSet');
const inverse = readFileSync(require.resolve('../../database/proposals/0067-auditor-assignments-rollback.sql'), 'utf8');
const assignments = 'nofries.dashboard_auditor_assignments', reads = 'nofries.dashboard_auditor_reads';
const person = () => randomUUID() + ':' + randomUUID();
const requests = { 'NF-NCSC-MCSS-RM-01': 'requested' };
const { profileRef } = ACCEPTED_NCSC_CONTEXT;

module.exports = function register({ connect, account, tx, asRuntime, repository, wipeTarget, footprint }) {
    async function example(db) {
        const a = await account(db);
        const { tenantId, organisationId } = a.scope;
        const actor = a.c.actor, subject = person(), id = randomUUID();
        const member = (await db.query("SELECT payload->'memberships' AS members FROM nofries.dashboard_membership_states WHERE tenant_id=$1 AND organisation_id=$2",
            [tenantId, organisationId])).rows[0].members.find(m => m.subjectKey === actor);
        const run = (who, work, scope = a.scope) => tx(db, () => asRuntime(db, who, scope, work));
        const add = (changes = {}) => run(changes.actor || actor, () => db.query(`INSERT INTO ${assignments}
            (tenant_id,organisation_id,assignment_id,subject_key,issued_by,issuer_membership_id,profile_ref,valid_until,requests)
            VALUES ($1,$2,$3,$4,$5,$6,$7,clock_timestamp()+interval '1 hour',$8)`,
        [tenantId, organisationId, changes.id || id, changes.subject || subject, actor, changes.member || member.membershipId,
            changes.ref || profileRef, JSON.stringify(changes.requests || requests)]));
        const visit = (work, options = {}) => run(options.actor || subject, async () => {
            await db.query("SELECT set_config('nofries.auditor_assignment_id',$1,true), set_config('nofries.auditor_catalogue',$2,true)",
                [options.id || id, options.catalogue || profileRef.catalogueSha256]);
            return work();
        }, options.scope);
        const record = revision => db.query(`INSERT INTO ${reads}
            (tenant_id,organisation_id,assignment_id,request_id,revision) VALUES ($1,$2,$3,$4,$5)`,
        [tenantId, organisationId, id, randomUUID(), revision]);
        const visible = () => db.query('SELECT revision,requests FROM ' + assignments).then(r => r.rows);
        return { a, actor, id, subject, add, visit, visible, record, admin: work => run(actor, work) };
    }

    test('0067 checks the issuer, named subject, assignment, catalogue, organisation and read revision', async () => {
        const db = await connect();
        const { a, actor, add, visit, visible, record, admin } = await example(db);
        for (const changes of [{ member: 'other' }, { actor: person() }, { subject: actor }]) {
            await expect(add(changes)).rejects.toMatchObject({ code: '42501' });
        }
        await add();
        await add({ id: randomUUID() });
        expect(await visit(visible)).toEqual([{ revision: 1, requests }]);
        for (const options of [{ actor: person() }, { id: randomUUID() }, { catalogue: '0'.repeat(64) },
            { scope: { ...a.scope, tenantId: a.tenants[1] } }, { scope: { ...a.scope, organisationId: 'other' } }]) {
            expect(await visit(visible, options)).toEqual([]);
            await expect(visit(() => record(1), options)).rejects.toMatchObject({ code: '42501' });
        }
        await expect(admin(() => record(1))).rejects.toMatchObject({ code: '42501' });
        await expect(visit(() => record(2))).rejects.toMatchObject({ code: '42501' });
        await visit(() => record(1));
        for (const sql of ['SELECT * FROM ' + reads, 'DELETE FROM ' + reads, 'DELETE FROM ' + assignments,
            'UPDATE ' + assignments + " SET valid_until=clock_timestamp()+interval '1 day'"]) {
            await expect(visit(() => db.query(sql))).rejects.toMatchObject({ code: '42501' });
        }
        expect((await visit(() => db.query('UPDATE ' + assignments + ' SET revision=2,revoked_at=now()'))).rowCount).toBe(0);
    });

    test('0067 accepts only the controls in each pinned catalogue and fixed request statuses', async () => {
        const db = await connect(), { add } = await example(db);
        for (const { profile, profileRef: ref } of [ACCEPTED_NCSC_CONTEXT, NCSC_V2_CONTEXT, NCSC_V3_CONTEXT]) {
            const all = Object.fromEntries(profile.controls.map(c => [c.id, 'followUp']));
            await add({ id: randomUUID(), ref, requests: all });
            await expect(add({ ref: { ...ref, catalogueSha256: 'f'.repeat(64) } })).rejects.toMatchObject({ code: '23514' });
        }
        for (const values of [{ note: 'private' }, { 'NF-NCSC-CC-EP-01': 'requested' },
            { 'NF-NCSC-MCSS-RM-01': 'unexpected' }, { 'NF-NCSC-MCSS-RM-01': null }, []]) {
            await expect(add({ requests: values })).rejects.toMatchObject({ code: '23514' });
        }
    });

    test('0067 status changes advance once, expiry and revocation stop reads and audit writes', async () => {
        const db = await connect(), { add, id, visit, visible, record, admin } = await example(db);
        await add();
        const update = (revision, value) => admin(() => db.query(`UPDATE ${assignments} SET revision=$1,requests=$2 WHERE assignment_id=$3`,
            [revision, value, id]));
        await expect(update(3, {})).rejects.toMatchObject({ code: '23514' });
        await update(2, { 'NF-NCSC-MCSS-RM-01': 'supplied' });
        await expect(visit(() => record(1))).rejects.toMatchObject({ code: '42501' });
        await visit(() => record(2));
        await admin(() => db.query(`UPDATE ${assignments} SET revision=3,revoked_at=now() WHERE assignment_id=$1`, [id]));
        expect(await visit(visible)).toEqual([]);
        await expect(visit(() => record(3))).rejects.toMatchObject({ code: '42501' });
        await expect(update(4, {})).rejects.toMatchObject({ code: '23514' });
        const expired = randomUUID();
        await add({ id: expired });
        await db.query(`UPDATE ${assignments} SET valid_from=now()-interval '2 days',valid_until=now()-interval '1 day',
            revision=2,requests='{}' WHERE assignment_id=$1`, [expired]);
        expect(await visit(visible, { id: expired })).toEqual([]);
    });

    test('0067 reset and deletion clear only the target account and the inverse rejects retained rows', async () => {
        const db = await connect(), first = await example(db), other = await example(db);
        for (const f of [first, other]) {
            await f.add();
            await f.visit(() => f.record(1));
        }
        await expect(tx(db, () => db.query(inverse))).rejects.toThrow('auditor_storage_in_use');
        const before = await footprint(db, other.a);
        expect(before).toMatchObject({ dashboard_auditor_reads: 1, dashboard_auditor_assignments: 1 });
        await repository().reset(wipeTarget(first.a));
        expect(await footprint(db, first.a)).toMatchObject({ dashboard_auditor_reads: 0, dashboard_auditor_assignments: 0 });
        expect(await footprint(db, other.a)).toEqual(before);
        await repository().delete(wipeTarget(other.a));
        expect(await footprint(db, other.a)).toMatchObject({ dashboard_auditor_reads: 0, dashboard_auditor_assignments: 0 });
        await db.query('BEGIN');
        try {
            await db.query('DELETE FROM ' + reads);
            await db.query('DELETE FROM ' + assignments);
            await db.query(inverse);
            expect((await db.query("SELECT to_regclass('nofries.dashboard_auditor_assignments') AS name")).rows[0].name).toBeNull();
        } finally { await db.query('ROLLBACK'); }
    });
};
