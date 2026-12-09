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
const { createApiSummaryReader } = require('../api/shared/apiKeys/summaryRoute');

const TOKEN = 'nfk_' + 'A'.repeat(43);
function fakePool(state) {
    const sql = [];
    const client = {
        async query(text) {
            sql.push(text);
            if (/FROM nofries\.dashboard_api_keys\s+WHERE token_sha256/.test(text)) return { rows: [{ key_id: 'k1', tenant_id: 't', organisation_id: 'o', created_by: 's' }] };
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
