'use strict';

// Native checks of migration 0038 (#765 consultant assignments), registered by the
// disposable PostgreSQL suite. Each run creates and drops its own synthetic database
// and restricted logins; no application database is selected.
const crypto = require('node:crypto');
const { applyMigrations } = require('../../scripts/db-migrate');

const STAFF = '72000000-0000-4000-8000-000000000001:72000000-0000-4000-8000-000000000002';
const OWNER = '73000000-0000-4000-8000-000000000001:73000000-0000-4000-8000-000000000002';
const CONSULTANT = '74000000-0000-4000-8000-000000000001:74000000-0000-4000-8000-000000000002';
const OTHER_CONSULTANT = '75000000-0000-4000-8000-000000000001:75000000-0000-4000-8000-000000000002';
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
        throw new Error('Consultant assignment proof requires an explicitly configured loopback-only disposable PostgreSQL server.');
    }
    return value;
}
const testUrl = localTestUrl();
const ASSIGN = `INSERT INTO nofries.dashboard_consultant_assignments (assignment_id, tenant_id, organisation_id, consultant_account_id,
    account_type, subject_key, consultant_display_name, staff_subject, reason_code, operation_id, authority_id, binding_id,
    membership_id, invitation_id, grant_id, created_at)
    VALUES ($1, $2, $3, $4, 'consultant', $5, 'Synthetic Consultant', $6, 'onboarding', $7, $8, $9, $10, $11, $12,
        date_trunc('milliseconds', transaction_timestamp()))`;
const NOW_SQL = `SELECT to_char(date_trunc('milliseconds', clock_timestamp()) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at`;
const REVOKE = `UPDATE nofries.dashboard_consultant_assignments
    SET revoked_at = date_trunc('milliseconds', transaction_timestamp()), revoked_by = $2 WHERE assignment_id = $1`;

module.exports = function registerConsultantAssignmentTests() {
(testUrl ? describe : describe.skip)('consultant assignments (0038) with restricted real PostgreSQL', () => {
    const run = crypto.randomBytes(8).toString('hex');
    const databaseName = `consultant_assign_${run}`, runtimeLogin = `assign_runtime_${run}`, staffLogin = `assign_staff_${run}`;
    const password = `synthetic-local-assign-${run}`;
    const tenantA = crypto.randomUUID(), tenantB = crypto.randomUUID(), orgA = crypto.randomUUID(), orgB = crypto.randomUUID();
    const consultantAccount = crypto.randomUUID(), otherAccount = crypto.randomUUID();
    let controlPool, ownerPool, runtimePool, staffPool, databaseCreated = false;
    const created = [];
    const capture = promise => promise.then(value => ({ value }), error => ({ error }));
    async function as(pool, { tenant = tenantA, organisation, subject, role } = {}, work) {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            if (role) await client.query(`SET LOCAL ROLE ${role}`);
            await client.query("SELECT set_config('nofries.tenant_id', $1, true), set_config('nofries.organisation_id', $2, true), set_config('nofries.subject_key', $3, true)",
                [tenant, organisation ?? ({ [tenantA]: orgA, [tenantB]: orgB })[tenant] ?? '', subject ?? '']);
            const result = await capture(Promise.resolve().then(() => work(client)));
            await client.query(result.error ? 'ROLLBACK' : 'COMMIT');
            return result;
        } finally { client.release(); }
    }
    const staff = (bound, work) => as(staffPool, { subject: STAFF, role: 'nofries_consultant_assigner', ...bound }, work);
    const runtime = (bound, work) => as(runtimePool, bound, work);
    function ids() {
        return { assignment: crypto.randomUUID(), operation: crypto.randomUUID(), authority: crypto.randomUUID(), binding: crypto.randomUUID(),
            membership: crypto.randomUUID(), invitation: crypto.randomUUID(), grant: crypto.randomUUID() };
    }
    const assignValues = (i, { tenant = tenantA, organisation = orgA, subject = CONSULTANT, account = consultantAccount, staffSubject = STAFF } = {}) =>
        [i.assignment, tenant, organisation, account, subject, staffSubject, i.operation, i.authority, i.binding, i.membership, i.invitation, i.grant];
    async function assign(i, options = {}) {
        const result = await staff({ tenant: options.tenant ?? tenantA, organisation: options.organisation }, client => client.query(ASSIGN, assignValues(i, options)));
        if (!result.error) created.push(i.assignment);
        return result;
    }
    // The canonical state the consultant's own session writes before activating.
    async function seedAdvisor(i, subject = CONSULTANT, status = 'active') {
        const at = new Date().toISOString();
        await ownerPool.query(`UPDATE nofries.dashboard_membership_states SET payload = jsonb_set(payload, '{memberships}',
            payload->'memberships' || $3::jsonb) WHERE tenant_id = $1 AND organisation_id = $2`,
        [tenantA, orgA, JSON.stringify([{ membershipId: i.membership, subjectKey: subject, status, roles: ['fractional_advisor'] }])]);
        await ownerPool.query(`UPDATE nofries.dashboard_entitlement_states SET payload = jsonb_set(payload, '{grants}',
            payload->'grants' || $3::jsonb) WHERE tenant_id = $1 AND organisation_id = $2`,
        [tenantA, orgA, JSON.stringify([{ grantId: i.grant, code: 'fractional_advisory', status: 'active' }])]);
        await ownerPool.query(`INSERT INTO nofries.dashboard_advisor_assignments (tenant_id, organisation_id, assignment_id, subject_key, membership_id,
            status, schema_version, revision, payload) VALUES ($1, $2, $3, $4, $5, 'active', 1, 0, $6::jsonb)`,
        [tenantA, orgA, i.assignment, subject, i.membership, JSON.stringify({ schemaVersion: 1, assignmentId: i.assignment, tenantId: tenantA,
            organisationId: orgA, membershipId: i.membership, subjectKey: subject, status: 'active', validFrom: at, validUntil: '9999-12-31T00:00:00.000Z',
            modules: [], permissions: [], grantEvidenceId: i.operation, revision: 0, updatedAt: at })]);
    }
    function admissionPayload(i, at, subject = CONSULTANT) {
        return { schemaVersion: 1, decision: 'eligible', target: { tenantId: tenantA, organisationId: orgA },
            identityPolicyRef: { policyId: 'synthetic-policy', policyRevision: 0 }, approvedEffectSha256: 'a'.repeat(64),
            evidenceRefs: [{ kind: 'approval', id: i.assignment, sha256: 'b'.repeat(64) }],
            validFrom: at, validUntil: '9999-12-31T00:00:00.000Z', actorSubjectKey: subject, occurredAt: at };
    }
    const decisionSha = payload => crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    async function activate(client, i, mutate = value => value) {
        const at = (await client.query(NOW_SQL)).rows[0].at;
        const payload = admissionPayload(i, at);
        const activation = mutate({ schemaVersion: 1, assignmentId: i.assignment, subjectKey: CONSULTANT, bindingId: i.binding,
            membershipId: i.membership, grantId: i.grant, scope: { tenantId: tenantA, organisationId: orgA }, occurredAt: at,
            admission: { authorityId: i.authority, revision: 0, scope: { tenantId: tenantA, organisationId: orgA },
                decisionSha256: decisionSha(payload), payload } });
        const result = await client.query('UPDATE nofries.dashboard_consultant_assignments SET activation = $2::jsonb WHERE assignment_id = $1',
            [i.assignment, JSON.stringify(activation)]);
        return { result, activation, at };
    }
    async function admit(client, i, activation, sha = activation.admission.decisionSha256) {
        const payload = activation.admission.payload;
        await client.query(`INSERT INTO nofries.dashboard_admission_authorities (authority_id, tenant_id, organisation_id, head_revision, head_sha256, status, updated_at)
            VALUES ($1, $2, $3, 0, $4, 'eligible', $5)`, [i.authority, tenantA, orgA, sha, payload.occurredAt]);
        await client.query(`INSERT INTO nofries.dashboard_admission_decisions (authority_id, revision, tenant_id, organisation_id, decision_sha256,
            occurred_at, actor_subject_key, payload) VALUES ($1, 0, $2, $3, $4, $5, $6, $7::jsonb)`,
        [i.authority, tenantA, orgA, sha, payload.occurredAt, payload.actorSubjectKey, JSON.stringify(payload)]);
    }
    const consultantBound = { subject: CONSULTANT };

    beforeAll(async () => {
        const { Pool } = require('pg');
        controlPool = new Pool({ connectionString: testUrl, max: 2 });
        await controlPool.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`); databaseCreated = true;
        ownerPool = new Pool({ connectionString: urlFor(testUrl, { database: databaseName }), max: 4 });
        await applyMigrations({ pool: ownerPool });
        for (const login of [runtimeLogin, staffLogin]) {
            await controlPool.query(`CREATE ROLE ${quoteIdentifier(login)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD ${quoteLiteral(password)}`);
        }
        await controlPool.query(`GRANT nofries_runtime TO ${quoteIdentifier(runtimeLogin)}`);
        // The production shape: the runtime login, plus the capability as SET-only.
        await controlPool.query(`GRANT nofries_runtime TO ${quoteIdentifier(staffLogin)}`);
        await ownerPool.query(`GRANT nofries_consultant_assigner TO ${quoteIdentifier(staffLogin)} WITH SET TRUE, INHERIT FALSE`);
        runtimePool = new Pool({ connectionString: urlFor(testUrl, { database: databaseName, username: runtimeLogin, password }), max: 4, statement_timeout: 15000 });
        staffPool = new Pool({ connectionString: urlFor(testUrl, { database: databaseName, username: staffLogin, password }), max: 2, statement_timeout: 15000 });
        const at = new Date().toISOString();
        for (const [tenantId, organisationId] of [[tenantA, orgA], [tenantB, orgB]]) {
            await ownerPool.query('INSERT INTO nofries.dashboard_tenants (tenant_id,schema_version,revision,payload) VALUES ($1,1,0,$2::jsonb)',
                [tenantId, JSON.stringify({ schemaVersion: 1, tenantId, displayName: 'Synthetic tenant', recordStatus: 'active', revision: 0 })]);
            await ownerPool.query('INSERT INTO nofries.dashboard_organisations (tenant_id,organisation_id,schema_version,revision,payload) VALUES ($1,$2,1,0,$3::jsonb)',
                [tenantId, organisationId, JSON.stringify({ schemaVersion: 1, tenantId, organisationId, displayName: 'Synthetic organisation',
                    domains: [], recordStatus: 'active', revision: 0 })]);
            await ownerPool.query('INSERT INTO nofries.dashboard_membership_states (tenant_id,organisation_id,schema_version,revision,payload) VALUES ($1,$2,1,0,$3::jsonb)',
                [tenantId, organisationId, JSON.stringify({ schemaVersion: 1, tenantId, organisationId, revision: 0, updatedAt: at, invitations: [],
                    memberships: [{ membershipId: crypto.randomUUID(), subjectKey: OWNER, status: 'active', roles: ['admin'] }] })]);
            await ownerPool.query('INSERT INTO nofries.dashboard_entitlement_states (tenant_id,organisation_id,schema_version,revision,payload) VALUES ($1,$2,1,0,$3::jsonb)',
                [tenantId, organisationId, JSON.stringify({ schemaVersion: 1, tenantId, organisationId, revision: 0, grants: [] })]);
        }
        for (const [account, subject, n] of [[consultantAccount, CONSULTANT, 'c'], [otherAccount, OTHER_CONSULTANT, 'd']]) {
            await ownerPool.query(`INSERT INTO nofries.dashboard_starter_accounts (account_id,email_sha256,subject_key,account_type) VALUES ($1,$2,$3,'consultant')`,
                [account, n.repeat(64), subject]);
        }
    }, 60000);
    afterAll(async () => {
        await runtimePool?.end(); await staffPool?.end(); await ownerPool?.end();
        // No FORCE: every pool above has ended, so a leaked session fails loudly here instead of
        // being terminated while its client is still closing (an unhandled 57P01 in CI).
        if (databaseCreated) await controlPool.query(`DROP DATABASE ${quoteIdentifier(databaseName)}`);
        for (const login of [runtimeLogin, staffLogin]) await controlPool?.query(`DROP ROLE IF EXISTS ${quoteIdentifier(login)}`);
        await controlPool?.end();
    }, 60000);
    afterEach(async () => {
        // One live assignment per organisation: retire each test's rows as the owner.
        await ownerPool.query('ALTER TABLE nofries.dashboard_consultant_assignments DISABLE TRIGGER consultant_assignment_guard');
        await ownerPool.query("UPDATE nofries.dashboard_consultant_assignments SET revoked_at = greatest(created_at, date_trunc('milliseconds', clock_timestamp())), revoked_by = $1 WHERE revoked_at IS NULL", [STAFF]);
        await ownerPool.query('ALTER TABLE nofries.dashboard_consultant_assignments ENABLE TRIGGER consultant_assignment_guard');
    });

    test('roles: the runtime cannot create an assignment and the capability cannot write canonical state', async () => {
        const i = ids();
        const direct = await runtime({ subject: STAFF }, client => client.query(ASSIGN, assignValues(i)));
        expect(direct.error?.code).toBe('42501');
        const canonical = await staff({}, client => client.query("UPDATE nofries.dashboard_membership_states SET revision = revision WHERE tenant_id = $1", [tenantA]));
        expect(canonical.error?.code).toBe('42501');
        const baseline = await ownerPool.query(`SELECT rolcanlogin, rolinherit, rolbypassrls FROM pg_roles WHERE rolname = 'nofries_consultant_assigner'`);
        expect(baseline.rows[0]).toEqual({ rolcanlogin: false, rolinherit: false, rolbypassrls: false });
    });

    test('staff create only as themselves, inside the bound organisation, one live consultant per organisation', async () => {
        expect((await assign(ids(), { staffSubject: OTHER_CONSULTANT })).error?.code).toBe('42501');
        expect((await assign(ids(), { tenant: tenantA, organisation: orgB })).error).toBeTruthy();
        expect((await staff({ tenant: tenantB }, client => client.query(ASSIGN, assignValues(ids())))).error?.code).toBe('42501');
        expect((await assign(ids())).error).toBeUndefined();
        expect((await assign(ids(), { subject: OTHER_CONSULTANT, account: otherAccount })).error?.code).toBe('23505');
        const read = await staff({ tenant: tenantB }, client => client.query('SELECT count(*)::int AS n FROM nofries.dashboard_consultant_assignments'));
        expect(read.value.rows[0].n).toBe(0);
    });

    test('customers read only the consultant name for their own organisation', async () => {
        await assign(ids());
        const own = await runtime({ subject: OWNER }, client => client.query(
            'SELECT consultant_display_name FROM nofries.dashboard_consultant_assignments WHERE revoked_at IS NULL'));
        expect(own.value.rows).toEqual([{ consultant_display_name: 'Synthetic Consultant' }]);
        for (const column of ['reason_code', 'operation_id', 'staff_subject']) {
            const hidden = await runtime({ subject: OWNER }, client => client.query(`SELECT ${column} FROM nofries.dashboard_consultant_assignments`));
            expect(hidden.error?.code).toBe('42501');
        }
        const other = await runtime({ tenant: tenantB, subject: OWNER }, client => client.query('SELECT count(*)::int AS n FROM nofries.dashboard_consultant_assignments'));
        expect(other.value.rows[0].n).toBe(0);
    });

    test('only the assigned consultant activates, once, after the canonical advisor state exists', async () => {
        const i = ids(); await assign(i);
        const early = await runtime(consultantBound, client => activate(client, i));
        expect(early.error?.message).toMatch(/consultant_assignment_state_invalid/);
        await seedAdvisor(i);
        const stranger = await runtime({ subject: OTHER_CONSULTANT }, client => activate(client, i));
        expect(stranger.value?.result.rowCount ?? 0).toBe(0);
        const wrongBinding = await runtime(consultantBound, client => activate(client, i, value => ({ ...value, bindingId: crypto.randomUUID() })));
        expect(wrongBinding.error?.message).toMatch(/consultant_assignment_activation_invalid/);
        const extra = await runtime(consultantBound, client => activate(client, i, value => ({ ...value, note: 'free text' })));
        expect(extra.error?.message).toMatch(/consultant_assignment_activation_invalid/);
        const done = await runtime(consultantBound, client => activate(client, i));
        expect(done.value.result.rowCount).toBe(1);
        // The organisation-removal policy also reaches the row, so the guard refuses a second activation outright.
        const again = await runtime(consultantBound, client => activate(client, i));
        expect(again.error?.message).toMatch(/consultant_assignment_transition_invalid/);
    });

    test('admission needs a live activated assignment of the signed-in consultant with the recorded decision', async () => {
        const i = ids(); await assign(i); await seedAdvisor(i);
        const premature = await runtime(consultantBound, async client => {
            const at = (await client.query(NOW_SQL)).rows[0].at;
            const payload = admissionPayload(i, at);
            await admit(client, i, { admission: { payload, decisionSha256: decisionSha(payload) } });
        });
        expect(premature.error?.code).toBe('42501');
        const mismatched = await runtime(consultantBound, async client => {
            const { activation } = await activate(client, i); await admit(client, i, activation, 'c'.repeat(64));
        });
        expect(mismatched.error?.code).toBe('42501');
        const stranger = await runtime(consultantBound, async client => {
            const { activation } = await activate(client, i);
            await client.query("SELECT set_config('nofries.subject_key', $1, true)", [OTHER_CONSULTANT]);
            await admit(client, i, activation);
        });
        expect(stranger.error?.code).toBe('42501');
        const admitted = await runtime(consultantBound, async client => { const { activation } = await activate(client, i); await admit(client, i, activation); });
        expect(admitted.error).toBeUndefined();
    });

    test('revoke is recorded against the actor, is final, and stops activation and admission', async () => {
        const i = ids(); await assign(i); await seedAdvisor(i);
        const forged = await runtime({ subject: OWNER }, client => client.query(REVOKE, [i.assignment, STAFF]));
        expect(forged.error).toBeTruthy();
        const removed = await runtime({ subject: OWNER }, client => client.query(REVOKE, [i.assignment, OWNER]));
        expect(removed.value.rowCount).toBe(1);
        const twice = await staff({}, client => client.query(REVOKE, [i.assignment, STAFF]));
        expect(twice.value.rowCount).toBe(0);
        const late = await runtime(consultantBound, client => activate(client, i));
        expect(late.value.result.rowCount).toBe(0);
        const admission = await runtime(consultantBound, async client => {
            const at = (await client.query(NOW_SQL)).rows[0].at; const payload = admissionPayload(i, at);
            await admit(client, i, { admission: { payload, decisionSha256: decisionSha(payload) } });
        });
        expect(admission.error?.code).toBe('42501');
        const self = ids(); await assign(self);
        expect((await runtime(consultantBound, client => client.query(REVOKE, [self.assignment, CONSULTANT]))).value.rowCount).toBe(1);
        const fresh = ids(); await assign(fresh);
        expect((await staff({}, client => client.query(REVOKE, [fresh.assignment, STAFF]))).value.rowCount).toBe(1);
    });

    // #765 B: the /operator repository's own SQL, in its transaction shape: runtime
    // first (probe and locked read), then SET LOCAL ROLE to the assigner to write.
    test('the /operator repository statements assign and revoke through the SET-only capability', async () => {
        const repository = require('../../api/shared/dashboardAdmin/consultantAssignmentRepository');
        const ids = repository.assignmentIds(crypto.randomUUID()), operation = crypto.randomUUID();
        const asStaff = work => as(staffPool, { subject: STAFF }, work);
        const assigned = await asStaff(async client => {
            expect((await client.query(repository.CAPABILITY_SQL)).rows[0].available).toBe(true);
            expect((await client.query(repository.LIVE_SQL, [tenantA, orgA])).rows).toEqual([]);
            // Before the role switch the runtime cannot insert.
            await client.query('SAVEPOINT before');
            await expect(client.query(repository.INSERT_SQL, [ids.assignmentId, tenantA, orgA, consultantAccount, CONSULTANT, 'Synthetic Adviser', STAFF,
                'onboarding', operation, ids.authorityId, ids.bindingId, ids.membershipId, ids.invitationId, ids.grantId])).rejects.toMatchObject({ code: '42501' });
            await client.query('ROLLBACK TO SAVEPOINT before');
            await client.query('SET LOCAL ROLE nofries_consultant_assigner');
            return client.query(repository.INSERT_SQL, [ids.assignmentId, tenantA, orgA, consultantAccount, CONSULTANT, 'Synthetic Adviser', STAFF,
                'onboarding', operation, ids.authorityId, ids.bindingId, ids.membershipId, ids.invitationId, ids.grantId]);
        });
        expect(assigned.error).toBeUndefined();
        expect(assigned.value.rowCount).toBe(1);
        created.push(ids.assignmentId);
        const revoked = await asStaff(async client => {
            const live = (await client.query(repository.LIVE_SQL, [tenantA, orgA])).rows;
            expect(live.map(row => row.assignment_id)).toEqual([ids.assignmentId]);
            await client.query('SET LOCAL ROLE nofries_consultant_assigner');
            return client.query(repository.REVOKE_SQL, [ids.assignmentId, STAFF]);
        });
        expect(revoked.error).toBeUndefined();
        expect(revoked.value.rows).toEqual([{ assignment_id: ids.assignmentId }]);
        const after = await ownerPool.query('SELECT revoked_by FROM nofries.dashboard_consultant_assignments WHERE assignment_id = $1', [ids.assignmentId]);
        expect(after.rows[0].revoked_by).toBe(STAFF);
    });

    test('other columns are immutable and the wipe role deletes only its tenant', async () => {
        const backdated = await staff({}, client => client.query(ASSIGN.replace("date_trunc('milliseconds', transaction_timestamp()))",
            "date_trunc('milliseconds', transaction_timestamp()) - interval '1 day')"), assignValues(ids())));
        expect(backdated.error?.message).toMatch(/consultant_assignment_insert_invalid/);
        const i = ids(); await assign(i);
        const deleted = await staff({}, client => client.query('DELETE FROM nofries.dashboard_consultant_assignments WHERE assignment_id = $1', [i.assignment]));
        expect(deleted.error?.code).toBe('42501');
        const renamed = await staff({}, client => client.query("UPDATE nofries.dashboard_consultant_assignments SET consultant_display_name = 'Changed' WHERE assignment_id = $1", [i.assignment]));
        expect(renamed.error?.code).toBe('42501');
        const wipe = await ownerPool.connect();
        try {
            await wipe.query('BEGIN'); await wipe.query('SET LOCAL ROLE nofries_account_wipe');
            await wipe.query("SELECT set_config('nofries.wipe_tenant_id', $1, true)", [tenantB]);
            expect((await wipe.query('DELETE FROM nofries.dashboard_consultant_assignments')).rowCount).toBe(0);
            await wipe.query("SELECT set_config('nofries.wipe_tenant_id', $1, true)", [tenantA]);
            expect((await wipe.query('DELETE FROM nofries.dashboard_consultant_assignments')).rowCount).toBeGreaterThan(0);
            await wipe.query('ROLLBACK');
        } finally { wipe.release(); }
    });
});
};
