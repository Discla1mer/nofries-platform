'use strict';
const { randomUUID } = require('node:crypto');
const { createClock, createContext, createNcscAdapters, ncscFixture } = require('./fixtures/ncscAssessmentFixture');
const { dataStorage } = require('../api/shared/appLifecycle/postgresDashboardBootstrap');
const { tuples } = require('../api/shared/appLifecycle/paidFrameworkDecisions');
const { readHealthProofPack, FEATURE } = require('../api/shared/healthPack/privateProofReader');
jest.mock('../api/shared/appLifecycle/postgresDashboardBootstrap', () => {
    const actual = jest.requireActual('../api/shared/appLifecycle/postgresDashboardBootstrap');
    return { ...actual, dataStorage: { ...actual.dataStorage, loadSnapshotForShare: jest.fn() } };
});
const at = '2026-12-10T12:00:00.000Z';
const selected = { serviceId: randomUUID(), documentId: randomUUID() };
async function example(role = 'editor') {
    const f = ncscFixture({ now: at, role, service: role === 'fractional_advisor', profileRefs: tuples.map(t => ({ profileId: t.profileId, profileVersion: t.version })) });
    const clock = createClock(at), context = await createContext(f.scope, clock);
    const h = { ...f, context, clock, decisions: [], bound: true, lookups: 0, committed: false };
    h.row = { id: 'nz.health.supplier-proof-review', version: '1', sector: 'health', activities: ['supplier-management'],
        approved_at: new Date(Date.parse(at) - 3600000), lifetime_days: 1, restore: 'reviewed', mfa: null, access: null,
        backup: null, breach: null, logging: null, offshore: 'unknown', privateNote: 'fixture-only' };
    dataStorage.loadSnapshotForShare.mockResolvedValue(f.state);
    const tx = { query: async (sql, params) => {
        expect(params.slice(0,2)).toEqual([f.scope.tenantId,f.scope.organisationId]);
        if (sql.includes('dashboard_paid_framework_access')) return { rows: h.decisions };
        if (sql.includes('set_config')) {
            expect(params.slice(2)).toEqual([selected.serviceId,context.identity.subjectKey,'pack']);
            return { rowCount: Number(h.bound) };
        }
        expect(params.slice(2)).toEqual([selected.serviceId,selected.documentId]);
        if (h.missingStorage) throw new Error('relation fixture-private failed');
        h.lookups++; return { rows: h.row ? [h.row] : [] };
    } };
    h.database = { withTenantTransaction: jest.fn(async (_tenant, work) => {
        const value = await work(tx);
        if (h.fenceLost) throw new Error('fixture generation changed');
        h.committed = true; return value;
    }) };
    const { audit } = createNcscAdapters(clock, { writeEvent: async event => { h.event = event; h.afterAudit?.(); } });
    h.read = (selector = selected, who = context) => readHealthProofPack({ database: h.database, audit, clock: clock.now }, who, selector);
    return h;
}
test('an existing paid editor reads only opted-in labels, statuses and expiry', async () => {
    const h = await example();
    expect(await h.read()).toEqual({ expiresAt: '2026-12-11T11:00:00.000Z', items: [
        { topic: 'Restore test', status: 'Evidence reviewed' }, { topic: 'Offshore support', status: 'Evidence not reviewed' }
    ] });
    expect(h.event).toMatchObject({ action: 'assessment.read', module: 'cyber_security', result: 'succeeded' });
    expect(JSON.stringify(h.event)).not.toContain(selected.serviceId);
    expect(h.committed).toBe(true);
});
test('an assigned adviser retains their existing scoped read permission', async () => {
    const h = await example('fractional_advisor');
    expect((await h.read()).items).toHaveLength(2);
});
test('an unavailable 0052 table returns a bounded service error and rolls back', async () => {
    const h = await example(); h.missingStorage = true;
    await expect(h.read()).rejects.toMatchObject({ message: 'health_proof_unavailable', statusCode: 503 });
    expect(h.committed).toBe(false);
});
test.each(['disabled','free plan','single grant','plan revoke','suspended','viewer','unassigned adviser'])('%s cannot look up fields', async kind => {
    const h = await example(kind === 'viewer' ? 'viewer' : kind === 'unassigned adviser' ? 'fractional_advisor' : 'editor');
    if (kind === 'disabled') h.state.flags.enabled[FEATURE] = false;
    if (kind === 'free plan') {
        h.state.flags.enabled[FEATURE] = true;
        h.state.entitlementState.grants.find(g => g.code === 'dashboard_govern').frameworks = [];
    }
    if (kind === 'single grant') h.state.entitlementState.grants.find(g => g.code === 'dashboard_govern').frameworks.pop();
    if (kind === 'plan revoke') h.decisions.push({ ...tuples[0], granted: false });
    if (kind === 'suspended') h.state.membershipState.memberships[0].status = 'suspended';
    if (kind === 'unassigned adviser') h.state.advisorAssignments = [];
    await expect(h.read()).rejects.toMatchObject({ statusCode: 403 });
    expect(h.lookups).toBe(0); expect(h.event).toBeUndefined();
});
test('forged context and authority-bearing selectors fail before opening a transaction', async () => {
    const h = await example();
    await expect(h.read(selected, { ...h.context })).rejects.toMatchObject({ statusCode: 403 });
    for (const input of [{ ...selected, tenantId: 'other' }, { ...selected, approved: true }, { ...selected, documentId: '*' }]) {
        await expect(h.read(input)).rejects.toMatchObject({ statusCode: 400 });
    }
    expect(h.database.withTenantTransaction).not.toHaveBeenCalled();
});
test.each(['unknown edition','floating edition','excluded','unknown scope','missing','unbound'])('%s withholds the pack', async kind => {
    const h = await example();
    if (kind === 'unknown edition') h.row.version = 'absent';
    if (kind === 'floating edition') h.row.version = 'latest';
    if (kind === 'excluded') h.row.sector = 'retail';
    if (kind === 'unknown scope') h.row.sector = null;
    if (kind === 'missing') h.row = null;
    if (kind === 'unbound') h.bound = false;
    await expect(h.read()).rejects.toMatchObject({ code: 'health_proof_denied' });
    expect(h.committed).toBe(false);
});
test.each(['expiry','adviser assignment end','decision revoked','row withdrawn','stale generation','audit failure'])(
    '%s during review withholds the result', async kind => {
        const h = await example(kind === 'adviser assignment end' ? 'fractional_advisor' : 'editor');
        if (kind === 'adviser assignment end') h.row.lifetime_days = 7;
        h.afterAudit = () => {
            if (kind === 'expiry') h.clock.set('2026-12-11T11:00:00.000Z');
            if (kind === 'adviser assignment end') h.clock.advance(86400000);
            if (kind === 'decision revoked') h.decisions.push({ ...tuples[0], granted: false });
            if (kind === 'row withdrawn') h.row = null;
            if (kind === 'stale generation') h.fenceLost = true;
            if (kind === 'audit failure') throw new Error('private fixture detail');
        };
        await expect(h.read()).rejects.toMatchObject({ statusCode: ['audit failure','stale generation'].includes(kind) ? 503 : 403 });
        expect(h.committed).toBe(false);
    });
