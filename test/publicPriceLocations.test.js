'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readPublicPaidPricing } = require('../api/shared/publicPaidPricing');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const price = 'NZ$9.90 + GST a month per organisation.';
const inclusion = 'The same plan includes a separate Health Level 2 readiness self-assessment.';

// Dollar figures may appear on any page where they help (owner decision, 26 Nov 2026);
// pricing is grouped by section, not banned elsewhere. The paid rate still only
// comes back from the API when the paid-frameworks flag is on.
test.each([undefined, 'false', 'TRUE', 'true'])('pricing only returns a rate when enabled: %s', flag => {
    const result = readPublicPaidPricing({ NOFRIES_PAID_FRAMEWORKS_ENABLED: flag });
    expect(result.status).toBe(200);
    expect(result.headers['Cache-Control']).toBe('no-store');
    expect(result.body).toEqual(flag === 'true' ? { price, inclusion } : {});
});

test.each(['ok', 'disabled', 'bad-json', 'not-ok', 'offline'])('browser leaves the static fallback unless a rate is returned: %s', mode => {
    const priceElement = { textContent: 'Ask us for current pricing.' };
    const inclusionElement = { textContent: '', hidden: true };
    const elements = { 'paid-assessment-price': priceElement, 'paid-assessment-inclusion': inclusionElement };
    const fetch = jest.fn(async () => {
        if (mode === 'offline') throw new Error('offline');
        return { ok: mode !== 'not-ok', json: async () => {
            if (mode === 'bad-json') throw new Error('bad JSON');
            return mode === 'disabled' ? {} : { price, inclusion };
        } };
    });
    vm.runInNewContext(read('js/pricing.js'), { fetch, document: { getElementById: id => elements[id] } });
    return new Promise(resolve => setImmediate(resolve)).then(() => {
        expect(fetch).toHaveBeenCalledWith('/api/pricing/paid', expect.objectContaining({ cache: 'no-store', credentials: 'omit' }));
        expect(inclusionElement).toEqual(mode === 'ok' ? { textContent: inclusion, hidden: false } : { textContent: '', hidden: true });
        expect(priceElement.textContent).toBe(mode === 'ok' ? price : 'Ask us for current pricing.');
    });
});

test.each(['pricing.html', 'faq.html'])('%s keeps the paid Health inclusion out of the static fallback', page => {
    const html = read(page);
    expect(html).toContain('<script src="/js/pricing.js" defer></script>');
    const paidCopy = page === 'pricing.html'
        ? html.split('data-plan="nist-iso"')[1].split('</section>')[0]
        : html.split('<h2>What does it cost?</h2>')[1].split('</p>')[0];
    expect(paidCopy).toMatch(/id="paid-assessment-inclusion" hidden><\/(li|span)>/);
    expect(paidCopy).toContain('NZ$9.90 + GST');
    expect(paidCopy).toMatch(/NIST/);
    expect(paidCopy).toMatch(/ISO/);
    expect(html).not.toMatch(/Health Level 2/i);
});

test('the real standalone and SWA route aliases precede catch-alls and use the same gate', async () => {
    const request = require('supertest');
    const site = read('server.js');
    expect(site.indexOf("app.get('/api/pricing/paid'")).toBeLessThan(site.indexOf("app.all('/api/{*splat}'"));
    const standalone = require('../server');
    const routes = JSON.parse(read('staticwebapp.config.json')).routes;
    expect(routes.find(r => r.route === '/pricing')?.rewrite).toBe('/pricing.html');
    const edge = routes.findIndex(r => r.route === '/api/pricing/paid');
    expect(edge).toBeGreaterThanOrEqual(0);
    expect(edge).toBeLessThan(routes.findIndex(r => r.route === '/api/*'));
    expect(routes[edge]).toMatchObject({ methods: ['GET'], allowedRoles: ['anonymous'] });
    expect(await request(standalone).get('/pricing').then(r => r.status)).toBe(200);
    expect(await request(standalone).get('/pricing.html').then(r => r.status)).toBe(200);
    expect(await request(standalone).get('/api/pricing/paid').then(r => [r.status, r.headers['cache-control'], r.body]))
        .toEqual([200, 'no-store', readPublicPaidPricing().body]);
});
