'use strict';

const crypto = require('crypto');

// #1286: turns one complete live Datto RMM site read into the aggregate counts that
// dashboard_device_health_reads stores (migration 0053). No device names, uids or
// statuses leave this module; only whole-site counts and an observed time do.

const DAY_MS = 86400000;
const MAX_DEVICES = 2500;
const PATCH = new Map([['FullyPatched', 'current'], ['RebootRequired', 'attention'],
    ['InstallError', 'attention'], ['ApprovedPending', 'attention']]);
const ANTIVIRUS = new Map([['RunningAndUpToDate', 'current'], ['RunningAndNotUpToDate', 'attention'],
    ['NotRunning', 'attention'], ['NotDetected', 'attention']]);
const UID = /^[A-Za-z0-9_-]{1,180}$/;

class DeviceHealthError extends Error {
    constructor(code) {
        super(code);
        this.name = 'DeviceHealthError';
        this.code = code;
    }
}

function fail(code = 'device_health_read_invalid') { throw new DeviceHealthError(code); }

function instant(value) {
    if (typeof value !== 'string') return NaN;
    const ms = Date.parse(value);
    return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : NaN;
}

function counts() { return { current: 0, attention: 0, unknown: 0 }; }

// read: the result of dattoRmmClient.readSiteDeviceHealth(siteUid).
// siteUid: the organisation's linked site (dashboard_provider_site_bindings).
// A device is only counted current/attention when its last audit is under 7 days old;
// anything stale, missing or unrecognised is "unknown", never "current".
function projectDeviceHealth(read, siteUid) {
    if (!read || typeof read !== 'object' || typeof siteUid !== 'string' || read.siteUid !== siteUid) fail();
    const observed = instant(read.readAt);
    const total = read.totalCount;
    if (!Number.isFinite(observed) || !Number.isSafeInteger(total) || total < 0) fail();
    if (total > MAX_DEVICES) fail('device_health_site_too_large');
    if (!Array.isArray(read.devices) || read.devices.length !== total) fail('device_health_read_incomplete');
    const seen = new Set();
    const patch = counts(), antivirus = counts();
    for (const device of read.devices) {
        if (!device || device.siteUid !== siteUid || typeof device.deviceUid !== 'string' ||
            !UID.test(device.deviceUid) || seen.has(device.deviceUid)) fail();
        seen.add(device.deviceUid);
        const audit = instant(device.lastAuditDate);
        const fresh = Number.isFinite(audit) && audit <= observed && observed - audit < 7 * DAY_MS;
        patch[(fresh && PATCH.get(device.patchStatus)) || 'unknown'] += 1;
        antivirus[(fresh && ANTIVIRUS.get(device.antivirusStatus)) || 'unknown'] += 1;
    }
    return { source: 'datto_rmm', observedAt: read.readAt, devicesTotal: total, patch, antivirus };
}

function sameCounts(a, b) {
    return !!a && !!b && a.devicesTotal === b.devicesTotal &&
        ['patch', 'antivirus'].every(group => ['current', 'attention', 'unknown']
            .every(key => a[group] && b[group] && a[group][key] === b[group][key]));
}

function countVector(health) {
    return [health.devicesTotal, health.patch.current, health.patch.attention, health.patch.unknown,
        health.antivirus.current, health.antivirus.attention, health.antivirus.unknown];
}

function digest(parts) {
    return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

// What the person saw on the review step. Binds the counts to the organisation and the
// binding revision, so a re-link between review and confirm forces a fresh review.
function reviewDigest(scope, bindingRevision, health) {
    if (!scope || !Number.isSafeInteger(bindingRevision) || bindingRevision < 1) fail();
    return digest(['nofries.device_health.review.v1', scope.tenantId, scope.organisationId,
        bindingRevision, ...countVector(health)]);
}

// Stored as read_sha256: unique per organisation, so confirming the same read twice is a
// no-op rather than a second row.
function readSha256(scope, bindingRevision, health) {
    if (!scope || !Number.isSafeInteger(bindingRevision) || bindingRevision < 1) fail();
    return digest(['nofries.device_health.read.v1', scope.tenantId, scope.organisationId,
        bindingRevision, health.observedAt, ...countVector(health)]);
}

module.exports = { DeviceHealthError, MAX_DEVICES, projectDeviceHealth, readSha256, reviewDigest, sameCounts };
