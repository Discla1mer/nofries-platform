'use strict';

const crypto = require('node:crypto');
const { DashboardPersistenceError, dataStorage } = require('./postgresDashboardBootstrap');
const { fields, freeze, instant } = require('./dashboardRuntimeRecords');
const { resolveEvidenceAccess } = require('./dashboardResourceAuthority');
const { createPostgresEvidenceStore } = require('../evidenceLifecycle/postgresEvidenceStore');
const { evidenceContentStatus } = require('../evidenceLifecycle/evidenceDomain');
const { EVIDENCE_UPLOAD_POLICY, evidenceBlobName } = require('../evidenceLifecycle/evidenceContent');
const { EvidenceMetadataError, normaliseEvidenceMetadataSelector, requireEvidenceContext,
    projectEvidenceMetadata } = require('../evidenceMetadataService');

const LEVELS = ['Internal', 'Confidential', 'Restricted'];
const TAG_SETS = [[], ['personal'], ['high-risk-personal', 'personal']];
const sha256 = text => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
// Fixed, public governance records for dashboard uploads (#999). They name the
// purpose and retention rules the privacy notice describes; they are not approvals.
const GOVERNANCE = freeze(Object.fromEntries([
    ['purposeDecisionRef', 'nofries-evidence-purpose:dashboard-upload'],
    ['metadataRetentionPolicyRef', 'nofries-evidence-retention:metadata'],
    ['bytesRetentionPolicyRef', 'nofries-evidence-retention:bytes']
].map(([key, recordId]) => [key, { recordId, revision: 0, recordSha256: sha256(`nofries:governance:v1\n${recordId}\n0`) }])));
// Defender's scan time tag has whole seconds; the upload is recorded first in
// the same second. Anything earlier than that second cannot be about this upload.
const SCAN_TIME_GRACE_MS = 1000;

// Trusted composition only. Authentication and request lifetime remain the host's
// responsibility; the branded context is provenance, never cached authority.
function createPostgresEvidenceMetadataRepository(options) {
    let database, clock, audit, content = null;
    try {
        const keys = Object.hasOwn(options || {}, 'content') ? ['database', 'clock', 'audit', 'content'] : ['database', 'clock', 'audit'];
        ({ database, clock, audit } = fields(options, keys));
        fields(audit, ['createEvent', 'writeEvent']);
        if (typeof database?.withTenantTransaction !== 'function' || typeof clock !== 'function' ||
            typeof audit.createEvent !== 'function' || typeof audit.writeEvent !== 'function') throw new Error();
        audit = Object.freeze({ createEvent: audit.createEvent.bind(audit), writeEvent: audit.writeEvent.bind(audit) });
        if (keys.includes('content')) {
            content = options.content;
            for (const method of ['put', 'scanResult', 'open']) if (typeof content?.[method] !== 'function') throw new Error();
        }
    } catch { throw new EvidenceMetadataError('evidence_input_invalid', 400); }

    // One tenant transaction with the dashboard's locked authority, re-checked
    // around every await that leaves the database.
    async function within(contextInput, permission, work) {
        try {
            const context = requireEvidenceContext(contextInput);
            let last = context.resolvedAt;
            const now = () => {
                const at = instant(clock());
                if (at < last) throw new EvidenceMetadataError();
                last = at; return at;
            };
            return await database.withTenantTransaction(context.scope.tenantId, async tx => {
                let snapshot;
                try {
                    // The store also locks parents FOR UPDATE. Take that mode
                    // immediately, never upgrade a shared parent lock later.
                    snapshot = await dataStorage.loadSnapshotForUpdate(tx, context.scope);
                } catch (error) {
                    if (error instanceof DashboardPersistenceError && error.statusCode === 404) {
                        throw new EvidenceMetadataError('evidence_access_denied', 403);
                    }
                    throw error;
                }
                const check = () => resolveEvidenceAccess(snapshot, context, now(), permission);
                check();
                const store = createPostgresEvidenceStore({ database: Object.freeze({
                    async withTenantTransaction(tenantId, inner) {
                        if (tenantId !== context.scope.tenantId) throw new EvidenceMetadataError('evidence_access_denied', 403);
                        return await inner(tx);
                    }
                }) });
                const result = await work({ context, store, now, check });
                const event = audit.createEvent(context, { action: permission, module: 'evidence', result: 'succeeded' });
                await audit.writeEvent(event);
                check();
                return result;
            });
        } catch (error) {
            if (error instanceof EvidenceMetadataError) throw error;
            throw new EvidenceMetadataError();
        }
    }

    // Records Defender's verdict once it exists. Until then the version stays
    // quarantined; a scanner or storage outage never blocks reading metadata.
    async function settle({ context, store, now, check }, state) {
        if (!content || !state) return state;
        const current = state.versions[state.versions.length - 1];
        if (current.quarantine.state !== 'quarantined') return state;
        let scan;
        try {
            scan = await content.scanResult(evidenceBlobName(state.tenantId, state.artefactId, current.declaredContent.sha256),
                { sha256: current.declaredContent.sha256, sizeBytes: current.declaredContent.sizeBytes });
        } catch { return state; }
        check();
        if (!scan) return state;
        let scannedAt = scan.scannedAt;
        if (scannedAt < current.recordedAt) {
            if (Date.parse(current.recordedAt) - Date.parse(scannedAt) >= SCAN_TIME_GRACE_MS) return state;
            scannedAt = current.recordedAt;
        }
        return store.execute({ ...context.scope, artefactId: state.artefactId, action: 'record-scan',
            expectedRevision: state.revision, actorSubjectKey: context.identity.subjectKey, now: now(),
            idempotencyKey: `scan:${current.versionId}`, versionId: current.versionId,
            sha256: current.declaredContent.sha256, verdict: scan.verdict, scannedAt,
            contentVersionId: scan.contentVersionId });
    }

    return Object.freeze({
        async readEvidenceMetadata(contextInput, input) {
            const selector = normaliseEvidenceMetadataSelector(input);
            return within(contextInput, 'evidence.read', async scope => {
                let state = await scope.store.read({ ...scope.context.scope, ...selector });
                scope.check();
                if (!state) throw new EvidenceMetadataError('evidence_not_found', 404);
                state = await settle(scope, state);
                return freeze({ schemaVersion: 1, evidence: projectEvidenceMetadata(state) });
            });
        },
        ...(content ? {
            // Blob first, then the quarantined revision. A Blob whose revision
            // never commits holds no reference and is removed by wipe or sweep.
            async uploadEvidence(contextInput, input) {
                let request;
                try {
                    request = fields(input, ['artefactId', 'versionId', 'operationId', 'classification', 'upload']);
                    fields(request.classification, ['level', 'tags']);
                    fields(request.upload, ['bytes', 'sha256', 'contentType', 'sizeBytes']);
                    normaliseEvidenceMetadataSelector({ artefactId: request.artefactId });
                    const tags = [...request.classification.tags].sort();
                    if (!LEVELS.includes(request.classification.level) || !TAG_SETS.some(set => set.join() === tags.join()) ||
                        tags.includes('personal') && request.classification.level === 'Internal' ||
                        tags.includes('high-risk-personal') && request.classification.level !== 'Restricted' ||
                        !Buffer.isBuffer(request.upload.bytes) || request.upload.bytes.length !== request.upload.sizeBytes ||
                        !EVIDENCE_UPLOAD_POLICY.allowedDeclaredContentTypes.includes(request.upload.contentType)) throw new Error();
                } catch { throw new EvidenceMetadataError('evidence_input_invalid', 400); }
                return within(contextInput, 'evidence.link', async ({ context, store, now, check }) => {
                    // Sampled before the write, so a fast scan is never earlier than the upload.
                    const at = now(), upload = request.upload;
                    await content.put(evidenceBlobName(context.scope.tenantId, request.artefactId, upload.sha256), upload);
                    check();
                    const state = await store.execute({ ...context.scope, artefactId: request.artefactId, action: 'create',
                        expectedRevision: null, actorSubjectKey: context.identity.subjectKey, now: at,
                        idempotencyKey: request.operationId, payload: {
                            versionId: request.versionId,
                            declaredContent: { sha256: upload.sha256, contentType: upload.contentType, sizeBytes: upload.sizeBytes },
                            source: { kind: 'operator-declaration', sourceId: 'dashboard-upload', sourceRevision: request.versionId,
                                observedAt: at, sourceMetadataSha256: sha256(JSON.stringify([upload.contentType, upload.sizeBytes, upload.sha256])) },
                            classification: { level: request.classification.level, tags: [...request.classification.tags] },
                            policySnapshot: { ...EVIDENCE_UPLOAD_POLICY, allowedDeclaredContentTypes: [...EVIDENCE_UPLOAD_POLICY.allowedDeclaredContentTypes] },
                            governanceRefs: { ...GOVERNANCE, legalHoldRefs: [] } } });
                    const status = evidenceContentStatus(state);
                    return freeze({ schemaVersion: 1, evidence: { artefactId: state.artefactId, versionId: status.versionId,
                        sha256: status.sha256, contentType: upload.contentType, sizeBytes: upload.sizeBytes, state: status.state } });
                });
            },
            // Only content whose recorded verdict is clean, read whole (10 MB cap)
            // and checked against the declared digest before any byte is returned.
            async readEvidenceContent(contextInput, input) {
                const selector = normaliseEvidenceMetadataSelector(input);
                return within(contextInput, 'evidence.read', async scope => {
                    let state = await scope.store.read({ ...scope.context.scope, ...selector });
                    scope.check();
                    if (!state) throw new EvidenceMetadataError('evidence_not_found', 404);
                    state = await settle(scope, state);
                    const status = evidenceContentStatus(state);
                    if (!status.downloadable) throw new EvidenceMetadataError('evidence_not_downloadable', 409);
                    const current = state.versions[state.versions.length - 1];
                    const opened = await content.open(evidenceBlobName(state.tenantId, state.artefactId, status.sha256),
                        status.contentVersionId, { sizeBytes: current.declaredContent.sizeBytes });
                    const hash = crypto.createHash('sha256'), chunks = [];
                    let size = 0;
                    for await (const chunk of opened.stream) {
                        size += chunk.length;
                        if (size > current.declaredContent.sizeBytes) throw new EvidenceMetadataError();
                        hash.update(chunk); chunks.push(chunk);
                    }
                    if (size !== current.declaredContent.sizeBytes || hash.digest('hex') !== status.sha256) throw new EvidenceMetadataError();
                    scope.check();
                    // A Buffer cannot be frozen; the record holding it is.
                    return Object.freeze({ contentType: current.declaredContent.contentType, sha256: status.sha256,
                        bytes: Buffer.concat(chunks, size) });
                });
            }
        } : {})
    });
}
module.exports = Object.freeze({ createPostgresEvidenceMetadataRepository });
