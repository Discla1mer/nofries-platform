'use strict';

// Share links service (#778) against a scripted transaction. Native SQL and the
// 0037 row-level policies are covered in test/integration/shareLinksPostgres.js.
jest.mock('../api/shared/appLifecycle/tenantRequestContext', () => ({ requireTenantRequestContext: value => value }));
const crypto = require('node:crypto');
const { ACCEPTED_NCSC_CONTEXT } = require('../api/shared/assessmentEngine/ncscProfileSet');
const { ShareLinkError, buildShareSummary, normaliseShareLinkCommand, shareLinks, tokenDigest,
    LIST_SQL, LATEST_SQL, INSERT_SQL, REVOKE_SQL } = require('../api/shared/shareLinks/shareLinksService');

const SUBJECT = '11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222';
const OTHER = '44444444-4444-4444-8444-444444444444:55555555-5555-4555-8555-555555555555';
const SHARE_ID = '66666666-6666-4666-8666-666666666666';
const context = () => ({ requestId: '33333333-3333-4333-8333-333333333333', resolvedAt: '2026-11-30T08:00:00.000Z',
    scope: { tenantId: 'tenant-a', organisationId: 'org-a' }, identity: { authenticated: true, subjectKey: SUBJECT } });
const scored = (lowerTenths, upperTenths) => ({ status: 'scored', lowerPercentTenths: lowerTenths, upperPercentTenths: upperTenths,
    lowerDisplay: (lowerTenths / 10).toFixed(1) + '%', upperDisplay: (upperTenths / 10).toFixed(1) + '%' });
const profile = ACCEPTED_NCSC_CONTEXT.profile;
function envelope() {
    const [first, second] = profile.controls;
    return {
        state: { status: 'submitted', profileRef: ACCEPTED_NCSC_CONTEXT.profileRef,
            submission: { revision: 2, submittedAt: '2026-11-30T09:00:00.000Z', responseSetSha256: 'a'.repeat(64) },
            responses: [{ itemId: 'secret-answer', optionId: 'no' }] },
        submission: { evaluation: { status: 'scored', attainment: scored(261, 355),
            domains: profile.domains.map((domain, index) => ({ domainId: domain.id, attainment: index === 4 ? { status: 'not_scored' } : scored(167, 500) })),
            controls: [{ controlId: first.id, attainment: scored(1000, 1000) }, { controlId: second.id, attainment: scored(500, 1000) }],
            atoms: [{ itemId: 'secret-answer', response: 'no' }] } }
    };
}

function harness({ latest = envelope(), live = 0, organisation = 'Synthetic Ltd' } = {}) {
    const links = [], calls = [], events = [];
    const tx = {
        async query(sql, params) {
            calls.push({ sql, params });
            if (sql === LATEST_SQL) return { rows: latest ? [{ payload: latest }] : [] };
            if (sql === LIST_SQL) return { rows: links.map(link => ({ ...link, review: link.summary.kind === 'ncsc-review' })) };
            if (/count\(\*\)::int AS live/.test(sql)) return { rows: [{ live }] };
            if (/displayName/.test(sql)) return { rows: organisation === null ? [] : [{ name: organisation }] };
            if (sql === INSERT_SQL) {
                links.unshift({ share_id: params[0], created_by: params[5], created_at: new Date('2026-11-30T09:10:00.000Z'),
                    expires_at: new Date(Date.parse('2026-11-30T09:10:00.000Z') + params[6] * 86400000), revoked_at: null,
                    view_count: 0, last_viewed_at: null, expired: false, token_sha256: params[3], summary: JSON.parse(params[4]) });
                return { rowCount: 1 };
            }
            if (sql === REVOKE_SQL) {
                const found = links.find(link => link.share_id === params[2] && !link.revoked_at);
                if (!found) return { rowCount: 0 };
                found.revoked_at = new Date('2026-11-30T09:20:00.000Z'); return { rowCount: 1 };
            }
            throw new Error('unexpected SQL');
        }
    };
    const database = { withTenantTransaction: jest.fn(async (tenantId, work) => {
        expect(tenantId).toBe('tenant-a');
        const before = structuredClone(links);
        try { return await work(tx); }
        catch (error) { links.splice(0, links.length, ...before); throw error; }
    }) };
    const audit = { createEvent: jest.fn((ctx, action) => ({ action })), writeEvent: jest.fn(async event => { events.push(event); }) };
    const run = input => shareLinks({ database, context: context(), newId: () => SHARE_ID, audit }, input);
    return { run, calls, events, links };
}

function command(expiresInDays = 90) {
    const preview = buildShareSummary({ organisationName: 'Synthetic Ltd', envelope: envelope() });
    return { action: 'create', expiresInDays, expiryDate: expiresInDays === 90 ? '28 February 2027' : '30 December 2026',
        previewSha256: crypto.createHash('sha256').update(JSON.stringify(preview)).digest('hex') };
}

test.each(['submission', 'name', 'range'])('a changed %s after confirmation cannot publish a different summary', async change => {
    const latest = envelope();
    const h = harness({ latest, organisation: change === 'name' ? 'New name' : 'Synthetic Ltd' });
    const reviewed = command();
    if (change === 'submission') latest.state.submission.submittedAt = '2026-12-01T01:00:00.000Z';
    if (change === 'range') latest.submission.evaluation.attainment = scored(0, 750);
    await expect(h.run(reviewed)).rejects.toMatchObject({ code: 'share_link_changed', statusCode: 409 });
    expect(h.calls.some(call => call.sql === INSERT_SQL)).toBe(false);
    expect(h.links).toEqual([]); expect(h.events).toEqual([]);
});

test('an NZ expiry rollover aborts the transaction before audit or publication', async () => {
    const h = harness();
    await expect(h.run({ ...command(), expiryDate: '27 February 2027' })).rejects.toMatchObject({ code: 'share_link_changed', statusCode: 409 });
    expect(h.links).toEqual([]); expect(h.events).toEqual([]);
});

test('commands accept only create with a listed expiry or revoke with a share id', () => {
    expect(normaliseShareLinkCommand(command())).toEqual(command());
    expect(normaliseShareLinkCommand({ action: 'revoke', shareId: SHARE_ID })).toEqual({ action: 'revoke', shareId: SHARE_ID });
    for (const bad of [null, [], { action: 'create' }, { ...command(), expiresInDays: 400 }, { ...command(), expiresInDays: '90' },
        { action: 'create', expiresInDays: 90 }, { ...command(), previewSha256: 'abc' }, { ...command(), summary: {} }, { action: 'revoke', shareId: 'x' }, { action: 'delete', shareId: SHARE_ID }]) {
        expect(() => normaliseShareLinkCommand(bad)).toThrow(ShareLinkError);
    }
});

test('the summary holds results only: no answers, atoms or response digests', () => {
    const summary = buildShareSummary({ organisationName: '  Synthetic Ltd ', envelope: envelope() });
    expect(summary).toMatchObject({ schemaVersion: 1, organisationName: 'Synthetic Ltd', submittedAt: '2026-11-30T09:00:00.000Z',
        overall: { lower: '26.1%', upper: '35.5%' }, controlsInPlace: [profile.controls[0].title], controlsAssessed: 2 });
    expect(summary.functions.map(item => item.title)).toEqual(['Guide and Govern', 'Identify and Understand', 'Prevent and Protect', 'Detect and Contain', 'Respond and Recover']);
    expect(summary.functions[4]).toEqual({ id: profile.domains[4].id, title: 'Respond and Recover', status: 'not_scored' });
    const text = JSON.stringify(summary);
    for (const hidden of ['secret-answer', 'responseSetSha256', 'atoms', '"no"']) expect(text).not.toContain(hidden);
});

test('no submitted assessment, or an unscored one, cannot be shared', () => {
    expect(() => buildShareSummary({ organisationName: 'X', envelope: { state: { submission: null } } })).toThrow('share_link_no_results');
    const unscored = envelope(); unscored.submission.evaluation.attainment.status = 'not_scored';
    expect(() => buildShareSummary({ organisationName: 'X', envelope: unscored })).toThrow('share_link_no_results');
    const odd = envelope(); odd.submission.evaluation.attainment.lowerDisplay = '<b>1</b>';
    expect(() => buildShareSummary({ organisationName: 'X', envelope: odd })).toThrow(ShareLinkError);
});

test('a list shows whether results exist and every link without its token or summary', async () => {
    const h = harness();
    await h.run(command(30));
    const read = await h.run();
    expect(read).toMatchObject({ schemaVersion: 1, resultsAvailable: true, defaultExpiryDays: 90, expiryDays: [30, 90, 180, 365] });
    expect(read.links).toEqual([{ shareId: SHARE_ID, status: 'live', createdAt: '2026-11-30T09:10:00.000Z', expiresAt: '2026-12-30T09:10:00.000Z',
        revokedAt: null, viewCount: 0, lastViewedAt: null, createdByYou: true }]);
    expect(JSON.stringify(read)).not.toMatch(/token|summary/);
    expect((await harness({ latest: null }).run()).resultsAvailable).toBe(false);
});

test('create stores only the digest of a fresh 32-byte token, returns the token once and writes one audit event', async () => {
    const h = harness();
    const created = await h.run(command());
    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(created.token, 'base64url')).toHaveLength(32);
    const insert = h.calls.find(call => call.sql === INSERT_SQL);
    expect(crypto.createHash('sha256').update(insert.params[4]).digest('hex')).toBe(command().previewSha256);
    expect(insert.params[3]).toBe(crypto.createHash('sha256').update(created.token).digest('hex'));
    expect(insert.params[3]).toBe(tokenDigest(created.token));
    expect(insert.params).not.toContain(created.token);
    expect(insert.params[5]).toBe(SUBJECT); expect(insert.params[6]).toBe(90);
    expect(created.created).toMatchObject({ shareId: SHARE_ID, status: 'live' });
    expect(h.events).toEqual([{ action: { action: 'organisation.manage', module: 'overview', result: 'succeeded' } }]);
});

test('create is refused without results or at the live-link limit, and writes nothing', async () => {
    for (const [options, code] of [[{ latest: null }, 'share_link_no_results'], [{ live: 20 }, 'share_link_limit']]) {
        const h = harness(options);
        await expect(h.run(command())).rejects.toMatchObject({ code, statusCode: 409 });
        expect(h.calls.some(call => call.sql === INSERT_SQL)).toBe(false); expect(h.events).toEqual([]);
    }
});

test('revoke marks one live link once; an unknown or already revoked link is not found', async () => {
    const h = harness();
    await h.run(command());
    h.links[0].created_by = OTHER;
    const revoked = await h.run({ action: 'revoke', shareId: SHARE_ID });
    expect(revoked.links[0]).toMatchObject({ status: 'revoked', revokedAt: '2026-11-30T09:20:00.000Z', createdByYou: false });
    await expect(h.run({ action: 'revoke', shareId: SHARE_ID })).rejects.toMatchObject({ code: 'share_link_not_found', statusCode: 404 });
    expect(h.events).toHaveLength(2);
});

describe('NCSC review requests', () => {
    const request = { topic: 'restore', status: 'requested' };
    const command = { action: 'createReview', expiresInDays: 30, requests: [request, { topic: 'mfa', status: 'supplied' }] };
    test('only the selected requests and their organisation and check context enter the snapshot', async () => {
        const h = harness();
        const result = await h.run(command);
        expect(h.links[0].summary).toEqual({ schemaVersion: 2, kind: 'ncsc-review', organisationName: 'Synthetic Ltd',
            submittedAt: '2026-11-30T09:00:00.000Z', requests: command.requests });
        expect(result.created).toMatchObject({ review: true, expiresAt: '2026-12-30T09:10:00.000Z' });
        expect(h.calls.find(c => c.sql === INSERT_SQL).params.slice(1, 4)).toEqual(['tenant-a', 'org-a', tokenDigest(result.token)]);
        expect(h.events).toEqual([{ action: { action: 'organisation.manage', module: 'overview', result: 'succeeded' } }]);
        expect(JSON.stringify(await h.run())).not.toMatch(/restore|requested|supplied|token|Synthetic Ltd/);
    });
    test('the command cannot attach private data or select a different scope', async () => {
        const h = harness();
        for (const change of [{ organisationId: 'other' }, { framework: 'other' }, { action: 'create' }, { requests: [] },
            { requests: [request, request] }, { expiresInDays: 45 }, { requests: [{ ...request, note: 'private' }] },
            { requests: [{ ...request, topic: 'other' }] }, { requests: [{ ...request, status: 'unlisted' }] },
            { requests: [{ ...request, topic: ['restore'] }] }]) {
            await expect(h.run({ ...command, ...change })).rejects.toMatchObject({ code: 'share_link_invalid', statusCode: 400 });
        }
        expect(h.calls).toEqual([]);
    });
    test('requires a readable NCSC submission and uses the existing live link limit', async () => {
        const other = envelope(); other.state.profileRef = { profileId: 'other' };
        for (const options of [{ latest: null }, { latest: other }, { live: 20 }]) {
            const h = harness(options);
            await expect(h.run(command)).rejects.toMatchObject({ statusCode: 409 });
            expect(h.links).toEqual([]); expect(h.events).toEqual([]);
        }
    });
});
