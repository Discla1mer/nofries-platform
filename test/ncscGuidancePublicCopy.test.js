'use strict';

// #920: public pages say which NCSC guidance the check is based on, and that two
// of the 16 questions are No Fries additions. The counts follow the published profile.
const fs = require('node:fs');
const path = require('node:path');
const { NCSC_V2_CONTEXT } = require('../api/shared/assessmentEngine/ncscProfileSet');

const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

test('the FAQ names the NCSC document set with counts that match the v2 profile', () => {
    const ids = NCSC_V2_CONTEXT.profile.questions.map(question => question.controlId);
    const standards = ids.filter(id => id.startsWith('NF-NCSC-MCSS-')).length;
    const additions = ids.filter(id => ['NF-NCSC-CC-SU-01', 'NF-NCSC-CC-EM-01'].includes(id)).length;
    const controls = ids.length - standards - additions;
    const faq = read('faq.html');
    const answer = faq.slice(faq.indexOf('id="ncsc-guidance"'), faq.indexOf('<h2>How long does it take?</h2>'));
    expect(answer).toContain(standards + ' of the ' + ids.length + ' questions are adapted from the NCSC’s Minimum Cyber Security Standards');
    expect(answer).toContain('and ' + controls + ' from the NCSC’s Critical Controls');
    expect(answer).toContain('The other ' + additions + ', on supplier access and email protection, are No Fries additions.');
    expect(answer).toContain('not official NCSC questions');
});

test('About and Pricing link to that answer, and no public page says "NCSC-aligned" or "NCSC dashboard"', () => {
    expect(read('about.html')).toContain('href="/faq.html#ncsc-guidance"');
    expect(read('pricing.html')).toContain('href="/faq.html#ncsc-guidance"');
    const pages = fs.readdirSync(path.join(__dirname, '..')).filter(name => name.endsWith('.html'));
    for (const name of pages) {
        const html = read(name);
        expect([name, /NCSC-aligned/.test(html)]).toEqual([name, false]);
        expect([name, /Free NCSC dashboard|NCSC assessment/.test(html)]).toEqual([name, false]);
    }
});

test('#1523: FAQ, About and Pricing spell out NCSC and name the guidance at first use', () => {
    const fullName = 'New Zealand’s National Cyber Security Centre (NCSC)';
    for (const name of ['faq.html', 'about.html', 'pricing.html']) {
        const body = read(name).match(/<body\b[\s\S]*<\/body>/)[0].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
        const first = body.indexOf('NCSC');
        expect([name, first]).toEqual([name, body.indexOf(fullName) + fullName.indexOf('NCSC')]);
        const sentence = body.slice(Math.max(0, first - 200), first);
        expect([name, /Minimum Cyber Security Standards and Critical Controls/.test(sentence)]).toEqual([name, true]);
    }
});
