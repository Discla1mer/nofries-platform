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
