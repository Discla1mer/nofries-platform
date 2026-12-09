'use strict';

const { randomBytes } = require('node:crypto');
const { tuples } = require('../../api/shared/appLifecycle/paidFrameworkDecisions');
const { endpointSecret } = require('../../api/shared/webhooks/webhookSigning');

// #1419: an organisation admin registers, tests, rotates and switches off signed webhook
// endpoints through the signed-in route. Nothing is delivered here: there is no dispatcher.
module.exports = function register({ httpSetup, httpJson, getOwnerPool, generationHeader }) {
    const endpoints = async () => (await getOwnerPool().query(`SELECT endpoint_id, url, label, events, secret_version,
        disabled_reason FROM nofries.dashboard_webhook_endpoints ORDER BY created_at`)).rows;
    const queued = async () => (await getOwnerPool().query(`SELECT endpoint_id, event_type, status
        FROM nofries.dashboard_webhook_events ORDER BY occurred_at, event_id`)).rows;
    const key = randomBytes(32);
    let saved;
    beforeAll(() => { saved = process.env.NOFRIES_WEBHOOK_SIGNING_KEY; process.env.NOFRIES_WEBHOOK_SIGNING_KEY = key.toString('base64'); });
    afterAll(() => { if (saved === undefined) delete process.env.NOFRIES_WEBHOOK_SIGNING_KEY; else process.env.NOFRIES_WEBHOOK_SIGNING_KEY = saved; });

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
        h.list = () => h.get('webhooks').set(generationHeader, h.generation);
        h.send = body => h.post('webhooks', body).set(generationHeader, h.generation);
        return h;
    }
    const create = (h, label = 'Service desk') => h.send({ action: 'create', label, url: 'https://hooks.example.test/nofries', events: ['assessment.updated'] });

    describe('HTTP signed webhooks', () => {
        test('an admin registers an endpoint, sees its secret once and a queued test, rotates and switches it off', async () => {
            const h = await setup();
            const empty = await h.list(); httpJson(empty, 200);
            expect(empty.body).toMatchObject({ schemaVersion: 1, endpoints: [], events: [], maxLive: 3 });
            const made = await create(h); httpJson(made, 200);
            expect(made.body.secret).toBe(endpointSecret(key, made.body.created, 1));
            expect(made.body.endpoints).toEqual([expect.objectContaining({ endpointId: made.body.created, status: 'waiting',
                url: 'https://hooks.example.test/nofries', events: ['assessment.updated'], createdByYou: true })]);
            expect(made.body.events).toEqual([expect.objectContaining({ endpointId: made.body.created, type: 'webhook.test', status: 'pending' })]);
            expect(JSON.stringify((await h.list()).body)).not.toContain(made.body.secret);
            // One unsent test at a time: the queued test from registering blocks another until it is sent.
            httpJson(await h.send({ action: 'test', endpointId: made.body.created }), 409, 'webhook_test_pending');
            expect(await queued()).toHaveLength(1);
            await getOwnerPool().query(`UPDATE nofries.dashboard_webhook_events SET status = 'failed' WHERE endpoint_id = $1`, [made.body.created]);
            httpJson(await h.send({ action: 'test', endpointId: made.body.created }), 200);
            expect(await queued()).toHaveLength(2);
            const rotated = await h.send({ action: 'rotate', endpointId: made.body.created }); httpJson(rotated, 200);
            expect(rotated.body.secret).toBe(endpointSecret(key, made.body.created, 2));
            httpJson(await h.send({ action: 'disable', endpointId: made.body.created }), 200);
            for (const action of ['test', 'rotate', 'disable']) {
                httpJson(await h.send({ action, endpointId: made.body.created }), 404, 'webhook_not_found');
            }
            expect(await endpoints()).toEqual([expect.objectContaining({ secret_version: 2, disabled_reason: 'owner' })]);
        });

        test('a saved register queues registers.updated for verified endpoints only', async () => {
            const h = await setup();
            const made = await h.send({ action: 'create', label: 'Desk', url: 'https://hooks.example.test/in', events: ['registers.updated'] });
            httpJson(made, 200);
            const save = (names, expectedCount) => h.post('tools/own-requirements', { action: 'import', source: 'Contract',
                owner: 'Privacy officer', names, expectedCount }).set(generationHeader, h.generation);
            httpJson(await save(['Answer access requests'], 0), 200);
            expect((await queued()).map(row => row.event_type)).toEqual(['webhook.test']);
            await getOwnerPool().query("UPDATE nofries.dashboard_webhook_endpoints SET verified_at = date_trunc('milliseconds', clock_timestamp())");
            httpJson(await save(['Keep a breach log'], 1), 200);
            expect(await queued()).toEqual([expect.objectContaining({ event_type: 'webhook.test' }),
                { endpoint_id: made.body.created, event_type: 'registers.updated', status: 'pending' }]);
            expect((await getOwnerPool().query("SELECT module FROM nofries.dashboard_webhook_events WHERE event_type = 'registers.updated'")).rows)
                .toEqual([{ module: 'own_requirements' }]);
        });

        test('the dispatcher delivers the signed test as its own role, verifies the endpoint and backs off failures', async () => {
            const { createWebhookDispatcher } = require('../../api/shared/webhooks/webhookDispatcher');
            const { verify } = require('../../api/shared/webhooks/webhookSigning');
            const h = await setup();
            const made = await h.send({ action: 'create', label: 'Desk', url: 'https://hooks.example.test/in', events: ['registers.updated'] });
            httpJson(made, 200);
            const sent = [];
            const run = status => createWebhookDispatcher({ pool: getOwnerPool(), key, log: () => {},
                deliver: async request => { sent.push(request); return { status }; } }).runOnce();
            await expect(run(204)).resolves.toEqual({ claimed: 1 });
            expect(verify(made.body.secret, sent[0].headers, sent[0].body)).toBe(true);
            expect(await queued()).toEqual([{ endpoint_id: made.body.created, event_type: 'webhook.test', status: 'delivered' }]);
            const listed = await h.list(); httpJson(listed, 200);
            expect(listed.body.endpoints[0]).toMatchObject({ status: 'live', lastStatus: 204, failures: 0 });
            httpJson(await h.send({ action: 'test', endpointId: made.body.created }), 200);
            await expect(run(500)).resolves.toEqual({ claimed: 1 });
            const retried = (await getOwnerPool().query(`SELECT status, attempts, last_status, last_error_code, not_before > clock_timestamp() AS later
                FROM nofries.dashboard_webhook_events WHERE status <> 'delivered'`)).rows;
            expect(retried).toEqual([{ status: 'pending', attempts: 1, last_status: 500, last_error_code: 'http_500', later: true }]);
            expect((await h.list()).body.endpoints[0]).toMatchObject({ status: 'live', failures: 1, lastStatus: 500 });
            await expect(run(204)).resolves.toEqual({ claimed: 0 });
        });

        test('at most three live endpoints, and unsafe addresses are refused', async () => {
            const h = await setup();
            for (let i = 0; i < 3; i++) httpJson(await create(h, 'Endpoint ' + i), 200);
            httpJson(await create(h, 'One more'), 409, 'webhook_limit');
            httpJson(await h.send({ action: 'create', label: 'Local', url: 'https://127.0.0.1/', events: ['assessment.updated'] }), 400, 'dashboard_input_invalid');
            expect(await endpoints()).toHaveLength(3);
        });

        test('an editor, a single paid profile and the switch are refused', async () => {
            for (const options of [{ role: 'editor' }, { paid: false }, { flags: { webhooks: false } }]) {
                const h = await setup(options);
                httpJson(await h.list(), 403, 'webhook_denied');
                httpJson(await create(h), 403, 'webhook_denied');
            }
            expect(await endpoints()).toEqual([]);
        });
    });
};
