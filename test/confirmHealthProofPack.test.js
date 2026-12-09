'use strict';

const { randomUUID } = require('node:crypto');
const { prepareHealthProofPack, confirmHealthProofPack } = require('../api/shared/healthPack/confirmProofPack');
const { createContext, createClock, ncscFixture } = require('./fixtures/ncscAssessmentFixture');
const { dataStorage } = require('../api/shared/appLifecycle/postgresDashboardBootstrap');
const { tuples } = require('../api/shared/appLifecycle/paidFrameworkDecisions');

jest.mock('../api/shared/appLifecycle/postgresDashboardBootstrap', () => {
    const actual = jest.requireActual('../api/shared/appLifecycle/postgresDashboardBootstrap');
    return { ...actual, dataStorage: { ...actual.dataStorage, loadSnapshotForShare: jest.fn(), loadSnapshotForUpdate: jest.fn() } };
});

const selection = { serviceId: randomUUID(), requirementId: randomUUID(), id: 'fixture.health.proof',
    version: '1', days: 7, topics: ['restore'] };
const review = { nonce: randomUUID(), documentId: randomUUID(), stamp: 'a'.repeat(64) };
const clock = createClock('2026-12-10T12:00:00.000Z');


test('requires explicit opt-in, fixed statuses from the server and a branded actor before storage', async () => {
    const database = { withTenantTransaction: jest.fn() }, deps = { database };
    const context = await createContext(ncscFixture().scope,clock);
    for (const change of [{ topics: [] }, { topics: ['restore','restore'] }, { topics: ['notes'] }, { days: 2 },
        { approvedBy: 'test' }, { statuses: { restore: 'gap' } }, { version: 'latest' }, { confirmed: true }]) {
        await expect(prepareHealthProofPack(deps,context,{ ...selection,...change })).rejects.toMatchObject({ statusCode: 400 });
    }
    for (const change of [{}, { confirmed: false, review }, { confirmed: true, review: { ...review, stamp: '' } }]) {
        await expect(confirmHealthProofPack(deps,context,{ ...selection,...change })).rejects.toMatchObject({ statusCode: 400 });
    }
    await expect(prepareHealthProofPack(deps,{ ...context },selection)).rejects.toMatchObject({ statusCode: 403 });
    expect(database.withTenantTransaction).not.toHaveBeenCalled();
});

test.each(['viewer','read-only adviser','disabled switch'])('%s cannot prepare or confirm selected proof', async kind => {
    const adviser = kind === 'read-only adviser';
    const f = ncscFixture({ now: clock.now(), role: adviser ? 'fractional_advisor' : kind === 'viewer' ? 'viewer' : 'editor',
        service: adviser, profileRefs: tuples.map(t => ({ profileId: t.profileId,profileVersion: t.version })) });
    if (adviser) for (const assignment of f.state.advisorAssignments) assignment.permissions = ['assessment.read'];
    if (kind === 'disabled switch') f.state.flags.enabled.health_proof_pack = false;
    for (const method of ['loadSnapshotForShare','loadSnapshotForUpdate']) dataStorage[method].mockResolvedValue(f.state);
    const tx = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    const deps = { database: { withTenantTransaction: (_tenant,work) => work(tx,'f'.repeat(64)) }, clock: clock.now, loadEvidence: jest.fn() };
    const context = await createContext(f.scope,clock);
    await expect(prepareHealthProofPack(deps,context,selection)).rejects.toMatchObject({ statusCode: 403 });
    await expect(confirmHealthProofPack(deps,context,{ ...selection,confirmed: true,review })).rejects.toMatchObject({ statusCode: 403 });
    expect(deps.loadEvidence).not.toHaveBeenCalled();
    expect(tx.query.mock.calls.every(([sql]) => sql.includes('dashboard_paid_framework_access'))).toBe(true);
});
