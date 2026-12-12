'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const { applyMigrations } = require('../../scripts/db-migrate');

module.exports = function supplierReviewStorage({ connect, account, wipeTarget, tx, asRuntime, repository }) {
    const table = 'nofries.dashboard_tool_records', key = 'supplier_review';
    const migrationId = '0050_supplier_review_records.sql';
    const inverse = fs.readFileSync(require.resolve('../../database/proposals/0050-supplier-review-records-rollback.sql'), 'utf8');
    const privacyInverse = fs.readFileSync(require.resolve('../../database/proposals/0059-nz-privacy-register-records-rollback.sql'), 'utf8');
    function review() {
        const layers = {};
        for (const layer of ['vendor', 'settings', 'outside']) {
            layers[layer] = Object.fromEntries(['identity', 'data', 'sharing', 'visibility', 'recovery']
                .map(category => [category, { result: 'unknown' }]));
        }
        layers.outside.identity = { result: 'partial', basis: 'reviewed_existing_capture',
            reviewedOn: '2024-02-29', reviewDue: '2024-05-29' };
        return { vendor: 'Example', product: 'Canvas', plan: 'Team', instance: 'Training',
            intendedUse: 'Fictional exercises', decision: 'needs_review', layers };
    }
    test('0050 enforces scoped, metadata-only reviews and preserves wipe and inverse boundaries', async () => {
        const db = await connect(), a = await account(db), b = await account(db);
        const run = (actor, work) => tx(db, () => asRuntime(db, actor.c.actor, actor.scope, work));
        let order = 0;
        const insert = (actor, payload = review(), moduleKey = key, kind = key) => db.query(
            `INSERT INTO ${table} (tenant_id,organisation_id,record_id,display_order,module_key,record_kind,payload,updated_by)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING record_id`,
            [actor.scope.tenantId, actor.scope.organisationId, crypto.randomUUID(), ++order, moduleKey, kind, payload, actor.c.actor]);
        const read = () => db.query(`SELECT record_id FROM ${table} WHERE module_key=$1`, [key]);
        const update = (id, payload) => db.query(`UPDATE ${table} SET payload=$1 WHERE record_id=$2`, [payload, id]);
        const ledger = () => db.query('SELECT checksum_sha256 FROM nofries.schema_migrations WHERE migration_id=$1', [migrationId]);
        const installed = (await ledger()).rows;
        expect(installed).toHaveLength(1);
        const permissions = async () => (await db.query(`SELECT relacl::text, relrowsecurity, relforcerowsecurity
            FROM pg_class WHERE oid='nofries.dashboard_tool_records'::regclass`)).rows[0];
        const installedPermissions = await permissions();
        expect(installedPermissions).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
        const row = (await run(a, () => insert(a))).rows[0].record_id;
        await run(a, () => update(row, { ...review(), decision: 'approved_with_restrictions' }));
        for (const field of ['vendor', 'product', 'plan', 'instance', 'intendedUse']) {
            await expect(run(a, () => update(row, { ...review(), [field]: 'Different' }))).rejects.toMatchObject({ code: '23514' });
        }
        for (const invalidOrder of ['0', '9007199254740992']) {
            await expect(run(a, () => db.query(`UPDATE ${table} SET display_order=$1 WHERE record_id=$2`, [invalidOrder, row])))
                .rejects.toMatchObject({ code: '23514' });
        }
        const riskInverse = fs.readFileSync(require.resolve('../../database/proposals/0069-supplier-review-risk-rollback.sql'), 'utf8');
        const risk = { tier: 'high', ownerRole: 'privacy_officer', dataShared: ['health', 'personal'],
            cadence: 'six_monthly', nextReview: '2028-02-29' };
        for (const entry of Object.entries(risk)) {
            await run(a, () => update(row, { ...review(), risk: Object.fromEntries([entry]) }));
        }
        const scoped = { ...review(), risk };
        await run(a, () => update(row, scoped));
        for (const rejected of [null, {}, [], { note: 'fixture' }, { tier: null }, { tier: 'unknown' },
            { ownerRole: 'fixture@example.invalid' }, { cadence: 3 }, { nextReview: null }, { nextReview: '2027-02-29' },
            { nextReview: '2027-2-09' }, ...[null, [], 'health', ['none', 'public'], ['personal', 'personal'],
                ['body'], [null], [['health']]].map(dataShared => ({ dataShared }))]) {
            await expect(run(a, () => update(row, { ...scoped, risk: rejected }))).rejects.toMatchObject({ code: '23514' });
        }
        const saved = await run(a, () => db.query(`SELECT payload FROM ${table} WHERE record_id=$1`, [row]));
        expect(saved.rows).toEqual([{ payload: scoped }]);
        await expect(tx(db, () => db.query(riskInverse))).rejects.toThrow('supplier_risk_in_use');
        const invalid = [
            doc => { delete doc.decision; }, doc => { doc.decision = null; }, doc => { doc.plan = '\t'; },
            doc => { doc.product = 'x'.repeat(81); }, doc => { doc.instance = ' Training '; },
            doc => { doc.product = '🎨'.repeat(41); }, doc => { doc.body = 'fixture'; }, doc => { doc.layers.extra = {}; },
            doc => { delete doc.layers.settings.data; }, doc => { doc.layers.vendor.data.note = 'fixture'; },
            doc => { doc.layers.outside.identity.basis = 'admin_report'; }, doc => { doc.layers.outside.identity.body = 'fixture'; },
            doc => { doc.layers.outside.identity.reviewedOn = '2023-02-29'; }, doc => { doc.layers.outside.identity.reviewDue = null; },
            doc => { doc.layers.outside.identity.reviewDue = '2024-02-29'; }
        ];
        for (const change of invalid) {
            const doc = review(); change(doc);
            await expect(run(a, () => insert(a, doc))).rejects.toMatchObject({ code: '23514' });
        }
        for (const [moduleKey, kind] of [[key, 'answers'], ['ai_governance', key]]) {
            await expect(run(a, () => insert(a, review(), moduleKey, kind))).rejects.toMatchObject({ code: '23514' });
        }
        await expect(run(a, () => insert(a, { ...review(), vendor: 'EXAMPLE' }))).rejects.toMatchObject({ code: '23505' });
        await run(a, () => insert(a, { ...review(), plan: 'Solo' }));
        await run(a, () => insert(a, { ...review(), instance: 'Demo' }));
        const sibling = { c: a.c, scope: { ...a.scope, organisationId: crypto.randomUUID() } };
        await db.query('INSERT INTO nofries.dashboard_organisations VALUES ($1,$2,1,1,$3)',
            [sibling.scope.tenantId, sibling.scope.organisationId, { ...sibling.scope, schemaVersion: 1,
                displayName: 'Synthetic sibling', recordStatus: 'active', revision: 1, domains: [] }]);
        expect((await run(sibling, read)).rowCount).toBe(0);
        await expect(run(a, () => insert(sibling))).rejects.toMatchObject({ code: '42501' });
        await run(sibling, () => insert(sibling));
        expect((await run(sibling, () => update(row, review()))).rowCount).toBe(0);
        await run(b, () => insert(b));
        expect((await run(b, read)).rowCount).toBe(1);
        expect((await run(b, () => update(row, review()))).rowCount).toBe(0);
        await expect(run(a, () => insert(b))).rejects.toMatchObject({ code: '42501' });
        expect((await tx(db, () => asRuntime(db, a.c.actor, { ...a.scope, organisationId: b.scope.organisationId }, read))).rowCount).toBe(0);
        await expect(tx(db, () => db.query(inverse))).rejects.toMatchObject({ code: '23514' });
        expect((await ledger()).rows).toEqual(installed);
        const wipe = repository();
        await run(a, () => db.query(`UPDATE ${table} SET archived=true WHERE record_id=$1`, [row]));
        await expect(tx(db, () => db.query(riskInverse))).rejects.toThrow('supplier_risk_in_use');
        await run(a, () => insert(a));
        await wipe.reset(wipeTarget(a));
        expect((await run(a, read)).rowCount).toBe(0);
        expect((await run(b, read)).rowCount).toBe(1);
        await run(b, () => db.query(`UPDATE ${table} SET archived=true WHERE module_key=$1`, [key]));
        await expect(tx(db, () => db.query(inverse))).rejects.toMatchObject({ code: '23514' });
        expect((await ledger()).rows).toEqual(installed);
        await wipe.delete(wipeTarget(b));
        await expect(tx(db, async () => {
            await db.query('SET LOCAL ROLE nofries_account_wipe');
            await db.query(`SELECT payload FROM ${table}`);
        })).rejects.toMatchObject({ code: '42501' });

        // Restore the 0050 trigger function before undoing the later table checks and 0050.
        await tx(db, () => db.query(riskInverse));
        await expect(run(a, () => insert(a, scoped))).rejects.toMatchObject({ code: '23514' });
        await tx(db, () => db.query(fs.readFileSync(require.resolve('../../database/proposals/0066-staff-checks-rollback.sql'), 'utf8')));
        await tx(db, () => db.query(privacyInverse));
        await tx(db, () => db.query(inverse));
        expect((await ledger()).rowCount).toBe(0);
        expect(await permissions()).toEqual(installedPermissions);
        await expect(run(a, () => insert(a))).rejects.toMatchObject({ code: '23514' });
        expect((await applyMigrations({ client: db })).applied).toEqual([migrationId, '0059_nz_privacy_register_records.sql', '0066_staff_checks.sql', '0069_supplier_review_risk.sql']);
        expect((await ledger()).rows).toEqual(installed);
        expect((await applyMigrations({ client: db })).applied).toEqual([]);
        await run(a, () => insert(a, scoped));
        await wipe.reset(wipeTarget(a));
    });
};
