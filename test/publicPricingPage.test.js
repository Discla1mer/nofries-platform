'use strict';

const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'pricing.html'), 'utf8');
const text = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|\s+/g, ' ');
const headings = [...html.matchAll(/<h2 id="([^"]+)"/g)].map(match => match[1]);

test('the pricing page leads with Managed IT, then the dashboard checks', () => {
    expect(headings).toEqual(['pricing-managed-it', 'pricing-checks', 'pricing-support', 'pricing-start']);
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain('<link rel="canonical" href="https://nofries.nz/pricing">');
    expect(html).toContain('<a class="skip-link" href="#main-content">Skip to content</a>');
    expect(html).toContain('<section class="pricing-hero" aria-labelledby="pricing-managed-it" data-plan="managed-it">');
    expect(text).toContain('Our main service Managed IT');
});

test('every non-zero price says + GST', () => {
    const prices = [...text.matchAll(/NZ\$(\d[\d,]*(?:\.\d+)?)(.{0,6})/g)];
    expect([...new Set(prices.map(match => match[1]))]).toEqual(['39', '9.90', '99', '750', '20', '125', '0']);
    for (const [whole, amount, after] of prices) {
        if (amount !== '0') expect([whole, after.startsWith(' + GST')]).toEqual([whole, true]);
    }
    expect(text).toContain('No card needed.');
});

test('the cyber check is free and one NZ$9.90 + GST a month unlocks both NIST and ISO', () => {
    const checks = [...html.matchAll(/<li class="pricing-check" data-plan="([^"]+)">([\s\S]*?)<\/li>\s*(?=<li class="pricing-check"|<\/ul>)/g)]
        .map(match => [match[1], match[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')]);
    expect(checks.map(([plan]) => plan)).toEqual(['free', 'nist-iso']);
    expect(checks[0][1]).toContain('NZ$0. No card needed.');
    expect(checks[0][1]).toContain('Free dashboard; it doesn’t expire.');
    // #1132: one card, one price, so the two checks do not read as two upgrades.
    expect(checks[1][1]).toContain('Paid readiness assessments NZ$9.90 + GST a month per organisation');
    expect(checks[1][1]).toContain('NIST Cybersecurity Framework 2.0');
    expect(checks[1][1]).toContain('ISO/IEC 27001:2022');
    expect(checks[1][1].match(/NZ\$9\.90/g)).toHaveLength(1);
    expect(text).not.toMatch(/19\.80|a month each/);
    expect(text).toContain('The ISO 27001 readiness self-assessment is not certification.');
    expect(text).toContain('request the paid assessments');
});

test('the retired 90-day and assisted plans are gone', () => {
    expect(text).not.toMatch(/1,250|NZ\$350|90-day|assisted plan|managed_security_90/i);
    expect(html).not.toMatch(/id="pricing-(?:pilot|assisted|free|assessments)"/);
    // The footer names the company (No Fries Limited, #675); that is not scarcity wording.
    expect(text.replace(/No Fries Limited/g, 'No Fries')).not.toMatch(/founding|pilot|start[- ]?up|launch|first three|limited|staggered|normally NZ|while places last|offer (?:ends|expires)/i);
});

test('the page makes no round-the-clock or certification claims and never mentions another IT provider', () => {
    expect(text).not.toMatch(/24\s*\/\s*7|24 hours|around the clock|round the clock/i);
    expect(text).not.toMatch(/\bcertified\b|\bcompliant\b|guarantee|\bfounder\b/i);
    expect(text).not.toMatch(/current (?:IT )?provider|existing (?:IT )?provider|your MSP/i);
    expect(text).not.toContain('!');
});

test('pricing text reads on the paper: brown notes, not grey, and no note under 15px', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'managed-it.css'), 'utf8');
    const block = css.slice(css.indexOf('body[data-page="dashboard-pricing"] {'));
    expect(block).toContain('--ink-soft: #261f17;');
    expect(block).toContain('--muted: #4b3a24;');
    expect(css).not.toMatch(/\.(?:it-estimate-note|it-estimate label|pricing-check-badge)[^{]*\{[^}]*font-size: \.(?:8|9[0-2])/);
});

test('direct pricing entries use the shared enquiry campaign handling', () => {
    expect(html).toContain('<script src="/js/enquiry-availability.js" defer></script>');
});

test('the calls to action and Managed IT link go to existing pages', () => {
    const links = [...html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^<]*)<\/a>/g)].map(match => [match[2].trim(), match[1]]);
    expect(links).toEqual(expect.arrayContaining([
        ['Create a free account', '/login?intent=create'],
        ['Talk to us about Managed IT', '/contact.html?service=managed_it']
    ]));
    expect(html).not.toMatch(/href="\/share|\/api\//);
});

test('public pages describe the free dashboard and reply times the same way', () => {
    const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
    const pages = ['index.html', 'pricing.html', 'roadmap.html', 'terms.html', 'privacy.html', 'contact.html'];
    for (const name of ['pricing.html', 'roadmap.html', 'terms.html']) expect([name, read(name).includes('Free dashboard; it doesn’t expire')]).toEqual([name, true]);
    // The homepage says the same thing without repeating "dashboard" (owner decision, 4 Dec 2026).
    expect(read('index.html')).toContain('Free, with no expiry');
    for (const name of pages) {
        const page = read(name);
        // One plain description: no competing "complimentary", "starter period" or "trial" labels for the free dashboard.
        expect([name, /Complimentary|starter period|trial period|Free to start/i.test(page)]).toEqual([name, false]);
    }
    // Reply times are about different things and say which.
    expect(read('contact.html')).toContain('We reply to new enquiries from hello@nofries.nz, usually within one business day.');
    expect(text).toContain('Paid check support is by email during New Zealand business hours. We reply to support requests within two business days.');
    expect(text).toContain('New enquiries through Contact usually get a reply within one business day.');
});

test('narrow phones stack each estimator plan name above its amount (#1076)', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'managed-it.css'), 'utf8');
    const narrow = css.match(/@media \(max-width: 480px\) \{([\s\S]*?)\n\}/)[1];
    expect(narrow).toMatch(/\.it-estimate-bars li \{ grid-template-columns: 1fr;/);
    expect(narrow).toMatch(/\.it-estimate-track \{ grid-row: 3; \}/);
    expect(css).toMatch(/\.it-estimate-name \{ overflow-wrap: normal; word-break: normal; \}/);
});

test('both price lines are named at the top and jump to their sections (phone finding, 5 Dec 2026)', () => {
    const intro = html.match(/<header class="public-roadmap-intro">[\s\S]*?<\/header>/)[0];
    const jump = intro.match(/<nav class="pricing-jump" aria-label="Prices on this page">[\s\S]*?<\/nav>/)[0];
    expect([...jump.matchAll(/href="([^"]+)"/g)].map(match => match[1])).toEqual(['#pricing-managed-it', '#pricing-checks']);
    expect(jump).toMatch(/Managed IT<\/span> <span class="pricing-jump-price">from NZ\$39 \+ GST/);
    expect(jump).toMatch(/Dashboard checks<\/span> <span class="pricing-jump-price">Free/);
    expect(jump).toMatch(/NZ\$9\.90 \+ GST a month/);
});

test('#1134: the Managed IT estimate comes before the plan cards, next to the heading', () => {
    const managed = html.match(/<section class="pricing-hero"[\s\S]*?<\/section>/)[0];
    expect(managed.indexOf('<form class="it-estimate"')).toBeGreaterThan(managed.indexOf('id="pricing-managed-it"'));
    expect(managed.indexOf('<form class="it-estimate"')).toBeLessThan(managed.indexOf('<ul class="managed-it-tiers"'));
});
