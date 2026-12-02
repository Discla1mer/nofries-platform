'use strict';

// #784: daily counts per ad campaign label. Counted by label only; never by
// account, and a click identifier can never be stored.
const fs = require('node:fs');
const path = require('node:path');
const { BROWSER_FUNNEL_EVENTS, CAMPAIGN_EVENTS, CAMPAIGN_PATTERN, CAMPAIGN_UPSERT_SQL, MAX_CAMPAIGN_REQUEST_BYTES, UPSERT_SQL,
    campaignLabel, createFunnelCountWriter, createServerFunnelCounter, funnelCampaignCountsEnabled, handleFunnelCountRequest,
    resetFunnelWritesForTests, resetTelemetryRateLimitForTests } = require('../api/shared/funnelCounts');

const FUNNEL = { NOFRIES_FUNNEL_COUNTS_ENABLED: 'true' };
const ON = { ...FUNNEL, NOFRIES_FUNNEL_CAMPAIGN_COUNTS_ENABLED: 'true' };
const LABEL = 'meta/paid/insurance';
const NOW = () => new Date('2026-12-02T12:30:00Z');
const post = (body, extra = {}) => ({ method: 'POST', body, headers: { 'sec-fetch-site': 'same-origin', 'x-forwarded-for': '203.0.113.9', ...extra } });
const flush = () => new Promise(resolve => setImmediate(resolve));

beforeEach(() => { resetTelemetryRateLimitForTests(); resetFunnelWritesForTests(); });

test('campaign counts need both flags, each exactly true', () => {
    expect(funnelCampaignCountsEnabled(ON)).toBe(true);
    expect(funnelCampaignCountsEnabled(FUNNEL)).toBe(false);
    expect(funnelCampaignCountsEnabled({ NOFRIES_FUNNEL_CAMPAIGN_COUNTS_ENABLED: 'true' })).toBe(false);
    for (const value of ['', 'false', 'TRUE', '1', 'true ']) {
        expect(funnelCampaignCountsEnabled({ ...FUNNEL, NOFRIES_FUNNEL_CAMPAIGN_COUNTS_ENABLED: value })).toBe(false);
    }
    expect(funnelCampaignCountsEnabled(null)).toBe(false);
});

test('a label is stored only as source/medium/campaign text, unchanged', () => {
    for (const value of [LABEL, 'meta//', 'facebook/paid_social/launch-2026.12', 'a/b/c']) expect(campaignLabel(value)).toBe(value);
    for (const value of ['', 'meta', 'meta/paid', 'Meta/paid/x', ' meta/paid/x', 'meta/paid/x ', 'meta / paid / x', 'meta/paid/x?fbclid=IwAR0abc',
        'IwAR0abcDEF', 'someone@example.test/a/b', 'https://nofries.nz/a/b', 'meta/paid/<b>', 'x'.repeat(41) + '/a/b', 'meta/paid/x\n',
        null, undefined, 7, {}, [LABEL], { toString: () => LABEL }]) expect(campaignLabel(value)).toBeNull();
});

test('the label pattern is the enquiry form\'s and the migration\'s', () => {
    const enquiry = fs.readFileSync(path.join(__dirname, '../api/shared/enquiry.js'), 'utf8');
    expect(enquiry).toContain('const CAMPAIGN_PATTERN = ' + String(CAMPAIGN_PATTERN) + ';');
    const migration = path.join(__dirname, '../database/migrations/0039_funnel_campaign_daily_counts.sql');
    // The migration arrives in its own pull request; once present it must agree.
    if (fs.existsSync(migration)) {
        const sql = fs.readFileSync(migration, 'utf8');
        expect(/campaign ~ '([^']+)'/.exec(sql)[1]).toBe(CAMPAIGN_PATTERN.source.replaceAll('\\/', '/'));
        expect(/event IN \(([^)]+)\)/.exec(sql.slice(sql.indexOf('funnel_campaign_daily_counts (')))[1].replaceAll("'", '').split(','))
            .toEqual([...CAMPAIGN_EVENTS]);
    }
    expect(CAMPAIGN_EVENTS).toEqual(['visit', 'signup_started', 'first_answer', 'result_viewed', 'enquiry_sent']);
    expect(CAMPAIGN_UPSERT_SQL).toMatch(/^INSERT INTO nofries\.funnel_campaign_daily_counts \(day, campaign, event, count\) VALUES \(\$1, \$2, \$3, 1\)/);
    expect(CAMPAIGN_UPSERT_SQL).toMatch(/WHERE funnel_campaign_daily_counts\.count < 10000000/);
});

describe('beacon', () => {
    test('with campaign counts on, a labelled step is recorded with its label', async () => {
        const record = jest.fn(async () => {});
        for (const event of BROWSER_FUNNEL_EVENTS) {
            const result = await handleFunnelCountRequest(post({ event, campaign: LABEL }), { env: ON, record, now: NOW });
            expect(result.status).toBe(204); expect(result.body).toBeNull();
        }
        expect(record.mock.calls).toEqual(BROWSER_FUNNEL_EVENTS.map(event => [event, '2026-12-03', LABEL]));
    });

    test('an unlabelled step is recorded exactly as before', async () => {
        const record = jest.fn(async () => {});
        expect((await handleFunnelCountRequest(post({ event: 'visit' }), { env: ON, record, now: NOW })).status).toBe(204);
        expect(record.mock.calls).toEqual([['visit', '2026-12-03']]);
    });

    test('a label that is not valid is dropped and the step is still counted', async () => {
        const record = jest.fn(async () => {});
        for (const campaign of ['meta/paid/x?fbclid=IwAR0abc', 'Meta/Paid/X', '', null, 7, { a: 1 }, [LABEL]]) {
            expect((await handleFunnelCountRequest(post({ event: 'visit', campaign }), { env: ON, record, now: NOW })).status).toBe(204);
        }
        expect(record.mock.calls.every(call => call.length === 2 && call[0] === 'visit')).toBe(true);
        expect(record).toHaveBeenCalledTimes(7);
    });

    test('with campaign counts off, a body carrying a campaign is refused as before', async () => {
        const record = jest.fn(async () => {});
        const result = await handleFunnelCountRequest(post({ event: 'visit', campaign: LABEL }), { env: FUNNEL, record, now: NOW });
        expect(result.status).toBe(400); expect(result.body.code).toBe('invalid_event');
        expect(record).not.toHaveBeenCalled();
    });

    test('no other field is accepted, and server-counted steps stay refused', async () => {
        const record = jest.fn(async () => {});
        for (const body of [{ event: 'visit', campaign: LABEL, account: 'x' }, { event: 'visit', fbclid: 'IwAR0abc' }, { campaign: LABEL },
            { event: 'submitted', campaign: LABEL }, { event: 'code_confirmed', campaign: LABEL }, { event: 'enquiry_sent', campaign: LABEL }]) {
            const result = await handleFunnelCountRequest(post(body), { env: ON, record, now: NOW });
            expect(result.status).toBe(400);
        }
        expect(record).not.toHaveBeenCalled();
    });

    test('the larger body limit applies only while campaign counts are on', async () => {
        const record = jest.fn(async () => {});
        const longest = 'x'.repeat(40) + '/' + 'y'.repeat(40) + '/' + 'z'.repeat(40);
        const body = JSON.stringify({ event: 'signup_started', campaign: longest });
        expect(Buffer.byteLength(body)).toBeLessThanOrEqual(MAX_CAMPAIGN_REQUEST_BYTES);
        expect((await handleFunnelCountRequest(post(body), { env: ON, record, now: NOW })).status).toBe(204);
        expect(record).toHaveBeenLastCalledWith('signup_started', '2026-12-03', longest);
        expect((await handleFunnelCountRequest(post(body), { env: FUNNEL, record, now: NOW })).status).toBe(413);
        const tooLarge = JSON.stringify({ event: 'visit', campaign: 'a/b/c' + ' '.repeat(MAX_CAMPAIGN_REQUEST_BYTES) });
        expect((await handleFunnelCountRequest(post(tooLarge), { env: ON, record, now: NOW })).status).toBe(413);
    });

    test('Global Privacy Control and Do Not Track are never counted, labelled or not', async () => {
        const record = jest.fn(async () => {});
        for (const header of [{ 'sec-gpc': '1' }, { dnt: '1' }]) {
            expect((await handleFunnelCountRequest(post({ event: 'visit', campaign: LABEL }, header), { env: ON, record, now: NOW })).status).toBe(204);
        }
        expect(record).not.toHaveBeenCalled();
    });
});

describe('writer', () => {
    function pool({ failCampaign = null } = {}) {
        const queries = [], client = { release: jest.fn(), query: jest.fn(async (sql, values) => {
            queries.push(values ? [sql, values] : sql);
            if (sql === CAMPAIGN_UPSERT_SQL && failCampaign) throw failCampaign;
            return { rows: [] };
        }) };
        return { queries, client, connect: jest.fn(async () => client) };
    }
    const sqlOnly = queries => queries.map(entry => Array.isArray(entry) ? entry[0] : entry);

    test('a labelled step writes the site-wide count and the campaign count in one transaction', async () => {
        const p = pool();
        await createFunnelCountWriter({ pool: p })('signup_started', '2026-12-03', LABEL);
        expect(p.queries).toContainEqual([UPSERT_SQL, ['2026-12-03', 'signup_started']]);
        expect(p.queries).toContainEqual([CAMPAIGN_UPSERT_SQL, ['2026-12-03', LABEL, 'signup_started']]);
        const order = sqlOnly(p.queries);
        expect(order.slice(0, 2)).toEqual(['BEGIN', 'SET LOCAL ROLE nofries_runtime']);
        expect(order.indexOf(UPSERT_SQL)).toBeLessThan(order.indexOf('SAVEPOINT campaign_count'));
        expect(order.slice(-3)).toEqual([CAMPAIGN_UPSERT_SQL, 'RELEASE SAVEPOINT campaign_count', 'COMMIT']);
        expect(p.client.release).toHaveBeenCalledWith(false);
    });

    test('a refused or failed campaign count is undone alone; the site-wide count still commits', async () => {
        for (const failure of [Object.assign(new Error('funnel_campaign_label_limit'), { code: '23514' }),
            Object.assign(new Error('relation does not exist'), { code: '42P01' })]) {
            const p = pool({ failCampaign: failure });
            await expect(createFunnelCountWriter({ pool: p })('visit', '2026-12-03', LABEL)).resolves.toBeUndefined();
            expect(sqlOnly(p.queries).slice(-3)).toEqual([CAMPAIGN_UPSERT_SQL, 'ROLLBACK TO SAVEPOINT campaign_count', 'COMMIT']);
            expect(sqlOnly(p.queries)).not.toContain('ROLLBACK');
        }
    });

    test('no label, an invalid label or a step that cannot carry one writes the site-wide count only', async () => {
        for (const [event, campaign] of [['visit', null], ['visit', undefined], ['visit', 'meta/paid/x?fbclid=IwAR0abc'],
            ['submitted', LABEL], ['code_confirmed', LABEL]]) {
            const p = pool();
            await createFunnelCountWriter({ pool: p })(event, '2026-12-03', campaign);
            expect(sqlOnly(p.queries)).toEqual(['BEGIN', 'SET LOCAL ROLE nofries_runtime', expect.stringMatching(/statement_timeout/),
                expect.stringMatching(/lock_timeout/), UPSERT_SQL, 'COMMIT']);
        }
    });
});

describe('server counter', () => {
    test('an enquiry is counted with its label only while campaign counts are on', async () => {
        const record = jest.fn(async () => {});
        createServerFunnelCounter({ env: ON, record, now: NOW })('enquiry_sent', {}, LABEL); await flush();
        createServerFunnelCounter({ env: FUNNEL, record, now: NOW })('enquiry_sent', {}, LABEL); await flush();
        createServerFunnelCounter({ env: ON, record, now: NOW })('enquiry_sent', {}, 'not a label'); await flush();
        createServerFunnelCounter({ env: ON, record, now: NOW })('enquiry_sent', {}); await flush();
        expect(record.mock.calls).toEqual([['enquiry_sent', '2026-12-03', LABEL], ['enquiry_sent', '2026-12-03'],
            ['enquiry_sent', '2026-12-03'], ['enquiry_sent', '2026-12-03']]);
    });

    test('the server never attaches a label to a sign-in code or a submission, and honours the privacy signals', async () => {
        const record = jest.fn(async () => {});
        const count = createServerFunnelCounter({ env: ON, record, now: NOW });
        count('code_confirmed', {}, LABEL); count('submitted', {}, LABEL); await flush();
        expect(record.mock.calls).toEqual([['code_confirmed', '2026-12-03'], ['submitted', '2026-12-03']]);
        count('enquiry_sent', { 'sec-gpc': '1' }, LABEL); count('enquiry_sent', { dnt: '1' }, LABEL); await flush();
        expect(record).toHaveBeenCalledTimes(2);
    });
});

describe('server marker and route', () => {
    const request = require('supertest');
    const NAMES = ['NOFRIES_FUNNEL_COUNTS_ENABLED', 'NOFRIES_FUNNEL_CAMPAIGN_COUNTS_ENABLED'];
    const saved = Object.fromEntries(NAMES.map(name => [name, process.env[name]]));
    const set = (funnel, campaign) => [funnel, campaign].forEach((value, index) => {
        if (value === undefined) delete process.env[NAMES[index]]; else process.env[NAMES[index]] = value;
    });
    afterEach(() => NAMES.forEach(name => { if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name]; }));

    test.each([[undefined, undefined, undefined], ['true', undefined, undefined], ['true', 'TRUE', undefined], [undefined, 'true', undefined],
        ['true', 'true', 'on']])('funnel %s and campaign %s give campaign marker %s on API responses only', async (funnel, campaign, marker) => {
        set(funnel, campaign);
        const app = require('../server').createNoFriesApp();
        expect((await request(app).get('/api/enquiry')).headers['x-nofries-funnel-campaign']).toBe(marker);
        expect((await request(app).get('/')).headers['x-nofries-funnel-campaign']).toBeUndefined();
    });

    test('the route takes a labelled beacon only while campaign counts are on', async () => {
        const send = app => request(app).post('/api/telemetry').set('Sec-Fetch-Site', 'same-origin').set('Sec-GPC', '1')
            .send({ event: 'signup_started', campaign: 'x'.repeat(40) + '/' + 'y'.repeat(40) + '/' + 'z'.repeat(40) });
        set('true', 'true');
        // Accepted and, because of the privacy signal, not counted: the answer is the same 204.
        expect((await send(require('../server').createNoFriesApp())).status).toBe(204);
        set('true', undefined);
        expect((await send(require('../server').createNoFriesApp())).status).toBe(413);
        set(undefined, 'true');
        expect((await send(require('../server').createNoFriesApp())).status).toBe(410);
    });
});
