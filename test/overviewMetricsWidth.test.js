'use strict';

// #1118: the Overview has two metric cards. They share the width equally at every
// size, and on wide screens they and the NCSC function rings use the full width.
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'app', 'dashboard.css'), 'utf8');

test('the two metric cards get two equal columns, not three', () => {
    expect(css).toContain('.picture-metrics { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));');
});

test('on wide screens the metric cards and function rings span the full width', () => {
    expect(css).toContain('.organisation-picture > .picture-metrics { grid-column: 1 / -1; grid-template-columns: repeat(2, minmax(0, 1fr)); margin-top: 0; }');
    expect(css).toContain('.organisation-picture > .picture-domains { grid-column: 1 / -1; margin-top: 0; }');
});
