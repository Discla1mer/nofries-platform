'use strict';

const { tuples } = require('../../api/shared/appLifecycle/paidFrameworkDecisions');
const { tokenDigest } = require('../../api/shared/apiKeys/apiKeysService');

// #1409: an organisation admin lists, creates and revokes read-only API keys through the signed-in route.
module.exports = function register({ httpSetup, httpJson, getOwnerPool, generationHeader }) {
    const stored = async () => (await getOwnerPool().query(
        'SELECT key_id, token_sha256, label, scope, revoked_at IS NOT NULL AS revoked FROM nofries.dashboard_api_keys ORDER BY created_at')).rows;

    async function setup({ role = 'admin', flags = {}, paid = true } = {}) {
        const h = await httpSetup({ customerProvider: true, customerAccountType: 'company', paidFrameworksEnabled: true,
            prepareCanonical(initial) {
                initial.membershipState = { ...initial.membershipState,
                    invitations: initial.membershipState.invitations.map(row => ({ ...row, roles: [role] })),
                    memberships: initial.membershipState.memberships.map(row => ({ ...row, roles: [role] })) };
                initial.entitlementState.grants[0].modules = ['cyber_security', 'evidence', 'overview'];
                const frameworks = paid ? tuples : tuples.slice(0, 1);
                initial.entitlementState.grants[0].frameworks = frameworks;
                initial.flags = { ...initial.flags, enabled: { ...initial.flags.enabled, cyber_security: true, evidence: true, ...flags }, frameworks };
            } });
        await h.initialize();
        h.generation = (await h.get('session')).body.generation;
        h.list = () => h.get('api-keys').set(generationHeader, h.generation);
        h.send = body => h.post('api-keys', body).set(generationHeader, h.generation);
        return h;
    }

    describe('HTTP API v1 keys', () => {
        test('an admin creates a key that is shown once, stored only as a digest, and revokes it', async () => {
            const h = await setup();
            const empty = await h.list(); httpJson(empty, 200);
            expect(empty.body).toMatchObject({ schemaVersion: 1, keys: [], maxLiveKeys: 5 });
            const made = await h.send({ action: 'create', label: 'Power BI', expiresInDays: 90 }); httpJson(made, 200);
            expect(made.body.token).toMatch(/^nfk_[A-Za-z0-9_-]{43}$/);
            expect(made.body.keys).toEqual([expect.objectContaining({ keyId: made.body.created, label: 'Power BI', status: 'live', createdByYou: true })]);
            const rows = await stored();
            expect(rows).toEqual([{ key_id: made.body.created, token_sha256: tokenDigest(made.body.token), label: 'Power BI', scope: 'summary.read', revoked: false }]);
            const listed = await h.list(); httpJson(listed, 200);
            expect(JSON.stringify(listed.body)).not.toContain(made.body.token);
            const revoked = await h.send({ action: 'revoke', keyId: made.body.created }); httpJson(revoked, 200);
            expect(revoked.body.keys[0].status).toBe('revoked');
            httpJson(await h.send({ action: 'revoke', keyId: made.body.created }), 404, 'api_key_not_found');
            expect((await stored())[0].revoked).toBe(true);
        });

        test('a key reads the live summary until it is revoked (#1409 read route)', async () => {
            const http = require('supertest');
            require('../../api/shared/apiKeys/summaryRoute').resetApiRateLimitForTests();
            const h = await setup();
            const made = await h.send({ action: 'create', label: 'Reporting', expiresInDays: 30 }); httpJson(made, 200);
            const read = (key = made.body.token) => http(h.app).get('/api/v1/summary').set('X-NoFries-Key', key);
            const first = await read();
            expect(first.status).toBe(200);
            expect(first.headers['cache-control']).toMatch(/no-store/);
            expect(first.body).toEqual({ schemaVersion: 1, organisationId: h.binding.scope.organisationId, asOf: expect.any(String), latestCheck: null });
            expect((await getOwnerPool().query('SELECT last_used_at IS NOT NULL AS used FROM nofries.dashboard_api_keys')).rows).toEqual([{ used: true }]);
            expect((await read('nfk_' + 'A'.repeat(43))).status).toBe(401);
            expect((await http(h.app).get('/api/v1/summary').set('Authorization', 'Bearer ' + made.body.token)).status).toBe(401);
            expect((await http(h.app).post('/api/v1/summary').set('X-NoFries-Key', made.body.token)).status).toBe(405);
            httpJson(await h.send({ action: 'revoke', keyId: made.body.created }), 200);
            expect((await read()).status).toBe(401);
        });

        test('at most five live keys', async () => {
            const h = await setup();
            for (let i = 0; i < 5; i++) httpJson(await h.send({ action: 'create', label: 'Key ' + i, expiresInDays: 30 }), 200);
            httpJson(await h.send({ action: 'create', label: 'One more', expiresInDays: 30 }), 409, 'api_key_limit');
            expect(await stored()).toHaveLength(5);
        });

        test('an editor, a single paid profile and the switch are refused', async () => {
            for (const options of [{ role: 'editor' }, { paid: false }, { flags: { api_access: false } }]) {
                const h = await setup(options);
                httpJson(await h.list(), 403, 'api_key_denied');
                httpJson(await h.send({ action: 'create', label: 'Nope', expiresInDays: 30 }), 403, 'api_key_denied');
            }
            expect(await stored()).toEqual([]);
        });
    });
};
