'use strict';

const fs = require('node:fs');
const path = require('node:path');

const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const ids = html => [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
const PAGES = ['index.html', 'roadmap.html', 'pricing.html', 'sample-result.html', 'managed-it.html', 'contact.html', 'privacy.html', 'terms.html', '404.html', 'error.html', 'login.html', 'scope.html', 'report.html'];

test('customer terms are short and keep the New Zealand law points', () => {
    const terms = read('terms.html');
    expect(terms).toMatch(/<h1>Dashboard terms<\/h1>/);
    expect(terms).toContain('Last updated: 10 December 2026');
    // 10 Dec 2026 (Joel): no meta-disclaimers on legal pages.
    expect(terms).not.toMatch(/This page|This is a summary|plain summary/);
    for (const text of [
        'not personal or household use',
        'Consumer Guarantees Act 1993', 'section 43', 'fair and reasonable',
        'Fair Trading Act 1986', 'section 5D', 'sections 9, 12A and 13',
        'standard form small trade contracts', 'Privacy Act 2020', 'earlier valid ISC grants',
        'not an audit', 'never becomes a paid plan by itself', 'Free dashboard; it doesn’t expire'
    ]) expect(terms).toContain(text);
    expect(terms).toContain('New Zealand law applies to these terms and your agreement.');
    // Joel, 8 Dec 2026: the private evaluation workspace terms are retired.
    expect(terms).not.toMatch(/pilot-terms|evaluation workspace/);
    expect(read('pricing.html')).not.toMatch(/pilot-terms|evaluation workspace/);
    expect(terms).toContain('href="/privacy.html"');
    // Joel, 5 Dec 2026: point people to No Fries, never to their existing IT provider.
    expect(terms).not.toMatch(/existing IT|IT provider|IT team/i);
    // Keep it short: the accepted agreement is the contract.
    expect(terms.match(/<main[\s\S]*<\/main>/)[0].replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length).toBeLessThan(300);
});

test('the privacy notice is short and keeps what the Privacy Act needs', () => {
    const privacy = read('privacy.html');
    for (const text of [
        'No Fries Limited', 'Privacy Act 2020', 'principle 12', 'Questions and requests:',
        'for our postal address, email us', 'Without them we can’t give you dashboard access',
        'serious harm', 'as soon as practicable', '20 working days', 'Office of the Privacy Commissioner',
        'New Zealand North', 'Australia East', 'Microsoft Entra External ID', 'Resend', 'OpenAI', 'Meta',
        'may process information outside New Zealand', 'used to train AI', 'The assessment does not use AI',
        'ask to see or correct', 'attach a note'
    ]) expect(privacy).toContain(text);
    expect(privacy).not.toMatch(/existing IT|IT provider/i);
    for (const html of [privacy, read('terms.html')]) {
        expect(html).not.toContain('TODO');
        expect(html).not.toMatch(/still need to confirm|open point/i);
    }
    // 10 Dec 2026 (Joel): bare minimum, plain English, an At a glance table first.
    expect(privacy).toContain('<caption>At a glance</caption>');
    expect(privacy.match(/<main[\s\S]*<\/main>/)[0].replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length).toBeLessThan(700);
});

test('the privacy notice covers each place the product collects personal information', () => {
    const privacy = read('privacy.html');
    // Live assessment change history, evidence uploads and action owners.
    expect(privacy).toContain('who changed an answer, from what, to what, and when');
    expect(privacy).toContain('If you upload evidence files');
    expect(privacy).toContain('scans them for malware');
    expect(privacy).toContain('Deleted data, including uploaded files, can remain in backups and recoverable versions for a limited time.');
    expect(privacy).toContain('never an email address');
    // Meta lead forms link here.
    expect(privacy).toContain('If you fill in a No Fries lead form on Facebook or Instagram');
    // Service emails and anonymous totals.
    expect(privacy).toContain('unsubscribing is permanent');
    expect(privacy).toContain('eligible for deletion after 90 days, unless we still need to reply to you');
    expect(privacy).toContain('anonymous daily totals');
    // Anchors other pages link to.
    for (const id of ['requests', 'share-links', 'retention', 'indirect-collection']) expect(privacy).toContain(`id="${id}"`);
});

test('public Terms labels open the customer terms, and legal in-page links resolve', () => {
    for (const name of PAGES) {
        const html = read(name);
        for (const match of html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
            const text = match[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
            if (text === 'Terms') expect(match[1]).toBe('/terms.html');
        }
    }
    for (const name of ['privacy.html', 'terms.html']) {
        const html = read(name);
        const anchors = ids(html);
        expect(new Set(anchors).size).toBe(anchors.length);
        expect(html.match(/<h1\b/g)).toHaveLength(1);
        for (const href of html.matchAll(/\bhref="#([^"]+)"/g)) expect(anchors).toContain(href[1]);
    }
});

test('the privacy notice describes dashboard contact requests and their retention (#409)', () => {
    const privacy = read('privacy.html');
    expect(privacy).toContain('If you ask us to contact you from your dashboard, we record the request (your organisation, your sign-in, the topic and the date)');
    expect(privacy).toContain('Contact requests: 24 months.');
    expect(privacy).toContain('Last updated: 12 December 2026.');
});

// #1495: the notice names who sends the sign-up code, and the unsubscribe claim covers only our own emails.
test('the privacy notice names the sender of sign-up codes', () => {
    const privacy = read('privacy.html');
    expect(privacy).toContain('Microsoft sends your sign-up and sign-in codes from account-security-noreply@accountprotection.microsoft.com.');
    expect(privacy).toContain('Our own account and reminder emails each have an unsubscribe link');
    expect(privacy).not.toContain('Account and reminder emails. Each has an unsubscribe link');
});

test('the privacy notice states New Zealand storage and the Australian sign-in identity exactly (NZ move, 28 Nov 2026)', () => {
    const privacy = read('privacy.html');
    expect(privacy).toContain('Microsoft Azure New Zealand North. Sign-in identity in Australia.');
            expect(privacy).not.toMatch(/all (?:your |customer )?data/i);
    const home = read('index.html');
    // #789 (owner approved 30 Nov 2026): the landing names both regions by data type.
    expect(home).toContain('Your answers are stored in New Zealand. Your sign-in email is handled by Microsoft in Australia.');
    expect(home).not.toMatch(/all (?:your |customer )?data is stored/i);
});

// #875: the notice says the share link shows scores, not answers, and can be revoked.
test('the shared summary links section matches what the service stores and counts', () => {
    const section = read('privacy.html').match(/<section id="share-links">([\s\S]*?)<\/section>/);
    expect(section).not.toBeNull();
    for (const sentence of ['does not show answers or who answered', 'work out which are not', 'until it expires (at most a year) or an admin revokes it',
        'We count how often it is opened.', 'removed when the account is reset or deleted']) expect(section[1]).toContain(sentence);
    expect(read('api/shared/shareLinks/sharePage.js')).toContain('Link previews that GET the page do count as views.');
});
