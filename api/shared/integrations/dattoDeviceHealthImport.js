'use strict';

const { fields, freeze, hash, uuid } = require('../appLifecycle/dashboardRuntimeRecords');
const adminReports = require('../adminReports/confirmedImport');
const { EvidenceMetadataError } = require('../evidenceMetadataService');
const { assertServiceEntitlement } = require('../appLifecycle/entitlementDomain');
const { resolvePortalPermission } = require('../appLifecycle/portalPermissions');
const { projectDeviceHealth, readSha256, reviewDigest } = require('./dattoDeviceHealth');

// #1286: a customer reviews live Datto RMM device health for their linked site, then
// confirms it into dashboard_device_health_reads (0053). The site comes only from the
// staff binding (0054). Counts always come from a server-side Datto read: confirm reads
// Datto again and saves only when the fresh counts match what the person reviewed.

const operation = 'device_health.import';
const table = 'nofries.dashboard_device_health_reads';
const validated = new WeakSet();
const READ_COLUMNS = `operation_id, accepted_at, observed_at, devices_total, patch_current, patch_attention, patch_unknown,
    antivirus_current, antivirus_attention, antivirus_unknown`;

function command(input) {
    const confirm = input && input.action === 'confirm';
    fields(input, ['action', 'operationId', ...(confirm ? ['confirmed', 'reviewDigest'] : [])]);
    uuid(input.operationId);
    if (!['status', 'review', 'confirm'].includes(input.action) || (confirm && (input.confirmed !== true ||
        typeof input.reviewDigest !== 'string' || !/^[a-f0-9]{64}$/.test(input.reviewDigest)))) throw new Error('invalid_device_health');
    const result = freeze({ action: input.action, operationId: input.operationId, reviewDigest: confirm ? input.reviewDigest : null });
    validated.add(result);
    return result;
}

// The internal service target for an organisation's staff-linked Datto RMM site. Staff
// link at most one site per organisation (0054), so a managed endpoint grant covers live
// device health only when its coverage names this target.
const SERVICE_TARGET = 'datto-rmm-site';

// Same authority as a confirmed admin report (a company account, an editor of the
// Cyber Security check, evidence.link, and the paid plan), plus services.read and exactly
// one live, switched-on managed endpoint grant for the services module, this target and
// the view action: suspending or narrowing that service stops live reads.
// Runs at entry and again before any reading is disclosed. Bound to its own purpose.
function reviewScope(authority, context, account, gate, at) {
    const base = adminReports.reviewScope(authority, context, account, gate, at);
    const actor = resolvePortalPermission(authority.membershipState, authority.tenantAggregate,
        { ...context.scope, subjectKey: context.identity.subjectKey, permission: 'services.read', module: 'services' }, null, at);
    if (!['admin', 'editor'].includes(actor.role)) throw new Error('service_not_entitled');
    const service = assertServiceEntitlement(authority.entitlementState, authority.tenantAggregate,
        { tenantId: context.scope.tenantId, organisationId: context.scope.organisationId, code: 'managed_endpoint',
            moduleId: 'services', targetId: SERVICE_TARGET, action: 'view' }, at, authority.flags);
    return hash({ purpose: 'datto-device-health-review-v1', base, grantId: service.grantId });
}

// The audit table reserves operation_id for runtime control receipts (see confirmedImport).
function auditEventId(scope, operationId) {
    const hex = hash({ purpose: 'datto-device-health-accepted-v1', ...scope, operationId });
    return [hex.slice(0, 8), hex.slice(8, 12), '8' + hex.slice(13, 16), 'a' + hex.slice(17, 20), hex.slice(20, 32)].join('-');
}

function reading(row) {
    return row ? { observedAt: row.observed_at.toISOString(), acceptedAt: row.accepted_at.toISOString(), devicesTotal: row.devices_total,
        patch: { current: row.patch_current, attention: row.patch_attention, unknown: row.patch_unknown },
        antivirus: { current: row.antivirus_current, attention: row.antivirus_attention, unknown: row.antivirus_unknown } } : null;
}

async function linkedSite(tx, scope) {
    const link = (await tx.query(`SELECT revision, status, site_uid, recorded_at FROM nofries.dashboard_provider_site_bindings
        WHERE tenant_id=$1 AND organisation_id=$2 AND system='datto_rmm' ORDER BY revision DESC LIMIT 1`,
    [scope.tenantId, scope.organisationId])).rows[0];
    return link && link.status === 'linked' ? { revision: link.revision, siteUid: link.site_uid, recordedAt: link.recorded_at } : null;
}

// Only readings saved since the current site link began: a reading from a site linked
// earlier is never shown as this link's latest.
async function latestReading(tx, scope, link) {
    if (!link) return null;
    return reading((await tx.query(`SELECT ${READ_COLUMNS} FROM ${table} WHERE tenant_id=$1 AND organisation_id=$2
        AND accepted_at >= $3 ORDER BY accepted_at DESC, operation_id LIMIT 1`, [scope.tenantId, scope.organisationId, link.recordedAt])).rows[0]);
}
const sameReceipt = (row, health) => row.devices_total === health.devicesTotal &&
    ['current', 'attention', 'unknown'].every(key => row['patch_' + key] === health.patch[key] && row['antivirus_' + key] === health.antivirus[key]);

function counts(health) {
    return { observedAt: health.observedAt, devicesTotal: health.devicesTotal, patch: health.patch, antivirus: health.antivirus };
}

// createReader(now): a Datto RMM client (readSiteDeviceHealth + status) on the request clock.
// Not connected means the service has no Datto settings, or staff have not linked this
// organisation to a site.
async function importDeviceHealth(pair, context, input, createReader) {
    if (!validated.has(input)) throw new EvidenceMetadataError('evidence_input_invalid', 400);
    const { scope } = context;
    let reader = null;
    try { reader = createReader(() => new Date(pair.clock())); } catch (_) { reader = null; }
    let configured = false;
    try { configured = !!reader && reader.status().configured === true; } catch (_) { configured = false; }
    const first = await pair.database.withTenantTransaction(scope.tenantId, async (tx, scopeDigest) => {
        if (!configured) return { scopeDigest, link: null, latest: null };
        const link = await linkedSite(tx, scope);
        return { scopeDigest, link, latest: await latestReading(tx, scope, link) };
    });
    if (!first.link) return { state: 'not_connected', latest: first.latest };
    if (input.action === 'status') return { state: 'connected', latest: first.latest };

    let health;
    try { health = projectDeviceHealth(await reader.readSiteDeviceHealth(first.link.siteUid), first.link.siteUid); }
    catch (_) { throw new EvidenceMetadataError('evidence_unavailable', 503); }
    if (Date.parse(health.observedAt) > Date.parse(pair.clock())) throw new EvidenceMetadataError('evidence_unavailable', 503);
    const digestFor = scopeDigest => hash({ scopeDigest, operationId: input.operationId,
        reading: reviewDigest(scope, first.link.revision, health) });
    if (input.action === 'review') {
        // Staff may re-link or unlink the site while Datto is being read: never show the old site's counts.
        await pair.database.withTenantTransaction(scope.tenantId, async tx => {
            const link = await linkedSite(tx, scope);
            if (!link || link.revision !== first.link.revision || link.siteUid !== first.link.siteUid) {
                throw new EvidenceMetadataError('evidence_import_conflict', 409);
            }
        });
        return { state: 'review', operationId: input.operationId, reviewDigest: digestFor(first.scopeDigest),
            reading: counts(health), latest: first.latest };
    }

    // Confirmation is serialised with staff site-link changes: device_health.import is a report
    // operation, so the guarded transaction locks the tenant row FOR UPDATE before this callback
    // (dashboardRequestDatabase loadAuthority), and the staff site-link writer (#1381) takes the same
    // lock (loadSnapshotForUpdate) before it reads and appends a revision. A re-link
    // therefore either commits first (and the check below refuses) or waits until this receipt is
    // committed, so its recorded_at (statement_timestamp) is later than this accepted_at.
    return pair.database.withTenantTransaction(scope.tenantId, async (tx, scopeDigest) => {
        const link = await linkedSite(tx, scope);
        // A re-link, a changed account authority or different live counts all need a fresh review.
        if (!link || link.revision !== first.link.revision || link.siteUid !== first.link.siteUid ||
            digestFor(scopeDigest) !== input.reviewDigest) throw new EvidenceMetadataError('evidence_import_conflict', 409);
        const key = [scope.tenantId, scope.organisationId, input.operationId];
        const sha = readSha256(scope, link.revision, health);
        const saved = await tx.query(`INSERT INTO ${table} (tenant_id, organisation_id, operation_id, read_sha256, source, observed_at,
            devices_total, patch_current, patch_attention, patch_unknown, antivirus_current, antivirus_attention, antivirus_unknown)
            VALUES ($1,$2,$3,$4,'datto_rmm',$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING RETURNING operation_id`,
        [...key, sha, health.observedAt, health.devicesTotal,
            health.patch.current, health.patch.attention, health.patch.unknown,
            health.antivirus.current, health.antivirus.attention, health.antivirus.unknown]);
        if (saved.rowCount === 1) {
            await pair.audit.writeEvent(pair.audit.createEvent(context, { action: 'evidence.link', module: 'evidence', result: 'succeeded' }));
        }
        // A retried confirmation returns this actor's own receipt when it holds the same counts under
        // this site link (a fresh read has a new time, so the time is not compared). Anyone else's
        // stays private, and an operation id already used for other counts is refused.
        const receipt = (await tx.query(`SELECT ${READ_COLUMNS} FROM ${table}
            WHERE tenant_id=$1 AND organisation_id=$2 AND operation_id=$3 AND accepted_by=$4 AND accepted_at >= $5`,
        [...key, context.identity.subjectKey, link.recordedAt])).rows[0];
        if (!receipt || !sameReceipt(receipt, health)) throw new EvidenceMetadataError('evidence_import_conflict', 409);
        return { state: 'confirmed', operationId: receipt.operation_id, latest: reading(receipt) };
    });
}

module.exports = { SERVICE_TARGET, operation, command, reviewScope, importDeviceHealth, auditEventId };
