'use strict';

// Public share page (#778): rendering, the single 404, limits and headers.
// The real token-digest RLS read is covered in test/integration/shareLinksPostgres.js.
const { buildShareSummary } = require('../api/shared/shareLinks/shareLinksService');
const { ACCEPTED_NCSC_CONTEXT } = require('../api/shared/assessmentEngine/ncscProfileSet');
const { PATH, createShareViewReader, handleShareRequest, render, resetShareRateLimitForTests, tokenDigest, VIEW_SQL } =
    require('../api/shared/shareLinks/sharePage');

const TOKEN = 'A'.repeat(43);
const scored = (l, u) => ({ status: 'scored', lowerPercentTenths: l, upperPercentTenths: u, lowerDisplay: (l / 10).toFixed(1) + '%', upperDisplay: (u / 10).toFixed(1) + '%' });
const profile = ACCEPTED_NCSC_CONTEXT.profile;
const summary = buildShareSummary({ organisationName: 'Kauri <b>& Co</b>', envelope: {
    state: { profileRef: ACCEPTED_NCSC_CONTEXT.profileRef, submission: { submittedAt: '2026-11-30T09:00:00.000Z' } },
    submission: { evaluation: { status: 'scored', attainment: scored(261, 355),
        domains: profile.domains.map(d => ({ domainId: d.id, attainment: scored(500, 600) })),
        controls: [{ controlId: profile.controls[0].id, attainment: scored(1000, 1000) }] } } } });
const row = { summary, expires_at: new Date('2027-02-28T09:00:00.000Z') };
const req = (path = '/share/' + TOKEN, method = 'GET') => ({ path, method });
const silent = { warn() {} };
beforeEach(() => resetShareRateLimitForTests());

test('the path accepts only a 43-character base64url token', () => {
    expect(PATH.test('/share/' + TOKEN)).toBe(true);
    expect(PATH.test('/api/share/' + TOKEN)).toBe(true);
    expect(PATH.test('/api/x/share/' + TOKEN)).toBe(false);
    for (const bad of ['/share/' + 'A'.repeat(42), '/share/' + 'A'.repeat(44), '/share/' + 'A'.repeat(42) + '=', '/share/', '/share/' + TOKEN + '/x']) expect(PATH.test(bad)).toBe(false);
});

test('a live link renders the escaped summary with the self-assessment wording and private headers', async () => {
    const view = jest.fn(async () => row);
    const result = await handleShareRequest(req(), { view, clientKey: '203.0.113.5', log: silent });
    expect(view).toHaveBeenCalledWith(TOKEN);
    expect(result.status).toBe(200);
    expect(result.body).toContain('Kauri &#60;b&#62;&#38; Co&#60;/b&#62;');
    expect(result.body).not.toContain('<b>');
    expect(result.body).toContain('26.1% to 35.5%');
    expect(result.body).toContain('Guide and Govern');
    expect(result.body).toContain(profile.controls[0].title);
    expect(result.body).toContain('Self-assessment by the organisation using No Fries; not a certification.');
    // #875: a viewer can reach the privacy notice's section on these links.
    expect(result.body).toContain('<p><a href="/privacy.html#share-links">Privacy notice</a></p>');
    expect(result.body).not.toMatch(/certified|compliant|NCSC-approved|<script/i);
    expect(result.headers['Cache-Control']).toBe('no-store');
    expect(result.headers['X-Robots-Tag']).toMatch(/noindex/);
    expect(result.headers['Referrer-Policy']).toBe('no-referrer');
    expect(result.headers['Content-Security-Policy']).toMatch(/default-src 'none'.*style-src 'self'/);
    expect(result.headers['Content-Security-Policy']).not.toMatch(/script-src|unsafe-inline/);
});

test.each([
    'Slackbot-LinkExpanding 1.0', 'Mozilla/5.0 (compatible; Discordbot/2.0)', 'TelegramBot (like TwitterBot)',
    'Twitterbot/1.0', 'LinkedInBot/1.0', 'facebookexternalhit/1.1', 'SkypeUriPreview/0.5',
    'Mozilla/5.0 (compatible; MicrosoftPreview/2.0)', 'WhatsApp/2.24.1 A'
])('a preview from %s gets the unavailable page without reading or counting the summary', async agent => {
    const view = jest.fn(async () => row);
    const request = { ...req('/api/share/' + TOKEN), headers: { 'user-agent': agent } };
    const result = await handleShareRequest(request, { view, clientKey: 'preview' });
    expect(result.status).toBe(404);
    expect(result.body).toContain('This link is not available');
    expect(result.headers['Cache-Control']).toBe('no-store');
    expect(view).not.toHaveBeenCalled();
});

test('opening the shared link in a browser after a preview records one open', async () => {
    const view = jest.fn(async () => row);
    const get = agent => handleShareRequest({ ...req('/api/share/' + TOKEN), headers: { 'user-agent': agent } },
        { view, clientKey: 'fixture' });
    await get('Slackbot-LinkExpanding 1.0');
    expect((await get('Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 WhatsApp/2.24.1')).status).toBe(200);
    expect(view).toHaveBeenCalledTimes(1);
    expect(view).toHaveBeenCalledWith(TOKEN);
});

test('unknown, revoked or expired links, HEAD requests and bad rows all get the same 404', async () => {
    const missing = await handleShareRequest(req(), { view: async () => null, clientKey: 'a', log: silent });
    const head = await handleShareRequest(req(undefined, 'HEAD'), { view: async () => row, clientKey: 'b', log: silent });
    const bad = await handleShareRequest(req(), { view: async () => ({ summary: { schemaVersion: 2 }, expires_at: new Date() }), clientKey: 'c', log: silent });
    expect([missing.status, head.status, bad.status]).toEqual([404, 404, 404]);
    expect(head.body).toBe(missing.body); expect(bad.body).toBe(missing.body);
});

test('failed lookups are limited per client; a valid link from another client still works', async () => {
    const view = async token => (token === TOKEN ? row : null);
    const other = '/share/' + 'B'.repeat(43);
    for (let i = 0; i < 20; i++) expect((await handleShareRequest(req(other), { view, clientKey: '198.51.100.7', log: silent })).status).toBe(404);
    const limited = await handleShareRequest(req(), { view, clientKey: '198.51.100.7', log: silent });
    expect(limited.status).toBe(429); expect(limited.headers['Retry-After']).toBe('600');
    expect((await handleShareRequest(req(), { view, clientKey: '198.51.100.8', log: silent })).status).toBe(200);
});

test('a database failure is a 503 that logs no token', async () => {
    const warn = jest.fn();
    const result = await handleShareRequest(req(), { view: async () => { throw new Error('boom ' + TOKEN); }, clientKey: 'd', log: { warn } });
    expect(result.status).toBe(503);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(TOKEN);
});

test('the reader runs as nofries_runtime with only the token digest as context, in one transaction', async () => {
    const calls = [];
    const client = { query: jest.fn(async (sql, params) => { calls.push([sql, params]); return sql === VIEW_SQL ? { rows: [row] } : { rows: [] }; }), release: jest.fn() };
    const view = createShareViewReader({ pool: { connect: async () => client } });
    expect(await view(TOKEN)).toBe(row);
    expect(calls.map(c => c[0])).toEqual(['BEGIN', 'SET LOCAL ROLE nofries_runtime',
        "SELECT set_config('nofries.share_token_sha256', $1, true)", VIEW_SQL, 'COMMIT']);
    expect(calls[2][1]).toEqual([tokenDigest(TOKEN)]); expect(calls[3][1]).toEqual([tokenDigest(TOKEN)]);
    expect(JSON.stringify(calls)).not.toContain(TOKEN);
    expect(client.release).toHaveBeenCalledWith(false);
});

test('render shows "Not scored" for a function without a score', () => {
    const copy = { ...summary, functions: [{ id: 'x', title: 'Respond and Recover', status: 'not_scored' }] };
    expect(render(copy, new Date('2027-01-01T00:00:00.000Z'))).toContain('<dt>Respond and Recover</dt><dd>Not scored</dd>');
});

test('a read-only request list publishes only the chosen topics and statuses, with separate NZ dates', async () => {
    const review = { schemaVersion: 2, kind: 'ncsc-review', organisationName: 'Kauri & Co', submittedAt: summary.submittedAt,
        requests: [{ topic: 'patching', status: 'followUp' }, { topic: 'response', status: 'closed' }] };
    const open = value => handleShareRequest(req(), { clientKey: 'review', view: async () =>
        ({ ...row, created_at: new Date('2026-12-01T17:00:00.000Z'), summary: value }) });
    const shown = await open(review);
    expect(shown.status).toBe(200);
    expect(shown.headers['Cache-Control']).toBe('no-store');
    expect(shown.headers['X-Robots-Tag']).toMatch(/noindex/);
    expect(shown.body).toContain('Kauri &#38; Co');
    expect(shown.body).toContain('submitted 30 November 2026');
    expect(shown.body).toContain('reported these statuses on 2 December 2026');
    expect(shown.body).toContain('Recent patching report</dt><dd>Follow-up needed');
    expect(shown.body).toContain('Incident response exercise record</dt><dd>Closed');
    expect(shown.body).not.toMatch(/<script|<form|<button|restore|Overall readiness|Controls fully in place|api\/dashboard/);
    for (const change of [{ kind: 'other' }, { requests: [] }, { requests: [{ topic: 'other', status: 'closed' }] },
        { requests: [{ topic: 'response', status: 'private' }] }, { notes: 'private' }, { overall: summary.overall }]) {
        const bad = await open({ ...review, ...change });
        expect(bad.status).toBe(404); expect(bad.body).not.toContain('Kauri');
    }
});
