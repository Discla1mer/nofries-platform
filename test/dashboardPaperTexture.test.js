'use strict';

// #1117: the signed-in app used flat cream while the public pages use the paper texture.
const fs = require('node:fs');
const path = require('node:path');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('the signed-in dashboard pages put the site paper texture behind the app', () => {
    expect(read('home.css')).toContain('@media screen { body:is([data-page="operator-dashboard"], [data-dashboard-gateway="true"]) .nofries-dashboard { background-image: var(--paper-wash), var(--paper-texture); background-repeat: repeat; } }');
    expect(read('style.css')).toContain('--paper-wash: linear-gradient(');
    expect(read('style.css')).toContain('--paper-texture: url("/images/paper-texture.webp");');
    expect(read('app/dashboard.html')).toContain('<link rel="stylesheet" href="/home.css">');
});

test('muted app text stays darker than the paper-style limit for text on texture', () => {
    // Text on texture uses #261f17 or #4b3a24 or darker; --dashboard-muted must not be lighter.
    const muted = /--dashboard-muted: #([0-9a-f]{6});/.exec(read('app/dashboard.css'))[1];
    const luminance = hex => [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16)).reduce((a, b) => a + b, 0);
    expect(luminance(muted)).toBeLessThanOrEqual(luminance('4b3a24'));
});
