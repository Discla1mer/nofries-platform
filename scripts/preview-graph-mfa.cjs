'use strict';

const { createGraphReportPreview, permission } = require('../api/shared/integrations/graphMfaReport');
const { randomBytes } = require('node:crypto');
const { seal, open } = require('../api/shared/integrations/connectorTokenEnvelope');
const { fixture, NOW, SUBJECT } = require('../test/fixtures/dashboardFixture');
const { tuples } = require('../api/shared/appLifecycle/paidFrameworkDecisions');

function example() {
    const authority = JSON.parse(JSON.stringify(fixture()));
    authority.entitlementState.grants[0].frameworks.push(...tuples);
    authority.flags.frameworks.push(...tuples);
    const context = { scope: authority.scope, purpose: 'customer', accountType: 'company', identity: { subjectKey: SUBJECT }, resolvedAt: NOW };
    const snapshot = { authority, connection: null };
    const connection = { ...context.scope, mode: 'synthetic', state: 'confirmed', revision: 1,
        directoryId: '00000000-0000-4000-8000-000000000001', applicationId: '00000000-0000-4000-8000-000000000002',
        confirmedAt: new Date(Date.parse(NOW) - 8 * 86400000).toISOString(),
        expiresAt: new Date(Date.parse(NOW) + 86400000).toISOString(), tokenType: 'delegated', permission };
    const reply = { ...context.scope, directoryId: connection.directoryId, applicationId: connection.applicationId,
        revision: 1, mode: 'synthetic', lastReadAt: NOW, body: { userRoles: 'all', userTypes: 'all', totalUserCount: 20,
            userRegistrationFeatureCounts: [{ feature: 'mfaCapable', userCount: 18 }] } };
    const ports = { clock: () => NOW, loadSnapshot: async () => snapshot, readFixture: async () => reply };
    return { context, snapshot, connection, reply, ports };
}
async function main() {
    const f = example(), key = randomBytes(32), syntheticToken = Buffer.from('fictional fixture token');
    const encrypted = seal(key, f.connection, syntheticToken);
    syntheticToken.fill(0);
    const client = createGraphReportPreview({ ...f.ports, readFixture: async scope => {
        const token = open(key, scope, encrypted);
        try { return await f.ports.readFixture(scope); } finally { token.fill(0); }
    } });
    try {
        console.log(JSON.stringify(await client.read(f.context)));
        f.snapshot.connection = f.connection;
        console.log(JSON.stringify(await client.read(f.context)));
    } finally { client.disconnect(); key.fill(0); encrypted.fill(0); }
    console.log(JSON.stringify(await client.read(f.context)));
}
if (require.main === module) main().catch(() => { console.error('Preview unavailable'); process.exitCode = 1; });
module.exports = { example };
