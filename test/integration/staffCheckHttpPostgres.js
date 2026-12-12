'use strict';

module.exports = function staffCases({ ncscHttpSetup, httpJson, getOwnerPool, generationHeader }) {
    const route = 'tools/people';
    const payload = { staff: 'Staff-007', owner: 'Team lead', task: 'acknowledgement', version: 'Access-v2',
        due: '2026-06-01', completed: null };
    const add = { action: 'add', kind: 'staff_check', payload };
    describe('G2 staff checks', () => {
        test('company admin confirms a version, sees stale edits and archives the record', async () => {
            const h = await ncscHttpSetup({ customerProvider: true, customerAccountType: 'company' });
            const post = command => h.post(route, command).set(generationHeader, h.generation);
            const get = () => h.get(route, h.generation);
            httpJson(await get(), 200);
            const created = await post(add);
            httpJson(created, 200);
            const row = created.body.records[0];
            expect(row.payload).toEqual(payload);
            httpJson(await post(add), 409);
            const update = { action: 'update', recordId: row.recordId, expectedUpdatedAt: row.updatedAt, archived: false,
                payload: { ...payload, completed: '2026-05-01' } };
            httpJson(await post(update), 400);
            const confirm = { ...update, confirmed: true };
            const saved = await post(confirm);
            httpJson(saved, 200);
            const stale = await post(confirm);
            httpJson(stale, 409);
            expect(stale.body.tools.records[0].payload).toEqual(update.payload);
            httpJson(await post({ ...confirm, expectedUpdatedAt: saved.body.records[0].updatedAt, archived: true }), 200);
            expect((await get()).body.records[0].archived).toBe(true);
            const audits = (await getOwnerPool().query("SELECT payload FROM nofries.dashboard_runtime_audit WHERE tenant_id=$1 AND payload->>'module'='people'",
                [h.binding.scope.tenantId])).rows;
            expect(audits).toHaveLength(3);
            expect(JSON.stringify(audits)).not.toContain(payload.staff);
        });
        test.each([['admin', 'consultant'], ['editor', 'company'], ['viewer', 'company']])(
            'denies read and save for %s on %s', async (role, customerAccountType) => {
                const h = await ncscHttpSetup({ role, customerProvider: true, customerAccountType });
                expect((await h.get(route, h.generation)).status).toBe(403);
                expect((await h.post(route, add).set(generationHeader, h.generation)).status).toBe(403);
            });
    });
};
