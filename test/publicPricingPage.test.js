'use strict';

const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'pricing.html'), 'utf8');
const text = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|\s+/g, ' ');
const headings = [...html.matchAll(/<h2 id="([^"]+)"/g)].map(match => match[1]);

test('the pricing page shows the plans in the agreed order', () => {
    expect(headings).toEqual(['pricing-free', 'pricing-pilot', 'pricing-assisted', 'pricing-assessments', 'pricing-support', 'pricing-managed-it', 'endpoint-offer', 'pricing-start']);
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain('<link rel="canonical" href="https://nofries.nz/pricing">');
    expect(html).toContain('<a class="skip-link" href="#main-content">Skip to content</a>');
});

test('every non-zero price says + GST', () => {
    const prices = [...text.matchAll(/NZ\$(\d[\d,]*(?:\.\d+)?)(.{0,6})/g)];
    // The price path repeats some headline figures, so compare each price's first appearance.
    expect([...new Set(prices.map(match => match[1]))]).toEqual(['0', '1,250', '350', '59', '99', '139', '750', '20', '125', '30.04']);
    for (const [whole, amount, after] of prices) {
        if (amount !== '0') expect([whole, after.startsWith(' + GST')]).toEqual([whole, true]);
    }
    expect(text).toContain('No card needed.');
});

test('managed security and the assisted plan carry their agreed terms', () => {
    for (const phrase of ['NZ$1,250 + GST for 90 days', 'Invoiced upfront', 'You can enquire at any time',
        'We go through your NCSC gap analysis with you', 'We help you improve your score over the three months', 'Two month-end reviews', 'give your board or insurer',
        'feedback, a case study and a reference', 'From NZ$350 + GST a month', 'A quarterly review', 'Up to 1 hour of help a month',
        'If you choose the assisted plan, we credit your 90-day managed security fee to it', 'no automatic renewal', 'New Zealand business hours', 'reply to support requests within two business days',
        'does not include incident response', 'Managed IT is priced separately']) {
        expect([phrase, text.toLowerCase().includes(phrase.toLowerCase())]).toEqual([phrase, true]);
    }
});

test('the managed security offer has no launch, scarcity or offer-expiry language', () => {
    // The footer names the company (No Fries Limited, #675); that is not scarcity wording.
    expect(text.replace(/No Fries Limited/g, 'No Fries')).not.toMatch(/founding|pilot|start[- ]?up|launch|first three|limited|staggered|normally NZ|while places last|offer (?:ends|expires)/i);
});

test('the page offers no self-serve plan and makes no round-the-clock or certification claims', () => {
    expect(html).toContain('id="paid-assessment-price">Ask us for current pricing.');
    expect(text).not.toMatch(/self[- ]serve|self-service plan/i);
    expect(text).not.toMatch(/24\s*\/\s*7|24 hours|around the clock|round the clock/i);
    expect(text).not.toMatch(/\bcertified\b|\bcompliant\b|guarantee|\bfounder\b/i);
    expect(text).not.toContain('!');
});

test('direct pricing entries use the shared enquiry campaign handling', () => {
    expect(html).toContain('<script src="/js/enquiry-availability.js" defer></script>');
});

test('the calls to action and Managed IT link go to existing pages', () => {
    const links = [...html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^<]*)<\/a>/g)].map(match => [match[2].trim(), match[1]]);
    expect(links).toEqual(expect.arrayContaining([
        ['Create a free account', '/login?intent=create'],
        ['Ask about 90-day managed security', '/contact.html?service=managed_security_90'],
        ['Managed IT', '/managed-it.html']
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
    expect(text).toContain('Paid-plan support is by email during New Zealand business hours. We reply to support requests within two business days.');
    expect(text).toContain('New enquiries through Contact usually get a reply within one business day.');
});
