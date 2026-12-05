'use strict';

// Evidence file content (#998). Dormant: no route reads uploads or serves
// downloads until the routes are mounted behind their own flag. This module
// checks bytes and stores them; it grants no tenant, membership or download
// authority, and never decides that content is safe. Only the Defender for
// Storage verdict, recorded as an evidence revision, can do that.
const crypto = require('node:crypto');
const { TextDecoder } = require('node:util');

const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024;
const CONTENT_TYPES = Object.freeze({
    pdf: 'application/pdf',
    png: 'image/png',
    jpeg: 'image/jpeg',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    txt: 'text/plain'
});
const ALLOWED_TYPES = Object.freeze(Object.values(CONTENT_TYPES).slice().sort());
const EVIDENCE_UPLOAD_POLICY = Object.freeze({ policyId: 'nofries-evidence-upload',
    policyVersion: '2026-12-05', maximumDeclaredBytes: MAX_EVIDENCE_BYTES,
    allowedDeclaredContentTypes: ALLOWED_TYPES });
const CONTAINER = 'nofries-evidence';
// Defender for Storage writes these blob index tags after an on-upload scan.
const SCAN_RESULT_TAG = 'Malware Scanning scan result';
const SCAN_TIME_TAG = 'Malware Scanning scan time UTC';
const CLEAN_RESULT = 'No threats found';
const MALICIOUS_RESULT = 'Malicious';
const DIGEST = /^[0-9a-f]{64}$/;

class EvidenceContentError extends Error {
    constructor(code = 'evidence_content_unavailable', statusCode = 503) {
        super(code); this.name = 'EvidenceContentError'; this.code = code; this.statusCode = statusCode;
        delete this.stack; Object.freeze(this);
    }
}
function fail(code, status) { throw new EvidenceContentError(code, status); }

// Normalises a declared Content-Type header to one allowed type, or fails.
function allowedContentType(header) {
    if (typeof header !== 'string' || header.length > 200) fail('evidence_upload_type_invalid', 415);
    const [type, ...parameters] = header.split(';').map(part => part.trim());
    const value = type.toLowerCase();
    if (!ALLOWED_TYPES.includes(value)) fail('evidence_upload_type_invalid', 415);
    // Only a UTF-8 (or ASCII) charset parameter, and only on text.
    for (const parameter of parameters) {
        if (value !== CONTENT_TYPES.txt || !/^charset\s*=\s*"?(?:utf-8|us-ascii)"?$/i.test(parameter)) {
            fail('evidence_upload_type_invalid', 415);
        }
    }
    return value;
}

// Reads a request stream once, bounded by the cap, hashing while reading. The
// declared length, when given, must match exactly. Nothing is retained on failure.
async function readEvidenceUpload(stream, { contentType, contentLength = null, maxBytes = MAX_EVIDENCE_BYTES } = {}) {
    const type = allowedContentType(contentType);
    if (contentLength !== null) {
        if (!Number.isSafeInteger(contentLength) || contentLength < 0) fail('evidence_input_invalid', 400);
        if (contentLength > maxBytes) fail('evidence_upload_too_large', 413);
    }
    if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') fail('evidence_input_invalid', 400);
    const hash = crypto.createHash('sha256'), chunks = [];
    let size = 0;
    // Stopping early leaves the rest unread rather than destroying the request,
    // so the caller can still answer 413 on the same connection.
    const chunksOf = typeof stream.iterator === 'function' ? stream.iterator({ destroyOnReturn: false }) : stream;
    for await (const chunk of chunksOf) {
        if (!Buffer.isBuffer(chunk) && !(chunk instanceof Uint8Array)) fail('evidence_input_invalid', 400);
        size += chunk.length;
        if (size > maxBytes) fail('evidence_upload_too_large', 413);
        // An independent copy: a source may reuse its buffer between yields.
        const copy = Buffer.from(chunk);
        hash.update(copy); chunks.push(copy);
    }
    if (size === 0 || contentLength !== null && size !== contentLength) fail('evidence_input_invalid', 400);
    const bytes = Buffer.concat(chunks, size);
    if (!matchesType(bytes, type)) fail('evidence_upload_type_invalid', 415);
    return Object.freeze({ bytes, sha256: hash.digest('hex'), contentType: type, sizeBytes: size });
}

const startsWith = (bytes, signature) => bytes.length >= signature.length &&
    bytes.subarray(0, signature.length).equals(signature);
const PDF = Buffer.from('%PDF-', 'latin1');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff]);
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

// Magic bytes must agree with the declared type. Office files must be OOXML
// packages of the declared kind with no macro project.
function matchesType(bytes, type) {
    switch (type) {
        case CONTENT_TYPES.pdf: return startsWith(bytes, PDF);
        case CONTENT_TYPES.png: return startsWith(bytes, PNG);
        case CONTENT_TYPES.jpeg: return startsWith(bytes, JPEG);
        case CONTENT_TYPES.docx: return officePackage(bytes, 'word/document.xml');
        case CONTENT_TYPES.xlsx: return officePackage(bytes, 'xl/workbook.xml');
        case CONTENT_TYPES.txt: return plainText(bytes);
        default: return false;
    }
}

// The package must hold its manifest, relationships and the declared kind's
// main part. Defender scans the content; this only refuses other archive kinds.
function officePackage(bytes, mainPart) {
    if (!startsWith(bytes, ZIP)) return false;
    const names = zipEntryNames(bytes);
    if (!names || !names.includes('[Content_Types].xml')) return false;
    // Macro projects and executable parts are refused outright.
    if (names.some(name => /(?:^|\/)vbaProject\.bin$/i.test(name) || /\.(?:exe|dll|js|vbs|ps1|bat|cmd|scr)$/i.test(name))) return false;
    return names.includes('_rels/.rels') && names.includes(mainPart);
}

// Walks the central directory (authoritative entry list). Returns null when the
// archive is malformed, encrypted, or larger than a bounded entry count.
function zipEntryNames(bytes) {
    const minimum = 22, searchFrom = Math.max(0, bytes.length - minimum - 0xffff);
    let end = -1;
    for (let i = bytes.length - minimum; i >= searchFrom; i -= 1) {
        if (bytes.readUInt32LE(i) === 0x06054b50) { end = i; break; }
    }
    if (end < 0) return null;
    const count = bytes.readUInt16LE(end + 10), size = bytes.readUInt32LE(end + 12), offset = bytes.readUInt32LE(end + 16);
    if (count === 0 || count > 5000 || offset + size > end) return null;
    const names = [];
    let at = offset;
    for (let i = 0; i < count; i += 1) {
        if (at + 46 > end || bytes.readUInt32LE(at) !== 0x02014b50) return null;
        const flags = bytes.readUInt16LE(at + 8);
        if (flags & 0x1) return null; // encrypted entries cannot be checked
        const nameLength = bytes.readUInt16LE(at + 28), extra = bytes.readUInt16LE(at + 30), comment = bytes.readUInt16LE(at + 32);
        if (at + 46 + nameLength > end) return null;
        names.push(bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8'));
        at += 46 + nameLength + extra + comment;
    }
    return names;
}

function plainText(bytes) {
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return false; }
    // Printable text only: no NUL or other C0 controls beyond tab, LF, FF and CR.
    return !/[\u0000-\u0008\u000b\u000e-\u001f\u007f]/.test(text);
}

// Content-addressed, tenant-prefixed and written once. Each part is encoded so
// an identifier can never add a path segment.
function evidenceBlobName(tenantId, artefactId, sha256) {
    for (const part of [tenantId, artefactId]) {
        if (typeof part !== 'string' || part.length === 0 || part.length > 180) fail('evidence_input_invalid', 400);
    }
    if (typeof sha256 !== 'string' || !DIGEST.test(sha256)) fail('evidence_input_invalid', 400);
    return `${tenantPrefix(tenantId)}${encodeURIComponent(artefactId)}/${sha256}`;
}
function tenantPrefix(tenantId) {
    if (typeof tenantId !== 'string' || tenantId.length === 0 || tenantId.length > 180) fail('evidence_input_invalid', 400);
    return `${encodeURIComponent(tenantId)}/`;
}

// Parses Defender's tags into a verdict. Anything other than a clear clean or
// malicious result (not yet scanned, aborted, error) is no verdict.
function scanVerdictFromTags(tags) {
    if (!tags || typeof tags !== 'object') return null;
    const result = tags[SCAN_RESULT_TAG], time = tags[SCAN_TIME_TAG];
    const verdict = result === CLEAN_RESULT ? 'clean' : result === MALICIOUS_RESULT ? 'malicious' : null;
    if (!verdict || typeof time !== 'string') return null;
    const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d{1,7}))?Z?$/.exec(time.trim());
    if (!match) return null;
    const date = new Date(`${match[1]}T${match[2]}.${(match[3] || '0').padEnd(3, '0').slice(0, 3)}Z`);
    if (!Number.isFinite(date.getTime())) return null;
    return Object.freeze({ verdict, scannedAt: date.toISOString() });
}

// Blob storage for evidence content. The container client is injected so tests
// and the wipe can use the same contract without credentials.
function createEvidenceBlobStore({ containerClient } = {}) {
    if (!containerClient || typeof containerClient.getBlockBlobClient !== 'function' ||
        typeof containerClient.listBlobsFlat !== 'function') fail('evidence_content_configuration_invalid', 500);
    const blob = name => containerClient.getBlockBlobClient(name);
    const wrap = async work => {
        try { return await work(); }
        catch (error) {
            if (error instanceof EvidenceContentError) throw error;
            if (error?.statusCode === 404) fail('evidence_content_not_found', 404);
            fail('evidence_content_unavailable', 503);
        }
    };
    return Object.freeze({
        // Writes once. Identical bytes already stored under this name are reused,
        // returning the version Defender scanned; anything else is a conflict.
        async put(name, upload) {
            return wrap(async () => {
                try {
                    const response = await blob(name).uploadData(upload.bytes, {
                        conditions: { ifNoneMatch: '*' },
                        blobHTTPHeaders: { blobContentType: upload.contentType,
                            blobContentDisposition: 'attachment' },
                        metadata: { sha256: upload.sha256 } });
                    if (typeof response?.versionId !== 'string' || !response.versionId) fail('evidence_content_unavailable', 503);
                    return Object.freeze({ name, versionId: response.versionId, created: true });
                } catch (error) {
                    if (error?.statusCode !== 409 && error?.statusCode !== 412) throw error;
                    const properties = await blob(name).getProperties();
                    if (properties?.metadata?.sha256 !== upload.sha256 || properties.contentLength !== upload.sizeBytes ||
                        typeof properties.versionId !== 'string' || !properties.versionId) fail('evidence_content_conflict', 409);
                    return Object.freeze({ name, versionId: properties.versionId, created: false });
                }
            });
        },
        // Reads Defender's verdict on the stored bytes. The Blob is written once,
        // so its current version is the scanned one; its recorded digest and size
        // must still match what the evidence revision declares.
        async scanResult(name, expected) {
            return wrap(async () => {
                const client = blob(name), properties = await client.getProperties();
                if (properties?.metadata?.sha256 !== expected.sha256 || properties.contentLength !== expected.sizeBytes ||
                    typeof properties.versionId !== 'string' || !properties.versionId) fail('evidence_content_conflict', 409);
                const verdict = scanVerdictFromTags((await client.getTags())?.tags);
                return verdict && Object.freeze({ ...verdict, contentVersionId: properties.versionId });
            });
        },
        // Opens the exact stored version for download. The caller has already
        // checked authority and that the recorded verdict is clean.
        async open(name, versionId, expected) {
            return wrap(async () => {
                if (typeof versionId !== 'string' || !versionId) fail('evidence_input_invalid', 400);
                const response = await blob(name).withVersion(versionId).download(0);
                if (response.contentLength !== expected.sizeBytes || !response.readableStreamBody) {
                    fail('evidence_content_unavailable', 503);
                }
                return Object.freeze({ stream: response.readableStreamBody, contentLength: response.contentLength });
            });
        },
        // Deletes every evidence Blob (and its versions) under one tenant.
        async deleteTenant(tenantId, { signal } = {}) {
            const prefix = tenantPrefix(tenantId);
            return wrap(async () => {
                const names = new Set(), items = [];
                for await (const item of containerClient.listBlobsFlat({ prefix, includeVersions: true, abortSignal: signal })) {
                    if (typeof item?.name !== 'string' || !item.name.startsWith(prefix)) fail('evidence_content_unavailable', 503);
                    names.add(item.name);
                    if (item.versionId) items.push(item);
                }
                // The current Blob first, which turns its current version into a
                // previous one; then every version, so none is left readable.
                for (const name of names) await blob(name).deleteIfExists({ abortSignal: signal });
                for (const item of items) await blob(item.name).withVersion(item.versionId).deleteIfExists({ abortSignal: signal });
                return Object.freeze({ blobs: names.size, versions: items.length });
            });
        }
    });
}

// Production wiring: managed identity to the private container. No connection
// string, account key or SAS is accepted.
function createEvidenceBlobStoreFromEnvironment(env, dependencies = {}) {
    const endpoint = env?.NOFRIES_EVIDENCE_BLOB_ENDPOINT;
    let url;
    try { url = new URL(endpoint); } catch { fail('evidence_content_configuration_invalid', 500); }
    if (url.protocol !== 'https:' || url.search || url.hash || url.username || url.password ||
        !/^[a-z0-9]{3,24}\.blob\.core\.windows\.net$/.test(url.hostname) || !['', '/'].includes(url.pathname)) {
        fail('evidence_content_configuration_invalid', 500);
    }
    const { BlobServiceClient } = dependencies.BlobServiceClient ? dependencies : require('@azure/storage-blob');
    const ManagedIdentityCredential = dependencies.ManagedIdentityCredential || require('@azure/identity').ManagedIdentityCredential;
    const credential = env.NOFRIES_MANAGED_IDENTITY_CLIENT_ID
        ? new ManagedIdentityCredential({ clientId: env.NOFRIES_MANAGED_IDENTITY_CLIENT_ID }) : new ManagedIdentityCredential();
    const service = new BlobServiceClient(`https://${url.hostname}`, credential);
    return createEvidenceBlobStore({ containerClient: service.getContainerClient(CONTAINER) });
}

module.exports = Object.freeze({ MAX_EVIDENCE_BYTES, CONTENT_TYPES, ALLOWED_TYPES, EVIDENCE_UPLOAD_POLICY,
    CONTAINER, SCAN_RESULT_TAG, SCAN_TIME_TAG, EvidenceContentError, allowedContentType, readEvidenceUpload,
    matchesType, evidenceBlobName, scanVerdictFromTags, createEvidenceBlobStore,
    createEvidenceBlobStoreFromEnvironment });
