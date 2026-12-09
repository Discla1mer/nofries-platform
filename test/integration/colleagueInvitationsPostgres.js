'use strict';

const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { applyMigrations } = require('../../scripts/db-migrate');

// #1397 (0057): staff add a colleague; the colleague's own session claims and activates once.
const table = 'nofries.dashboard_colleague_invitations';
const migration = '0057_colleague_invitations.sql';
const inverse = readFileSync(path.join(__dirname, '../../database/proposals/0057-colleague-invitations-rollback.sql'), 'utf8');
const staff = randomUUID() + ':' + randomUUID();
const owner = randomUUID() + ':' + randomUUID();
const colleague = randomUUID() + ':' + randomUUID();
const stranger = randomUUID() + ':' + randomUUID();
const target = process.env.NOFRIES_TEST_DATABASE_URL;
const EMAIL = 'colleague@example.test';

module.exports = function registerColleagueInvitations() {
    (target ? describe : describe.skip)('0057 staff-added colleagues', () => {
        const name = 'nofries_ci_' + randomUUID().replaceAll('-', '');
        let control, db, created;
        const query = (sql, params) => db.query(sql, params);

        beforeAll(async () => {
            const url = new URL(target);
            if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw Error('loopback required');
            const { Client } = require('pg');
            control = new Client({ connectionString: url.href });
            await control.connect();
            await control.query('CREATE DATABASE ' + name);
            created = true;
            url.pathname = '/' + name;
            db = new Client({ connectionString: url.href });
            await db.connect();
            expect((await applyMigrations({ client: db })).applied).toContain(migration);
            expect((await applyMigrations({ client: db })).applied).toEqual([]);
            for (const tenantId of ['synthetic-a', 'synthetic-b']) {
                const record = { schemaVersion: 1, tenantId, displayName: 'Synthetic tenant', recordStatus: 'active', revision: 0 };
                await query('INSERT INTO nofries.dashboard_tenants VALUES ($1, 1, 0, $2)', [tenantId, record]);
                for (const organisationId of ['shared-org', 'other-org']) {
                    await query('INSERT INTO nofries.dashboard_organisations VALUES ($1, $2, 1, 0, $3)',
                        [tenantId, organisationId, { ...record, organisationId, domains: [] }]);
                }
            }
        });
        afterAll(async () => {
            if (db) await db.end();
            if (control) try {
                if (created) await control.query('DROP DATABASE ' + name + ' WITH (FORCE)');
            } finally { await control.end(); }
        });
        beforeEach(() => query('BEGIN'));
        afterEach(() => query('ROLLBACK'));
        async function as(role, subject, { tenantId = 'synthetic-a', organisationId = 'shared-org', email = '' } = {}) {
            await query('RESET ROLE');
            await query('SET LOCAL ROLE ' + role);
            await query(`SELECT set_config('nofries.tenant_id', $1, true), set_config('nofries.organisation_id', $2, true),
                set_config('nofries.subject_key', $3, true), set_config('nofries.colleague_email', $4, true)`,
            [tenantId, organisationId, subject, email]);
        }
        async function rejectsDb(expected, work) {
            await query('SAVEPOINT denied');
            await expect(work()).rejects.toMatchObject(expected);
            await query('ROLLBACK TO SAVEPOINT denied');
            await query('RELEASE SAVEPOINT denied');
        }
        function add({ tenant = 'synthetic-a', org = 'shared-org', email = EMAIL, role = 'editor', subject = staff,
            reason = 'customer_request', days = 14 } = {}) {
            const id = randomUUID();
            return query(`INSERT INTO ${table} (colleague_id, tenant_id, organisation_id, email, role, staff_subject, reason_code,
                operation_id, authority_id, binding_id, membership_id, invitation_id, created_at, expires_at)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,date_trunc('milliseconds', transaction_timestamp()),
                    date_trunc('milliseconds', transaction_timestamp()) + make_interval(days => $13))
                RETURNING colleague_id, authority_id, binding_id, membership_id`,
            [id, tenant, org, email, role, subject, reason, randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), days])
                .then(result => result.rows[0]);
        }
        async function member(row, role = 'editor', status = 'active') {
            await query('RESET ROLE');
            await query(`INSERT INTO nofries.dashboard_membership_states (tenant_id,organisation_id,schema_version,revision,payload)
                VALUES ('synthetic-a','shared-org',1,0,$1::jsonb)`, [JSON.stringify({ schemaVersion: 1, tenantId: 'synthetic-a',
                organisationId: 'shared-org', revision: 0, updatedAt: new Date().toISOString(), invitations: [],
                memberships: [{ membershipId: randomUUID(), subjectKey: owner, status: 'active', roles: ['admin'] },
                    { membershipId: row.membership_id, subjectKey: colleague, status, roles: [role] }] })]);
        }
        async function activation(row, { subject = colleague, role = 'editor' } = {}) {
            const at = (await query(`SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at`)).rows[0].at;
            const scope = { tenantId: 'synthetic-a', organisationId: 'shared-org' };
            return { schemaVersion: 1, colleagueId: row.colleague_id, subjectKey: subject, role, bindingId: row.binding_id,
                membershipId: row.membership_id, scope, occurredAt: at,
                admission: { authorityId: row.authority_id, revision: 0, scope, decisionSha256: 'a'.repeat(64),
                    payload: { decision: 'eligible', actorSubjectKey: subject, validFrom: at } } };
        }
        const claim = (row, value, subject = colleague) => query(`UPDATE ${table} SET subject_key = $1, activation = $2::jsonb
            WHERE colleague_id = $3 RETURNING colleague_id`, [subject, JSON.stringify(value), row.colleague_id]);

        test('staff add only as themselves, inside the bound organisation, with a typed role and email', async () => {
            await as('nofries_colleague_inviter', staff);
            await add();
            await rejectsDb({ code: '23505' }, () => add());
            for (const invalid of [{ role: 'admin' }, { role: 'fractional_advisor' }, { email: 'Colleague@Example.test' },
                { email: 'not-an-email' }, { email: ' colleague2@example.test' }, { reason: 'other' }]) {
                await rejectsDb({ code: '23514' }, () => add({ email: 'colleague2@example.test', ...invalid }));
            }
            // The window is fixed at 14 days.
            await rejectsDb({ code: '23514' }, () => add({ email: 'b@example.test', days: 30 }));
            // The guard runs before the policy check, so a staff subject other than the actor is refused there.
            await rejectsDb({ message: 'colleague_invitation_insert_invalid' }, () => add({ email: 'c@example.test', subject: owner }));
            await rejectsDb({ code: '42501' }, () => add({ email: 'c@example.test', tenant: 'synthetic-b' }));
            await rejectsDb({ code: '42501' }, () => add({ email: 'c@example.test', org: 'other-org' }));
            await rejectsDb({ code: '42501' }, () => query(`UPDATE ${table} SET role = 'viewer'`));
            await rejectsDb({ code: '42501' }, () => query(`DELETE FROM ${table}`));
            await as('nofries_colleague_inviter', staff, { organisationId: 'other-org' });
            expect((await query(`SELECT email FROM ${table}`)).rows).toEqual([]);
        });

        test('an organisation holds at most 9 live colleagues; a cancelled one frees its place', async () => {
            await as('nofries_colleague_inviter', staff);
            const rows = [];
            for (let n = 0; n < 9; n += 1) rows.push(await add({ email: `c${n}@example.test` }));
            await rejectsDb({ message: 'colleague_invitation_limit' }, () => add({ email: 'c9@example.test' }));
            await query(`UPDATE ${table} SET revoked_at = date_trunc('milliseconds', transaction_timestamp()), revoked_by = $1
                WHERE colleague_id = $2`, [staff, rows[0].colleague_id]);
            await add({ email: 'c9@example.test' });
            // The other organisation has its own allowance.
            await as('nofries_colleague_inviter', staff, { organisationId: 'other-org' });
            await add({ org: 'other-org' });
        });

        test('the runtime finds unclaimed rows only for the verified email and never reads staff columns', async () => {
            await as('nofries_colleague_inviter', staff);
            await add();
            await as('nofries_runtime', colleague, { tenantId: '', organisationId: '', email: EMAIL });
            expect((await query(`SELECT tenant_id, organisation_id, role FROM ${table}`)).rows)
                .toEqual([{ tenant_id: 'synthetic-a', organisation_id: 'shared-org', role: 'editor' }]);
            for (const column of ['staff_subject', 'reason_code', 'operation_id']) {
                await rejectsDb({ code: '42501' }, () => query(`SELECT ${column} FROM ${table}`));
            }
            await as('nofries_runtime', stranger, { tenantId: '', organisationId: '', email: 'someone@example.test' });
            expect((await query(`SELECT colleague_id FROM ${table}`)).rows).toEqual([]);
            // An organisation session (People) reads its own rows only.
            await as('nofries_runtime', owner);
            expect((await query(`SELECT email FROM ${table}`)).rows).toEqual([{ email: EMAIL }]);
            await as('nofries_runtime', owner, { tenantId: 'synthetic-b' });
            expect((await query(`SELECT email FROM ${table}`)).rows).toEqual([]);
            await rejectsDb({ code: '42501' }, () => add({ email: 'x@example.test', subject: owner }));
        });

        test('the colleague claims once, only with the canonical membership in the invited role', async () => {
            await as('nofries_colleague_inviter', staff);
            const row = await add();
            await as('nofries_runtime', colleague, { email: EMAIL });
            await rejectsDb({ message: 'colleague_invitation_state_invalid' }, async () => claim(row, await activation(row)));
            await member(row, 'viewer');
            await as('nofries_runtime', colleague, { email: EMAIL });
            await rejectsDb({ message: 'colleague_invitation_state_invalid' }, async () => claim(row, await activation(row)));
            await query('RESET ROLE');
            await query("DELETE FROM nofries.dashboard_membership_states WHERE tenant_id = 'synthetic-a'");
            await member(row, 'editor');
            // Another subject, a wrong role or a foreign email cannot claim it.
            await as('nofries_runtime', stranger, { email: EMAIL });
            await rejectsDb({ message: 'colleague_invitation_transition_invalid' }, async () => claim(row, await activation(row), colleague));
            await rejectsDb({ message: 'colleague_invitation_state_invalid' }, async () => claim(row, await activation(row, { subject: stranger }), stranger));
            // Visible to an organisation session, but the claim must match the verified email.
            await as('nofries_runtime', colleague, { email: 'other@example.test' });
            await rejectsDb({ code: '42501' }, async () => claim(row, await activation(row)));
            await as('nofries_runtime', colleague, { email: EMAIL });
            await rejectsDb({ message: 'colleague_invitation_activation_invalid' }, async () => claim(row, await activation(row, { role: 'viewer' })));
            expect((await claim(row, await activation(row))).rows).toEqual([{ colleague_id: row.colleague_id }]);
            // Claimed: it leaves the email lookup and the colleague reads it as their own.
            expect((await query(`SELECT subject_key FROM ${table} WHERE email = $1 AND subject_key IS NULL`, [EMAIL])).rows).toEqual([]);
            await as('nofries_runtime', colleague, { tenantId: '', organisationId: '' });
            expect((await query(`SELECT role FROM ${table}`)).rows).toEqual([{ role: 'editor' }]);
            await as('nofries_runtime', colleague, { email: EMAIL });
            await rejectsDb({ message: 'colleague_invitation_transition_invalid' }, async () => claim(row, await activation(row)));
        });

        test('an expired or cancelled invitation cannot be claimed', async () => {
            await as('nofries_colleague_inviter', staff);
            const expired = await add(), cancelled = await add({ email: 'cancel@example.test' });
            await query(`UPDATE ${table} SET revoked_at = date_trunc('milliseconds', transaction_timestamp()), revoked_by = $1
                WHERE colleague_id = $2`, [staff, cancelled.colleague_id]);
            await query('RESET ROLE');
            await query(`ALTER TABLE ${table} DISABLE TRIGGER colleague_invitation_guard`);
            await query(`UPDATE ${table} SET created_at = created_at - interval '15 days', expires_at = expires_at - interval '15 days'
                WHERE colleague_id = $1`, [expired.colleague_id]);
            await query(`ALTER TABLE ${table} ENABLE TRIGGER colleague_invitation_guard`);
            await member(expired);
            await as('nofries_runtime', colleague, { email: EMAIL });
            await rejectsDb({ message: 'colleague_invitation_transition_invalid' }, async () => claim(expired, await activation(expired)));
            await as('nofries_runtime', colleague, { email: 'cancel@example.test' });
            expect((await claim(cancelled, await activation(cancelled))).rows).toEqual([]);
        });

        test('staff and an organisation session revoke once, recording who did it', async () => {
            await as('nofries_colleague_inviter', staff);
            const first = await add(), second = await add({ email: 'second@example.test' });
            const revoke = (row, by) => query(`UPDATE ${table} SET revoked_at = date_trunc('milliseconds', transaction_timestamp()),
                revoked_by = $1 WHERE colleague_id = $2 RETURNING colleague_id`, [by, row.colleague_id]);
            await rejectsDb({ message: 'colleague_invitation_revoke_invalid' }, () => revoke(first, owner));
            expect((await revoke(first, staff)).rows).toHaveLength(1);
            expect((await revoke(first, staff)).rows).toEqual([]);
            await as('nofries_runtime', owner);
            await rejectsDb({ message: 'colleague_invitation_revoke_invalid' }, () => revoke(second, staff));
            expect((await revoke(second, owner)).rows).toHaveLength(1);
            await as('nofries_runtime', owner, { tenantId: 'synthetic-b' });
            expect((await query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n).toBe(0);
        });

        test('the account wipe deletes only its tenant', async () => {
            await as('nofries_colleague_inviter', staff);
            await add();
            await as('nofries_colleague_inviter', staff, { tenantId: 'synthetic-b' });
            await add({ tenant: 'synthetic-b' });
            await query('RESET ROLE');
            await query('SET LOCAL ROLE nofries_account_wipe');
            await query("SELECT set_config('nofries.wipe_tenant_id', 'synthetic-a', true)");
            expect((await query(`DELETE FROM ${table}`)).rowCount).toBe(1);
            await query('RESET ROLE');
            expect((await query(`SELECT tenant_id FROM ${table}`)).rows).toEqual([{ tenant_id: 'synthetic-b' }]);
        });

        test('inverse refuses retained rows and a mismatched ledger, then removes an empty table', async () => {
            await as('nofries_colleague_inviter', staff);
            await add();
            await query('RESET ROLE');
            await rejectsDb({ message: 'colleague_invitations_not_empty' }, () => query(inverse));
            await query(`DELETE FROM ${table}`);
            await query(`UPDATE nofries.schema_migrations SET checksum_sha256 = $1 WHERE migration_id = $2`, ['0'.repeat(64), migration]);
            await rejectsDb({ message: 'colleague_invitation_migration_mismatch' }, () => query(inverse));
            await query('ROLLBACK');
            await query('BEGIN');
            await query(inverse);
            expect((await query(`SELECT to_regclass($1) AS t`, [table])).rows[0].t).toBeNull();
            expect((await query(`SELECT count(*)::int AS n FROM pg_policies WHERE policyname IN ('colleague_authority_insert','colleague_admission_insert')`)).rows[0].n).toBe(0);
        });
    });
};
