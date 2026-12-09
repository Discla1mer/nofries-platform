'use strict';

const crypto = require('crypto');
const { tuples } = require('../../api/shared/appLifecycle/paidFrameworkDecisions');

// #1286: live Datto device health through the signed-in dashboard route.
module.exports = function register({ httpSetup, httpJson, getOwnerPool, nextId, generationHeader }) {
    const { ACCEPTED_PROFILE_REF } = require('../../api/shared/assessmentEngine/ncscAssessmentEvaluator');
    const freePin = { moduleId: 'cyber_security', profileId: ACCEPTED_PROFILE_REF.profileId, version: ACCEPTED_PROFILE_REF.profileVersion };
    const path = 'evidence/device-health';
    const table = 'nofries.dashboard_device_health_reads';
    const DATTO = { NOFRIES_DATTO_RMM_MODE: 'readonly', NOFRIES_DATTO_RMM_API_URL: 'https://vidal-api.centrastage.net',
        NOFRIES_DATTO_RMM_ACCESS_TOKEN: 'synthetic-server-only-token' };
    const stored = async () => (await getOwnerPool().query('SELECT * FROM ' + table)).rows;
    const audits = async () => (await getOwnerPool().query("SELECT payload FROM nofries.dashboard_runtime_audit WHERE payload->>'action'='evidence.link'")).rows;
    let saved, devices, fetchSpy, duringRead;

    function install() {
        saved = Object.fromEntries(Object.keys(DATTO).map(key => [key, process.env[key]]));
        Object.assign(process.env, DATTO);
        devices = null; duringRead = null;
        const original = globalThis.fetch;
        fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
            if (!String(url).startsWith('https://vidal-api.centrastage.net/')) return original(url, init);
            if (init.method !== 'GET') throw new Error('Datto writes are not allowed');
            if (duringRead) { const run = duringRead; duringRead = null; await run(); }
            const site = new URL(url).pathname.split('/')[4];
            const rows = devices.filter(row => row.siteUid === site);
            return new Response(JSON.stringify({ devices: rows, pageDetails: { totalCount: rows.length } }),
                { status: 200, headers: { 'Content-Type': 'application/json' } });
        });
    }
    function restore() {
        fetchSpy.mockRestore();
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
    }
    const dattoCalls = () => fetchSpy.mock.calls.filter(([url]) => String(url).startsWith('https://vidal-api.centrastage.net/'));

    function fleet(now, siteUid = 'synthetic-site-0001') {
        const fresh = new Date(Date.parse(now) - 86400000).toISOString();
        const stale = new Date(Date.parse(now) - 8 * 86400000).toISOString();
        const device = (uid, patchStatus, antivirusStatus, lastAuditDate = fresh) => ({ uid, siteUid, lastAuditDate, hostname: 'SYNTHETIC-' + uid,
            patchManagement: { patchStatus }, antivirus: { antivirusStatus } });
        return [device('d1', 'FullyPatched', 'RunningAndUpToDate'), device('d2', 'RebootRequired', 'NotRunning'),
            device('d3', 'FullyPatched', 'RunningAndUpToDate', stale)];
    }

    async function link(h, revision, siteUid = 'synthetic-site-0001', status = 'linked') {
        const db = await getOwnerPool().connect(), staff = crypto.randomUUID() + ':' + crypto.randomUUID();
        try {
            await db.query('BEGIN');
            await db.query("SELECT set_config('nofries.tenant_id',$1,true),set_config('nofries.organisation_id',$2,true),set_config('nofries.subject_key',$3,true)",
                [h.binding.scope.tenantId, h.binding.scope.organisationId, staff]);
            await db.query('SET LOCAL ROLE nofries_provider_binder');
            await db.query(`INSERT INTO nofries.dashboard_provider_site_bindings
                (tenant_id,organisation_id,system,revision,status,site_uid,operation_id,staff_subject,reason_code)
                VALUES ($1,$2,'datto_rmm',$3,$4,$5,$6,$7,'managed_it_onboarding')`,
            [h.binding.scope.tenantId, h.binding.scope.organisationId, revision, status, status === 'linked' ? siteUid : null, crypto.randomUUID(), staff]);
            await db.query('COMMIT');
        } catch (error) { await db.query('ROLLBACK'); throw error; } finally { db.release(); }
    }

    async function setup({ account = 'company', role = 'editor', pins = tuples, customer = true, service = true, serviceOn = true,
        coverage = ['datto-rmm-site'], actions = ['view'], modules = ['services'] } = {}) {
        const h = await httpSetup({ customerProvider: customer, customerAccountType: account, paidFrameworksEnabled: true,
            prepareCanonical(initial) {
                initial.membershipState = { ...initial.membershipState,
                    invitations: initial.membershipState.invitations.map(row => ({ ...row, roles: [role] })),
                    memberships: initial.membershipState.memberships.map(row => ({ ...row, roles: [role] })) };
                initial.entitlementState.grants[0].modules = ['cyber_security', 'evidence', 'overview'];
                initial.entitlementState.grants[0].frameworks = pins;
                initial.flags = { ...initial.flags, enabled: { ...initial.flags.enabled, cyber_security: true, evidence: true,
                    'service:managed_endpoint': serviceOn }, frameworks: pins };
                // Live device health is part of the managed endpoint (patching and monitoring) service.
                if (service) {
                    const { tenantId, organisationId, validFrom, validUntil } = initial.entitlementState.grants[0];
                    initial.entitlementState.grants = [...initial.entitlementState.grants, { tenantId, organisationId,
                        grantId: 'synthetic-managed-endpoint', code: 'managed_endpoint', status: 'active', validFrom, validUntil,
                        agreementRef: 'synthetic-service-order', modules, frameworks: [], limits: {}, coverage, actions }];
                }
            } });
        await h.initialize();
        h.generation = customer ? (await h.get('session')).body.generation : await h.select();
        h.health = (command, generation = h.generation) => h.post(path, command).set(generationHeader, generation);
        devices = fleet(h.state.now);
        return h;
    }
    const review = () => ({ action: 'review', operationId: nextId() });
    const confirm = (command, result) => ({ ...command, action: 'confirm', confirmed: true, reviewDigest: result.body.reviewDigest });
    const reading = now => ({ observedAt: now, devicesTotal: 3,
        patch: { current: 1, attention: 1, unknown: 1 }, antivirus: { current: 1, attention: 1, unknown: 1 } });

    describe('HTTP live Datto device health', () => {
        // Scoped to these tests: the journey's other tests keep the real fetch and environment.
        beforeEach(install);
        afterEach(restore);

        test('an unlinked organisation, or a service without Datto settings, is not connected and Datto is never called', async () => {
            const h = await setup();
            for (const action of ['status', 'review']) {
                const result = await h.health({ action, operationId: nextId() });
                httpJson(result, 200);
                expect(result.body).toEqual({ state: 'not_connected', latest: null });
            }
            await link(h, 1);
            delete process.env.NOFRIES_DATTO_RMM_ACCESS_TOKEN;
            const result = await h.health(review());
            httpJson(result, 200);
            expect(result.body).toEqual({ state: 'not_connected', latest: null });
            await link(h, 2, null, 'unlinked');
            process.env.NOFRIES_DATTO_RMM_ACCESS_TOKEN = DATTO.NOFRIES_DATTO_RMM_ACCESS_TOKEN;
            httpJson(await h.health(review()), 200);
            expect(dattoCalls()).toEqual([]);
            expect(await stored()).toEqual([]);
        });

        test('review reads Datto and stores nothing; confirm reads again and stores only whole-site counts', async () => {
            const h = await setup(), input = review();
            await link(h, 1);
            const status = await h.health({ action: 'status', operationId: nextId() });
            httpJson(status, 200);
            expect(status.body).toEqual({ state: 'connected', latest: null });
            expect(dattoCalls()).toEqual([]);
            const first = await h.health(input);
            httpJson(first, 200);
            expect(first.body).toEqual({ state: 'review', operationId: input.operationId, reviewDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
                reading: reading(h.state.now), latest: null });
            expect(new URL(dattoCalls()[0][0]).pathname).toBe('/api/v2/site/synthetic-site-0001/devices');
            expect(await stored()).toEqual([]);
            expect(await audits()).toEqual([]);
            httpJson(await h.health({ ...input, padding: 'x'.repeat(512) }), 413, 'dashboard_request_too_large');
            for (const change of [{ confirmed: false }, { reading: reading(h.state.now) }, { siteUid: 'synthetic-site-0002' }]) {
                httpJson(await h.health({ ...confirm(input, first), ...change }), 400, 'dashboard_input_invalid');
            }
            httpJson(await h.health({ ...confirm(input, first), reviewDigest: '0'.repeat(64) }), 409, 'evidence_import_conflict');
            const [a, b] = await Promise.all([h.health(confirm(input, first)), h.health(confirm(input, first))]);
            for (const result of [a, b]) httpJson(result, 200);
            expect(b.body).toEqual(a.body);
            // A retry a minute later (a lost response) re-reads Datto at a new time and still gets the same receipt.
            const savedNow = h.state.now;
            h.state.now = new Date(Date.parse(savedNow) + 60000).toISOString();
            const late = await h.health(confirm(input, first));
            httpJson(late, 200);
            expect(late.body).toEqual(a.body);
            h.state.now = savedNow;
            const { observedAt, ...counts } = reading(h.state.now);
            expect(a.body).toEqual({ state: 'confirmed', operationId: input.operationId,
                latest: { observedAt, acceptedAt: expect.any(String), ...counts } });
            const rows = await stored();
            expect(rows).toHaveLength(1);
            expect(rows[0]).toMatchObject({ tenant_id: h.binding.scope.tenantId, organisation_id: h.binding.scope.organisationId,
                source: 'datto_rmm', devices_total: 3, patch_current: 1, antivirus_attention: 1 });
            expect(JSON.stringify(rows)).not.toMatch(/SYNTHETIC-|"d[123]"|synthetic-site/);
            const audit = await audits();
            expect(audit).toHaveLength(1);
            const { auditEventId } = require('../../api/shared/integrations/dattoDeviceHealthImport');
            expect(audit[0].payload).toMatchObject({ ...h.binding.scope, eventId: auditEventId(h.binding.scope, input.operationId), action: 'evidence.link', module: 'evidence' });
            const after = await h.health({ action: 'status', operationId: nextId() });
            expect(after.body).toEqual({ state: 'connected', latest: a.body.latest });
        });

        test('changed live counts or a staff re-link between review and confirm need a fresh review', async () => {
            const h = await setup();
            await link(h, 1);
            let input = review(), first = await h.health(input);
            httpJson(first, 200);
            devices[0].patchManagement.patchStatus = 'InstallError';
            httpJson(await h.health(confirm(input, first)), 409, 'evidence_import_conflict');
            input = review(); first = await h.health(input);
            httpJson(first, 200);
            await link(h, 2, 'synthetic-site-0001');
            httpJson(await h.health(confirm(input, first)), 409, 'evidence_import_conflict');
            expect(await stored()).toEqual([]);
            // A staff re-link to another site while Datto is being read never shows the old site's counts.
            duringRead = () => link(h, 3, 'synthetic-site-0002');
            httpJson(await h.health(review()), 409, 'evidence_import_conflict');
            devices = fleet(h.state.now, 'synthetic-site-0002');
            input = review(); first = await h.health(input);
            httpJson(await h.health(confirm(input, first)), 200);
            expect(await stored()).toHaveLength(1);
            // Reusing an accepted operation id for different counts is refused, not answered with the old receipt.
            devices[0].patchManagement.patchStatus = 'InstallError';
            const again = await h.health(input);
            httpJson(again, 200);
            httpJson(await h.health(confirm(input, again)), 409, 'evidence_import_conflict');
            expect(await stored()).toHaveLength(1);
        });

        test('Datto failures are unavailable and store nothing', async () => {
            const h = await setup();
            await link(h, 1);
            devices.push({ ...devices[0] });
            httpJson(await h.health(review()), 503, 'evidence_unavailable');
            expect(await stored()).toEqual([]);
        });

        test.each([
            ['viewer', { role: 'viewer' }], ['adviser', { role: 'fractional_advisor' }],
            ['consultant', { account: 'consultant' }], ['operator', { customer: false }],
            ['free', { pins: [freePin] }], ['single paid framework', { pins: [tuples[0]] }],
            ['no managed endpoint service', { service: false }], ['managed endpoint switched off', { serviceOn: false }],
            ['managed endpoint for another target', { coverage: ['synthetic-target'] }],
            ['managed endpoint without view', { actions: ['collect'] }], ['managed endpoint without services', { modules: [] }]
        ])('%s cannot read or confirm device health', async (_, options) => {
            const h = await setup(options);
            await link(h, 1);
            for (const command of [{ action: 'status', operationId: nextId() }, review(),
                { action: 'confirm', operationId: nextId(), confirmed: true, reviewDigest: '0'.repeat(64) }]) {
                expect((await h.health(command)).status).toBe(403);
            }
            expect(dattoCalls()).toEqual([]);
            expect(await stored()).toEqual([]);
            expect(await audits()).toEqual([]);
        });
    });
};
