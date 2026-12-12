'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { PUBLIC_ROOT_FILES } = require('../lib/publicAssets');
const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const html = read('pricing.html');
const section = html.match(/<section aria-labelledby="pricing-checks"[\s\S]*?<\/section>/)[0];
const text = section.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const ISO_LIMIT = 'The ISO 27001 readiness self-assessment is not certification. For accredited certification, use an accredited certification body.';

test('public paid assessment copy states one NZ$9.90 monthly price for both checks', () => {
    expect(text).toContain('Paid readiness assessments cost NZ$9.90 + GST a month per organisation.');
    expect(text).not.toMatch(/19\.80|a month each/);
    expect(text).toContain('We send one monthly invoice, then our team grants access for your organisation. No payment card is needed.');
    expect(text).toContain(ISO_LIMIT);
    expect(text).not.toMatch(/one plan|no per-framework charge|90-day|NZ\$99\b|NZ\$990/i);
    expect(text).not.toMatch(/planned|not available yet|will be published|\bquarters?\b|\bFY\d{2}\b/i);
    expect(text).not.toMatch(/\b(?:certified|compliant|audit)\b/i);
    expect(text).toContain('request the paid assessments');
});

test('Help and All checks point to the public price and identify the free local checks', () => {
    const help = read('help.html');
    expect(text).toContain('Essential Eight ML1 (Maturity Level 1), NZ Privacy and AU Privacy self-checks');
    expect(text).toContain('open All checks in your dashboard and choose Request access');
    expect(help).toMatch(/Free self-checks[\s\S]*Essential Eight ML1[\s\S]*NZ Privacy[\s\S]*AU Privacy/);
    expect(help).toContain('NIST CSF 2.0, ISO 27001 and Health Level 2 readiness checks');
    expect(help).toContain('href="/pricing.html#pricing-checks"');
    expect(help).not.toContain('NZ$9.90');
    expect(help).toContain('Privacy registers for mapping personal information and tracking requests need the paid plan');
    const dashboard = read('api/shared/protectedAssets/dashboardShell.js');
    expect(dashboard).toContain('/pricing.html#pricing-checks');
    expect(dashboard).not.toContain('NZ$9.90');
    expect(dashboard).not.toMatch(/NZ\$990|Invoice plan for|Choose a plan/);

});

test('no public page still says the paid assessments are planned or unpriced', () => {
    for (const file of PUBLIC_ROOT_FILES.filter(name => name.endsWith('.html'))) {
        const page = read(file);
        expect([file, /readiness self-assessments are planned|Prices will be published|Planned paid assessments/i.test(page)]).toEqual([file, false]);
    }
    // Earlier links to the planned item still land on the now-Done paid item.
    expect(read('roadmap.html')).toMatch(/<article data-roadmap-item="paid-assessments" id="roadmap-planned"/);
});
