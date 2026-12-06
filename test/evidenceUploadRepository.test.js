'use strict';
// Evidence uploads (#999): controlled adapters establish ordering, authority and
// verdict handling; the evidence domain itself checks every command and state.
jest.mock('../api/shared/appLifecycle/postgresDashboardBootstrap', () => {
    const actual = jest.requireActual('../api/shared/appLifecycle/postgresDashboardBootstrap');
    return { ...actual, dataStorage: { ...actual.dataStorage, loadSnapshotForUpdate: jest.fn() } };
});
jest.mock('../api/shared/evidenceLifecycle/postgresEvidenceStore', () => ({ createPostgresEvidenceStore: jest.fn() }));
const crypto = require('node:crypto');
const { dataStorage } = require('../api/shared/appLifecycle/postgresDashboardBootstrap');
const { createPostgresEvidenceStore } = require('../api/shared/evidenceLifecycle/postgresEvidenceStore');
const { createPostgresEvidenceMetadataRepository } = require('../api/shared/appLifecycle/postgresEvidenceMetadataRepository');
const { createDashboardAudit } = require('../api/shared/appLifecycle/dashboardAudit');
const { applyAnyEvidenceCommand, normaliseAnyEvidenceCommand } = require('../api/shared/evidenceLifecycle/evidenceDomain');
const { evidenceBlobName } = require('../api/shared/evidenceLifecycle/evidenceContent');
const { createContext, createClock } = require('./fixtures/ncscAssessmentFixture');
const { evidenceFixture, clone, NOW } = require('./fixtures/evidenceMetadataFixture');

const later = (ms = 1000) => new Date(Date.parse(NOW) + ms).toISOString();
const bytes = Buffer.from('MFA is on for every account.\n');
const upload = { bytes, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), contentType: 'text/plain', sizeBytes: bytes.length };
const request = (overrides = {}) => ({ artefactId: 'ev-1', versionId: 'upload-1', operationId: 'evidence-upload:1',
    classification: { level: 'Confidential', tags: ['personal'] }, upload, ...overrides });

async function harness(options = {}) {
    const f = evidenceFixture(options), clock = createClock(NOW), context = await createContext(f.scope, clock);
    const trace = [], events = [], tx = { query: jest.fn() };
    const h = { ...f, state: clone(f.state), clock, context, trace, events, stored: null, scan: null };
    createPostgresEvidenceStore.mockImplementation(({ database }) => ({
        read: selector => database.withTenantTransaction(selector.tenantId, async inner => {
            expect(inner).toBe(tx); trace.push('read'); return h.stored;
        }),
        execute: input => database.withTenantTransaction(input.tenantId, async inner => {
            expect(inner).toBe(tx);
            const command = normaliseAnyEvidenceCommand(input);
            trace.push('execute:' + command.action);
            h.stored = applyAnyEvidenceCommand(h.stored, h.state.tenantAggregate, command);
            return h.stored;
        })
    }));
    dataStorage.loadSnapshotForUpdate.mockImplementation(async actualTx => { expect(actualTx).toBe(tx); trace.push('authority'); return h.state; });
    h.database = { withTenantTransaction: jest.fn(async (tenantId, work) => {
        expect(tenantId).toBe(f.scope.tenantId); trace.push('begin'); const result = await work(tx); trace.push('commit'); return result;
    }) };
    h.audit = createDashboardAudit({ clock: clock.now, createEventId: crypto.randomUUID, writeEvent: async event => {
        events.push(event); trace.push('audit:' + event.action);
    } });
    h.content = {
        put: jest.fn(async (name, value) => { trace.push('put'); clock.advance(5); return { name, versionId: 'blob-v1', created: true, value }; }),
        scanResult: jest.fn(async () => { trace.push('scan'); return h.scan; }),
        open: jest.fn(async () => ({ stream: (async function* () { yield h.download || bytes; })(), contentLength: bytes.length }))
    };
    h.repository = createPostgresEvidenceMetadataRepository({ database: h.database, clock: clock.now, audit: h.audit, content: h.content });
    return h;
}
afterEach(() => jest.clearAllMocks());

test('U1 writes the Blob first, then the quarantined revision, then the evidence.link audit', async () => {
    const h = await harness({ role: 'editor' });
    const result = await h.repository.uploadEvidence(h.context, request());
    expect(h.trace).toEqual(['begin', 'authority', 'put', 'execute:create', 'audit:evidence.link', 'commit']);
    expect(h.content.put).toHaveBeenCalledWith(evidenceBlobName(h.scope.tenantId, 'ev-1', upload.sha256), upload);
    expect(result).toEqual({ schemaVersion: 1, evidence: { artefactId: 'ev-1', versionId: 'upload-1', sha256: upload.sha256,
        contentType: 'text/plain', sizeBytes: bytes.length, state: 'quarantined' } });
    const version = h.stored.versions[0];
    expect(version.classification).toEqual({ level: 'Confidential', tags: ['personal'] });
    expect(version.policySnapshot.maximumDeclaredBytes).toBe(10485760);
    // Recorded at the time sampled before the Blob write, so no scan can precede it.
    expect(version.recordedAt).toBe(NOW);
    expect(h.events[0]).toMatchObject({ action: 'evidence.link', module: 'evidence', result: 'succeeded' });
});

test('U2 a viewer cannot upload, and nothing is stored', async () => {
    const h = await harness({ role: 'viewer' });
    await expect(h.repository.uploadEvidence(h.context, request())).rejects.toMatchObject({ code: 'evidence_access_denied', statusCode: 403 });
    expect(h.content.put).not.toHaveBeenCalled(); expect(h.trace).not.toContain('commit');
});

test.each([
    ['a zero allowance', grant => { grant.limits.evidence_bytes = 0; }],
    ['the free Evidence page (plan does not list Evidence)', (grant, state) => {
        grant.modules = grant.modules.filter(m => m !== 'evidence').concat('improvement_plan'); state.flags.enabled.improvement_plan = true;
    }]
])('U2b %s cannot upload, and nothing is stored', async (_, change) => {
    const h = await harness({ role: 'editor' });
    for (const grant of h.state.entitlementState.grants) change(grant, h.state);
    await expect(h.repository.uploadEvidence(h.context, request())).rejects.toMatchObject({ code: 'evidence_access_denied', statusCode: 403 });
    expect(h.content.put).not.toHaveBeenCalled(); expect(h.trace).not.toContain('commit');
});

test.each([
    ['personal at Internal', { classification: { level: 'Internal', tags: ['personal'] } }],
    ['high-risk below Restricted', { classification: { level: 'Confidential', tags: ['personal', 'high-risk-personal'] } }],
    ['unknown tag', { classification: { level: 'Restricted', tags: ['legal-hold'] } }],
    ['Public level', { classification: { level: 'Public', tags: [] } }],
    ['size mismatch', { upload: { ...upload, sizeBytes: 3 } }],
    ['other type', { upload: { ...upload, contentType: 'text/html' } }],
    ['extra field', { tenantId: 'other' }]
])('U3 refuses %s before any transaction', async (_name, overrides) => {
    const h = await harness();
    await expect(h.repository.uploadEvidence(h.context, request(overrides))).rejects.toMatchObject({ code: 'evidence_input_invalid', statusCode: 400 });
    expect(h.database.withTenantTransaction).not.toHaveBeenCalled();
});

test('U4 a Blob failure stores no revision', async () => {
    const h = await harness();
    h.content.put.mockRejectedValueOnce(new Error('private storage detail'));
    await expect(h.repository.uploadEvidence(h.context, request())).rejects.toMatchObject({ code: 'evidence_unavailable', statusCode: 503 });
    expect(h.trace).not.toContain('execute:create'); expect(h.stored).toBeNull();
});

test('V1 reading records a clean verdict as a new revision', async () => {
    const h = await harness();
    await h.repository.uploadEvidence(h.context, request());
    h.trace.length = 0; h.clock.advance(4000);
    h.scan = { verdict: 'clean', scannedAt: later(2000), contentVersionId: 'blob-v1' };
    const result = await h.repository.readEvidenceMetadata(h.context, { artefactId: 'ev-1' });
    expect(h.trace).toEqual(['begin', 'authority', 'read', 'scan', 'execute:record-scan', 'audit:evidence.read', 'commit']);
    expect(result.evidence.versions.map(v => v.quarantine.state)).toEqual(['quarantined', 'clean']);
    // The next read finds the settled version and does not ask the scanner again.
    h.trace.length = 0;
    await h.repository.readEvidenceMetadata(h.context, { artefactId: 'ev-1' });
    expect(h.trace).not.toContain('scan');
});

test('V2 no verdict yet, or a scanner failure, leaves the file quarantined', async () => {
    const h = await harness();
    await h.repository.uploadEvidence(h.context, request());
    h.clock.advance(1000);
    expect((await h.repository.readEvidenceMetadata(h.context, { artefactId: 'ev-1' })).evidence.versions).toHaveLength(1);
    h.content.scanResult.mockRejectedValueOnce(new Error('down'));
    expect((await h.repository.readEvidenceMetadata(h.context, { artefactId: 'ev-1' })).evidence.versions).toHaveLength(1);
});

test('V3 a whole-second scan time within the upload second counts; an earlier scan does not', async () => {
    const h = await harness();
    h.clock.set(later(400));
    await h.repository.uploadEvidence(h.context, request());
    h.clock.advance(5000);
    h.scan = { verdict: 'malicious', scannedAt: later(-2000), contentVersionId: 'blob-v1' };
    expect((await h.repository.readEvidenceMetadata(h.context, { artefactId: 'ev-1' })).evidence.versions).toHaveLength(1);
    h.scan = { verdict: 'malicious', scannedAt: NOW, contentVersionId: 'blob-v1' };
    const settled = await h.repository.readEvidenceMetadata(h.context, { artefactId: 'ev-1' });
    expect(settled.evidence.versions.at(-1).quarantine.state).toBe('malicious');
});

test('D1 only clean content downloads, checked against its digest', async () => {
    const h = await harness();
    await h.repository.uploadEvidence(h.context, request());
    h.clock.advance(2000);
    await expect(h.repository.readEvidenceContent(h.context, { artefactId: 'ev-1' }))
        .rejects.toMatchObject({ code: 'evidence_not_downloadable', statusCode: 409 });
    expect(h.content.open).not.toHaveBeenCalled();
    h.scan = { verdict: 'clean', scannedAt: later(1000), contentVersionId: 'blob-v1' };
    h.trace.length = 0;
    const file = await h.repository.readEvidenceContent(h.context, { artefactId: 'ev-1' });
    expect(file).toEqual({ contentType: 'text/plain', sha256: upload.sha256, bytes });
    expect(h.content.open).toHaveBeenCalledWith(evidenceBlobName(h.scope.tenantId, 'ev-1', upload.sha256), 'blob-v1', { sizeBytes: bytes.length });
    expect(h.trace.at(-2)).toBe('audit:evidence.read');
    h.download = Buffer.from('MFA is on for every acc0unt.\n');
    await expect(h.repository.readEvidenceContent(h.context, { artefactId: 'ev-1' })).rejects.toMatchObject({ code: 'evidence_unavailable' });
});

test('D2 malicious content never downloads', async () => {
    const h = await harness();
    await h.repository.uploadEvidence(h.context, request());
    h.clock.advance(2000);
    h.scan = { verdict: 'malicious', scannedAt: later(1000), contentVersionId: 'blob-v1' };
    await expect(h.repository.readEvidenceContent(h.context, { artefactId: 'ev-1' }))
        .rejects.toMatchObject({ code: 'evidence_not_downloadable' });
    expect(h.content.open).not.toHaveBeenCalled();
});

test('R1 without a content store the repository is the read-only one', async () => {
    const h = await harness();
    const plain = createPostgresEvidenceMetadataRepository({ database: h.database, clock: h.clock.now, audit: h.audit });
    expect(Object.keys(plain)).toEqual(['readEvidenceMetadata']);
    expect(() => createPostgresEvidenceMetadataRepository({ database: h.database, clock: h.clock.now, audit: h.audit, content: {} }))
        .toThrow(expect.objectContaining({ code: 'evidence_input_invalid' }));
});
