'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { PUBLIC_ROOT_FILES } = require('../lib/publicAssets');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const guide = read('health-records-review.html');

test('the FAQ leads to a public health guide with a separate review for each scenario', () => {
    expect(read('faq.html')).toContain('href="/health-records-review.html"');
    expect(PUBLIC_ROOT_FILES).toContain('health-records-review.html');
    expect(guide).not.toMatch(/<(?:details|summary)\b|\shidden\b/);
    for (const id of ['referral', 'retention']) {
        expect(guide).toContain(`href="#${id}"`);
        expect(guide).toContain(`<section id="${id}"`);
        expect(guide).toContain(`<h2 id="${id}-title">`);
    }
});

test('health privacy notice review includes the commencement boundary, representative and exceptions', () => {
    const notice = guide.split('id="referral"')[1].split('</section>')[0];
    expect(notice).toContain('on or after 1 May 2026');
    expect(notice).toContain('representative');
    expect(notice).toContain('Rule 3A(3)');
    expect(notice).toContain('Rule 3A(4)');
    expect(notice).toContain('privacy.org.nz/assets/Codes-of-Practice-2020/');
});

test('retention prompts concern a provider, the last service and a human review only', () => {
    const retention = guide.split('id="retention"')[1].split('</section>')[0];
    expect(retention).toContain('regulation 4 provider definition');
    expect(retention).toContain('ten-year minimum starts the following day');
    expect(retention).toContain('Schedule a human review');
    expect(retention).toContain('legislation.govt.nz/regulation/public/1996/0343/latest/whole.html');
    expect(guide).not.toMatch(/<form|<input|<textarea|<script|\shref="mailto:|\/api\//i);
});
