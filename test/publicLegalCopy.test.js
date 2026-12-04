'use strict';

const fs = require('node:fs');
const path = require('node:path');

const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const ids = html => [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
const PAGES = ['index.html', 'roadmap.html', 'pricing.html', 'sample-result.html', 'managed-it.html', 'contact.html', 'privacy.html', 'terms.html', 'pilot-terms.html', '404.html', 'error.html', 'login.html', 'scope.html', 'report.html'];

test('customer terms stay separate from pilot terms and keep the operative limits', () => {
    const terms = read('terms.html');
    const pilot = read('pilot-terms.html');
    expect(terms).toMatch(/<h1>Dashboard terms<\/h1>/);
    expect(terms).toContain('Last updated: 11 November 2026');
    expect(terms).toContain('does not replace or vary them');
    for (const text of [
        'Consumer Guarantees Act 1993', 'section 43', 'fair and reasonable',
        'Fair Trading Act 1986', 'section 5D', 'sections 9, 12A and 13',
        'standard form small trade contracts', 'Contract and Commercial Law Act 2017',
        'Privacy Act 2020', 'earlier valid ISC grants', 'not an independent audit',
        'never turns into paid access automatically', 'Free dashboard; it doesn’t expire', 'give a new indemnity, warranty or personal guarantee',
        'Nothing in a dashboard assessment automatically sends a proposal or creates a CRM commitment'
    ]) expect(terms).toContain(text);
    expect(terms).toContain('href="/pilot-terms.html"');
    expect(terms).not.toContain('tenant-controlled endpoint');
    expect(pilot).toContain('configured tenant-controlled endpoint');
    expect(pilot).toContain('Nothing in a dashboard assessment automatically sends a proposal or creates a CRM commitment');
    expect(terms).toContain('New Zealand law governs these terms and your agreement.');
    expect(pilot).toContain('New Zealand law governs these pilot workspace terms');
    expect(pilot).toContain('does not create a production service commitment');
    expect(pilot).toContain('staff sales scoping workspace');
});

test('the privacy notice keeps operative disclosures and states facts plainly', () => {
    const privacy = read('privacy.html');
    for (const text of [
        'No Fries Limited', 'Privacy Act 2020', 'Information Privacy Principles', 'principle 12',
        'serious harm', 'as soon as practicable', '20 working days', 'Office of the Privacy Commissioner',
        'New Zealand North', 'Australia East', 'do not sell', 'use it to train AI',
        'manual assessment does not use AI', 'approximate cost', 'which model replied',
        'not to store response objects', 'fixed rules in the No Fries application',
        'cannot be read by website scripts', '90 days', '180 days', '365 days', '30 days',
        'no automatic deletion timer', 'Microsoft Entra', 'Resend', 'OpenAI', 'Power Automate',
        'No public subscription billing is active', 'one-way keyed identifier',
        'Privacy questions and requests go to', 'For our postal address, email us',
        'Your accepted agreement sets how long dashboard accounts, assessments and acceptance records are kept',
        'may process information outside New Zealand'
    ]) expect(privacy).toContain(text);
    // Customer pages state what is true, without public placeholders or a list of open gaps.
    for (const html of [privacy, read('terms.html')]) {
        expect(html).not.toContain('TODO');
        expect(html).not.toMatch(/still need to confirm|open point|not (?:yet )?(?:stated|published) on this page yet/i);
    }
    expect(privacy).not.toContain('id="open-points"');
    expect(privacy).not.toContain('HttpOnly');
    expect(privacy).not.toContain('deterministic application logic');
    expect(privacy).not.toContain('structured tool calls');
    expect(privacy).not.toContain('token count');
});

test('the privacy notice describes service emails and action-owner names as the code handles them', () => {
    const privacy = read('privacy.html');
    const section = privacy.match(/<section id="service-emails">([\s\S]*?)<\/section>/);
    expect(section).not.toBeNull();
    for (const text of ['four kinds of service email', 'about 7 days later', 'about 90 days after', 'Resend delivers them',
        'do not greet you by name', 'do not contain your answers, gap titles, results or scores',
        'Resend’s message id', 'how many gaps it found', 'does not hold the text of the email or your email address',
        'stops that type of email', 'one-click unsubscribe', 'Unsubscribing is permanent']) expect(section[1]).toContain(text);
    expect(privacy).toContain('names you enter as action owners in your improvement plan');
    expect(privacy).toContain('cannot be an email address');
    expect(privacy).toContain('stay in the improvement plan’s history for as long as the plan record is kept');
    expect(privacy).toContain('Resend delivers signup codes and service emails');
    expect(privacy.indexOf('id="service-emails"')).toBeLessThan(privacy.indexOf('id="staff-workspaces"'));
});

test('the privacy notice keeps staff and service-workspace detail collapsed below the customer notice', () => {
    const privacy = read('privacy.html');
    const staff = privacy.match(/<details class="legal-staff" id="staff-workspaces">([\s\S]*?)<\/details>/);
    expect(staff).not.toBeNull();
    expect(staff[0]).not.toMatch(/<details[^>]*\sopen\b/);
    expect(staff[1]).toMatch(/^\s*<summary><h2>Staff and Managed IT service workspaces<\/h2><\/summary>/);
    // Internal tooling and prospect retention live only inside the collapsed section.
    for (const text of ['CRM handoff', 'Power Automate', 'raw prospect conversation messages', 'detailed AI observability events']) {
        expect(staff[1]).toContain(text);
        expect(privacy.replace(staff[0], '')).not.toContain(text);
    }
    // Every customer section comes first.
    for (const id of ['who', 'storage', 'sharing', 'retention', 'requests']) {
        expect(privacy.indexOf(`id="${id}"`)).toBeLessThan(privacy.indexOf('id="staff-workspaces"'));
    }
    expect(read('style.css')).toMatch(/body\.legal-page \.legal-staff > summary \{[^}]*min-height: 44px;/);
});

test('public Terms labels open the customer terms, and legal in-page links resolve', () => {
    for (const name of PAGES) {
        const html = read(name);
        for (const match of html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
            const text = match[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
            if (text === 'Terms') expect(match[1]).toBe('/terms.html');
        }
    }
    for (const name of ['privacy.html', 'terms.html', 'pilot-terms.html']) {
        const html = read(name);
        const anchors = ids(html);
        expect(new Set(anchors).size).toBe(anchors.length);
        expect(html.match(/<h1\b/g)).toHaveLength(1);
        for (const href of html.matchAll(/\bhref="#([^"]+)"/g)) expect(anchors).toContain(href[1]);
    }
});

test('the privacy notice describes anonymous funnel totals in the visitor tracking section', () => {
    const section = read('privacy.html').match(/<section id="tracking">([\s\S]*?)<\/section>/);
    expect(section).not.toBeNull();
    for (const text of ['anonymous daily totals', 'home page visits', 'signups started', 'signup codes confirmed',
        'first answers in an assessment', 'assessments submitted', 'results viewed', 'contact enquiries sent',
        'only a date, the step and a number', 'No identifiers, cookies or IP addresses are stored',
        'are not used to identify you or your organisation',
        'If your browser sends a Global Privacy Control or Do Not Track signal, your visit is not counted.']) expect(section[1]).toContain(text);
    expect(section[1]).not.toContain('cannot be linked to you');
    // #784: totals by ad campaign name are disclosed before they can be switched on.
    expect(section[1]).toContain('If you arrive from one of our ads, some totals are also kept under the campaign name in the ad’s link (its source, medium and name); a campaign total is only a date, the step, the campaign name and a number.');
    const privacy = read('privacy.html');
    expect(privacy).toContain('It is kept only in that browser tab. It is sent with the form and, when enabled, with the anonymous totals described under Website visitor tracking. No cookie or advertising click ID is stored.');
    expect(privacy).not.toContain('until you send the form, and no cookie');
});

test('the privacy notice describes dashboard contact requests and their retention (#409)', () => {
    const privacy = read('privacy.html');
    const section = privacy.match(/<section id="contact-requests">([\s\S]*?)<\/section>/);
    expect(section).not.toBeNull();
    expect(section[1]).toContain('If you ask No Fries to contact you from your dashboard, we record the request (your organisation, your sign-in, the topic and the date). No Fries staff use your sign-in email address and a summary of your results to contact you about it. We don’t use it for marketing. We keep contact requests for 24 months.');
    expect(privacy).toContain('<li><a href="#contact-requests">Contact requests</a></li>');
    expect(privacy).toContain('Last updated: 4 December 2026.');
    expect(privacy.indexOf('id="contact-requests"')).toBeLessThan(privacy.indexOf('id="staff-workspaces"'));
});

test('the privacy notice states New Zealand storage and the Australian sign-in identity exactly (NZ move, 28 Nov 2026)', () => {
    const privacy = require('node:fs').readFileSync(require('node:path').join(__dirname, '../privacy.html'), 'utf8');
    expect(privacy).toContain('your assessment data is stored in New Zealand');
    expect(privacy).toContain('Microsoft Entra External ID keeps your sign-in identity in Australia.');
    expect(privacy).toContain('stay in Azure Australia East until 5 December 2026 and are then deleted');
    expect(privacy).not.toMatch(/access-control records (?:are in|use) private Azure Storage in Australia East/);
    expect(privacy).not.toMatch(/all (?:your |customer )?data/i);
    const home = require('node:fs').readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
    // #789 (owner approved 30 Nov 2026): the landing names both regions by data type.
    expect(home).toContain('Your answers are stored in New Zealand. Your sign-in email is handled by Microsoft in Australia.');
    expect(home).not.toMatch(/all (?:your |customer )?data is stored/i);
});

// #875: the notice says what the share-link code does: a frozen copy, kept
// after expiry or revoke, opens counted (previews included), who can do what.
test('the shared summary links section matches what the service stores and counts', () => {
    const privacy = read('privacy.html');
    const section = privacy.match(/<section id="share-links">([\s\S]*?)<\/section>/);
    expect(section).not.toBeNull();
    for (const sentence of [
        'The summary is a copy taken when the link is created and does not change if you submit again later.',
        'so a reader who knows the framework can work out which controls are not.',
        'Any member of the organisation can see its list of links; only admins can create or revoke one.',
        'We count each time the link is opened, including automatic previews made by chat and social apps, and keep the time it was last opened.',
        'To limit repeated requests we hold the visitor’s network address in memory for a short time; it is not saved with the link or in our database.',
        'The copy is kept after the link expires or is revoked, and is removed when the account is reset or deleted.'
    ]) expect(section[1]).toContain(sentence);
    expect(section[1]).not.toContain('Links are removed when the account is reset or deleted.');
    const service = read('api/shared/shareLinks/shareLinksService.js'), page = read('api/shared/shareLinks/sharePage.js');
    expect(service).toContain('last_viewed_at');
    expect(page).toContain('Link previews that GET the page do count as views.');
});

test('the privacy notice names one provider for the No Fries signup code (#916)', () => {
    const privacy = read('privacy.html');
    const glance = privacy.match(/<li><strong>Where it is stored:<\/strong>[\s\S]*?<\/li>/)[0];
    expect(glance).not.toMatch(/Entra[^.]*sends your verification code/);
    expect(glance).toContain('Resend emails No Fries signup codes');
    expect(privacy).toContain('When enabled, Resend delivers the requested code.');
    expect(privacy).toContain('When enabled, Resend delivers signup codes and service emails.');
});
