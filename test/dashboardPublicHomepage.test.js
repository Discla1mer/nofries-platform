'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const vm = require('node:vm');
// The repository uses Jest; the same focused tests also run without dependencies.
const test = typeof globalThis.test === 'function' ? globalThis.test : require('node:test');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'home.css'), 'utf8');
const controller = fs.readFileSync(path.join(root, 'js', 'home.js'), 'utf8');
const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);

test('public identity and metadata lead with the standalone Dashboard', () => {
    assert.match(html, /<title>No Fries \| Dashboard\. Managed IT\.<\/title>/);
    assert.match(html, /data-product="dashboard"/);
    assert.match(html, /property="og:title" content="No Fries \| Dashboard\. Managed IT\."/);
    assert.equal((html.match(/<h1\b/g) || []).length, 1);
    // The lockup sits in the header (top left); the hero starts with the headline.
    assert.ok(html.indexOf('<p class="homepage-lockup">') < html.indexOf('<nav aria-label="Main navigation">'));
    assert.equal(html.split('class="homepage-lockup"').length - 1, 1);
    // The original No Fries logo (sign and banner) is the lockup; its alt text names the business.
    assert.match(html, /<p class="homepage-lockup"><img class="lockup-logo" src="\/images\/nofries-mark-large\.webp" width="640" height="662" alt="No Fries"><\/p>/);
    assert.doesNotMatch(html, /lockup-tagline/);
    assert.match(html, /<h1 id="home-title" class="homepage-headline">Know where your business stands on cyber security in about 15 minutes\.<\/h1>/);
    assert.match(html, /A free check for New Zealand organisations, based on guidance from New Zealand’s National Cyber Security Centre \(NCSC\)\./);
    assert.match(html, /Free, with no expiry · No card required/);
    // "Dashboard" is not repeated in the public content.
    assert.equal((html.match(/<div id="gatewayPublic">[\s\S]*$/)[0].replace(/<[^>]*>/g, ' ').match(/dashboard/gi) || []).length, 0);
    // Signed out, the lockup replaces the small brand; signed in, the small brand returns.
    assert.match(css, /body\[data-page="dashboard-home"\]:has\(#gatewayPublic:not\(\[hidden\]\)\) \.site-header > \.brand \{ display: none; \}/);
    assert.match(css, /body\[data-page="dashboard-home"\]:has\(#gatewayPublic\[hidden\]\) \.site-header > \.homepage-lockup \{ display: none; \}/);
    assert.doesNotMatch(html, /Free to start|trial/i);
    assert.equal((html.match(/Understand your IT and cyber security and see where the gaps are\./g) || []).length, 2);
    assert.doesNotMatch(html, /in real time|continuous monitoring|automatically updated/i);
    // The hero screenshot carries no caption (owner decision, 4 Dec 2026).
    assert.doesNotMatch(html, /fictional business|<figcaption/);
    assert.match(html, /Your results reflect the answers you provide\./);
    assert.doesNotMatch(html, /Built from the assessment answers you submit; update them as your IT changes\./);
    assert.doesNotMatch(html, /Automatic updates and connected data feeds are planned\. Managed IT and advisory services are optional\./);
});

test('release identifiers are shown under the footer without a disclosure', () => {
    for (const page of ['index.html', 'managed-it.html']) {
        const source = fs.readFileSync(path.join(root, page), 'utf8');
        assert.doesNotMatch(source, /About this site|<details class="site-details">/);
        assert.match(source, /<p class="site-release" id="site-version"><!-- FRONTEND_RELEASE_INFO --><\/p>/);
        assert.doesNotMatch(source, /<summary>Site version<\/summary>/);
    }
});

test('account creation and login have distinct entries and availability is explicit', () => {
    assert.match(html, /id="dashboardSignIn" href="\/login" hidden>Sign up \/ Sign in/);
    assert.doesNotMatch(html, /id="organisation-form"/);
    const accountCard = html.match(/<div class="homepage-actions"[\s\S]*?<\/div>/)[0];
    assert.match(accountCard, /id="create-organisation"/);
    assert.doesNotMatch(accountCard, /For your company or your clients\./);
    assert.doesNotMatch(html, /<ol\b[^>]*\bclass="gateway-steps"/);
    assert.deepEqual([...accountCard.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)]
        .map(match => [match[1], match[2].replace(/<span[\s\S]*?<\/span>/g, '').trim()]), [['/login?intent=create', 'Create account'], ['/try', 'Try the demo']]);
    assert.match(html, /class="homepage-login" href="\/login\?intent=login"/);
    assert.equal((html.match(/href="\/login\?intent=create"/g) || []).length, 1);
    assert.match(html, /id="dashboard-benefits"/);
    assert.doesNotMatch(accountCard, /Create \/ Login/);
    assert.doesNotMatch(accountCard, /Start here\. Return here\.|Start here\.<br>|Personal and work email|Already signed up\?/);
    assert.doesNotMatch(html, /one-time code sent to your inbox/);
    assert.doesNotMatch(html, /Choose Company for your own organisation, or Consultant to manage clients/);
    assert.doesNotMatch(html, /Confirm access and applicable terms before opening your dashboard/);
    assert.doesNotMatch(html, /restricted beta|two-user limit|fixed beta cohort/i);
});

test('existing account access and pending setup do not claim membership or consent', () => {
    assert.match(html, /Checking your current access/);
    assert.doesNotMatch(html, /Confirm access and applicable terms/);
    assert.doesNotMatch(html, /membership (?:is |has been )?granted|terms (?:are |have been )?accepted/i);
    const login = fs.readFileSync(path.join(root, 'login.html'), 'utf8');
    assert.match(login, /does not accept service terms or activate a subscription/);
    assert.doesNotMatch(login, /Operator account|Staff sign in/);
});

test('public customer links exclude the separate staff entry', () => {
    assert.doesNotMatch(html, /href="\/portal"|Managed-service portal/);
    assert.doesNotMatch(html, /href="\/operator(?:\/|[?#][^"]*)?"|Staff sign in/i);
    assert.match(html, /href="\/privacy\.html"/);
    assert.match(html, /href="\/terms\.html"/);
    const footer = html.match(/<footer\b[\s\S]*?<\/footer>/)[0];
    assert.deepEqual([...footer.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map(match => match[1]),
        ['/', '/pricing.html', '/managed-it.html', '/roadmap.html', '/contact.html', '/about.html', '/security.html', '/faq.html', '/help.html', '/privacy.html', '/terms.html', '/invoice-scams']);
    const mainNav = html.match(/<nav aria-label="Main navigation">([\s\S]*?)<\/nav>/)[1].replace('<a class="site-menu" href="#site-links">Menu</a>', '');
    assert.deepEqual([...mainNav.matchAll(/href="([^"]+)"/g)].map(match => match[1]),
        ['/', '/pricing.html', '/managed-it.html', '/roadmap.html', '/contact.html', '/login?intent=login']);
});

test('the homepage keeps one Managed IT offer below its Dashboard entry', () => {
    assert.doesNotMatch(html, /All services|Service pricing|Sales Agency|Luna game|Advisory|AI Governance|IT Optimisation|Datto/i);
    assert.doesNotMatch(html, /id="services"|data-start-discovery|id="discovery-dialog"|id="prospect-assistant"/);
    assert.doesNotMatch(html, /href="(?:https:\/\/(?:sales|luna)\.nofries\.nz\/|\/#services)"/);
    // Joel, 6 Dec 2026: the yellow "Need a hand with the day-to-day?" band repeated the Managed IT offer, so it was removed.
    assert.doesNotMatch(html, /id="other-services"|gateway-other-services|Need a hand with the day-to-day/);
    assert.equal(html.split('class="ad-managed homepage-offer"').length - 1, 1);
    assert.ok(html.indexOf('id="homepage-offer"') > html.indexOf('Create account'));
    assert.match(html, /aria-label="How it works"/);
});

// Owner decision, 28 Nov 2026 (#673): the homepage may show one price, in its offer block.
// Since 5 Dec 2026 that offer is Managed IT (the 90-day offer is retired).
test('the homepage shows only the Managed IT starting price, matching the pricing page', () => {
    const price = 'NZ$39 + GST';
    const offer = '<a href="/pricing#pricing-managed-it">No Fries can fix these with you</a>';
    assert.ok(html.includes(offer));
    const pricingPage = fs.readFileSync(path.join(root, 'pricing.html'), 'utf8');
    assert.ok(pricingPage.includes('<span class="managed-it-tier-amount">' + price + '</span> <span class="managed-it-tier-basis">per user / month</span>'));
    const block = html.match(/<section class="ad-managed homepage-offer"[\s\S]*?<\/section>/)[0];
    assert.ok(block.includes('<p class="ad-price">From ' + price + ' per user / month</p>'));
    assert.ok(block.includes('href="/pricing#pricing-managed-it"'));
    assert.doesNotMatch(html.replace(block, ''), /NZ\$|\$\d/);
    assert.doesNotMatch(html, /managed-it-per-user-price|managed-it-price-summary|managed-it-price-extras|id="pricing-dialog"/);
    const { MANAGED_IT_POLICY } = require('../api/shared/managedItPolicy');
    assert.equal(MANAGED_IT_POLICY.customerFacingServiceName, 'No Fries Managed IT');
    assert.ok(Number.isFinite(MANAGED_IT_POLICY.pricing.perUserMonthly));
    assert.ok(fs.existsSync(path.join(root, 'managed-it.html')));
});

test('gateway template includes only reviewed public scripts and a hash-bound loader marker', () => {
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    assert.equal(scripts.length, 4);
    assert.deepEqual(scripts.map(match => match[1].match(/src="([^"]+)"/)[1]),
        ['/js/organisation-setup.js', '/js/home.js', '/js/enquiry-availability.js', '/js/enquiry-home.js']);
    assert.ok(scripts.every(match => match[2].trim() === ''));
    assert.doesNotMatch(html, /\bon(?:click|load|error|submit)\s*=/i);
    assert.doesNotMatch(html, /(?:src|href)="(?:\/api\/dashboard\/(?:app\.js|bootstrap)|\/test\/fixtures\/)/);
});

test('all identifiers are unique and every dialog opener names a real dialog', () => {
    assert.equal(new Set(ids).size, ids.length);
    const dialogs = new Set([...html.matchAll(/<dialog\b[^>]*\bid="([^"]+)"/g)].map(m => m[1]));
    for (const match of html.matchAll(/\bdata-dialog="([^"]+)"/g)) {
        assert.ok(dialogs.has(match[1]), `Missing dialog target ${match[1]}`);
    }
    for (const match of html.matchAll(/\baria-(?:labelledby|describedby)="([^"]+)"/g)) {
        for (const id of match[1].split(/\s+/)) assert.ok(ids.includes(id), `Missing ARIA target ${id}`);
    }
});

test('the reusable delegated controller still opens and closes independent service fixtures', () => {
    let clickHandler;
    const dialogs = new Map(['dashboard-access-dialog', 'dashboard-product-dialog', 'discovery-dialog']
        .map(id => [id, { open: false, showModal() { this.open = true; }, close() { this.open = false; },
            addEventListener() {} }]));
    const document = {
        addEventListener(event, fn) { if (event === 'click') clickHandler = fn; },
        getElementById(id) { return dialogs.get(id); },
        querySelectorAll() { return [...dialogs.values()]; }
    };
    vm.runInNewContext(controller, { document });
    for (const [id, dialog] of dialogs) {
        clickHandler({ target: { closest(selector) { return selector === '[data-dialog]' ? { dataset: { dialog: id } } : null; } } });
        assert.equal(dialog.open, true);
        clickHandler({ target: { closest(selector) { return selector === '[data-close-dialog]' ? { closest() { return dialog; } } : null; } } });
        assert.equal(dialog.open, false);
    }
});

test('responsive styles retain single-column narrow layouts and visible keyboard focus', () => {
    assert.match(css, /@media \(max-width: 980px\)/);
    assert.match(css, /@media \(max-width: 420px\)/);
    assert.match(css, /grid-template-columns: minmax\(0, 1fr\)/);
    assert.match(css, /:focus-visible/);
    assert.match(css, /min-height: 46px/);
    assert.match(css, /white-space: normal/);
});

test('the simplified homepage preserves all protected entry and integrity markers', () => {
    for (const id of ['dashboardEntry', 'dashboardStatusPanel', 'dashboardChooser', 'dashboardChoices', 'dashboardApp', 'gatewayPublic']) {
        assert.ok(ids.includes(id), `Missing protected entry marker ${id}`);
    }
    for (const marker of ['DASHBOARD_APP_INTEGRITY', 'DASHBOARD_STYLE_INTEGRITY', '<!-- DASHBOARD_RUNTIME -->']) {
        assert.equal(html.split(marker).length - 1, 1, marker);
    }
    assert.match(html, /data-dashboard-gateway="true"/);
});

test('in-page homepage links move keyboard focus to their target section', () => {
    const links = [...html.matchAll(/<a\b[^>]*href="#([^"]+)"/g)].map(match => match[1]);
    for (const id of links) {
        // A target with tabindex="-1" receives focus on fragment navigation, so the next Tab continues from it.
        assert.match(html, new RegExp(`<[a-z]+\\b[^>]*\\bid="${id}"[^>]*\\btabindex="-1"`), `#${id} is not focusable`);
    }
});

test('the NCSC figure states the survey population exactly as the 2026 tracker does', () => {
    const strip = html.match(/<section class="homepage-ncsc"[\s\S]*?<\/section>/)[0];
    assert.match(strip, /<span class="visually-hidden">53% <\/span>of New Zealand businesses with 0–49 full-time equivalents \(FTEs\) had a cyber attack or threat in the past six months\./);
    assert.match(strip, /For those with 20–49 FTEs it was 76%\./);
    // The tracker reports FTE bands, not head count (#672 review).
    assert.doesNotMatch(strip, /full-time staff/);
    assert.match(strip, /a survey of 373 IT or operational decision makers\./);
    assert.doesNotMatch(strip, /\bHalf\b|small businesses|\bSMEs?\b IT/);
});

test('screenshot marks keep tooltips on screen, show on tap and have a 44px hit area', () => {
    for (const n of [1, 2, 3]) assert.match(html, new RegExp(`class="homepage-mark homepage-m${n}" aria-label="Marker ${n}"`));
    assert.match(css, /\.homepage-mark:is\(:hover, :focus-visible, :focus\) span \{ display: block; \}/);
    assert.match(css, /\.homepage-mark::before \{[^}]*width: 44px; height: 44px;/);
    assert.match(css, /\.homepage-m1 span \{ left: -10px; transform: none; \}/);
    // The demo dashboard is drawn as paper cards, not a bright UI screenshot in a frame.
    assert.match(html, /<img src="\/images\/home\/overview\.webp" width="1320" height="916" alt="Sketch of the demo dashboard on three paper cards: the NCSC cyber security check at 38\.6% in place, 1 of 6 checks done/);
    assert.match(css, /\.homepage-shot-frame \{ position: relative; overflow: visible; \}/);
});

test('the paper cards sit beside the logo on wide screens and after the buttons on phones', () => {
    assert.match(css, /@media \(min-width: 981px\) \{\n    #gatewayPublic \.homepage-hero \{ align-items: start; \}\n    #gatewayPublic \.homepage-shot \{ align-self: start; margin-top: calc\(clamp\(4\.4rem, 8\.6vw, 7\.6rem\) \* -1\.97 \+ 56px\); \}/);
    assert.match(css, /#gatewayPublic #main-content > \.homepage-intro \{ display: contents; \}/);
    assert.match(css, /#gatewayPublic #main-content > \.homepage-shot \{ order: 3;/);
});

test('the paper cards never push the homepage wider than the screen (#1551)', () => {
    // The cards may reach into the right gutter, but no further than the gutter is wide.
    assert.match(css, /@media \(min-width: 1181px\) \{ \.homepage-shot \{ margin-right: calc\(-1 \* clamp\(0px, \(100vw - 1180px\) \/ 2 - 10px, 40px\)\); \} \}/);
    assert.doesNotMatch(css, /\.homepage-shot \{ margin-right: -40px; \}/);
    // Scale 1.3 from 30% grows the frame 21% of its width to the right; that only fits from about 1545px.
    assert.match(css, /@media \(min-width: 1560px\) \{ #gatewayPublic \.homepage-shot-frame \{ transform: scale\(1\.3\); transform-origin: 30% 0; \} \}/);
    assert.doesNotMatch(css, /@media \(min-width: 1440px\) \{ #gatewayPublic \.homepage-shot-frame \{ transform: scale\(1\.3\)/);
    assert.match(css, /@media \(min-width: 1440px\) \{ #gatewayPublic \.homepage-shot-frame \{ transform: scale\(1\.2\); transform-origin: 40% 0; \} \}/);
});

test('the invoice scam check is offered in the hero, not only the footer (#1075)', () => {
    const hero = html.match(/<section class="gateway-welcome homepage-hero"[\s\S]*?<\/section>/)[0];
    assert.match(hero, /<p class="homepage-scam-check">Checking changed bank details\? <a href="\/invoice-scams">Do the invoice scam check first<\/a>\.<\/p>/);
    assert.ok(hero.indexOf('homepage-scam-check') > hero.indexOf('homepageEnquiry'));
});

test('home serves the public page without starting the dashboard, signed in or not', async () => {
    const request = require('supertest');
    const app = require('../server');
    const guest = await request(app).get('/').expect(200);
    assert.match(guest.text, /id="gatewayPublic"/);
    assert.doesNotMatch(guest.text, /id="dashboard(?:Runtime|Settings|SwitchAccount)"/);

    assert.match(guest.text, /<a class="homepage-login" href="\/login\?intent=login">Log in<\/a>/);

    // #1446: signed-in visitors get the same homepage, with a way back to their dashboard.
    for (const cookie of ['__Host-nofries-customer=fixture', '__Host-nofries-external-customer=fixture']) {
        const returning = await request(app).get('/').set('Cookie', cookie).expect(200);
        assert.match(returning.text, /id="gatewayPublic"/);
        assert.doesNotMatch(returning.text, /id="dashboard(?:Runtime|Settings|SwitchAccount)"/);
        assert.match(returning.text, /<a class="homepage-login" href="\/dashboard">Your dashboard<\/a>/);
        assert.doesNotMatch(returning.text, /href="\/login\?intent=login">Log in</);
        assert.equal(returning.headers['cache-control'], 'private, no-store, max-age=0');
    }
});
