'use strict';

const { createGraphMfaClient, REPORT } = require('../api/shared/integrations/microsoftGraphMfaClient');
const directory = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const settings = { NOFRIES_M365_CLIENT_ID: '11111111-2222-4333-8444-555555555555', NOFRIES_M365_CLIENT_SECRET: 'synthetic-test-only',
    NOFRIES_PUBLIC_URL: 'https://nofries.example', NOFRIES_M365_CHECKS_ENABLED: 'true' };
const now = new Date('2026-12-12T00:00:00Z'), ago = days => new Date(now - days * 86400000).toISOString();
const graph = 'https://graph.microsoft.com';
const policies = '/v1.0/identity/conditionalAccess/policies?$select=id,state,conditions,grantControls';
const defaults = '/v1.0/policies/identitySecurityDefaultsEnforcementPolicy?$select=isEnabled';
const users = '/v1.0/users?$select=id,userType,accountEnabled', activity = users + ',signInActivity';
const devices = '/v1.0/deviceManagement/managedDevices?$select=id,isEncrypted,complianceState,lastSyncDateTime';
const admin = { id: 'admin-a', isAdmin: true, isMfaRegistered: true, isMfaCapable: true, lastUpdatedDateTime: ago(1), userDisplayName: 'Fictional' };
const block = { state: 'enabled', conditions: { clientAppTypes: ['exchangeActiveSync', 'other'] }, grantControls: { builtInControls: ['block'] } };
const member = (id, time) => ({ id, accountEnabled: true, userType: 'Member', signInActivity: { lastSuccessfulSignInDateTime: time } });
const device = { isEncrypted: true, complianceState: 'compliant', lastSyncDateTime: ago(2) };
const group = (matched, total) => ({ matched, total });

function fixture(replies = {}, options = {}) {
    const fetch = jest.fn(async url => {
        if (url === 'https://login.microsoftonline.com/' + directory + '/oauth2/v2.0/token') return Response.json({ access_token: 'fixture' });
        const reply = replies[url.slice(graph.length)] ?? { value: [] };
        return typeof reply === 'number' ? Response.json({}, { status: reply }) : Response.json(reply);
    });
    const client = createGraphMfaClient({ env: settings, now: () => now, fetch, ...options });
    const recheck = jest.fn();
    return { client, fetch, recheck, read: () => client.readChecks(directory, recheck) };
}

test.each([undefined, 'false', 'True', '1', true])('flag %s keeps the normal reader and omits extra checks', flag => {
    const { client, fetch } = fixture({}, { env: { ...settings, NOFRIES_M365_CHECKS_ENABLED: flag } });
    expect(client.status().configured).toBe(true);
    expect(client.readChecks).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
});

test('fixed tenant, GET projections, every page and aggregate counts only', async () => {
    const next = REPORT + '?$skiptoken=more';
    const h = fixture({
        [REPORT]: { value: [admin, { id: 'member', isAdmin: false, lastUpdatedDateTime: ago(1) }], '@odata.nextLink': graph + next },
        [next]: { value: [{ ...admin, id: 'b', isMfaCapable: false }] },
        [defaults]: { isEnabled: false },
        [policies]: { value: [{ id: 'p', ...block }, { id: 'q', ...block, state: 'enabledForReportingButNotEnforced' },
            { id: 'r', ...block, state: 'disabled' }, { id: 's', ...block, conditions: { clientAppTypes: ['other'] } }] },
        [activity]: { value: [member('m1', ago(90)), member('m2', ago(89)),
            { ...member('m5', ago(91)), accountEnabled: false }, { id: 'g', accountEnabled: true, userType: 'Guest' }] },
        [devices]: { value: [{ id: 'd1', ...device },
            { id: 'd3', ...device, isEncrypted: false, complianceState: 'noncompliant', serialNumber: 'fictional' }] }
    });
    expect(await h.read()).toEqual({ directoryId: directory, readAt: now.getTime(), expiresAt: Date.parse(ago(-5)), defaults: false,
        adminMfa: group(2, 2), adminCapable: group(1, 2), legacy: group(1, 4), inactive: group(1, 2),
        guests: group(1, 3), encryption: group(1, 2), compliance: group(1, 2) });
    expect(h.fetch.mock.calls.slice(1)).toEqual([REPORT, next, defaults, policies, activity, devices].map(path => [
        graph + path, expect.objectContaining({ method: 'GET', redirect: 'error', headers: { Accept: 'application/json', Authorization: 'Bearer fixture' } })]));
    expect(h.recheck).toHaveBeenCalledTimes(6);
});

test('unlicensed and empty sources yield no coverage, ordinary guests can still be counted', async () => {
    const h = fixture({ [REPORT]: 403, [defaults]: 403, [activity]: 403, [devices]: 403,
        [users]: { value: [member('x', ago(99)), { id: 'g', accountEnabled: true, userType: 'Guest' }] } });
    expect(await h.read()).toEqual({ directoryId: directory, readAt: now.getTime(), expiresAt: Date.parse(ago(-7)), defaults: null, guests: group(1, 2) });
});

test.each([
    [{ [REPORT]: 401 }], [{ [REPORT]: 429 }], [{ [REPORT]: { value: [admin, admin] } }], [{ [REPORT]: { value: [admin] } }, { maxUsers: 0 }],
    [{ [REPORT]: { value: [admin], '@odata.nextLink': graph + users } }],
    [{ [REPORT]: { value: [admin], '@odata.nextLink': graph + REPORT } }],
    [{ [REPORT]: { value: [admin], '@odata.nextLink': graph + REPORT + '?$skiptoken=more' } }, { maxPages: 1 }],
    [{ [devices]: { value: [], '@odata.nextLink': graph + '/v1.0/deviceManagement/managedDevices?$skiptoken=2' } }],
    [{ [activity]: { value: [member('x', ago(89))], '@odata.nextLink': graph + activity + '&$skiptoken=2' }, [activity + '&$skiptoken=2']: 403 }]
])('no partial result on invalid or interrupted source %#', async (replies, options = {}) => {
    await expect(fixture(replies, options).read()).rejects.toThrow();
});

test('revocation between requests stops further reads', async () => {
    const h = fixture();
    h.recheck.mockResolvedValueOnce().mockRejectedValueOnce(new Error('changed'));
    await expect(h.read()).rejects.toThrow('changed');
    expect(h.fetch).toHaveBeenCalledTimes(2);
});

test('turning off the checks during a read stops the next page without affecting the MFA reader', async () => {
    const env = { ...settings };
    const h = fixture({}, { env });
    h.recheck.mockResolvedValueOnce().mockImplementationOnce(() => { delete env.NOFRIES_M365_CHECKS_ENABLED; });
    await expect(h.read()).rejects.toMatchObject({ code: 'graph_not_configured' });
    expect(h.fetch).toHaveBeenCalledTimes(2);
    await expect(h.client.readMfaRegistration(directory)).resolves.toMatchObject({ usersTotal: 0 });
});

test.each([null, ago(7), '2026-02-31T00:00:00Z'])('source timestamp %s withholds affected counts', async stamp => {
    const h = fixture({
        [REPORT]: { value: [admin, { ...admin, id: 'b', lastUpdatedDateTime: stamp }] },
        [policies]: { value: [{ ...block, id: 'p', conditions: { clientAppTypes: ['unknownFutureValue'] } },
            { ...block, id: 'q', grantControls: { builtInControls: ['block', 'unsupported'] } }] },
        [activity]: { value: [{ ...member('m', null), signInActivity: { lastSignInDateTime: ago(120) } },
            member('n', '2023-11-30T23:59:59Z'), member('o', '0001-01-01T00:00:00Z')] },
        [devices]: { value: [{ id: 'd', ...device, lastSyncDateTime: stamp }, { id: 'e', ...device }] }
    });
    expect(await h.read()).toMatchObject({ adminMfa: null, adminCapable: null, legacy: null, inactive: null,
        guests: group(0, 3), encryption: null, compliance: null });
});

test.each([null, ago(-1), '2023-11-30T23:59:59Z'])('partial results stay unavailable with sign-in %s', async stamp => {
    const h = fixture({ [REPORT]: { value: [admin, { ...admin, id: 'b', isAdmin: undefined }] },
        [activity]: { value: [member('m', ago(95)), member('n', stamp)] },
        [devices]: { value: [{ id: 'd', ...device }, { id: 'e', ...device, complianceState: 'inGracePeriod' }] } });
    expect(await h.read()).toMatchObject({ adminMfa: null, adminCapable: null, inactive: null, encryption: group(2, 2), compliance: null });
});
