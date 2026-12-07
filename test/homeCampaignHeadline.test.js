'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const request = require('supertest');
const app = require('../server');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const DEFAULT_TITLE = 'Know where your business stands on cyber security in about 15 minutes.';

async function land(search) {
    const response = await request(app).get('/' + search).expect(200);
    return {
        title: response.text.match(/<h1 id="home-title" class="homepage-headline">([^<]+)/)[1],
        lead: response.text.match(/<p class="homepage-lead[^"]*" id="homepageLead">([^<]+)/)[1]
    };
}

test('the static page keeps the default headline and names the lead', () => {
    expect(html).toContain('<h1 id="home-title" class="homepage-headline">' + DEFAULT_TITLE + '</h1>');
    expect(html).toContain('<p class="homepage-lead" id="homepageLead">');
});

test.each([
    ['?utm_source=meta&utm_campaign=insurance', /insurance answers/],
    ['?utm_campaign=Insurance-Nov', /insurance answers/],
    ['?utm_campaign=supplier_q4', /security questionnaire/],
    ['?utm_campaign=board', /board a straight answer/],
    ['?utm_campaign=scam', /fake invoice/]
])('campaign %s gets its fixed headline', async (search, pattern) => {
    const page = await land(search);
    expect(page.title).toMatch(pattern);
    expect(page.lead).toMatch(/NCSC/);
});

test.each([
    [''], ['?utm_campaign=fix90'], ['?utm_campaign=%3Cimg%20src%3Dx%3E'], ['?utm_campaign=__proto__'],
    ['?utm_campaign=constructor'], ['?utm_campaign=toString'], ['?utm_source=meta']
])('anything else (%s) leaves the page unchanged', async search => {
    const page = await land(search);
    expect(page.title).toBe(DEFAULT_TITLE);
    expect(page.lead).toMatch(/^A free check for New Zealand small businesses/);
});

test('the static homepage still applies campaign copy in the browser', () => {
    const script = fs.readFileSync(path.join(__dirname, '../js/home.js'), 'utf8');
    const headline = { textContent: DEFAULT_TITLE };
    const lead = { classList: new Set() };
    const document = {
        body: { dataset: { page: 'dashboard-home' } },
        addEventListener() {},
        querySelectorAll: () => [],
        getElementById: id => id === 'home-title' ? headline : lead
    };
    lead.classList.contains = lead.classList.has;
    vm.runInNewContext(script, { document, window: { location: { search: '?utm_campaign=scam' } }, URLSearchParams });
    expect(headline.textContent).toMatch(/fake invoice/);
    expect(lead.classList.has('homepage-campaign-lead')).toBe(true);
});

test('pricing is unaffected by homepage campaign copy', async () => {
    const response = await request(app).get('/pricing.html?utm_campaign=insurance').expect(200);
    expect(response.text).not.toContain('Get your cyber insurance answers');
});

test('the preview explains how to discuss results and keeps the service offer on pricing', () => {
    expect(html).toContain('No Fries can fix these with you</a>.</p>');
    expect(html).not.toMatch(/whoever looks after your IT|existing IT team or provider/);
    expect(html).toContain('about 15 minutes');
    expect(html).toContain('href="/pricing#pricing-managed-it">No Fries can fix these with you</a>');
    expect(html).toContain('href="/pricing#pricing-managed-it"');
    expect(html).not.toContain('Take your results to your IT provider.');
});
