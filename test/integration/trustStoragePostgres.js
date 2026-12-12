'use strict';
const { randomUUID, randomBytes } = require('node:crypto');
const inverse = require('node:fs').readFileSync(require.resolve('../../database/proposals/0070-trust-pages-rollback.sql'), 'utf8');
const pages = 'nofries.dashboard_trust_pages', documents = 'nofries.dashboard_trust_documents';
const requests = 'nofries.dashboard_trust_requests';
const visitor = () => randomUUID() + ':' + randomUUID();
const digest = () => randomBytes(32).toString('hex');
const check = { key: 'cyber_security', headline: '72% in place', date: '2026-01-01T00:00:00.000Z' };
const empty = { tenantId: '', organisationId: '' };
const denied = { code: '42501' };

module.exports = function register({ connect, account, tx, asRuntime, repository, wipeTarget, footprint }) {
    async function example(db) {
        const a = await account(db), actor = a.c.actor, reader = visitor();
        const id = randomUUID(), rid = randomUUID(), token = digest(), content = digest(), doc = digest();
        const keys = [a.scope.tenantId, a.scope.organisationId, id];
        function run(mode, work, options = {}) {
            return tx(db, () => asRuntime(db, options.actor ?? (mode === 'visit' ? reader : actor),
                options.scope || (mode === 'visit' ? empty : a.scope), async () => {
                    await db.query(`SELECT set_config('nofries.trust_mode',$1,true),
                        set_config('nofries.trust_token_sha256',$2,true),set_config('nofries.trust_page_id',$3,true),
                        set_config('nofries.trust_request_id',$4,true)`, [mode, options.token ?? token, options.id || id, options.rid || rid]);
                    return work();
                }));
        }
        const add = (changes = {}) => run(changes.mode ?? 'publish', async () => {
            await db.query(`INSERT INTO ${pages} (tenant_id,organisation_id,page_id,token_sha256,content_sha256,
                document_sha256,organisation_name,checks,expires_at) VALUES ($1,$2,$3,$4,$5,$6,'Example',
                $7,clock_timestamp()+$8::interval)`, [...keys, token, content, changes.summaryOnly ? null : doc,
                JSON.stringify(changes.checks || [check]), changes.duration || '1 day']);
            if (!changes.summaryOnly && !changes.omitDocument) await db.query(`INSERT INTO ${documents}
                VALUES ($1,$2,$3,$4,$5,$6,1,now(),'Backup policy','Fictional text')`,
            [...keys, content, changes.documentHash || doc, randomUUID()]);
        }, changes);
        const visible = (table, opts) => run('visit', () => db.query('SELECT * FROM ' + table).then(r => r.rowCount), opts);
        const request = opts => run('visit', () => db.query(`INSERT INTO ${requests}
            (tenant_id,organisation_id,page_id,content_sha256,request_id) VALUES ($1,$2,$3,$4,$5)`, [...keys, content, rid]), opts);
        const update = (mode, table, field, opts) => run(mode, () =>
            db.query(`UPDATE ${table} SET ${field}=clock_timestamp()`).then(r => r.rowCount), opts);
        const approve = opts => update('approve', requests, 'approved_at', opts);
        const withdraw = (table, opts) => update('withdraw', table, 'withdrawn_at', opts);
        return { a, id, rid, actor, reader, add, run, visible, request, approve, withdraw };
    }

    test('0070 requires a scoped admin, exact page, explicit publish and immutable summary', async () => {
        const db = await connect(), f = await example(db);
        for (const opts of [{ mode: '' }, { mode: 'manage' }, { id: randomUUID() }, { actor: visitor() },
            { scope: { ...f.a.scope, tenantId: f.a.tenants[1] } }, { scope: { ...f.a.scope, organisationId: 'other' } }]) {
            await expect(f.add(opts)).rejects.toMatchObject(denied);
        }
        for (const checks of [[], [check, check], [{ ...check, notes: 'Private' }], [{ ...check, headline: 'internal' }],
            [{ ...check, key: 'unsupported' }], [{ ...check, date: null }]]) {
            await expect(f.add({ checks })).rejects.toMatchObject({ code: '23514' });
        }
        await expect(f.add({ duration: '31 days' })).rejects.toMatchObject({ code: '23514' });
        await expect(f.add({ documentHash: digest() })).rejects.toMatchObject({ code: '23503' });
        await expect(f.add({ omitDocument: true })).rejects.toMatchObject({ code: '23503' });
        expect(await f.visible(pages)).toBe(0);
        await f.add();
        expect(await f.visible(pages, { actor: '' })).toBe(1);
        expect(await f.visible(pages, { token: digest() })).toBe(0);
        expect(await f.visible(pages, { scope: f.a.scope })).toBe(0);
        for (const sql of [`UPDATE ${pages} SET checks='[]'`, `UPDATE ${pages} SET expires_at=now()`,
            `UPDATE ${documents} SET body='replacement'`, `UPDATE ${requests} SET requested_by='other'`,
            ...[pages, documents, requests].map(table => 'DELETE FROM ' + table)]) {
            await expect(f.run('manage', () => db.query(sql))).rejects.toMatchObject(denied);
        }
    });

    test('0070 document access requires the matching approved reader and ends on withdrawal', async () => {
        const db = await connect(), f = await example(db);
        await f.add();
        expect(await f.visible(documents)).toBe(0);
        await expect(f.request({ token: digest() })).rejects.toMatchObject(denied);
        await expect(f.request({ actor: '' })).rejects.toThrow();
        await f.request();
        expect(await f.visible(documents)).toBe(0);
        expect(await f.visible(requests, { actor: visitor() })).toBe(0);
        expect(await f.approve({ rid: randomUUID() })).toBe(0);
        expect(await f.approve({ actor: visitor() })).toBe(0);
        expect(await f.approve()).toBe(1);
        expect(await f.approve()).toBe(0);
        expect(await f.visible(documents)).toBe(1);
        for (const opts of [{ actor: visitor() }, { token: digest() }, { actor: '' }, { rid: randomUUID() }]) {
            expect(await f.visible(documents, opts)).toBe(0);
        }
        expect(await f.withdraw(requests)).toBe(1);
        expect(await f.withdraw(requests)).toBe(0);
        expect(await f.approve()).toBe(0);
        expect(await f.visible(documents)).toBe(0);
        expect(await f.visible(pages)).toBe(1);
    });

    test('0070 reader locks hold through disclosure without allowing updates', async () => {
        const db = await connect(), f = await example(db), writer = await connect();
        await f.add();
        await f.request();
        await f.approve();
        for (const table of [pages, requests]) {
            await f.run('visit', async () => {
                expect((await db.query('SELECT page_id FROM ' + table + ' FOR SHARE')).rowCount).toBe(1);
                await expect(tx(writer, async () => {
                    await writer.query("SET LOCAL lock_timeout='100ms'");
                    await writer.query('UPDATE ' + table + ' SET withdrawn_at=now() WHERE page_id=$1', [f.id]);
                })).rejects.toMatchObject({ code: '55P03' });
            });
            await expect(f.run('visit', () => db.query('UPDATE ' + table + ' SET withdrawn_at=now()')))
                .rejects.toMatchObject(denied);
        }
        expect(await f.visible(documents)).toBe(1);
    });

    test('0070 summary-only pages, withdrawn pages and expired pages cannot authorise a document', async () => {
        const db = await connect(), plain = await example(db);
        await plain.add({ summaryOnly: true });
        await expect(plain.request()).rejects.toMatchObject(denied);
        for (const expired of [false, true]) {
            const f = await example(db);
            await f.add(expired ? { duration: '2 seconds' } : {});
            await f.request();
            await f.approve();
            if (expired) {
                await db.query('SELECT pg_sleep(2.05)');
            } else {
                expect(await f.withdraw(pages, { actor: visitor() })).toBe(0);
                expect(await f.withdraw(pages)).toBe(1);
                expect(await f.withdraw(pages)).toBe(0);
            }
            for (const table of [pages, documents, requests]) expect(await f.visible(table)).toBe(0);
        }
    });

    test('0070 account reset and deletion remove only the selected snapshots and requests', async () => {
        const db = await connect(), first = await example(db), second = await example(db);
        for (const f of [first, second]) { await f.add(); await f.request(); await f.approve(); }
        await expect(tx(db, () => db.query(inverse))).rejects.toThrow('trust_storage_in_use');
        const before = await footprint(db, second.a);
        expect(before).toMatchObject({ dashboard_trust_pages: 1, dashboard_trust_documents: 1, dashboard_trust_requests: 1 });
        const cleared = { dashboard_trust_pages: 0, dashboard_trust_documents: 0, dashboard_trust_requests: 0 };
        await repository().reset(wipeTarget(first.a));
        expect(await footprint(db, first.a)).toMatchObject(cleared);
        expect(await footprint(db, second.a)).toEqual(before);
        await repository().delete(wipeTarget(second.a));
        expect(await footprint(db, second.a)).toMatchObject(cleared);
        await db.query('BEGIN');
        try {
            for (const table of [requests, documents, pages]) await db.query('DELETE FROM ' + table);
            await db.query("SET CONSTRAINTS ALL IMMEDIATE");
            await db.query(inverse);
            expect((await db.query("SELECT to_regclass('nofries.dashboard_trust_pages') AS name")).rows[0].name).toBeNull();
        } finally { await db.query('ROLLBACK'); }
    });
};
