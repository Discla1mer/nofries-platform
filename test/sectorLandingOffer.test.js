'use strict';

const fs = require('node:fs');
const path = require('node:path');

const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const PRICE = 'NZ$1,250 + GST once';

// #876: the sector landings name the 90-day price beside the offer link, and
// it is the figure the pricing page gives for the same offer.
test.each(['accountants.html', 'law-firms.html'])('%s states the 90-day price beside the offer link', page => {
    expect(read('pricing.html')).toContain('<span class="price-path-cost">' + PRICE + '</span>');
    const html = read(page);
    expect(html).toContain('<a class="ad-contact" href="/pricing#pricing-pilot">Explore the 90-day managed security offer</a>: ' + PRICE + '.</p>');
    expect(html.match(/NZ\$/g)).toHaveLength(1);
});

test.each(['accountants.html', 'law-firms.html'])('%s names trust accounts above the Create account button', page => {
    const html = read(page);
    const trust = html.search(/trust account/i), create = html.indexOf('href="/login?intent=create"');
    expect(trust).toBeGreaterThan(-1);
    expect(trust).toBeLessThan(create);
});
