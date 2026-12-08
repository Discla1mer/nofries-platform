'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const { applyMigrations } = require('../../scripts/db-migrate');

module.exports = function healthDocuments({ connect, account, wipeTarget, tx, asRuntime, repository }) {
    require('./privateHealthProofReaderPostgres')({ connect, asRuntime });
    const table = 'nofries.dashboard_health_documents';
    const migration = '0052_health_workflow_documents.sql';
    const inverse = fs.readFileSync(require.resolve('../../database/proposals/0052-health-workflow-documents-rollback.sql'), 'utf8');
    const rule = 'nz.health.supplier-proof-review';
    const service = randomUUID(), pack = randomUUID(), request = randomUUID();
    const run = (db, a, work, options = {}) => tx(db, () => asRuntime(db, options.subject ?? a.c.actor, a.scope, async () => {
        await db.query(`SELECT set_config('nofries.health_service_id',$1,true),set_config('nofries.health_document_kind',$2,true),
            set_config('nofries.health_revoke_document_id',$3,true)`, [options.service ?? service, options.kind ?? 'pack', options.target ?? '']);
        return work();
    }));
    async function seed(db, a, serviceId = service, order = 1) {
        const layers = {};
        for (const key of ['vendor','settings','outside']) {
            layers[key] = Object.fromEntries(['identity','data','sharing','visibility','recovery']
                .map(category => [category, { result: 'unknown' }]));
        }
        const payload = { vendor: 'Example', product: 'Fixture', plan: 'Test', instance: String(order),
            intendedUse: 'Test', decision: 'needs_review', layers };
        const { tenantId, organisationId } = a.scope;
        await db.query(`INSERT INTO nofries.dashboard_tool_records
            (tenant_id,organisation_id,module_key,record_kind,record_id,display_order,payload,updated_by)
            VALUES ($1,$2,'supplier_review','supplier_review',$3,$4,$5,$6)`, [tenantId, organisationId, serviceId, order, payload, a.c.actor]);
        const result = await db.query(`SELECT requirement_id FROM nofries.dashboard_own_requirements
            WHERE tenant_id=$1 AND organisation_id=$2`, [tenantId, organisationId]);
        const requirement = result.rows[0].requirement_id;
        await db.query(`INSERT INTO nofries.dashboard_obligation_links (tenant_id,organisation_id,requirement_id,obligation_id,edition)
            VALUES ($1,$2,$3,$4,'1') ON CONFLICT DO NOTHING`, [tenantId, organisationId, requirement, rule]);
        return requirement;
    }
    function insert(db, a, requirement, options = {}) {
        const { kind = 'pack', document = pack, status = 'reviewed', days = 1, edition = '1', serviceId = service } = options;
        return db.query(`INSERT INTO ${table} (tenant_id,organisation_id,service_id,document_id,kind,
            requirement_id,obligation_id,edition,lifetime_days,restore) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [a.scope.tenantId, a.scope.organisationId, serviceId, document, kind, requirement, rule, edition, days, status]);
    }
    const read = db => db.query(`SELECT document_id, restore, mfa FROM ${table} ORDER BY document_id`);
    const revoke = db => db.query(`UPDATE ${table} SET revoked_at=statement_timestamp()`);

    test('0052 enforces selected fields, scoped parents, private expiry, terminal revoke and protected account wipe', async () => {
        const db = await connect(), peer = await connect(), a = await account(db), b = await account(db);
        const own = await run(db, a, () => seed(db, a)), other = await run(db, b, () => seed(db, b));
        const sibling = randomUUID();
        await run(db, a, () => seed(db, a, sibling, 2));
        const approve = opts => insert(db, a, own, opts);
        const inPack = (work, opts) => run(db, a, work, opts);
        for (const opts of [{ status: null }, { status: 'raw content' }, { days: 2 }, { days: null }, { status: 'requested' }]) {
            await expect(inPack(() => approve(opts))).rejects.toMatchObject({ code: '23514' });
        }
        await expect(inPack(() => insert(db, a, other))).rejects.toMatchObject({ code: '23503' });
        await expect(inPack(() => approve({ edition: 'absent' }))).rejects.toMatchObject({ code: '23503' });
        const tool = (await db.query(`SELECT record_id FROM nofries.dashboard_tool_records
            WHERE tenant_id=$1 AND module_key='ai_governance'`, [a.scope.tenantId])).rows[0].record_id;
        await expect(inPack(() => approve({ serviceId: tool }), { service: tool })).rejects.toMatchObject({ code: '42501' });
        await expect(inPack(() => insert(db, b, other))).rejects.toMatchObject({ code: '42501' });
        await inPack(() => approve());
        await expect(inPack(() => approve())).rejects.toMatchObject({ code: '23505' });
        await expect(inPack(() => db.query(`UPDATE ${table} SET restore='gap'`))).rejects.toMatchObject({ code: '42501' });
        await expect(inPack(() => db.query(`DELETE FROM ${table}`))).rejects.toMatchObject({ code: '42501' });
        await run(db, b, () => insert(db, b, other, { status: 'gap' }));
        await inPack(() => approve({ kind: 'request', document: request, days: null, status: 'requested' }), { kind: 'request' });
        expect((await inPack(() => read(db))).rows).toEqual([{ document_id: pack, restore: 'reviewed', mfa: null }]);
        expect((await run(db, b, () => read(db))).rows).toEqual([{ document_id: pack, restore: 'gap', mfa: null }]);
        expect((await inPack(() => read(db), { kind: 'request' })).rows).toEqual([{ document_id: request, restore: 'requested', mfa: null }]);
        for (const opts of [{ kind: '' }, { service: '' }, { service: sibling }, { subject: '' }]) {
            expect((await inPack(() => read(db), opts)).rows).toEqual([]);
        }
        const wrongOrg = { ...a, scope: { ...a.scope, organisationId: b.scope.organisationId } };
        expect((await run(db, wrongOrg, () => read(db))).rows).toEqual([]);
        const archive = value => db.query(`UPDATE nofries.dashboard_tool_records SET archived=$1
            WHERE tenant_id=$2 AND record_id=$3`, [value, a.scope.tenantId, service]);
        await archive(true);
        expect((await inPack(() => read(db))).rows).toEqual([]);
        await expect(inPack(() => approve({ document: randomUUID() }))).rejects.toMatchObject({ code: '42501' });
        await archive(false);
        const expired = randomUUID();
        await inPack(() => approve({ document: expired }));
        // Advance the age of only this synthetic row as database owner; runtime cannot edit approval time.
        await db.query(`UPDATE ${table} SET approved_at=clock_timestamp()-interval '24 hours' WHERE document_id=$1`, [expired]);
        expect((await inPack(() => read(db))).rowCount).toBe(1);
        expect((await inPack(() => revoke(db), { target: expired })).rowCount).toBe(0);
        expect((await inPack(() => revoke(db))).rowCount).toBe(0);
        expect((await inPack(() => revoke(db), { target: request, kind: 'request' })).rowCount).toBe(0);
        await expect(inPack(async () => {
            expect((await revoke(db)).rowCount).toBe(1);
            throw new Error('synthetic_audit_failure');
        }, { target: pack })).rejects.toThrow('synthetic_audit_failure');
        expect((await inPack(() => read(db))).rowCount).toBe(1);
        const attempts = await Promise.all([db,peer].map(client => run(client, a, () => revoke(client), { target: pack })));
        expect(attempts.map(r => r.rowCount).sort()).toEqual([0,1]);
        expect((await inPack(() => read(db))).rows).toEqual([]);
        await expect(tx(db, () => db.query(inverse))).rejects.toThrow('health_documents_in_use');
        await tx(db, async () => {
            await db.query('SET LOCAL ROLE nofries_account_wipe');
            expect((await db.query(`DELETE FROM ${table}`)).rowCount).toBe(0);
        });
        await expect(tx(db, async () => {
            await db.query('SET LOCAL ROLE nofries_account_wipe');
            await db.query("SELECT set_config('nofries.wipe_tenant_id',$1,true)", [a.scope.tenantId]);
            await read(db);
        })).rejects.toMatchObject({ code: '42501' });
        await repository().reset(wipeTarget(a));
        expect((await db.query(`SELECT tenant_id FROM ${table}`)).rows).toEqual([{ tenant_id: b.scope.tenantId }]);
        await repository().delete(wipeTarget(b));
        expect((await db.query(`SELECT tenant_id FROM ${table}`)).rows).toEqual([]);
        await expect(tx(db, async () => {
            await db.query('UPDATE nofries.schema_migrations SET checksum_sha256=$1 WHERE migration_id=$2', ['f'.repeat(64), migration]);
            await db.query(inverse);
        })).rejects.toThrow('health_document_migration_mismatch');
        await tx(db, () => db.query(inverse));
        expect((await db.query("SELECT to_regclass('nofries.dashboard_health_documents') AS t")).rows[0].t).toBeNull();
        expect((await applyMigrations({ client: db })).applied).toEqual([migration]);
        expect((await applyMigrations({ client: db })).applied).toEqual([]);
    });
};
