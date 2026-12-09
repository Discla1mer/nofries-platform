'use strict';

const { createGoogleReportsClient, SCOPE } = require('../api/shared/integrations/googleWorkspaceReportsClient');

const CLIENT = '123456789012-abcdefghijklmnop.apps.googleusercontent.com';
const NOW = '2026-12-09T01:00:00.000Z';
const CODE = '4/0Synthetic-authorisation-code_value';
const env = { NOFRIES_GOOGLE_CLIENT_ID: CLIENT, NOFRIES_GOOGLE_CLIENT_SECRET: 'synthetic-client-secret-value', NOFRIES_PUBLIC_URL: 'https://nofries.example' };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const report = (date, values = { num_users: '12', num_users_2sv_enrolled: '9', num_users_2sv_enforced: '7', num_users_2sv_protected: '8' }) => ({
    usageReports: [{ date, kind: 'admin#reports#usageReport', entity: { type: 'CUSTOMER', customerId: 'C0synthetic' },
        parameters: Object.entries(values).map(([name, intValue]) => ({ name: 'accounts:' + name, intValue })) }] });

function google({ days = {}, tokenStatus = 200, tokenBody, reportStatus = 200, unpublished = [] } = {}) {
    const calls = [];
    const fetch = jest.fn(async (url, init) => {
        const parsed = new URL(url);
        calls.push(parsed.origin + parsed.pathname);
        if (parsed.href === 'https://oauth2.googleapis.com/token') {
            expect(init.method).toBe('POST');
            expect(Object.fromEntries(new URLSearchParams(init.body))).toEqual({ client_id: CLIENT, client_secret: env.NOFRIES_GOOGLE_CLIENT_SECRET,
                code: CODE, redirect_uri: 'https://nofries.example/api/dashboard/evidence/google-workspace/consent', grant_type: 'authorization_code' });
            return json(tokenBody || { access_token: 'ya29.synthetic-token', expires_in: 3599, scope: SCOPE, token_type: 'Bearer' }, tokenStatus);
        }
        if (parsed.href === 'https://oauth2.googleapis.com/revoke') {
            expect(new URLSearchParams(init.body).get('token')).toBe('ya29.synthetic-token');
            return json({});
        }
        expect(parsed.origin + parsed.pathname.replace(/[0-9-]+$/, '')).toBe('https://admin.googleapis.com/admin/reports/v1/usage/dates/');
        expect(parsed.searchParams.get('parameters')).toBe('accounts:num_users,accounts:num_users_2sv_enrolled,accounts:num_users_2sv_enforced,accounts:num_users_2sv_protected');
        expect(init.headers.Authorization).toBe('Bearer ya29.synthetic-token');
        if (reportStatus !== 200) return json({ error: { code: reportStatus } }, reportStatus);
        const date = parsed.pathname.split('/').pop();
        if (unpublished.includes(date)) return json({ error: { code: 400, message: 'Data for dates later than 2026-12-06 is not yet available. Please check back later' } }, 400);
        return json(days[date] || { warnings: [{ code: 'DATA_NOT_AVAILABLE', message: 'Data for dates later than x is not yet available.' }] });
    });
    return { fetch, calls };
}
const client = (fetch, extra = {}) => createGoogleReportsClient({ env, fetch, now: () => new Date(NOW), ...extra });

describe('Google Workspace 2-Step Verification reader', () => {
    test('is not configured without a Google web client, an https public address or a long secret', () => {
        expect(client(jest.fn()).status()).toEqual({ provider: 'google_workspace', configured: true, readOnly: true, scope: SCOPE });
        for (const change of [{ NOFRIES_GOOGLE_CLIENT_ID: 'not-a-client' }, { NOFRIES_GOOGLE_CLIENT_SECRET: 'short' },
            { NOFRIES_PUBLIC_URL: 'http://nofries.example' }, { NOFRIES_PUBLIC_URL: undefined }]) {
            const reader = createGoogleReportsClient({ env: { ...env, ...change }, fetch: jest.fn() });
            expect(reader.status().configured).toBe(false);
            expect(() => reader.consentUrl('s')).toThrow(expect.objectContaining({ code: 'google_not_configured' }));
        }
    });

    test('asks for the one read-only scope with online access and a fresh consent', () => {
        const url = new URL(client(jest.fn()).consentUrl('signed.state'));
        expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
        expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: CLIENT, response_type: 'code', scope: SCOPE,
            redirect_uri: 'https://nofries.example/api/dashboard/evidence/google-workspace/consent', access_type: 'online',
            prompt: 'consent', include_granted_scopes: 'false', state: 'signed.state' });
    });

    test('reads the newest complete day, returns counts only and revokes the token', async () => {
        const g = google({ days: { '2026-12-06': report('2026-12-06'), '2026-12-05': report('2026-12-05', {
            num_users: '1', num_users_2sv_enrolled: '1', num_users_2sv_enforced: '1', num_users_2sv_protected: '1' }) } });
        await expect(client(g.fetch).readTwoStep(CODE)).resolves.toEqual({ readAt: NOW, reportDate: '2026-12-06',
            usersTotal: 12, mfaRegistered: 9, mfaCapable: 8, mfaEnforced: 7 });
        expect(g.calls.filter(url => url.includes('/usage/dates/')).map(url => url.slice(-10))).toEqual(['2026-12-08', '2026-12-07', '2026-12-06']);
        expect(g.calls.at(-1)).toBe('https://oauth2.googleapis.com/revoke');
    });

    test('a day Google refuses as not yet published is skipped, but any other 400 is not', async () => {
        const g = google({ unpublished: ['2026-12-08', '2026-12-07'], days: { '2026-12-06': report('2026-12-06') } });
        await expect(client(g.fetch).readTwoStep(CODE)).resolves.toMatchObject({ reportDate: '2026-12-06', usersTotal: 12 });
        const bad = google({ reportStatus: 400 });
        await expect(client(bad.fetch).readTwoStep(CODE)).rejects.toMatchObject({ code: 'google_response_invalid' });
    });

    test('a day with partial data is skipped, and a week without data is not a reading', async () => {
        const partial = { ...report('2026-12-08'), warnings: [{ code: 'PARTIAL_DATA_AVAILABLE', message: 'Try again later.' }] };
        const g = google({ days: { '2026-12-08': partial } });
        await expect(client(g.fetch).readTwoStep(CODE)).rejects.toMatchObject({ code: 'google_report_not_ready' });
        expect(g.calls.filter(url => url.includes('/usage/dates/'))).toHaveLength(7);
        expect(g.calls.at(-1)).toBe('https://oauth2.googleapis.com/revoke');
    });

    test.each([
        ['a refused code', { tokenStatus: 400, tokenBody: { error: 'invalid_grant' } }, 'google_signin_invalid'],
        ['an unticked scope', { tokenBody: { access_token: 'ya29.synthetic-token', scope: 'openid' } }, 'google_not_consented'],
        ['a person who is not a reports admin', { reportStatus: 403 }, 'google_admin_required'],
        ['rate limiting', { reportStatus: 429 }, 'google_rate_limited'],
        ['counts above the total', { days: { '2026-12-08': report('2026-12-08', { num_users: '2', num_users_2sv_enrolled: '3',
            num_users_2sv_enforced: '0', num_users_2sv_protected: '0' }) } }, 'google_response_invalid'],
        ['a missing count', { days: { '2026-12-08': report('2026-12-08', { num_users: '2' }) } }, 'google_response_invalid'],
        ['a user report instead of the customer report', { days: { '2026-12-08': { usageReports: [{ ...report('2026-12-08').usageReports[0],
            entity: { type: 'USER' } }] } } }, 'google_response_invalid']
    ])('%s is refused', async (_, options, code) => {
        const g = google(options);
        await expect(client(g.fetch).readTwoStep(CODE)).rejects.toMatchObject({ code });
        if (code !== 'google_signin_invalid') expect(g.calls.at(-1)).toBe('https://oauth2.googleapis.com/revoke');
    });

    test('a client the token endpoint does not accept is a temporary failure, not a refused sign-in', async () => {
        const g = google({ tokenStatus: 401, tokenBody: { error: 'invalid_client' } });
        await expect(client(g.fetch).readTwoStep(CODE)).rejects.toMatchObject({ code: 'google_auth_failed' });
    });

    test('an oversized reply is refused without being read whole', async () => {
        let pulled = 0;
        const chunk = new Uint8Array(64 * 1024);
        const stream = new ReadableStream({ pull(controller) { pulled += 1; controller.enqueue(chunk); } });
        const fetch = jest.fn(async () => new Response(stream, { status: 200 }));
        await expect(client(fetch).readTwoStep(CODE)).rejects.toMatchObject({ code: 'google_response_too_large' });
        expect(pulled).toBeLessThan(10);
    });

    test('a domain over the user cap is refused', async () => {
        const g = google({ days: { '2026-12-08': report('2026-12-08', { num_users: '10001', num_users_2sv_enrolled: '0',
            num_users_2sv_enforced: '0', num_users_2sv_protected: '0' }) } });
        await expect(client(g.fetch).readTwoStep(CODE)).rejects.toMatchObject({ code: 'google_domain_too_large' });
    });

    test('a malformed code never reaches Google', async () => {
        const g = google();
        await expect(client(g.fetch).readTwoStep('short')).rejects.toMatchObject({ code: 'google_signin_invalid' });
        expect(g.fetch).not.toHaveBeenCalled();
    });
});
