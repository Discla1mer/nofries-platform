'use strict';

// Public read-only security summary (#778): GET /api/share/<token>. The Static
// Web App forwards only /api/* to this host, so that is the public link; the
// /share/<token> alias serves direct-host requests. Anyone holding
// the link may read the frozen summary an organisation admin chose to share.
// The token is never stored; its SHA-256 digest is set as the only RLS context
// (nofries.share_token_sha256), so the 0037 token policies admit at most the
// one live, unexpired row with that digest. Reading and counting the view are
// one UPDATE ... RETURNING in one transaction. Unknown, revoked and expired
// links all get the same plain 404. Failed lookups have their own small
// per-client limiter so guessing is slow; tokens are 256-bit, so it is also
// hopeless.
const { apiSecurityHeaders } = require('../securityHeaders');
const { telemetryKey } = require('../funnelCounts');
const { reviewRequests } = require('../protectedAssets/dashboardRegistry');

const PATH = /^\/(?:api\/)?share\/([A-Za-z0-9_-]{43})$/;
// Match named preview clients only. A user agent can never grant access to a summary.
const LINK_PREVIEW = /^WhatsApp\/|(?:^|[\s(;])(?:Slackbot-LinkExpanding|Discordbot|TelegramBot|Twitterbot|LinkedInBot|facebookexternalhit|SkypeUriPreview|MicrosoftPreview)(?=[/\s;)]|$)/i;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const FAILED_MAX = 20;
const CLIENT_MAX = 120;
const MAX_BUCKETS = 2000;
const MAX_IN_FLIGHT = 4;
const VIEW_SQL = `UPDATE nofries.dashboard_share_links
    SET view_count = view_count + 1, last_viewed_at = date_trunc('milliseconds', clock_timestamp())
    WHERE token_sha256 = $1 RETURNING summary, expires_at, created_at`;

function createLimiter(max) {
    const buckets = new Map();
    return {
        allow(key, nowMs = Date.now()) {
            let bucket = buckets.get(key);
            if (!bucket || nowMs - bucket.start >= RATE_WINDOW_MS) {
                buckets.delete(key);
                if (buckets.size >= MAX_BUCKETS) {
                    for (const [oldKey, old] of buckets) if (nowMs - old.start >= RATE_WINDOW_MS) buckets.delete(oldKey);
                    if (buckets.size >= MAX_BUCKETS) buckets.delete(buckets.keys().next().value);
                }
                bucket = { start: nowMs, count: 0 };
                buckets.set(key, bucket);
            }
            return bucket.count < max;
        },
        spend(key, nowMs = Date.now()) {
            this.allow(key, nowMs);
            const bucket = buckets.get(key); if (bucket) bucket.count += 1;
        },
        clear() { buckets.clear(); }
    };
}
const failedLimiter = createLimiter(FAILED_MAX);
const clientLimiter = createLimiter(CLIENT_MAX);
let inFlight = 0;
function resetShareRateLimitForTests() { failedLimiter.clear(); clientLimiter.clear(); inFlight = 0; }

const { tokenDigest, normaliseRequests } = require('./shareLinksService');

function createShareViewReader({ pool }) {
    if (!pool || typeof pool.connect !== 'function') throw new Error('share_pool_invalid');
    return async function view(token) {
        const client = await pool.connect();
        let discard = false;
        try {
            await client.query('BEGIN');
            try {
                await client.query('SET LOCAL ROLE nofries_runtime');
                const digest = tokenDigest(token);
                await client.query("SELECT set_config('nofries.share_token_sha256', $1, true)", [digest]);
                const { rows } = await client.query(VIEW_SQL, [digest]);
                await client.query('COMMIT');
                if (rows.length > 1) throw new Error('share_rows_invalid');
                return rows[0] || null;
            } catch (error) {
                try { await client.query('ROLLBACK'); } catch (_) { discard = true; }
                throw error;
            }
        } finally { client.release(discard); }
    };
}

const escape = value => String(value).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const DATE = new Intl.DateTimeFormat('en-NZ', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Pacific/Auckland' });
const date = value => DATE.format(new Date(value));
const HEADERS = Object.freeze({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'Referrer-Policy': 'no-referrer',
    // Site stylesheets and fonts only: no script, no inline style, no third party.
    'Content-Security-Policy': "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
});

function document(title, body) {
    return `<!DOCTYPE html>
<html lang="en-NZ">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow, noarchive">
<meta name="referrer" content="no-referrer">
<title>${escape(title)} | No Fries</title>
<link rel="stylesheet" href="/style.css">
<link rel="stylesheet" href="/board-paper.css">
</head>
<body>
<main id="main-content" class="shell">
${body}
</main>
</body>
</html>
`;
}

function notFound() {
    return { status: 404, isRaw: true, headers: apiSecurityHeaders({ ...HEADERS }),
        body: document('Link not available', `<section class="board-paper">
<h1>This link is not available</h1>
<p>It may have expired or been withdrawn by the organisation that shared it. Ask them for a new link.</p>
</section>`) };
}

// The stored summary was built server-side (shareLinksService); it is still
// escaped and shape-checked here so a bad row can only produce a 404.
function render(summary, expiresAt, createdAt) {
    const text = value => { if (typeof value !== 'string' || !value) throw new Error(); return escape(value); };
    if (summary?.schemaVersion === 2) {
        if (summary.kind !== 'ncsc-review' || Object.keys(summary).sort().join(',') !== 'kind,organisationName,requests,schemaVersion,submittedAt' ||
            typeof summary.submittedAt !== 'string' || new Date(summary.submittedAt).toISOString() !== summary.submittedAt ||
            !createdAt || !expiresAt) throw new Error();
        const requests = normaliseRequests(summary.requests);
        const rows = requests.map(({ topic, status }) =>
            `<dt>${text(reviewRequests.topics[topic])}</dt><dd>${text(reviewRequests.statuses[status])}</dd>`).join('\n');
        return document('NCSC review requests', `<article class="board-paper">
<header>
<p>Read-only review for</p>
<h1>${text(summary.organisationName)}</h1>
<p>NCSC Cyber Security Framework · Self-assessment submitted ${escape(date(summary.submittedAt))}</p>
</header>
<h2>Evidence requests</h2>
<p>The organisation reported these statuses on ${escape(date(createdAt))}. This list stays as it was on that date.</p>
<dl>
${rows}
</dl>
<footer>
<p>Ask the organisation directly for evidence or an update. This link gives no access to files or the dashboard.</p>
<p>No Fries has not verified these statuses or issued a certification.</p>
<p>Anyone with this link can read the list until ${escape(date(expiresAt))} unless the organisation revokes it sooner.</p>
<p><a href="/privacy.html#share-links">Privacy notice</a></p>
</footer>
</article>`);
    }
    if (!summary || summary.schemaVersion !== 1 || !Array.isArray(summary.functions) || !Array.isArray(summary.controlsInPlace)) throw new Error();
    const functions = summary.functions.map(item => `<dt>${text(item.title)}</dt><dd>${item.status === 'scored'
        ? `${text(item.lower)} to ${text(item.upper)}` : 'Not scored'}</dd>`).join('\n');
    const inPlace = summary.controlsInPlace.length
        ? `<ol>${summary.controlsInPlace.map(title => `<li>${text(title)}</li>`).join('')}</ol>`
        : '<p>None of the assessed controls was fully in place yet.</p>';
    const name = text(summary.organisationName);
    return document(`${summary.organisationName} security summary`, `<article class="board-paper">
<header>
<p>Security summary shared by</p>
<h1>${name}</h1>
<time datetime="${text(summary.submittedAt)}">Answers as at ${escape(date(summary.submittedAt))}</time>
</header>
<p>${text(summary.assessment)}, aligned to the ${text(summary.framework)}.</p>
<h2>Overall readiness</h2>
<p>${text(summary.overall.lower)} to ${text(summary.overall.upper)}. The range is narrower when fewer answers are “not sure”.</p>
<h2>NCSC functions</h2>
<dl>
${functions}
</dl>
<h2>Controls fully in place</h2>
${inPlace}
<p>${Number.isSafeInteger(summary.controlsAssessed) ? summary.controlsAssessed : 0} controls were assessed.</p>
<footer>
<p>Self-assessment by the organisation using No Fries; not a certification. No Fries has not verified the answers.</p>
<p>This link expires ${escape(date(expiresAt))}. To keep a copy, use your browser’s Print and choose Save as PDF.</p>
<p><a href="/privacy.html#share-links">Privacy notice</a></p>
</footer>
</article>`);
}

async function handleShareRequest(req, { view, clientKey, log = console }) {
    const match = PATH.exec(req.path || '');
    // HEAD never reads or counts a view.
    if (!view || !match || req.method !== 'GET') return notFound();
    const key = telemetryKey(clientKey);
    if (!clientLimiter.allow(key) || !failedLimiter.allow(key)) {
        return { status: 429, isRaw: true, headers: apiSecurityHeaders({ ...HEADERS, 'Retry-After': '600' }),
            body: document('Too many requests', '<section class="board-paper"><h1>Too many requests</h1><p>Try again in a few minutes.</p></section>') };
    }
    clientLimiter.spend(key);
    // Reading a summary records an open. Don't fetch it for known link previews.
    const agent = req.headers?.['user-agent'];
    if (typeof agent === 'string' && LINK_PREVIEW.test(agent)) return notFound();
    if (inFlight >= MAX_IN_FLIGHT) {
        return { status: 503, isRaw: true, headers: apiSecurityHeaders({ ...HEADERS, 'Retry-After': '5' }),
            body: document('Busy', '<section class="board-paper"><h1>Please try again</h1><p>This page is busy. Try again in a moment.</p></section>') };
    }
    inFlight += 1;
    let row;
    try { row = await view(match[1]); }
    catch (_) {
        try { log.warn('Share view failed'); } catch (__) { /* logging cannot change the answer */ }
        return { status: 503, isRaw: true, headers: apiSecurityHeaders({ ...HEADERS, 'Retry-After': '5' }),
            body: document('Unavailable', '<section class="board-paper"><h1>Please try again</h1><p>This page is unavailable just now.</p></section>') };
    } finally { inFlight -= 1; }
    if (!row) { failedLimiter.spend(key); return notFound(); }
    try {
        return { status: 200, isRaw: true, headers: apiSecurityHeaders({ ...HEADERS }), body: render(row.summary, row.expires_at, row.created_at) };
    } catch (_) { return notFound(); }
}

module.exports = { PATH, VIEW_SQL, createShareViewReader, handleShareRequest, render, resetShareRateLimitForTests, tokenDigest };
