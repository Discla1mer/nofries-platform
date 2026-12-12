'use strict';

// Registered by the existing real-PostgreSQL gate. All setup is synthetic.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { applyMigrations } = require('../../scripts/db-migrate');
const { createPostgresDatabase, PostgresDatabaseError } = require('../../api/shared/database/postgres');
const { createPostgresDashboardRepository } = require('../../api/shared/appLifecycle/postgresDashboardRepository');
const { applyMembershipCommand } = require('../../api/shared/appLifecycle/membershipDomain');
const { hashNcscRecord } = require('../../api/shared/assessmentLifecycle/ncscAssessmentSubmission');
const ncscStore = require('../../api/shared/assessmentLifecycle/postgresNcscAssessmentStore');
const { trackPoolClientEnds } = require('../helpers/postgresPoolLifecycle');
const { acceptedProfile } = require('../../api/shared/assessmentLifecycle/ncscAssessmentSubmission');
const acceptedProfileQuestion = index => [...acceptedProfile.questions].sort((a, b) => a.id < b.id ? -1 : 1)[index].id;
const { ncscFixture, createClock, createContext, createNcscAdapters, initialiseNcsc,
    allResponses, createCommand, saveCommand, submitCommand, NOW, SUBJECT, clone } = require('../fixtures/ncscAssessmentFixture');

const DATA_TABLES = ['dashboard_tenants', 'dashboard_organisations', 'dashboard_membership_states',
    'dashboard_entitlement_states', 'dashboard_feature_flags', 'dashboard_advisor_assignments',
    'dashboard_usage', 'dashboard_operation_receipts'];
const NCSC_TABLES = ['dashboard_ncsc_assessment_revisions', 'dashboard_ncsc_assessments', 'dashboard_ncsc_assessment_receipts'];
const TABLES = [...DATA_TABLES, ...NCSC_TABLES];
const capture = promise => promise.then(value => ({ ok: true, value }), error => ({ ok: false, error }));

module.exports = function registerNcscAssessmentPostgresTests() {
    const testUrl = String(process.env.NOFRIES_TEST_DATABASE_URL || '').trim();
    const describeDatabase = testUrl ? describe : describe.skip;
    describeDatabase('Accepted NCSC lifecycle in real PostgreSQL', () => {
        const runKey = crypto.randomBytes(8).toString('hex'), role = `ncsc_test_${runKey}`;
        const password = `synthetic-ncsc-only-${runKey}`, applicationName = `ncsc-runtime-${runKey}`;
        const recoveryName = `ncsc_restore_${runKey}`, createdTenants = [];
        const clock = createClock();
        let ownerPool, runtimePool, database, repository, adapters, sequence = 0, roleCreated = false;
        let recoveryCreated = false, recoveryOwner, recoveryRuntime, closeRecoveryOwner, closeRecoveryRuntime;
        const makeRepository = (db = database, configured = adapters) => createPostgresDashboardRepository({
            database: db, clock: clock.now, authoriseAdministration: () => true,
            ncsc: { audit: configured.audit, resolveSubmissionQuota: configured.resolveSubmissionQuota } });

        async function seed(options = {}) {
            const example = ncscFixture({ tenantId: `ncsc-${runKey}-${++sequence}`, now: clock.now(), ...options });
            createdTenants.push(example.scope.tenantId);
            const initial = await initialiseNcsc(repository, example, `bootstrap-${sequence}`);
            return { ...example, context: await createContext(example.scope, clock), vector: initial.resultRevisions };
        }
        async function ready(example, assessmentId = 'assessment-a', responses = allResponses()) {
            const created = await repository.executeNcscAssessment(example.context, createCommand(assessmentId));
            const saved = await repository.executeNcscAssessment(example.context, saveCommand(assessmentId, 0, 'save-a', responses));
            return { created, saved };
        }
        async function usageOf(scope, pool = ownerPool) {
            return (await pool.query('SELECT payload FROM nofries.dashboard_usage WHERE tenant_id=$1 AND organisation_id=$2 AND grant_id=$3',
                [scope.tenantId, scope.organisationId, 'synthetic-product'])).rows[0].payload;
        }
        async function assessmentRows(scope, pool = ownerPool) {
            return (await exportTenant(pool, scope.tenantId));
        }
        async function rawTransaction(scope, work, pool = runtimePool) {
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                if (scope) await client.query("SELECT set_config('nofries.tenant_id', $1, true)", [scope.tenantId]);
                return await work(client);
            } finally { await client.query('ROLLBACK'); client.release(); }
        }
        async function holdingTenant(scope, work) {
            return rawTransaction(scope, async client => {
                await client.query('SELECT tenant_id FROM nofries.dashboard_tenants WHERE tenant_id=$1 FOR UPDATE', [scope.tenantId]);
                return work(client);
            });
        }
        async function waitForBlockedTenantQuery() {
            const deadline = Date.now() + 5000;
            do {
                const result = await ownerPool.query("SELECT count(*)::integer AS count FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock' AND query LIKE '%dashboard_tenants%'", [applicationName]);
                if (result.rows[0].count > 0) return;
                await new Promise(resolve => setTimeout(resolve, 10));
            } while (Date.now() < deadline);
            throw new Error('Synthetic NCSC writer did not reach its tenant lock.');
        }
        async function updatePayload(client, table, scope, payload) {
            expect(DATA_TABLES).toContain(table);
            await client.query(`UPDATE nofries.${table} SET revision=$3,payload=$4::jsonb WHERE tenant_id=$1 AND organisation_id=$2`,
                [scope.tenantId, scope.organisationId, payload.revision, JSON.stringify(payload)]);
        }
        async function changeAuthority(example, type, payload) {
            const current = await repository.readAuthoritySnapshot(example.scope, { authenticated: true, subjectKey: SUBJECT });
            return repository.executeAuthorityCommand({ ...example.scope, type, operationId: `authority-${++sequence}`,
                actorSubjectKey: SUBJECT, expectedRevisions: current.revisions, payload });
        }
        function interceptQuery(intercept) {
            return { withTenantTransaction: (tenantId, work) => database.withTenantTransaction(tenantId, tx => work({
                query: async (sql, params) => intercept(sql, params, () => tx.query(sql, params))
            })) };
        }

        beforeAll(async () => {
            const { Pool } = require('pg');
            ownerPool = new Pool({ connectionString: testUrl, max: 3, application_name: `ncsc-owner-${runKey}` });
            await applyMigrations({ pool: ownerPool });
            await ownerPool.query(`CREATE ROLE ${quoteIdentifier(role)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD ${quoteLiteral(password)}`);
            roleCreated = true;
            await ownerPool.query(`GRANT nofries_runtime TO ${quoteIdentifier(role)}`);
            runtimePool = new Pool({ connectionString: databaseUrl(testUrl, { username: role, password }),
                max: 6, application_name: applicationName, statement_timeout: 15000 });
            database = createPostgresDatabase({ pool: runtimePool });
        });
        beforeEach(() => { clock.set(NOW); adapters = createNcscAdapters(clock); repository = makeRepository(); });
        afterAll(async () => {
            if (closeRecoveryRuntime) await closeRecoveryRuntime();
            if (closeRecoveryOwner) await closeRecoveryOwner();
            if (runtimePool) await runtimePool.end();
            if (ownerPool) {
                try {
                    if (recoveryCreated) await ownerPool.query(`DROP DATABASE ${quoteIdentifier(recoveryName)}`);
                    await ownerPool.query('DELETE FROM nofries.dashboard_answer_events WHERE tenant_id=ANY($1::text[])', [createdTenants]);
                    await ownerPool.query('DELETE FROM nofries.dashboard_applicability_reviews WHERE tenant_id=ANY($1::text[])', [createdTenants]);
                    await ownerPool.query('DELETE FROM nofries.dashboard_assessment_successions WHERE tenant_id=ANY($1::text[])', [createdTenants]);
                    for (const table of [...TABLES].reverse()) {
                        await ownerPool.query(`DELETE FROM nofries.${table} WHERE tenant_id=ANY($1::text[])`, [createdTenants]);
                    }
                    if (roleCreated) await ownerPool.query(`DROP ROLE ${quoteIdentifier(role)}`);
                } finally { await ownerPool.end(); }
            }
        });

        test('installs an identical-checksum additive migration with forced RLS, scoped foreign keys and restricted runtime grants', async () => {
            expect((await applyMigrations({ pool: ownerPool })).applied).toEqual([]);
            const checksum = crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname, '../../database/migrations/0004_ncsc_assessments.sql'))).digest('hex');
            expect((await ownerPool.query("SELECT checksum_sha256 FROM nofries.schema_migrations WHERE migration_id='0004_ncsc_assessments.sql'")).rows)
                .toEqual([{ checksum_sha256: checksum }]);
            const relations = (await ownerPool.query("SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity,pg_get_userbyid(c.relowner) AS owner FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='nofries' AND c.relname=ANY($1::text[])", [NCSC_TABLES])).rows;
            expect(relations).toHaveLength(3);
            for (const row of relations) {
                expect(row).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true }); expect(row.owner).not.toBe(role);
            }
            expect((await runtimePool.query('SELECT rolsuper,rolbypassrls,rolcreaterole FROM pg_roles WHERE rolname=current_user')).rows)
                .toEqual([{ rolsuper: false, rolbypassrls: false, rolcreaterole: false }]);
            const keys = (await ownerPool.query("SELECT pg_get_constraintdef(k.oid) AS definition FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid WHERE c.relname=ANY($1::text[]) AND k.contype='f'", [NCSC_TABLES])).rows;
            expect(keys).toHaveLength(4);
            keys.forEach(row => expect(row.definition).toMatch(/^FOREIGN KEY \(tenant_id, organisation_id/));
            for (const table of NCSC_TABLES) {
                const privileges = (await ownerPool.query("SELECT has_table_privilege('nofries_runtime',$1,'SELECT') AS read,has_table_privilege('nofries_runtime',$1,'INSERT') AS insert,has_table_privilege('nofries_runtime',$1,'UPDATE') AS update,has_table_privilege('nofries_runtime',$1,'DELETE') AS delete,has_table_privilege('nofries_runtime',$1,'TRUNCATE') AS truncate", [`nofries.${table}`])).rows[0];
                expect(privileges).toEqual({ read: true, insert: true, update: table === 'dashboard_ncsc_assessments', delete: false, truncate: false });
            }
        });

        test('identical organisation, assessment and idempotency IDs remain isolated by tenant and unscoped RLS returns no records', async () => {
            const first = await seed(), second = await seed();
            const a = await repository.executeNcscAssessment(first.context, createCommand('assessment-a', 'shared-key', 'Synthetic population A'));
            const b = await repository.executeNcscAssessment(second.context, createCommand('assessment-a', 'shared-key', 'Synthetic population B'));
            expect(a.assessment.scopePopulation.description).toBe('Synthetic population A');
            expect(b.assessment.scopePopulation.description).toBe('Synthetic population B');
            expect((await repository.readNcscAssessment(first.context, { assessmentId: 'assessment-a' })).assessment).toEqual(a.assessment);
            for (const table of NCSC_TABLES) {
                expect(await rawTransaction(null, async client => (await client.query(`SELECT * FROM nofries.${table}`)).rows)).toEqual([]);
                const rows = await rawTransaction(first.scope, async client => (await client.query(`SELECT tenant_id FROM nofries.${table}`)).rows);
                expect(rows.length).toBeGreaterThan(0); rows.forEach(row => expect(row.tenant_id).toBe(first.scope.tenantId));
            }
            await expect(rawTransaction(first.scope, client => client.query('INSERT INTO nofries.dashboard_ncsc_assessments SELECT * FROM nofries.dashboard_ncsc_assessments WHERE tenant_id=$1', [second.scope.tenantId])))
                .resolves.toMatchObject({ rowCount: 0 });
            await expect(rawTransaction(first.scope, client => client.query('INSERT INTO nofries.dashboard_ncsc_assessments (tenant_id,organisation_id,assessment_id,schema_version,revision,payload_sha256) VALUES ($1,$2,$3,1,0,$4)',
                [second.scope.tenantId, second.scope.organisationId, 'cross-scope-probe', 'a'.repeat(64)])))
                .rejects.toMatchObject({ code: '42501' });
        });

        test('questionnaire controls persist exact progress through client, handler, service and PostgreSQL across remount and safe retries', async () => {
            const { createNcscQuestionnaireMetadata } = require('../../api/shared/ncscQuestionnaireMetadata');
            const { createClient } = require('../../api/shared/protectedAssets/ncscAssessmentClient');
            const questionnaire = require('../../api/shared/protectedAssets/ncscQuestionnaire');
            const { createNcscAssessmentService } = require('../../api/shared/ncscAssessmentService');
            const { createNcscAssessmentHandlers } = require('../../api/shared/ncscAssessmentHandlers');
            const { createDom } = require('../fixtures/dashboardDom');
            const metadata = createNcscQuestionnaireMetadata(), prefix = '/api/dashboard/ncsc/assessments';
            const first = await seed(), second = await seed(), denied = await seed({ role: 'viewer' });
            let idSequence = 0;
            const createId = () => `00000000-0000-4000-8000-${String(++idSequence).padStart(12, '0')}`;
            const spin = () => new Promise(resolve => setImmediate(resolve));
            async function until(predicate) {
                const deadline = Date.now() + 10000;
                while (!predicate() && Date.now() < deadline) await spin();
                expect(Boolean(predicate())).toBe(true);
            }
            function composed(example, options = {}) {
                // Each composition creates a fresh repository instance over the
                // restricted runtime pool. No browser-side scope is accepted.
                const current = makeRepository(), calls = [];
                const service = createNcscAssessmentService({ repository: current,
                    requestContext: { resolve: async () => createContext(example.scope, clock) } });
                const handlers = createNcscAssessmentHandlers({ service, guardMutation: async () => true });
                let loseSave = options.loseSave === true;
                const client = createClient({ metadata, fetch: async (url, init) => {
                    const parsed = new URL(url, 'https://synthetic.invalid');
                    const relative = decodeURIComponent(parsed.pathname.slice(prefix.length).replace(/^\//, ''));
                    const body = init.body === undefined ? undefined : JSON.parse(init.body);
                    if (body) calls.push({ assessmentId: relative ? relative.split('/')[0] : body.assessmentId,
                        action: relative ? relative.split('/')[1] : 'create', idempotencyKey: body.idempotencyKey,
                        expectedRevision: body.expectedRevision, payload: body.payload });
                    const result = await handlers.handleRequest({ method: init.method, query: Object.fromEntries(parsed.searchParams),
                        ...(body === undefined ? {} : { body }) }, relative);
                    if (loseSave && relative.endsWith('/save') && result.status === 200) {
                        loseSave = false; throw new Error('Synthetic response lost after real SQL commit');
                    }
                    return new Response(JSON.stringify(result.body), { status: result.status, headers: result.headers });
                } });
                return { client, calls };
            }
            function uiFor(transport) {
                const dom = createDom(), original = dom.document.createElement;
                dom.document.createElement = tag => {
                    const element = original(tag);
                    Object.defineProperty(element, 'id', { get: () => element.getAttribute('id') || '', set: value => element.setAttribute('id', value) });
                    element.removeChild = child => { element.children = element.children.filter(item => item !== child); child.parentElement = null; return child; };
                    if (tag === 'dialog') { element.showModal = () => { element.open = true; }; element.close = () => { element.open = false; }; }
                    return element;
                };
                dom.root = dom.document.createElement('div');
                dom.controller = questionnaire.mount(dom.root, { metadata, client: transport.client, presentationMode: 'editable',
                    generation: {}, window: dom.window, createId });
                return dom;
            }
            const button = (ui, label) => ui.root.querySelectorAll('button').find(item => item.textContent === label);
            const id = (ui, key) => ui.root.querySelectorAll('[id]').find(item => item.id === key);
            const emit = (element, name) => { for (const fn of element.events[name] || []) fn({ target: element, currentTarget: element, preventDefault() {} }); };
            const enter = (element, value) => { element.value = value; emit(element, 'input'); };
            function answer(ui, index, option, text) {
                require('../fixtures/questionNavigation').goToQuestion(ui.root, metadata.questions, index);
                const question = metadata.questions[index], radio = id(ui, `ncsc-answer-${question.id}-${option}`);
                radio.checked = true; emit(radio, 'change');
                if (text !== undefined) enter(id(ui, `ncsc-rationale-${question.id}`), text);
            }
            async function resume(transport) {
                const ui = uiFor(transport);
                await until(() => ui.root.querySelector('.ncsc-assessment-list')?.querySelectorAll('button').length > 0);
                ui.root.querySelector('.ncsc-assessment-list').querySelectorAll('button')[0].click();
                await until(() => id(ui, 'ncsc-question-text')); return ui;
            }

            const transport = composed(first, { loseSave: true }); let ui = uiFor(transport);
            await until(() => button(ui, 'Start an assessment')); button(ui, 'Change scope').click();
            const declaration = '  Synthetic cloud and office services.\nMāori \uD83D\uDE80  ';
            enter(id(ui, 'ncsc-scope'), declaration); button(ui, 'Create assessment').click();
            await until(() => button(ui, 'Save progress'));
            const assessmentId = transport.calls[0].assessmentId, rationale = '  Synthetic pending N/A claim.\n界 \uD83D\uDE80  ';
            answer(ui, 0, 'not_applicable', rationale); button(ui, 'Save progress').click();
            await until(() => button(ui, 'Try the save again'));
            expect((await repository.readNcscAssessment(first.context, { assessmentId })).assessment.revision).toBe(1);
            expect(await ui.controller.requestLeave()).toBe(false);
            button(ui, 'Try the save again').click();
            await until(() => ui.root.textContent.includes('The operation is confirmed and the current saved version has been checked.'));
            expect(transport.calls[2]).toEqual(transport.calls[1]);
            expect((await usageOf(first.scope)).counters.assessment_runs).toBe(0);
            ui.controller.destroy();

            const restarted = composed(first); ui = await resume(restarted);
            expect(id(ui, 'ncsc-answer-' + metadata.questions[1].id + '-yes')).toBeDefined();
            button(ui, 'Previous question').click();
            expect(id(ui, `ncsc-rationale-${metadata.questions[0].id}`).value).toBe(rationale);
            expect(ui.root.textContent).toContain(declaration);
            button(ui, 'Clear answer').click(); button(ui, 'Save progress').click();
            await until(() => ui.root.textContent.includes('Your progress is saved. Last saved '));
            expect((await restarted.client.read(assessmentId)).assessment).toMatchObject({ revision: 2, responses: [] });
            metadata.questions.forEach((_question, index) => answer(ui, index, index === 0 ? 'not_applicable' : 'unknown', index === 0 ? rationale : undefined));
            expect(ui.root.textContent).not.toContain('Your progress is saved.');
            button(ui, 'Save progress').click(); await until(() => ui.root.textContent.includes('Your progress is saved. Last saved '));
            expect((await restarted.client.read(assessmentId)).assessment.revision).toBe(3);
            ui.controller.destroy(); const finalTransport = composed(first); ui = await resume(finalTransport);
            button(ui, 'Review and submit').click(); button(ui, 'Save and submit assessment').click();
            button(ui, 'Submit').click();
            await until(() => ui.root.querySelector('.ncsc-sealed'));
            const sealed = (await finalTransport.client.read(assessmentId)).assessment;
            expect(sealed).toMatchObject({ status: 'submitted', revision: 4, scopePopulation: { description: declaration },
                submission: { revision: 4, evaluation: { countsCompletion: { claimedNotApplicableAtoms: 1, approvedNotApplicableAtoms: 0 } } } });
            expect((await finalTransport.client.submit(finalTransport.calls.at(-1))).assessment).toEqual(sealed);
            expect((await usageOf(first.scope)).counters.assessment_runs).toBe(1);
            const retained = await assessmentRows(first.scope);
            expect(retained.dashboard_ncsc_assessment_revisions).toHaveLength(5);
            expect(retained.dashboard_ncsc_assessment_receipts).toHaveLength(5);
            ui.controller.destroy(); ui = await resume(composed(first));
            expect(button(ui, 'Save progress')).toBeUndefined(); expect(ui.root.querySelectorAll('input').every(input => input.disabled)).toBe(true);
            ui.controller.destroy();

            const other = composed(second);
            await expect(other.client.read(assessmentId)).rejects.toMatchObject({ code: 'ncsc_not_found' });
            await expect(other.client.save(saveCommand(assessmentId, 0, 'foreign-save'))).rejects.toMatchObject({ code: 'ncsc_not_found' });
            await other.client.create(createCommand(assessmentId, 'create-other', 'Different tenant population'));
            expect((await other.client.read(assessmentId)).assessment.scopePopulation.description).toBe('Different tenant population');
            expect((await finalTransport.client.read(assessmentId)).assessment).toEqual(sealed);
            await expect(composed(denied).client.create(createCommand('forged-editable-hint'))).rejects.toMatchObject({ code: 'ncsc_access_denied' });
            expect(await assessmentRows(first.scope)).toEqual(retained);
        }, 60000);

        test.each(['save', 'submit'])('NCSC009 candidate %s size413 rolls back every restricted PostgreSQL state and audit effect', async action => {
            const example = await seed(), text = '\u0001'.repeat(action === 'save' ? 4000 : 2800);
            const responses = allResponses('not_applicable').map(row => ({ ...row, rationale: { text } }));
            await repository.executeNcscAssessment(example.context, createCommand());
            const count = action === 'save' ? 10 : responses.length;
            for (let index = 0; index < count; index += 2) {
                const command = saveCommand('assessment-a', index / 2, `size-batch-${index}`, responses.slice(index, index + 2));
                expect(Buffer.byteLength(JSON.stringify(command), 'utf8')).toBeLessThanOrEqual(65536);
                await repository.executeNcscAssessment(example.context, command);
            }
            const revision = count / 2, before = await assessmentRows(example.scope);
            const eventCount = adapters.events.length, policyCount = adapters.policySelections.length;
            const command = action === 'save' ? saveCommand('assessment-a', revision, 'rejected-size-save', responses.slice(10, 12))
                : submitCommand('assessment-a', revision, 'rejected-size-submit');
            expect(Buffer.byteLength(JSON.stringify(command), 'utf8')).toBeLessThanOrEqual(65536);
            await expect(repository.executeNcscAssessment(example.context, command))
                .rejects.toMatchObject({ code: 'ncsc_request_too_large', statusCode: 413 });
            // exportTenant includes all eight DATA tables and all three NCSC
            // tables: head, immutable versions, quota, receipts and durable audit.
            expect(await assessmentRows(example.scope)).toEqual(before);
            expect((await usageOf(example.scope)).counters.assessment_runs).toBe(0);
            expect(adapters.events).toHaveLength(eventCount); expect(adapters.policySelections).toHaveLength(policyCount);
            expect((await repository.readNcscAssessment(example.context, { assessmentId: 'assessment-a' })).assessment.revision).toBe(revision);
            const shorter = (action === 'save' ? responses.slice(10, 12) : responses.slice(0, 2))
                .map(row => ({ ...row, rationale: { text: 'Shorter synthetic pending claim.' } }));
            const corrected = await repository.executeNcscAssessment(example.context, saveCommand('assessment-a', revision, 'corrected-size-save', shorter));
            expect(corrected.assessment.revision).toBe(revision + 1);
            if (action === 'submit') {
                const sealed = await repository.executeNcscAssessment(example.context, submitCommand('assessment-a', revision + 1, 'corrected-size-submit'));
                expect(sealed.assessment.status).toBe('submitted');
                expect((await usageOf(example.scope)).counters.assessment_runs).toBe(1);
            }
        }, 60000);

        test('NCSC009 PostgreSQL measures its actual JSONB text before effects and committed replay does not repeat candidate measurement', async () => {
            const example = await seed(); const created = await repository.executeNcscAssessment(example.context, createCommand());
            const responses = allResponses('not_applicable').map((row, index) => ({ ...row, rationale: { text: '\u0001'.repeat(index === 0 ? 3800 : 2800) } }));
            for (let index = 0; index < 12; index += 2) {
                await repository.executeNcscAssessment(example.context, saveCommand('assessment-a', index / 2, `pg-jsonb-${index}`, responses.slice(index, index + 2)));
            }
            const previous = (await ownerPool.query('SELECT payload,payload_sha256 FROM nofries.dashboard_ncsc_assessment_revisions WHERE tenant_id=$1 AND organisation_id=$2 AND assessment_id=$3 AND revision=6',
                [example.scope.tenantId, example.scope.organisationId, 'assessment-a'])).rows[0];
            const command = saveCommand('assessment-a', 6, 'pg-jsonb-overflow', responses.slice(12));
            const candidate = ncscStore.makeVersion(ncscStore.stableIntent(example.context, command), command.idempotencyKey,
                { envelope: previous.payload, revisionSha256: previous.payload_sha256 }, example.state.tenantAggregate, NOW);
            const encoded = JSON.stringify(candidate.envelope);
            expect(Buffer.byteLength(encoded, 'utf8')).toBeLessThanOrEqual(262144);
            const sizeSql = 'SELECT octet_length($1::jsonb::text) AS payload_bytes';
            const measured = (await ownerPool.query(sizeSql, [encoded])).rows[0].payload_bytes;
            expect(measured).toBeGreaterThan(262144);
            const before = await assessmentRows(example.scope), eventCount = adapters.events.length, policyCount = adapters.policySelections.length;
            await expect(repository.executeNcscAssessment(example.context, command)).rejects.toMatchObject({ code: 'ncsc_request_too_large', statusCode: 413 });
            expect(await assessmentRows(example.scope)).toEqual(before);
            expect(adapters.events).toHaveLength(eventCount); expect(adapters.policySelections).toHaveLength(policyCount);
            expect((await usageOf(example.scope)).counters.assessment_runs).toBe(0);

            let measurementAttempts = 0;
            const failedMeasurement = makeRepository(interceptQuery(async (sql, _params, next) => {
                if (sql === sizeSql) { measurementAttempts += 1; throw Object.assign(new Error('Synthetic measurement driver failure'), { code: 'XX000' }); }
                return next();
            }));
            const shorter = responses.slice(12).map(row => ({ ...row, rationale: { text: 'Shorter synthetic claim.' } }));
            await expect(failedMeasurement.executeNcscAssessment(example.context, saveCommand('assessment-a', 6, 'pg-measurement-failed', shorter)))
                .rejects.toMatchObject({ code: 'ncsc_unavailable', statusCode: 503 });
            expect(measurementAttempts).toBe(1); expect(await assessmentRows(example.scope)).toEqual(before);
            expect(await failedMeasurement.executeNcscAssessment(example.context, createCommand())).toEqual(created);
            expect(measurementAttempts).toBe(1); expect(await assessmentRows(example.scope)).toEqual(before);
        }, 60000);

        test('NCSC009 maximum supported CJK rationales retain exact text through restricted PostgreSQL save and submit', async () => {
            const example = await seed(), responses = allResponses('not_applicable').map(row => ({ ...row, rationale: { text: '界'.repeat(4000) } }));
            await repository.executeNcscAssessment(example.context, createCommand());
            for (let index = 0; index < responses.length; index += 2) {
                await repository.executeNcscAssessment(example.context, saveCommand('assessment-a', index / 2, `cjk-size-${index}`, responses.slice(index, index + 2)));
            }
            const command = submitCommand('assessment-a', responses.length / 2, 'cjk-size-submit');
            const result = await repository.executeNcscAssessment(example.context, command);
            expect(result.assessment.responses.map(row => row.rationale.text)).toEqual(responses.map(row => row.rationale.text));
            const stored = await assessmentRows(example.scope);
            expect((await repository.readNcscAssessment(example.context, { assessmentId: 'assessment-a' })).assessment).toEqual(result.assessment);
            expect(await repository.executeNcscAssessment(example.context, command)).toEqual(result);
            expect(await assessmentRows(example.scope)).toEqual(stored);
            expect((await usageOf(example.scope)).counters.assessment_runs).toBe(1);
        }, 60000);

        test.each(['malformed', 'oversized'])('NCSC009 retained %s data over restricted PostgreSQL remains503 and cannot be repaired by a new command', async kind => {
            const example = await seed(); await ready(example);
            const retained = (await ownerPool.query('SELECT payload FROM nofries.dashboard_ncsc_assessment_revisions WHERE tenant_id=$1 AND organisation_id=$2 AND assessment_id=$3 AND revision=1',
                [example.scope.tenantId, example.scope.organisationId, 'assessment-a'])).rows[0].payload;
            if (kind === 'oversized') retained.scopePopulation.body.description = 'x'.repeat(256 * 1024);
            else retained.state.status = 'invalid-retained-status';
            const update = () => ownerPool.query('UPDATE nofries.dashboard_ncsc_assessment_revisions SET payload=$4::jsonb WHERE tenant_id=$1 AND organisation_id=$2 AND assessment_id=$3 AND revision=1',
                [example.scope.tenantId, example.scope.organisationId, 'assessment-a', JSON.stringify(retained)]);
            let reading = repository;
            if (kind === 'oversized') {
                // The real table refuses oversized data. Separately inject a
                // corrupt driver-returned retained record after a real scoped
                // SELECT to verify 503 without pretending that row was stored.
                await expect(update()).rejects.toMatchObject({ code: '23514' });
                reading = makeRepository(interceptQuery(async (sql, _params, next) => {
                    const result = await next();
                    return sql.startsWith('SELECT * FROM nofries.dashboard_ncsc_assessment_revisions')
                        ? { ...result, rows: result.rows.map(row => row.revision === 1 ? { ...row, payload: clone(retained) } : row) } : result;
                }));
            } else await update();
            const before = await assessmentRows(example.scope), eventCount = adapters.events.length;
            await expect(reading.readNcscAssessment(example.context, { assessmentId: 'assessment-a' }))
                .rejects.toMatchObject({ code: 'ncsc_unavailable', statusCode: 503 });
            await expect(reading.executeNcscAssessment(example.context, saveCommand('assessment-a', 1, 'cannot-repair-size')))
                .rejects.toMatchObject({ code: 'ncsc_unavailable', statusCode: 503 });
            expect(await assessmentRows(example.scope)).toEqual(before);
            expect(adapters.events).toHaveLength(eventCount); expect((await usageOf(example.scope)).counters.assessment_runs).toBe(0);
        });

        test('persists partial saves, pending rationale, exact original retries and one durable successful audit event per mutation', async () => {
            const example = await seed();
            const created = await repository.executeNcscAssessment(example.context, createCommand());
            const responses = allResponses(); responses[0] = { ...responses[0], optionId: 'not_applicable', rationale: { text: '  Synthetic N/A claim.  ' } };
            const firstSave = saveCommand('assessment-a', 0, 'partial-a', responses.slice(0, 7));
            await repository.executeNcscAssessment(example.context, firstSave);
            await expect(repository.executeNcscAssessment(example.context, submitCommand('assessment-a', 1, 'incomplete')))
                .rejects.toMatchObject({ code: 'ncsc_state_conflict' });
            const saved = await repository.executeNcscAssessment(example.context, saveCommand('assessment-a', 1, 'partial-b', responses.slice(7)));
            const submitted = await repository.executeNcscAssessment(example.context, submitCommand('assessment-a', 2));
            expect(submitted.assessment.submission).toMatchObject({ revision: 3, submittedAt: NOW,
                evaluation: { countsCompletion: { claimedNotApplicableAtoms: 1, approvedNotApplicableAtoms: 0, unknown: 1 } } });
            expect(submitted.assessment.responses[0]).toHaveProperty('rationale');
            expect(await repository.executeNcscAssessment(example.context, createCommand())).toEqual(created);
            expect(await repository.executeNcscAssessment(example.context, saveCommand('assessment-a', 1, 'partial-b', responses.slice(7)))).toEqual(saved);
            expect(await repository.executeNcscAssessment(example.context, submitCommand('assessment-a', 2))).toEqual(submitted);
            const records = await assessmentRows(example.scope);
            expect(records.dashboard_ncsc_assessment_revisions).toHaveLength(4);
            expect(records.dashboard_ncsc_assessment_receipts).toHaveLength(4);
            const events = records.dashboard_ncsc_assessment_receipts.map(row => row.payload.event);
            expect(new Set(events.map(event => event.eventId)).size).toBe(4);
            events.forEach(event => expect(event).toMatchObject({ actorSubjectKey: SUBJECT, ...example.scope,
                action: 'assessment.write', module: 'cyber_security', result: 'succeeded' }));
            expect((await usageOf(example.scope)).counters.assessment_runs).toBe(1);
            expect(adapters.policySelections).toHaveLength(1);
            expect(adapters.events).toHaveLength(0);
            const restarted = makeRepository();
            expect(await restarted.readNcscAssessment(example.context, { assessmentId: 'assessment-a' })).toEqual({ schemaVersion: 1, assessment: submitted.assessment });
            expect(await assessmentRows(example.scope)).toEqual(records);
            expect(adapters.events).toHaveLength(1);
        });

        // #948 live assessment: amend seals a successor in one transaction.
        const FIRST = acceptedProfileQuestion(0), SECOND = acceptedProfileQuestion(1);
        function amendCommand(supersedesAssessmentId, assessmentId, expectedRevision, idempotencyKey, responses) {
            return { supersedesAssessmentId, assessmentId, idempotencyKey, expectedRevision, payload: { responses } };
        }
        // #948 extras: an organisation listing both NCSC profiles, with first versions stored on a chosen profile.
        function bothProfiles() {
            const { ACCEPTED_NCSC_CONTEXT, NCSC_V2_CONTEXT } = require('../../api/shared/assessmentEngine/ncscProfileSet');
            const echo = makeRepository(database, { ...adapters, resolveSubmissionQuota: selection => ({
                ...adapters.resolveSubmissionQuota(selection), profileRef: clone(selection.profileRef) }) });
            async function submitOn(example, profileContext, assessmentId, responses) {
                const command = createCommand(assessmentId, 'create-' + assessmentId);
                const created = ncscStore.makeVersion(ncscStore.stableIntent(example.context, command), command.idempotencyKey, null,
                    example.state.tenantAggregate, clock.now(), profileContext);
                await database.withTenantTransaction(example.scope.tenantId, async tx => {
                    await ncscStore.appendVersion(tx, created); await ncscStore.moveHead(tx, created);
                });
                await echo.executeNcscAssessment(example.context, saveCommand(assessmentId, 0, 'save-' + assessmentId, responses));
                return echo.executeNcscAssessment(example.context, submitCommand(assessmentId, 1, 'submit-' + assessmentId));
            }
            return { ACCEPTED_NCSC_CONTEXT, NCSC_V2_CONTEXT, echo, submitOn,
                profileRefs: [ACCEPTED_NCSC_CONTEXT.profileRef, NCSC_V2_CONTEXT.profileRef] };
        }
        async function withV2Flag(work) {
            const flag = process.env.NOFRIES_NCSC_PROFILE_V2;
            process.env.NOFRIES_NCSC_PROFILE_V2 = 'true'; clock.set('2026-11-29T09:00:00.000Z');
            try { return await work(); }
            finally { if (flag === undefined) delete process.env.NOFRIES_NCSC_PROFILE_V2; else process.env.NOFRIES_NCSC_PROFILE_V2 = flag; }
        }
        async function submitted(example, assessmentId = 'assessment-a') {
            await ready(example, assessmentId);
            return repository.executeNcscAssessment(example.context, submitCommand(assessmentId, 1, `submit-${assessmentId}`));
        }
        async function successions(scope) {
            return (await ownerPool.query('SELECT assessment_id, supersedes_assessment_id, recorded_by FROM nofries.dashboard_assessment_successions WHERE tenant_id=$1 ORDER BY recorded_at, assessment_id',
                [scope.tenantId])).rows;
        }

        test('#632 reviewed drafts are insert-only and bound to the source revision, organisation and reviewer', async () => {
            const example = await seed(), { tenantId, organisationId } = example.scope;
            const { assessment } = await submitted(example);
            const table = 'nofries.dashboard_reviewed_answers';
            const rollback = fs.readFileSync(path.resolve(__dirname, '../../database/proposals/0068-reviewed-answers-rollback.sql'), 'utf8');
            await rawTransaction(example.scope, async client => {
                await client.query(`TRUNCATE ${table}`); // Model an empty installation inside this rollback-only transaction.
                await client.query(rollback);
                expect((await client.query('SELECT to_regclass($1) AS name', [table])).rows[0].name).toBeNull();
            }, ownerPool);
            const insert = `INSERT INTO ${table}
                (tenant_id, organisation_id, item_id, version, assessment_id, revision, revision_sha256,
                 submitted_at, source_question_id, question, original_answer, source_status, answer, reviewed_by)
                VALUES ($1,$2,'mfa',1,'assessment-a',$3,$4,$5,'test-q','Extra step?','Not sure.','not_confirmed',$6,$7)`;
            const values = [tenantId, organisationId, assessment.revision, assessment.revisionSha256,
                assessment.submission.submittedAt, 'We still need to check.', SUBJECT];
            const scoped = work => rawTransaction(example.scope, async client => {
                await client.query("SELECT set_config('nofries.organisation_id',$1,true), set_config('nofries.subject_key',$2,true)", [organisationId, SUBJECT]);
                return work(client);
            });
            const count = `SELECT count(*)::integer AS n FROM ${table} WHERE tenant_id=$1`;
            await scoped(async client => {
                await client.query(insert, values);
                expect((await client.query(count, [tenantId])).rows[0].n).toBe(1);
                await client.query("SELECT set_config('nofries.organisation_id','other-org',true)");
                expect((await client.query(count, [tenantId])).rows[0].n).toBe(0);
                await client.query("SELECT set_config('nofries.organisation_id',$1,true), set_config('nofries.tenant_id','other-tenant',true)", [organisationId]);
                expect((await client.query(count, [tenantId])).rows[0].n).toBe(0);
            });
            for (const [index, value, code] of [[3, '0'.repeat(64), '23503'], [5, ' ', '23514'], [5, 'x'.repeat(1001), '23514'],
                [6, SUBJECT.replace(/^./, SUBJECT[0] === '0' ? '1' : '0'), '42501']]) {
                const args = values.slice(); args[index] = value;
                await expect(scoped(client => client.query(insert, args))).rejects.toMatchObject({ code });
            }
            await expect(rawTransaction(example.scope, c => c.query(insert, values))).rejects.toMatchObject({ code: '42501' });
            for (const sql of [`UPDATE ${table} SET answer='changed'`, `DELETE FROM ${table}`]) {
                await expect(scoped(client => client.query(sql))).rejects.toMatchObject({ code: '42501' });
            }
            await expect(rawTransaction(example.scope, async client => {
                await client.query(insert, values);
                await client.query(rollback);
            }, ownerPool)).rejects.toThrow('reviewed_answers_in_use');
            await rawTransaction(example.scope, async client => {
                await client.query(insert, values);
                for (const name of ['assessments', 'assessment_receipts', 'assessment_revisions']) {
                    await client.query('DELETE FROM nofries.dashboard_ncsc_' + name + ' WHERE tenant_id=$1', [tenantId]);
                }
                expect((await client.query(count, [tenantId])).rows[0].n).toBe(0);
            }, ownerPool);
        });

        test('#948 amend seals a successor with the earlier scope and answers plus the change, uses no run and links it', async () => {
            const example = await seed({ capacity: 5 }); await submitted(example);
            const change = [{ itemId: FIRST, optionId: 'no', rationale: null }];
            const result = await repository.amendNcscAssessment(example.context, amendCommand('assessment-a', 'assessment-a2', 2, 'amend-1', change));
            expect(result).toMatchObject({ schemaVersion: 1, action: 'amend', supersedesAssessmentId: 'assessment-a',
                assessment: { assessmentId: 'assessment-a2', status: 'submitted', revision: 2,
                    scopePopulation: { description: 'Synthetic office and cloud services.' } } });
            const answers = new Map(result.assessment.responses.map(row => [row.itemId, row.optionId]));
            expect(answers.get(FIRST)).toBe('no'); expect(answers.get(SECOND)).toBe('yes');
            expect(answers.size).toBe(allResponses().length);
            expect(result.assessment.submission.evaluation).toBeTruthy();
            expect(await successions(example.scope)).toEqual([{ assessment_id: 'assessment-a2', supersedes_assessment_id: 'assessment-a', recorded_by: SUBJECT }]);
            expect((await usageOf(example.scope)).counters.assessment_runs).toBe(1);
            const rows = await assessmentRows(example.scope);
            expect(rows.dashboard_ncsc_assessment_receipts).toHaveLength(6);
            // The earlier assessment is unchanged and still readable.
            expect((await repository.readNcscAssessment(example.context, { assessmentId: 'assessment-a' })).assessment.responses
                .find(row => row.itemId === FIRST).optionId).toBe('yes');
            // The chain grows from its head only.
            const next = await repository.amendNcscAssessment(example.context, amendCommand('assessment-a2', 'assessment-a3', 2, 'amend-2',
                [{ itemId: SECOND, optionId: 'partial', rationale: null }]));
            expect(next.assessment.responses.find(row => row.itemId === FIRST).optionId).toBe('no');
            expect(next.assessment.responses.find(row => row.itemId === SECOND).optionId).toBe('partial');
            const stale = await capture(repository.amendNcscAssessment(example.context, amendCommand('assessment-a', 'assessment-fork', 2, 'amend-fork', change)));
            expect(stale.error.code).toBe('ncsc_state_conflict');
            expect((await successions(example.scope)).map(row => row.assessment_id)).toEqual(['assessment-a2', 'assessment-a3']);
        });

        test('#632 a new submission retains the old wording only as a dated draft in the same organisation', async () => {
            if (!(await ownerPool.query("SELECT to_regclass('nofries.dashboard_reviewed_answers') AS id")).rows[0].id) {
                const example = await seed(); await submitted(example);
                await expect(repository.readReviewedAnswers(example.context, { assessmentId: 'assessment-a' }))
                    .rejects.toMatchObject({ code: 'ncsc_unavailable' });
                return;
            }
            const a = await seed({ capacity: 5 }), b = await seed();
            const { assessment } = await submitted(a); await submitted(b);
            const command = { assessmentId: assessment.assessmentId, revisionSha256: assessment.revisionSha256,
                id: 'mfa', answer: 'Check our sign-in settings.', expectedVersion: 0, reviewed: true, reuse: false };
            const save = data => repository.saveReviewedAnswer(a.context, { ...command, ...data });
            await expect(save({ reuse: true })).rejects.toMatchObject({ code: 'ncsc_state_conflict' });
            await expect(save({ id: 'missing' })).rejects.toMatchObject({ code: 'ncsc_input_invalid' });
            await expect(save({ revisionSha256: '0'.repeat(64) })).rejects.toMatchObject({ code: 'ncsc_revision_conflict' });
            await expect(save({})).resolves.toMatchObject({ saved: 'mfa', version: 1 });
            await expect(save({})).rejects.toMatchObject({ code: 'ncsc_revision_conflict' });
            expect((await repository.readReviewedAnswers(b.context, { assessmentId: 'assessment-a' })).answers).toEqual([]);
            const next = await repository.amendNcscAssessment(a.context, amendCommand('assessment-a', 'assessment-b', 2, 'amend-b',
                [{ itemId: FIRST, optionId: 'no', rationale: null }]));
            await expect(save({ expectedVersion: 1 })).rejects.toMatchObject({ code: 'ncsc_state_conflict' });
            const read = await repository.readReviewedAnswers(a.context, { assessmentId: 'assessment-b' });
            expect(read.revisionSha256).toBe(next.assessment.revisionSha256);
            expect(read.answers).toEqual([expect.objectContaining({ id: 'mfa', answer: command.answer,
                sourceAssessmentId: 'assessment-a', sourceRevisionSha256: command.revisionSha256,
                submittedAt: assessment.submission.submittedAt, reviewedAt: expect.any(String) })]);
            await save({ assessmentId: 'assessment-b', revisionSha256: next.assessment.revisionSha256, expectedVersion: 1, reuse: true });
            const reused = await repository.readReviewedAnswers(a.context, { assessmentId: 'assessment-b' });
            expect(reused.answers[0]).toMatchObject({ version: 2, wordingVersion: 1, wordingReviewedAt: read.answers[0].reviewedAt,
                wordingSubmittedAt: read.answers[0].submittedAt, sourceAssessmentId: 'assessment-b' });
            const { createNcscQuestionnaireMetadata } = require('../../api/shared/ncscQuestionnaireMetadata');
            const { fromCheck, suggest, stillCurrent } = require('../../api/shared/ownRequirements/questionnaireSources');
            const candidates = library => fromCheck(next.assessment, createNcscQuestionnaireMetadata(), a.scope.organisationId, [], NOW, library);
            const question = read.answers[0].question;
            const [older] = suggest(question, candidates(read), true);
            expect(older).toMatchObject({ draft: command.answer, saved: true });
            const latest = candidates(reused);
            expect(stillCurrent(older, question, latest)).toBe(false);
            expect(suggest(question, latest, true)[0].history.join(' ')).toContain('Wording from');
        });

        test('#948 an amend retry with the same key replays without another charge, receipt or link; concurrent amends cannot fork', async () => {
            const example = await seed({ capacity: 5 }); await submitted(example);
            const change = [{ itemId: FIRST, optionId: 'partial', rationale: null }];
            const first = await repository.amendNcscAssessment(example.context, amendCommand('assessment-a', 'assessment-r', 2, 'amend-r', change));
            const again = await repository.amendNcscAssessment(example.context, amendCommand('assessment-a', 'assessment-r', 2, 'amend-r', change));
            expect(again).toEqual(first);
            expect((await usageOf(example.scope)).counters.assessment_runs).toBe(1);
            expect(await successions(example.scope)).toHaveLength(1);
            const racers = await Promise.all(['left', 'right'].map(side => capture(repository.amendNcscAssessment(example.context,
                amendCommand('assessment-r', `assessment-${side}`, 2, `amend-${side}`, [{ itemId: SECOND, optionId: 'no', rationale: null }])))));
            expect(racers.filter(row => row.ok)).toHaveLength(1);
            expect(['ncsc_state_conflict', 'ncsc_revision_conflict']).toContain(racers.find(row => !row.ok).error.code);
            expect(await successions(example.scope)).toHaveLength(2);
            expect((await usageOf(example.scope)).counters.assessment_runs).toBe(1);
        });

        test('#948 the live assessment stays editable when the submission limit is used up', async () => {
            const example = await seed({ capacity: 1 }); await submitted(example);
            expect((await usageOf(example.scope)).counters.assessment_runs).toBe(1);
            const change = [{ itemId: FIRST, optionId: 'no', rationale: null }];
            const first = await repository.amendNcscAssessment(example.context, amendCommand('assessment-a', 'assessment-q', 2, 'amend-q', change));
            expect(first.assessment).toMatchObject({ assessmentId: 'assessment-q', status: 'submitted' });
            expect(await repository.amendNcscAssessment(example.context, amendCommand('assessment-a', 'assessment-q', 2, 'amend-q', change))).toEqual(first);
            const rows = await assessmentRows(example.scope);
            const sealed = rows.dashboard_ncsc_assessment_receipts.find(row => row.idempotency_key === 'amend-q.u');
            expect(sealed.payload.quota).toBeNull();
            expect((await usageOf(example.scope)).counters.assessment_runs).toBe(1);
        });

        test('#948 amend copies answers larger than one save request in bounded saves', async () => {
            const example = await seed({ capacity: 5 });
            await repository.executeNcscAssessment(example.context, createCommand('large'));
            const ids = [...acceptedProfile.questions].map(q => q.id).sort();
            const long = { text: 'é'.repeat(4000) };
            let revision = 0;
            // Nine 8 KB rationales across three saves: valid when saved, too large for one save request.
            for (const part of [ids.slice(0, 3), ids.slice(3, 6), ids.slice(6, 9), ids.slice(9)]) {
                await repository.executeNcscAssessment(example.context, saveCommand('large', revision, `save-large-${revision}`,
                    part.map(itemId => ids.indexOf(itemId) < 9 ? { itemId, optionId: 'not_applicable', rationale: long } : { itemId, optionId: 'yes', rationale: null })));
                revision += 1;
            }
            await repository.executeNcscAssessment(example.context, submitCommand('large', revision, 'submit-large'));
            const last = ids[ids.length - 1];
            const result = await repository.amendNcscAssessment(example.context, amendCommand('large', 'large-2', revision + 1, 'amend-large',
                [{ itemId: last, optionId: 'no', rationale: null }]));
            expect(result.assessment.status).toBe('submitted');
            expect(result.assessment.revision).toBeGreaterThan(2);
            expect(result.assessment.responses.filter(row => row.rationale?.text === long.text)).toHaveLength(9);
            expect(result.assessment.responses.find(row => row.itemId === last).optionId).toBe('no');
            expect(await repository.amendNcscAssessment(example.context, amendCommand('large', 'large-2', revision + 1, 'amend-large',
                [{ itemId: last, optionId: 'no', rationale: null }]))).toEqual(result);
        });

        test('#948 amend refuses an unsealed source, a stale revision, an unknown question, an unchanged answer and the daily limit', async () => {
            const example = await seed({ capacity: 5 }); await ready(example, 'draft');
            const change = [{ itemId: FIRST, optionId: 'no', rationale: null }];
            expect((await capture(repository.amendNcscAssessment(example.context, amendCommand('draft', 'draft-2', 1, 'amend-d', change)))).error.code).toBe('ncsc_state_conflict');
            await submitted(example);
            expect((await capture(repository.amendNcscAssessment(example.context, amendCommand('assessment-a', 'x-2', 1, 'amend-x', change)))).error.code).toBe('ncsc_revision_conflict');
            expect((await capture(repository.amendNcscAssessment(example.context, amendCommand('missing', 'x-3', 2, 'amend-m', change)))).error.code).toBe('ncsc_not_found');
            expect((await capture(repository.amendNcscAssessment(example.context, amendCommand('assessment-a', 'x-4', 2, 'amend-u',
                [{ itemId: FIRST, optionId: 'yes', rationale: null }])))).error.code).toBe('ncsc_input_invalid');
            expect((await capture(repository.amendNcscAssessment(example.context, amendCommand('assessment-a', 'x-5', 2, 'amend-n',
                [{ itemId: FIRST, optionId: null, rationale: null }])))).error.code).toBe('ncsc_input_invalid');
            await ownerPool.query(`INSERT INTO nofries.dashboard_assessment_successions
                (tenant_id, organisation_id, module_id, assessment_id, supersedes_assessment_id, recorded_at, recorded_by)
                SELECT $1, $2, 'synthetic-module', 'limit-' || n, 'limit-source-' || n, date_trunc('milliseconds', clock_timestamp()), $3
                FROM generate_series(1, 200) AS n`, [example.scope.tenantId, example.scope.organisationId, SUBJECT]);
            expect((await capture(repository.amendNcscAssessment(example.context, amendCommand('assessment-a', 'x-6', 2, 'amend-l', change)))).error.code).toBe('ncsc_quota_exceeded');
            expect((await usageOf(example.scope)).counters.assessment_runs).toBe(1);
            expect((await assessmentRows(example.scope)).dashboard_ncsc_assessment_revisions).toHaveLength(5);
        });

        test('#948 the live view returns the head of the chain, a newer draft, and the changes newest first', async () => {
            const example = await seed({ capacity: 5 });
            expect(await repository.readNcscLive(example.context, { view: 'current' })).toEqual({ schemaVersion: 1, current: null, draft: null, answeredAt: null });
            await submitted(example);
            const first = await repository.readNcscLive(example.context, { view: 'current' });
            expect(first.current.assessmentId).toBe('assessment-a'); expect(first.draft).toBeNull();
            expect(await repository.readNcscLive(example.context, { view: 'history' })).toEqual({ schemaVersion: 1, changes: [], more: false });
            clock.advance(1000);
            await repository.amendNcscAssessment(example.context, amendCommand('assessment-a', 'assessment-a2', 2, 'live-1', [{ itemId: FIRST, optionId: 'no', rationale: null }]));
            clock.advance(1000);
            await repository.amendNcscAssessment(example.context, amendCommand('assessment-a2', 'assessment-a3', 2, 'live-2', [{ itemId: SECOND, optionId: 'partial', rationale: null }]));
            const current = await repository.readNcscLive(example.context, { view: 'current' });
            expect(current.current.assessmentId).toBe('assessment-a3');
            const history = await repository.readNcscLive(example.context, { view: 'history' });
            expect(history.more).toBe(false);
            expect(history.changes).toEqual([
                { assessmentId: 'assessment-a3', supersedesAssessmentId: 'assessment-a2', changedAt: expect.any(String), byYou: true,
                    answers: [{ itemId: SECOND, from: 'yes', to: 'partial' }], scopeChanged: false },
                { assessmentId: 'assessment-a2', supersedesAssessmentId: 'assessment-a', changedAt: expect.any(String), byYou: true,
                    answers: [{ itemId: FIRST, from: 'yes', to: 'no' }], scopeChanged: false }]);
            expect(history.changes[0].changedAt > history.changes[1].changedAt).toBe(true);
            expect((await repository.readNcscLive(example.context, { view: 'history', before: 'assessment-a2' })).changes.map(row => row.assessmentId)).toEqual(['assessment-a2']);
            expect((await capture(repository.readNcscLive(example.context, { view: 'history', before: 'not-in-chain' }))).error.code).toBe('ncsc_not_found');
            // A newer unsealed draft is offered beside the sealed current one.
            clock.advance(1000);
            await repository.executeNcscAssessment(example.context, createCommand('draft-b', 'create-draft-b'));
            const withDraft = await repository.readNcscLive(example.context, { view: 'current' });
            expect(withDraft.current.assessmentId).toBe('assessment-a3'); expect(withDraft.draft.assessmentId).toBe('draft-b');
            expect(withDraft.draft.status).toBe('created');
        });

        test('#1163 a scope change saves like an answer change: sealed successors keep answers, drafts move with theirs', async () => {
            const example = await seed({ capacity: 5 }); await submitted(example);
            const scope = { description: 'Five staff, laptops and phones, one office, Microsoft 365.' };
            clock.advance(1000);
            const sealed = await repository.amendNcscAssessment(example.context,
                { ...amendCommand('assessment-a', 'assessment-s2', 2, 'scope-1', []), payload: { responses: [], scopePopulation: scope } });
            expect(sealed.assessment).toMatchObject({ assessmentId: 'assessment-s2', status: 'submitted', scopePopulation: scope });
            expect(sealed.assessment.responses).toHaveLength(allResponses().length);
            expect((await usageOf(example.scope)).counters.assessment_runs).toBe(1);
            // The earlier scope stays on the earlier assessment; history names the scope change.
            expect((await repository.readNcscAssessment(example.context, { assessmentId: 'assessment-a' })).assessment.scopePopulation.description)
                .toBe('Synthetic office and cloud services.');
            expect((await repository.readNcscLive(example.context, { view: 'history' })).changes).toEqual([{ assessmentId: 'assessment-s2',
                supersedesAssessmentId: 'assessment-a', changedAt: expect.any(String), byYou: true, answers: [], scopeChanged: true }]);
            const current = await repository.readNcscLive(example.context, { view: 'current' });
            expect(current.current.assessmentId).toBe('assessment-s2'); expect(Object.keys(current.answeredAt)).toHaveLength(allResponses().length);
            // The same scope again, with no answer change, is not a change.
            expect((await capture(repository.amendNcscAssessment(example.context,
                { ...amendCommand('assessment-s2', 'x-same', 2, 'scope-same', []), payload: { responses: [], scopePopulation: scope } }))).error.code).toBe('ncsc_input_invalid');
            // A draft moves to a new draft with its saved answers and the new scope; the old draft is hidden and takes no writes.
            clock.advance(1000);
            await repository.executeNcscAssessment(example.context, createCommand('draft-d', 'create-draft-d'));
            await repository.executeNcscAssessment(example.context, saveCommand('draft-d', 0, 'save-draft-d', [{ itemId: FIRST, optionId: 'no', rationale: null }]));
            expect((await capture(repository.amendNcscAssessment(example.context, amendCommand('draft-d', 'draft-x', 1, 'scope-answers',
                [{ itemId: SECOND, optionId: 'no', rationale: null }])))).error.code).toBe('ncsc_state_conflict');
            clock.advance(1000);
            const moved = await repository.amendNcscAssessment(example.context,
                { ...amendCommand('draft-d', 'draft-d2', 1, 'scope-draft', []), payload: { responses: [], scopePopulation: scope } });
            expect(moved.assessment).toMatchObject({ assessmentId: 'draft-d2', status: 'in-progress', scopePopulation: scope,
                responses: [{ itemId: FIRST, optionId: 'no', rationale: null }] });
            expect((await repository.readNcscLive(example.context, { view: 'current' })).draft.assessmentId).toBe('draft-d2');
            const listed = (await repository.listNcscAssessments(example.context, { limit: 50, afterAssessmentId: null })).assessments.map(row => row.assessmentId);
            expect(listed).toContain('draft-d2'); expect(listed).not.toContain('draft-d'); expect(listed).toContain('assessment-a');
            // A page holding only the replaced draft reads on to its successor (the last assessment, so no cursor).
            expect(await repository.listNcscAssessments(example.context, { limit: 1, afterAssessmentId: 'assessment-s2' }))
                .toMatchObject({ assessments: [{ assessmentId: 'draft-d2' }], nextAfterAssessmentId: null });
            expect((await capture(repository.executeNcscAssessment(example.context,
                saveCommand('draft-d', 1, 'save-stale', [{ itemId: SECOND, optionId: 'no', rationale: null }])))).error.code).toBe('ncsc_state_conflict');
            // An empty draft moves too.
            await repository.executeNcscAssessment(example.context, createCommand('draft-e', 'create-draft-e'));
            const empty = await repository.amendNcscAssessment(example.context,
                { ...amendCommand('draft-e', 'draft-e2', 0, 'scope-empty', []), payload: { responses: [], scopePopulation: scope } });
            expect(empty.assessment).toMatchObject({ status: 'created', revision: 0, responses: [] });
        });

        test('#948 extras: answer age follows changes and confirmations along the chain, and refuses stale or unknown confirmations', async () => {
            const example = await seed({ capacity: 5 }); await submitted(example);
            const sealedAt = (await repository.readNcscLive(example.context, { view: 'current' })).current.submission.submittedAt;
            const first = await repository.readNcscLive(example.context, { view: 'current' });
            expect(Object.keys(first.answeredAt).sort()).toEqual(first.current.responses.map(row => row.itemId).sort());
            expect(new Set(Object.values(first.answeredAt))).toEqual(new Set([sealedAt]));
            clock.advance(1000);
            await repository.amendNcscAssessment(example.context, amendCommand('assessment-a', 'assessment-a2', 2, 'age-1', [{ itemId: FIRST, optionId: 'no', rationale: null }]));
            const events = (await ownerPool.query('SELECT item_id, kind, assessment_id, recorded_by FROM nofries.dashboard_answer_events WHERE tenant_id=$1', [example.scope.tenantId])).rows;
            expect(events).toEqual([{ item_id: FIRST, kind: 'changed', assessment_id: 'assessment-a2', recorded_by: SUBJECT }]);
            const changed = (await repository.readNcscLive(example.context, { view: 'current' })).answeredAt;
            expect(Date.parse(changed[FIRST])).toBeGreaterThan(Date.parse(sealedAt));
            expect(changed[SECOND]).toBe(sealedAt);
            // Confirming answers of the current assessment records them as still true.
            const confirmed = await repository.confirmNcscAnswers(example.context, { assessmentId: 'assessment-a2', itemIds: [SECOND] });
            expect(confirmed).toEqual({ schemaVersion: 1, action: 'confirm', assessmentId: 'assessment-a2', confirmedAt: expect.any(String), itemIds: [SECOND] });
            expect((await repository.readNcscLive(example.context, { view: 'current' })).answeredAt[SECOND]).toBe(confirmed.confirmedAt);
            // Only the current assessment, only its own questions, within the daily limit.
            expect((await capture(repository.confirmNcscAnswers(example.context, { assessmentId: 'assessment-a', itemIds: [SECOND] }))).error.code).toBe('ncsc_state_conflict');
            expect((await capture(repository.confirmNcscAnswers(example.context, { assessmentId: 'assessment-a2', itemIds: ['not-a-question'] }))).error.code).toBe('ncsc_input_invalid');
            await ownerPool.query(`INSERT INTO nofries.dashboard_answer_events (tenant_id,organisation_id,module_id,item_id,kind,assessment_id,occurred_at,recorded_by)
                SELECT $1,$2,'ncsc-cyber-security','filler-' || n,'confirmed','assessment-a2',date_trunc('milliseconds', clock_timestamp()),$3 FROM generate_series(1,2000) n`,
            [example.scope.tenantId, example.scope.organisationId, SUBJECT]);
            expect((await capture(repository.confirmNcscAnswers(example.context, { assessmentId: 'assessment-a2', itemIds: [SECOND] }))).error.code).toBe('ncsc_quota_exceeded');
            // A replayed amend records no second event.
            await repository.amendNcscAssessment(example.context, amendCommand('assessment-a', 'assessment-a2', 2, 'age-1', [{ itemId: FIRST, optionId: 'no', rationale: null }]));
            expect((await ownerPool.query("SELECT count(*)::int AS n FROM nofries.dashboard_answer_events WHERE tenant_id=$1 AND kind='changed'", [example.scope.tenantId])).rows[0].n).toBe(1);
        });

        test('#948 extras: the trend gives the latest result of each NZ day on the current profile, oldest first', async () => {
            const example = await seed({ capacity: 5 });
            expect(await repository.readNcscLive(example.context, { view: 'trend' })).toEqual({ schemaVersion: 1, points: [] });
            await submitted(example);
            clock.advance(60 * 60 * 1000);
            await repository.amendNcscAssessment(example.context, amendCommand('assessment-a', 'assessment-a2', 2, 'trend-1', [{ itemId: FIRST, optionId: 'no', rationale: null }]));
            clock.advance(2 * 24 * 60 * 60 * 1000);
            await repository.amendNcscAssessment(example.context, amendCommand('assessment-a2', 'assessment-a3', 2, 'trend-2', [{ itemId: SECOND, optionId: 'no', rationale: null }]));
            const trend = await repository.readNcscLive(example.context, { view: 'trend' });
            // Same NZ day: only assessment-a2 (the later) of the first day; then assessment-a3.
            expect(trend.points.map(point => point.assessmentId)).toEqual(['assessment-a2', 'assessment-a3']);
            for (const point of trend.points) {
                expect(Object.keys(point).sort()).toEqual(['assessmentId', 'at', 'lower', 'upper']);
                expect(point.lower).toBeGreaterThanOrEqual(0); expect(point.upper).toBeGreaterThanOrEqual(point.lower); expect(point.upper).toBeLessThanOrEqual(100);
            }
            expect(trend.points[1].upper).toBeLessThan(trend.points[0].upper);
        });

        test('#1008: an editor reviews Not applicable answers of a submitted assessment; critical ones cannot be approved', async () => {
            const example = await seed({ capacity: 5 });
            const NETWORK = 'NF-NCSC-CC-NS-01-Q1', PATCHING = 'NF-NCSC-MCSS-PA-01-Q1';
            const responses = allResponses().map(row => [NETWORK, PATCHING].includes(row.itemId)
                ? { itemId: row.itemId, optionId: 'not_applicable', rationale: { text: 'Synthetic: outside the declared scope.' } } : row);
            await ready(example, 'assessment-a', responses);
            // Only a submitted assessment has answers to review.
            expect((await capture(repository.readNcscApplicability(example.context, { assessmentId: 'assessment-a' }))).error.code).toBe('ncsc_state_conflict');
            await repository.executeNcscAssessment(example.context, submitCommand('assessment-a', 1, 'submit-assessment-a'));
            const listed = await repository.readNcscApplicability(example.context, { assessmentId: 'assessment-a' });
            expect(listed.items.map(row => [row.itemId, row.approvable, row.review])).toEqual([[PATCHING, false, null], [NETWORK, true, null]]);
            expect(listed.items[0].rationale).toEqual({ text: 'Synthetic: outside the declared scope.' });
            expect((await capture(repository.decideNcscApplicability(example.context, { assessmentId: 'assessment-a', itemId: PATCHING, decision: 'approved' }))).error.code).toBe('ncsc_state_conflict');
            expect((await capture(repository.decideNcscApplicability(example.context, { assessmentId: 'assessment-a', itemId: FIRST, decision: 'approved' }))).error.code).toBe('ncsc_state_conflict');
            expect((await capture(repository.decideNcscApplicability(example.context, { assessmentId: 'missing', itemId: NETWORK, decision: 'approved' }))).error.code).toBe('ncsc_not_found');
            const rejected = await repository.decideNcscApplicability(example.context, { assessmentId: 'assessment-a', itemId: PATCHING, decision: 'rejected' });
            expect(rejected).toEqual({ schemaVersion: 1, action: 'applicability', assessmentId: 'assessment-a', itemId: PATCHING, decision: 'rejected', decidedAt: expect.any(String) });
            clock.advance(1000);
            await repository.decideNcscApplicability(example.context, { assessmentId: 'assessment-a', itemId: NETWORK, decision: 'rejected' });
            clock.advance(1000);
            const approved = await repository.decideNcscApplicability(example.context, { assessmentId: 'assessment-a', itemId: NETWORK, decision: 'approved' });
            const reviewed = await repository.readNcscApplicability(example.context, { assessmentId: 'assessment-a' });
            expect(reviewed.items.map(row => [row.itemId, row.review])).toEqual([
                [PATCHING, { decision: 'rejected', decidedAt: rejected.decidedAt, decidedByYou: true }],
                [NETWORK, { decision: 'approved', decidedAt: approved.decidedAt, decidedByYou: true }]]);
            // Who decided and when is kept, history included.
            const rows = (await ownerPool.query('SELECT item_id, decision, decided_by FROM nofries.dashboard_applicability_reviews WHERE tenant_id=$1 ORDER BY decided_at',
                [example.scope.tenantId])).rows;
            expect(rows).toEqual([{ item_id: PATCHING, decision: 'rejected', decided_by: SUBJECT }, { item_id: NETWORK, decision: 'rejected', decided_by: SUBJECT },
                { item_id: NETWORK, decision: 'approved', decided_by: SUBJECT }]);
        });

        test('#1008 step 2: with the review flag on, an amend scores approved Not applicable answers, carries them on, and returns rejected ones to I don\'t know', () => withV2Flag(async () => {
            const flag = process.env.NOFRIES_NA_REVIEW_ENABLED;
            process.env.NOFRIES_NA_REVIEW_ENABLED = 'true';
            // The database stamps reviews with its own clock, so this case runs on real time.
            clock.set(new Date().toISOString());
            try {
                const both = bothProfiles(), example = await seed({ capacity: 5, profileRefs: both.profileRefs });
                const NETWORK = 'NF-NCSC-CC-NS-01-Q1', SUPPORT = 'NF-NCSC-CC-SU-01-Q1', PATCHING = 'NF-NCSC-MCSS-PA-01-Q1';
                const reason = { text: 'Synthetic: outside the declared scope.' };
                const responses = both.NCSC_V2_CONTEXT.questionIds.map(itemId => [NETWORK, SUPPORT, PATCHING].includes(itemId)
                    ? { itemId, optionId: 'not_applicable', rationale: reason } : { itemId, optionId: 'unknown', rationale: null });
                await both.submitOn(example, both.NCSC_V2_CONTEXT, 'assessment-a', responses);
                const decide = (itemId, decision) => both.echo.decideNcscApplicability(example.context, { assessmentId: 'assessment-a', itemId, decision });
                const approved = await decide(NETWORK, 'approved');
                await decide(SUPPORT, 'approved');
                await decide(PATCHING, 'rejected');
                // Reviews are stamped by the database clock; the seal comes after them.
                clock.set(new Date(Date.now() + 60000).toISOString());
                const context = await createContext(example.scope, clock);
                const before = await assessmentRows(example.scope);
                const RISK = 'NF-NCSC-MCSS-RM-01-Q1';
                const amend = (source, target, key, changes, repository = both.echo) => repository.amendNcscAssessment(context,
                    amendCommand(source, target, 2, key, changes));
                // Giving the rejected answer its rejected reason again blocks the change, and nothing is written.
                await expect(amend('assessment-a', 'assessment-a2', 'blocked', [{ itemId: RISK, optionId: 'no', rationale: null },
                    { itemId: PATCHING, optionId: 'not_applicable', rationale: reason }]))
                    .rejects.toMatchObject({ code: 'ncsc_not_applicable_rejected', statusCode: 409 });
                expect(await assessmentRows(example.scope)).toEqual(before);
                expect(await successions(example.scope)).toEqual([]);
                // A change elsewhere: NETWORK is scored as approved, SUPPORT has a new reason so it is a new
                // claim, and the rejected PATCHING answer goes back to needing an answer, as I don't know.
                const changes = [{ itemId: SUPPORT, optionId: 'not_applicable', rationale: { text: 'Synthetic: a different reason.' } }];
                const result = await amend('assessment-a', 'assessment-a2', 'sealed', changes);
                const atoms = new Map(result.assessment.submission.evaluation.atoms.map(atom => [atom.itemId, atom]));
                expect(atoms.get(NETWORK)).toMatchObject({ responseOrigin: 'approved_not_applicable', applicable: false });
                expect(atoms.get(SUPPORT)).toMatchObject({ responseOrigin: 'claimed_not_applicable', applicable: true });
                expect(result.assessment.responses.find(row => row.itemId === PATCHING)).toEqual({ itemId: PATCHING, optionId: 'unknown', rationale: null });
                expect(result.assessment.submission.evaluation.countsCompletion).toMatchObject({ approvedNotApplicableAtoms: 1, claimedNotApplicableAtoms: 1 });
                const storedInput = async assessmentId => (await ownerPool.query(`SELECT payload FROM nofries.dashboard_ncsc_assessment_revisions
                    WHERE tenant_id=$1 AND assessment_id=$2 AND revision=2`, [example.scope.tenantId, assessmentId])).rows[0].payload.submission.input;
                const decisionsOf = async assessmentId => (await storedInput(assessmentId)).atomInputs
                    .filter(row => row.applicabilityDecision).map(row => row.applicabilityDecision);
                // The sealed input records who approved and when; nothing else in the version changes shape.
                const sealedDecisions = await decisionsOf('assessment-a2');
                expect(sealedDecisions).toEqual([expect.objectContaining({ itemId: NETWORK, status: 'approved', approvedBy: SUBJECT,
                    approvedAt: approved.decidedAt, assessmentId: 'assessment-a2', decisionId: expect.stringMatching(/^na-review-[a-f0-9]{64}$/) })]);
                // Re-read and replay verify the sealed result from the stored version; the source result is unchanged.
                expect((await both.echo.readNcscAssessment(context, { assessmentId: 'assessment-a2' })).assessment).toEqual(result.assessment);
                expect(await amend('assessment-a', 'assessment-a2', 'sealed', changes)).toEqual(result);
                expect((await both.echo.readNcscAssessment(context, { assessmentId: 'assessment-a' })).assessment.submission.evaluation
                    .countsCompletion).toMatchObject({ approvedNotApplicableAtoms: 0, claimedNotApplicableAtoms: 3 });
                // The approval carries on through the next change while the answer keeps its reason.
                const next = await amend('assessment-a2', 'assessment-a3', 'next', [{ itemId: RISK, optionId: 'no', rationale: null }]);
                expect(next.assessment.submission.evaluation.countsCompletion).toMatchObject({ approvedNotApplicableAtoms: 1, claimedNotApplicableAtoms: 1 });
                expect((await decisionsOf('assessment-a3')).map(row => [row.itemId, row.decisionId, row.approvedAt]))
                    .toEqual([[NETWORK, sealedDecisions[0].decisionId, approved.decidedAt]]);
                // With the flag off, reviews change nothing.
                delete process.env.NOFRIES_NA_REVIEW_ENABLED;
                const off = makeRepository(database, { ...adapters, resolveSubmissionQuota: selection => ({
                    ...adapters.resolveSubmissionQuota(selection), profileRef: clone(selection.profileRef) }) });
                const plain = await amend('assessment-a3', 'assessment-a4', 'flag-off', [{ itemId: RISK, optionId: 'yes', rationale: null }], off);
                expect(plain.assessment.submission.evaluation.countsCompletion).toMatchObject({ approvedNotApplicableAtoms: 0, claimedNotApplicableAtoms: 2 });
                expect(await decisionsOf('assessment-a4')).toEqual([]);
            } finally { if (flag === undefined) delete process.env.NOFRIES_NA_REVIEW_ENABLED; else process.env.NOFRIES_NA_REVIEW_ENABLED = flag; }
        }));

        test('#948 extras: another profile\'s later result on the same day does not hide that day from the trend', () => withV2Flag(async () => {
            const both = bothProfiles();
            const example = await seed({ capacity: 5, profileRefs: both.profileRefs });
            await both.submitOn(example, both.ACCEPTED_NCSC_CONTEXT, 'assessment-a', allResponses());
            clock.advance(60 * 60 * 1000);
            await both.submitOn(example, both.NCSC_V2_CONTEXT, 'assessment-v2',
                both.NCSC_V2_CONTEXT.questionIds.map(itemId => ({ itemId, optionId: 'unknown', rationale: null })));
            clock.advance(2 * 24 * 60 * 60 * 1000);
            await both.echo.amendNcscAssessment(example.context, amendCommand('assessment-a', 'assessment-a2', 2, 'trend-profile', [{ itemId: FIRST, optionId: 'no', rationale: null }]));
            const trend = await both.echo.readNcscLive(example.context, { view: 'trend' });
            expect(trend.points.map(point => point.assessmentId)).toEqual(['assessment-a', 'assessment-a2']);
        }));

        test('#948 extras: confirming or amending needs the product to list the assessment\'s own profile', () => withV2Flag(async () => {
            const both = bothProfiles();
            const example = await seed({ capacity: 5, profileRefs: both.profileRefs });
            await both.submitOn(example, both.ACCEPTED_NCSC_CONTEXT, 'assessment-a', allResponses());
            // The product now lists only v2: the accepted assessment can still be read, not written.
            const entitlement = clone(example.state.entitlementState); entitlement.revision++;
            const old = entitlement.grants.find(grant => grant.grantId === 'synthetic-product');
            const renewed = { ...clone(old), grantId: 'synthetic-product-v2', agreementRef: 'synthetic-v2-order',
                validFrom: new Date(Date.parse(old.validFrom) + 1).toISOString(),
                frameworks: old.frameworks.filter(row => row.version === both.NCSC_V2_CONTEXT.profileRef.profileVersion) };
            expect(renewed.frameworks).toHaveLength(1);
            old.status = 'revoked'; entitlement.grants.push(renewed);
            entitlement.grants.sort((a, b) => a.grantId < b.grantId ? -1 : 1);
            await changeAuthority(example, 'entitlement.update', entitlement);
            clock.advance(1000);
            const context = await createContext(example.scope, clock);
            const before = await assessmentRows(example.scope);
            await expect(both.echo.confirmNcscAnswers(context, { assessmentId: 'assessment-a', itemIds: [FIRST] }))
                .rejects.toMatchObject({ code: 'ncsc_access_denied', statusCode: 403 });
            await expect(both.echo.amendNcscAssessment(context, amendCommand('assessment-a', 'assessment-a2', 2, 'unlisted', [{ itemId: FIRST, optionId: 'no', rationale: null }])))
                .rejects.toMatchObject({ code: 'ncsc_access_denied', statusCode: 403 });
            expect(await assessmentRows(example.scope)).toEqual(before);
            expect((await ownerPool.query('SELECT count(*)::integer AS count FROM nofries.dashboard_answer_events WHERE tenant_id=$1', [example.scope.tenantId])).rows[0].count).toBe(0);
        }));

        test('lists closed summaries with deterministic bounded keyset pages', async () => {
            const example = await seed();
            for (const id of ['assessment-b', 'assessment-A', 'assessment-a']) await repository.executeNcscAssessment(example.context, createCommand(id));
            const first = await repository.listNcscAssessments(example.context, { limit: 2, afterAssessmentId: null });
            expect(first.assessments.map(row => row.assessmentId)).toEqual(['assessment-A', 'assessment-a']);
            expect(first.nextAfterAssessmentId).toBe('assessment-a');
            const second = await repository.listNcscAssessments(example.context, { limit: 2, afterAssessmentId: first.nextAfterAssessmentId });
            expect(second.assessments.map(row => row.assessmentId)).toEqual(['assessment-b']);
            expect(second.nextAfterAssessmentId).toBeNull();
            first.assessments.forEach(row => expect(Object.keys(row).sort()).toEqual([
                'assessmentId', 'moduleId', 'profileRef', 'status', 'revision', 'revisionSha256', 'createdAt', 'updatedAt', 'progress', 'scopePopulation'
            ].sort()));
        });

        test('rejects runtime history rewrites/deletion/truncation and foreign or missing revision references', async () => {
            const example = await seed(); await ready(example);
            for (const table of NCSC_TABLES) {
                for (const operation of ['DELETE', 'TRUNCATE', ...(table === 'dashboard_ncsc_assessments' ? [] : ['UPDATE'])]) {
                    const sql = operation === 'DELETE' ? `DELETE FROM nofries.${table}` : operation === 'TRUNCATE'
                        ? `TRUNCATE nofries.${table}` : `UPDATE nofries.${table} SET schema_version=1`;
                    await expect(rawTransaction(example.scope, client => client.query(sql))).rejects.toMatchObject({ code: '42501' });
                }
            }
            await expect(rawTransaction(example.scope, client => client.query('UPDATE nofries.dashboard_ncsc_assessments SET revision=2,payload_sha256=$1', ['f'.repeat(64)])))
                .rejects.toMatchObject({ code: '23503' });
            await expect(rawTransaction(example.scope, client => client.query('UPDATE nofries.dashboard_ncsc_assessments SET assessment_id=$1', ['missing-assessment'])))
                .rejects.toMatchObject({ code: '23503' });
            const original = (await assessmentRows(example.scope)).dashboard_ncsc_assessment_revisions[0];
            for (const kind of ['missing-parent', 'revision-jump', 'wrong-owner', 'over-bound']) {
                const candidate = clone(original); candidate.assessment_id = `constraint-${kind}`;
                candidate.payload.assessmentId = candidate.assessment_id; candidate.payload.state.assessmentId = candidate.assessment_id;
                candidate.revision = 1; candidate.payload.revision = 1; candidate.payload.state.revision = 1;
                candidate.parent_revision = 0; candidate.parent_sha256 = 'f'.repeat(64);
                if (kind === 'revision-jump') candidate.parent_revision = 2;
                if (kind === 'wrong-owner') candidate.payload.tenantId = 'foreign-tenant';
                if (kind === 'over-bound') candidate.revision = candidate.payload.revision = candidate.payload.state.revision = 129;
                const columns = Object.keys(candidate);
                await expect(rawTransaction(example.scope, client => client.query(
                    `INSERT INTO nofries.dashboard_ncsc_assessment_revisions (${columns.map(quoteIdentifier).join(',')}) VALUES (${columns.map((_, index) => `$${index + 1}`).join(',')})`,
                    columns.map(column => candidate[column])))).rejects.toMatchObject({ code: kind === 'missing-parent' ? '23503' : '23514' });
            }
        });

        test('serializes stale concurrent saves and returns one revision conflict', async () => {
            const example = await seed(); await repository.executeNcscAssessment(example.context, createCommand());
            const results = await Promise.all([saveCommand('assessment-a', 0, 'save-left'), saveCommand('assessment-a', 0, 'save-right')]
                .map(command => capture(repository.executeNcscAssessment(example.context, command))));
            expect(results.filter(row => row.ok)).toHaveLength(1);
            expect(results.find(row => !row.ok).error.code).toBe('ncsc_revision_conflict');
            expect((await assessmentRows(example.scope)).dashboard_ncsc_assessment_revisions).toHaveLength(2);
        });

        test('concurrent identical submission retries preserve one result, one receipt and one charge', async () => {
            const example = await seed({ capacity: 1 }); await ready(example);
            const request = submitCommand();
            const results = await Promise.all([repository.executeNcscAssessment(example.context, request), repository.executeNcscAssessment(example.context, request)]);
            expect(results[1]).toEqual(results[0]);
            expect((await usageOf(example.scope))).toMatchObject({ revision: 1, counters: { assessment_runs: 1 } });
            expect((await assessmentRows(example.scope)).dashboard_ncsc_assessment_receipts).toHaveLength(3);
            expect(adapters.policySelections).toHaveLength(1);
        });

        // #1580: checks are live, so concurrent submissions past the recorded capacity both commit and are each counted once.
        test('two concurrent submissions past the recorded capacity both commit and are each counted', async () => {
            const example = await seed({ capacity: 1 }); await ready(example, 'assessment-a'); await ready(example, 'assessment-b');
            const results = await Promise.all(['assessment-a', 'assessment-b'].map(id => capture(repository.executeNcscAssessment(example.context, submitCommand(id)))));
            expect(results.filter(row => row.ok)).toHaveLength(2);
            expect((await usageOf(example.scope)).counters.assessment_runs).toBe(2);
            expect((await assessmentRows(example.scope)).dashboard_ncsc_assessment_revisions).toHaveLength(6);
        });

        test('original submission replays after later charges and agreement renewal without selecting or charging the new grant', async () => {
            const example = await seed({ capacity: 3 }); await ready(example);
            const original = await repository.executeNcscAssessment(example.context, submitCommand());
            await ready(example, 'assessment-b'); await repository.executeNcscAssessment(example.context, submitCommand('assessment-b'));
            const entitlement = clone(example.state.entitlementState); entitlement.revision++;
            const old = entitlement.grants.find(grant => grant.grantId === 'synthetic-product');
            const renewed = { ...clone(old), grantId: 'synthetic-product-renewed', agreementRef: 'synthetic-renewal-order',
                validFrom: new Date(Date.parse(old.validFrom) + 1).toISOString() }; // A new product needs its own start.
            old.status = 'revoked'; entitlement.grants.push(renewed);
            entitlement.grants.sort((a, b) => a.grantId < b.grantId ? -1 : 1);
            await changeAuthority(example, 'entitlement.update', entitlement);
            clock.advance(1000);
            const context = await createContext(example.scope, clock);
            const before = await assessmentRows(example.scope), selections = adapters.policySelections.length;
            expect(await repository.executeNcscAssessment(context, submitCommand())).toEqual(original);
            expect(adapters.policySelections).toHaveLength(selections);
            expect(await assessmentRows(example.scope)).toEqual(before);
            expect((await usageOf(example.scope)).counters.assessment_runs).toBe(2);
            const counters = before.dashboard_usage.find(row => row.grant_id === 'synthetic-product-renewed').payload.counters;
            expect(counters.assessment_runs).toBe(0);
        });

        test('validates the complete bounded history and accepts submission revision 128 while rejecting another write', async () => {
            const example = await seed(), scope = { ...example.scope, assessmentId: 'ceiling-assessment' };
            const intent = command => ({ ...scope, actorSubjectKey: SUBJECT, action: command.action,
                expectedRevision: command.expectedRevision, payload: command.payload });
            let previous = ncscStore.makeVersion(intent(createCommand()), 'ceiling-create', null, example.state.tenantAggregate, NOW);
            const client = await ownerPool.connect();
            try {
                await client.query('BEGIN');
                await ncscStore.appendVersion(client, previous);
                for (let revision = 1; revision <= 127; revision++) {
                    const responses = revision === 1 ? allResponses() : allResponses().slice(0, 1);
                    const next = ncscStore.makeVersion(intent(saveCommand('ceiling-assessment', revision - 1, `ceiling-${revision}`, responses)),
                        `ceiling-${revision}`, previous, example.state.tenantAggregate, NOW);
                    await ncscStore.appendVersion(client, next); previous = next;
                }
                await client.query('INSERT INTO nofries.dashboard_ncsc_assessments (tenant_id,organisation_id,assessment_id,schema_version,revision,payload_sha256) VALUES ($1,$2,$3,1,127,$4)',
                    [scope.tenantId, scope.organisationId, scope.assessmentId, previous.revisionSha256]);
                await client.query('COMMIT');
            } finally { await client.query('ROLLBACK'); client.release(); }
            await expect(repository.executeNcscAssessment(example.context, saveCommand('ceiling-assessment', 127, 'over-save')))
                .rejects.toMatchObject({ code: 'ncsc_state_conflict' });
            const request = submitCommand('ceiling-assessment', 127, 'last-submit');
            const submitted = await repository.executeNcscAssessment(example.context, request);
            expect(submitted.assessment).toMatchObject({ revision: 128, status: 'submitted', submission: { revision: 128 } });
            expect(await repository.executeNcscAssessment(example.context, request)).toEqual(submitted);
            const before = await assessmentRows(example.scope);
            await expect(repository.executeNcscAssessment(example.context, submitCommand('ceiling-assessment', 128, 'over-bound')))
                .rejects.toMatchObject({ code: 'ncsc_state_conflict' });
            expect(await assessmentRows(example.scope)).toEqual(before);
            expect(before.dashboard_ncsc_assessment_revisions).toHaveLength(129);
            expect((await usageOf(example.scope)).counters.assessment_runs).toBe(1);
        }, 60000);

        test.each(['membership', 'entitlement', 'flags', 'organisation', 'advisor'])('current %s revocation ordered by the tenant fence denies waiting assessment writes', async kind => {
            const example = await seed(kind === 'advisor' ? { role: 'fractional_advisor', service: true } : {});
            let pending;
            await holdingTenant(example.scope, async blocker => {
                pending = capture(repository.executeNcscAssessment(example.context, createCommand()));
                await waitForBlockedTenantQuery();
                if (kind === 'membership') {
                    const member = applyMembershipCommand(example.state.membershipState, example.state.tenantAggregate,
                        { ...example.scope, expectedRevision: example.state.membershipState.revision, actorSubjectKey: SUBJECT,
                            now: NOW, action: 'remove', payload: { membershipId: 'synthetic-membership' } });
                    await updatePayload(blocker, 'dashboard_membership_states', example.scope, member);
                } else if (kind === 'entitlement') {
                    const entitlement = clone(example.state.entitlementState); entitlement.revision++; entitlement.grants[0].status = 'revoked';
                    await updatePayload(blocker, 'dashboard_entitlement_states', example.scope, entitlement);
                } else if (kind === 'flags') {
                    const flags = clone(example.state.flags); flags.revision++; flags.enabled.cyber_security = false;
                    await updatePayload(blocker, 'dashboard_feature_flags', example.scope, flags);
                } else if (kind === 'organisation') {
                    const organisation = clone(example.state.tenantAggregate.organisations[0]); organisation.revision++; organisation.recordStatus = 'suspended';
                    await updatePayload(blocker, 'dashboard_organisations', example.scope, organisation);
                } else {
                    const assignment = clone(example.state.advisorAssignments[0]); assignment.revision++; assignment.status = 'revoked';
                    await blocker.query('UPDATE nofries.dashboard_advisor_assignments SET revision=$3,status=$4,payload=$5::jsonb WHERE tenant_id=$1 AND organisation_id=$2',
                        [example.scope.tenantId, example.scope.organisationId, assignment.revision, assignment.status, JSON.stringify(assignment)]);
                }
                await blocker.query('COMMIT');
            });
            const result = await pending;
            expect(result.ok).toBe(false); expect(result.error.code).toBe('ncsc_access_denied');
            expect((await assessmentRows(example.scope)).dashboard_ncsc_assessments).toEqual([]);
        });

        test('advisor-only access requires the explicitly purchased active advisory service on first execution and retry', async () => {
            const absent = await seed({ role: 'fractional_advisor' });
            await expect(repository.executeNcscAssessment(absent.context, createCommand())).rejects.toMatchObject({ code: 'ncsc_access_denied' });
            const example = await seed({ role: 'fractional_advisor', service: true });
            const request = createCommand(); await repository.executeNcscAssessment(example.context, request);
            const entitlement = clone(example.state.entitlementState); entitlement.revision++;
            entitlement.grants.find(grant => grant.code === 'fractional_advisory').status = 'revoked';
            await changeAuthority(example, 'entitlement.update', entitlement);
            await expect(repository.executeNcscAssessment(example.context, request)).rejects.toMatchObject({ code: 'ncsc_access_denied' });
            expect((await assessmentRows(example.scope)).dashboard_ncsc_assessment_receipts).toHaveLength(1);
        });

        test('a product passing its recorded end during a lock wait or awaited writes is not denied', async () => {
            // Accounts do not expire: both crossings used to refuse with ncsc_access_denied.
            const expires = '2026-09-07T09:01:00.000Z';
            const example = await seed({ grantEndsAt: expires });
            let pending;
            await holdingTenant(example.scope, async blocker => {
                pending = capture(repository.executeNcscAssessment(example.context, createCommand()));
                await waitForBlockedTenantQuery(); clock.set(expires); await blocker.query('COMMIT');
            });
            expect((await pending).error).toBeUndefined();
            await repository.executeNcscAssessment(example.context, saveCommand());
            const expiring = interceptQuery(async (sql, params, query) => {
                const result = await query();
                if (sql.startsWith('INSERT INTO nofries.dashboard_ncsc_assessment_receipts')) clock.set(expires);
                return result;
            });
            expect((await makeRepository(expiring).executeNcscAssessment(example.context, submitCommand())).assessment.status).toBe('submitted');
            expect((await usageOf(example.scope)).counters.assessment_runs).toBe(1);
        });

        test('a recorded product end passing during COMMIT neither rewrites the committed response nor blocks its replay', async () => {
            const expires = '2026-09-07T09:01:00.000Z', example = await seed({ grantEndsAt: expires }); await ready(example);
            const expiresAtCommit = { withTenantTransaction: (tenantId, work) => database.withTenantTransaction(tenantId, async tx => {
                const result = await work(tx); clock.set(expires); return result;
            }) };
            const result = await makeRepository(expiresAtCommit).executeNcscAssessment(example.context, submitCommand());
            expect(result.assessment.status).toBe('submitted');
            expect((await usageOf(example.scope)).counters.assessment_runs).toBe(1);
            expect((await repository.executeNcscAssessment(example.context, submitCommand())).assessment.status).toBe('submitted');
            expect((await usageOf(example.scope)).counters.assessment_runs).toBe(1); // Replay is not charged again.
        });

        test('a first submission cannot charge an expired grant when a future zero-quota grant activates during receipt I/O', async () => {
            const expires = '2026-09-07T09:01:00.000Z', example = await seed({ grantEndsAt: expires });
            await ready(example);
            const entitlement = clone(example.state.entitlementState); entitlement.revision++;
            const original = entitlement.grants.find(grant => grant.grantId === 'synthetic-product');
            entitlement.grants.push({ ...clone(original), grantId: 'synthetic-product-renewed',
                agreementRef: 'synthetic-future-zero-quota', validFrom: expires,
                validUntil: '2026-09-08T09:00:00.000Z',
                limits: { ...original.limits, assessment_runs: 0 } });
            entitlement.grants.sort((a, b) => a.grantId < b.grantId ? -1 : 1);
            await changeAuthority(example, 'entitlement.update', entitlement);
            const before = await assessmentRows(example.scope);
            const rollover = interceptQuery(async (sql, params, query) => {
                const result = await query();
                if (sql.startsWith('INSERT INTO nofries.dashboard_ncsc_assessment_receipts')) clock.set(expires);
                return result;
            });
            await expect(makeRepository(rollover).executeNcscAssessment(example.context, submitCommand()))
                .rejects.toMatchObject({ code: 'ncsc_access_denied', statusCode: 403 });
            expect(await assessmentRows(example.scope)).toEqual(before);
            expect(adapters.events).toEqual([]);
            expect((await usageOf(example.scope)).counters.assessment_runs).toBe(0);
        });

        test.each(['version', 'head', 'usage', 'receipt'])('failure after the %s write rolls back history, head, charge and receipt together', async boundary => {
            const example = await seed(); await ready(example); const before = await assessmentRows(example.scope);
            const patterns = { version: 'INSERT INTO nofries.dashboard_ncsc_assessment_revisions', head: 'UPDATE nofries.dashboard_ncsc_assessments',
                usage: 'UPDATE nofries.dashboard_usage', receipt: 'INSERT INTO nofries.dashboard_ncsc_assessment_receipts' };
            let injected = false;
            const broken = interceptQuery(async (sql, params, query) => {
                const result = await query();
                if (sql.startsWith(patterns[boundary])) { injected = true; throw new Error('synthetic private database sentinel'); }
                return result;
            });
            await expect(makeRepository(broken).executeNcscAssessment(example.context, submitCommand())).rejects.toMatchObject({ code: 'ncsc_unavailable', message: 'ncsc_unavailable' });
            expect(injected).toBe(true); expect(await assessmentRows(example.scope)).toEqual(before);
        });

        test.each(['postgres_commit_failed', 'postgres_rollback_failed'].flatMap(code =>
            ['committed', 'not-committed', 'reconciliation-unavailable'].map(mode => [code, mode])))
        ('reconciles %s without a second mutation: %s', async (errorCode, mode) => {
            const example = await seed(); await ready(example); let calls = 0;
            const uncertain = { withTenantTransaction: async (tenantId, work) => {
                if (++calls === 1) {
                    if (mode !== 'not-committed') await database.withTenantTransaction(tenantId, work);
                    throw new PostgresDatabaseError(errorCode);
                }
                if (mode === 'reconciliation-unavailable') throw new PostgresDatabaseError('postgres_connection_failed');
                return database.withTenantTransaction(tenantId, work);
            } };
            const attempt = await capture(makeRepository(uncertain).executeNcscAssessment(example.context, submitCommand()));
            expect(calls).toBe(2);
            if (mode === 'committed') expect(attempt.ok).toBe(true);
            else { expect(attempt.ok).toBe(false); expect(attempt.error.code).toBe('ncsc_outcome_ambiguous'); }
            expect((await usageOf(example.scope)).counters.assessment_runs).toBe(mode === 'not-committed' ? 0 : 1);
            const result = await repository.executeNcscAssessment(example.context, submitCommand());
            if (attempt.ok) expect(result).toEqual(attempt.value);
            expect((await assessmentRows(example.scope)).dashboard_ncsc_assessment_receipts).toHaveLength(3);
            expect((await usageOf(example.scope)).counters.assessment_runs).toBe(1);
        });

        test('read sink failures and read COMMIT failures return unavailable without mutation reconciliation', async () => {
            const example = await seed(); await ready(example); const before = await assessmentRows(example.scope);
            const brokenAudit = createNcscAdapters(clock, { writeEvent: async () => { throw new Error('synthetic private audit sentinel'); } });
            await expect(makeRepository(database, brokenAudit).readNcscAssessment(example.context, { assessmentId: 'assessment-a' }))
                .rejects.toMatchObject({ code: 'ncsc_unavailable', message: 'ncsc_unavailable' });
            for (const listing of [false, true]) {
                let calls = 0;
                const uncertainRead = { withTenantTransaction: async (tenantId, work) => {
                    calls++; await database.withTenantTransaction(tenantId, work); throw new PostgresDatabaseError('postgres_commit_failed');
                } };
                const repo = makeRepository(uncertainRead);
                await expect(listing ? repo.listNcscAssessments(example.context, { limit: 2, afterAssessmentId: null })
                    : repo.readNcscAssessment(example.context, { assessmentId: 'assessment-a' })).rejects.toMatchObject({ code: 'ncsc_unavailable' });
                expect(calls).toBe(1);
            }
            expect(await assessmentRows(example.scope)).toEqual(before);
        });

        test('a read whose awaited audit sink crosses the recorded product end still returns its assessment', async () => {
            const expires = '2026-09-07T09:01:00.000Z', example = await seed({ grantEndsAt: expires }); await ready(example);
            const before = await assessmentRows(example.scope);
            const expiringAudit = createNcscAdapters(clock, { writeEvent: async () => { await Promise.resolve(); clock.set(expires); } });
            const read = await makeRepository(database, expiringAudit).readNcscAssessment(example.context, { assessmentId: 'assessment-a' });
            expect(read.assessment.assessmentId).toBe('assessment-a'); // Accounts do not expire.
            expect(await assessmentRows(example.scope)).toEqual(before);
        });

        test.each(['olderRevision', 'sameRevisionCounter', 'laterRevisionCounter'])('rejects a mixed restore whose usage is behind the committed charge: %s', async mode => {
            const example = await seed(); await ready(example); const beforeUsage = await usageOf(example.scope);
            await repository.executeNcscAssessment(example.context, submitCommand());
            const usage = mode === 'olderRevision' ? beforeUsage : await usageOf(example.scope);
            usage.counters.assessment_runs = 0; if (mode === 'laterRevisionCounter') usage.revision++;
            await updatePayload(ownerPool, 'dashboard_usage', example.scope, usage);
            const corrupted = await assessmentRows(example.scope);
            await expect(repository.executeNcscAssessment(example.context, submitCommand())).rejects.toMatchObject({ code: 'ncsc_unavailable' });
            expect(await assessmentRows(example.scope)).toEqual(corrupted);
        });

        test('a restore missing the original usage grant cannot manufacture a zero counter or replay success', async () => {
            const example = await seed(); await ready(example); await repository.executeNcscAssessment(example.context, submitCommand());
            await ownerPool.query('DELETE FROM nofries.dashboard_usage WHERE tenant_id=$1 AND organisation_id=$2',
                [example.scope.tenantId, example.scope.organisationId]);
            const corrupted = await assessmentRows(example.scope);
            await expect(repository.executeNcscAssessment(example.context, submitCommand())).rejects.toMatchObject({ code: 'ncsc_unavailable' });
            expect(await assessmentRows(example.scope)).toEqual(corrupted);
        });

        test('rejects a receipt ahead of its restored head and an altered version with unchanged digest without repair', async () => {
            const example = await seed(); await ready(example); await repository.executeNcscAssessment(example.context, submitCommand());
            const rows = await assessmentRows(example.scope), versions = rows.dashboard_ncsc_assessment_revisions;
            await ownerPool.query('UPDATE nofries.dashboard_ncsc_assessments SET revision=$3,payload_sha256=$4 WHERE tenant_id=$1 AND organisation_id=$2',
                [example.scope.tenantId, example.scope.organisationId, 1, versions[1].payload_sha256]);
            let corrupted = await assessmentRows(example.scope);
            await expect(repository.executeNcscAssessment(example.context, submitCommand())).rejects.toMatchObject({ code: 'ncsc_unavailable' });
            expect(await assessmentRows(example.scope)).toEqual(corrupted);
            await ownerPool.query('UPDATE nofries.dashboard_ncsc_assessments SET revision=$3,payload_sha256=$4 WHERE tenant_id=$1 AND organisation_id=$2',
                [example.scope.tenantId, example.scope.organisationId, 2, versions[2].payload_sha256]);
            const payload = clone(versions[1].payload); payload.scopePopulation.body.description = 'Altered synthetic population';
            await ownerPool.query('UPDATE nofries.dashboard_ncsc_assessment_revisions SET payload=$3::jsonb WHERE tenant_id=$1 AND organisation_id=$2 AND revision=1',
                [example.scope.tenantId, example.scope.organisationId, JSON.stringify(payload)]);
            corrupted = await assessmentRows(example.scope);
            await expect(repository.readNcscAssessment(example.context, { assessmentId: 'assessment-a' })).rejects.toMatchObject({ code: 'ncsc_unavailable' });
            expect(await assessmentRows(example.scope)).toEqual(corrupted);
        });

        test('rejects a fully rehashed receipt redirected to another valid retained ancestor', async () => {
            const example = await seed(); await ready(example);
            await repository.executeNcscAssessment(example.context, saveCommand('assessment-a', 1, 'save-b', allResponses('partial')));
            const rows = await assessmentRows(example.scope);
            const first = rows.dashboard_ncsc_assessment_receipts.find(row => row.idempotency_key === 'save-a');
            const later = rows.dashboard_ncsc_assessment_receipts.find(row => row.idempotency_key === 'save-b');
            const payload = clone(first.payload);
            for (const key of ['resultRevision', 'versionSha256', 'predecessorSha256', 'result', 'resultSha256']) payload[key] = clone(later.payload[key]);
            payload.resultSha256 = hashNcscRecord('result', payload.result);
            await ownerPool.query('UPDATE nofries.dashboard_ncsc_assessment_receipts SET result_revision=$4,version_sha256=$5,result_sha256=$6,payload=$7::jsonb WHERE tenant_id=$1 AND organisation_id=$2 AND idempotency_key=$3',
                [example.scope.tenantId, example.scope.organisationId, 'save-a', payload.resultRevision, payload.versionSha256, payload.resultSha256, JSON.stringify(payload)]);
            const corrupted = await assessmentRows(example.scope);
            await expect(repository.executeNcscAssessment(example.context, saveCommand())).rejects.toMatchObject({ code: 'ncsc_unavailable' });
            expect(await assessmentRows(example.scope)).toEqual(corrupted);
        });

        test.each(['reopen-after-submit', 'changed-answers-at-submit'])
        ('rejects a hash-valid, SQL-shaped restored history with an impossible lifecycle: %s', async kind => {
            const example = await seed(); await ready(example);
            if (kind === 'reopen-after-submit') await repository.executeNcscAssessment(example.context, submitCommand());
            const rows = (await assessmentRows(example.scope)).dashboard_ncsc_assessment_revisions;
            const version = row => ({ envelope: clone(row.payload), revisionSha256: row.payload_sha256,
                parentRevision: row.parent_revision, parentSha256: row.parent_sha256 });
            const first = version(rows[0]), saved = version(rows[1]);
            const scope = { ...example.scope, assessmentId: 'assessment-a' };
            let impossible;
            if (kind === 'reopen-after-submit') {
                impossible = clone(saved);
                impossible.envelope.revision = impossible.envelope.state.revision = 3;
                impossible.parentRevision = 2; impossible.parentSha256 = rows[2].payload_sha256;
                impossible.revisionSha256 = hashNcscRecord('version', impossible.envelope);
            } else {
                const alternative = ncscStore.makeVersion({ ...scope, actorSubjectKey: SUBJECT,
                    action: 'save', expectedRevision: 0, payload: { responses: allResponses('no') } },
                'alternative-save', first, example.state.tenantAggregate, NOW);
                impossible = ncscStore.makeVersion({ ...scope, actorSubjectKey: SUBJECT,
                    action: 'submit', expectedRevision: 1, payload: {} },
                'alternative-submit', alternative, example.state.tenantAggregate, NOW);
                // The exact SQL parent exists, but it did not supply these answers.
                impossible.parentSha256 = saved.revisionSha256;
            }
            const client = await ownerPool.connect();
            try {
                await client.query('BEGIN');
                await ncscStore.appendVersion(client, impossible);
                await client.query('UPDATE nofries.dashboard_ncsc_assessments SET revision=$4,payload_sha256=$5 WHERE tenant_id=$1 AND organisation_id=$2 AND assessment_id=$3',
                    [scope.tenantId, scope.organisationId, scope.assessmentId, impossible.envelope.revision, impossible.revisionSha256]);
                await client.query('COMMIT');
            } finally { await client.query('ROLLBACK'); client.release(); }
            const corrupted = await assessmentRows(example.scope);
            await expect(repository.readNcscAssessment(example.context, { assessmentId: scope.assessmentId }))
                .rejects.toMatchObject({ code: 'ncsc_unavailable' });
            expect(await assessmentRows(example.scope)).toEqual(corrupted);
        });

        test('restores complete canonical authority, history, quota and original results into a fresh database and restricted pool', async () => {
            const example = await seed({ role: 'fractional_advisor', service: true });
            const responses = allResponses(); responses[0] = { ...responses[0], optionId: 'not_applicable', rationale: { text: 'Synthetic restore claim.' } };
            const { created, saved } = await ready(example, 'assessment-a', responses);
            const submitted = await repository.executeNcscAssessment(example.context, submitCommand());
            const exported = await assessmentRows(example.scope), manifest = await schemaManifest(ownerPool);
            const { Pool } = require('pg');
            await runtimePool.end();
            runtimePool = new Pool({ connectionString: databaseUrl(testUrl, { username: role, password }), max: 6,
                application_name: applicationName, statement_timeout: 15000 });
            database = createPostgresDatabase({ pool: runtimePool }); repository = makeRepository();
            expect(await repository.executeNcscAssessment(example.context, submitCommand())).toEqual(submitted);
            expect(await assessmentRows(example.scope)).toEqual(exported);
            await ownerPool.query(`CREATE DATABASE ${quoteIdentifier(recoveryName)} TEMPLATE template0`); recoveryCreated = true;
            const recoveryUrl = databaseUrl(testUrl, { database: recoveryName });
            recoveryOwner = new Pool({ connectionString: recoveryUrl, max: 2, application_name: `ncsc-restore-owner-${runKey}` });
            closeRecoveryOwner = trackPoolClientEnds(recoveryOwner);
            expect((await applyMigrations({ pool: recoveryOwner })).applied).toContain('0004_ncsc_assessments.sql');
            expect(await schemaManifest(recoveryOwner)).toEqual(manifest);
            const restore = await recoveryOwner.connect();
            try {
                await restore.query('BEGIN');
                for (const table of TABLES) for (const row of exported[table]) {
                    const columns = Object.keys(row);
                    await restore.query(`INSERT INTO nofries.${table} (${columns.map(quoteIdentifier).join(',')}) VALUES (${columns.map((_, index) => `$${index + 1}`).join(',')})`, columns.map(column => row[column]));
                }
                await restore.query('COMMIT');
            } finally { await restore.query('ROLLBACK'); restore.release(); }
            expect(await exportTenant(recoveryOwner, example.scope.tenantId)).toEqual(exported);
            recoveryRuntime = new Pool({ connectionString: databaseUrl(recoveryUrl, { username: role, password }), max: 2,
                application_name: `ncsc-restored-runtime-${runKey}` });
            closeRecoveryRuntime = trackPoolClientEnds(recoveryRuntime);
            const recovered = makeRepository(createPostgresDatabase({ pool: recoveryRuntime }));
            expect(await recovered.readNcscAssessment(example.context, { assessmentId: 'assessment-a' })).toEqual({ schemaVersion: 1, assessment: submitted.assessment });
            expect(await recovered.executeNcscAssessment(example.context, createCommand())).toEqual(created);
            expect(await recovered.executeNcscAssessment(example.context, saveCommand('assessment-a', 0, 'save-a', responses))).toEqual(saved);
            expect(await recovered.executeNcscAssessment(example.context, submitCommand())).toEqual(submitted);
            expect((await usageOf(example.scope, recoveryOwner))).toMatchObject({ revision: 1, counters: { assessment_runs: 1 } });
            expect(await exportTenant(recoveryOwner, example.scope.tenantId)).toEqual(exported);
            expect(exported.dashboard_ncsc_assessment_revisions.map(row => hashNcscRecord('version', row.payload)))
                .toEqual(exported.dashboard_ncsc_assessment_revisions.map(row => row.payload_sha256));
            expect(manifest.engine).toMatch(/^\d+/);
        }, 60000);

        // Lifecycle email slice E2 (#151). The production request transaction
        // also sets the signed-in subject and organisation; mirror that here.
        describe('lifecycle email enqueue at submit', () => {
            const FLAG = 'NOFRIES_LIFECYCLE_EMAIL_ENQUEUE_ENABLED', accountId = crypto.randomUUID();
            let starter = null;
            const subjectDatabase = (scope, intercept = (sql, params, run) => run()) => ({
                withTenantTransaction: (tenantId, work) => database.withTenantTransaction(tenantId, async tx => {
                    await tx.query("SELECT set_config('nofries.organisation_id', $1, true), set_config('nofries.subject_key', $2, true)",
                        [scope.organisationId, SUBJECT]);
                    return work({ query: (sql, params) => intercept(sql, params, () => tx.query(sql, params), tx) });
                }) });
            const outboxRows = async () => (await ownerPool.query(`SELECT tenant_id, organisation_id, email_type, dedupe_key,
                template_version, params, status, not_before FROM nofries.email_outbox WHERE account_id=$1 ORDER BY email_type, dedupe_key`,
            [accountId])).rows.map(row => ({ ...row, not_before: row.not_before.toISOString() }));
            const pendingNudge = (s, key) => ownerPool.query(`INSERT INTO nofries.email_outbox (outbox_id, tenant_id, organisation_id,
                account_id, email_type, dedupe_key, template_version) VALUES ($1,$2,$3,$4,'nudge_unfinished',$5,'nudge-unfinished-v2')`,
            [crypto.randomUUID(), s.scope.tenantId, s.scope.organisationId, accountId, key]);
            const gaps = () => allResponses().map((row, index) => index < 3 ? { ...row, optionId: 'no' } : row);
            async function starterTenant() {
                if (starter) return starter;
                const example = await seed({ tenantId: crypto.randomUUID(), organisationId: crypto.randomUUID(), capacity: 10 });
                await ownerPool.query(`INSERT INTO nofries.dashboard_starter_accounts (account_id,email_sha256,subject_key,account_type)
                    VALUES ($1,$2,$3,'company')`, [accountId, crypto.randomBytes(32).toString('hex'), SUBJECT]);
                const preparation = { planId: 'nf-starter-2026-09-r1', kind: 'own', subjectKey: SUBJECT, accountType: 'company', scope: example.scope };
                await ownerPool.query(`INSERT INTO nofries.dashboard_starter_scopes (tenant_id,organisation_id,account_id,account_type,subject_key,
                    ordinal,authority_id,binding_id,preparation,activation) VALUES ($1,$2,$3,'company',$4,0,$5,$6,$7::jsonb,'{"synthetic":true}'::jsonb)`,
                [example.scope.tenantId, example.scope.organisationId, accountId, SUBJECT, crypto.randomUUID(), crypto.randomUUID(), JSON.stringify(preparation)]);
                starter = example;
                return starter;
            }
            const headOf = async (s, id) => (await ownerPool.query('SELECT payload_sha256 FROM nofries.dashboard_ncsc_assessments WHERE tenant_id=$1 AND assessment_id=$2',
                [s.scope.tenantId, id])).rows[0].payload_sha256;
            async function draft(s, id) {
                const repo = makeRepository(subjectDatabase(s.scope));
                await repo.executeNcscAssessment(s.context, createCommand(id, `create-${id}`));
                await repo.executeNcscAssessment(s.context, saveCommand(id, 0, `save-${id}`, gaps()));
                return repo;
            }
            beforeAll(() => { process.env[FLAG] = 'true'; process.env.NOFRIES_LIFECYCLE_REMINDERS_ENABLED = 'true'; });
            afterAll(async () => {
                delete process.env[FLAG]; delete process.env.NOFRIES_LIFECYCLE_REMINDERS_ENABLED;
                if (!ownerPool) return;
                await ownerPool.query('DELETE FROM nofries.email_outbox WHERE account_id=$1', [accountId]);
                await ownerPool.query('DELETE FROM nofries.dashboard_starter_scopes WHERE account_id=$1', [accountId]);
                await ownerPool.query('DELETE FROM nofries.dashboard_starter_accounts WHERE account_id=$1', [accountId]);
            });

            test('a submit enqueues the result summary now and a 90-day reminder, and a duplicate submit is a no-op', async () => {
                const s = await starterTenant(), repo = await draft(s, 'email-a');
                const submitted = await repo.executeNcscAssessment(s.context, submitCommand('email-a', 1, 'submit-email-a'));
                const head = (await ownerPool.query('SELECT payload_sha256 FROM nofries.dashboard_ncsc_assessments WHERE tenant_id=$1 AND assessment_id=$2',
                    [s.scope.tenantId, 'email-a'])).rows[0].payload_sha256;
                const counts = submitted.assessment.submission.evaluation.countsCompletion, gapCount = counts.no + counts.partial;
                expect(gapCount).toBeGreaterThan(0);
                const expected = [
                    { ...s.scope, email_type: 'reassess_reminder', dedupe_key: head, template_version: 'reassess-reminder-v2',
                        params: {}, status: 'pending', not_before: '2026-12-06T09:00:00.000Z' },
                    { ...s.scope, email_type: 'result_summary', dedupe_key: head, template_version: 'result-summary-v2',
                        params: { assessmentId: 'email-a', gapCount }, status: 'pending', not_before: NOW }]
                    .map(({ tenantId, organisationId, ...row }) => ({ tenant_id: tenantId, organisation_id: organisationId, ...row }));
                expect(await outboxRows()).toEqual(expected);
                expect(await repo.executeNcscAssessment(s.context, submitCommand('email-a', 1, 'submit-email-a'))).toEqual(submitted);
                expect(await outboxRows()).toEqual(expected);
            });

            test('a submit cancels the pending nudge and the older reminder but keeps the new reminder pending', async () => {
                const s = await starterTenant(), repo = await draft(s, 'email-b');
                await pendingNudge(s, 'nudge-1');
                await repo.executeNcscAssessment(s.context, submitCommand('email-b', 1, 'submit-email-b'));
                const a = await headOf(s, 'email-a'), b = await headOf(s, 'email-b');
                const status = Object.fromEntries((await outboxRows()).map(row => [`${row.email_type}/${row.dedupe_key}`, row.status]));
                expect(status).toMatchObject({ 'nudge_unfinished/nudge-1': 'cancelled', [`reassess_reminder/${a}`]: 'cancelled',
                    [`reassess_reminder/${b}`]: 'pending' });
                expect(Object.entries(status).filter(([key]) => key.startsWith('result_summary/')).map(([, value]) => value))
                    .toEqual(['pending', 'pending']);
            });

            test('resubmitting the same assessment still leaves a pending reminder for it', async () => {
                const s = await starterTenant(), repo = await draft(s, 'email-d');
                await repo.executeNcscAssessment(s.context, submitCommand('email-d', 1, 'submit-email-d'));
                // An exact retry replays; a new submit of a sealed assessment is refused. Neither loses the reminder.
                await repo.executeNcscAssessment(s.context, submitCommand('email-d', 1, 'submit-email-d'));
                await expect(repo.executeNcscAssessment(s.context, submitCommand('email-d', 2, 'resubmit-email-d'))).rejects.toMatchObject({ statusCode: 409 });
                const d = await headOf(s, 'email-d');
                expect((await outboxRows()).filter(row => row.email_type === 'reassess_reminder' && row.status === 'pending')
                    .map(row => row.dedupe_key)).toEqual([d]);
            });

            test('a submit that fails after enqueueing rolls back its outbox rows and cancellations', async () => {
                const s = await starterTenant(); await draft(s, 'email-c');
                await pendingNudge(s, 'nudge-2');
                const before = await outboxRows();
                let inside = null;
                const failing = makeRepository(subjectDatabase(s.scope, async (sql, params, run, tx) => {
                    if (sql.startsWith('INSERT INTO nofries.dashboard_ncsc_assessment_receipts')) {
                        inside = (await tx.query(`SELECT email_type, status FROM nofries.email_outbox WHERE dedupe_key = 'nudge-2'
                            OR (email_type = 'reassess_reminder' AND status = 'pending')
                            ORDER BY email_type`)).rows;
                        throw new Error('synthetic receipt failure');
                    }
                    return run();
                }));
                await expect(failing.executeNcscAssessment(s.context, submitCommand('email-c', 1, 'submit-email-c')))
                    .rejects.toMatchObject({ code: 'ncsc_unavailable' });
                expect(inside).toEqual([{ email_type: 'nudge_unfinished', status: 'cancelled' }, { email_type: 'reassess_reminder', status: 'pending' }]);
                expect(await outboxRows()).toEqual(before);
                expect(before.find(row => row.dedupe_key === 'nudge-2').status).toBe('pending');
                expect((await ownerPool.query('SELECT revision FROM nofries.dashboard_ncsc_assessments WHERE tenant_id=$1 AND assessment_id=$2',
                    [s.scope.tenantId, 'email-c'])).rows).toEqual([{ revision: 1 }]);
            });
        });
    });
};

function quoteIdentifier(value) { return `"${String(value).replace(/"/g, '""')}"`; }
function quoteLiteral(value) { return `'${String(value).replace(/'/g, "''")}'`; }
function databaseUrl(value, overrides) {
    const parsed = new URL(value);
    if (overrides.username) parsed.username = overrides.username;
    if (overrides.password) parsed.password = overrides.password;
    if (overrides.database) parsed.pathname = `/${overrides.database}`;
    return parsed.toString();
}
async function exportTenant(pool, tenantId) {
    const exported = {}, client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT tenant_id FROM nofries.dashboard_tenants WHERE tenant_id=$1 FOR SHARE', [tenantId]);
        for (const table of TABLES) {
            const order = table === 'dashboard_ncsc_assessment_revisions' ? 'assessment_id, revision' : 'to_jsonb(t)::text';
            exported[table] = (await client.query(`SELECT row_to_json(t) AS record FROM nofries.${table} t WHERE tenant_id=$1 ORDER BY ${order}`, [tenantId])).rows.map(row => row.record);
        }
        await client.query('COMMIT'); return exported;
    } finally { await client.query('ROLLBACK'); client.release(); }
}
async function schemaManifest(pool) {
    return { engine: (await pool.query("SELECT current_setting('server_version') AS engine")).rows[0].engine,
        migrations: (await pool.query('SELECT migration_id,checksum_sha256 FROM nofries.schema_migrations ORDER BY migration_id')).rows,
        columns: (await pool.query("SELECT table_name,column_name,data_type,is_nullable,column_default FROM information_schema.columns WHERE table_schema='nofries' AND table_name=ANY($1::text[]) ORDER BY table_name,ordinal_position", [TABLES])).rows,
        constraints: (await pool.query("SELECT c.relname,k.conname,pg_get_constraintdef(k.oid) AS definition FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='nofries' AND c.relname=ANY($1::text[]) ORDER BY c.relname,k.conname", [TABLES])).rows,
        policies: (await pool.query("SELECT tablename,policyname,permissive,roles,cmd,qual,with_check FROM pg_policies WHERE schemaname='nofries' AND tablename=ANY($1::text[]) ORDER BY tablename,policyname", [TABLES])).rows };
}
