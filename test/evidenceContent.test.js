'use strict';

const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const {
    MAX_EVIDENCE_BYTES, CONTENT_TYPES, EVIDENCE_UPLOAD_POLICY, readEvidenceUpload, evidenceBlobName,
    scanVerdictFromTags, createEvidenceBlobStore, createEvidenceBlobStoreFromEnvironment, allowedContentType
} = require('../api/shared/evidenceLifecycle/evidenceContent');
const { normaliseEvidenceCommand } = require('../api/shared/evidenceLifecycle/evidenceDomain');

const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const stream = (...chunks) => Readable.from(chunks.map(chunk => Buffer.from(chunk)));

// Minimal synthetic ZIP: local headers are not read; only the central directory.
function zip(names) {
    const central = [], locals = [];
    let offset = 0;
    for (const name of names) {
        const nameBytes = Buffer.from(name, 'utf8');
        const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(nameBytes.length, 26);
        const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(nameBytes.length, 28);
        entry.writeUInt32LE(offset, 42);
        locals.push(local, nameBytes); central.push(entry, nameBytes); offset += 30 + nameBytes.length;
    }
    const directory = Buffer.concat(central);
    const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(names.length, 8);
    end.writeUInt16LE(names.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, directory, end]);
}

describe('evidence upload content checks (#998)', () => {
    test('C1 accepts each allowed type when magic bytes match and hashes while reading', async () => {
        const samples = [
            [CONTENT_TYPES.pdf, Buffer.from('%PDF-1.7\nbody')],
            [CONTENT_TYPES.png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2])],
            [CONTENT_TYPES.jpeg, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0])],
            [CONTENT_TYPES.docx, zip(['[Content_Types].xml', '_rels/.rels', 'word/document.xml'])],
            [CONTENT_TYPES.xlsx, zip(['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml'])],
            [CONTENT_TYPES.txt, Buffer.from('MFA is on for all staff.\r\n\tChecked 5 Dec.\n')]
        ];
        for (const [type, bytes] of samples) {
            const half = Math.floor(bytes.length / 2);
            const result = await readEvidenceUpload(stream(bytes.subarray(0, half), bytes.subarray(half)),
                { contentType: type, contentLength: bytes.length });
            expect(result).toMatchObject({ contentType: type, sizeBytes: bytes.length, sha256: sha(bytes) });
            expect(result.bytes.equals(bytes)).toBe(true);
            expect(EVIDENCE_UPLOAD_POLICY.allowedDeclaredContentTypes).toContain(type);
        }
    });

    test('C2 refuses a declared type the bytes do not match', async () => {
        const cases = [
            [CONTENT_TYPES.pdf, Buffer.from('<html>')],
            [CONTENT_TYPES.png, Buffer.from('%PDF-1.7')],
            [CONTENT_TYPES.jpeg, Buffer.from([0x89, 0x50])],
            [CONTENT_TYPES.docx, zip(['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml'])],
            [CONTENT_TYPES.xlsx, zip(['[Content_Types].xml', '_rels/.rels', 'word/document.xml'])],
            [CONTENT_TYPES.docx, zip(['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/vbaProject.bin'])],
            [CONTENT_TYPES.xlsx, zip(['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/run.exe'])],
            [CONTENT_TYPES.docx, Buffer.from('PK\u0003\u0004 not really a zip')],
            [CONTENT_TYPES.docx, zip(['[Content_Types].xml', '_rels/.rels', 'word/random.txt'])],
            [CONTENT_TYPES.xlsx, zip(['[Content_Types].xml', 'xl/workbook.xml'])],
            [CONTENT_TYPES.txt, Buffer.from([0x68, 0x00, 0x69])],
            [CONTENT_TYPES.txt, Buffer.from([0xc3, 0x28])]
        ];
        for (const [contentType, bytes] of cases) {
            await expect(readEvidenceUpload(stream(bytes), { contentType }))
                .rejects.toMatchObject({ code: 'evidence_upload_type_invalid', statusCode: 415 });
        }
    });

    test('C3 refuses types outside the list and odd parameters', () => {
        for (const header of ['text/html', 'image/svg+xml', 'application/octet-stream', 'application/zip',
            'application/pdf; charset=utf-8', 'text/plain; boundary=x', '', undefined, 'x'.repeat(201)]) {
            expect(() => allowedContentType(header)).toThrow(expect.objectContaining({ statusCode: 415 }));
        }
        expect(allowedContentType('Text/Plain; charset="UTF-8"')).toBe('text/plain');
    });

    test('C4 enforces the 10 MB cap from the declared length and while streaming', async () => {
        expect(MAX_EVIDENCE_BYTES).toBe(10485760);
        await expect(readEvidenceUpload(stream('%PDF-'), { contentType: CONTENT_TYPES.pdf, contentLength: MAX_EVIDENCE_BYTES + 1 }))
            .rejects.toMatchObject({ code: 'evidence_upload_too_large', statusCode: 413 });
        const big = Readable.from((function* () { yield Buffer.from('%PDF-'); for (let i = 0; i < 11; i += 1) yield Buffer.alloc(1024 * 1024); })());
        await expect(readEvidenceUpload(big, { contentType: CONTENT_TYPES.pdf }))
            .rejects.toMatchObject({ code: 'evidence_upload_too_large', statusCode: 413 });
    });

    test('C7 keeps its own copy of each chunk when the source reuses a buffer', async () => {
        const shared = Buffer.from('first');
        async function* reused() { yield shared; shared.write('later'); yield shared; }
        const result = await readEvidenceUpload(reused(), { contentType: CONTENT_TYPES.txt });
        expect(result.bytes.toString()).toBe('firstlater');
        expect(result.sha256).toBe(sha(Buffer.from('firstlater')));
    });

    test('C5 refuses empty bodies, wrong declared lengths and non-byte chunks', async () => {
        await expect(readEvidenceUpload(stream(), { contentType: CONTENT_TYPES.txt })).rejects.toMatchObject({ code: 'evidence_input_invalid' });
        await expect(readEvidenceUpload(stream('hello'), { contentType: CONTENT_TYPES.txt, contentLength: 4 }))
            .rejects.toMatchObject({ code: 'evidence_input_invalid' });
        await expect(readEvidenceUpload(Readable.from(['text'], { objectMode: true }), { contentType: CONTENT_TYPES.txt }))
            .rejects.toMatchObject({ code: 'evidence_input_invalid' });
        await expect(readEvidenceUpload(null, { contentType: CONTENT_TYPES.txt })).rejects.toMatchObject({ code: 'evidence_input_invalid' });
    });

    test('C6 the upload policy is accepted by the evidence domain', () => {
        const ref = recordId => ({ recordId, revision: 0, recordSha256: 'a'.repeat(64) });
        const now = '2026-12-05T04:00:00.000Z';
        expect(() => normaliseEvidenceCommand({ tenantId: 't', organisationId: 'o', artefactId: 'ev-1', action: 'create',
            expectedRevision: null, actorSubjectKey: '00000000-0000-4000-8000-000000000001:00000000-0000-4000-8000-000000000002',
            now, idempotencyKey: 'k', payload: { versionId: 'v', declaredContent: { sha256: 'b'.repeat(64), contentType: CONTENT_TYPES.xlsx, sizeBytes: MAX_EVIDENCE_BYTES },
                source: { kind: 'operator-declaration', sourceId: 'dashboard-upload', sourceRevision: 'v', observedAt: now, sourceMetadataSha256: 'c'.repeat(64) },
                classification: { level: 'Internal', tags: [] }, policySnapshot: { ...EVIDENCE_UPLOAD_POLICY, allowedDeclaredContentTypes: [...EVIDENCE_UPLOAD_POLICY.allowedDeclaredContentTypes] },
                governanceRefs: { purposeDecisionRef: ref('p'), metadataRetentionPolicyRef: ref('m'), bytesRetentionPolicyRef: ref('b'), legalHoldRefs: [] } } })).not.toThrow();
    });
});

describe('evidence Blob names and scan tags (#998)', () => {
    test('N1 names are tenant-prefixed, encoded and content-addressed', () => {
        const digest = 'd'.repeat(64);
        expect(evidenceBlobName('tenant-1', 'ev-abc', digest)).toBe(`tenant-1/ev-abc/${digest}`);
        expect(evidenceBlobName('t', '../x/y', digest)).toBe(`t/..%2Fx%2Fy/${digest}`);
        for (const args of [['', 'a', digest], ['t', '', digest], ['t', 'a', 'D'.repeat(64)], ['t', 'a', 'short'], [null, 'a', digest]]) {
            expect(() => evidenceBlobName(...args)).toThrow(expect.objectContaining({ code: 'evidence_input_invalid' }));
        }
    });

    test('N2 only a clear Defender result with a time is a verdict', () => {
        const at = { 'Malware Scanning scan time UTC': '2026-12-05 04:01:02Z' };
        expect(scanVerdictFromTags({ 'Malware Scanning scan result': 'No threats found', ...at }))
            .toEqual({ verdict: 'clean', scannedAt: '2026-12-05T04:01:02.000Z' });
        expect(scanVerdictFromTags({ 'Malware Scanning scan result': 'Malicious', 'Malware Scanning scan time UTC': '2026-12-05T04:01:02.1234567Z' }))
            .toEqual({ verdict: 'malicious', scannedAt: '2026-12-05T04:01:02.123Z' });
        for (const tags of [null, {}, { 'Malware Scanning scan result': 'Scan aborted', ...at },
            { 'Malware Scanning scan result': 'No threats found' },
            { 'Malware Scanning scan result': 'No threats found', 'Malware Scanning scan time UTC': 'yesterday' }]) {
            expect(scanVerdictFromTags(tags)).toBeNull();
        }
    });
});

function fakeContainer() {
    const blobs = new Map(); // name -> { versions: [{ id, bytes, metadata, tags }], current: bool }
    const calls = [];
    let next = 1;
    const client = (name, versionId) => ({
        async uploadData(bytes, options) {
            calls.push(['upload', name, options]);
            const row = blobs.get(name);
            if (row?.current) throw Object.assign(new Error('exists'), { statusCode: 409 });
            const version = { id: `v${next++}`, bytes: Buffer.from(bytes), metadata: options.metadata, tags: {} };
            blobs.set(name, { versions: [...(row?.versions || []), version], current: true });
            return { versionId: version.id };
        },
        async getProperties() {
            const row = blobs.get(name);
            if (!row) throw Object.assign(new Error('missing'), { statusCode: 404 });
            const version = row.versions.at(-1);
            return { metadata: version.metadata, contentLength: version.bytes.length, versionId: version.id };
        },
        async getTags() {
            const row = blobs.get(name);
            if (!row) throw Object.assign(new Error('missing'), { statusCode: 404 });
            return { tags: (versionId ? row.versions.find(v => v.id === versionId) : row.versions.at(-1)).tags };
        },
        async download() {
            const version = blobs.get(name)?.versions.find(v => v.id === versionId);
            if (!version) throw Object.assign(new Error('missing'), { statusCode: 404 });
            return { contentLength: version.bytes.length, readableStreamBody: Readable.from([version.bytes]) };
        },
        async deleteIfExists() {
            calls.push(['delete', name, versionId || null]);
            const row = blobs.get(name);
            if (!row) return;
            if (versionId) row.versions = row.versions.filter(v => v.id !== versionId);
            else row.current = false;
            if (!row.versions.length) blobs.delete(name);
        },
        withVersion(id) { return client(name, id); }
    });
    return { blobs, calls, containerClient: {
        getBlockBlobClient: name => client(name),
        async *listBlobsFlat({ prefix, includeVersions }) {
            calls.push(['list', prefix, includeVersions]);
            for (const [name, row] of [...blobs]) if (name.startsWith(prefix)) for (const v of row.versions) yield { name, versionId: v.id };
        }
    } };
}

describe('evidence Blob store (#998)', () => {
    const upload = bytes => ({ bytes, sha256: sha(bytes), contentType: 'text/plain', sizeBytes: bytes.length });

    test('B1 writes once with ifNoneMatch, as an attachment, and reuses identical bytes', async () => {
        const fake = fakeContainer(), store = createEvidenceBlobStore(fake);
        const bytes = Buffer.from('proof'), name = evidenceBlobName('t1', 'ev-1', sha(bytes));
        expect(await store.put(name, upload(bytes))).toEqual({ name, versionId: 'v1', created: true });
        expect(fake.calls[0][2]).toMatchObject({ conditions: { ifNoneMatch: '*' },
            blobHTTPHeaders: { blobContentType: 'text/plain', blobContentDisposition: 'attachment' } });
        expect(await store.put(name, upload(bytes))).toEqual({ name, versionId: 'v1', created: false });
        await expect(store.put(name, { ...upload(Buffer.from('another')), sha256: sha(bytes) }))
            .rejects.toMatchObject({ code: 'evidence_content_conflict', statusCode: 409 });
    });

    test('B2 reads the verdict for the exact version and opens only that version', async () => {
        const fake = fakeContainer(), store = createEvidenceBlobStore(fake);
        const bytes = Buffer.from('proof'), name = evidenceBlobName('t1', 'ev-1', sha(bytes));
        const { versionId } = await store.put(name, upload(bytes));
        const expected = { sha256: sha(bytes), sizeBytes: bytes.length };
        expect(await store.scanResult(name, expected)).toBeNull();
        fake.blobs.get(name).versions[0].tags = { 'Malware Scanning scan result': 'No threats found', 'Malware Scanning scan time UTC': '2026-12-05 04:01:02Z' };
        expect(await store.scanResult(name, expected)).toEqual({ verdict: 'clean', scannedAt: '2026-12-05T04:01:02.000Z', contentVersionId: versionId });
        await expect(store.scanResult(name, { ...expected, sizeBytes: 6 })).rejects.toMatchObject({ code: 'evidence_content_conflict' });
        await expect(store.scanResult(evidenceBlobName('t1', 'missing', sha(bytes)), expected)).rejects.toMatchObject({ code: 'evidence_content_not_found' });
        const opened = await store.open(name, versionId, { sizeBytes: bytes.length });
        const chunks = []; for await (const chunk of opened.stream) chunks.push(chunk);
        expect(Buffer.concat(chunks).toString()).toBe('proof');
        await expect(store.open(name, versionId, { sizeBytes: 99 })).rejects.toMatchObject({ code: 'evidence_content_unavailable' });
        await expect(store.open(name, 'v404', { sizeBytes: 5 })).rejects.toMatchObject({ code: 'evidence_content_not_found', statusCode: 404 });
        await expect(store.open(name, null, { sizeBytes: 5 })).rejects.toMatchObject({ code: 'evidence_input_invalid' });
    });

    test('B3 deleteTenant removes only that tenant, current Blob first then every version', async () => {
        const fake = fakeContainer(), store = createEvidenceBlobStore(fake);
        for (const [tenant, text] of [['t1', 'a'], ['t1', 'b'], ['t10', 'c']]) {
            const bytes = Buffer.from(text);
            await store.put(evidenceBlobName(tenant, 'ev', sha(bytes)), upload(bytes));
        }
        expect(await store.deleteTenant('t1')).toEqual({ blobs: 2, versions: 2 });
        expect([...fake.blobs.keys()]).toEqual([expect.stringMatching(/^t10\//)]);
        const deletes = fake.calls.filter(call => call[0] === 'delete');
        expect(deletes.map(call => call[2] === null)).toEqual([true, true, false, false]);
        expect(fake.calls.find(call => call[0] === 'list')).toEqual(['list', 't1/', true]);
    });

    test('B4 storage failures become a neutral unavailable error', async () => {
        const store = createEvidenceBlobStore({ containerClient: { getBlockBlobClient: () => ({ async uploadData() { throw new Error('secret detail'); } }),
            async *listBlobsFlat() {} } });
        await expect(store.put('t/ev/' + 'a'.repeat(64), upload(Buffer.from('x'))))
            .rejects.toMatchObject({ code: 'evidence_content_unavailable', statusCode: 503, message: 'evidence_content_unavailable' });
        expect(() => createEvidenceBlobStore({})).toThrow(expect.objectContaining({ code: 'evidence_content_configuration_invalid' }));
    });

    test('B5 production wiring uses managed identity on a blob endpoint and the private container only', () => {
        const made = [];
        class BlobServiceClient {
            constructor(url, credential) { made.push([url, credential]); }
            getContainerClient(name) { made.push(name); return fakeContainer().containerClient; }
        }
        class ManagedIdentityCredential { constructor(options) { this.options = options; } }
        createEvidenceBlobStoreFromEnvironment({ NOFRIES_EVIDENCE_BLOB_ENDPOINT: 'https://stnofriesdata.blob.core.windows.net/',
            NOFRIES_MANAGED_IDENTITY_CLIENT_ID: 'client' }, { BlobServiceClient, ManagedIdentityCredential });
        expect(made[0][0]).toBe('https://stnofriesdata.blob.core.windows.net');
        expect(made[0][1].options).toEqual({ clientId: 'client' });
        expect(made[1]).toBe('nofries-evidence');
        for (const endpoint of [undefined, 'http://stnofriesdata.blob.core.windows.net', 'https://example.com',
            'https://stnofriesdata.blob.core.windows.net/?sv=2024&sig=x', 'https://stnofriesdata.blob.core.windows.net/other']) {
            expect(() => createEvidenceBlobStoreFromEnvironment({ NOFRIES_EVIDENCE_BLOB_ENDPOINT: endpoint }, { BlobServiceClient, ManagedIdentityCredential }))
                .toThrow(expect.objectContaining({ code: 'evidence_content_configuration_invalid' }));
        }
    });
});
