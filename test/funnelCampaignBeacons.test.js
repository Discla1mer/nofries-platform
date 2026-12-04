'use strict';

// #784: pages add the tab's ad campaign label to a funnel count only when the
// server announces campaign counts, and only as source/medium/campaign text.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { CAMPAIGN_PATTERN } = (() => { try { return require('../api/shared/funnelCounts'); } catch (_) { return {}; } })();

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const flush = async () => { for (let i = 0; i < 5; i += 1) await new Promise(setImmediate); };
const LABEL = 'meta/paid/insurance';
const PATTERN_SOURCE = String.raw`/^[a-z0-9._-]{1,40}\/[a-z0-9._-]{0,40}\/[a-z0-9._-]{0,40}$/`;
const BAD_TAGS = ['', 'meta', 'Meta/paid/insurance', 'meta/paid/insurance?fbclid=IwAR0abc', 'IwAR0abcDEF', 'someone@example.test/a/b',
    'meta / paid / insurance', 'x'.repeat(41) + '/a/b'];
const storage = tag => ({ getItem: name => name === 'nofries-enquiry-campaign' ? tag : null });
const headers = (funnel, campaign) => ({ get: name => name === 'x-nofries-funnel' ? (funnel ? 'on' : null)
    : name === 'x-nofries-funnel-campaign' ? (campaign ? 'on' : null) : null });
const bodies = fetch => fetch.mock.calls.filter(([url]) => url === '/api/telemetry').map(([, options]) => options.body);

test('every sender checks the label with the one pattern the server and the enquiry form use', () => {
    for (const file of ['js/enquiry-home.js', 'js/organisation-setup.js', 'js/dashboard-loader.js']) expect(read(file)).toContain(PATTERN_SOURCE + '.test(tag)');
    expect(read('lib/signupDocument.js')).toContain(PATTERN_SOURCE.replaceAll('\\', '\\\\') + '.test(tag)');
    expect(read('api/shared/enquiry.js')).toContain('const CAMPAIGN_PATTERN = ' + PATTERN_SOURCE + ';');
    // The server-side writer arrives in its own pull request; once present it must agree.
    if (CAMPAIGN_PATTERN) expect(String(CAMPAIGN_PATTERN)).toBe(PATTERN_SOURCE);
    expect(read('js/enquiry-home.js')).not.toMatch(/fbclid|gclid|document\.cookie|localStorage/);
});

describe('enquiry availability', () => {
    test.each([[false, false, {}], [true, false, { funnel: true }], [true, true, { funnel: true, campaign: true }], [false, true, {}]])(
        'funnel marker %s and campaign marker %s report %j', async (funnel, campaign, extra) => {
            const window = {};
            const fetch = async () => ({ ok: true, headers: headers(funnel, campaign), json: async () => ({ available: true, promote: false }) });
            vm.runInNewContext(read('js/enquiry-availability.js'), { window, fetch, AbortController, setTimeout, clearTimeout });
            expect(await window.enquiryAvailability()).toEqual({ available: true, promote: false, ...extra });
        });
});

describe('homepage visit', () => {
    function runHome({ campaign, tag, fetch }) {
        const enquiry = { querySelector: () => null };
        const document = { body: { dataset: { page: 'dashboard-home' } }, getElementById: id => id === 'homepageEnquiry' ? enquiry : null };
        const window = { fetch, navigator: {}, enquiryCampaign: () => tag,
            enquiryAvailability: async () => ({ available: true, promote: false, funnel: true, ...(campaign ? { campaign: true } : {}) }) };
        vm.runInNewContext(read('js/enquiry-home.js'), { document, window });
    }
    test('with the campaign marker, the visit carries the tab label', async () => {
        const fetch = jest.fn(async () => ({ ok: true, status: 204 }));
        runHome({ campaign: true, tag: LABEL, fetch }); await flush();
        expect(bodies(fetch)).toEqual([JSON.stringify({ event: 'visit', campaign: LABEL })]);
        expect(fetch.mock.calls[0][1]).toMatchObject({ method: 'POST', credentials: 'omit', mode: 'same-origin', referrerPolicy: 'strict-origin' });
    });
    test('without the campaign marker, the visit is exactly as before, label or not', async () => {
        const fetch = jest.fn(async () => ({ ok: true, status: 204 }));
        runHome({ campaign: false, tag: LABEL, fetch }); await flush();
        expect(bodies(fetch)).toEqual(['{"event":"visit"}']);
    });
    test.each(BAD_TAGS)('a tab value of %j is never sent', async tag => {
        const fetch = jest.fn(async () => ({ ok: true, status: 204 }));
        runHome({ campaign: true, tag, fetch }); await flush();
        expect(bodies(fetch)).toEqual(['{"event":"visit"}']);
    });
    test('a blocked or missing label reader still counts the visit', async () => {
        const fetch = jest.fn(async () => ({ ok: true, status: 204 }));
        const enquiry = { querySelector: () => null };
        const document = { body: { dataset: { page: 'dashboard-home' } }, getElementById: id => id === 'homepageEnquiry' ? enquiry : null };
        for (const enquiryCampaign of [undefined, () => { throw new Error('blocked'); }]) {
            vm.runInNewContext(read('js/enquiry-home.js'), { document, window: { fetch, navigator: {}, enquiryCampaign,
                enquiryAvailability: async () => ({ available: true, promote: false, funnel: true, campaign: true }) } });
        }
        await flush();
        expect(bodies(fetch)).toEqual(['{"event":"visit"}', '{"event":"visit"}']);
    });
});

describe('sign-up and dashboard count helper', () => {
    const block = file => {
        const source = read(file), start = source.indexOf('    let funnelOn = false, funnelOff = false, funnelCampaignOn = false;');
        const end = source.indexOf('\n    }\n', source.indexOf('    function funnelStep(step) {', start)) + 7;
        expect(start).toBeGreaterThan(0);
        return source.slice(start, end);
    };
    test('the two pages share one helper, word for word', () => {
        expect(block('js/organisation-setup.js')).toBe(block('js/dashboard-loader.js'));
        // It reads one tab-scoped value and nothing else: no cookie, lasting storage or click ID.
        expect(block('js/dashboard-loader.js')).not.toMatch(/fbclid|gclid|document\.cookie|localStorage/);
        expect(block('js/dashboard-loader.js').match(/sessionStorage\.getItem\('([^']+)'\)/g)).toEqual(["sessionStorage.getItem('nofries-enquiry-campaign')"]);
    });
    function helper(file, { tag = LABEL, sessionStorage } = {}) {
        const fetch = jest.fn(async () => ({ ok: true, status: 204 }));
        const window = { fetch, navigator: {}, sessionStorage: sessionStorage === undefined ? storage(tag) : sessionStorage };
        const api = vm.runInNewContext('(function () {\n' + block(file) + '\n    return { funnelMarked, funnelStep };\n}())', { window, Set });
        return { fetch, ...api };
    }
    for (const file of ['js/organisation-setup.js', 'js/dashboard-loader.js']) {
        test(`${file}: both markers and a valid tab label give a labelled count`, async () => {
            const h = helper(file);
            h.funnelMarked({ headers: headers(true, true) });
            h.funnelStep('first_answer'); h.funnelStep('first_answer'); h.funnelStep('result_viewed'); await flush();
            expect(bodies(h.fetch)).toEqual([JSON.stringify({ event: 'first_answer', campaign: LABEL }), JSON.stringify({ event: 'result_viewed', campaign: LABEL })]);
        });
        test(`${file}: the funnel marker alone gives the count exactly as before`, async () => {
            const h = helper(file);
            h.funnelMarked({ headers: headers(true, false) });
            h.funnelStep('signup_started'); await flush();
            expect(bodies(h.fetch)).toEqual(['{"event":"signup_started"}']);
        });
        test(`${file}: the campaign marker without the funnel marker sends nothing`, async () => {
            const h = helper(file);
            h.funnelMarked({ headers: headers(false, true) });
            h.funnelStep('signup_started'); await flush();
            expect(h.fetch).not.toHaveBeenCalled();
        });
        test(`${file}: an invalid, missing or blocked tab label is never sent and never stops the count`, async () => {
            for (const sessionStorage of [...BAD_TAGS.map(storage), null, { getItem() { throw new Error('blocked'); } }]) {
                const h = helper(file, { sessionStorage });
                h.funnelMarked({ headers: headers(true, true) });
                h.funnelStep('first_answer'); await flush();
                expect(bodies(h.fetch)).toEqual(['{"event":"first_answer"}']);
            }
        });
    }
});

describe('managed sign-up document', () => {
    const { buildSignupDocument } = require('../lib/signupDocument');
    const { createDom } = require('./fixtures/dashboardDom');
    async function run({ campaign, tag = LABEL, sessionStorage }) {
        const { runtime } = buildSignupDocument({ clientSource: read('api/shared/customerSignup/signupClient.js'),
            journeySource: read('api/shared/customerSignup/signupJourney.js'), customerLogin: true, customerTransport: 'external' });
        const dom = createDom(), create = dom.document.createElement;
        dom.document.createElement = element => Object.assign(create(element), { style: {} });
        dom.document.getElementById = id => id === 'signup' ? dom.root : null;
        const fetch = jest.fn(async url => url === '/api/telemetry' ? new Response(null, { status: 204 }) :
            new Response(JSON.stringify({ state: { status: 'create_account' }, csrfToken: 'x'.repeat(43) }),
                { status: 200, headers: { 'content-type': 'application/json', 'x-nofries-funnel': 'on', ...(campaign ? { 'x-nofries-funnel-campaign': 'on' } : {}) } }));
        vm.runInNewContext(runtime, { document: dom.document, window: { fetch, navigator: {}, sessionStorage: sessionStorage === undefined ? storage(tag) : sessionStorage,
            location: { search: '?intent=create', hash: '', assign: jest.fn(), replace: jest.fn() },
            history: { replaceState() {} }, addEventListener() {} }, AbortController, URLSearchParams, TextDecoder, setTimeout, clearTimeout });
        await flush();
        return bodies(fetch);
    }
    test('with the campaign marker, Create account is counted with the tab label', async () => {
        expect(await run({ campaign: true })).toEqual([JSON.stringify({ event: 'signup_started', campaign: LABEL })]);
    });
    test('without the campaign marker, the count is exactly as before', async () => {
        expect(await run({ campaign: false })).toEqual(['{"event":"signup_started"}']);
    });
    test('an invalid, missing or blocked tab label is never sent and never stops the count', async () => {
        for (const sessionStorage of [storage('meta/paid/x?fbclid=IwAR0abc'), storage('Meta/Paid/X'), storage(''), null, { getItem() { throw new Error('blocked'); } }]) {
            expect(await run({ campaign: true, sessionStorage })).toEqual(['{"event":"signup_started"}']);
        }
    });
});
