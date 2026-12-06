'use strict';

// #1121: the status heading takes focus on load so screen readers announce it.
// No focus box on load; the skip link still lands there with a visible ring.
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'home.css'), 'utf8');

test('the dashboard status heading shows no focus box on page load', () => {
    expect(css).toContain('#dashboardHeading:focus:not(:target) { outline: none; }');
});

test('the skip link still lands on the heading with a visible ring', () => {
    expect(css).toContain('#dashboardHeading:target:focus { outline: 3px solid #261f17; outline-offset: 4px; }');
    const html = fs.readFileSync(path.join(__dirname, '..', 'app', 'dashboard.html'), 'utf8');
    expect(html).toContain('href="#dashboardHeading"');
});
