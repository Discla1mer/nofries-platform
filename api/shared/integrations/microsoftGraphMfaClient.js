'use strict';

// #1287: read-only Microsoft Graph MFA registration counts for one customer directory.
// No Fries' multi-tenant app uses its own client credentials, so no customer token is
// stored. The customer's admin grants AuditLog.Read.All once by admin consent; removing
// the app in their tenant stops every read. The report needs Entra ID P1 or P2 there.
// Only whole-directory counts leave this module: no names, addresses or user IDs.

const LOGIN = 'https://login.microsoftonline.com';
const GRAPH = 'https://graph.microsoft.com';
const REPORT = '/v1.0/reports/authenticationMethods/userRegistrationDetails';
const PERMISSION = 'AuditLog.Read.All';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_BYTES = 8 * 1024 * 1024;

class GraphMfaError extends Error {
    constructor(code) {
        super(code);
        this.name = 'GraphMfaError';
        this.code = code;
    }
}
const fail = code => { throw new GraphMfaError(code); };

function directory(value) {
    if (typeof value !== 'string' || !UUID.test(value)) fail('graph_directory_invalid');
    return value;
}

function createGraphMfaClient(options = {}) {
    const env = options.env || process.env;
    const fetchImpl = options.fetch || globalThis.fetch;
    const now = options.now || (() => new Date());
    const timeoutMs = Number.isSafeInteger(options.timeoutMs) ? options.timeoutMs : 10000;
    const maxPages = Number.isSafeInteger(options.maxPages) ? options.maxPages : 40;
    const maxUsers = Number.isSafeInteger(options.maxUsers) ? options.maxUsers : 10000;
    const clientId = typeof env.NOFRIES_M365_CLIENT_ID === 'string' ? env.NOFRIES_M365_CLIENT_ID.trim().toLowerCase() : '';
    const secret = typeof env.NOFRIES_M365_CLIENT_SECRET === 'string' ? env.NOFRIES_M365_CLIENT_SECRET : '';
    const configured = UUID.test(clientId) && secret.length >= 16 && typeof fetchImpl === 'function';

    function status() { return { provider: 'microsoft_graph', configured, readOnly: true, permission: PERMISSION }; }

    async function send(url, init) {
        let response;
        try { response = await fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) }); }
        catch (error) { fail(error && error.name === 'TimeoutError' ? 'graph_timeout' : 'graph_unreachable'); }
        const text = await response.text();
        if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) fail('graph_response_too_large');
        let body = null;
        try { body = text ? JSON.parse(text) : null; } catch (_) { body = null; }
        return { status: response.status, body };
    }

    function claims(token) {
        try { return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')); } catch (_) { return null; }
    }

    // The token comes straight from Microsoft's login endpoint over TLS. Its claims are
    // checked to catch a wrong directory or a missing grant, not to authenticate it.
    async function accessToken(directoryId) {
        const body = new URLSearchParams({ client_id: clientId, client_secret: secret, grant_type: 'client_credentials',
            scope: GRAPH + '/.default' });
        const result = await send(`${LOGIN}/${directoryId}/oauth2/v2.0/token`, { method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: body.toString() });
        if (result.status === 400 || result.status === 401) {
            const codes = Array.isArray(result.body?.error_codes) ? result.body.error_codes : [];
            // AADSTS7000229 / 65001 / 700016: the app is not consented or not present in that directory.
            fail(codes.some(code => [65001, 700016, 7000229].includes(code)) ? 'graph_not_consented' : 'graph_auth_failed');
        }
        const token = result.body?.access_token;
        if (result.status !== 200 || typeof token !== 'string' || token.length > 16384) fail('graph_auth_failed');
        const payload = claims(token);
        if (!payload || payload.tid !== directoryId || payload.appid !== clientId && payload.azp !== clientId) fail('graph_auth_failed');
        if (!Array.isArray(payload.roles) || !payload.roles.includes(PERMISSION)) fail('graph_not_consented');
        return token;
    }

    // Counts member accounts only. Guests belong to other organisations.
    async function readMfaRegistration(directoryId) {
        if (!configured) fail('graph_not_configured');
        const tenant = directory(directoryId);
        const token = await accessToken(tenant);
        const seen = new Set();
        const counts = { usersTotal: 0, mfaRegistered: 0, mfaCapable: 0 };
        let next = GRAPH + REPORT, pages = 0;
        while (next) {
            if (pages >= maxPages) fail('graph_directory_too_large');
            const url = new URL(next);
            if (url.origin !== GRAPH || url.pathname !== REPORT) fail('graph_pagination_invalid');
            if (seen.has('page:' + url.href)) fail('graph_pagination_invalid');
            seen.add('page:' + url.href);
            const result = await send(url.href, { method: 'GET', headers: { Accept: 'application/json', Authorization: 'Bearer ' + token } });
            if (result.status === 403) {
                const message = String(result.body?.error?.message || '');
                fail(/premium|license|licence|sku/i.test(message) ? 'graph_licence_required' : 'graph_not_consented');
            }
            if (result.status === 429) fail('graph_rate_limited');
            if (result.status !== 200 || !Array.isArray(result.body?.value)) fail('graph_response_invalid');
            for (const row of result.body.value) {
                if (!row || typeof row.id !== 'string' || !row.id || seen.has(row.id) || typeof row.isMfaRegistered !== 'boolean' ||
                    typeof row.isMfaCapable !== 'boolean') fail('graph_response_invalid');
                seen.add(row.id);
                if (row.userType !== 'member') continue;
                counts.usersTotal += 1;
                if (row.isMfaRegistered) counts.mfaRegistered += 1;
                if (row.isMfaCapable) counts.mfaCapable += 1;
                if (counts.usersTotal > maxUsers) fail('graph_directory_too_large');
            }
            pages += 1;
            const link = result.body['@odata.nextLink'];
            if (link !== undefined && typeof link !== 'string') fail('graph_response_invalid');
            next = link || null;
        }
        return { directoryId: tenant, readAt: now().toISOString(), ...counts };
    }

    return Object.freeze({ status, readMfaRegistration });
}

module.exports = { createGraphMfaClient, GraphMfaError, PERMISSION, REPORT };
