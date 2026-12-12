'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Joel, 10 Dec 2026: the site is for New Zealand organisations of any size, so
// customer-facing copy never calls them small, SMEs or small and medium.
// The NCSC report title and the official Health NZ and OAIC terms are names, not our copy.
const root = path.join(__dirname, '..');
const pages = fs.readdirSync(root).filter(name => name.endsWith('.html') && !name.startsWith('fictional-'));
const files = [...pages, 'api/shared/protectedAssets/dashboardShell.js', 'api/shared/protectedAssets/ncscQuestionnaire.js',
    'api/shared/nofriesCatalogue.js'];
const allowed = /NCSC SME Cyber Security Behaviour Tracker|SME-Cyber-Security-Behaviour-Tracker|Micro[- ]to[- ]Small|Micro or small health organisation|nz-ncsc-mcss-2025-v3-sme/gi;
const banned = /small[- ](?:and medium|business|firm|organisation)|\bSMEs?\b|\bSMBs?\b|mid-sized|medium-sized/i;

test.each(files)('%s has no small-business wording', name => {
    const text = fs.readFileSync(path.join(root, name), 'utf8').replace(allowed, '');
    expect([name, text.match(banned)?.[0] || null]).toEqual([name, null]);
});

test.each(['about.html', 'managed-it.html', 'supplier-questionnaire.html'])(
    '%s describes the work without sizing the customer or assuming an IT provider', name => {
        const html = fs.readFileSync(path.join(root, name), 'utf8');
        expect(html).not.toMatch(/\b(?:big|large|small) (?:customers?|businesses|organisations?)\b|organisations? of any size/i);
        expect(html).not.toMatch(/\bIT providers?\b|\b(?:existing|current) IT team\b/i);
    }
);
