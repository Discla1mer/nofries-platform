'use strict';

const { randomUUID } = require('node:crypto');
const { prepareSupplierRequest, confirmSupplierRequest } = require('../api/shared/healthPack/confirmSupplierRequest');
const { supplierRule } = require('../api/shared/healthPack/supplierRequest');
const { tuples } = require('../api/shared/appLifecycle/paidFrameworkDecisions');
const { dataStorage } = require('../api/shared/appLifecycle/postgresDashboardBootstrap');
const { ncscFixture, createClock, createContext, createNcscAdapters } = require('./fixtures/ncscAssessmentFixture');

jest.mock('../api/shared/appLifecycle/postgresDashboardBootstrap', () => {
    const actual = jest.requireActual('../api/shared/appLifecycle/postgresDashboardBootstrap');
    return { ...actual, dataStorage: { ...actual.dataStorage, loadSnapshotForShare: jest.fn(), loadSnapshotForUpdate: jest.fn() } };
});
const input = { serviceId: randomUUID(), requirementId: randomUUID(), id: supplierRule.id, version: supplierRule.version, topics: ['breach'] };
const review = { documentId: randomUUID(), nonce: randomUUID(), stamp: 'a'.repeat(64) };
const clock = createClock('2026-12-10T12:00:00.000Z');

test('supplier approval accepts only selected questions, the pinned edition and explicit confirmation', async () => {
    const context = await createContext(ncscFixture().scope, clock);
    const database = { withTenantTransaction: jest.fn() };
    for (const change of [{ topics: [] }, { topics: ['mfa','mfa'] }, { topics: ['backup'] }, { topics: ['free text'] },
        { id: 'other' }, { version: 'latest' }, { approvedBy: 'fixture' }, { tenantId: 'other' },
        { recipient: 'synthetic' }, { answers: [] }, { attachments: [] }, { days: 7 }]) {
        await expect(prepareSupplierRequest({ database }, context, { ...input, ...change })).rejects.toMatchObject({ statusCode: 400 });
    }
    for (const extra of [{ review }, { confirmed: false, review }, { confirmed: true }, { confirmed: true, review: { ...review, stamp: '' } }]) {
        await expect(confirmSupplierRequest({ database }, context, { ...input, ...extra })).rejects.toMatchObject({ statusCode: 400 });
    }
    await expect(prepareSupplierRequest({ database }, { ...context }, input)).rejects.toMatchObject({ statusCode: 403 });
    expect(database.withTenantTransaction).not.toHaveBeenCalled();
});

test.each(['viewer', 'read-only adviser', 'free plan', 'one paid framework', 'request disabled'])(
    '%s cannot preview or confirm a supplier request', async kind => {
        const adviser = kind === 'read-only adviser';
        const f = ncscFixture({ now: clock.now(), role: adviser ? 'fractional_advisor' : kind === 'viewer' ? 'viewer' : 'editor',
            service: adviser, profileRefs: tuples.map(t => ({ profileId: t.profileId, profileVersion: t.version })) });
        if (adviser) for (const assignment of f.state.advisorAssignments) assignment.permissions = ['assessment.read'];
        if (kind === 'request disabled') f.state.flags.enabled.health_supplier_request = false;
        if (kind === 'free plan' || kind === 'one paid framework') {
            f.state.flags.enabled.health_supplier_request = true;
            const product = f.state.entitlementState.grants.find(g => g.grantId === 'synthetic-product');
            product.frameworks = kind === 'free plan' ? [] : product.frameworks.slice(0,1);
        }
        dataStorage.loadSnapshotForShare.mockResolvedValue(f.state);
        dataStorage.loadSnapshotForUpdate.mockResolvedValue(f.state);
        const tx = { query: jest.fn().mockResolvedValue({ rows: [] }) };
        const deps = { database: { withTenantTransaction: (_tenant, work) => work(tx, 'f'.repeat(64)) }, clock: clock.now };
        const context = await createContext(f.scope, clock);
        await expect(prepareSupplierRequest(deps, context, input)).rejects.toMatchObject({ statusCode: 403 });
        await expect(confirmSupplierRequest(deps, context, { ...input, confirmed: true, review })).rejects.toMatchObject({ statusCode: 403 });
        expect(tx.query.mock.calls.every(([sql]) => sql.includes('dashboard_paid_framework_access'))).toBe(true);
    });

test('a paid request uses its own decision and rechecks paid access before returning the preview', async () => {
    const f = ncscFixture({ now: clock.now(), role: 'editor', profileRefs: tuples.map(t => ({ profileId: t.profileId, profileVersion: t.version })) });
    f.state.flags.enabled.health_proof_pack = false;
    f.state.flags.enabled.supplier_review = false;
    dataStorage.loadSnapshotForShare.mockResolvedValue(f.state);
    let withdrawn = false;
    const tx = { query: async sql => {
        if (sql.includes('dashboard_paid_framework_access')) return { rows: withdrawn ? [{ ...tuples[0], granted: false, revision: 1 }] : [] };
        if (sql.includes('dashboard_tool_records')) return { rows: [{ service_revision: '1', supplier_decision: 'needs_review' }] };
        return { rows: [{ id: supplierRule.id, version: supplierRule.version, revision: 1, sector: 'health', activities: ['supplier-management'] }] };
    } };
    const database = { withTenantTransaction: (_tenant, work) => work(tx, 'f'.repeat(64)) };
    const context = await createContext(f.scope, clock);
    const deps = { database, clock: clock.now, audit: createNcscAdapters(clock).audit };
    expect((await prepareSupplierRequest(deps, context, input)).source.citation).toEqual(supplierRule.citation);
    deps.audit = createNcscAdapters(clock, { writeEvent: async () => { withdrawn = true; } }).audit;
    await expect(prepareSupplierRequest(deps, context, input)).rejects.toMatchObject({ statusCode: 403 });
});
