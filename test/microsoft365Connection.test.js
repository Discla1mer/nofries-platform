'use strict';

const request = require('supertest');
const { command, connection, sign } = require('../api/shared/integrations/microsoft365Connection');

const SECRET = 'synthetic-client-secret-value';
const DIRECTORY = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const NOW = '2026-12-09T01:00:00.000Z';
const id = n => `78000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const context = { scope: { tenantId: 't-1', organisationId: 'o-1' }, identity: { subjectKey: id(1) + ':' + id(2) } };

function harness({ rows = [], configured = true, redeem, consent, read } = {}) {
    const inserts = [], events = [], reads = [];
    const tx = { async query(sql, params) {
        if (sql.includes('dashboard_mfa_registration_reads')) {
            if (sql.startsWith('INSERT')) {
                if (reads.some(r => r.operation_id === params[2] || r.read_sha256 === params[3])) return { rowCount: 0, rows: [] };
                reads.push({ source: 'microsoft_graph', operation_id: params[2], read_sha256: params[3], observed_at: new Date(params[4]), accepted_at: new Date(NOW),
                    accepted_by: context.identity.subjectKey, users_total: params[5], mfa_registered: params[6], mfa_capable: params[7] });
                return { rowCount: 1, rows: [{ operation_id: params[2] }] };
            }
            // Both queries must ask for Microsoft Graph rows only (#1438 shares the table with Google Workspace).
            expect(sql).toContain("source='microsoft_graph'");
            const mine = sql.includes('accepted_by=') ? reads.filter(r => r.operation_id === params[2] && r.accepted_by === params[3] && r.accepted_at >= params[4])
                : reads.filter(r => r.accepted_at >= params[2]);
            return { rows: mine.slice(-1) };
        }
        if (sql.startsWith('SELECT')) return { rows: rows.slice(-1).map(r => ({ revision: r.revision, status: r.status, directory_id: r.directoryId,
            recorded_at: r.recordedAt || new Date(Date.parse(NOW) - 60000) })) };
        inserts.push(params); rows.push({ revision: params[2], status: params[3], directoryId: params[4], recordedAt: new Date(NOW) });
        return { rowCount: 1, rows: [{ revision: params[2] }] };
    } };
    const pair = { clock: () => NOW, database: { withTenantTransaction: async (_t, work) => work(tx, 'scope-digest') },
        audit: { createEvent: (_c, e) => e, writeEvent: async e => { events.push(e); } } };
    const client = { status: () => ({ configured }),
        consentUrl: state => 'https://login.microsoftonline.com/organizations/v2.0/adminconsent?state=' + state,
        signInUrl: (dir, state, nonce) => `https://login.microsoftonline.com/${dir}/oauth2/v2.0/authorize?state=${state}&nonce=${nonce}`,
        redeemSignIn: jest.fn(redeem || (async dir => ({ directoryId: dir }))), checkConsent: jest.fn(consent || (async () => true)),
        readMfaRegistration: jest.fn(read || (async dir => ({ directoryId: dir, readAt: '2026-12-09T00:59:00.000Z', usersTotal: 12, mfaRegistered: 10, mfaCapable: 11 }))) };
    const run = (input, ctx = context) => connection(pair, ctx, command({ operationId: id(9), ...input }), { createClient: () => client, secret: SECRET });
    return { run, client, inserts, events, rows, reads, pair };
}
const param = (url, key) => new URL(url).searchParams.get(key);

describe('Microsoft 365 connection', () => {
    test('status says not available without app settings and never offers a start', async () => {
        const h = harness({ configured: false });
        await expect(h.run({ action: 'status' })).resolves.toEqual({ state: 'not_available' });
        await expect(h.run({ action: 'start' })).rejects.toMatchObject({ statusCode: 503 });
    });

    test('consent, sign-in and connect save the proven directory once, with one audit event', async () => {
        const h = harness();
        await expect(h.run({ action: 'status' })).resolves.toEqual({ state: 'not_connected' });
        const consent = await h.run({ action: 'start' });
        const signIn = await h.run({ action: 'verify', state: param(consent.url, 'state'), directoryId: DIRECTORY });
        expect(new URL(signIn.url).pathname).toBe(`/${DIRECTORY}/oauth2/v2.0/authorize`);
        const result = await h.run({ action: 'connect', state: param(signIn.url, 'state'), code: 'c'.repeat(32) });
        expect(result).toEqual({ state: 'connected' });
        expect(h.client.redeemSignIn).toHaveBeenCalledWith(DIRECTORY, 'c'.repeat(32), param(signIn.url, 'nonce'));
        expect(h.client.checkConsent).toHaveBeenCalledWith(DIRECTORY);
        expect(h.inserts).toEqual([['t-1', 'o-1', 1, 'connected', DIRECTORY, id(9)]]);
        expect(h.events).toHaveLength(1);
        await expect(h.run({ action: 'status' })).resolves.toEqual({ state: 'connected', latest: null });
        await expect(h.run({ action: 'disconnect' })).resolves.toEqual({ state: 'not_connected' });
        expect(h.inserts[1]).toEqual(['t-1', 'o-1', 2, 'disconnected', null, id(9)]);
    });

    test('a state from another organisation, person, step or time cannot be used', async () => {
        const h = harness();
        const consent = param((await h.run({ action: 'start' })).url, 'state');
        const other = { ...context, scope: { tenantId: 't-1', organisationId: 'o-2' } };
        await expect(h.run({ action: 'verify', state: consent, directoryId: DIRECTORY }, other)).rejects.toMatchObject({ statusCode: 409 });
        await expect(h.run({ action: 'verify', state: consent, directoryId: DIRECTORY }, { ...context, identity: { subjectKey: id(3) + ':' + id(4) } }))
            .rejects.toMatchObject({ statusCode: 409 });
        await expect(h.run({ action: 'connect', state: consent, code: 'c'.repeat(32) })).rejects.toMatchObject({ statusCode: 409 });
        const forged = sign('another-secret-value-1234', { v: 1, step: 'consent', tenantId: 't-1', organisationId: 'o-1', expiresAt: Date.parse(NOW) + 1000 });
        await expect(h.run({ action: 'verify', state: forged, directoryId: DIRECTORY })).rejects.toMatchObject({ statusCode: 409 });
        const expired = sign(SECRET, { v: 1, step: 'consent', tenantId: 't-1', organisationId: 'o-1', expiresAt: Date.parse(NOW) - 1 });
        await expect(h.run({ action: 'verify', state: expired, directoryId: DIRECTORY })).rejects.toMatchObject({ statusCode: 409 });
        expect(h.inserts).toEqual([]);
    });

    test('a failed sign-in or missing consent saves nothing', async () => {
        for (const failure of [{ redeem: async () => { throw Object.assign(new Error(), { code: 'graph_signin_invalid' }); } },
            { consent: async () => { throw Object.assign(new Error(), { code: 'graph_not_consented' }); } }]) {
            const h = harness(failure);
            const consent = param((await h.run({ action: 'start' })).url, 'state');
            const signIn = await h.run({ action: 'verify', state: consent, directoryId: DIRECTORY });
            await expect(h.run({ action: 'connect', state: param(signIn.url, 'state'), code: 'c'.repeat(32) })).rejects.toMatchObject({ statusCode: 409 });
            expect(h.inserts).toEqual([]);
            expect(h.events).toEqual([]);
        }
    });

    const connected = (options = {}) => harness({ rows: [{ revision: 1, status: 'connected', directoryId: DIRECTORY }], ...options });

    test('additional checks need an active reader and a confirmed directory', async () => {
        const h = harness();
        expect(await connected().run({ action: 'checks' })).toEqual({ state: 'not_available' });
        h.client.readChecks = jest.fn();
        expect(await h.run({ action: 'checks' })).toEqual({ state: 'not_connected' });
        expect(h.client.readChecks).not.toHaveBeenCalled();
        expect(() => command({ operationId: id(9), action: 'checks', directoryId: DIRECTORY })).toThrow();
    });

    test('checks refuse a stale or misbound response, impossible counts and a disconnect before disclosure', async () => {
        const h = connected(), good = { directoryId: DIRECTORY, readAt: Date.parse(NOW), expiresAt: Date.parse(NOW) + 1000, defaults: false };
        for (const changed of [{ directoryId: id(2) }, { readAt: good.readAt - 1 }, { readAt: good.readAt + 1 },
            { expiresAt: Date.parse(NOW) }, { adminMfa: { matched: 2, total: 1 } }]) {
            h.client.readChecks = async () => ({ ...good, ...changed });
            await expect(h.run({ action: 'checks' })).rejects.toMatchObject({ statusCode: 503 });
        }
        h.client.readChecks = async () => { h.rows.push({ revision: 2, status: 'disconnected' }); return good; };
        await expect(h.run({ action: 'checks' })).rejects.toMatchObject({ statusCode: 409 });
        expect([h.reads, h.events]).toEqual([[], []]);
    });

    test('a reading expiring during the final authority check is withheld', async () => {
        const h = connected(), readAt = Date.parse(NOW), expiresAt = readAt + 1000;
        const transactions = jest.spyOn(h.pair.database, 'withTenantTransaction');
        h.pair.clock = () => transactions.mock.calls.length < 2 ? NOW : new Date(expiresAt).toISOString();
        h.client.readChecks = async () => ({ directoryId: DIRECTORY, readAt, expiresAt, defaults: true });
        await expect(h.run({ action: 'checks' })).rejects.toMatchObject({ statusCode: 503 });
    });

    test('review reads the saved directory, and confirm saves the same counts once with one audit event', async () => {
        const h = connected();
        const review = await h.run({ action: 'review' });
        expect(review).toEqual({ state: 'review', operationId: id(9), reviewDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
            reading: { observedAt: '2026-12-09T00:59:00.000Z', usersTotal: 12, mfaRegistered: 10, mfaCapable: 11 }, latest: null });
        expect(h.client.readMfaRegistration).toHaveBeenCalledWith(DIRECTORY);
        const confirmed = await h.run({ action: 'confirm', confirmed: true, reviewDigest: review.reviewDigest });
        expect(confirmed).toEqual({ state: 'confirmed', operationId: id(9), latest: { observedAt: '2026-12-09T00:59:00.000Z',
            acceptedAt: NOW, usersTotal: 12, mfaRegistered: 10, mfaCapable: 11 } });
        expect(h.reads).toHaveLength(1);
        expect(h.events).toHaveLength(1);
        // A retry returns the same receipt without a second row or audit event.
        await expect(h.run({ action: 'confirm', confirmed: true, reviewDigest: review.reviewDigest })).resolves.toEqual(confirmed);
        expect(h.reads).toHaveLength(1);
        expect(h.events).toHaveLength(1);
        await expect(h.run({ action: 'status' })).resolves.toEqual({ state: 'connected', latest: confirmed.latest });
    });

    test('a later retry of the same confirmation re-reads at a new time and returns the same receipt', async () => {
        let at = '2026-12-09T00:59:00.000Z';
        const h = connected({ read: async dir => ({ directoryId: dir, readAt: at, usersTotal: 12, mfaRegistered: 10, mfaCapable: 11 }) });
        const review = await h.run({ action: 'review' });
        const first = await h.run({ action: 'confirm', confirmed: true, reviewDigest: review.reviewDigest });
        at = '2026-12-09T00:59:30.000Z';
        await expect(h.run({ action: 'confirm', confirmed: true, reviewDigest: review.reviewDigest })).resolves.toEqual(first);
        expect(h.reads).toHaveLength(1);
        expect(h.events).toHaveLength(1);
    });

    test('reusing a confirmed operation id for different counts is refused', async () => {
        let users = 12;
        const h = connected({ read: async dir => ({ directoryId: dir, readAt: '2026-12-09T00:59:00.000Z', usersTotal: users, mfaRegistered: 10, mfaCapable: 11 }) });
        const first = await h.run({ action: 'review' });
        await h.run({ action: 'confirm', confirmed: true, reviewDigest: first.reviewDigest });
        users = 13;
        const again = await h.run({ action: 'review' });
        await expect(h.run({ action: 'confirm', confirmed: true, reviewDigest: again.reviewDigest })).rejects.toMatchObject({ statusCode: 409 });
        expect(h.reads).toHaveLength(1);
        expect(h.events).toHaveLength(1);
    });

    test('a reading saved for an earlier connection is not shown as the latest', async () => {
        const h = connected();
        const review = await h.run({ action: 'review' });
        await h.run({ action: 'confirm', confirmed: true, reviewDigest: review.reviewDigest });
        await expect(h.run({ action: 'status' })).resolves.toMatchObject({ latest: { usersTotal: 12 } });
        h.rows.push({ revision: 2, status: 'connected', directoryId: 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee', recordedAt: new Date(Date.parse(NOW) + 1000) });
        await expect(h.run({ action: 'status' })).resolves.toEqual({ state: 'connected', latest: null });
    });

    test('review refuses when the connection changes while Graph is being read', async () => {
        let h;
        h = connected({ read: async dir => {
            h.rows.push({ revision: 2, status: 'disconnected', directoryId: null });
            return { directoryId: dir, readAt: '2026-12-09T00:59:00.000Z', usersTotal: 12, mfaRegistered: 10, mfaCapable: 11 };
        } });
        await expect(h.run({ action: 'review' })).rejects.toMatchObject({ statusCode: 409 });
        expect(h.reads).toEqual([]);
    });

    test('confirm refuses counts that changed since review, or a directory that changed', async () => {
        let users = 12;
        const h = connected({ read: async dir => ({ directoryId: dir, readAt: '2026-12-09T00:59:00.000Z', usersTotal: users, mfaRegistered: 10, mfaCapable: 11 }) });
        const review = await h.run({ action: 'review' });
        users = 13;
        await expect(h.run({ action: 'confirm', confirmed: true, reviewDigest: review.reviewDigest })).rejects.toMatchObject({ statusCode: 409 });
        users = 12;
        h.rows.push({ revision: 2, status: 'connected', directoryId: 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee' });
        await expect(h.run({ action: 'confirm', confirmed: true, reviewDigest: review.reviewDigest })).rejects.toMatchObject({ statusCode: 409 });
        expect(h.reads).toEqual([]);
        expect(h.events).toEqual([]);
    });

    test('licence and consent problems are told apart, and bad counts are never shown', async () => {
        const fail = code => async () => { throw Object.assign(new Error(), { code }); };
        await expect(connected({ read: fail('graph_licence_required') }).run({ action: 'review' })).resolves.toEqual({ state: 'licence_required' });
        await expect(connected({ read: fail('graph_not_consented') }).run({ action: 'review' })).resolves.toEqual({ state: 'consent_removed' });
        await expect(connected({ read: fail('graph_unavailable') }).run({ action: 'review' })).rejects.toMatchObject({ statusCode: 503 });
        for (const bad of [{ directoryId: 'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee' }, { mfaRegistered: 13 }, { usersTotal: 10001, mfaRegistered: 0, mfaCapable: 0 },
            { readAt: '2026-12-09T02:00:00.000Z' }, { usersTotal: -1 }]) {
            const h = connected({ read: async dir => ({ directoryId: dir, readAt: '2026-12-09T00:59:00.000Z', usersTotal: 12, mfaRegistered: 10, mfaCapable: 11, ...bad }) });
            await expect(h.run({ action: 'review' })).rejects.toMatchObject({ statusCode: 503 });
        }
        const h = harness();
        await expect(h.run({ action: 'review' })).resolves.toEqual({ state: 'not_connected' });
        expect(h.client.readMfaRegistration).not.toHaveBeenCalled();
    });

    test.each([{ action: 'verify', state: 'short', directoryId: DIRECTORY }, { action: 'verify', state: 'a'.repeat(20) + '.' + 'b'.repeat(43), directoryId: 'x' },
        { action: 'connect', state: 'a'.repeat(20) + '.' + 'b'.repeat(43), code: 'bad code' }, { action: 'status', directoryId: DIRECTORY },
        { action: 'review', confirmed: true }, { action: 'confirm', confirmed: false, reviewDigest: 'a'.repeat(64) },
        { action: 'confirm', confirmed: true, reviewDigest: 'A'.repeat(64) }, { action: 'confirm', confirmed: true }])('refuses malformed input %j', input => {
        expect(() => command({ operationId: id(9), ...input })).toThrow();
    });
});

describe('Microsoft 365 return address', () => {
    const app = require('../server').createNoFriesApp();
    const state = 'a'.repeat(20) + '.' + 'b'.repeat(43);
    const fragment = response => {
        expect(response.status).toBe(303);
        expect(response.headers['referrer-policy']).toBe('no-referrer');
        const location = response.headers.location;
        expect(location.startsWith('/dashboard/#microsoft-365=')).toBe(true);
        return Object.fromEntries(new URLSearchParams(decodeURIComponent(location.split('=').slice(1).join('='))));
    };
    test.each([
        [{ admin_consent: 'True', tenant: DIRECTORY, state }, { state, tenant: DIRECTORY }],
        [{ code: 'c'.repeat(40), state, session_state: 'ignored' }, { state, code: 'c'.repeat(40) }],
        [{ error: 'access_denied', error_description: '<script>', state }, { state, error: 'access_denied' }],
        [{ admin_consent: 'True', tenant: '../evil', state }, { state, error: 'invalid_request' }],
        [{ code: 'c'.repeat(40) }, { error: 'invalid_request' }]
    ])('moves only checked values into the dashboard fragment %#', async (query, expected) => {
        expect(fragment(await request(app).get('/api/dashboard/evidence/microsoft-365/consent').query(query))).toEqual(expected);
    });
});
