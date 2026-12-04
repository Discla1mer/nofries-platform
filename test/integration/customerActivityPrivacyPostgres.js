'use strict';

// Native checks of migration 0040 (#734 B and C), registered by the disposable
// PostgreSQL suite. Each run creates and drops its own synthetic database and
// restricted role; no application database is selected.
const crypto = require('node:crypto');
const { applyMigrations } = require('../../scripts/db-migrate');

const quoteIdentifier = value => `"${String(value).replace(/"/g, '""')}"`;
const quoteLiteral = value => `'${String(value).replace(/'/g, "''")}'`;
function urlFor(value, overrides = {}) {
    const parsed = new URL(value);
    if (overrides.database) parsed.pathname = `/${overrides.database}`;
    if (overrides.username) parsed.username = overrides.username;
    if (overrides.password) parsed.password = overrides.password;
    return parsed.toString();
}
function localTestUrl(env = process.env) {
    const value = String(env.NOFRIES_TEST_DATABASE_URL || '').trim();
    if (!value) return null;
    const parsed = new URL(value);
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) || parsed.search || parsed.hash) {
        throw new Error('Customer activity proof requires an explicitly configured loopback-only disposable PostgreSQL server.');
    }
    return value;
}
const testUrl = localTestUrl();
const subject = () => `${crypto.randomUUID()}:${crypto.randomUUID()}`;

module.exports = function registerCustomerActivityPrivacyTests() {
(testUrl ? describe : describe.skip)('0040 own activity and privacy request topics with restricted real PostgreSQL', () => {
    const run = crypto.randomBytes(8).toString('hex');
    const databaseName = `customer_activity_${run}`, role = `activity_runtime_${run}`, password = `synthetic-local-activity-${run}`;
    let controlPool, ownerPool, databaseCreated = false, roleCreated = false;

    beforeAll(async () => {
        const { Pool } = require('pg');
        controlPool = new Pool({ connectionString: testUrl, max: 2 });
        await controlPool.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`); databaseCreated = true;
        ownerPool = new Pool({ connectionString: urlFor(testUrl, { database: databaseName }), max: 2 });
        await applyMigrations({ pool: ownerPool });
        await controlPool.query(`CREATE ROLE ${quoteIdentifier(role)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD ${quoteLiteral(password)}`);
        roleCreated = true;
        await controlPool.query(`GRANT nofries_runtime TO ${quoteIdentifier(role)}`);
    }, 60000);
    afterAll(async () => {
        if (ownerPool) await ownerPool.end();
        if (controlPool) {
            try {
                if (databaseCreated) await controlPool.query(`DROP DATABASE ${quoteIdentifier(databaseName)}`);
                if (roleCreated) await controlPool.query(`DROP ROLE ${quoteIdentifier(role)}`);
            } finally { await controlPool.end(); }
        }
    });

    // Seeds as the superuser test owner with FK triggers off, then reads as the runtime login. Always rolled back.
    async function inTransaction(callback) {
        const client = await ownerPool.connect();
        try {
            await client.query('BEGIN');
            await client.query("SET LOCAL session_replication_role = 'replica'");
            return await callback(client);
        } finally {
            try { await client.query('ROLLBACK'); } finally { client.release(); }
        }
    }
    async function operationEvent(client, { tenantId, organisationId, actor, action = 'assessment.write', at = '2026-12-03T05:00:00.000Z' }) {
        const eventId = crypto.randomUUID(), requestId = crypto.randomUUID();
        const payload = { schemaVersion: 1, eventType: 'dashboard.operation', eventId, requestId, actorSubjectKey: actor,
            tenantId, organisationId, action, module: 'overview', result: 'succeeded', occurredAt: at };
        await client.query(`INSERT INTO nofries.dashboard_runtime_audit
            (event_id,session_sha256,instance_id,request_id,tenant_id,organisation_id,occurred_at,event_type,event_sha256,payload,scope_json)
            VALUES ($1,$2,$3,$4,$5,$6,$7,'dashboard.operation',$8,$9::jsonb,$10::jsonb)`,
        [eventId, 'a'.repeat(64), crypto.randomUUID(), requestId, tenantId, organisationId, at, 'b'.repeat(64),
            JSON.stringify(payload), JSON.stringify({ tenantId, organisationId })]);
        return eventId;
    }
    async function asRuntime(client, settings) {
        await client.query(`SET LOCAL ROLE ${quoteIdentifier(role)}`);
        for (const [name, value] of Object.entries(settings)) await client.query('SELECT set_config($1,$2,true)', [name, value]);
    }

    test('a person reads only their own operation events for the organisation they are signed in to', async () => {
        await inTransaction(async client => {
            const me = subject(), colleague = subject();
            const mine = await operationEvent(client, { tenantId: 't-a', organisationId: 'o-a', actor: me });
            await operationEvent(client, { tenantId: 't-a', organisationId: 'o-a', actor: colleague });
            await operationEvent(client, { tenantId: 't-b', organisationId: 'o-b', actor: me });
            await asRuntime(client, { 'nofries.tenant_id': 't-a', 'nofries.organisation_id': 'o-a', 'nofries.subject_key': me });
            const rows = (await client.query('SELECT event_id FROM nofries.dashboard_runtime_audit')).rows;
            expect(rows.map(row => row.event_id)).toEqual([mine]);
        });
    });

    test('without a subject or organisation setting nothing is readable through the new policy', async () => {
        await inTransaction(async client => {
            const me = subject();
            await operationEvent(client, { tenantId: 't-a', organisationId: 'o-a', actor: me });
            await asRuntime(client, { 'nofries.tenant_id': 't-a', 'nofries.organisation_id': 'o-a' });
            expect((await client.query('SELECT count(*)::int AS n FROM nofries.dashboard_runtime_audit')).rows[0].n).toBe(0);
        });
        await inTransaction(async client => {
            const me = subject();
            await operationEvent(client, { tenantId: 't-a', organisationId: 'o-a', actor: me });
            await asRuntime(client, { 'nofries.tenant_id': 't-a', 'nofries.subject_key': me });
            expect((await client.query('SELECT count(*)::int AS n FROM nofries.dashboard_runtime_audit')).rows[0].n).toBe(0);
        });
    });

    test('the Settings activity query returns this person\'s audit events and NCSC receipts, newest first', async () => {
        const { LIST_SQL, ACTIONS } = require('../../api/shared/activityLog/activityLogService');
        await inTransaction(async client => {
            const me = subject(), colleague = subject();
            await operationEvent(client, { tenantId: 't-a', organisationId: 'o-a', actor: me, action: 'organisation.manage', at: new Date(Date.now() - 3600000).toISOString() });
            await operationEvent(client, { tenantId: 't-a', organisationId: 'o-a', actor: me, action: 'assessment.read', at: new Date(Date.now() - 1800000).toISOString() });
            const receipt = (actor, action, at, key) => client.query(`INSERT INTO nofries.dashboard_ncsc_assessment_receipts
                (tenant_id,organisation_id,assessment_id,idempotency_key,schema_version,intent_sha256,result_sha256,result_revision,version_sha256,payload)
                VALUES ('t-a','o-a','a-1',$1,1,$2,$2,0,$2,$3::jsonb)`, [key, 'c'.repeat(64), JSON.stringify({ schemaVersion: 1, tenantId: 't-a', organisationId: 'o-a', assessmentId: 'a-1',
                    idempotencyKey: key, intentSha256: 'c'.repeat(64), resultSha256: 'c'.repeat(64), resultRevision: 0, versionSha256: 'c'.repeat(64),
                    event: { tenantId: 't-a', organisationId: 'o-a' }, actorSubjectKey: actor, action, executionAt: at })]);
            await receipt(me, 'submit', new Date(Date.now() - 600000).toISOString(), 'k-1');
            await receipt(colleague, 'save', new Date(Date.now() - 300000).toISOString(), 'k-2');
            await asRuntime(client, { 'nofries.tenant_id': 't-a', 'nofries.organisation_id': 'o-a', 'nofries.subject_key': me });
            const rows = (await client.query(LIST_SQL, ['t-a', 'o-a', me, ACTIONS.filter(action => !action.startsWith('ncsc.'))])).rows;
            expect(rows.map(row => [row.action, row.result])).toEqual([['ncsc.submit', 'succeeded'], ['organisation.manage', 'succeeded']]);
        });
    });

    test('the runtime still cannot update or delete audit events', async () => {
        await inTransaction(async client => {
            const me = subject();
            await operationEvent(client, { tenantId: 't-a', organisationId: 'o-a', actor: me });
            await asRuntime(client, { 'nofries.tenant_id': 't-a', 'nofries.organisation_id': 'o-a', 'nofries.subject_key': me });
            await client.query('SAVEPOINT s');
            await expect(client.query("UPDATE nofries.dashboard_runtime_audit SET occurred_at = occurred_at")).rejects.toMatchObject({ code: '42501' });
            await client.query('ROLLBACK TO SAVEPOINT s');
            await expect(client.query('DELETE FROM nofries.dashboard_runtime_audit')).rejects.toMatchObject({ code: '42501' });
        });
    });

    test.each([['privacy_export', null], ['privacy_deletion', null], ['privacy_other', '23514']])(
        'contact request topic %s', async (topic, code) => {
            await inTransaction(async client => {
                const statement = client.query(`INSERT INTO nofries.dashboard_contact_requests
                    (tenant_id,organisation_id,request_id,subject_key,topic,consent_version,requested_day,requested_at)
                    VALUES ('t-a','o-a',$1,$2,$3,'contact-request-v1',
                        (TIMESTAMPTZ '2026-12-03T05:00:00Z' AT TIME ZONE 'Pacific/Auckland')::date, TIMESTAMPTZ '2026-12-03T05:00:00Z')`,
                [crypto.randomUUID(), subject(), topic]);
                if (code) await expect(statement).rejects.toMatchObject({ code });
                else await expect(statement).resolves.toMatchObject({ rowCount: 1 });
            });
        });
});
};
