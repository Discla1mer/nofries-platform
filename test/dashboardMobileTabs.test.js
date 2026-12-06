'use strict';

// #1116: on phones the three workspace tabs sat on two rows, leaving "Services"
// alone. Tabs size to their text, and the narrowest phones share the row equally.
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'app', 'dashboard.css'), 'utf8');

test('phone workspace tabs size to their text instead of a fixed 8rem', () => {
    expect(css).toContain('.dashboard-menu-primary > .dashboard-task { flex-basis: auto; padding-inline: .5rem; }');
    expect(css).not.toContain('.dashboard-menu-primary > .dashboard-task { flex-basis: 8rem; }');
});

test('the narrowest phones keep all workspace tabs on one row', () => {
    expect(css).toContain('@media (max-width: 22.5rem) { .nofries-dashboard .dashboard-mobile-nav .dashboard-menu-primary > .dashboard-task { flex-basis: 0; min-width: 0; } }');
});
