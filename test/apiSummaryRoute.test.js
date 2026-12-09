'use strict';

const { PATH, handleApiSummaryRequest, resetApiRateLimitForTests } = require('../api/shared/apiKeys/summaryRoute');
const { ApiKeyError } = require('../api/shared/apiKeys/apiKeyAccess');

const TOKEN = 'nfk_' + 'A'.repeat(43);
const request = (headers = { 'x-nofries-key': TOKEN }, method = 'GET', path = PATH) => ({ path, method, headers });
const call = (read, req = request(), clientKey = '203.0.113.5') => handleApiSummaryRequest(req, { read, clientKey, log: { warn() {} } });
const body = result => JSON.parse(result.body);

beforeEach(() => resetApiRateLimitForTests());

describe('API v1 summary route (#1409)', () => {
    test('a live key gets the summary as no-store JSON', async () => {
        const read = jest.fn(async () => ({ keyId: 'k', body: { schemaVersion: 1, organisationId: 'o', asOf: '2026-12-10T00:00:00.000Z', latestCheck: null } }));
        const result = await call(read);
        expect(read).toHaveBeenCalledWith(TOKEN);
        expect(result.status).toBe(200);
        expect(result.headers['Cache-Control']).toBe('no-store');
        expect(body(result)).toEqual({ schemaVersion: 1, organisationId: 'o', asOf: '2026-12-10T00:00:00.000Z', latestCheck: null });
    });
    test('a missing, malformed or unknown key is 401 and the token is never read from Authorization', async () => {
        const read = jest.fn(async () => null);
        for (const headers of [{}, { authorization: 'Bearer ' + TOKEN }, { 'x-nofries-key': 'nfk_short' }, { 'x-nofries-key': ['a', 'b'] }]) {
            expect((await call(read, request(headers))).status).toBe(401);
        }
        expect(read).not.toHaveBeenCalled();
        const result = await call(read);
        expect(result.status).toBe(401);
        expect(body(result)).toEqual({ code: 'api_key_invalid' });
    });
    test('a creator who may no longer use the key gets 403; a failure is 503 without detail', async () => {
        expect((await call(async () => { throw new ApiKeyError('api_key_denied', 403); })).status).toBe(403);
        const failed = await call(async () => { throw new Error('connection refused at 10.0.0.1'); });
        expect(failed.status).toBe(503);
        expect(failed.body).not.toContain('10.0.0.1');
    });
    test('reads only, and repeated failures from one client are limited', async () => {
        expect((await call(jest.fn(), request(undefined, 'POST'))).status).toBe(405);
        const read = jest.fn(async () => null);
        for (let i = 0; i < 10; i++) await call(read);
        expect((await call(read)).status).toBe(429);
        expect((await call(read, request(), '198.51.100.7')).status).toBe(401);
    });
    test('one key is limited to 30 reads a minute across clients', async () => {
        const read = jest.fn(async () => ({ keyId: 'k', body: {} }));
        for (let i = 0; i < 30; i++) expect((await call(read, request(), '192.0.2.' + i)).status).toBe(200);
        expect((await call(read, request(), '192.0.2.200')).status).toBe(429);
    });
});
