'use strict';

// #784 step 4: staff see 30-day totals per ad campaign label next to the daily totals.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { CAMPAIGN_EVENTS, CAMPAIGN_READ_SQL, CAMPAIGN_VIEW_LIMIT, READ_SQL, createFunnelCountReader, funnelWindow, projectCampaignView,
    projectFunnelView } = require('../api/shared/funnelCounts');

const ON = { NOFRIES_FUNNEL_COUNTS_ENABLED: 'true', NOFRIES_FUNNEL_CAMPAIGN_COUNTS_ENABLED: 'true' };
const NOW = () => new Date('2026-12-02T10:00:00Z');
const zero = () => Object.fromEntries(CAMPAIGN_EVENTS.map(event => [event, 0]));

describe('projection', () => {
    test('groups rows by label in the order read and fills missing steps with zero', () => {
        expect(projectCampaignView([{ campaign: 'meta/paid/supplier', event: 'visit', count: '70' },
            { campaign: 'meta/paid/insurance', event: 'signup_started', count: 4 }, { campaign: 'meta/paid/insurance', event: 'visit', count: 50 }]))
            .toEqual([{ campaign: 'meta/paid/supplier', counts: { ...zero(), visit: 70 } },
                { campaign: 'meta/paid/insurance', counts: { ...zero(), visit: 50, signup_started: 4 } }]);
        expect(projectCampaignView([])).toEqual([]);
        expect(projectCampaignView(null)).toEqual([]);
    });
    test('refuses anything that is not a stored label, a labelled step or a plausible total', () => {
        for (const row of [{ campaign: 'meta/paid/x?fbclid=IwAR0', event: 'visit', count: 1 }, { campaign: 'Meta/paid/x', event: 'visit', count: 1 },
            { campaign: 'meta/paid/x', event: 'submitted', count: 1 }, { campaign: 'meta/paid/x', event: 'code_confirmed', count: 1 },
            { campaign: 'meta/paid/x', event: 'visit', count: -1 }, { campaign: 'meta/paid/x', event: 'visit', count: 'x' },
            { campaign: 'meta/paid/x', event: 'visit', count: 300000001 }, { event: 'visit', count: 1 }, null]) {
            expect(() => projectCampaignView([row])).toThrow('funnel_counts_row_invalid');
        }
        const many = Array.from({ length: CAMPAIGN_VIEW_LIMIT + 1 }, (_, index) => ({ campaign: `a/b/c${index}`, event: 'visit', count: 1 }));
        expect(() => projectCampaignView(many)).toThrow('funnel_counts_row_invalid');
        expect(projectCampaignView(many.slice(1))).toHaveLength(CAMPAIGN_VIEW_LIMIT);
    });
    test('the read is one bounded aggregate over the window that keeps whole labels only', () => {
        expect(CAMPAIGN_READ_SQL).toMatch(/FROM nofries\.funnel_campaign_daily_counts WHERE day BETWEEN \$1::date AND \$2::date GROUP BY campaign, event/);
        expect(CAMPAIGN_READ_SQL).toContain('WHERE position <= 50 ORDER BY position, event');
        expect(CAMPAIGN_READ_SQL).not.toMatch(/;|INSERT|UPDATE|DELETE/);
    });
});

describe('reader', () => {
    function client({ campaignRows = [], failCampaign = false } = {}) {
        const queries = [];
        let savepoint = false;
        return { queries, release: jest.fn(), query: jest.fn(async (sql, params) => {
            queries.push(params ? [sql, params] : sql);
            if (sql === 'SAVEPOINT campaign_read') savepoint = true;
            if (sql === 'RELEASE SAVEPOINT campaign_read') savepoint = false;
            if (sql === 'ROLLBACK TO SAVEPOINT campaign_read' && !savepoint) throw Object.assign(new Error('savepoint "campaign_read" does not exist'), { code: '3B001' });
            if (sql === READ_SQL) return { rows: [{ day: '2026-12-02', event: 'visit', count: 9 }] };
            if (sql === CAMPAIGN_READ_SQL) { if (failCampaign) throw Object.assign(new Error('relation does not exist'), { code: '42P01' }); return { rows: campaignRows }; }
            return {};
        }) };
    }
    test('flag off: the view and its queries are exactly as before', async () => {
        for (const env of [undefined, null, {}, { NOFRIES_FUNNEL_COUNTS_ENABLED: 'true' }, { NOFRIES_FUNNEL_CAMPAIGN_COUNTS_ENABLED: 'true' }]) {
            const c = client();
            const view = await createFunnelCountReader({ pool: { connect: async () => c }, now: NOW, ...(env === undefined ? {} : { env }) })();
            expect(c.queries).toEqual(['BEGIN READ ONLY', 'SET LOCAL ROLE nofries_runtime', "SET LOCAL statement_timeout = '1000ms'",
                [READ_SQL, ['2026-11-03', '2026-12-02']], 'COMMIT']);
            expect(Object.keys(view)).toEqual(['from', 'to', 'events', 'days']);
        }
    });
    test('flag on: one more read in the same read-only transaction adds the campaign totals', async () => {
        const c = client({ campaignRows: [{ campaign: 'meta/paid/insurance', event: 'visit', count: '50' }] });
        const view = await createFunnelCountReader({ pool: { connect: async () => c }, now: NOW, env: ON })();
        expect(c.queries).toEqual(['BEGIN READ ONLY', 'SET LOCAL ROLE nofries_runtime', "SET LOCAL statement_timeout = '1000ms'",
            [READ_SQL, ['2026-11-03', '2026-12-02']], 'SAVEPOINT campaign_read', [CAMPAIGN_READ_SQL, ['2026-11-03', '2026-12-02']],
            'RELEASE SAVEPOINT campaign_read', 'COMMIT']);
        expect(view.campaignEvents).toEqual([...CAMPAIGN_EVENTS]);
        expect(view.campaigns).toEqual([{ campaign: 'meta/paid/insurance', counts: { ...zero(), visit: 50 } }]);
        expect(view.days[29].counts.visit).toBe(9);
        expect(c.release).toHaveBeenCalledWith(false);
    });
    test('a failed or malformed campaign read gives campaigns null and the daily totals still arrive', async () => {
        for (const options of [{ failCampaign: true }, { campaignRows: [{ campaign: 'not a label', event: 'visit', count: 1 }] }]) {
            const c = client(options);
            const view = await createFunnelCountReader({ pool: { connect: async () => c }, now: NOW, env: ON })();
            expect(view.campaigns).toBeNull();
            expect(view.days[29].counts.visit).toBe(9);
            expect(c.queries.slice(-2)).toEqual(['ROLLBACK TO SAVEPOINT campaign_read', 'COMMIT']);
            expect(c.queries).not.toContain('ROLLBACK');
            expect(c.queries).not.toContain('RELEASE SAVEPOINT campaign_read');
        }
    });
});

describe('staff table', () => {
    function element(tag) {
        return { tag, children: [], hidden: false, disabled: false, textContent: '', listeners: {}, scope: '',
            append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = items; },
            addEventListener(name, fn) { this.listeners[name] = fn; } };
    }
    async function load(view) {
        const ids = { funnelPanel: element('section'), funnelLoad: element('button'), funnelStatus: element('p'), funnelResult: element('div') };
        const fetch = jest.fn(async url => ({ status: 200, ok: true, headers: { get: () => 'application/json' },
            json: async () => url.endsWith('/capabilities') ? { funnel: true } : view }));
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../api/shared/protectedAssets/funnelCountsView.js'), 'utf8'),
            { document: { getElementById: id => ids[id], createElement: element }, fetch, window: { addEventListener() {} } });
        const flush = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };
        await flush(); ids.funnelLoad.listeners.click(); await flush();
        return ids;
    }
    const text = node => node.textContent + node.children.map(text).join('');
    const base = () => projectFunnelView([{ day: '2026-12-02', event: 'visit', count: 9 }], funnelWindow(NOW()));
    const labelled = campaigns => ({ ...base(), campaignEvents: [...CAMPAIGN_EVENTS], campaigns });

    test('without campaign totals the panel is exactly the one daily table', async () => {
        const ids = await load(base());
        expect(ids.funnelResult.children.map(child => child.tag)).toEqual(['table']);
        expect(ids.funnelStatus.textContent).toBe('Funnel counts loaded for 2026-11-03 to 2026-12-02.');
    });
    test('campaign totals render as a second accessible table, in the order given, as text', async () => {
        const ids = await load(labelled([{ campaign: 'meta/paid/supplier', counts: { ...zero(), visit: 70 } },
            { campaign: 'meta/paid/insurance', counts: { ...zero(), visit: 50, signup_started: 4 } }]));
        expect(ids.funnelResult.children.map(child => child.tag)).toEqual(['table', 'table']);
        const [caption, head, body] = ids.funnelResult.children[1].children;
        expect(caption.textContent).toBe('Totals by ad campaign from 2026-11-03 to 2026-12-02, most counted first');
        expect(head.children[0].children.map(cell => [cell.tag, cell.scope, cell.textContent])).toEqual([['th', 'col', 'Campaign (source / medium / name)'],
            ['th', 'col', 'Home page visits'], ['th', 'col', 'Signups started'], ['th', 'col', 'First answers'], ['th', 'col', 'Results viewed'], ['th', 'col', 'Enquiries sent']]);
        expect(body.children.map(row => row.children.map(cell => cell.textContent))).toEqual([['meta / paid / supplier', '70', '0', '0', '0', '0'],
            ['meta / paid / insurance', '50', '4', '0', '0', '0']]);
        expect(body.children[0].children[0]).toMatchObject({ tag: 'th', scope: 'row' });
    });
    test('no labelled steps shows one line; unavailable totals say so and keep the daily table', async () => {
        const empty = await load(labelled([]));
        expect(empty.funnelResult.children.map(child => child.tag)).toEqual(['table', 'p']);
        expect(text(empty.funnelResult.children[1])).toBe('No counted step carried an ad campaign label in this period.');
        const unavailable = await load(labelled(null));
        expect(unavailable.funnelResult.children.map(child => child.tag)).toEqual(['table']);
        expect(unavailable.funnelStatus.textContent).toBe('Funnel counts loaded for 2026-11-03 to 2026-12-02. Totals by ad campaign could not be loaded.');
    });
    test('malformed campaign totals show an error and no table at all', async () => {
        const row = { campaign: 'meta/paid/insurance', counts: { ...zero(), visit: 1 } };
        for (const view of [labelled('x'), labelled([{ ...row, campaign: '<img src=x onerror=alert(1)>' }]), labelled([{ ...row, campaign: 'Meta/Paid/X' }]),
            labelled([row, row]), labelled([{ ...row, counts: { ...row.counts, visit: -1 } }]), labelled([{ campaign: row.campaign }]),
            labelled(Array.from({ length: 51 }, (_, index) => ({ ...row, campaign: `a/b/c${index}` }))),
            { ...labelled([row]), campaignEvents: ['visit'] }, { ...base(), campaigns: [row] }]) {
            const ids = await load(view);
            expect(ids.funnelResult.hidden).toBe(true);
            expect(ids.funnelResult.children).toEqual([]);
            expect(ids.funnelStatus.textContent).toBe('Funnel counts could not be loaded. Try again.');
        }
    });
});
