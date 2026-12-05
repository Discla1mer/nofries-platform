'use strict';

const { apiSecurityHeaders } = require('../securityHeaders');
const { EvidenceMetadataError } = require('../evidenceMetadataService');

// A clean evidence file as an attachment, never rendered (#999). Shallow freeze:
// a Buffer cannot be frozen; its headers are frozen separately.
function evidenceDownloadResponse(value) {
    const extension = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'text/plain': 'txt',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx' }[value?.contentType];
    if (!extension || !Buffer.isBuffer(value.bytes)) throw new EvidenceMetadataError();
    return Object.freeze({ status: 200, body: value.bytes, isRaw: true, headers: Object.freeze(apiSecurityHeaders({
        'Content-Type': value.contentType, 'Content-Disposition': `attachment; filename="evidence.${extension}"`,
        'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'",
        'Cache-Control': 'private, no-store, max-age=0', 'Cross-Origin-Resource-Policy': 'same-origin' })) });
}

module.exports = Object.freeze({ evidenceDownloadResponse });
