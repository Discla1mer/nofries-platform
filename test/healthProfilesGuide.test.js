'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { PUBLIC_ROOT_FILES } = require('../lib/publicAssets');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const page = read('health-profiles.html');

test('the homepage health link leads to the registered public guide', () => {
    expect(read('index.html')).toContain('href="/for/health"');
    expect(read('health.html')).toContain('href="/health-profiles.html"');
    expect(PUBLIC_ROOT_FILES).toContain('health-profiles.html');
    expect(page).toContain('href="/health-records-review.html"');
    expect(PUBLIC_ROOT_FILES).toContain('health-records-review.html');
});

test('manual profiles open independently of an assessment and cite their own editions', () => {
    const profiles = [...page.matchAll(/<details [^>]*name="health-profile" id="([^"]+)">([\s\S]*?)<\/details>/g)];
    expect(profiles.map(match => match[1])).toEqual(['micro-small', 'supplier']);
    expect(profiles[0][2]).toMatch(/at least two/);
    expect(profiles[0][2]).toContain('HISO 10029.2:2023');
    expect(profiles[0][2]).toContain('HMS18');
    expect(profiles[1][2]).toContain('HISO 10029.4:2025');
    expect(profiles[1][2]).toContain('subcontractors');
    expect(page).toContain('Compare all Health NZ framework segments');
});

test('the free guide offers read-only text and ordinary links', () => {
    expect(page).not.toMatch(/<(?:form|input|textarea|script|iframe)\b|\son\w+=|\/api\//i);
    for (const [, url] of page.matchAll(/href="(https:[^"]+)"/g)) {
        expect(['static.info.content.health.nz', 'www.healthnz.govt.nz', 'creativecommons.org']).toContain(new URL(url).hostname);
    }
});
