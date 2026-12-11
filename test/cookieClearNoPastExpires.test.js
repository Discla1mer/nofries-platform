'use strict';

// #1547: Azure Static Web Apps fronts nofries.nz and drops any Set-Cookie with
// a past Expires date, so a sign-out or competing-session clear that carries
// one never reaches the browser. Clears must use Max-Age=0 only.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SOURCES = ['api', 'lib'];
const PAST_EXPIRES = /Expires=(?:Thu, 01 Jan 1970|[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} 19\d\d)/;

function sourceFiles(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(full);
        return entry.name.endsWith('.js') ? [full] : [];
    });
}

test('no cookie clear in server code carries a past Expires date', () => {
    const files = [...SOURCES.flatMap(dir => sourceFiles(path.join(ROOT, dir))), path.join(ROOT, 'server.js')];
    const offenders = files.filter(file => PAST_EXPIRES.test(fs.readFileSync(file, 'utf8')))
        .map(file => path.relative(ROOT, file));
    expect(offenders).toEqual([]);
});

test('competing sign-in and sign-out clears use Max-Age=0 without Expires', () => {
    const runtime = fs.readFileSync(path.join(ROOT, 'api/shared/dashboardRuntimeHandlers.js'), 'utf8');
    expect(runtime).toContain('`${name}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`');
    const auth = fs.readFileSync(path.join(ROOT, 'api/shared/browserAuth.js'), 'utf8');
    expect(auth).toContain('return `${name}=; Path=/; HttpOnly; Secure; SameSite=${sameSite}; Max-Age=0`;');
});
