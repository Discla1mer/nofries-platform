'use strict';

// #1417: NZ privacy registers through the bound customer HTTP path, against migration 0059.
const { tuples } = require('../../api/shared/appLifecycle/paidFrameworkDecisions');
const { ACCEPTED_PROFILE_REF } = require('../../api/shared/assessmentEngine/ncscAssessmentEvaluator');
const route = 'tools/nz-privacy-register';

module.exports = function privacyRegisterCases({ httpSetup, httpJson, getOwnerPool, generationHeader }) {
    const system = { name: 'Payroll app', informationKinds: 'Bank details and tax codes', people: 'Staff', source: 'direct',
        noticeOrException: '', storage: 'other', storageCountry: 'United States', overseasDisclosure: 'yes',
        disclosureBasis: 'IPP 12(1)(b) comparable safeguards', owner: 'Finance lead', reviewDate: '2026-08-01' };
    const request = { receivedOn: '2026-08-03', type: 'access', reference: 'PR-7', extensionDays: 5,
        extensionReason: 'Consultation needed', status: 'open', closedOn: '' };
    async function setup({ role = 'editor', profiles = tuples, enabled } = {}) {
        const h = await httpSetup({ customerProvider: true,
            prepareCanonical(s) {
                s.membershipState = { ...s.membershipState,
                    invitations: s.membershipState.invitations.map(row => ({ ...row, roles: [role] })),
                    memberships: s.membershipState.memberships.map(row => ({ ...row, roles: [role] })) };
                s.entitlementState = { ...s.entitlementState, grants: s.entitlementState.grants.map((grant, i) =>
                    i === 0 ? { ...grant, modules: ['cyber_security', 'overview'], frameworks: profiles } : grant) };
                s.flags = { ...s.flags, frameworks: profiles, enabled: { ...s.flags.enabled, cyber_security: true,
                    ...(enabled === undefined ? {} : { nz_privacy_register: enabled }) } };
            } });
        await h.initialize();
        const session = await h.get('session');
        httpJson(session, 200);
        return { h, generation: session.body.generation };
    }
    describe('NZ privacy registers through the bound customer HTTP path', () => {
        test('a paid editor keeps a map row and a request row, with an audit and conflict protection', async () => {
            const { h, generation } = await setup();
            const post = command => h.post(route, command).set(generationHeader, generation);
            const menu = await h.get('bootstrap', generation);
            httpJson(menu, 200);
            expect(menu.body.modules).toContainEqual({ key: 'nz_privacy_register', state: 'ready' });
            const view = await h.get(route, generation);
            httpJson(view, 200);
            expect(view.body).toMatchObject({ module: 'nz_privacy_register', kinds: ['privacy_system', 'privacy_request'], canWrite: true, records: [] });
            httpJson(await post({ action: 'add', kind: 'privacy_system', payload: system }), 200);
            const saved = await post({ action: 'add', kind: 'privacy_request', payload: request });
            httpJson(saved, 200);
            expect(saved.body.records.map(row => [row.kind, row.payload])).toEqual([
                ['privacy_system', { ...system, noticeOrException: null }], ['privacy_request', { ...request, closedOn: null }]]);
            httpJson(await post({ action: 'add', kind: 'privacy_request', payload: { ...request, reference: 'Jane Citizen' } }), 400, 'dashboard_input_invalid');
            const row = saved.body.records[1];
            const close = { action: 'update', recordId: row.recordId, expectedUpdatedAt: row.updatedAt, archived: false,
                payload: { ...request, status: 'closed', closedOn: '2026-08-20' } };
            httpJson(await post({ ...close, payload: system }), 400, 'tool_records_invalid');
            httpJson(await post(close), 200);
            const stale = await post(close);
            httpJson(stale, 409);
            expect(stale.body.code).toBe('tool_records_conflict');
            expect(stale.body.tools.records[1].payload.status).toBe('closed');
            const audits = (await getOwnerPool().query("SELECT payload FROM nofries.dashboard_runtime_audit WHERE tenant_id=$1 AND payload->>'module'='nz_privacy_register'",
                [h.binding.scope.tenantId])).rows;
            expect(audits).toHaveLength(3);
            expect(JSON.stringify(audits)).not.toContain(system.name);
        });
        test.each([
            ['free plan', { profiles: [{ moduleId: 'cyber_security', profileId: ACCEPTED_PROFILE_REF.profileId, version: ACCEPTED_PROFILE_REF.profileVersion }] }],
            ['switched-off registers', { enabled: false }], ['viewer permission', { role: 'viewer' }]
        ])('denies both operations for %s', async (_, options) => {
            const { h, generation } = await setup(options);
            const menu = await h.get('bootstrap', generation);
            httpJson(menu, 200);
            expect(menu.body.modules.map(item => item.key)).not.toContain('nz_privacy_register');
            expect((await h.get(route, generation)).status).toBe(403);
            expect((await h.post(route, { action: 'add', kind: 'privacy_system', payload: system }).set(generationHeader, generation)).status).toBe(403);
        });
    });
};
