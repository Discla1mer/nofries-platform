'use strict';

// #1409 Codex finding: a key revoked or expired while the read waits for the tenant lock is refused.
jest.mock('../api/shared/appLifecycle/postgresDashboardBootstrap', () => {
    const actual = jest.requireActual('../api/shared/appLifecycle/postgresDashboardBootstrap');
    return { ...actual, dataStorage: { ...actual.dataStorage, loadSnapshotForShare: jest.fn() } };
});
jest.mock('../api/shared/appLifecycle/paidFrameworkDecisions', () => ({
    ...jest.requireActual('../api/shared/appLifecycle/paidFrameworkDecisions'), paidSnapshot: jest.fn(async (_tx, _scope, raw) => raw) }));
jest.mock('../api/shared/apiKeys/apiKeyAccess', () => {
    const actual = jest.requireActual('../api/shared/apiKeys/apiKeyAccess');
    return { ...actual, apiKeyAccess: jest.fn(() => 'grant') };
});
const { dataStorage } = require('../api/shared/appLifecycle/postgresDashboardBootstrap');
const { createApiSummaryReader: createReader } = require('../api/shared/apiKeys/summaryRoute');
const { projectCurrentRow } = require('../api/shared/appLifecycle/dashboardRuntimeRecords');

const TOKEN = 'nfk_' + 'A'.repeat(43);
const INSTANCE = '11111111-1111-4111-8111-111111111111', EPOCH = '22222222-2222-4222-8222-222222222222';
const instanceRow = (values = {}) => projectCurrentRow('instance', { schemaVersion: 1, instanceId: INSTANCE, revision: 1, restoreEpoch: EPOCH,
    ingressStatus: 'enabled', changedAt: '2026-12-01T00:00:00.000Z', evidenceRef: 'synthetic-test-only', evidenceSha256: 'a'.repeat(64), ...values },
{ receiptId: '33333333-3333-4333-8333-333333333333' });
const createApiSummaryReader = ({ pool, epochs = () => ({ instanceId: INSTANCE, restoreEpoch: EPOCH }) }) =>
    createReader({ pool, clock: () => Date.parse('2026-12-09T00:00:00.000Z'), instanceId: INSTANCE, readExternalRuntimeEpoch: jest.fn(async () => epochs()) });
function fakePool(state) {
    const sql = [];
    const client = {
        async query(text) {
            sql.push(text);
            if (/FROM nofries\.dashboard_api_keys\s+WHERE token_sha256/.test(text)) return { rows: [{ key_id: 'k1', tenant_id: 't', organisation_id: 'o', created_by: 's' }] };
            if (/FROM nofries\.dashboard_runtime_instance/.test(text)) return { rows: [state.instance ? state.instance() : instanceRow()] };
            if (/SELECT 1 AS live/.test(text)) return { rows: state.live() ? [{ live: 1 }] : [] };
            if (/payload->>'displayName'/.test(text)) return { rows: [{ name: 'Synthetic' }] };
            return { rows: [], rowCount: 0 };
        },
        release: jest.fn()
    };
    return { sql, pool: { connect: async () => client } };
}

test('a revoke that commits while the read waits for the tenant lock makes the key unknown', async () => {
    let revoked = false;
    const { pool, sql } = fakePool({ live: () => !revoked });
    dataStorage.loadSnapshotForShare.mockImplementation(async () => { revoked = true; return {}; });
    await expect(createApiSummaryReader({ pool })(TOKEN)).resolves.toBeNull();
    expect(sql).toContain('ROLLBACK');
    expect(sql).not.toContain('COMMIT');
});

test('a key that expires during the read is refused at the end', async () => {
    let checks = 0;
    const { pool, sql } = fakePool({ live: () => (checks += 1) === 1 });
    dataStorage.loadSnapshotForShare.mockImplementation(async () => ({}));
    await expect(createApiSummaryReader({ pool })(TOKEN)).resolves.toBeNull();
    expect(checks).toBe(2);
    expect(sql).not.toContain('COMMIT');
});

test('a live key reads and commits', async () => {
    const { pool, sql } = fakePool({ live: () => true });
    dataStorage.loadSnapshotForShare.mockImplementation(async () => ({}));
    await expect(createApiSummaryReader({ pool })(TOKEN)).resolves.toMatchObject({ keyId: 'k1', body: { schemaVersion: 1, organisationId: 'o', latestCheck: null } });
    expect(sql).toContain('COMMIT');
});

test('the read takes the shared runtime instance fence before it looks up the key', async () => {
    const { pool, sql } = fakePool({ live: () => true });
    dataStorage.loadSnapshotForShare.mockImplementation(async () => ({}));
    await createApiSummaryReader({ pool })(TOKEN);
    const fence = sql.findIndex(text => /pg_advisory_xact_lock_shared\(71002/.test(text));
    expect(fence).toBeGreaterThan(-1);
    expect(fence).toBeLessThan(sql.findIndex(text => /WHERE token_sha256 = \$1/.test(text)));
});

test('fenced ingress, an old restore epoch or a moved external epoch discloses nothing', async () => {
    dataStorage.loadSnapshotForShare.mockImplementation(async () => ({}));
    for (const instance of [instanceRow({ ingressStatus: 'fenced' }), instanceRow({ restoreEpoch: '44444444-4444-4444-8444-444444444444' }),
        instanceRow({ changedAt: '2026-12-10T00:00:00.000Z' })]) {
        const { pool, sql } = fakePool({ live: () => true, instance: () => instance });
        await expect(createApiSummaryReader({ pool })(TOKEN)).rejects.toThrow('api_runtime_fenced');
        expect(sql).not.toContain('COMMIT');
        expect(sql.some(text => /WHERE token_sha256 = \$1/.test(text))).toBe(false);
    }
    // A restore during the read: the second epoch read no longer matches.
    let reads = 0;
    const { pool, sql } = fakePool({ live: () => true });
    const epochs = () => ({ instanceId: INSTANCE, restoreEpoch: (reads += 1) === 1 ? EPOCH : '44444444-4444-4444-8444-444444444444' });
    await expect(createApiSummaryReader({ pool, epochs })(TOKEN)).rejects.toThrow('api_runtime_fenced');
    expect(sql).not.toContain('COMMIT');
    // An epoch for another instance is refused before any connection.
    const connect = jest.fn();
    await expect(createApiSummaryReader({ pool: { connect }, epochs: () => ({ instanceId: EPOCH, restoreEpoch: EPOCH }) })(TOKEN)).rejects.toThrow('api_runtime_fenced');
    expect(connect).not.toHaveBeenCalled();
});

test('the reader needs the runtime instance and its epoch source', () => {
    expect(() => createReader({ pool: { connect() {} } })).toThrow('api_runtime_invalid');
    expect(() => createReader({ pool: { connect() {} }, instanceId: 'x', readExternalRuntimeEpoch: async () => ({}) })).toThrow('api_runtime_invalid');
});
