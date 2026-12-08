'use strict';

const { createDattoRmmClient } = require('../api/shared/integrations/dattoRmmClient');
const { fixture, NOW, SUBJECT } = require('../test/fixtures/dashboardFixture');
const { tuples } = require('../api/shared/appLifecycle/paidFrameworkDecisions');

function example() {
    const authority = JSON.parse(JSON.stringify(fixture({ service: 'managed_endpoint' })));
    const { scope } = authority;
    authority.entitlementState.grants[0].frameworks.push(...tuples);
    authority.flags.frameworks.push(...tuples);
    const yesterday = new Date(Date.parse(NOW) - 86400000).toISOString();
    const tomorrow = new Date(Date.parse(NOW) + 86400000).toISOString();
    const providerPolicy = { system: 'datto_rmm', providerScopeId: 'synthetic-account', revision: 1,
        maxBindingAgeMs: 2 * 86400000, updatedAt: yesterday };
    const targetId = 'synthetic-target';
    const binding = { schemaVersion: 1, bindingId: 'synthetic-binding', ...scope, targetId,
        system: 'datto_rmm', providerScopeId: providerPolicy.providerScopeId, recordType: 'site',
        externalId: 'synthetic-site', status: 'verified', revision: 1,
        verifiedAt: yesterday, validUntil: tomorrow, updatedAt: yesterday, verificationEvidenceId: 'synthetic-verification' };
    const report = { mode: 'synthetic', lastReadAt: NOW, site: { accountUid: binding.providerScopeId, uid: binding.externalId },
        pages: [{ pageDetails: { count: 2, totalCount: 2, nextPageUrl: null }, devices: [
            { siteUid: binding.externalId, uid: 'device-one', lastAuditDate: yesterday,
                patchManagement: { patchStatus: 'FullyPatched' }, antivirus: { antivirusStatus: 'RunningAndUpToDate' } },
            { siteUid: binding.externalId, uid: 'device-two', lastAuditDate: yesterday,
                operatingSystem: 'Fictional Edition 1', deviceType: { type: 'Synthetic workstation' },
                patchManagement: { patchStatus: 'ApprovedPending' }, antivirus: { antivirusStatus: 'NotDetected' } }
        ] }] };
    const supportInventory = { mode: 'synthetic', ...scope, bindingId: binding.bindingId, bindingRevision: binding.revision,
        records: [{ deviceUid: 'device-two', operatingSystem: 'Fictional Edition 1', deviceType: 'Synthetic workstation',
            reviewedAt: yesterday, osSupport: 'unsupported', deviceSupport: 'supported' }] };
    return { supportInventory, authority, context: { scope, purpose: 'customer', accountType: 'company', identity: { subjectKey: SUBJECT }, resolvedAt: NOW }, binding, targetId,
        providerPolicy, confirmedBinding: { ...scope, bindingId: binding.bindingId, revision: binding.revision,
            subjectKey: SUBJECT, confirmedAt: yesterday }, report, at: NOW };
}

if (require.main === module) {
    const client = createDattoRmmClient({ env: {}, fetch: () => { throw Error('Unexpected transport'); } });
    const { report, supportInventory, ...snapshot } = example();
    const preview = client.createDeviceEvidencePreview({ loadSnapshot: async () => snapshot,
        clock: () => NOW, readFixture: async ({ selection }) => ({ selection, report, supportInventory }) });
    preview.read().then(value => console.log(JSON.stringify(value, null, 2))).catch(() => {
        console.error('Preview unavailable'); process.exitCode = 1;
    }).finally(() => preview.disconnect());
}
module.exports = { example };
