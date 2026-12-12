'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const { applyMigrations } = require('../../scripts/db-migrate');

// 0059 (#1417): the NZ personal information map and privacy request log share the tool records table.
module.exports = function nzPrivacyRegisterStorage({ connect, account, wipeTarget, tx, asRuntime, repository }) {
    const table = 'nofries.dashboard_tool_records', key = 'nz_privacy_register';
    const migrationId = '0059_nz_privacy_register_records.sql';
    const inverse = fs.readFileSync(require.resolve('../../database/proposals/0059-nz-privacy-register-records-rollback.sql'), 'utf8');
    const system = () => ({ name: 'Payroll service', informationKinds: 'Pay and contact details', people: 'Staff', source: 'direct',
        noticeOrException: null, storage: 'australia', storageCountry: null, overseasDisclosure: 'no', disclosureBasis: null,
        owner: 'Finance lead', reviewDate: '2027-06-01' });
    const request = () => ({ receivedOn: '2026-12-01', type: 'access', reference: 'PR-12', extensionDays: 0,
        extensionReason: null, status: 'open', closedOn: null });

    test('0059 keeps privacy registers to their fixed fields, the organisation and the wipe and inverse boundaries', async () => {
        const db = await connect(), a = await account(db), b = await account(db);
        const run = (actor, work) => tx(db, () => asRuntime(db, actor.c.actor, actor.scope, work));
        let order = 0;
        const insert = (actor, payload = system(), kind = 'privacy_system', moduleKey = key) => db.query(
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

        const mapped = (await run(a, () => insert(a))).rows[0].record_id;
        await run(a, () => update(mapped, { ...system(), storage: 'other', storageCountry: 'United States',
            overseasDisclosure: 'yes', disclosureBasis: 'Comparable safeguards in the contract' }));
        const logged = (await run(a, () => insert(a, request(), 'privacy_request'))).rows[0].record_id;
        await run(a, () => update(logged, { ...request(), status: 'closed', closedOn: '2026-12-05', extensionDays: 10, extensionReason: 'Large volume' }));

        const invalidSystems = [
            doc => { doc.source = 'others'; }, doc => { doc.storage = 'other'; }, doc => { doc.storageCountry = 'Fiji'; },
            doc => { doc.overseasDisclosure = 'yes'; }, doc => { doc.name = 'x'.repeat(121); }, doc => { doc.name = '🎨'.repeat(61); },
            doc => { doc.owner = ' Finance '; }, doc => { doc.owner = 'Fin\tance'; }, doc => { doc.people = ''; },
            doc => { doc.reviewDate = '2027-02-29'; }, doc => { doc.note = 'fixture'; }, doc => { delete doc.owner; },
            doc => { doc.storage = 'elsewhere'; }, doc => { doc.name = 7; }
        ];
        for (const change of invalidSystems) {
            const doc = system(); change(doc);
            await expect(run(a, () => insert(a, doc))).rejects.toMatchObject({ code: '23514' });
        }
        const invalidRequests = [
            doc => { doc.reference = 'Jane Example'; }, doc => { doc.reference = 'PR-1234567'; }, doc => { doc.extensionDays = 5; },
            doc => { doc.extensionReason = 'Volume'; }, doc => { doc.extensionDays = -1; doc.extensionReason = 'Volume'; },
            doc => { doc.extensionDays = 1.5; doc.extensionReason = 'Volume'; }, doc => { doc.extensionDays = '5'; doc.extensionReason = 'Volume'; },
            doc => { doc.extensionDays = 366; doc.extensionReason = 'Volume'; }, doc => { doc.status = 'closed'; },
            doc => { doc.status = 'closed'; doc.closedOn = '2026-11-30'; }, doc => { doc.closedOn = '2026-12-02'; },
            doc => { doc.type = 'deletion'; }, doc => { doc.receivedOn = '2026-13-01'; },
            // An open request keeps closedOn null: no other JSON type slips past the date check.
            ...[5, true, ['2026-12-05'], { on: '2026-12-05' }].map(value => doc => { doc.closedOn = value; })
        ];
        for (const change of invalidRequests) {
            const doc = request(); change(doc);
            await expect(run(a, () => insert(a, doc, 'privacy_request'))).rejects.toMatchObject({ code: '23514' });
        }
        // Kinds and the module go together, and the request shape cannot be stored as a map row.
        for (const [kind, moduleKey, payload] of [['answers', key, system()], ['privacy_system', 'nz_privacy', system()],
            ['privacy_request', key, system()], ['privacy_system', key, request()]]) {
            await expect(run(a, () => insert(a, payload, kind, moduleKey))).rejects.toMatchObject({ code: '23514' });
        }
        await expect(run(a, () => db.query(`UPDATE ${table} SET display_order=0 WHERE record_id=$1`, [mapped])))
            .rejects.toMatchObject({ code: '23514' });

        expect((await run(b, read)).rowCount).toBe(0);
        expect((await run(b, () => update(mapped, system()))).rowCount).toBe(0);
        await expect(run(a, () => insert(b))).rejects.toMatchObject({ code: '42501' });
        await run(b, () => insert(b));
        expect((await run(b, read)).rowCount).toBe(1);

        await expect(tx(db, () => db.query(inverse))).rejects.toMatchObject({ code: '23514' });
        expect((await ledger()).rows).toEqual(installed);
        const wipe = repository();
        await run(a, () => db.query(`UPDATE ${table} SET archived=true WHERE record_id=$1`, [logged]));
        await wipe.reset(wipeTarget(a));
        expect((await run(a, read)).rowCount).toBe(0);
        expect((await run(b, read)).rowCount).toBe(1);
        await run(b, () => db.query(`UPDATE ${table} SET archived=true WHERE module_key=$1`, [key]));
        await expect(tx(db, () => db.query(inverse))).rejects.toMatchObject({ code: '23514' });
        await wipe.delete(wipeTarget(b));

        await tx(db, () => db.query(fs.readFileSync(require.resolve('../../database/proposals/0066-staff-checks-rollback.sql'), 'utf8')));
        await tx(db, () => db.query(inverse));
        expect((await ledger()).rowCount).toBe(0);
        expect(await permissions()).toEqual(installedPermissions);
        await expect(run(a, () => insert(a))).rejects.toMatchObject({ code: '23514' });
        expect((await applyMigrations({ client: db })).applied).toEqual([migrationId, '0066_staff_checks.sql']);
        expect((await ledger()).rows).toEqual(installed);
        expect((await applyMigrations({ client: db })).applied).toEqual([]);
    });
};
