'use strict';

const fs = require('node:fs');
const path = require('node:path');

const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const PRICE = 'from NZ$39 + GST per user / month';

// #876: the sector landings name the offer price beside the offer link
// (Managed IT since 5 Dec 2026, when the 90-day offer was retired).
test.each(['accountants.html', 'law-firms.html'])('%s states the Managed IT price beside the offer link', page => {
    const html = read(page);
    expect(html).toContain('<a class="ad-contact" href="/pricing#pricing-managed-it">Explore No Fries Managed IT</a>: ' + PRICE + '.</p>');
    expect(html.match(/NZ\$/g)).toHaveLength(1);
});

test.each(['accountants.html', 'law-firms.html'])('%s names trust accounts above the Create account button', page => {
    const html = read(page);
    const trust = html.search(/trust account/i), create = html.indexOf('href="/login?intent=create"');
    expect(trust).toBeGreaterThan(-1);
    expect(trust).toBeLessThan(create);
});
