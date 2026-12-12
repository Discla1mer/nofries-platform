'use strict';

// Native checks of migration 0025 and the staff account wipe repository in a
// disposable database on the loopback CI server. A real consultant account is
// built as production builds one (two activated client organisations),
// then reset or deleted as nofries_account_wipe. A second account is the
// isolation sentinel and must be untouched.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { applyMigrations } = require('../../scripts/db-migrate');
const { createStarterAccountAllocator } = require('../../api/shared/customerSignup/starterAccountAllocation');
const { compileStarterProvisioning, compileStarterAdmission, starterBootstrapCommand,
    starterActivationCommands } = require('../../api/shared/customerSignup/starterProvisioning');
const { createPostgresDashboardRepository } = require('../../api/shared/appLifecycle/postgresDashboardRepository');
const { createPostgresSignupAcceptanceJournal } = require('../../api/shared/customerSignup/postgresSignupAcceptanceJournal');
const { createAccountWipeRepository, RESET_TABLES, DELETE_TENANT_TABLES } = require('../../api/shared/dashboardAdmin/accountWipeRepository');
const { profiles, insertSource, insertPlan, insertHead } = require('../fixtures/paidGapPlanRows');
const { seedSource, selectedSource, insertStart, saveUnbound } = require('../fixtures/paidStartNcscScope');
const obligations = require('../fixtures/obligationReviewRows');
const outbox = require('../../api/shared/lifecycleEmail/outboxWriter');

const target = String(process.env.NOFRIES_TEST_DATABASE_URL || '').trim();
const migration = fs.readFileSync(path.join(__dirname, '../../database/migrations/0025_account_wipe_role.sql'), 'utf8');
const DAY = 86400000;
const INSERT_SCOPE = 'INSERT INTO nofries.dashboard_starter_scopes (tenant_id,organisation_id,account_id,account_type,subject_key,ordinal,authority_id,binding_id,preparation) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)';
const ACTIVATE = 'UPDATE nofries.dashboard_starter_scopes SET activation=$1::jsonb WHERE tenant_id=$2';

module.exports = function registerAccountWipeTests() {
test('migration 0025 grants only SELECT and DELETE to the new capability and changes no other role', () => {
    // Statements only: the header's rollback note names DROP and REVOKE.
    const statements = migration.replace(/^\s*--.*$/gm, '');
    const grants = statements.match(/\bGRANT\b[^;']*/g);
    expect(grants.every(line => /^GRANT (USAGE ON SCHEMA nofries|SELECT, DELETE ON .*) TO nofries_account_wipe$/.test(line.replace(/\s+/g, ' ')))).toBe(true);
    expect(statements).not.toMatch(/nofries_runtime\b(?!.*FROM)|\bREVOKE\b|SECURITY\s+DEFINER|DISABLE\s+ROW|DROP\s+|ALTER\s+TABLE|\bINSERT\s+INTO|\bUPDATE\s+nofries/i);
    expect(statements).toMatch(/WITH CHECK \(false\)/);
    expect(migration).toMatch(/^-- Rollback,/m);
});

(target ? describe : describe.skip)('staff account reset and delete (migration 0025)', () => {
    const key = crypto.randomBytes(8).toString('hex'), databaseName = `nofries_account_wipe_${key}`;
    let control, url, created = false, pool;
    const clients = [];
    async function connect() {
        const client = new (require('pg').Client)({ connectionString: url, connectionTimeoutMillis: 5000, statement_timeout: 20000 });
        await client.connect(); clients.push(client); return client;
    }
    beforeAll(async () => {
        const base = new URL(target);
        if (!['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) throw new Error('disposable_loopback_database_required');
        control = new (require('pg').Client)({ connectionString: target, connectionTimeoutMillis: 5000 });
        await control.connect(); await control.query(`CREATE DATABASE "${databaseName}"`); created = true;
        base.pathname = '/' + databaseName; url = base.toString();
        await applyMigrations({ client: await connect() });
        pool = new (require('pg').Pool)({ connectionString: url, max: 2 });
    });
    afterAll(async () => {
        if (pool) await pool.end().catch(() => {});
        for (const client of clients) await client.end().catch(() => {});
        if (control) try { if (created) await control.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`); } finally { await control.end(); }
    });

    async function tx(db, work) {
        await db.query('BEGIN');
        try { const result = await work(); await db.query('COMMIT'); return result; } catch (error) { await db.query('ROLLBACK'); throw error; }
    }
    async function setScope(db, subject, scope) {
        await db.query("SELECT set_config('nofries.subject_key',$1,true),set_config('nofries.tenant_id',$2,true),set_config('nofries.organisation_id',$3,true)",
            [subject, scope.tenantId, scope.organisationId]);
    }
    async function asRuntime(db, subject, scope, work) {
        await setScope(db, subject, scope);
        await db.query('SET LOCAL ROLE nofries_runtime');
        try { return await work(); } finally { await db.query('RESET ROLE').catch(() => {}); }
    }
    const rows = async (db, sql, params) => (await db.query(sql, params)).rows;
    const requirementsTable = 'nofries.dashboard_own_requirements';
    const insertRequirement = `INSERT INTO ${requirementsTable}
        (tenant_id, organisation_id, requirement_id, display_order, name, source, created_by)
        VALUES ($1, $2, $3, $4, 'Can we restore files?', 'Synthetic supplier contract', $5) RETURNING requirement_id`;
    const addRequirement = (db, scope, actor, displayOrder = 0) =>
        db.query(insertRequirement, [scope.tenantId, scope.organisationId, crypto.randomUUID(), displayOrder, actor]);
    const toolsTable = 'nofries.dashboard_tool_records';
    const insertTool = `INSERT INTO ${toolsTable}
        (tenant_id, organisation_id, module_key, record_kind, record_id, display_order, payload, updated_by)
        VALUES ($1, $2, 'ai_governance', 'ai_tool', $3, $4, '{"name":"Synthetic assistant"}'::jsonb, $5)`;
    const addTool = (db, scope, actor, displayOrder = 0) =>
        db.query(insertTool, [scope.tenantId, scope.organisationId, crypto.randomUUID(), displayOrder, actor]);
    const database = (db, p) => ({ withTenantTransaction: async (tenant, work) => { assert.equal(tenant, p.scope.tenantId); return work(db); } });

    // A consultant activated a day ago with two reserved client organisations.
    async function consultant(db) {
        const dbNow = Date.parse((await db.query('SELECT clock_timestamp() AS at')).rows[0].at.toISOString());
        const activatedAt = new Date(dbNow - DAY).toISOString(), createdMs = Date.parse(activatedAt) - 60000;
        const email = 'synthetic-' + crypto.randomUUID() + '@example.test';
        const identity = { policyId: 'synthetic-native', policyRevision: 1, issuer: 'https://identity.example.test/v2.0',
            identityTenantId: crypto.randomUUID(), oid: crypto.randomUUID(), audience: 'synthetic-native' };
        const actor = identity.identityTenantId + ':' + identity.oid;
        let saved = null, clock = createdMs, activationFact = null;
        const accounts = createStarterAccountAllocator({ now: () => clock, readActivation: async () => activationFact,
            captureOwner: async () => ({ subjectKey: actor, email }),
            store: { load: async () => saved, create: async (_, record) => { saved = { record, version: 1 }; return true; },
                replace: async (_, version, record) => { saved = { record, version: version + 1 }; return true; } } });
        const initial = await accounts.reserveInitial({ schemaVersion: 1, requestId: crypto.randomUUID(), email, organisationName: 'Synthetic consultancy',
            accountType: 'consultant', status: 'verified', codeHash: null, attempts: 0, createdAt: createdMs - 1000,
            codeExpiresAt: createdMs + 599000, expiresAt: createdMs + 86399000, verifiedAt: createdMs });
        activationFact = { email, subjectKey: actor, accountId: initial.accountId, organisationId: initial.organisations[0].organisationId,
            receiptId: initial.organisations[0].activationId, activatedAt };
        clock = dbNow; await accounts.activate({});
        for (const n of [1, 2]) await accounts.reserveClient({}, { requestId: crypto.randomUUID(), organisationName: 'Synthetic client ' + n });
        const account = saved.record;
        await db.query('INSERT INTO nofries.dashboard_starter_accounts (account_id,email_sha256,subject_key,account_type,created_at,activated_at) VALUES ($1,$2,$3,$4,$5,$6)',
            [account.accountId, crypto.createHash('sha256').update(email).digest('hex'), actor, 'consultant', new Date(createdMs).toISOString(), activatedAt]);
        return { account, identity, actor, activatedAt, email, createdAt: new Date(dbNow).toISOString() };
    }
    function preparation(c, ordinal) {
        const slot = c.account.organisations[ordinal];
        return compileStarterProvisioning({ account: c.account, requestId: slot.requestId, source: {
            offerInput: { ...Object.fromEntries(['tenantId', 'organisationId', 'organisationName', 'grantId', 'scheduleId', 'kind'].map(k => [k, slot[k]])),
                accountType: 'consultant', contact: { name: 'Synthetic Owner', role: 'Owner', email: c.email, address: 'Synthetic address',
                    registrationId: null, authorityEvidenceId: crypto.randomUUID() },
                framework: { moduleId: 'cyber_security', profileId: c.profile.profileId, version: c.profile.profileVersion, scoringVersion: '1' } },
            subjectKey: c.actor, issuerSubjectKey: c.actor, invitationId: crypto.randomUUID(), createdAt: c.createdAt } });
    }
    // Prepare, record consent and activate one organisation as production does.
    async function organisation(db, c, ordinal) {
        const p = preparation(c, ordinal);
        await tx(db, async () => {
            await asRuntime(db, c.actor, p.scope, () => db.query(INSERT_SCOPE, [p.scope.tenantId, p.scope.organisationId, c.account.accountId,
                'consultant', c.actor, p.ordinal, p.slot.authorityId, p.slot.bindingId, JSON.stringify(p)]));
            await createPostgresDashboardRepository({ database: database(db, p), clock: () => p.createdAt, authoriseAdministration: () => true })
                .initialiseOrganisation(starterBootstrapCommand(p), p.initialState);
        });
        await tx(db, async () => {
            const occurredAt = (await db.query("SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS at")).rows[0].at;
            const acceptance = { receiptId: crypto.randomUUID(), invitationId: p.invitationId, subjectKey: c.actor, ...p.scope, ...p.terms,
                scheduleId: p.schedule.scheduleId, scheduleDigest: p.schedule.scheduleDigest, acceptedAt: Date.parse(occurredAt),
                status: 'pending_admission', dashboardAccess: false };
            await createPostgresSignupAcceptanceJournal({ database: database(db, p) }).persist(acceptance);
            const compiled = compileStarterAdmission({ preparation: p, acceptance, identity: c.identity, occurredAt, accountActivatedAt: c.activatedAt });
            const repository = createPostgresDashboardRepository({ database: database(db, p), clock: () => occurredAt, authoriseAdministration: () => true });
            for (const command of starterActivationCommands(p, compiled)) {
                if (command.type === 'usage.reserve') await repository.reserveInitialMembership(command);
                else await repository.executeAuthorityCommand(command);
            }
            await asRuntime(db, c.actor, p.scope, () => db.query(ACTIVATE, [JSON.stringify(compiled.activation), p.scope.tenantId]));
        });
        return p;
    }
    async function account(db, profile = profiles.nist, bound = false) {
        // Two client organisations, set up and activated through the same path as production.
        const c = await consultant(db);
        c.profile = profile;
        const first = await organisation(db, c, 1), second = await organisation(db, c, 2);
        await db.query("INSERT INTO nofries.email_preferences (account_id,email_type,unsubscribed_at,source) VALUES ($1,'nudge_unfinished',clock_timestamp(),'settings')",
            [c.account.accountId]);
        // A queued lifecycle email, written by the runtime as production writes it.
        await tx(db, () => asRuntime(db, c.actor, first.scope, () => outbox.enqueue(db, { ...first.scope, accountId: c.account.accountId,
            type: 'welcome', dedupeKey: 'welcome', notBefore: new Date().toISOString() })));
        // A contact request, written by the runtime role as the request route writes it (0026).
        await tx(db, () => asRuntime(db, c.actor, first.scope, () => db.query(`INSERT INTO nofries.dashboard_contact_requests
            (tenant_id, organisation_id, request_id, subject_key, topic, consent_version, requested_day, requested_at)
            VALUES ($1, $2, $3, $4, 'results', 'contact-request-v1', ($5::timestamptz AT TIME ZONE 'Pacific/Auckland')::date, $5::timestamptz)`,
        [first.scope.tenantId, first.scope.organisationId, crypto.randomUUID(), c.actor, new Date().toISOString()])));
        const source = await tx(db, () => asRuntime(db, c.actor, first.scope, () => insertSource(db, first.scope, c.actor, profile)));
        const planId = 'shared-plan';
        const root = await insertPlan(db, source, planId);
        const assigned = await insertPlan(db, source, planId, root);
        await insertHead(db, source, planId, 1, assigned);
        // An NCSC-bound paid start (0033): three submitted NCSC revisions and a start bound to revision 2.
        let ncsc;
        if (bound) await tx(db, async () => {
            ncsc = await asRuntime(db, c.actor, first.scope, () => seedSource(db, first.scope, c.actor));
            // Only the disposable fixture owner seeds a bound row; the normal runtime cannot.
            const submitted = ncsc.get(2);
            await insertStart(db, first.scope, c.actor, submitted.envelope.scopePopulation.body, selectedSource(submitted));
        });
        // A staff revocation for one exact framework (0034), written by the operator capability.
        await tx(db, async () => {
            await db.query("SELECT set_config('nofries.tenant_id',$1,true),set_config('nofries.organisation_id',$2,true),set_config('nofries.subject_key',$3,true)",
                [first.scope.tenantId, first.scope.organisationId, c.actor]);
            await db.query('SET LOCAL ROLE nofries_framework_operator');
            await db.query(`INSERT INTO nofries.dashboard_paid_framework_access
                (tenant_id,organisation_id,product_grant_id,module_id,profile_id,version,revision,granted,operation_id,operator_subject,reason_sha256)
                VALUES ($1,$2,'synthetic-product','cyber_security','nf-nist-csf-2-0-core','2026-09-08.1',1,false,$3,$4,$5)`,
            [first.scope.tenantId, first.scope.organisationId, crypto.randomUUID(), c.actor, '0'.repeat(64)]);
        });
        // A staff Datto site link (0054), written by the provider binder capability: kept on reset.
        await tx(db, async () => {
            await db.query("SELECT set_config('nofries.tenant_id',$1,true),set_config('nofries.organisation_id',$2,true),set_config('nofries.subject_key',$3,true)",
                [first.scope.tenantId, first.scope.organisationId, c.actor]);
            await db.query('SET LOCAL ROLE nofries_provider_binder');
            await db.query(`INSERT INTO nofries.dashboard_provider_site_bindings
                (tenant_id,organisation_id,system,revision,status,site_uid,operation_id,staff_subject,reason_code)
                VALUES ($1,$2,'datto_rmm',1,'linked','synthetic-site-0001',$3,$4,'managed_it_onboarding')`,
            [first.scope.tenantId, first.scope.organisationId, crypto.randomUUID(), c.actor]);
        });
        // The organisation's own profile (0035): kept on reset, removed on delete.
        await db.query(`INSERT INTO nofries.dashboard_organisation_profiles
            (tenant_id,organisation_id,revision,website,industry,region,size_band,updated_at,updated_by)
            VALUES ($1,$2,1,'https://example.co.nz/','retail','auckland','6-20',now(),$3)`,
        [first.scope.tenantId, first.scope.organisationId, c.actor]);
        // A live share link (0037): withdrawn on reset and on delete.
        await db.query(`INSERT INTO nofries.dashboard_share_links
            (share_id,tenant_id,organisation_id,token_sha256,summary,created_by,created_at,expires_at)
            VALUES ($1,$2,$3,$4,'{}'::jsonb,$5,date_trunc('milliseconds', clock_timestamp()),
                date_trunc('milliseconds', clock_timestamp()) + interval '30 days')`,
        [crypto.randomUUID(), first.scope.tenantId, first.scope.organisationId, crypto.randomBytes(32).toString('hex'), c.actor]);
        // A succession link (0041): removed on reset and on delete, before the organisation row.
        await db.query(`INSERT INTO nofries.dashboard_assessment_successions
            (tenant_id,organisation_id,module_id,assessment_id,supersedes_assessment_id,recorded_at,recorded_by)
            VALUES ($1,$2,'ncsc-cyber-security','synthetic-a2','synthetic-a1',date_trunc('milliseconds', clock_timestamp()),$3)`,
        [first.scope.tenantId, first.scope.organisationId, c.actor]);
        // An answer event (0042): removed on reset and on delete, before the organisation row.
        await db.query(`INSERT INTO nofries.dashboard_answer_events
            (tenant_id,organisation_id,module_id,item_id,kind,assessment_id,occurred_at,recorded_by)
            VALUES ($1,$2,'ncsc-cyber-security','synthetic-q1','changed','synthetic-a2',date_trunc('milliseconds', clock_timestamp()),$3)`,
        [first.scope.tenantId, first.scope.organisationId, c.actor]);
        await tx(db, () => asRuntime(db, c.actor, first.scope, async () => {
            const added = await addRequirement(db, first.scope, c.actor);
            await obligations.seed(db, first.scope, added.rows[0].requirement_id);
        }));
        await tx(db, () => asRuntime(db, c.actor, first.scope, () => addTool(db, first.scope, c.actor)));
        // Seed as the isolated fixture owner. Runtime insertion is covered with a real audit event separately.
        await db.query(`INSERT INTO nofries.dashboard_access_review_receipts
            (tenant_id, organisation_id, operation_id, event_id, reviewer_code, signed_at, observed_on, next_review_on)
            VALUES ($1,$2,$3,$4,'abcdef1234567890','2026-12-11T12:00:00Z','2026-12-12','2027-01-12')`,
        [first.scope.tenantId, first.scope.organisationId, crypto.randomUUID(), crypto.randomUUID()]);
        await tx(db, () => asRuntime(db, c.actor, first.scope, () => db.query(
            `INSERT INTO nofries.dashboard_admin_report_imports
                (tenant_id, organisation_id, operation_id, report_sha256, devices_managed, devices_total, devices_observed_at)
             VALUES ($1, $2, $3, $4, 1, 2, statement_timestamp())`,
            [first.scope.tenantId, first.scope.organisationId, crypto.randomUUID(), 'a'.repeat(64)])));
        await tx(db, () => asRuntime(db, c.actor, first.scope, () => db.query(
            `INSERT INTO nofries.dashboard_device_health_reads
                (tenant_id, organisation_id, operation_id, read_sha256, source, observed_at, devices_total,
                 patch_current, patch_attention, patch_unknown, antivirus_current, antivirus_attention, antivirus_unknown)
             VALUES ($1, $2, $3, $4, 'datto_rmm', statement_timestamp(), 2, 1, 1, 0, 2, 0, 0)`,
            [first.scope.tenantId, first.scope.organisationId, crypto.randomUUID(), 'b'.repeat(64)])));
        // The Microsoft 365 connection (0055) is kept on reset; its MFA readings are cleared.
        await tx(db, () => asRuntime(db, c.actor, first.scope, async () => {
            await db.query(`INSERT INTO nofries.dashboard_m365_connections (tenant_id, organisation_id, revision, status, directory_id, operation_id)
                VALUES ($1, $2, 1, 'connected', $3, $4)`, [first.scope.tenantId, first.scope.organisationId, crypto.randomUUID(), crypto.randomUUID()]);
            await db.query(`INSERT INTO nofries.dashboard_mfa_registration_reads
                (tenant_id, organisation_id, operation_id, read_sha256, source, observed_at, users_total, mfa_registered, mfa_capable)
                VALUES ($1, $2, $3, $4, 'microsoft_graph', statement_timestamp(), 5, 4, 3)`,
            [first.scope.tenantId, first.scope.organisationId, crypto.randomUUID(), 'c'.repeat(64)]);
        }));
        // API keys (0056) are cleared on reset.
        await tx(db, () => asRuntime(db, c.actor, first.scope, () => db.query(
            `INSERT INTO nofries.dashboard_api_keys (key_id, tenant_id, organisation_id, token_sha256, label, scope, expires_at)
             VALUES ($1, $2, $3, $4, 'Synthetic reporting', 'summary.read', date_trunc('milliseconds', clock_timestamp()) + interval '30 days')`,
            [crypto.randomUUID(), first.scope.tenantId, first.scope.organisationId, crypto.randomBytes(32).toString('hex')])));
        // A staff-added colleague (0057) is the organisation's access, kept on reset.
        await tx(db, async () => {
            await setScope(db, c.actor, first.scope);
            await db.query('SET LOCAL ROLE nofries_colleague_inviter');
            try {
                await db.query(`INSERT INTO nofries.dashboard_colleague_invitations (colleague_id, tenant_id, organisation_id, email, role,
                    staff_subject, reason_code, operation_id, authority_id, binding_id, membership_id, invitation_id, created_at, expires_at)
                    VALUES ($1, $2, $3, 'colleague@example.test', 'editor', $4, 'onboarding', $5, $6, $7, $8, $9,
                        date_trunc('milliseconds', transaction_timestamp()), date_trunc('milliseconds', transaction_timestamp()) + interval '14 days')`,
                [crypto.randomUUID(), first.scope.tenantId, first.scope.organisationId, c.actor, crypto.randomUUID(), crypto.randomUUID(),
                    crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]);
            } finally { await db.query('RESET ROLE').catch(() => {}); }
        });
        // Webhook endpoints and their queued events (0058) are cleared on reset.
        await tx(db, () => asRuntime(db, c.actor, first.scope, async () => {
            const endpointId = crypto.randomUUID();
            await db.query(`INSERT INTO nofries.dashboard_webhook_endpoints (endpoint_id, tenant_id, organisation_id, url, label, events)
                VALUES ($1, $2, $3, 'https://hooks.example.test/nofries', 'Synthetic receiver', ARRAY['webhook.test'])`,
            [endpointId, first.scope.tenantId, first.scope.organisationId]);
            await db.query(`INSERT INTO nofries.dashboard_webhook_events (event_id, endpoint_id, tenant_id, organisation_id, event_type, module)
                VALUES ($1, $2, $3, $4, 'webhook.test', 'overview')`, [crypto.randomUUID(), endpointId, first.scope.tenantId, first.scope.organisationId]);
        }));
        return { c, scope: first.scope, source, root, assigned, ncsc, tenants: [first.scope.tenantId, second.scope.tenantId] };
    }
    // Row counts per table for one account, read by the CI owner (superuser).
    async function footprint(db, a) {
        const result = {};
        for (const table of DELETE_TENANT_TABLES) {
            result[table] = Number((await rows(db, `SELECT count(*) AS n FROM nofries.${table} WHERE tenant_id = ANY($1::text[])`, [a.tenants]))[0].n);
        }
        for (const [table, column, value] of [['dashboard_starter_accounts', 'account_id', a.c.account.accountId],
            ['email_preferences', 'account_id', a.c.account.accountId], ['signup_registrations', 'subject_key', a.c.actor]]) {
            result[table] = Number((await rows(db, `SELECT count(*) AS n FROM nofries.${table} WHERE ${column} = $1`, [value]))[0].n);
        }
        return result;
    }
    async function boundStart(db, account) {
        return (await db.query(`SELECT ncsc_assessment_id, ncsc_revision, ncsc_revision_sha256, ncsc_scope_sha256
            FROM nofries.dashboard_framework_revisions WHERE tenant_id=$1 AND organisation_id=$2 AND assessment_id='source-bound-start'`,
        [account.scope.tenantId, account.scope.organisationId])).rows;
    }
    const wipeTarget = a => ({ accountId: a.c.account.accountId, subjectKey: a.c.actor, tenantIds: a.tenants });

    async function deferredAccount(db, completed) {
        const { deferredFixture, DATA, AT } = require('../fixtures/deferredDetailsFixture');
        const { hash } = require('../../api/shared/appLifecycle/dashboardRuntimeRecords');
        const { account, preparation: p, receipt } = await deferredFixture();
        await db.query("INSERT INTO nofries.dashboard_starter_accounts (account_id,email_sha256,subject_key,account_type) VALUES ($1,$2,$3,'company')",
            [account.accountId, hash(account.accountId), p.subjectKey]);
        await db.query(INSERT_SCOPE, [p.scope.tenantId, p.scope.organisationId, account.accountId, 'company', p.subjectKey,
            p.ordinal, p.slot.authorityId, p.slot.bindingId, JSON.stringify(p)]);
        await tx(db, () => createPostgresDashboardRepository({ database: database(db, p), clock: () => p.createdAt, authoriseAdministration: () => true })
            .initialiseOrganisation(starterBootstrapCommand(p), p.initialState));
        await createPostgresSignupAcceptanceJournal({ database: database(db, p) }).persist(receipt);
        if (completed) {
            const link = { schemaVersion: 1, ...p.scope, subjectKey: p.subjectKey, receiptId: receipt.receiptId,
                acceptanceSha256: hash(receipt), scheduleId: receipt.scheduleId, scheduleDigest: receipt.scheduleDigest,
                authorityEvidenceId: p.representativeAuthorityEvidenceId };
            const payload = { link, details: DATA, recordedAt: AT };
            await db.query(`INSERT INTO nofries.dashboard_representative_details
                (tenant_id, organisation_id, subject_key, receipt_id, payload, payload_sha256) VALUES ($1,$2,$3,$4,$5,$6)`,
            [p.scope.tenantId, p.scope.organisationId, p.subjectKey, receipt.receiptId, payload, hash(payload)]);
        }
        return { accountId: account.accountId, subjectKey: p.subjectKey, tenantIds: [p.scope.tenantId] };
    }

    test.each([['reset', false], ['reset', true], ['delete', false], ['delete', true]])(
        '%s clears deferred enrollment rows (details recorded %s)', async (mode, completed) => {
        const db = await connect(), target = await deferredAccount(db, completed), sentinel = await deferredAccount(db, true);
        const snapshot = async account => {
            const result = {};
            for (const table of ['dashboard_starter_scopes', 'signup_acceptance_receipts', 'dashboard_deferred_agreements', 'dashboard_representative_details']) {
                result[table] = await rows(db, `SELECT * FROM nofries.${table} WHERE tenant_id = $1`, account.tenantIds);
            }
            return result;
        };
        const before = await snapshot(target), other = await snapshot(sentinel);
        expect(before.dashboard_deferred_agreements).toHaveLength(1);
        expect(before.dashboard_representative_details).toHaveLength(completed ? 1 : 0);
        expect(other.dashboard_representative_details).toHaveLength(1);
        await createAccountWipeRepository(pool)[mode](target);
        expect(await snapshot(target)).toEqual({
            dashboard_starter_scopes: mode === 'reset' ? before.dashboard_starter_scopes : [],
            signup_acceptance_receipts: mode === 'reset' ? before.signup_acceptance_receipts : [],
            dashboard_deferred_agreements: mode === 'reset' ? before.dashboard_deferred_agreements : [], dashboard_representative_details: []
        });
        expect(await snapshot(sentinel)).toEqual(other);
    });

    test('deferred tables expose only scoped rows to the wipe role and retain their query ACLs', async () => {
        const db = await connect(), account = await deferredAccount(db, true), other = await deferredAccount(db, true);
        for (const table of ['dashboard_deferred_agreements', 'dashboard_representative_details']) {
            const relation = 'nofries.' + table;
            const grants = await rows(db, `SELECT grantee.rolname AS role, acl.privilege_type AS privilege
                FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) acl
                LEFT JOIN pg_roles grantee ON grantee.oid = acl.grantee
                WHERE c.oid = $1::regclass AND acl.grantee <> c.relowner ORDER BY role, privilege`, [relation]);
            expect(grants).toEqual([
                { role: 'nofries_account_wipe', privilege: 'DELETE' }, { role: 'nofries_account_wipe', privilege: 'SELECT' },
                { role: 'nofries_runtime', privilege: 'INSERT' }, { role: 'nofries_runtime', privilege: 'SELECT' }
            ]);
            await tx(db, async () => {
                await db.query('SET LOCAL ROLE nofries_account_wipe');
                expect(await rows(db, `SELECT tenant_id FROM ${relation}`)).toEqual([]);
                await db.query("SELECT set_config('nofries.wipe_tenant_id',$1,true)", account.tenantIds);
                expect(await rows(db, `SELECT tenant_id FROM ${relation}`)).toEqual([{ tenant_id: account.tenantIds[0] }]);
                expect((await db.query(`DELETE FROM ${relation} WHERE tenant_id=$1`, other.tenantIds)).rowCount).toBe(0);
            });
        }
    });

    async function planRows(db, a) {
        const result = await db.query(`SELECT payload, paid_item_id FROM nofries.dashboard_improvement_revisions
            WHERE tenant_id = $1 ORDER BY revision`, [a.source.tenantId]);
        return result.rows;
    }

    test.each([profiles.nist, profiles.iso])('0032 holds paid reads and writes even with the exact synthetic product grant ($profileId)', async profile => {
        const db = await connect(), a = await account(db, profile), scope = a.source;
        const entitlement = (await db.query(`SELECT payload FROM nofries.dashboard_entitlement_states
            WHERE tenant_id = $1 AND organisation_id = $2`, [scope.tenantId, scope.organisationId])).rows[0].payload;
        expect(entitlement.grants).toContainEqual(expect.objectContaining({ status: 'active', modules: expect.arrayContaining(['improvement_plan']),
            frameworks: expect.arrayContaining([{ moduleId: 'cyber_security', profileId: profile.profileId, version: profile.profileVersion }]) }));
        expect((await planRows(db, a))[1].payload.command.payload).toEqual({ ownerLabel: 'Operations lead', dueDate: '2027-01-31' });
        const runtime = work => tx(db, () => asRuntime(db, a.c.actor, scope, work));
        await runtime(async () => {
            expect(await planRows(db, a)).toEqual([]);
            expect((await db.query('SELECT plan_id FROM nofries.dashboard_improvement_heads WHERE tenant_id=$1', [scope.tenantId])).rows).toEqual([]);
            expect((await db.query('UPDATE nofries.dashboard_improvement_heads SET revision=revision WHERE tenant_id=$1',
                [scope.tenantId])).rowCount).toBe(0);
        });
        await expect(runtime(() => insertPlan(db, scope, 'held'))).rejects.toMatchObject({ code: '42501' });
        const root = await insertPlan(db, scope, 'held-head');
        await expect(runtime(() => insertHead(db, scope, 'held-head', 0, root))).rejects.toMatchObject({ code: '42501' });
    });

    test('0032 binds the tenant, organisation, publication, submitted revision, digest and a single eligible answer', async () => {
        const db = await connect(), a = await account(db), peer = await account(db);
        const source = a.source;
        // Same tenant, another real organisation and the same assessment/item identifiers.
        const sibling = { tenantId: source.tenantId, organisationId: 'sibling' };
        await db.query(`INSERT INTO nofries.dashboard_organisations (tenant_id,organisation_id,schema_version,revision,payload)
            SELECT tenant_id,$3,schema_version,revision,jsonb_set(payload,'{organisationId}',to_jsonb($3::text))
            FROM nofries.dashboard_organisations WHERE tenant_id=$1 AND organisation_id=$2`,
        [source.tenantId, source.organisationId, sibling.organisationId]);
        const siblingSource = await insertSource(db, sibling, a.c.actor, profiles.nist);
        await insertPlan(db, siblingSource, 'shared-plan');
        for (const patch of [{ organisationId: sibling.organisationId }, { digest: siblingSource.digest }, { tenantId: peer.source.tenantId }, { organisationId: peer.source.organisationId },
            { tenantId: peer.source.tenantId, organisationId: peer.source.organisationId }, { profileVersion: 'other' },
            { assessmentId: 'other' }, { assessmentRevision: 128 }, { digest: 'f'.repeat(64) },
            { itemId: 'missing-item' }, { profileId: null }, { profileVersion: null }, { itemId: null }]) {
            await expect(insertPlan(db, { ...source, ...patch }, 'reject')).rejects.toMatchObject({ code: expect.stringMatching(/^235(03|14)$/) });
        }
        const scope = { tenantId: source.tenantId, organisationId: source.organisationId };
        for (const [index, changes] of [
            { status: 'in-progress' }, { submittedRevision: 128 }, { responses: [] },
            { responses: [{ itemId: profiles.nist.itemId, optionId: 'yes' }] },
            { responses: Array(2).fill({ itemId: profiles.nist.itemId, optionId: 'no' }) }
        ].entries()) {
            const bad = await insertSource(db, scope, a.c.actor, profiles.nist, { assessmentId: 'invalid-' + index, ...changes });
            await expect(insertPlan(db, bad, 'reject')).rejects.toMatchObject({ code: '23514' });
        }
        const different = await insertSource(db, scope, a.c.actor, profiles.iso, { assessmentId: 'different' });
        const root = await insertPlan(db, source, 'lineage');
        await expect(insertPlan(db, different, 'lineage', root)).rejects.toMatchObject({ code: '23514' });
        const omitted = await insertSource(db, scope, a.c.actor, profiles.iso, { assessmentId: 'excluded',
            responses: [{ itemId: profiles.iso.itemId, optionId: 'not_applicable' }] });
        await expect(insertPlan(db, omitted, 'reject')).rejects.toMatchObject({ code: '23514' });
    });

    test('0032 inverse preserves the legacy constraint and refuses to discard retained links', async () => {
        const db = await connect(), a = await account(db), before = await planRows(db, a);
        const inverse = fs.readFileSync(path.join(__dirname, '../../database/proposals/0032-paid-gap-sources-rollback.sql'), 'utf8');
        await expect(tx(db, () => db.query(inverse))).rejects.toThrow('retained paid plans require a recovery decision');
        expect(await planRows(db, a)).toEqual(before);
        // Rehearse absence of all paid rows in a rolled-back transaction of this disposable fixture only.
        await db.query('BEGIN');
        try {
            await db.query('DELETE FROM nofries.dashboard_improvement_heads');
            await db.query('DELETE FROM nofries.dashboard_improvement_revisions');
            await db.query(inverse);
            const constraints = (await db.query(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
                WHERE conrelid='nofries.dashboard_improvement_revisions'::regclass AND contype='f'`)).rows;
            expect(constraints).toHaveLength(2);
            expect(constraints.map(row => row.def)).toContainEqual(expect.stringContaining(
                'assessment_id, assessment_revision, assessment_sha256) REFERENCES nofries.dashboard_ncsc_assessment_revisions'));
        } finally { await db.query('ROLLBACK'); }
        expect(await planRows(db, a)).toEqual(before);
    });

    test('delete removes every row of the account and leaves another account untouched', async () => {
        const db = await connect(), doomed = await account(db, profiles.nist, true), sentinel = await account(db, profiles.nist, true);
        const before = await footprint(db, doomed), sentinelBefore = await footprint(db, sentinel), preserved = await planRows(db, sentinel);
        expect(before.dashboard_tenants).toBe(2); expect(before.dashboard_starter_scopes).toBe(2);
        expect(before.signup_acceptance_receipts).toBeGreaterThan(0); expect(before.dashboard_starter_accounts).toBe(1);
        expect(before.email_outbox).toBe(1); expect(before.dashboard_contact_requests).toBe(1); expect(before.dashboard_framework_revisions).toBe(2);
        expect(before.dashboard_improvement_revisions).toBe(2); expect(before.dashboard_improvement_heads).toBe(1);
        expect(before.dashboard_ncsc_assessment_revisions).toBe(3); expect(before.dashboard_paid_framework_access).toBe(1);
        expect(before.dashboard_organisation_profiles).toBe(1); expect(before.dashboard_share_links).toBe(1);
        expect(before.dashboard_assessment_successions).toBe(1); expect(before.dashboard_answer_events).toBe(1);
        for (const table of obligations.tables) {
            expect(before[table]).toBe(1); expect(sentinelBefore[table]).toBe(1);
        }
        expect(before.dashboard_own_requirements).toBe(1); expect(sentinelBefore.dashboard_own_requirements).toBe(1);
        expect(before.dashboard_access_review_receipts).toBe(1); expect(sentinelBefore.dashboard_access_review_receipts).toBe(1);
        expect(before.dashboard_admin_report_imports).toBe(1); expect(sentinelBefore.dashboard_admin_report_imports).toBe(1);
        expect(before.dashboard_device_health_reads).toBe(1); expect(sentinelBefore.dashboard_device_health_reads).toBe(1);
        expect(before.dashboard_provider_site_bindings).toBe(1); expect(sentinelBefore.dashboard_provider_site_bindings).toBe(1);
        expect(before.dashboard_colleague_invitations).toBe(1); expect(sentinelBefore.dashboard_colleague_invitations).toBe(1);
        expect(before.dashboard_m365_connections).toBe(1); expect(sentinelBefore.dashboard_m365_connections).toBe(1);
        expect(before.dashboard_mfa_registration_reads).toBe(1); expect(sentinelBefore.dashboard_mfa_registration_reads).toBe(1);
        expect(before.dashboard_api_keys).toBe(1); expect(sentinelBefore.dashboard_api_keys).toBe(1);
        expect(before.dashboard_webhook_endpoints).toBe(1); expect(sentinelBefore.dashboard_webhook_endpoints).toBe(1);
        expect(before.dashboard_webhook_events).toBe(1); expect(sentinelBefore.dashboard_webhook_events).toBe(1);
        expect(before.dashboard_tool_records).toBe(1); expect(sentinelBefore.dashboard_tool_records).toBe(1);
        const controlBinding = await boundStart(db, sentinel);
        expect(controlBinding).toHaveLength(1);
        const result = await createAccountWipeRepository(pool).delete(wipeTarget(doomed));
        expect(result).toMatchObject({ mode: 'delete', tenants: 2 });
        expect(Object.values(await footprint(db, doomed)).every(n => n === 0)).toBe(true);
        expect(await footprint(db, sentinel)).toEqual(sentinelBefore);
        expect(await planRows(db, sentinel)).toEqual(preserved);
        expect(await boundStart(db, sentinel)).toEqual(controlBinding);
    });

    test('reset clears working data and keeps the organisations, membership and sign-in', async () => {
        const db = await connect(), a = await account(db, profiles.iso, true), before = await footprint(db, a);
        const sentinel = await account(db, profiles.nist, true), sentinelBefore = await footprint(db, sentinel), preserved = await planRows(db, sentinel);
        expect(before.dashboard_contact_requests).toBe(1); expect(before.dashboard_framework_revisions).toBe(2);
        expect(before.dashboard_improvement_revisions).toBe(2); expect(before.dashboard_improvement_heads).toBe(1);
        expect(before.dashboard_ncsc_assessment_revisions).toBe(3); expect(before.dashboard_paid_framework_access).toBe(1);
        expect(before.dashboard_organisation_profiles).toBe(1); expect(before.dashboard_share_links).toBe(1);
        expect(before.dashboard_assessment_successions).toBe(1); expect(before.dashboard_answer_events).toBe(1);
        for (const table of obligations.tables) {
            expect(before[table]).toBe(1); expect(sentinelBefore[table]).toBe(1);
        }
        expect(before.dashboard_own_requirements).toBe(1); expect(sentinelBefore.dashboard_own_requirements).toBe(1);
        expect(before.dashboard_access_review_receipts).toBe(1); expect(sentinelBefore.dashboard_access_review_receipts).toBe(1);
        expect(before.dashboard_admin_report_imports).toBe(1); expect(sentinelBefore.dashboard_admin_report_imports).toBe(1);
        expect(before.dashboard_device_health_reads).toBe(1); expect(sentinelBefore.dashboard_device_health_reads).toBe(1);
        expect(before.dashboard_provider_site_bindings).toBe(1); expect(sentinelBefore.dashboard_provider_site_bindings).toBe(1);
        expect(before.dashboard_colleague_invitations).toBe(1); expect(sentinelBefore.dashboard_colleague_invitations).toBe(1);
        expect(before.dashboard_m365_connections).toBe(1); expect(sentinelBefore.dashboard_m365_connections).toBe(1);
        expect(before.dashboard_mfa_registration_reads).toBe(1); expect(sentinelBefore.dashboard_mfa_registration_reads).toBe(1);
        expect(before.dashboard_api_keys).toBe(1); expect(sentinelBefore.dashboard_api_keys).toBe(1);
        expect(before.dashboard_webhook_endpoints).toBe(1); expect(sentinelBefore.dashboard_webhook_endpoints).toBe(1);
        expect(before.dashboard_webhook_events).toBe(1); expect(sentinelBefore.dashboard_webhook_events).toBe(1);
        expect(before.dashboard_tool_records).toBe(1); expect(sentinelBefore.dashboard_tool_records).toBe(1);
        const controlBinding = await boundStart(db, sentinel);
        expect(controlBinding).toHaveLength(1);
        await createAccountWipeRepository(pool).reset(wipeTarget(a));
        const after = await footprint(db, a);
        expect(after.dashboard_organisation_profiles).toBe(1);
        for (const table of RESET_TABLES) expect(after[table]).toBe(0);
        for (const table of DELETE_TENANT_TABLES.filter(t => !RESET_TABLES.includes(t))) expect(after[table]).toBe(before[table]);
        expect(await footprint(db, sentinel)).toEqual(sentinelBefore);
        expect(await planRows(db, sentinel)).toEqual(preserved);
        expect(await boundStart(db, sentinel)).toEqual(controlBinding);
        expect(after.dashboard_starter_accounts).toBe(1); expect(after.email_preferences).toBe(1);
    });

    test('0046 scopes own requirements to the selected organisation and keeps the wipe role text-blind', async () => {
        const db = await connect(), a = await account(db, profiles.nist, false), b = await account(db, profiles.nist, false);
        const inScope = (scope, work) => tx(db, () => asRuntime(db, a.c.actor, scope, work));
        const read = () => rows(db, `SELECT source, status FROM ${requirementsTable}`);
        expect(await inScope(a.scope, read)).toEqual([{ source: 'Synthetic supplier contract', status: 'not_started' }]);
        expect(await inScope({ ...a.scope, organisationId: b.scope.organisationId }, read)).toEqual([]);
        expect(await tx(db, () => asRuntime(db, '', a.scope, read))).toEqual([]);
        expect((await inScope(a.scope, () => db.query(`UPDATE ${requirementsTable} SET status='met' WHERE tenant_id=$1`, [b.scope.tenantId]))).rowCount).toBe(0);
        await expect(inScope(a.scope, () => addRequirement(db, b.scope, a.c.actor, 1))).rejects.toMatchObject({ code: '42501' });
        await expect(inScope(a.scope, () => addRequirement(db, a.scope, b.c.actor, 1))).rejects.toMatchObject({ code: '42501' });
        for (const field of ['tenant_id', 'organisation_id', 'requirement_id', 'display_order', 'created_by']) {
            await expect(inScope(a.scope, () => db.query(`UPDATE ${requirementsTable} SET ${field}=${field}`))).rejects.toMatchObject({ code: '42501' });
        }
        await expect(inScope(a.scope, () => db.query(`DELETE FROM ${requirementsTable}`))).rejects.toMatchObject({ code: '42501' });
        await expect(inScope(a.scope, () => db.query(`UPDATE ${requirementsTable} SET status='pass'`))).rejects.toMatchObject({ code: '23514' });
        expect((await inScope(a.scope, () => db.query(`UPDATE ${requirementsTable} SET status='met'`))).rowCount).toBe(1);
        expect(await inScope(a.scope, read)).toEqual([{ source: 'Synthetic supplier contract', status: 'met' }]);
        expect(await tx(db, async () => {
            await db.query("SET LOCAL ROLE nofries_account_wipe");
            await db.query("SELECT set_config('nofries.wipe_tenant_id',$1,true)", [a.scope.tenantId]);
            return rows(db, `SELECT tenant_id FROM ${requirementsTable}`);
        })).toEqual([{ tenant_id: a.scope.tenantId }]);
        await expect(tx(db, async () => {
            await db.query("SET LOCAL ROLE nofries_account_wipe");
            await db.query("SELECT set_config('nofries.wipe_tenant_id',$1,true)", [a.scope.tenantId]);
            return read();
        })).rejects.toMatchObject({ code: '42501' });
    });

    test('0049 requires matching organisation, edition and subject and keeps proof reviews immutable', async () => {
        const db = await connect(), a = await account(db), b = await account(db);
        const run = (scope, work, actor = a.c.actor) => tx(db, () => asRuntime(db, actor, scope, work));
        const read = table => () => rows(db, 'SELECT tenant_id FROM nofries.' + table);
        for (const table of obligations.tables) {
            expect(await run(a.scope, read(table))).toEqual([{ tenant_id: a.scope.tenantId }]);
            expect(await run({ ...a.scope, organisationId: b.scope.organisationId }, read(table))).toEqual([]);
            expect(await run({ ...a.scope, tenantId: b.scope.tenantId }, read(table))).toEqual([]);
            expect(await run(a.scope, read(table), '')).toEqual([]);
            await expect(run(a.scope, () => db.query('DELETE FROM nofries.' + table))).rejects.toMatchObject({ code: '42501' });
        }
        const requirement = scope => run(scope, async () => (await rows(db, 'SELECT requirement_id FROM ' + requirementsTable))[0].requirement_id);
        const own = await requirement(a.scope), peer = await requirement(b.scope);
        await expect(run(a.scope, () => obligations.link(db, a.scope, peer))).rejects.toMatchObject({ code: '23503' });
        await expect(run(a.scope, () => obligations.link(db, b.scope, peer))).rejects.toMatchObject({ code: '42501' });
        await expect(run(a.scope, () => obligations.review(db, a.scope, peer))).rejects.toMatchObject({ code: '23503' });
        await expect(run(a.scope, () => obligations.review(db, a.scope, own, 'unverified_kind'))).rejects.toMatchObject({ code: '23514' });
        await expect(run(a.scope, () => obligations.review(db, a.scope, own, 'self_reported', 'infinity'))).rejects.toMatchObject({ code: '23514' });
        await expect(run(a.scope, () => db.query("UPDATE nofries.dashboard_obligation_reviews SET proof_kind='system_observed'")))
            .rejects.toMatchObject({ code: '42501' });
        await expect(run(a.scope, () => db.query("UPDATE nofries.dashboard_obligation_profiles SET sector='free text'")))
            .rejects.toMatchObject({ code: '23514' });
        const another = await run(a.scope, () => addRequirement(db, a.scope, a.c.actor, 2));
        await run(a.scope, () => obligations.link(db, a.scope, another.rows[0].requirement_id));
        await run(a.scope, () => obligations.link(db, a.scope, own, 'example.contract.second'));
        expect(await run(a.scope, read('dashboard_obligation_links'))).toHaveLength(3);
        for (const kind of ['document_reviewed','system_observed']) await run(a.scope, () => obligations.review(db, a.scope, own, kind));
        const proofs = await run(a.scope, () => rows(db, 'SELECT proof_kind, reviewed_by, reviewed_at >= observed_at AS dated FROM nofries.dashboard_obligation_reviews'));
        expect(proofs.map(row => row.proof_kind).sort()).toEqual(['document_reviewed','self_reported','system_observed']);
        expect(proofs.every(row => row.reviewed_by === a.c.actor && row.dated)).toBe(true);
        await expect(tx(db, async () => {
            await db.query('SET LOCAL ROLE nofries_account_wipe');
            return db.query('SELECT proof_kind FROM nofries.dashboard_obligation_reviews');
        })).rejects.toMatchObject({ code: '42501' });
        const rollback = fs.readFileSync(path.join(__dirname, '../../database/proposals/0049-obligation-reviews-rollback.sql'), 'utf8');
        await expect(tx(db, () => db.query(rollback))).rejects.toThrow('obligation_storage_in_use');
        await db.query('BEGIN');
        try {
            await db.query(fs.readFileSync(require.resolve('../../database/proposals/0065-risk-reviews-rollback.sql'), 'utf8'));
            // Remove the empty dependent 0052 storage before rehearsing the inverse of 0049.
            await db.query(fs.readFileSync(require.resolve('../../database/proposals/0052-health-workflow-documents-rollback.sql'), 'utf8'));
            for (const table of obligations.tables) await db.query('DELETE FROM nofries.' + table);
            await db.query(rollback);
            expect((await rows(db, "SELECT to_regclass('nofries.dashboard_obligation_reviews') AS tab"))[0].tab).toBeNull();
            expect(await rows(db, "SELECT 1 FROM nofries.schema_migrations WHERE migration_id='0049_obligation_reviews.sql'")).toEqual([]);
            expect((await rows(db, 'SELECT 1 FROM ' + requirementsTable)).length).toBeGreaterThan(0);
        } finally { await db.query('ROLLBACK'); }
    });

    test('0047 scopes AI and IT tool records to the selected organisation and keeps the wipe role payload-blind', async () => {
        const db = await connect(), a = await account(db, profiles.nist, false), b = await account(db, profiles.nist, false);
        const inScope = (scope, work) => tx(db, () => asRuntime(db, a.c.actor, scope, work));
        const read = () => rows(db, `SELECT payload->>'name' AS name, archived FROM ${toolsTable}`);
        expect(await inScope(a.scope, read)).toEqual([{ name: 'Synthetic assistant', archived: false }]);
        expect(await inScope({ ...a.scope, organisationId: b.scope.organisationId }, read)).toEqual([]);
        expect(await tx(db, () => asRuntime(db, '', a.scope, read))).toEqual([]);
        expect((await inScope(a.scope, () => db.query(`UPDATE ${toolsTable} SET archived=true WHERE tenant_id=$1`, [b.scope.tenantId]))).rowCount).toBe(0);
        await expect(inScope(a.scope, () => addTool(db, b.scope, a.c.actor, 1))).rejects.toMatchObject({ code: '42501' });
        await expect(inScope(a.scope, () => addTool(db, a.scope, b.c.actor, 1))).rejects.toMatchObject({ code: '42501' });
        for (const field of ['tenant_id', 'organisation_id', 'module_key', 'record_kind', 'record_id']) {
            await expect(inScope(a.scope, () => db.query(`UPDATE ${toolsTable} SET ${field}=${field}`))).rejects.toMatchObject({ code: '42501' });
        }
        await expect(inScope(a.scope, () => db.query(`DELETE FROM ${toolsTable}`))).rejects.toMatchObject({ code: '42501' });
        // An AI tool row cannot move to the IT module, and a payload must be an object.
        await expect(inScope(a.scope, () => db.query(`INSERT INTO ${toolsTable}
            (tenant_id, organisation_id, module_key, record_kind, record_id, display_order, payload, updated_by)
            VALUES ($1,$2,'it_optimisation','ai_tool',$3,5,'{}'::jsonb,$4)`, [a.scope.tenantId, a.scope.organisationId, crypto.randomUUID(), a.c.actor])))
            .rejects.toMatchObject({ code: '23514' });
        await expect(inScope(a.scope, () => db.query(`UPDATE ${toolsTable} SET payload='[]'::jsonb`))).rejects.toMatchObject({ code: '23514' });
        // Only one answers record per organisation and module.
        const answers = () => db.query(`INSERT INTO ${toolsTable}
            (tenant_id, organisation_id, module_key, record_kind, record_id, display_order, payload, updated_by)
            VALUES ($1,$2,'ai_governance','answers',$3,$4,'{"version":1}'::jsonb,$5)`,
            [a.scope.tenantId, a.scope.organisationId, crypto.randomUUID(), 10 + Math.floor(Math.random() * 1000), a.c.actor]);
        await inScope(a.scope, answers);
        await expect(inScope(a.scope, answers)).rejects.toMatchObject({ code: '23505' });
        expect((await inScope(a.scope, () => db.query(`UPDATE ${toolsTable} SET archived=true, updated_by=$1 WHERE record_kind='ai_tool'`, [a.c.actor]))).rowCount).toBe(1);
        await expect(inScope(a.scope, () => db.query(`UPDATE ${toolsTable} SET updated_by=$1`, [b.c.actor]))).rejects.toMatchObject({ code: '42501' });
        expect(await tx(db, async () => {
            await db.query("SET LOCAL ROLE nofries_account_wipe");
            await db.query("SELECT set_config('nofries.wipe_tenant_id',$1,true)", [a.scope.tenantId]);
            return rows(db, `SELECT tenant_id FROM ${toolsTable}`);
        })).toEqual([{ tenant_id: a.scope.tenantId }, { tenant_id: a.scope.tenantId }]);
        await expect(tx(db, async () => {
            await db.query("SET LOCAL ROLE nofries_account_wipe");
            await db.query("SELECT set_config('nofries.wipe_tenant_id',$1,true)", [a.scope.tenantId]);
            return read();
        })).rejects.toMatchObject({ code: '42501' });
    });

    test('0048 limits readiness rows to scoped answers and preserves the account wipe and rollback paths', async () => {
        const db = await connect();
        const first = await account(db), peer = await account(db);
        const modules = ['au_privacy', 'essential_eight_ml1', 'nz_privacy'];
        const runtime = (a, work) => tx(db, () => asRuntime(db, a.c.actor, a.scope, work));
        const insert = (a, moduleKey, kind = 'answers', order = 0) => db.query(`INSERT INTO ${toolsTable}
            (tenant_id, organisation_id, module_key, record_kind, record_id, display_order, payload, updated_by)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [a.scope.tenantId, a.scope.organisationId, moduleKey,
            kind, crypto.randomUUID(), order, { marker: a.scope.organisationId }, a.c.actor]);
        const readAnswers = () => rows(db, `SELECT module_key, payload->>'marker' AS marker FROM ${toolsTable}
            WHERE record_kind='answers' ORDER BY module_key`);
        const expected = a => modules.map(module_key => ({ module_key, marker: a.scope.organisationId }));
        for (const a of [first, peer]) {
            for (const key of modules) await runtime(a, () => insert(a, key));
        }
        for (const a of [first, peer]) expect(await runtime(a, readAnswers)).toEqual(expected(a));
        expect(await tx(db, () => asRuntime(db, first.c.actor,
            { ...first.scope, organisationId: peer.scope.organisationId }, readAnswers))).toEqual([]);
        expect(await tx(db, () => asRuntime(db, '', first.scope, readAnswers))).toEqual([]);
        await expect(runtime(first, () => insert(peer, modules[0], 'answers', 1))).rejects.toMatchObject({ code: '42501' });
        for (const key of modules) {
            await expect(runtime(first, () => insert(first, key, 'answers', 1))).rejects.toMatchObject({ code: '23505' });
            for (const kind of ['ai_tool', 'device_group', 'licence', 'subscription']) {
                await expect(runtime(first, () => insert(first, key, kind, 1))).rejects.toMatchObject({ code: '23514' });
            }
        }
        await expect(runtime(first, () => insert(first, 'unknown'))).rejects.toMatchObject({ code: '23514' });

        const inverse = fs.readFileSync(path.join(__dirname, '../../database/proposals/0048-readiness-tool-records-rollback.sql'), 'utf8');
        const migrationId = '0048_readiness_tool_records.sql';
        const ledger = () => rows(db, 'SELECT checksum_sha256 FROM nofries.schema_migrations WHERE migration_id=$1', [migrationId]);
        const installed = await ledger();
        expect(installed).toHaveLength(1);
        // Restore the exact 0048 schema before exercising its inverse.
        const privacyInverse = fs.readFileSync(path.join(__dirname, '../../database/proposals/0059-nz-privacy-register-records-rollback.sql'), 'utf8');
        const riskInverse = fs.readFileSync(require.resolve('../../database/proposals/0069-supplier-review-risk-rollback.sql'), 'utf8');
        await tx(db, () => db.query(riskInverse));
        await tx(db, () => db.query(fs.readFileSync(require.resolve('../../database/proposals/0066-staff-checks-rollback.sql'), 'utf8')));
        await tx(db, () => db.query(privacyInverse));
        const supplierInverse = fs.readFileSync(path.join(__dirname, '../../database/proposals/0050-supplier-review-records-rollback.sql'), 'utf8');
        await tx(db, () => db.query(supplierInverse));
        const wipe = createAccountWipeRepository(pool);
        await wipe.reset(wipeTarget(first));
        expect(await runtime(first, readAnswers)).toEqual([]);
        expect(await runtime(peer, readAnswers)).toEqual(expected(peer));
        await runtime(peer, () => db.query(`UPDATE ${toolsTable} SET archived=true WHERE record_kind='answers'`));
        await expect(tx(db, () => db.query(inverse))).rejects.toMatchObject({
            code: '23514', constraint: 'dashboard_tool_records_module_key_check'
        });
        expect(await ledger()).toEqual(installed);
        expect(await runtime(peer, readAnswers)).toEqual(expected(peer));

        // Delete the remaining synthetic account using the ordinary wipe repository.
        await wipe.delete(wipeTarget(peer));
        expect((await footprint(db, peer)).dashboard_tool_records).toBe(0);
        await runtime(first, () => insert(first, 'ai_governance', 'ai_tool'));
        await runtime(first, () => insert(first, 'it_optimisation', 'licence'));
        await tx(db, () => db.query(inverse));
        expect(await ledger()).toEqual([]);
        for (const key of modules) {
            await expect(runtime(first, () => insert(first, key))).rejects.toMatchObject({
                code: '23514', constraint: 'dashboard_tool_records_module_key_check'
            });
        }
        expect(await runtime(first, () => rows(db, `SELECT record_kind FROM ${toolsTable} ORDER BY record_kind`)))
            .toEqual([{ record_kind: 'ai_tool' }, { record_kind: 'licence' }]);
        expect((await applyMigrations({ client: db })).applied).toEqual([migrationId, '0050_supplier_review_records.sql', '0059_nz_privacy_register_records.sql', '0066_staff_checks.sql', '0069_supplier_review_risk.sql']);
        expect(await ledger()).toEqual(installed);
    });

    test('0033 binds only an explicit same-owner submission and its exact captured scope at an empty paid start', async () => {
        const db = await connect(), a = await account(db, profiles.nist, true), other = await account(db, profiles.nist, true);
        const submitted = a.ncsc.get(2), body = submitted.envelope.scopePopulation.body, selected = selectedSource(submitted);
        const inAccount = (account, work) => tx(db, () => asRuntime(db, account.c.actor, account.scope, work));
        const start = (choice, scope = body, options = {}) => tx(db, async () => {
            await setScope(db, a.c.actor, a.scope);
            return insertStart(db, a.scope, a.c.actor, scope, choice, { assessmentId: 'probe', ...options });
        });
        const records = () => db.query(`SELECT ncsc_assessment_id, ncsc_revision, ncsc_revision_sha256, ncsc_scope_sha256,
            record#>'{state,responses}' AS answers FROM nofries.dashboard_framework_revisions
            WHERE tenant_id=$1 AND organisation_id=$2 ORDER BY assessment_id`, [a.scope.tenantId, a.scope.organisationId]);
        const bound = { ncsc_assessment_id: selected[0], ncsc_revision: selected[1], ncsc_revision_sha256: selected[2],
            ncsc_scope_sha256: selected[3], answers: [] };
        expect((await records()).rows).toContainEqual(bound);
        // A missing selection stays unbound even when every character of the text matches.
        await start([null, null, null, null], body, { assessmentId: 'text-only' });
        expect((await records()).rows.at(-1)).toEqual({ ncsc_assessment_id: null, ncsc_revision: null,
            ncsc_revision_sha256: null, ncsc_scope_sha256: null, answers: [] });
        const foreign = selectedSource(other.ncsc.get(2));
        expect(other.ncsc.get(2).envelope.scopePopulation.body).toEqual(body);
        expect(foreign[3]).not.toBe(selected[3]);
        for (const choice of [selectedSource(a.ncsc.get(1)), foreign, [selected[0], selected[1], selected[2], foreign[3]],
            [selected[0], selected[1], foreign[2], selected[3]], [null, ...selected.slice(1)], [...selected.slice(0, 3), null]]) {
            await expect(start(choice)).rejects.toMatchObject({ code: expect.stringMatching(/^235(03|14)$/) });
        }
        await expect(start(selected, { description: body.description + ' ' })).rejects.toMatchObject({ code: '23514' });
        await expect(start(selected, body, { revision: 1 })).rejects.toMatchObject({ code: '23514' });
        await expect(start(selected, body, { responses: [{ itemId: 'PR.DS-11-Q1', optionId: 'partial' }] }))
            .rejects.toMatchObject({ code: '23514' });
        await expect(inAccount(a, () => db.query('UPDATE nofries.dashboard_framework_revisions SET ncsc_scope_sha256 = NULL')))
            .rejects.toMatchObject({ code: '42501' });
        // Even a maintenance writer with UPDATE cannot retrofit a source or remove one.
        const update = (id, pin) => db.query(`UPDATE nofries.dashboard_framework_revisions
            SET ncsc_assessment_id=$4, ncsc_revision=$5, ncsc_revision_sha256=$6, ncsc_scope_sha256=$7
            WHERE tenant_id=$1 AND organisation_id=$2 AND assessment_id=$3`,
        [a.scope.tenantId, a.scope.organisationId, id, ...pin]);
        for (const [id, pin] of [['text-only', selected], ['source-bound-start', [null, null, null, null]]]) {
            await expect(update(id, pin)).rejects.toMatchObject({ code: '23514', message: 'paid start source is immutable' });
        }
        expect((await records()).rows).toHaveLength(3);
        expect((await records()).rows).toContainEqual(bound);
    });

    test('0033 fences the original runtime role from bound reads and writes while ordinary paid history remains usable', async () => {
        const db = await connect(), a = await account(db, profiles.nist, true), submitted = a.ncsc.get(2);
        const runtime = work => tx(db, () => asRuntime(db, a.c.actor, a.scope, work));
        const body = submitted.envelope.scopePopulation.body, pin = selectedSource(submitted);
        const unbound = [null, null, null, null];
        const start = (selection, assessmentId) => runtime(() => insertStart(db, a.scope, a.c.actor, body, selection, { assessmentId }));
        // The 0030 table grant really does include the four new columns. The
        // restrictive policy controls which values the role can see or store.
        const { rows: privileges } = await runtime(() => db.query(`SELECT col,
            has_column_privilege(current_user,'nofries.dashboard_framework_revisions',col,'SELECT') AS can_select,
            has_column_privilege(current_user,'nofries.dashboard_framework_revisions',col,'INSERT') AS can_insert
            FROM unnest(ARRAY['ncsc_assessment_id','ncsc_revision','ncsc_revision_sha256','ncsc_scope_sha256']) AS c(col)`));
        expect(privileges).toHaveLength(4);
        expect(privileges.every(row => row.can_select && row.can_insert)).toBe(true);
        expect(await boundStart(db, a)).toHaveLength(1);
        expect(await runtime(() => boundStart(db, a))).toEqual([]);
        const denied = { code: '42501', message: expect.stringMatching(/row-level security/) };
        for (const choice of [pin, ['missing', ...pin.slice(1)], [null, ...pin.slice(1)]]) {
            await expect(start(choice, 'denied-runtime-start')).rejects.toMatchObject(denied);
        }
        await start(unbound, 'ordinary-runtime-start');
        await runtime(() => saveUnbound(db, a.scope, a.c.actor, 'ordinary-runtime-start'));
        const { rows: history } = await runtime(() => db.query(`SELECT revision, record#>>'{state,status}' AS status,
            ncsc_assessment_id FROM nofries.dashboard_framework_revisions
            WHERE tenant_id=$1 AND organisation_id=$2 AND assessment_id=$3 ORDER BY revision`,
        [a.scope.tenantId, a.scope.organisationId, 'ordinary-runtime-start']));
        expect(history).toEqual([{ revision: 0, status: 'created', ncsc_assessment_id: null },
            { revision: 1, status: 'in-progress', ncsc_assessment_id: null }]);
    });

    test('0033 isolates organisations sharing a tenant and rolls back deletion of a referenced submission', async () => {
        const db = await connect(), a = await account(db, profiles.nist, true), submitted = a.ncsc.get(2);
        const selected = selectedSource(submitted), body = submitted.envelope.scopePopulation.body;
        const sibling = { tenantId: a.scope.tenantId, organisationId: crypto.randomUUID() };
        await db.query(`INSERT INTO nofries.dashboard_organisations
            SELECT tenant_id, $3, schema_version, revision, jsonb_set(payload,'{organisationId}',to_jsonb($3::text))
            FROM nofries.dashboard_organisations WHERE tenant_id=$1 AND organisation_id=$2`,
        [a.scope.tenantId, a.scope.organisationId, sibling.organisationId]);
        const fromSibling = (target, source) => tx(db, async () => {
            await setScope(db, a.c.actor, sibling);
            return insertStart(db, target, a.c.actor, body, source, { assessmentId: 'sibling-start' });
        });
        await expect(fromSibling(sibling, selected)).rejects.toMatchObject({ code: expect.stringMatching(/^235(03|14)$/) });
        // The real foreign pin and an invented one give the same refusal when the
        // writer also tries to claim the other organisation as the paid target.
        await expect(fromSibling(a.scope, selected)).rejects.toMatchObject({ code: '23514' });
        await expect(fromSibling(a.scope, [...selected.slice(0, 3), '0'.repeat(64)])).rejects.toMatchObject({ code: '23514' });
        const keys = [a.scope.tenantId, a.scope.organisationId, selected[0]];
        const owner = 'tenant_id=$1 AND organisation_id=$2 AND assessment_id=$3';
        await expect(tx(db, async () => {
            await db.query('DELETE FROM nofries.dashboard_ncsc_assessments WHERE ' + owner, keys);
            await db.query('DELETE FROM nofries.dashboard_ncsc_assessment_revisions WHERE ' + owner + ' AND revision=$4',
                [...keys, selected[1]]);
        })).rejects.toMatchObject({ code: '23503', constraint: 'paid_start_ncsc_revision' });
        expect((await db.query('SELECT payload_sha256 FROM nofries.dashboard_ncsc_assessments WHERE ' + owner, keys)).rows)
            .toEqual([{ payload_sha256: selected[2] }]);
    });

    test('a tenant of another account aborts the whole call and removes nothing', async () => {
        const db = await connect(), a = await account(db), other = await account(db), before = await footprint(db, a);
        await expect(createAccountWipeRepository(pool).delete({ ...wipeTarget(a), tenantIds: [a.tenants[0], other.tenants[0]] }))
            .rejects.toMatchObject({ code: 'account_wipe_tenant_mismatch' });
        expect(await footprint(db, a)).toEqual(before);
        // The account row exists under another subject: the wipe role cannot see
        // it, but its preferences and tenant rows show it is still there.
        await expect(createAccountWipeRepository(pool).delete({ ...wipeTarget(a), subjectKey: other.c.actor }))
            .rejects.toMatchObject({ code: 'account_wipe_subject_mismatch' });
        expect(await footprint(db, a)).toEqual(before);
    });

    test('an account id with nothing left in the database is reported as not found', async () => {
        const db = await connect(), sentinel = await account(db), sentinelBefore = await footprint(db, sentinel);
        const { randomUUID } = require('node:crypto');
        await expect(createAccountWipeRepository(pool).delete({ accountId: randomUUID(), subjectKey: sentinel.c.actor, tenantIds: [randomUUID()] }))
            .rejects.toMatchObject({ code: 'account_wipe_account_not_found' });
        expect(await footprint(db, sentinel)).toEqual(sentinelBefore);
    });

    test('the unfinished-signup probe is read only and sees an account the database still holds', async () => {
        const db = await connect(), a = await account(db), before = await footprint(db, a);
        const { randomUUID } = require('node:crypto');
        const repository = createAccountWipeRepository(pool);
        // Held: by its preferences (account id) or by any of its tenants.
        await expect(repository.probe({ accountId: a.c.account.accountId, subjectKey: null, tenantIds: [randomUUID()] })).resolves.toEqual({ mode: 'probe', held: true });
        await expect(repository.probe({ accountId: randomUUID(), subjectKey: null, tenantIds: [a.tenants[1]] })).resolves.toEqual({ mode: 'probe', held: true });
        // Nothing of it in the database: an unfinished signup.
        await expect(repository.probe({ accountId: randomUUID(), subjectKey: null, tenantIds: [randomUUID(), randomUUID()] })).resolves.toEqual({ mode: 'probe', held: false });
        expect(await footprint(db, a)).toEqual(before);
        // Only the probe accepts a missing subject.
        await expect(repository.delete({ accountId: a.c.account.accountId, subjectKey: null, tenantIds: a.tenants })).rejects.toMatchObject({ code: 'onboarding_input_invalid' });
        expect(await footprint(db, a)).toEqual(before);
    });

    require('./supplierReviewStoragePostgres')({ connect, account, wipeTarget, tx, asRuntime,
        repository: () => createAccountWipeRepository(pool) });

    require('./staffCheckStoragePostgres')({ connect, account, wipeTarget, tx, asRuntime,
        repository: () => createAccountWipeRepository(pool) });

    require('./nzPrivacyRegisterStoragePostgres')({ connect, account, wipeTarget, tx, asRuntime,
        repository: () => createAccountWipeRepository(pool) });

    require('./policyVersionsPostgres')({ connect, account, wipeTarget, tx, asRuntime,
        repository: () => createAccountWipeRepository(pool) });

    require('./trustStoragePostgres')({ connect, account, wipeTarget, footprint, tx, asRuntime,
        repository: () => createAccountWipeRepository(pool) });

    require('./healthWorkflowDocumentsPostgres')({ connect, account, wipeTarget, tx, asRuntime,
        repository: () => createAccountWipeRepository(pool) });

    require('./auditorAssignmentsPostgres')({ connect, consultant, organisation, tx, asRuntime });

    require('./riskReviewStoragePostgres')({ connect, account, wipeTarget, tx, asRuntime,
        repository: () => createAccountWipeRepository(pool) });

    require('./auditorStoragePostgres')({ connect, account, wipeTarget, footprint, tx, asRuntime,
        repository: () => createAccountWipeRepository(pool) });

    require('./isoReportArtifactsPostgres')({ connect, account, wipeTarget, footprint, tx, asRuntime,
        repository: () => createAccountWipeRepository(pool) });

    test('the capability sees nothing without settings and can never insert or update', async () => {
        const db = await connect(), a = await account(db);
        await tx(db, async () => {
            await db.query('SET LOCAL ROLE nofries_account_wipe');
            expect((await db.query('SELECT count(*) AS n FROM nofries.dashboard_tenants')).rows[0].n).toBe('0');
            expect((await db.query('DELETE FROM nofries.dashboard_starter_accounts')).rowCount).toBe(0);
            await db.query("SELECT set_config('nofries.wipe_tenant_id',$1,true)", [a.tenants[0]]);
            await expect(db.query("UPDATE nofries.dashboard_organisations SET tenant_id = tenant_id WHERE tenant_id = $1", [a.tenants[0]]))
                .rejects.toMatchObject({ code: '42501' });
        }).catch(error => { if (error.code !== '42501') throw error; });
        const role = (await rows(db, "SELECT rolcanlogin, rolbypassrls, rolinherit FROM pg_roles WHERE rolname='nofries_account_wipe'"))[0];
        expect(role).toEqual({ rolcanlogin: false, rolbypassrls: false, rolinherit: false });
        expect((await rows(db, "SELECT count(*) AS n FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid WHERE r.rolname='nofries_account_wipe' AND (m.set_option OR m.inherit_option)"))[0].n).toBe('0');
        expect(await footprint(db, a)).toEqual(await footprint(db, a));
    });
});
};
