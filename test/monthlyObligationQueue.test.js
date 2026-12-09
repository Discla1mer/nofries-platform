'use strict';
const { ncscFixture, createClock, createContext, createNcscAdapters, NOW } = require('./fixtures/ncscAssessmentFixture');
const { tuples } = require('../api/shared/appLifecycle/paidFrameworkDecisions');
const { dataStorage } = require('../api/shared/appLifecycle/postgresDashboardBootstrap');
const { saveReviewScope, linkReviewRequirement, readReviewScope } = require('../api/shared/obligations/reviewSetup');
const { recordSelfReportedReview } = require('../api/shared/obligations/recordReview');
const { readMonthlyQueue, FEATURE } = require('../api/shared/obligations/monthlyReviewQueue');
jest.mock('../api/shared/appLifecycle/postgresDashboardBootstrap', () => {
    const actual = jest.requireActual('../api/shared/appLifecycle/postgresDashboardBootstrap');
    return { ...actual, dataStorage: { ...actual.dataStorage, loadSnapshotForShare: jest.fn(), loadSnapshotForUpdate: jest.fn() } };
});

const pin = { id: 'example.contract.supplier-review', version: '1' };
const first = { requirementId: 'aaaa0000-0000-4000-8000-000000000001', ...pin };
const due = { ...first, reviewId: 'aaaa0000-0000-4000-8000-000000000002', proofKind: 'document_reviewed', observedOn: '2026-01-31', reviewedOn: '2026-01-31',
    reviewedByMe: false, proofAgeDays: 219, dueOn: '2026-02-28', reviewed_by: 'private-subject', extra: 'private-text' };
async function harness(options = {}) {
    const f = ncscFixture({ profileRefs: tuples.map(pin => ({ profileId: pin.profileId, profileVersion: pin.version })), ...options });
    const clock = createClock(), context = await createContext(f.scope, clock);
    const { audit, events } = createNcscAdapters(clock);
    const h = { ...f, clock, events, records: [due], decisions: [], reads: 0, committed: false, trace: [] };
    const tx = { query: async (sql, params) => {
        expect(params.slice(0, 2)).toEqual([f.scope.tenantId, f.scope.organisationId]);
        if (sql.includes('dashboard_paid_framework_access')) return { rows: h.decisions };
        h.reads++;
        if (sql.includes('dashboard_obligation_profiles')) return { rows: [{ sector: null, auPresence: 'yes' }] };
        expect(sql).toContain('dashboard_obligation_links');
        expect(params.slice(2,4)).toEqual([context.identity.subjectKey, NOW.slice(0,10)]);
        return { rows: h.records };
    } };
    dataStorage.loadSnapshotForShare.mockImplementation(async (actual, scope) => {
        expect(actual).toBe(tx); expect(scope).toEqual(f.scope); return f.state;
    });
    dataStorage.loadSnapshotForUpdate.mockImplementation(dataStorage.loadSnapshotForShare.getMockImplementation());
    const database = { withTenantTransaction: jest.fn(async (tenant, work) => {
        expect(tenant).toBe(f.scope.tenantId); const result = await work(tx); h.committed = true; return result;
    }) };
    const decide = jest.fn((ref, profile, asOf) => {
        expect(profile).toEqual({ auPresence: 'yes' });
        return { ...ref, status: 'applies', asOf };
    });
    h.decide = decide; h.database = database; h.context = context;
    const setup = { database, clock: clock.now, audit };
    h.saveProfile = input => saveReviewScope(setup, context, input);
    h.readProfile = () => readReviewScope(setup, context);
    h.link = input => linkReviewRequirement(setup, context, input);
    h.save = input => recordSelfReportedReview({ database, clock: clock.now, audit, decide }, context, input);
    h.read = (cursor = null, selected = context) => readMonthlyQueue({ database, clock: clock.now, audit, decide }, selected, cursor);
    return h;
}
afterEach(() => jest.clearAllMocks());

test('paid reviewer sees scoped proof age and attribution, and a bounded audit records the read', async () => {
    const h = await harness({ role: 'editor' });
    const result = await h.read();
    expect(result).toEqual({ schemaVersion: 1, asOf: NOW.slice(0,10), next: null, items: [
        { ...first, applicability: 'applies', dueOn: '2026-02-28', proof: { reviewId: due.reviewId, kind: 'document_reviewed',
            observedOn: '2026-01-31', ageDays: 219, reviewedOn: '2026-01-31', reviewedBy: 'colleague' } }
    ] });
    expect(h.events).toHaveLength(1);
    expect(h.events[0]).toMatchObject({ ...h.scope, module: 'cyber_security', action: 'assessment.read' });
    expect(JSON.stringify(h.events)).not.toContain(first.id);
});

test.each(['feature disabled','free plan','single profile','revoked decision','suspended membership',
    'cross organisation','cross tenant','unassigned adviser','expired adviser','viewer'])(
    '%s cannot read profile or proof rows', async kind => {
        const h = await harness(kind.endsWith('adviser') ? { role: 'fractional_advisor', service: true } : { role: kind === 'viewer' ? 'viewer' : 'admin' });
        const grant = h.state.entitlementState.grants.find(x => x.modules.includes('cyber_security'));
        h.state.flags.enabled[FEATURE] = kind !== 'feature disabled';
        if (kind === 'free plan') grant.frameworks = [{ moduleId: 'cyber_security',profileId: 'free-check',version: '1' }];
        if (kind === 'single profile') grant.frameworks.pop();
        if (kind === 'revoked decision') h.decisions.push({ ...tuples[0], granted: false });
        if (kind === 'suspended membership') h.state.membershipState.memberships[0].status = 'suspended';
        if (kind === 'cross organisation') h.state.flags.organisationId = 'another-organisation';
        if (kind === 'cross tenant') h.state.entitlementState.tenantId = 'another-tenant';
        if (kind === 'unassigned adviser') h.state.advisorAssignments = [];
        if (kind === 'expired adviser') h.clock.advance(86400001);
        await expect(h.read()).rejects.toMatchObject({ statusCode: 403 });
        expect(h.reads).toBe(0); expect(h.events).toHaveLength(0); expect(h.committed).toBe(false);
    });

test('forged contexts and scope-bearing cursors fail before opening the transaction', async () => {
    const h = await harness();
    await expect(h.read(null, { ...h.context })).rejects.toMatchObject({ statusCode: 403 });
    await expect(h.read({ ...first, tenantId: 'another' })).rejects.toMatchObject({ statusCode: 400 });
    expect(h.database.withTenantTransaction).not.toHaveBeenCalled();
});

test('catalogue gaps and incomplete profiles stay visible; exclusions, drafts and future editions do not become due', async () => {
    const h = await harness();
    h.records = ['unknown','missing','excluded','future','draft'].map(id =>
        ({ ...due, id, proofKind: null, dueOn: null }));
    h.decide.mockImplementation((ref, _profile, asOf) => ref.id === 'missing' ? null : { ...ref, asOf, status: ref.id });
    const result = await h.read();
    expect(result.items.map(x => [x.applicability, x.proof])).toEqual([['unknown', null], ['edition_unavailable', null]]);
    h.decide.mockReturnValue({ ...pin, version: 'another', asOf: NOW.slice(0,10), status: 'applies' });
    await expect(h.read()).rejects.toMatchObject({ statusCode: 503 });
});

test('filtered pages advance using the last scanned link', async () => {
    const h = await harness();
    h.records = Array.from({ length: 51 }, (_, i) => ({ ...due, version: String(i + 1) }));
    h.decide.mockImplementation((ref, _profile, asOf) => ({ ...ref, asOf, status: 'draft' }));
    const result = await h.read();
    expect(result.items).toEqual([]);
    expect(result.next).toEqual({ ...first, version: '50' });
});

test('access expiring after lookup withholds the page', async () => {
    const h = await harness({ role: 'fractional_advisor', service: true });
    h.decide.mockImplementation((ref, _profile, asOf) => {
        h.clock.advance(86400001);
        return { ...ref, asOf, status: 'applies' };
    });
    await expect(h.read()).rejects.toMatchObject({ statusCode: 403 });
    expect(h.committed).toBe(false);
});

const op = { ...first, reviewId: 'bbbb0000-0000-4000-8000-000000000003', expectedReviewId: null, observedOn: '2026-01-01' };
test.each(['viewer','feature disabled','revoked plan','free plan','read-only adviser','wrong organisation','wrong tenant'])(
    'proof write refuses %s before looking up the linked requirement', async reason => {
        const h = await harness(reason === 'read-only adviser'
            ? { role: 'fractional_advisor', service: true } : { role: reason === 'viewer' ? 'viewer' : 'admin' });
        if (reason === 'feature disabled') h.state.flags.enabled[FEATURE] = false;
        if (reason === 'revoked plan') h.decisions = [{ ...tuples[1], granted: false }];
        if (reason === 'free plan') h.state.entitlementState.grants[0].frameworks = [];
        if (reason === 'wrong tenant') h.state.entitlementState.tenantId = 'another';
        if (reason === 'wrong organisation') h.state.flags.organisationId = 'another';
        if (reason === 'read-only adviser') h.state.advisorAssignments[0].permissions = ['assessment.read'];
        await expect(h.save(op)).rejects.toMatchObject({ statusCode: 403 });
        expect(h.reads).toBe(0); expect(h.events).toHaveLength(0);
    });
test.each([{ reviewedBy: 'synthetic' }, { proofKind: 'document_reviewed' }, { organisationId: 'peer' },
    { tenantId: 'other' }, { observedOn: ['2026-01-01'] }, { observedOn: '2026-02-30' }, { note: 'free text' }])('rejects injected proof metadata before opening a transaction', async patch => {
    const h = await harness();
    await expect(h.save({ ...op, ...patch })).rejects.toMatchObject({ statusCode: 400 });
    expect(h.database.withTenantTransaction).not.toHaveBeenCalled();
});

test.each([{ tenantId: 'peer' }, { auPresence: 'some text' }, { activities: 'supplier-management' },
    { activities: ['supplier-management','supplier-management'] }])('profile rejects invalid or private scope fields', async profile => {
    const h = await harness();
    await expect(h.saveProfile({ profile, expectedRevision: null })).rejects.toMatchObject({ statusCode: 400 });
    expect(h.database.withTenantTransaction).not.toHaveBeenCalled();
});
test.each(['viewer','feature disabled','single profile','cross scope','cross tenant','revoked plan','suspended member','free plan'])('refuses profile and link changes for %s', async why => {
    const h = await harness({ role: why === 'viewer' ? 'viewer' : 'editor' });
    if (why === 'feature disabled') h.state.flags.enabled[FEATURE] = false;
    if (why === 'single profile') h.state.entitlementState.grants[0].frameworks.pop();
    if (why === 'cross scope') h.state.entitlementState.organisationId = 'peer';
    if (why === 'free plan') h.state.entitlementState.grants[0].frameworks = [];
    if (why === 'cross tenant') h.state.entitlementState.tenantId = 'peer';
    if (why === 'revoked plan') h.decisions = [{ ...tuples[0], granted: false }];
    if (why === 'suspended member') h.state.membershipState.memberships[0].status = 'suspended';
    await expect(h.readProfile()).rejects.toMatchObject({ statusCode: 403 });
    await expect(h.saveProfile({ profile: {}, expectedRevision: null })).rejects.toMatchObject({ statusCode: 403 });
    await expect(h.link(first)).rejects.toMatchObject({ statusCode: 403 });
    expect(h.reads).toBe(0); expect(h.events).toHaveLength(0);
});

test.each([{ tenantId: 'peer' }, { organisationId: 'peer' }, { createdBy: 'other' }, { version: 'latest' }])(
    'link rejects scope, attribution or a floating edition before lookup', async patch => {
        const h = await harness();
        await expect(h.link({ ...first, ...patch })).rejects.toMatchObject({ statusCode: 400 });
        expect(h.database.withTenantTransaction).not.toHaveBeenCalled();
    });
