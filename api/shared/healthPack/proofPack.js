// Safe projection only. The caller must load the current pack, entitlement,
// authorisation and service scope together in its trusted transaction on every read.
(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesHealthProofPack = factory();
}(globalThis, function () {
    'use strict';
    const topics = Object.freeze({
        mfa: 'Multi-factor authentication', access: 'Access review', logging: 'Activity logging',
        backup: 'Backup', restore: 'Restore test', offshore: 'Offshore support', breach: 'Breach contact'
    });
    const statuses = Object.freeze({
        reviewed: 'Evidence reviewed', gap: 'Follow-up needed', unknown: 'Evidence not reviewed'
    });
    const day = 86400000;
    const durations = Object.freeze([1, 7, 30]);
    const validScope = scope => scope && ['tenantId', 'organisationId', 'serviceId'].every(key =>
        Object.hasOwn(scope, key) && typeof scope[key] === 'string' && scope[key].trim() !== '' && scope[key].length <= 180);
    const sameScope = (a, b) => validScope(a) && validScope(b) && a.tenantId === b.tenantId &&
        a.organisationId === b.organisationId && a.serviceId === b.serviceId;
    const validTime = value => Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000;
    function validRows(rows) {
        if (!Array.isArray(rows) || !rows.length || rows.length > Object.keys(topics).length) return false;
        const seen = new Set();
        for (const row of rows) {
            if (!row || typeof row.topic !== 'string' || typeof row.status !== 'string' ||
                !Object.hasOwn(topics, row.topic) || !Object.hasOwn(statuses, row.status) || seen.has(row.topic)) return false;
            seen.add(row.topic);
        }
        return true;
    }
    function createPack(scope, evidence, selected, days, now) {
        if (!sameScope(scope, evidence?.scope) || !durations.includes(days) || !validTime(now) ||
            !validTime(now + day * days) || !Array.isArray(selected) || !selected.length ||
            selected.length > Object.keys(topics).length) throw new Error('health_pack_invalid');
        const rows = selected.map(topic => ({
            topic, status: typeof topic === 'string' && evidence.statuses && Object.hasOwn(evidence.statuses, topic)
                ? evidence.statuses[topic] : undefined
        }));
        if (!validRows(rows)) throw new Error('health_pack_invalid');
        return {
            version: 1, scope: { tenantId: scope.tenantId, organisationId: scope.organisationId, serviceId: scope.serviceId },
            createdAt: now, expiresAt: now + day * days, revokedAt: null, rows
        };
    }
    function reviewPack(scope, pack, now) {
        if (!sameScope(scope, pack?.scope) || pack.version !== 1 || pack.revokedAt !== null ||
            !validTime(now) || !validTime(pack.createdAt) || !validTime(pack.expiresAt) ||
            !durations.includes((pack.expiresAt - pack.createdAt) / day) ||
            now < pack.createdAt || now >= pack.expiresAt || !validRows(pack.rows)) return null;
        return { expiresAt: new Date(pack.expiresAt).toISOString(),
            items: pack.rows.map(row => ({ topic: topics[row.topic], status: statuses[row.status] })) };
    }
    function revokePack(scope, pack, now) {
        if (!sameScope(scope, pack?.scope) || pack.version !== 1 || !validTime(now) || !validTime(pack.createdAt) ||
            now < pack.createdAt) throw new Error('health_pack_invalid');
        return pack.revokedAt === null ? { ...pack, revokedAt: now } : pack;
    }
    return Object.freeze({ topics, durations, createPack, reviewPack, revokePack });
}));
