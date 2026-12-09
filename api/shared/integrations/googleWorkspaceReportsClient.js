'use strict';

// #1438: read-only Google Workspace 2-Step Verification counts for one customer domain.
// A company's Google admin signs in to No Fries' OAuth web client and grants one read-only
// scope. The code is redeemed server-side, the Admin SDK Reports API customer usage report
// is read once, and the token is revoked straight away: no Google token is stored.
// Only whole-domain counts leave this module: no names, addresses or customer ids.

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const REVOKE = 'https://oauth2.googleapis.com/revoke';
const REPORTS = 'https://admin.googleapis.com/admin/reports/v1/usage/dates/';
const SCOPE = 'https://www.googleapis.com/auth/admin.reports.usage.readonly';
const REDIRECT_PATH = '/api/dashboard/evidence/google-workspace/consent';
const PARAMETERS = Object.freeze({ usersTotal: 'accounts:num_users', enrolled: 'accounts:num_users_2sv_enrolled',
    enforced: 'accounts:num_users_2sv_enforced', protected: 'accounts:num_users_2sv_protected' });
const CLIENT_ID = /^[0-9]{6,30}-[a-z0-9]{8,64}\.apps\.googleusercontent\.com$/;
const CODE = /^[A-Za-z0-9/._-]{16,2048}$/;
const MAX_BYTES = 256 * 1024;
// Report data lags by up to a few days; older than this is not a current reading.
const LOOKBACK_DAYS = 7;

class GoogleReportsError extends Error {
    constructor(code) {
        super(code);
        this.name = 'GoogleReportsError';
        this.code = code;
    }
}
const fail = code => { throw new GoogleReportsError(code); };

function createGoogleReportsClient(options = {}) {
    const env = options.env || process.env;
    const fetchImpl = options.fetch || globalThis.fetch;
    const now = options.now || (() => new Date());
    const timeoutMs = Number.isSafeInteger(options.timeoutMs) ? options.timeoutMs : 10000;
    const maxUsers = Number.isSafeInteger(options.maxUsers) ? options.maxUsers : 10000;
    const clientId = typeof env.NOFRIES_GOOGLE_CLIENT_ID === 'string' ? env.NOFRIES_GOOGLE_CLIENT_ID.trim() : '';
    const secret = typeof env.NOFRIES_GOOGLE_CLIENT_SECRET === 'string' ? env.NOFRIES_GOOGLE_CLIENT_SECRET : '';
    let redirectUri = '';
    try {
        const base = new URL(env.NOFRIES_PUBLIC_URL || '');
        if (base.protocol === 'https:' && !base.username && !base.password) redirectUri = base.origin + REDIRECT_PATH;
    } catch (_) { redirectUri = ''; }
    const configured = CLIENT_ID.test(clientId) && secret.length >= 16 && typeof fetchImpl === 'function' && redirectUri !== '';

    function status() { return { provider: 'google_workspace', configured, readOnly: true, scope: SCOPE }; }

    // Stops reading once the cap is passed, so an oversized reply is never held in memory whole.
    async function readCapped(response) {
        const reader = response.body && typeof response.body.getReader === 'function' ? response.body.getReader() : null;
        const chunks = [];
        let size = 0;
        try {
            if (!reader) chunks.push(Buffer.from(await response.text(), 'utf8'));
            else {
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    size += value.byteLength;
                    if (size > MAX_BYTES) {
                        await reader.cancel().catch(() => {});
                        break;
                    }
                    chunks.push(Buffer.from(value));
                }
            }
        } catch (error) { fail(error && error.name === 'TimeoutError' ? 'google_timeout' : 'google_unreachable'); }
        const bytes = Buffer.concat(chunks);
        if (size > MAX_BYTES || bytes.length > MAX_BYTES) fail('google_response_too_large');
        return bytes.toString('utf8');
    }
    async function send(url, init) {
        let response;
        try { response = await fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) }); }
        catch (error) { fail(error && error.name === 'TimeoutError' ? 'google_timeout' : 'google_unreachable'); }
        const text = await readCapped(response);
        let body = null;
        try { body = text ? JSON.parse(text) : null; } catch (_) { body = null; }
        return { status: response.status, body };
    }
    const form = values => ({ method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams(values).toString() });

    // Online access only: no refresh token is requested, and every reading needs a new sign-in.
    function consentUrl(state) {
        if (!configured) fail('google_not_configured');
        const url = new URL(AUTH);
        url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: SCOPE,
            access_type: 'online', prompt: 'consent', include_granted_scopes: 'false', state }).toString();
        return url.href;
    }

    async function redeem(code) {
        if (typeof code !== 'string' || !CODE.test(code)) fail('google_signin_invalid');
        const result = await send(TOKEN, form({ client_id: clientId, client_secret: secret, code, redirect_uri: redirectUri,
            grant_type: 'authorization_code' }));
        // A refused code is the person's to retry. A 401 means No Fries' own client is wrong: a temporary failure.
        if (result.status === 400) fail('google_signin_invalid');
        const token = result.body?.access_token, granted = result.body?.scope;
        if (result.status !== 200 || typeof token !== 'string' || !token || token.length > 4096 || /\s/.test(token)) fail('google_auth_failed');
        // Google lets the person untick a scope on the consent screen.
        if (typeof granted !== 'string' || !granted.split(' ').includes(SCOPE)) {
            await revoke(token);
            fail('google_not_consented');
        }
        return token;
    }
    async function revoke(token) {
        try { await send(REVOKE, form({ token })); } catch (_) { /* The token expires within the hour anyway. */ }
    }

    function count(report, name) {
        const row = report.parameters.find(item => item && item.name === name);
        const value = row && row.intValue;
        if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,9})$/.test(value)) fail('google_response_invalid');
        return Number(value);
    }
    // Walks back from yesterday to the newest day with complete data.
    async function readDomain(token) {
        const today = Date.parse(now().toISOString().slice(0, 10) + 'T00:00:00Z');
        for (let back = 1; back <= LOOKBACK_DAYS; back += 1) {
            const date = new Date(today - back * 86400000).toISOString().slice(0, 10);
            const url = new URL(REPORTS + date);
            url.searchParams.set('parameters', Object.values(PARAMETERS).join(','));
            const result = await send(url.href, { method: 'GET', headers: { Accept: 'application/json', Authorization: 'Bearer ' + token } });
            if (result.status === 401 || result.status === 403) fail('google_admin_required');
            if (result.status === 429) fail('google_rate_limited');
            // Google may refuse a day it has not published yet with a 400 instead of a warning.
            if (result.status === 400 && /not yet available|later than/i.test(String(result.body?.error?.message || ''))) continue;
            if (result.status !== 200 || !result.body || typeof result.body !== 'object') fail('google_response_invalid');
            const reports = result.body.usageReports, warnings = result.body.warnings;
            if (warnings !== undefined && !Array.isArray(warnings) || reports !== undefined && !Array.isArray(reports)) fail('google_response_invalid');
            if (!reports || !reports.length || warnings && warnings.length) continue;
            if (reports.length !== 1 || reports[0]?.entity?.type !== 'CUSTOMER' || !Array.isArray(reports[0].parameters) ||
                reports[0].date !== date) fail('google_response_invalid');
            const values = Object.fromEntries(Object.entries(PARAMETERS).map(([key, name]) => [key, count(reports[0], name)]));
            if (values.usersTotal > maxUsers) fail('google_domain_too_large');
            if (['enrolled', 'enforced', 'protected'].some(key => values[key] > values.usersTotal)) fail('google_response_invalid');
            return { reportDate: date, usersTotal: values.usersTotal, mfaRegistered: values.enrolled, mfaCapable: values.protected,
                mfaEnforced: values.enforced };
        }
        return fail('google_report_not_ready');
    }

    // One sign-in, one reading. The token is revoked whether or not the read succeeds.
    async function readTwoStep(code) {
        if (!configured) fail('google_not_configured');
        const token = await redeem(code);
        try {
            const counts = await readDomain(token);
            return { readAt: now().toISOString(), ...counts };
        } finally { await revoke(token); }
    }

    return Object.freeze({ status, consentUrl, readTwoStep });
}

module.exports = { createGoogleReportsClient, GoogleReportsError, SCOPE, REDIRECT_PATH, PARAMETERS };
