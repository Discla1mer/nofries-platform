'use strict';

const { randomUUID } = require('node:crypto');
const { createContext } = require('../fixtures/ncscAssessmentFixture');
const { ACCEPTED_NCSC_CONTEXT, NCSC_V2_CONTEXT } = require('../../api/shared/assessmentEngine/ncscProfileSet');
const { changeAssignment, withAuditorRecords } = require('../../api/shared/auditor/postgresAssignments');

const { profileRef, profile } = ACCEPTED_NCSC_CONTEXT;
const requests = [{ controlId: profile.controls[0].id, status: 'requested' }];
const person = () => randomUUID() + ':' + randomUUID();
const denied = 'auditor_assignment_unavailable';
const clock = { now: () => new Date().toISOString() };

module.exports = function register({ connect, consultant, organisation, tx, asRuntime }) {
    async function setup() {
        const db = await connect(), owner = await consultant(db);
        owner.profile = profileRef;
        const { scope } = await organisation(db, owner, 1);
        const reader = person();
        const run = (actor, work, tenant = scope) => tx(db, () => asRuntime(db, actor, tenant, async () =>
            work(await createContext(tenant, clock, actor))));
        const change = (command, who = owner.actor) => run(who, ctx => changeAssignment(db, ctx, command));
        const issue = { action: 'issue', subjectKey: reader, requests, profileRef, validUntil: new Date(Date.now() + 3600000).toISOString() };
        const open = (selection, work, who = reader) => run(who, ctx =>
            withAuditorRecords(db, ctx, selection, records => work(records, ctx)));
        const read = (selection, who) => open(selection, async (records, ctx) => {
            const { assignment, list } = await records.loadCurrent();
            expect(assignment.subjectKey).toBe(reader);
            expect(assignment.role).toBe('auditor');
            expect(assignment.issuedBy).toBe(owner.actor);
            await records.recordRead(ctx, assignment.assignmentId, list.revision);
            return (await records.loadCurrent()).list;
        }, who);
        const audits = async () => (await db.query('SELECT revision FROM nofries.dashboard_auditor_reads WHERE tenant_id=$1 ORDER BY revision',
            [scope.tenantId])).rows;
        return { db, issue, run, scope, owner, reader, change, open, read, audits };
    }

    test('auditor store issues one scoped list, records each read and withdraws access', async () => {
        const { issue, change, read, audits, reader, scope } = await setup();
        const issued = await change(issue);
        const pin = { assignmentId: issued.assignmentId, profileRef };
        expect(await read(pin)).toEqual({ ...scope, ...pin, revision: 1, requests });
        const update = { ...pin, action: 'replace', revision: 1, requests: [{ ...requests[0], status: 'supplied' }] };
        await expect(change(update, reader)).rejects.toThrow(denied);
        expect(await change(update)).toEqual({ ...issued, revision: 2 });
        await expect(change(update)).rejects.toThrow(denied);
        expect(await read(pin)).toEqual({ ...scope, ...pin, revision: 2, requests: update.requests });
        const revoke = { ...pin, action: 'revoke', revision: 2 };
        await expect(change(revoke, reader)).rejects.toThrow(denied);
        await expect(change({ ...revoke, profileRef: NCSC_V2_CONTEXT.profileRef })).rejects.toThrow(denied);
        expect((await change(revoke)).revision).toBe(3);
        await expect(read(pin)).rejects.toThrow(denied);
        await expect(change({ ...update, revision: 3 })).rejects.toThrow(denied);
        expect(await audits()).toEqual([{ revision: 1 }, { revision: 2 }]);
    });

    test('auditor store refuses unauthorised writes, malformed lists and mixed scope', async () => {
        const { db, issue, run, owner, reader, change, read, audits } = await setup();
        await expect(change(issue, reader)).rejects.toThrow(denied);
        for (const fields of [{ subjectKey: owner.actor }, { role: 'editor' }, { profileRef: NCSC_V2_CONTEXT.profileRef },
            { validUntil: '2020-01-01T00:00:00.000Z' }, { requests: [requests[0], requests[0]] },
            { requests: [{ ...requests[0], notes: 'private' }] }, { requests: [{ ...requests[0], status: 'other' }] }]) {
            await expect(change({ ...issue, ...fields })).rejects.toThrow(denied);
        }
        const { assignmentId } = await change(issue);
        const pin = { assignmentId, profileRef };
        for (const actor of [owner.actor, person()]) await expect(read(pin, actor)).rejects.toThrow(denied);
        for (const fields of [{ assignmentId: randomUUID() }, { profileRef: NCSC_V2_CONTEXT.profileRef }, { subjectKey: reader }]) {
            await expect(read({ ...pin, ...fields })).rejects.toThrow(denied);
        }
        await expect(run(reader, async ctx => {
            await db.query("SELECT set_config('nofries.organisation_id','other',true)");
            return withAuditorRecords(db, ctx, pin, () => {});
        })).rejects.toThrow(denied);
        expect(await audits()).toEqual([]);
    });

    test('auditor store locks through the read and lets the issuer revoke after framework withdrawal', async () => {
        const { db, issue, scope, owner, change, open, read, audits } = await setup();
        const other = await connect();
        const { assignmentId } = await change(issue);
        const pin = { assignmentId, profileRef };
        const revoke = { ...pin, action: 'revoke', revision: 1 };
        await open(pin, async (records, ctx) => {
            await records.loadCurrent();
            await records.recordRead(ctx, assignmentId, 1);
            await expect(tx(other, () => asRuntime(other, owner.actor, scope, async () => {
                await other.query("SET LOCAL lock_timeout='150ms'");
                await other.query('SELECT tenant_id FROM nofries.dashboard_tenants WHERE tenant_id=$1 FOR UPDATE', [scope.tenantId]);
            }))).rejects.toMatchObject({ code: '55P03' });
            await records.loadCurrent();
        });
        await db.query(`UPDATE nofries.dashboard_feature_flags SET payload=jsonb_set(payload,'{frameworks}','[]')
            WHERE tenant_id=$1 AND organisation_id=$2`, [scope.tenantId, scope.organisationId]);
        await expect(read(pin)).rejects.toThrow(denied);
        await expect(change({ ...pin, action: 'replace', revision: 1, requests: [] })).rejects.toThrow(denied);
        await expect(change({ ...revoke, profileRef: JSON.stringify(profileRef) })).rejects.toThrow(denied);
        expect((await change(revoke)).revision).toBe(2);
        expect(await audits()).toEqual([{ revision: 1 }]);
    });

    test('auditor store requires a bound read audit and final check in the same transaction', async () => {
        const { issue, open, change, audits } = await setup();
        const { assignmentId } = await change(issue);
        const pin = { assignmentId, profileRef };
        for (const step of ['no audit', 'wrong actor', 'wrong revision', 'no recheck', 'host abort']) {
            await expect(open(pin, async (records, ctx) => {
                const { list } = await records.loadCurrent();
                if (step === 'no audit') return list;
                await records.recordRead(step === 'wrong actor' ? { ...ctx } : ctx, assignmentId,
                    step === 'wrong revision' ? 2 : 1);
                if (step === 'no recheck') return list;
                await records.loadCurrent();
                throw new Error('abort');
            })).rejects.toThrow(denied);
        }
        expect(await audits()).toEqual([]);
    });
};
