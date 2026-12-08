'use strict';

const { resolveEvidenceAccess, resolveAssessmentAccess } = require('../appLifecycle/dashboardResourceAuthority');
const { normaliseProviderBinding } = require('../appLifecycle/providerRouteGate');
const { assertServiceEntitlement } = require('../appLifecycle/entitlementDomain');
const { resolvePortalPermission } = require('../appLifecycle/portalPermissions');
const { tuples, sameTuple } = require('../appLifecycle/paidFrameworkDecisions');

const day = 86400000;
const patch = new Map([['FullyPatched', 'current'], ['RebootRequired', 'attention'],
    ['InstallError', 'attention'], ['ApprovedPending', 'attention']]);
const av = new Map([['RunningAndUpToDate', 'current'], ['RunningAndNotUpToDate', 'attention'],
    ['NotRunning', 'attention'], ['NotDetected', 'attention']]);

function deny() { throw new Error('device_evidence_unavailable'); }
function instant(value) {
    if (typeof value !== 'string') return NaN;
    const ms = Date.parse(value);
    return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : NaN;
}

// Independent reviewed lifecycle data. A provider OS label alone cannot establish support.
function supportReviews(inventory, scope, binding, read) {
    const reviews = new Map();
    if (inventory == null) return reviews;
    if (inventory.mode !== 'synthetic' || inventory.tenantId !== scope.tenantId ||
        inventory.organisationId !== scope.organisationId || inventory.bindingId !== binding.bindingId ||
        inventory.bindingRevision !== binding.revision || !Array.isArray(inventory.records) || inventory.records.length > 2500) deny();
    for (const row of inventory.records) {
        if (typeof row.deviceUid !== 'string' || !/^[A-Za-z0-9_-]{1,180}$/.test(row.deviceUid) || reviews.has(row.deviceUid) ||
            !['supported', 'unsupported'].includes(row.osSupport) || !['supported', 'unsupported'].includes(row.deviceSupport) ||
            typeof row.operatingSystem !== 'string' || !row.operatingSystem.length || row.operatingSystem.length > 300 ||
            typeof row.deviceType !== 'string' || !row.deviceType.length || row.deviceType.length > 120 ||
            !Number.isFinite(instant(row.reviewedAt)) || instant(row.reviewedAt) > read) deny();
        reviews.set(row.deviceUid, row);
    }
    return reviews;
}

// Offline projection for the reviewed fixture. Nothing here opens a provider transport.
// The caller supplies the current server-selected scope and effective paid decision.
function previewDeviceEvidence({ authority, context, binding: raw, providerPolicy, targetId, confirmedBinding, report, supportInventory, at }) {
    try {
        const scope = context.scope, binding = normaliseProviderBinding(raw);
        const now = instant(at);
        if (!Number.isFinite(now) || binding.system !== 'datto_rmm' || binding.recordType !== 'site' ||
            binding.tenantId !== scope.tenantId || binding.organisationId !== scope.organisationId ||
            binding.targetId !== targetId || binding.status !== 'verified' || binding.updatedAt > at ||
            binding.verifiedAt > at || at >= binding.validUntil || providerPolicy.system !== 'datto_rmm' ||
            providerPolicy.providerScopeId !== binding.providerScopeId || !Number.isFinite(instant(providerPolicy.updatedAt)) ||
            providerPolicy.updatedAt > at || !Number.isSafeInteger(providerPolicy.revision) || providerPolicy.revision < 0 ||
            !Number.isSafeInteger(providerPolicy.maxBindingAgeMs) || providerPolicy.maxBindingAgeMs <= 0 ||
            now - instant(binding.verifiedAt) >= providerPolicy.maxBindingAgeMs ||
            confirmedBinding?.tenantId !== scope.tenantId || confirmedBinding.organisationId !== scope.organisationId ||
            confirmedBinding.bindingId !== binding.bindingId || confirmedBinding.revision !== binding.revision ||
            confirmedBinding.subjectKey !== context.identity.subjectKey || !Number.isFinite(instant(confirmedBinding.confirmedAt)) ||
            confirmedBinding.confirmedAt < binding.updatedAt || confirmedBinding.confirmedAt > report.lastReadAt) deny();
        resolveAssessmentAccess(authority, context, 'assessment.write', at, refs =>
            tuples.every(tuple => refs.some(ref => sameTuple(ref, tuple))));
        resolveEvidenceAccess(authority, context, at, 'evidence.link');
        const actor = resolvePortalPermission(authority.membershipState, authority.tenantAggregate,
            { ...scope, subjectKey: context.identity.subjectKey, permission: 'services.read', module: 'services' }, null, at);
        if (!['admin', 'editor'].includes(actor.role)) deny();
        assertServiceEntitlement(authority.entitlementState, authority.tenantAggregate,
            { ...scope, targetId, code: 'managed_endpoint', moduleId: 'services', action: 'view' }, at, authority.flags);

        const read = instant(report.lastReadAt);
        if (report.mode !== 'synthetic' || !Number.isFinite(read) || read > now ||
            report.site?.accountUid !== binding.providerScopeId || report.site.uid !== binding.externalId ||
            !Array.isArray(report.pages) || !report.pages.length || report.pages.length > 10) deny();
        const reviewed = supportReviews(supportInventory, scope, binding, read);
        const seen = new Set();
        const counts = () => ({ current: 0, attention: 0, unknown: 0 });
        const result = { mode: 'synthetic', source: 'Datto RMM', lastReadAt: report.lastReadAt,
            devices: 0, patch: counts(), antivirus: counts(), supportSource: supportInventory ? 'Synthetic support inventory' : null,
            operatingSystemSupport: { supported: 0, unsupported: 0, unknown: 0 },
            deviceSupport: { supported: 0, unsupported: 0, unknown: 0 } };
        const total = report.pages[0]?.pageDetails?.totalCount;
        if (!Number.isSafeInteger(total) || total < 0 || total > 2500) deny();
        for (const [index, page] of report.pages.entries()) {
            if (!Array.isArray(page.devices) || page.devices.length > 250 || page.pageDetails?.count !== page.devices.length ||
                page.pageDetails.totalCount !== total) deny();
            // Never dereference a provider-supplied continuation link in a preview.
            if (index === report.pages.length - 1 ? page.pageDetails.nextPageUrl != null : !page.pageDetails.nextPageUrl) deny();
            for (const device of page.devices) {
                if (device.siteUid !== binding.externalId || typeof device.uid !== 'string' ||
                    !/^[A-Za-z0-9_-]{1,180}$/.test(device.uid) || seen.has(device.uid)) deny();
                seen.add(device.uid);
                const audit = instant(device.lastAuditDate);
                const fresh = audit <= read && now - audit < 7 * day;
                const patchState = fresh ? patch.get(device.patchManagement?.patchStatus) : null;
                const avState = fresh ? av.get(device.antivirus?.antivirusStatus) : null;
                const review = reviewed.get(device.uid);
                const matches = fresh && review && now - instant(review.reviewedAt) < 7 * day &&
                    review.operatingSystem === device.operatingSystem && review.deviceType === device.deviceType?.type;
                result.operatingSystemSupport[matches ? review.osSupport : 'unknown'] += 1;
                result.deviceSupport[matches ? review.deviceSupport : 'unknown'] += 1;
                result.patch[patchState || 'unknown'] += 1;
                result.antivirus[avState || 'unknown'] += 1;
            }
        }
        if (seen.size !== total) deny();
        result.devices = total;
        return result;
    } catch { deny(); }
}
module.exports = { previewDeviceEvidence };

