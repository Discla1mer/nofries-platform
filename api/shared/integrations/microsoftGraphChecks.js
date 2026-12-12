'use strict';

// Reduce each page in memory. Failed pagination invalidates the entire reading.
const DAY = 86400000, WEEK = 7 * DAY;
const FIRST_SUCCESS = Date.UTC(2023, 11, 1); // Graph did not backfill successful sign-ins.
const GRAPH = 'https://graph.microsoft.com/v1.0';
const USERS = GRAPH + '/users?$select=id,userType,accountEnabled';
const POLICIES = GRAPH + '/identity/conditionalAccess/policies?$select=id,state,conditions,grantControls';
const DEFAULTS = GRAPH + '/policies/identitySecurityDefaultsEnforcementPolicy?$select=isEnabled';
const DEVICES = GRAPH + '/deviceManagement/managedDevices?$select=id,isEncrypted,complianceState,lastSyncDateTime';
const keys = ['adminMfa', 'adminCapable', 'legacy', 'inactive', 'guests', 'encryption', 'compliance'];
const invalid = () => { throw new Error('graph_checks_invalid'); };

function age(value, now) {
    if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return NaN;
    const local = Date.parse(value.slice(0, 19) + 'Z'), time = Date.parse(value);
    return Number.isFinite(local) && new Date(local).toISOString().startsWith(value.slice(0, 19)) && time <= now ? now - time : NaN;
}

function legacyBlock(row) {
    if (['disabled', 'enabledForReportingButNotEnforced'].includes(row.state)) return false;
    const clients = row.conditions?.clientAppTypes, controls = row.grantControls?.builtInControls;
    if (row.state !== 'enabled' || !Array.isArray(clients) || !clients.length || !Array.isArray(controls) ||
        !clients.every(t => ['all', 'browser', 'mobileAppsAndDesktopClients', 'exchangeActiveSync', 'easSupported', 'other'].includes(t)) ||
        !controls.every(t => ['block', 'mfa', 'compliantDevice', 'domainJoinedDevice', 'approvedApplication',
            'compliantApplication', 'passwordChange', 'riskRemediation'].includes(t))) return null;
    return controls.includes('block') && (clients.includes('all') || clients.includes('exchangeActiveSync') && clients.includes('other'));
}

async function read({ get, report, now, maxPages, maxUsers }) {
    const counts = {};
    let expiresAt = now + WEEK;
    function fresh(stamp) {
        const elapsed = age(stamp, now);
        if (!(elapsed < WEEK)) return false;
        expiresAt = Math.min(expiresAt, now + WEEK - elapsed);
        return true;
    }
    function count(key, value) {
        // A missing observation invalidates this entire measure, even on the last page.
        if (counts[key] === null) return;
        if (typeof value !== 'boolean') { counts[key] = null; return; }
        const group = counts[key] ||= { matched: 0, total: 0 };
        group.total++;
        if (value) group.matched++;
    }
    async function scan(endpoint, visit) {
        const base = new URL(endpoint), pages = new Set(), seen = new Set();
        let next = endpoint;
        while (next !== undefined) {
            if (typeof next !== 'string' || pages.size >= maxPages) invalid();
            const url = new URL(next);
            if (url.origin !== base.origin || url.pathname !== base.pathname || url.username || url.password || url.hash ||
                pages.has(url.href) || url.searchParams.get('$select') !== base.searchParams.get('$select')) invalid();
            const cursors = [...url.searchParams].filter(([key]) => key !== '$select');
            if (url.searchParams.getAll('$select').length > 1 || pages.size && (cursors.length !== 1 ||
                !/^\$skip(token)?$/i.test(cursors[0][0]) || !cursors[0][1])) invalid();
            const body = await get(url.href);
            if (body === null && pages.size === 0) return false; // This source lacks a grant or licence.
            if (!Array.isArray(body?.value)) invalid();
            pages.add(url.href);
            for (const row of body.value) {
                if (typeof row?.id !== 'string' || !/^[\w-]{1,128}$/.test(row.id) || seen.has(row.id.toLowerCase()) || seen.size >= maxUsers) invalid();
                seen.add(row.id.toLowerCase());
                visit(row);
            }
            next = body['@odata.nextLink'];
        }
        return true;
    }

    await scan(report, row => {
        if (typeof row.isAdmin !== 'boolean' || !fresh(row.lastUpdatedDateTime)) counts.adminMfa = counts.adminCapable = null;
        else if (row.isAdmin) {
            count('adminMfa', row.isMfaRegistered);
            count('adminCapable', row.isMfaCapable);
        }
    });
    const defaults = (await get(DEFAULTS))?.isEnabled;
    await scan(POLICIES, row => count('legacy', legacyBlock(row)));
    function account(row, activity = true) {
        if (typeof row.accountEnabled !== 'boolean' || !['Guest', 'Member'].includes(row.userType)) {
            counts.guests = counts.inactive = null; return;
        }
        if (!row.accountEnabled) return;
        count('guests', row.userType === 'Guest');
        if (activity && row.userType === 'Member') {
            const elapsed = age(row.signInActivity?.lastSuccessfulSignInDateTime, now);
            count('inactive', now - elapsed >= FIRST_SUCCESS ? elapsed >= 90 * DAY : null);
        }
    }
    // A directory may allow ordinary user reads without the premium activity report.
    if (!await scan(USERS + ',signInActivity', account)) await scan(USERS, row => account(row, false));
    await scan(DEVICES, row => {
        const recent = fresh(row.lastSyncDateTime);
        count('encryption', recent ? row.isEncrypted : null);
        count('compliance', recent && ['compliant', 'noncompliant'].includes(row.complianceState) ? row.complianceState === 'compliant' : null);
    });
    return { ...counts, expiresAt, defaults: typeof defaults === 'boolean' ? defaults : null };
}

// Allow-list again at disclosure, including the directory and the request clock.
function project(reading, directoryId, started, now) {
    if (reading?.directoryId !== directoryId || ![reading.readAt, started, now].every(Number.isFinite) ||
        reading.readAt < started || reading.readAt > now) invalid();
    const { defaults, expiresAt } = reading;
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > reading.readAt + WEEK) invalid();
    if (defaults !== null && typeof defaults !== 'boolean') invalid();
    const result = { observedAt: new Date(reading.readAt).toISOString(), expiresAt: new Date(expiresAt).toISOString(), defaults };
    for (const key of keys) {
        const group = reading[key];
        if (!group) { result[key] = null; continue; }
        const { matched, total } = group;
        if (Object.keys(group).length !== 2 || ![matched, total].every(n => Number.isSafeInteger(n) && n >= 0) ||
            total < 1 || total > 10000 || matched > total) invalid();
        result[key] = { matched, total };
    }
    return result;
}

module.exports = { read, project };
