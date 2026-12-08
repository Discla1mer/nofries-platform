'use strict';
const { createGraphReportPreview, endpoint, permission } = require('../api/shared/integrations/graphMfaReport');
const { example } = require('../scripts/preview-graph-mfa.cjs');

function setup() {
    const f = example(); f.snapshot.connection = f.connection;
    f.ports.readFixture = jest.fn(f.ports.readFixture);
    return f;
}
const read = f => createGraphReportPreview(f.ports).read(f.context);
test('unregistered and disconnected modes make no request', async () => {
    const f = setup(), client = createGraphReportPreview(f.ports);
    f.snapshot.connection = null;
    expect(await client.read(f.context)).toMatchObject({ state: 'not_connected', lastReadAt: null });
    f.snapshot.connection = f.connection; client.disconnect();
    expect(await client.read(f.context)).toMatchObject({ state: 'not_connected' });
    expect(f.ports.readFixture).not.toHaveBeenCalled();
});
test('one fixed delegated report produces counts without user records', async () => {
    const f = setup();
    expect(await read(f)).toEqual({ state: 'synthetic', source: 'Microsoft Graph', lastReadAt: f.reply.lastReadAt, mfaCapable: 18, total: 20 });
    expect(f.ports.readFixture).toHaveBeenCalledWith(expect.objectContaining({ origin: 'https://graph.microsoft.com', path: endpoint,
        method: 'GET', permission, directoryId: f.connection.directoryId, organisationId: f.context.scope.organisationId }));
});
test.each([
    ['consultant account', f => { f.context.accountType = 'consultant'; }],
    ['operator session', f => { f.context.purpose = 'operator'; }],
    ['free', f => { f.snapshot.authority.flags.frameworks = []; }],
    ['old single profile', f => { f.snapshot.authority.flags.frameworks.pop(); }],
    ['other organisation', f => { f.connection.organisationId = 'other'; }],
    ['other tenant', f => { f.connection.tenantId = 'other'; }],
    ['expired', f => { f.connection.expiresAt = f.reply.lastReadAt; }],
    ['unconfirmed', f => { f.connection.state = 'pending'; }],
    ['app-only permission', f => { f.connection.tokenType = 'application'; }],
    ['broader permissions', f => { f.connection.permission += ' Mail.Read'; }]
])('denies %s before reading the report', async (_, change) => {
    const f = setup(); change(f);
    await expect(read(f)).rejects.toThrow('graph_report_unavailable');
    expect(f.ports.readFixture).not.toHaveBeenCalled();
});
test.each(['directoryId', 'organisationId', 'tenantId', 'applicationId', 'revision', 'mode'])('drops mismatched %s in response', async key => {
    const f = setup(); f.reply[key] = 'other';
    await expect(read(f)).rejects.toThrow('graph_report_unavailable');
});
test('rechecks connection revision before projecting results', async () => {
    const f = setup();
    f.ports.readFixture.mockImplementation(() => { f.connection.revision++; return f.reply; });
    await expect(read(f)).rejects.toThrow('graph_report_unavailable');
});
test('disconnect cancels an in-flight fixture read and suppresses its late result', async () => {
    const f = setup(); let client;
    f.ports.readFixture.mockImplementation(({ signal }) => { client.disconnect(); expect(signal.aborted).toBe(true); return f.reply; });
    client = createGraphReportPreview(f.ports);
    expect(await client.read(f.context)).toMatchObject({ state: 'not_connected', mfaCapable: null });
});
test('missing or expired counts are unknown; invalid denominators are rejected', async () => {
    const f = setup(); f.reply.body.totalUserCount = 1;
    await expect(read(f)).rejects.toThrow('graph_report_unavailable');
    f.reply.body.totalUserCount = 20; f.reply.lastReadAt = f.connection.confirmedAt;
    expect(await read(f)).toMatchObject({ state: 'synthetic', mfaCapable: null, total: null });
    f.reply.body.userRegistrationFeatureCounts = [];
    expect(await read(f)).toMatchObject({ mfaCapable: null, total: null });
});

test('paid advisor with assessment and evidence assignments cannot manage the connector', async () => {
    const f = setup(), authority = f.snapshot.authority;
    const { fixture } = require('./fixtures/dashboardFixture');
    const advisor = fixture({ role: 'fractional_advisor', service: 'fractional_advisory' });
    authority.membershipState = advisor.membershipState;
    authority.advisorAssignments = [{ ...advisor.advisorAssignments.cyber_security,
        modules: ['cyber_security', 'evidence'], permissions: ['assessment.write', 'evidence.link'] }];
    authority.entitlementState.grants.push({ ...advisor.entitlementState.grants[1],
        grantId: 'synthetic-advisory', coverage: [], actions: [] });
    authority.flags.enabled['service:fractional_advisory'] = true;
    const { resolveAssessmentAccess, resolveEvidenceAccess } = require('../api/shared/appLifecycle/dashboardResourceAuthority');
    expect(resolveAssessmentAccess(authority, f.context, 'assessment.write', f.context.resolvedAt, () => true)).toBeTruthy();
    expect(resolveEvidenceAccess(authority, f.context, f.context.resolvedAt, 'evidence.link')).toBeTruthy();
    await expect(read(f)).rejects.toThrow('graph_report_unavailable');
    expect(f.ports.readFixture).not.toHaveBeenCalled();
});

test('an explicitly absent scoped report returns unknown without inventing a read timestamp', async () => {
    const f = setup(); Object.assign(f.reply, { available: false, lastReadAt: null, body: null });
    expect(await read(f)).toEqual({ state: 'synthetic', source: 'Microsoft Graph', mfaCapable: null, total: null, lastReadAt: null });
    f.reply.tenantId = 'other';
    await expect(read(f)).rejects.toThrow('graph_report_unavailable');
    f.reply.tenantId = f.context.scope.tenantId; delete f.reply.available;
    await expect(read(f)).rejects.toThrow('graph_report_unavailable');
});
