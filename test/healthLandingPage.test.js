'use strict';

// Joel (9 Dec 2026): the homepage carries one short link for health organisations;
// the Health Level 2 detail lives on its own page at /for/health.
const fs = require('node:fs');
const path = require('node:path');
const { PUBLIC_ROOT_FILES } = require('../lib/publicAssets');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const config = JSON.parse(read('staticwebapp.config.json'));

test('the homepage links to the health page and keeps the detail off the homepage', () => {
    const home = read('index.html');
    expect(home).toContain('Health organisation? <a href="/for/health" data-dashboard-leave>Learn about the new Level 2 requirements</a>.');
    expect(home).not.toContain('id="health-level-2"');
    expect(home).not.toMatch(/HISO|Capability Maturity Model|2 March 2026 letter/);
});

test('/for/health serves the Health Level 2 page on both hosts and is in the sitemap', async () => {
    const html = read('health.html');
    expect(PUBLIC_ROOT_FILES).toContain('health.html');
    expect(config.routes.find(rule => rule.route === '/for/health')?.rewrite).toBe('/health.html');
    expect(read('sitemap.xml')).toContain('<loc>https://nofries.nz/for/health</loc>');
    expect(html).toContain('<link rel="canonical" href="https://nofries.nz/for/health">');
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain('href="https://www.health.govt.nz/system/files/2026-05/4-letter-upholding-information-security-standards.pdf"');
    expect(html).toContain('HISO 10029:2022 Health Information Security Framework (HISF)');
    // Joel (9 Dec 2026): use the letter's own framing, the NCSC Minimum Cyber Security Standards at CS-CMM Level 2.
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('must comply with the National Cyber Security Centre’s Minimum Cyber Security Standards at Level 2 of the Cyber Security Capability Maturity Model (CS-CMM 2)');
    expect(html).toContain('href="https://www.ncsc.govt.nz/protect-your-organisation/minimum-standards/"');
    expect(text).toContain('not an official NCSC or CS-CMM rating');
    expect(html).toContain('<p class="ad-price">From NZ$39 + GST per user / month</p>');
    // The paid check is live (#1255, released c6220b2), so the page no longer calls it planned.
    expect(html).toContain('available now in the No Fries dashboard');
    expect(html).toContain('NZ$9.90 + GST a month per organisation');
    expect(html).not.toMatch(/planning|will be able/i);
    // No claims of endorsement, certification, deadlines or penalties, and no mention of a current IT provider.
    expect(html).not.toMatch(/endorse|certif|compliant|deadline|penalt|IT provider/i);
    expect(html).not.toMatch(/\son\w+=|\sstyle=|<iframe|<form/i);
    const request = require('supertest');
    const response = await request(require('../server')).get('/for/health');
    expect(response.status).toBe(200);
    expect(response.text).toContain('<h1 id="landing-title">Health Level 2 readiness</h1>');
});
