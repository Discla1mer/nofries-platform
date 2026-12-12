'use strict';

const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { hash } = require('../../api/shared/appLifecycle/dashboardRuntimeRecords');

module.exports = function register({ setup, review, confirm, getOwnerPool, nextId, subject }) {
    const table = 'nofries.dashboard_access_review_receipts';
    const inverse = readFileSync(join(__dirname, '../../database/proposals/0064-access-review-receipts-rollback.sql'), 'utf8');

    test('0064 binds a receipt to a new scoped evidence event and isolates immutable metadata', async () => {
        // Reuse the existing evidence fixture to obtain a valid synthetic session and audit context.
        const h = await setup(), input = review();
        expect((await h.report(confirm(input, await h.report(input)))).status).toBe(200);
        const db = await getOwnerPool().connect();
        const q = (sql, args) => db.query(sql, args);
        const { tenantId, organisationId } = h.binding.scope;
        const actor = subject(h.principal);
        const reviewer = hash(['access-review-actor-v1', tenantId, organisationId, actor]).slice(0, 16);
        const operation = nextId(), event = nextId(), at = '2026-12-11T12:00:00.000Z'; // 12 December in Auckland.
        const scope = (tenant = tenantId, org = organisationId, who = actor) => q(
            "SELECT set_config('nofries.tenant_id',$1,true), set_config('nofries.organisation_id',$2,true), set_config('nofries.subject_key',$3,true)",
            [tenant, org, who]);
        const insert = (change = {}) => q(`INSERT INTO ${table}
            (tenant_id,organisation_id,operation_id,event_id,reviewer_code,signed_at,observed_on,next_review_on,cadence_months)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [tenantId, organisationId, change.operation || operation, change.event || event, change.reviewer || reviewer,
            change.at || at, change.observed || '2026-12-12', change.next || '2027-03-12', change.months ?? 3]);
        async function denied(code, work) {
            await q('SAVEPOINT denied');
            await expect(work()).rejects.toMatchObject({ code });
            await q('ROLLBACK TO SAVEPOINT denied');
        }
        try {
            await q('BEGIN');
            const original = (await q("SELECT payload FROM nofries.dashboard_runtime_audit WHERE payload->>'action'='evidence.link'")).rows[0].payload;
            const payload = { ...original, eventId: event, occurredAt: at };
            await q(`INSERT INTO nofries.dashboard_runtime_audit
                (event_id, session_sha256, instance_id, authority_id, request_id, tenant_id, organisation_id,
                    scope_json, occurred_at, event_type, event_sha256, payload)
                SELECT $1, session_sha256, instance_id, authority_id, request_id, tenant_id, organisation_id,
                    scope_json, $2, event_type, $3, $4 FROM nofries.dashboard_runtime_audit WHERE event_id=$5`,
            [event, at, hash(payload), JSON.stringify(payload), original.eventId]);
            await q('SET LOCAL ROLE nofries_runtime');
            await scope();
            await denied('42501', () => insert({ event: nextId() }));
            await denied('42501', () => insert({ reviewer: 'f'.repeat(16) }));
            await denied('42501', () => insert({ at: '2026-12-11T12:00:01.000Z' }));
            await denied('42501', () => insert({ event: original.eventId, at: original.occurredAt,
                observed: '2000-01-01', next: '2099-01-01' }));
            for (const change of [{ months: 4 }, { observed: '2026-12-13' }, { next: '2026-12-12' }, { next: 'infinity' }]) {
                await denied('23514', () => insert(change));
            }
            await scope(tenantId, organisationId, nextId() + ':' + nextId());
            await denied('42501', () => insert());
            await scope();
            expect((await insert()).rowCount).toBe(1);
            expect(Object.keys((await q('SELECT * FROM ' + table)).rows[0])).toEqual([
                'tenant_id', 'organisation_id', 'operation_id', 'event_id', 'reviewer_code', 'signed_at',
                'observed_on', 'next_review_on', 'cadence_months']);
            await denied('23505', () => insert({ operation: nextId() }));
            await denied('42501', () => q('UPDATE ' + table + ' SET cadence_months=12'));
            await denied('42501', () => q('DELETE FROM ' + table));
            for (const selection of [[nextId(), organisationId], [tenantId, nextId()], [tenantId, organisationId, '']]) {
                await scope(...selection);
                expect((await q('SELECT * FROM ' + table)).rows).toEqual([]);
                await denied('42501', () => insert());
            }
            await q('RESET ROLE');
            await expect(q(inverse)).rejects.toThrow('access_review_receipts_in_use');
            await q('ROLLBACK');
            await q('BEGIN');
            await q(inverse);
            expect((await q("SELECT to_regclass('nofries.dashboard_access_review_receipts') AS receipt")).rows[0].receipt).toBeNull();
        } finally {
            await q('ROLLBACK');
            db.release();
        }
    });
};
