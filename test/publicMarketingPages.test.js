'use strict';

const fs = require('node:fs');
const path = require('node:path');

const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const roadmap = read('roadmap.html');
const css = read('home.css');
const visible = html => html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('the homepage reassurance matches the page sans text', () => {
    const block = css.slice(css.indexOf('.homepage-reassurance {'), css.indexOf('}', css.indexOf('.homepage-reassurance {')));
    expect(block).toContain('font-family: var(--font-sans)');
    expect(block).toContain('font-size: 1rem');
    expect(block).toContain('color: var(--ink)');
    expect(block).not.toMatch(/font-serif|italic/);
    const reading = css.slice(css.indexOf('.homepage-reassurance, .homepage-assessment-note'));
    expect(reading.slice(0, reading.indexOf('}'))).toContain('font-size: 1rem');
});

test('the roadmap keeps service summaries distinct from planned reports', () => {
    expect(roadmap).toContain('Managed IT is a separate service from the dashboard.');
    expect(fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8')).not.toMatch(/three improvements/i);
    expect(roadmap).not.toMatch(/fix three gaps with you|three improvements we own/i);
    // 5 Dec 2026: the assessment report download is switched on (receipt 7434811946), so it is a Done item.
    expect(roadmap).toContain('<h3>Download your assessment report</h3>');
    expect(roadmap).toContain('href="/pricing.html#pricing-managed-it"');
    expect(roadmap).not.toMatch(/audit-ready|SOC 2 audit/);
});
