'use strict';

const { createGraphMfaClient } = require('../api/shared/integrations/microsoftGraphMfaClient');

const CLIENT = '11111111-2222-4333-8444-555555555555';
const TENANT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const OTHER = 'ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const NOW = '2026-12-09T01:00:00.000Z';
const env = { NOFRIES_M365_CLIENT_ID: CLIENT, NOFRIES_M365_CLIENT_SECRET: 'synthetic-client-secret-value', NOFRIES_PUBLIC_URL: 'https://nofries.example' };
const jwt = claims => ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const user = (id, userType, isMfaRegistered, isMfaCapable) => ({ id, userType, isMfaRegistered, isMfaCapable,
    userPrincipalName: id + '@example.invalid', userDisplayName: 'Synthetic ' + id, methodsRegistered: ['microsoftAuthenticatorPush'] });

function graph({ token = { tid: TENANT, appid: CLIENT, roles: ['AuditLog.Read.All'] }, pages, tokenStatus = 200, tokenBody } = {}) {
    pages = pages || [[user('u1', 'member', true, true), user('u2', 'member', false, false), user('g1', 'guest', true, true)],
        [user('u3', 'member', true, false)]];
    return jest.fn(async (url, init) => {
        const parsed = new URL(url);
        if (parsed.origin === 'https://login.microsoftonline.com') {
            expect(init.method).toBe('POST');
            expect(parsed.pathname).toBe(`/${TENANT}/oauth2/v2.0/token`);
            const form = new URLSearchParams(init.body);
            expect(Object.fromEntries(form)).toEqual({ client_id: CLIENT, client_secret: env.NOFRIES_M365_CLIENT_SECRET,
                grant_type: 'client_credentials', scope: 'https://graph.microsoft.com/.default' });
            return json(tokenBody || { access_token: jwt(token), token_type: 'Bearer' }, tokenStatus);
        }
        expect(init.method).toBe('GET');
        expect(init.headers.Authorization).toBe('Bearer ' + jwt(token));
        const index = Number(parsed.searchParams.get('$skiptoken') || 0);
        const next = index + 1 < pages.length ? `https://graph.microsoft.com/v1.0/reports/authenticationMethods/userRegistrationDetails?$skiptoken=${index + 1}` : undefined;
        if (typeof pages[index] === 'function') return pages[index]();
        return json({ value: pages[index], ...(next ? { '@odata.nextLink': next } : {}) });
    });
}
const client = (fetch, extra = {}) => createGraphMfaClient({ env, fetch, now: () => new Date(NOW), ...extra });

describe('Microsoft Graph MFA registration reader', () => {
    test('reads every page with app-only credentials and returns member counts only', async () => {
        const fetch = graph();
        const result = await client(fetch).readMfaRegistration(TENANT);
        expect(result).toEqual({ directoryId: TENANT, readAt: NOW, usersTotal: 3, mfaRegistered: 2, mfaCapable: 1 });
        expect(fetch).toHaveBeenCalledTimes(3);
        expect(JSON.stringify(result)).not.toMatch(/example\.invalid|Synthetic|u1/);
    });

    test('passes an opaque or encrypted access token to Graph without reading it', async () => {
        const opaque = 'opaque-token-' + 'x'.repeat(40);
        const fetch = jest.fn(async (url, init) => new URL(url).origin === 'https://login.microsoftonline.com'
            ? json({ access_token: opaque, token_type: 'Bearer' })
            : (expect(init.headers.Authorization).toBe('Bearer ' + opaque), json({ value: [user('u1', 'member', true, true)] })));
        await expect(client(fetch).readMfaRegistration(TENANT)).resolves.toMatchObject({ usersTotal: 1, mfaRegistered: 1 });
    });

    test('is not configured without a client ID and secret, and makes no request', async () => {
        const fetch = jest.fn();
        const unconfigured = createGraphMfaClient({ env: {}, fetch });
        expect(unconfigured.status()).toMatchObject({ configured: false, readOnly: true, permission: 'AuditLog.Read.All' });
        await expect(unconfigured.readMfaRegistration(TENANT)).rejects.toMatchObject({ code: 'graph_not_configured' });
        await expect(client(fetch).readMfaRegistration('not-a-directory')).rejects.toMatchObject({ code: 'graph_directory_invalid' });
        expect(fetch).not.toHaveBeenCalled();
    });

    test.each([
        ['a token response without a token', { tokenBody: { token_type: 'Bearer' } }, 'graph_auth_failed'],
        ['Graph refusing the token', { pages: [() => json({ error: { code: 'InvalidAuthenticationToken' } }, 401)] }, 'graph_not_consented'],
        ['a grant without the report permission', { pages: [() => json({ error: { code: 'Authorization_RequestDenied', message: 'Insufficient privileges.' } }, 403)] }, 'graph_not_consented'],
        ['a directory that has not consented', { tokenStatus: 400, tokenBody: { error: 'invalid_client', error_codes: [7000229] } }, 'graph_not_consented'],
        ['a directory without Entra ID P1', { pages: [() => json({ error: { code: 'Authentication_RequestFromNonPremiumTenantOrB2CTenant',
            message: 'Tenant does not have a SKU required for this feature.' } }, 403)] }, 'graph_licence_required'],
        ['a duplicated user', { pages: [[user('u1', 'member', true, true)], [user('u1', 'member', true, true)]] }, 'graph_response_invalid'],
        ['a malformed row', { pages: [[{ id: 'u1', userType: 'member', isMfaRegistered: 'yes', isMfaCapable: true }]] }, 'graph_response_invalid']
    ])('fails closed on %s', async (_name, options, code) => {
        await expect(client(graph(options)).readMfaRegistration(TENANT)).rejects.toMatchObject({ code });
    });

    test('never follows a next link off the report or past the page cap', async () => {
        const offsite = jest.fn(async url => new URL(url).origin === 'https://login.microsoftonline.com'
            ? json({ access_token: jwt({ tid: TENANT, appid: CLIENT, roles: ['AuditLog.Read.All'] }) })
            : json({ value: [], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/users?$skiptoken=1' }));
        await expect(client(offsite).readMfaRegistration(TENANT)).rejects.toMatchObject({ code: 'graph_pagination_invalid' });
        expect(offsite).toHaveBeenCalledTimes(2);
        const many = graph({ pages: [[], [], [], []] });
        await expect(client(many, { maxPages: 2 }).readMfaRegistration(TENANT)).rejects.toMatchObject({ code: 'graph_directory_too_large' });
    });
});

describe('Microsoft 365 connect steps', () => {
    const redirect = 'https://nofries.example/api/dashboard/evidence/microsoft-365/consent';
    test('consent and sign-in addresses carry the app, the fixed return address and the state', () => {
        const c = client(jest.fn());
        const consent = new URL(c.consentUrl('state-one'));
        expect(consent.origin + consent.pathname).toBe('https://login.microsoftonline.com/organizations/v2.0/adminconsent');
        expect(Object.fromEntries(consent.searchParams)).toEqual({ client_id: CLIENT, scope: 'https://graph.microsoft.com/.default', redirect_uri: redirect, state: 'state-one' });
        const signIn = new URL(c.signInUrl(TENANT, 'state-two', 'nonce-two'));
        expect(signIn.pathname).toBe(`/${TENANT}/oauth2/v2.0/authorize`);
        expect(Object.fromEntries(signIn.searchParams)).toEqual({ client_id: CLIENT, response_type: 'code', redirect_uri: redirect,
            response_mode: 'query', scope: 'openid', state: 'state-two', nonce: 'nonce-two' });
        expect(() => c.signInUrl('../evil', 's', 'n')).toThrow();
        expect(createGraphMfaClient({ env: { ...env, NOFRIES_PUBLIC_URL: 'http://nofries.example' }, fetch: jest.fn() }).status().configured).toBe(false);
    });
    function redeem(idToken, status = 200) {
        return jest.fn(async (url, init) => {
            expect(url).toBe(`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`);
            expect(Object.fromEntries(new URLSearchParams(init.body))).toMatchObject({ grant_type: 'authorization_code', code: 'c'.repeat(32), redirect_uri: redirect });
            return json({ id_token: jwt(idToken) }, status);
        });
    }
    const good = { aud: CLIENT, tid: TENANT, nonce: 'nonce-two', iss: `https://login.microsoftonline.com/${TENANT}/v2.0`, oid: 'synthetic-user' };
    test('a redeemed sign-in proves only the directory id', async () => {
        await expect(client(redeem(good)).redeemSignIn(TENANT, 'c'.repeat(32), 'nonce-two')).resolves.toEqual({ directoryId: TENANT });
    });
    test.each([['another directory', { tid: OTHER }], ['another app', { aud: OTHER }], ['another nonce', { nonce: 'replayed' }],
        ['another issuer', { iss: 'https://login.microsoftonline.com/common/v2.0' }]])('refuses a sign-in for %s', async (_name, change) => {
        await expect(client(redeem({ ...good, ...change })).redeemSignIn(TENANT, 'c'.repeat(32), 'nonce-two')).rejects.toMatchObject({ code: 'graph_signin_invalid' });
    });
    test('refuses a failed or malformed code before trusting anything', async () => {
        await expect(client(redeem(good, 400)).redeemSignIn(TENANT, 'c'.repeat(32), 'nonce-two')).rejects.toMatchObject({ code: 'graph_signin_invalid' });
        const fetch = jest.fn();
        await expect(client(fetch).redeemSignIn(TENANT, 'bad code!', 'nonce-two')).rejects.toMatchObject({ code: 'graph_signin_invalid' });
        expect(fetch).not.toHaveBeenCalled();
    });
});

describe('Microsoft Graph consent check', () => {
    const answer = graphReply => jest.fn(async url => new URL(url).origin === 'https://login.microsoftonline.com'
        ? json({ access_token: 'opaque-token-' + 'x'.repeat(40) }) : graphReply(new URL(url)));
    test('reads one report row to prove the grant; a missing licence still connects', async () => {
        const ok = answer(url => { expect(url.searchParams.get('$top')).toBe('1'); return json({ value: [] }); });
        await expect(client(ok).checkConsent(TENANT)).resolves.toBe(true);
        const unlicensed = answer(() => json({ error: { message: 'Tenant does not have a SKU required for this feature.' } }, 403));
        await expect(client(unlicensed).checkConsent(TENANT)).resolves.toBe(true);
    });
    test.each([[401, {}], [403, { error: { message: 'Insufficient privileges to complete the operation.' } }]])('refuses Graph %s', async (status, body) => {
        await expect(client(answer(() => json(body, status))).checkConsent(TENANT)).rejects.toMatchObject({ code: 'graph_not_consented' });
    });
});
