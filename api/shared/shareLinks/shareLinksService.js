'use strict';

// Shareable security summary (#778). An organisation admin creates a read-only
// link to a frozen summary of the organisation's latest submitted NCSC-aligned
// assessment; members list links; admins revoke them. Runs only inside the
// dashboard's locked, generation-bound tenant transaction
// (dashboardRequestDatabase), which has already checked the signed-in member:
// any member may list; create and revoke need organisation.manage (admins).
// The 0037 row-level policies admit only the selected organisation, stamp
// created_by with the signed-in subject and allow a revoke only once.
//
// The token is 32 random bytes in base64url. Only its SHA-256 digest is stored;
// the token itself is returned once, to the admin who created it. The summary is
// built here from stored, server-computed results, never from the browser, and
// holds no answers or notes. It lists the controls fully in place, so a reader
// who knows the public framework can infer which are not; the share UI says so.
const crypto = require('node:crypto');
const { requireTenantRequestContext } = require('../appLifecycle/tenantRequestContext');
const { readableNcscProfileContext } = require('../assessmentEngine/ncscProfileSet');
const { reviewRequests } = require('../protectedAssets/dashboardRegistry');

const EXPIRY_DAYS = Object.freeze([30, 90, 180, 365]);
const DEFAULT_EXPIRY_DAYS = 90;
const MAX_LIVE_LINKS = 20;
const MAX_LISTED = 50;
const MAX_SUMMARY_BYTES = 16384;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const DISPLAY = /^\d{1,3}\.\d%$/;

class ShareLinkError extends Error {
    constructor(code = 'share_links_unavailable', statusCode = 503) {
        super(code); this.code = code; this.statusCode = statusCode;
    }
}
const fail = (code, status) => { throw new ShareLinkError(code, status); };

const tokenDigest = token => crypto.createHash('sha256').update(token, 'utf8').digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');

// Reviews are a separate, explicit command. Never accept notes, recipients,
// identifiers, links, or any of the assessment fields from the browser.
function normaliseRequests(items) {
    const { topics, statuses } = reviewRequests;
    if (!Array.isArray(items) || !items.length || items.length > Object.keys(topics).length) fail('share_link_invalid', 400);
    const seen = new Set(), requests = [];
    for (const item of items) {
        if (!item || Object.getPrototypeOf(item) !== Object.prototype || Object.keys(item).sort().join(',') !== 'status,topic' ||
            typeof item.topic !== 'string' || !Object.hasOwn(topics, item.topic) || seen.has(item.topic) ||
            typeof item.status !== 'string' || !Object.hasOwn(statuses, item.status)) fail('share_link_invalid', 400);
        seen.add(item.topic);
        requests.push(Object.freeze({ topic: item.topic, status: item.status }));
    }
    return Object.freeze(requests);
}

// The preview is a precondition only. The server always builds the public content.
function normaliseShareLinkCommand(input) {
    try {
        if (!input || typeof input !== 'object' || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype) throw new Error();
        const keys = Object.keys(input).sort().join(',');
        if (input.action === 'createReview' && keys === 'action,expiresInDays,requests') {
            if (!EXPIRY_DAYS.includes(input.expiresInDays)) throw new Error();
            return Object.freeze({ action: 'createReview', expiresInDays: input.expiresInDays, requests: normaliseRequests(input.requests) });
        }
        if (input.action === 'create' && keys === 'action,expiresInDays,expiryDate,previewSha256') {
            if (!EXPIRY_DAYS.includes(input.expiresInDays) ||
                typeof input.previewSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(input.previewSha256) ||
                typeof input.expiryDate !== 'string' || !/^\d{1,2} [A-Za-z]{3,9} \d{4}$/.test(input.expiryDate)) throw new Error();
            return Object.freeze({ action: 'create', expiresInDays: input.expiresInDays,
                previewSha256: input.previewSha256, expiryDate: input.expiryDate });
        }
        if (input.action === 'revoke' && keys === 'action,shareId') {
            if (typeof input.shareId !== 'string' || !UUID.test(input.shareId)) throw new Error();
            return Object.freeze({ action: 'revoke', shareId: input.shareId });
        }
        throw new Error();
    } catch (_) { return fail('share_link_invalid', 400); }
}

const iso = value => (value instanceof Date ? value : new Date(value)).toISOString();
const display = value => {
    if (typeof value !== 'string' || !DISPLAY.test(value)) fail();
    return value;
};

// The frozen, public summary. Everything comes from the stored submission and
// the pinned profile it names; nothing the customer typed is copied except the
// organisation's display name.
function buildShareSummary({ organisationName, envelope }) {
    const state = envelope && envelope.state, submission = envelope && envelope.submission;
    if (!state || !state.submission || !submission || !submission.evaluation) fail('share_link_no_results', 409);
    const context = readableNcscProfileContext(state.profileRef);
    if (!context) fail('share_link_no_results', 409);
    const profile = context.profile, evaluation = submission.evaluation;
    if (evaluation.status !== 'scored' || !evaluation.attainment || evaluation.attainment.status !== 'scored') fail('share_link_no_results', 409);
    const name = typeof organisationName === 'string' ? organisationName.trim().slice(0, 120) : '';
    if (!name) fail();
    const controlTitle = new Map(profile.controls.map(control => [control.id, control.title]));
    const functions = profile.domains.slice().sort((a, b) => a.order - b.order).map(domain => {
        const found = (evaluation.domains || []).find(item => item.domainId === domain.id);
        if (!found || !found.attainment) return { id: domain.id, title: domain.title, status: 'not_scored' };
        if (found.attainment.status !== 'scored') return { id: domain.id, title: domain.title, status: 'not_scored' };
        return { id: domain.id, title: domain.title, status: 'scored',
            lower: display(found.attainment.lowerDisplay), upper: display(found.attainment.upperDisplay) };
    });
    const controls = Array.isArray(evaluation.controls) ? evaluation.controls : [];
    const inPlace = controls.filter(control => control.attainment && control.attainment.status === 'scored' &&
        control.attainment.lowerPercentTenths === 1000 && controlTitle.has(control.controlId))
        .map(control => controlTitle.get(control.controlId));
    const summary = {
        schemaVersion: 1,
        organisationName: name,
        assessment: String(profile.profile.title),
        framework: String(profile.framework.title),
        submittedAt: iso(state.submission.submittedAt),
        overall: { lower: display(evaluation.attainment.lowerDisplay), upper: display(evaluation.attainment.upperDisplay) },
        functions,
        controlsInPlace: inPlace,
        controlsAssessed: controls.length
    };
    if (Buffer.byteLength(JSON.stringify(summary), 'utf8') > MAX_SUMMARY_BYTES) fail();
    return Object.freeze(summary);
}

const LIST_SQL = `SELECT share_id, created_by, created_at, expires_at, revoked_at, view_count, last_viewed_at,
        summary->>'kind' = 'ncsc-review' AS review,
        expires_at <= clock_timestamp() AS expired
    FROM nofries.dashboard_share_links WHERE tenant_id=$1 AND organisation_id=$2
    ORDER BY (revoked_at IS NULL AND expires_at > clock_timestamp()) DESC, created_at DESC, share_id LIMIT ${MAX_LISTED}`;
// Live links (at most MAX_LIVE_LINKS) sort first, so none drops out of the bounded list.
const LIVE_SQL = `SELECT count(*)::int AS live FROM nofries.dashboard_share_links
    WHERE tenant_id=$1 AND organisation_id=$2 AND revoked_at IS NULL AND expires_at > clock_timestamp()`;
// #922: the name as corrected in Settings (0062), else the sign-up name.
const ORGANISATION_SQL = `SELECT COALESCE(p.display_name, o.payload->>'displayName') AS name FROM nofries.dashboard_organisations o
    LEFT JOIN nofries.dashboard_organisation_profiles p ON p.tenant_id=o.tenant_id AND p.organisation_id=o.organisation_id
    WHERE o.tenant_id=$1 AND o.organisation_id=$2`;
// The latest submitted (or reviewed) NCSC assessment: archived ones are left out.
const LATEST_SQL = `SELECT r.payload FROM nofries.dashboard_ncsc_assessments h
    JOIN nofries.dashboard_ncsc_assessment_revisions r ON r.tenant_id=h.tenant_id AND r.organisation_id=h.organisation_id
        AND r.assessment_id=h.assessment_id AND r.revision=h.revision AND r.payload_sha256=h.payload_sha256
    WHERE h.tenant_id=$1 AND h.organisation_id=$2 AND r.payload#>>'{state,status}' IN ('submitted','reviewed')
        AND r.payload#>'{state,submission}' IS NOT NULL AND jsonb_typeof(r.payload#>'{state,submission}') = 'object'
    ORDER BY (r.payload#>>'{state,submission,submittedAt}') COLLATE "C" DESC, h.assessment_id COLLATE "C" DESC LIMIT 1`;
const INSERT_SQL = `WITH t AS (SELECT date_trunc('milliseconds', clock_timestamp()) AS at)
    INSERT INTO nofries.dashboard_share_links
        (share_id, tenant_id, organisation_id, token_sha256, summary, created_by, created_at, expires_at)
    SELECT $1, $2, $3, $4, $5::jsonb, $6, t.at, t.at + make_interval(days => $7) FROM t`;
const REVOKE_SQL = `UPDATE nofries.dashboard_share_links SET revoked_at = date_trunc('milliseconds', clock_timestamp())
    WHERE tenant_id=$1 AND organisation_id=$2 AND share_id=$3 AND revoked_at IS NULL`;

function linkFromRow(row, subjectKey) {
    if (!row || typeof row.share_id !== 'string' || !UUID.test(row.share_id) || !Number.isSafeInteger(row.view_count) || row.view_count < 0) fail();
    const status = row.revoked_at ? 'revoked' : row.expired ? 'expired' : 'live';
    return Object.freeze({ shareId: row.share_id, status, createdAt: iso(row.created_at), expiresAt: iso(row.expires_at),
        revokedAt: row.revoked_at ? iso(row.revoked_at) : null, viewCount: row.view_count,
        lastViewedAt: row.last_viewed_at ? iso(row.last_viewed_at) : null, createdByYou: row.created_by === subjectKey,
        ...(row.review === true ? { review: true } : {}) });
}

async function listLinks(tx, scope, subjectKey) {
    const { rows } = await tx.query(LIST_SQL, [scope.tenantId, scope.organisationId]);
    return Object.freeze(rows.map(row => linkFromRow(row, subjectKey)));
}

async function hasResults(tx, scope) {
    const { rows } = await tx.query(LATEST_SQL, [scope.tenantId, scope.organisationId]);
    if (rows.length > 1) fail();
    return rows[0] ? rows[0].payload : null;
}

// input undefined: list. Otherwise a normalised create or revoke.
async function shareLinks({ database, context: contextInput, newId = () => crypto.randomUUID(), audit }, input) {
    const context = requireTenantRequestContext(contextInput);
    const command = input === undefined ? null : normaliseShareLinkCommand(input);
    const scope = context.scope, subjectKey = context.identity.subjectKey;
    return database.withTenantTransaction(scope.tenantId, async tx => {
        if (!command) {
            const latest = await hasResults(tx, scope);
            return Object.freeze({ schemaVersion: 1, resultsAvailable: latest !== null, expiryDays: EXPIRY_DAYS,
                defaultExpiryDays: DEFAULT_EXPIRY_DAYS, links: await listLinks(tx, scope, subjectKey) });
        }
        if (command.action === 'revoke') {
            const result = await tx.query(REVOKE_SQL, [scope.tenantId, scope.organisationId, command.shareId]);
            if (result.rowCount !== 1) fail('share_link_not_found', 404);
            await audit.writeEvent(audit.createEvent(context, { action: 'organisation.manage', module: 'overview', result: 'succeeded' }));
            return Object.freeze({ revoked: command.shareId, links: await listLinks(tx, scope, subjectKey) });
        }
        const live = (await tx.query(LIVE_SQL, [scope.tenantId, scope.organisationId])).rows[0];
        if (!live || !Number.isSafeInteger(live.live)) fail();
        if (live.live >= MAX_LIVE_LINKS) fail('share_link_limit', 409);
        const payload = await hasResults(tx, scope);
        if (!payload) fail('share_link_no_results', 409);
        const organisation = (await tx.query(ORGANISATION_SQL, [scope.tenantId, scope.organisationId])).rows;
        if (organisation.length !== 1) fail();
        const result = buildShareSummary({ organisationName: organisation[0].name, envelope: payload });
        // Use the same pinned NCSC result checks. Store only the selected list
        // and its context for this kind of link, never a hidden score summary.
        const summary = command.action === 'createReview' ? {
            schemaVersion: 2, kind: 'ncsc-review', organisationName: result.organisationName,
            submittedAt: result.submittedAt, requests: command.requests
        } : result;
        // Hash and insert the same bytes, even if a submission changes during this transaction.
        const frozen = JSON.stringify(summary);
        if (command.action === 'create' && crypto.createHash('sha256').update(frozen).digest('hex') !== command.previewSha256) fail('share_link_changed', 409);
        const token = newToken(), shareId = newId();
        if (!TOKEN.test(token) || typeof shareId !== 'string' || !UUID.test(shareId)) fail();
        const inserted = await tx.query(INSERT_SQL, [shareId, scope.tenantId, scope.organisationId, tokenDigest(token),
            frozen, subjectKey, command.expiresInDays]);
        if (inserted.rowCount !== 1) fail();
        const links = await listLinks(tx, scope, subjectKey);
        const created = links.find(link => link.shareId === shareId);
        if (!created) fail();
        // A date rollover must roll back the insert before an audit success or URL is returned.
        const expiry = new Intl.DateTimeFormat('en-NZ', { dateStyle: 'long', timeZone: 'Pacific/Auckland' });
        if (command.action === 'create' && expiry.format(new Date(created.expiresAt)) !== command.expiryDate) fail('share_link_changed', 409);
        await audit.writeEvent(audit.createEvent(context, { action: 'organisation.manage', module: 'overview', result: 'succeeded' }));
        return Object.freeze({ created, token, links });
    });
}

module.exports = { DEFAULT_EXPIRY_DAYS, EXPIRY_DAYS, MAX_LIVE_LINKS, ShareLinkError, TOKEN, buildShareSummary,
    normaliseShareLinkCommand, normaliseRequests, shareLinks, tokenDigest, LIST_SQL, LATEST_SQL, INSERT_SQL, REVOKE_SQL };
