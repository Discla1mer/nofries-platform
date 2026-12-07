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

// Joel, 7 Dec 2026: on phones the header, account buttons and a wrapping page grid filled the
// first screen. Pages now sit in one sideways row, Account sits in the header row, and the
// open page's tab is scrolled into view.
const shell = fs.readFileSync(path.join(__dirname, '..', 'api', 'shared', 'protectedAssets', 'dashboardShell.js'), 'utf8');
const phone = css.slice(css.indexOf('/* Phones (Joel, 7 Dec 2026)'));

test('phone pages are one sideways row of tabs with headings kept for screen readers', () => {
    expect(phone).toMatch(/\.dashboard-mobile-nav \{\s*flex-wrap: nowrap;[^}]*overflow-x: auto;/);
    expect(phone).toContain('.dashboard-mobile-nav :is(.dashboard-menu-primary, .dashboard-menu-other) { display: contents; }');
    expect(phone).toMatch(/\.dashboard-mobile-nav \.dashboard-eyebrow \{\s*position: absolute; width: 1px; height: 1px;/);
    expect(phone).toMatch(/\.dashboard-mobile-nav \.dashboard-task \{[^}]*white-space: nowrap;[^}]*min-height: 44px|min-height: 44px;[^}]*white-space: nowrap;/);
});

test('phone Account sits in the header row and shows who is signed in only when open', () => {
    expect(phone).toContain('#dashboardStatusPanel { display: contents; }');
    expect(phone).toMatch(/#dashboardAccountMenu \{\s*position: absolute; z-index: 6; top: calc\(-3\.5rem \+ 6px\)/);
    expect(phone).toContain('#dashboardAccountMenu:has(> #dashboardAccountToggle[aria-expanded="false"]) > .dashboard-account-identity { display: none; }');
    // A visible access warning keeps the stacked layout.
    expect(phone).toContain(':not(:has(#dashboardStatus[data-access-warning]))');
});

test('the open page tab is scrolled into view in the phone row', () => {
    expect(shell).toContain('function revealCurrentTab(attempt = 0)');
    // A deep link mounts before the dashboard is visible: retry until the row has a width.
    expect(shell).toMatch(/groups\.clientWidth === 0[\s\S]*requestAnimationFrame\(\(\) => \{ if \(active\(\)\) revealCurrentTab\(attempt \+ 1\)/);
    expect(shell).toMatch(/revealCurrentTab\(\);\s*\}\s*\/\/ Phones show the pages/);
});
