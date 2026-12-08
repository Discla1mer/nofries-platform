'use strict';

const { createHash } = require('node:crypto');
const { fields, freeze, hash, instant, uuid } = require('../appLifecycle/dashboardRuntimeRecords');
const { resolveAssessmentAccess, resolveEvidenceAccess } = require('../appLifecycle/dashboardResourceAuthority');
const { resolvePortalPermission } = require('../appLifecycle/portalPermissions');
const { tuples, sameTuple } = require('../appLifecycle/paidFrameworkDecisions');
const { parse, freshFor } = require('../protectedAssets/adminReportPreview');
const { EvidenceMetadataError } = require('../evidenceMetadataService');

const operation = 'admin_report.import';
const table = 'nofries.dashboard_admin_report_imports';
const validated = new WeakSet();
const checks = ['mfa_registered', 'devices_managed'];
const columns = 'operation_id, accepted_at, mfa_registered, mfa_total, mfa_observed_at, devices_managed, devices_total, devices_observed_at';

function command(input) {
    const confirm = input.action === 'confirm';
    fields(input, ['action', 'operationId', 'rows', ...(confirm ? ['confirmed', 'reviewDigest'] : [])]);
    uuid(input.operationId);
    if ((!confirm && input.action !== 'review') || (confirm && (input.confirmed !== true ||
        typeof input.reviewDigest !== 'string' || !/^[a-f0-9]{64}$/.test(input.reviewDigest))) ||
        !Array.isArray(input.rows) || input.rows.length < 1 || input.rows.length > 2) throw new Error('invalid_report');
    const lines = input.rows.map(row => {
        fields(row, ['source', 'check', 'covered', 'total', 'observedAt']);
        if (row.source !== 'admin_csv' || !checks.includes(row.check) || !Number.isSafeInteger(row.covered) ||
            !Number.isSafeInteger(row.total) || Object.is(row.covered, -0) || Object.is(row.total, -0) || typeof row.observedAt !== 'string' || row.observedAt.length !== 24) throw new Error('invalid_report');
        return [row.source, row.check, row.covered, row.total, instant(row.observedAt)].join(',');
    }).sort();
    const csv = ['source,check,covered,total,observed_at', ...lines].join('\n');
    // Reuse the preview's duplicate, integer, count and canonical UTC rules.
    // The authenticated transaction checks the observation against its own clock.
    const rows = parse(csv, Number.MAX_SAFE_INTEGER).map(row => ({
        source: 'admin_csv', check: row.key, covered: row.covered, total: row.total, observedAt: new Date(row.time).toISOString()
    }));
    const reportDigest = createHash('sha256').update('admin-csv-v1\n').update(csv).digest('hex');
    const result = freeze({ action: input.action, operationId: input.operationId, rows, reportDigest, reviewDigest: input.reviewDigest });
    validated.add(result);
    return result;
}

// Called on the request database's locked authority at entry, final checks and disclosure.
function reviewScope(authority, context, account, gate, at) {
    const { tenantId, organisationId } = context.scope;
    if (gate.kind !== 'customer' || account?.accountType !== 'company' || account.bindingId !== gate.selectedBindingId ||
        account.scope.tenantId !== tenantId || account.scope.organisationId !== organisationId) throw new Error('scope_changed');
    resolvePortalPermission(authority.membershipState, authority.tenantAggregate, {
        tenantId, organisationId, subjectKey: context.identity.subjectKey, permission: 'assessment.write', module: 'cyber_security'
    }, null, at);
    resolveEvidenceAccess(authority, context, at, 'evidence.link');
    const { product } = resolveAssessmentAccess(authority, context, 'assessment.write', at,
        refs => tuples.every(pin => refs.some(ref => sameTuple(ref, pin))));
    return hash({ purpose: 'admin-csv-review-v1', paidRevisions: authority.paidDecisionRevisions,
        entitlementRevision: authority.entitlementState.revision, flagRevision: authority.flags.revision,
        tenantId, organisationId, subjectKey: context.identity.subjectKey,
        bindingId: gate.selectedBindingId, generation: gate.generationToken, session: gate.sessionSha256,
        grant: product.grantId, agreement: product.agreementRef, from: product.validFrom, until: product.validUntil });
}

async function importReport(pair, context, input) {
    if (!validated.has(input)) throw new EvidenceMetadataError('evidence_input_invalid', 400);
    const { tenantId, organisationId } = context.scope;
    return pair.database.withTenantTransaction(tenantId, async (tx, scopeDigest) => {
        if (input.rows.some(row => row.observedAt > pair.clock())) throw new EvidenceMetadataError('evidence_input_invalid', 400);
        const { operationId, reportDigest } = input;
        const reviewDigest = hash({ scopeDigest, operationId, reportDigest });
        if (input.action === 'review') return { operationId, reviewDigest, rows: input.rows };
        if (reviewDigest !== input.reviewDigest) throw new EvidenceMetadataError('evidence_import_conflict', 409);
        const key = [tenantId, organisationId, operationId, reportDigest];
        const values = checks.flatMap(check => {
            const row = input.rows.find(item => item.check === check);
            return row ? [row.covered, row.total, row.observedAt] : [null, null, null];
        });
        // Reset clears working data but retains the audit. A retry after reset must not
        // resurrect the erased report. A newly reviewed operation has a fresh event ID.
        const eventId = auditEventId(context.scope, operationId);
        const saved = await tx.query(`INSERT INTO ${table} (tenant_id, organisation_id, operation_id, report_sha256,
            mfa_registered, mfa_total, mfa_observed_at, devices_managed, devices_total, devices_observed_at)
            SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10 WHERE NOT EXISTS (
                SELECT 1 FROM nofries.dashboard_runtime_audit WHERE event_id=$11 AND tenant_id=$1 AND organisation_id=$2
            ) ON CONFLICT DO NOTHING RETURNING operation_id`, [...key, ...values, eventId]);
        if (saved.rowCount === 1) {
            await pair.audit.writeEvent(pair.audit.createEvent(context, { action: 'evidence.link', module: 'evidence', result: 'succeeded' }));
        }
        // A colliding operation, digest or different actor must never receive an earlier receipt.
        const receipt = (await tx.query(`SELECT ${columns} FROM ${table}
            WHERE tenant_id=$1 AND organisation_id=$2 AND operation_id=$3 AND report_sha256=$4 AND accepted_by=$5`,
        [...key, context.identity.subjectKey])).rows[0];
        if (!receipt) throw new EvidenceMetadataError('evidence_import_conflict', 409);
        const rows = [];
        for (const [index, prefix] of ['mfa', 'devices'].entries()) {
            if (receipt[prefix + '_total'] !== null) rows.push({ source: 'admin_csv', check: checks[index],
                covered: receipt[checks[index]], total: receipt[prefix + '_total'], observedAt: receipt[prefix + '_observed_at'].toISOString() });
        }
        const now = Date.parse(pair.clock());
        const status = Object.fromEntries(checks.map(check => {
            const row = rows.find(item => item.check === check);
            return [check, row && row.total > 0 && now < Date.parse(row.observedAt) + freshFor ? 'reported' : 'unknown'];
        }));
        return { operationId: receipt.operation_id, acceptedAt: receipt.accepted_at.toISOString(), rows, status };
    });
}

// The audit table reserves operation_id for runtime control receipts. Derive an event UUID
// from the scoped import so an auditor can match it without retaining report data in the event.
function auditEventId(scope, operationId) {
    const hex = hash({ purpose: 'admin-csv-accepted-v1', ...scope, operationId });
    return [hex.slice(0, 8), hex.slice(8, 12), '8' + hex.slice(13, 16), 'a' + hex.slice(17, 20), hex.slice(20, 32)].join('-');
}

module.exports = { operation, command, reviewScope, importReport, auditEventId };
