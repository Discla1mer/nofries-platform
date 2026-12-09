'use strict';

const { createDattoRmmClient } = require('../api/shared/integrations/dattoRmmClient');
const { projectDeviceHealth, readSha256, reviewDigest, sameCounts } = require('../api/shared/integrations/dattoDeviceHealth');

const READ_AT = '2026-08-17T03:00:00.000Z';
const FRESH = '2026-08-16T03:00:00.000Z';
const STALE = '2026-08-09T03:00:00.000Z';
const scope = { tenantId: 'tenant-a', organisationId: 'org-a' };

function client(fetch, maxPages) {
    return createDattoRmmClient({
        fetch,
        maxPages,
        now: () => new Date(READ_AT),
        env: {
            NOFRIES_DATTO_RMM_MODE: 'readonly',
            NOFRIES_DATTO_RMM_API_URL: 'https://vidal-api.centrastage.net',
            NOFRIES_DATTO_RMM_ACCESS_TOKEN: 'server-only-token'
        }
    });
}

function response(body) {
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function device(uid, patchStatus, antivirusStatus, lastAuditDate = FRESH, siteUid = 'site-one') {
    return { uid, siteUid, lastAuditDate, hostname: `HOST-${uid}`, patchManagement: { patchStatus },
        antivirus: { antivirusStatus, antivirusProduct: 'Example AV' } };
}

describe('live Datto device health read', () => {
    test('reads every page with GET only and keeps only health fields', async () => {
        const fetch = jest.fn(async (url, init) => {
            expect(init.method).toBe('GET');
            const page = new URL(url).searchParams.get('page');
            return response(page === '2'
                ? { devices: [device('d-2', 'InstallError', 'NotRunning')], pageDetails: { totalCount: 2 } }
                : { devices: [device('d-1', 'FullyPatched', 'RunningAndUpToDate')],
                    pageDetails: { totalCount: 2, nextPageUrl: 'https://vidal-api.centrastage.net/api/v2/site/site-one/devices?max=250&page=2' } });
        });
        const read = await client(fetch).readSiteDeviceHealth('site-one');
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(new URL(fetch.mock.calls[0][0]).pathname).toBe('/api/v2/site/site-one/devices');
        expect(read).toEqual({ siteUid: 'site-one', totalCount: 2, readAt: READ_AT, devices: [
            { deviceUid: 'd-1', siteUid: 'site-one', lastAuditDate: FRESH, patchStatus: 'FullyPatched', antivirusStatus: 'RunningAndUpToDate' },
            { deviceUid: 'd-2', siteUid: 'site-one', lastAuditDate: FRESH, patchStatus: 'InstallError', antivirusStatus: 'NotRunning' }
        ] });
        expect(JSON.stringify(read)).not.toContain('HOST-');
        expect(JSON.stringify(read)).not.toContain('Example AV');
    });

    test('converts Datto epoch-millisecond audit dates, so fresh devices are not counted as unknown', async () => {
        const fetch = jest.fn(async () => response({ devices: [
            device('d-1', 'FullyPatched', 'RunningAndUpToDate', Date.parse(FRESH)),
            device('d-2', 'FullyPatched', 'RunningAndUpToDate', -5),
            device('d-3', 'FullyPatched', 'RunningAndUpToDate', 1.5),
            device('d-4', 'FullyPatched', 'RunningAndUpToDate', { at: FRESH })
        ], pageDetails: { totalCount: 4 } }));
        const read = await client(fetch).readSiteDeviceHealth('site-one');
        expect(read.devices.map(row => row.lastAuditDate)).toEqual([FRESH, null, null, null]);
    });

    test('fails closed on inconsistent counts, loops, oversized sites and bad uids', async () => {
        const changing = jest.fn()
            .mockResolvedValueOnce(response({ devices: [], pageDetails: { totalCount: 1, nextPageUrl: 'https://vidal-api.centrastage.net/api/v2/site/site-one/devices?page=2' } }))
            .mockResolvedValueOnce(response({ devices: [], pageDetails: { totalCount: 2 } }));
        await expect(client(changing).readSiteDeviceHealth('site-one')).rejects.toMatchObject({ details: { code: 'datto_rmm_response_invalid' } });

        const missing = jest.fn(async () => response({ devices: [] }));
        await expect(client(missing).readSiteDeviceHealth('site-one')).rejects.toMatchObject({ details: { code: 'datto_rmm_response_invalid' } });

        const loop = jest.fn(async () => response({ devices: [], pageDetails: { totalCount: 0, nextPageUrl: 'https://vidal-api.centrastage.net/api/v2/site/site-one/devices?page=2' } }));
        await expect(client(loop).readSiteDeviceHealth('site-one')).rejects.toMatchObject({ details: { code: 'datto_rmm_pagination_invalid' } });

        let page = 0;
        const endless = jest.fn(async () => response({ devices: [], pageDetails: { totalCount: 0, nextPageUrl: `https://vidal-api.centrastage.net/api/v2/site/site-one/devices?page=${++page + 1}` } }));
        await expect(client(endless, 2).readSiteDeviceHealth('site-one')).rejects.toMatchObject({ details: { code: 'datto_rmm_site_too_large' } });

        const never = jest.fn();
        await expect(client(never).readSiteDeviceHealth('../account')).rejects.toBeTruthy();
        expect(never).not.toHaveBeenCalled();
    });
});

describe('device health projection', () => {
    function read(devices, overrides = {}) {
        return { siteUid: 'site-one', totalCount: devices.length, readAt: READ_AT, devices: devices.map(d => ({
            deviceUid: d.uid, siteUid: d.siteUid, lastAuditDate: d.lastAuditDate,
            patchStatus: d.patchManagement.patchStatus, antivirusStatus: d.antivirus.antivirusStatus })), ...overrides };
    }

    test('counts current, attention and unknown; stale audits are never current', () => {
        const health = projectDeviceHealth(read([
            device('d-1', 'FullyPatched', 'RunningAndUpToDate'),
            device('d-2', 'RebootRequired', 'NotDetected'),
            device('d-3', 'FullyPatched', 'RunningAndUpToDate', STALE),
            device('d-4', 'SomethingNew', 'RunningAndUpToDate'),
            device('d-5', 'FullyPatched', 'RunningAndUpToDate', '2026-08-18T03:00:00.000Z')
        ]), 'site-one');
        expect(health).toEqual({ source: 'datto_rmm', observedAt: READ_AT, devicesTotal: 5,
            patch: { current: 1, attention: 1, unknown: 3 }, antivirus: { current: 2, attention: 1, unknown: 2 } });
    });

    test('rejects partial, foreign-site, duplicate and oversized reads', () => {
        const one = device('d-1', 'FullyPatched', 'RunningAndUpToDate');
        expect(() => projectDeviceHealth(read([one], { totalCount: 2 }), 'site-one')).toThrow('device_health_read_incomplete');
        expect(() => projectDeviceHealth(read([one]), 'site-two')).toThrow('device_health_read_invalid');
        expect(() => projectDeviceHealth(read([device('d-1', 'FullyPatched', 'NotRunning', FRESH, 'site-two')]), 'site-one')).toThrow();
        expect(() => projectDeviceHealth(read([one, one]), 'site-one')).toThrow();
        expect(() => projectDeviceHealth(read([], { totalCount: 2501 }), 'site-one')).toThrow('device_health_site_too_large');
        expect(() => projectDeviceHealth(read([one], { readAt: 'yesterday' }), 'site-one')).toThrow();
    });

    test('review digest binds organisation, binding revision and counts; read hash adds observed time', () => {
        const a = projectDeviceHealth(read([device('d-1', 'FullyPatched', 'RunningAndUpToDate')]), 'site-one');
        const later = { ...a, observedAt: '2026-08-17T03:05:00.000Z' };
        expect(sameCounts(a, later)).toBe(true);
        expect(reviewDigest(scope, 1, a)).toBe(reviewDigest(scope, 1, later));
        expect(reviewDigest(scope, 2, a)).not.toBe(reviewDigest(scope, 1, a));
        expect(reviewDigest({ ...scope, organisationId: 'org-b' }, 1, a)).not.toBe(reviewDigest(scope, 1, a));
        expect(readSha256(scope, 1, a)).not.toBe(readSha256(scope, 1, later));
        expect(readSha256(scope, 1, a)).toMatch(/^[0-9a-f]{64}$/);
        const changed = { ...a, patch: { current: 0, attention: 1, unknown: 0 } };
        expect(sameCounts(a, changed)).toBe(false);
        expect(reviewDigest(scope, 1, changed)).not.toBe(reviewDigest(scope, 1, a));
    });
});

describe('device health command', () => {
    const { command } = require('../api/shared/integrations/dattoDeviceHealthImport');
    const operationId = '7f0c2f39-4a35-4c6b-9c1f-3b0f0a0b8f11';

    test('accepts status, review and an explicit confirmation only', () => {
        expect(command({ action: 'status', operationId })).toEqual({ action: 'status', operationId, reviewDigest: null });
        expect(command({ action: 'review', operationId }).action).toBe('review');
        expect(command({ action: 'confirm', operationId, confirmed: true, reviewDigest: 'a'.repeat(64) }).reviewDigest).toBe('a'.repeat(64));
        for (const bad of [{ action: 'confirm', operationId, confirmed: false, reviewDigest: 'a'.repeat(64) },
            { action: 'confirm', operationId, confirmed: true }, { action: 'review', operationId, siteUid: 'site-one' },
            { action: 'review', operationId, reading: {} }, { action: 'write', operationId }, { action: 'review', operationId: 'x' }]) {
            expect(() => command(bad)).toThrow();
        }
    });
});
