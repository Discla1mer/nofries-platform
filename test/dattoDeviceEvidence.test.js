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
        antivirus: { current: 1, attention: 1, unknown: 0 }, supportSource: 'Synthetic support inventory',
        operatingSystemSupport: { supported: 0, unsupported: 1, unknown: 1 }, deviceSupport: { supported: 1, unsupported: 0, unknown: 1 } });
});
test('old and missing audits are unknown even when provider status looks healthy', () => {
    const value = example(), [one, two] = value.report.pages[0].devices;
    one.lastAuditDate = new Date(Date.parse(value.at) - 7 * 86400000).toISOString();
    delete two.lastAuditDate;
    expect(preview(value)).toMatchObject({ patch: { unknown: 2, current: 0 }, antivirus: { unknown: 2, current: 0 } });
});
test.each([
    ['consultant account', f => { f.context.accountType = 'consultant'; }],
    ['operator session', f => { f.context.purpose = 'operator'; }],
    ['wrong organisation', v => { v.context.scope = { ...v.context.scope, organisationId: 'other' }; }],
    ['foreign support inventory', v => { v.supportInventory.tenantId = 'other'; }],
    ['old support inventory binding', v => { v.supportInventory.bindingRevision++; }],
    ['duplicate support review', v => { v.supportInventory.records.push(v.supportInventory.records[0]); }],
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

test.each(['no review', 'stale review', 'OS changed', 'device class changed'])('support stays unknown for %s', kind => {
    const v = example(), device = v.report.pages[0].devices[1];
    if (kind === 'no review') delete v.supportInventory;
    if (kind === 'stale review') v.supportInventory.records[0].reviewedAt = '2020-01-01T00:00:00.000Z';
    if (kind === 'OS changed') device.operatingSystem = 'Fictional Edition 2';
    if (kind === 'device class changed') device.deviceType.type = 'Other class';
    expect(preview(v)).toMatchObject({ operatingSystemSupport: { unsupported: 0, unknown: 2 }, deviceSupport: { unknown: 2 } });
});

test('paid advisor with assessment and evidence assignments cannot manage the connector', async () => {
    const f = example(), authority = f.authority;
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
    expect(() => preview(f)).toThrow('device_evidence_unavailable');
});

test.each(['revoke plan', 'rebind site', 'wrong tenant response', 'disconnect', 'missing site'])(
    'fixture read checks authority before and after %s', async change => {
        const { report, supportInventory, ...snapshot } = example();
        let current = snapshot, previewer;
        const readFixture = jest.fn(async ({ selection, signal }) => {
            if (change === 'revoke plan') current.authority.flags.frameworks = [];
            if (change === 'rebind site') { current.binding.revision++; current.confirmedBinding.revision++; }
            if (change === 'wrong tenant response') selection.tenantId = 'other';
            if (change === 'disconnect') { previewer.disconnect(); expect(signal.aborted).toBe(true); }
            if (change === 'missing site') current = null;
            return { selection, report, supportInventory };
        });
        previewer = client.createDeviceEvidencePreview({ loadSnapshot: async () => current, readFixture, clock: () => snapshot.at });
        if (['disconnect','missing site'].includes(change)) {
            expect(await previewer.read()).toEqual({ mode: 'not_connected', source: 'Datto RMM', lastReadAt: null });
            expect(await previewer.read()).toMatchObject({ mode: 'not_connected' });
        } else await expect(previewer.read()).rejects.toThrow('device_evidence_unavailable');
        expect(readFixture).toHaveBeenCalledTimes(1);
    });
test('unconfirmed binding cannot start a fixture read', async () => {
    const snapshot = example(), readFixture = jest.fn(); snapshot.confirmedBinding = null;
    const previewer = client.createDeviceEvidencePreview({ loadSnapshot: async () => snapshot, readFixture, clock: () => snapshot.at });
    await expect(previewer.read()).rejects.toThrow('device_evidence_unavailable');
    expect(readFixture).not.toHaveBeenCalled();
});
