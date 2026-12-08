'use strict';
const { createDattoRmmClient } = require('../api/shared/integrations/dattoRmmClient');
const { example } = require('../scripts/preview-datto-device-evidence.cjs');

const transport = jest.fn(() => { throw Error('Unexpected transport'); });
const client = createDattoRmmClient({ env: {}, fetch: transport });
const preview = value => client.previewDeviceEvidence(value);
afterEach(() => expect(transport).not.toHaveBeenCalled());

test('offline client projects only bounded aggregate counts and provenance', () => {
    const value = example(), row = value.report.pages[0].devices[0];
    row.hostname = 'private-synthetic-label';
    row.operatingSystem = 'free text';
    expect(preview(value)).toEqual({ mode: 'synthetic', source: 'Datto RMM', lastReadAt: value.at,
        devices: 2, patch: { current: 1, attention: 1, unknown: 0 },
        antivirus: { current: 1, attention: 1, unknown: 0 }, operatingSystemSupport: { status: 'unknown' } });
});
test('old and missing audits are unknown even when provider status looks healthy', () => {
    const value = example(), [one, two] = value.report.pages[0].devices;
    one.lastAuditDate = new Date(Date.parse(value.at) - 7 * 86400000).toISOString();
    delete two.lastAuditDate;
    expect(preview(value)).toMatchObject({ patch: { unknown: 2, current: 0 }, antivirus: { unknown: 2, current: 0 } });
});
test.each([
    ['wrong organisation', v => { v.context.scope = { ...v.context.scope, organisationId: 'other' }; }],
    ['wrong tenant', v => { v.binding.tenantId = 'other'; }],
    ['disconnected', v => { v.binding.status = 'revoked'; }],
    ['different account', v => { v.report.site.accountUid = 'other'; }],
    ['different site', v => { v.report.pages[0].devices[0].siteUid = 'other'; }],
    ['changed scope', v => { v.providerPolicy.providerScopeId = 'other'; }],
    ['no managed service', v => { v.authority.entitlementState.grants.pop(); }],
    ['free plan', v => { v.authority.flags.frameworks = []; }],
    ['old single-profile access', v => { v.authority.flags.frameworks.pop(); }],
    ['confirmation missing', v => { v.confirmedBinding = null; }],
    ['confirmation superseded', v => { v.binding.revision++; }],
    ['stale binding', v => { v.providerPolicy.maxBindingAgeMs = 1000; }],
    ['partial page', v => { v.report.pages[0].pageDetails.nextPageUrl = 'unread'; }],
    ['incomplete result', v => { v.report.pages[0].pageDetails.totalCount++; }],
    ['duplicate device', v => { v.report.pages[0].devices[1].uid = 'device-one'; }],
    ['live evidence', v => { v.report.mode = 'live'; }]
])('denies %s without contacting a provider', (_, change) => {
    const value = example(); change(value);
    expect(() => preview(value)).toThrow('device_evidence_unavailable');
});
