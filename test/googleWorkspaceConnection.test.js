'use strict';

const { command, connection, sign } = require('../api/shared/integrations/googleWorkspaceConnection');

const SECRET = 'synthetic-client-secret-value';
const NOW = '2026-12-09T01:00:00.000Z';
const CODE = '4/0Synthetic-authorisation-code_value';
const id = n => `78000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const context = { scope: { tenantId: 't-1', organisationId: 'o-1' }, identity: { subjectKey: id(1) + ':' + id(2) } };
const READING = { observedAt: '2026-12-07T00:00:00.000Z', usersTotal: 12, mfaRegistered: 9, mfaCapable: 8, mfaEnforced: 7 };

function harness({ configured = true, read, scopeDigests = ['scope-digest'] } = {}) {
    const events = [], reads = [];
    let digestCall = 0;
    const tx = { async query(sql, params) {
        expect(sql).toContain('dashboard_mfa_registration_reads');
        expect(sql).toContain("'google_workspace'");
        if (sql.trimStart().startsWith('INSERT')) {
            if (reads.some(r => r.operation_id === params[2] || r.read_sha256 === params[3])) return { rowCount: 0, rows: [] };
            reads.push({ operation_id: params[2], read_sha256: params[3], observed_at: new Date(params[4]), accepted_at: new Date(NOW),
                accepted_by: context.identity.subjectKey, users_total: params[5], mfa_registered: params[6], mfa_capable: params[7], mfa_enforced: params[8] });
            return { rowCount: 1, rows: [{ operation_id: params[2] }] };
        }
        const rows = sql.includes('accepted_by=') ? reads.filter(r => r.operation_id === params[2] && r.accepted_by === params[3]) : reads.slice(-1);
        return { rows };
    } };
    const pair = { clock: () => NOW, database: { withTenantTransaction: async (_t, work) =>
        work(tx, scopeDigests[Math.min(digestCall++, scopeDigests.length - 1)]) },
    audit: { createEvent: (_c, e) => e, writeEvent: async e => { events.push(e); } } };
    const client = { status: () => ({ configured }),
        consentUrl: state => 'https://accounts.google.com/o/oauth2/v2/auth?state=' + state,
        readTwoStep: jest.fn(read || (async () => ({ readAt: NOW, reportDate: '2026-12-07', usersTotal: 12, mfaRegistered: 9, mfaCapable: 8, mfaEnforced: 7 }))) };
    const run = (input, ctx = context, operationId = id(9)) => connection(pair, ctx, command({ operationId, ...input }), { createClient: () => client, secret: SECRET });
    return { run, client, events, reads };
}
const stateOf = url => new URL(url).searchParams.get('state');

describe('Google Workspace 2-Step Verification evidence', () => {
    test('status says not available without the Google client settings and never offers a start', async () => {
        const h = harness({ configured: false });
        await expect(h.run({ action: 'status' })).resolves.toEqual({ state: 'not_available' });
        await expect(h.run({ action: 'start' })).rejects.toMatchObject({ statusCode: 503 });
    });

    test('sign-in, review and confirm save the reviewed counts once, with one audit event', async () => {
        const h = harness();
        await expect(h.run({ action: 'status' })).resolves.toEqual({ state: 'ready', latest: null });
        const state = stateOf((await h.run({ action: 'start' })).url);
        const review = await h.run({ action: 'review', state, code: CODE });
        expect(review).toEqual({ state: 'review', operationId: id(9), review: expect.any(String), reading: READING, latest: null });
        expect(h.client.readTwoStep).toHaveBeenCalledWith(CODE);
        expect(h.reads).toEqual([]);
        const confirmed = await h.run({ action: 'confirm', confirmed: true, review: review.review });
        expect(confirmed).toEqual({ state: 'confirmed', operationId: id(9), latest: { ...READING, acceptedAt: NOW } });
        expect(h.events).toEqual([{ action: 'evidence.link', module: 'evidence', result: 'succeeded' }]);
        // A retry returns the same receipt without a second row or audit event.
        await expect(h.run({ action: 'confirm', confirmed: true, review: review.review })).resolves.toEqual(confirmed);
        expect(h.reads).toHaveLength(1);
        expect(h.events).toHaveLength(1);
        await expect(h.run({ action: 'status' })).resolves.toEqual({ state: 'ready', latest: confirmed.latest });
    });

    test('the same day\'s counts can be confirmed again under a new operation', async () => {
        const h = harness();
        for (const n of [9, 10]) {
            const state = stateOf((await h.run({ action: 'start' }, context, id(n))).url);
            const review = await h.run({ action: 'review', state, code: CODE }, context, id(n));
            await h.run({ action: 'confirm', confirmed: true, review: review.review }, context, id(n));
        }
        expect(h.reads.map(r => r.operation_id)).toEqual([id(9), id(10)]);
    });

    test('a state or review from another organisation, person, step, operation or time cannot be used', async () => {
        const h = harness();
        const state = stateOf((await h.run({ action: 'start' })).url);
        const otherOrg = { ...context, scope: { tenantId: 't-1', organisationId: 'o-2' } };
        const otherPerson = { ...context, identity: { subjectKey: id(3) + ':' + id(4) } };
        for (const ctx of [otherOrg, otherPerson]) await expect(h.run({ action: 'review', state, code: CODE }, ctx)).rejects.toMatchObject({ statusCode: 409 });
        await expect(h.run({ action: 'confirm', confirmed: true, review: state })).rejects.toMatchObject({ statusCode: 409 });
        const forged = sign('another-secret-value-1234', { v: 1, step: 'consent', tenantId: 't-1', organisationId: 'o-1', expiresAt: Date.parse(NOW) + 1000 });
        await expect(h.run({ action: 'review', state: forged, code: CODE })).rejects.toMatchObject({ statusCode: 409 });
        const review = (await h.run({ action: 'review', state, code: CODE })).review;
        await expect(h.run({ action: 'confirm', confirmed: true, review }, context, id(10))).rejects.toMatchObject({ statusCode: 409 });
        await expect(h.run({ action: 'confirm', confirmed: true, review }, otherPerson)).rejects.toMatchObject({ statusCode: 409 });
        expect(h.reads).toEqual([]);
    });

    test('authority that changed after the review refuses the confirmation', async () => {
        const h = harness({ scopeDigests: ['scope-digest', 'scope-digest', 'scope-digest', 'changed'] });
        const state = stateOf((await h.run({ action: 'start' })).url);
        const review = await h.run({ action: 'review', state, code: CODE });
        await expect(h.run({ action: 'confirm', confirmed: true, review: review.review })).rejects.toMatchObject({ statusCode: 409 });
        expect(h.reads).toEqual([]);
    });

    test.each([
        ['google_admin_required', { state: 'admin_required' }], ['google_not_consented', { state: 'consent_declined' }],
        ['google_report_not_ready', { state: 'not_ready' }], ['google_domain_too_large', { state: 'too_large' }]
    ])('%s is shown as an outcome the admin can act on', async (code, outcome) => {
        const h = harness({ read: async () => { throw Object.assign(new Error(), { code }); } });
        const state = stateOf((await h.run({ action: 'start' })).url);
        await expect(h.run({ action: 'review', state, code: CODE })).resolves.toEqual(outcome);
    });

    test('a refused code is a conflict, and other Google failures are temporary', async () => {
        for (const [code, status] of [['google_signin_invalid', 409], ['google_timeout', 503], [undefined, 503]]) {
            const h = harness({ read: async () => { throw Object.assign(new Error(), { code }); } });
            const state = stateOf((await h.run({ action: 'start' })).url);
            await expect(h.run({ action: 'review', state, code: CODE })).rejects.toMatchObject({ statusCode: status });
        }
    });

    test('counts that do not add up are never offered for review', async () => {
        const h = harness({ read: async () => ({ readAt: NOW, reportDate: '2026-12-07', usersTotal: 2, mfaRegistered: 3, mfaCapable: 0, mfaEnforced: 0 }) });
        const state = stateOf((await h.run({ action: 'start' })).url);
        await expect(h.run({ action: 'review', state, code: CODE })).rejects.toMatchObject({ statusCode: 503 });
    });

    test('commands accept only the documented fields', () => {
        expect(() => command({ action: 'review', operationId: id(9), state: 'x' })).toThrow();
        expect(() => command({ action: 'confirm', operationId: id(9), confirmed: false, review: 'a'.repeat(20) + '.' + 'b'.repeat(43) })).toThrow();
        expect(() => command({ action: 'disconnect', operationId: id(9) })).toThrow();
        expect(command({ action: 'status', operationId: id(9) })).toMatchObject({ action: 'status' });
    });
});

describe('Google Workspace return address', () => {
    const request = require('supertest');
    const app = require('../server').createNoFriesApp();
    const state = 'a'.repeat(20) + '.' + 'b'.repeat(43);
    const fragment = response => {
        expect(response.status).toBe(303);
        expect(response.headers['referrer-policy']).toBe('no-referrer');
        const location = response.headers.location;
        expect(location.startsWith('/dashboard/#google-workspace=')).toBe(true);
        return Object.fromEntries(new URLSearchParams(decodeURIComponent(location.split('=').slice(1).join('='))));
    };
    test.each([
        [{ code: CODE, state, scope: 'https://www.googleapis.com/auth/admin.reports.usage.readonly', authuser: '0', hd: 'example.invalid', prompt: 'consent' },
            { state, code: CODE }],
        [{ error: 'access_denied', state }, { state, error: 'access_denied' }],
        [{ error: '<script>', state }, { state, error: 'invalid_request' }],
        [{ code: 'short', state }, { state, error: 'invalid_request' }],
        [{ code: CODE }, { error: 'invalid_request' }]
    ])('moves only checked values into the dashboard fragment %#', async (query, expected) => {
        expect(fragment(await request(app).get('/api/dashboard/evidence/google-workspace/consent').query(query))).toEqual(expected);
    });
});
