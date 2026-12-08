'use strict';

// #1130: since #991 sign-up creates business accounts only and No Fries sets up
// consultant accounts. The FAQ must not send advisers to a sign-up option that is gone.
const fs = require('node:fs');
const path = require('node:path');

test('the FAQ sends advisers to No Fries for a consultant account, not to a sign-up option', () => {
    const faq = fs.readFileSync(path.join(__dirname, '..', 'faq.html'), 'utf8');
    const answer = faq.slice(faq.indexOf('I advise several businesses'), faq.indexOf('<h2>How do I talk to someone?</h2>'));
    expect(answer).not.toMatch(/consultant option|when you sign up/i);
    expect(answer).toContain('Public sign-up creates an account for one business');
    expect(answer).toContain('staff-managed consultant account');
    expect(answer).toContain('Once client setup is available');
    expect(answer).toContain('Add your first client');
    expect(answer).toContain('their organisation’s schedule and dashboard terms');
    expect(answer).toContain('href="/contact.html"');
});
