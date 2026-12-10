'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const testCase = globalThis.test || require('node:test').test;
const { MANAGED_IT_POLICY } = require('../api/shared/managedItPolicy');

const html = fs.readFileSync(path.join(__dirname, '../managed-it.html'), 'utf8');
const pricing = fs.readFileSync(path.join(__dirname, '../pricing.html'), 'utf8');
const home = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const existingScope = fs.readFileSync(path.join(__dirname, '../scope.html'), 'utf8');
const text = value => value.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

function policyItems(section, headings) {
    const match = html.match(new RegExp(`<(ol|ul)\\b[^>]*data-policy-section="${section}"[^>]*>([\\s\\S]*?)<\\/\\1>`));
    assert.ok(match, `missing ${section} policy summary`);
    const items = [...match[2].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)];
    return items.map(item => text(headings ? item[1].match(/<h3>([\s\S]*?)<\/h3>/)[1] : item[1]));
}

testCase('the standalone Managed IT page is linked from the shared navigation and the homepage footer', () => {
    const mainNav = home.match(/<nav aria-label="Main navigation">([\s\S]*?)<\/nav>/)[1];
    assert.match(mainNav, /href="\/managed-it\.html" data-dashboard-leave>Managed IT</);
    // Joel, 6 Dec 2026: the repeated "Need a hand?" band is gone; the homepage offer and footer link to Managed IT.
    assert.doesNotMatch(home, /id="other-services"/);
    assert.match(home, /<footer class="home-footer">[\s\S]*href="\/managed-it\.html"/);
    assert.match(html, /<title>No Fries Managed IT<\/title>/);
    assert.match(html, /<link rel="canonical" href="https:\/\/nofries\.nz\/managed-it\.html">/);
    assert.match(html, /<body data-page="managed-it-information">/);
    assert.match(html, /href="#main-content">Skip to content/);
    assert.match(html, /<main[^>]*id="main-content"[^>]*tabindex="-1"/);
    assert.equal([...html.matchAll(/<h1\b/g)].length, 1);
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
    assert.equal(ids.length, new Set(ids).size, 'document identifiers must be unique');
    for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) {
        assert.ok(ids.includes(id), `missing in-page destination ${id}`);
    }
});

testCase('the public included-service summary stays aligned with the effective policy', () => {
    assert.deepEqual(policyItems('included', true), MANAGED_IT_POLICY.includedServices);
    assert.match(text(html), /The agreed scope sets out your people, computers, tools and service coverage\./);
});

testCase('scale add-ons stay aligned with the effective policy and read as priced per use', () => {
    assert.deepEqual(policyItems('optional', true), MANAGED_IT_POLICY.optionalServices);
    assert.match(text(html), /Optional · priced per use Add-ons when you need them\./);
    assert.match(text(html), /These add-ons are priced on top of your per-user plan when your agreed scope needs them\./);
});

testCase('separately scoped extras retain every public policy exclusion', () => {
    assert.deepEqual(policyItems('excluded', false), MANAGED_IT_POLICY.exclusions);
    assert.match(text(html), /Available by arrangement Large projects/);
    assert.match(text(html), /Additional needs are scoped and priced before acceptance\./);
});

testCase('on-site work is offered by arrangement and is not listed as an exclusion', () => {
    assert.ok(!MANAGED_IT_POLICY.exclusions.some(item => /on-site/i.test(item)));
    assert.ok(!policyItems('excluded', false).some(item => /on-site/i.test(item)));
    assert.ok(policyItems('optional', true).includes('On-site work by arrangement, quoted separately'));
    assert.match(text(html), /A No Fries technician can come to your site when the work needs it\./);
});

testCase('the public page and policy name no individual person', () => {
    assert.doesNotMatch(html, /\bJoel\b|\bfounder\b/i);
    assert.doesNotMatch(JSON.stringify(MANAGED_IT_POLICY), /\bJoel\b|\bfounder\b/i);
    assert.match(text(html), /Endpoint security with managed detection and response/);
});

testCase('separate service-page links survive the dashboard-focused homepage and removed Luna promotion', () => {
    assert.doesNotMatch(home, /Product and services|id="service-dialog"|id="discovery-dialog"|id="pricing-dialog"/);
    for (const href of ['/roadmap.html', '/privacy.html', '/terms.html']) {
        assert.ok(home.includes(`href="${href}"`), `homepage footer lost ${href}`);
    }
    for (const href of ['/', '/roadmap.html', '/contact.html', '/privacy.html', '/terms.html']) {
        assert.ok(html.includes(`href="${href}"`), `information page lost ${href}`);
    }
    assert.match(html, /href="\/managed-it\.html" aria-current="page"/);
    assert.match(html, /src="\/images\/nofrieslogo\.png" width="44" height="44" alt=""/);
    assert.doesNotMatch(html, /href="https:\/\/luna\.nofries\.nz\//);
});

testCase('the enquiry actions link to the contact form and verified contact paths', () => {
    assert.doesNotMatch(html, /<button\b|data-assistant-/);
    const actions = [...html.matchAll(/<a class="button[^"]*" href="([^"]+)">([\s\S]*?)<\/a>/g)];
    assert.deepEqual(actions.map(action => [action[1], text(action[2])]), [
        ['/contact.html', 'Ask about Managed IT →'],
        ['/contact.html', 'Ask about Managed IT →']
    ]);
    assert.match(existingScope, /href="mailto:hello@nofries\.nz"/);
    assert.match(html, /href="mailto:hello@nofries\.nz">Email hello@nofries\.nz/);
    assert.doesNotMatch(html, /href="\/(?:scoping|portal)"|Staff scoping workspace|Managed-service portal/);
    assert.match(text(html), /Ask about Managed IT or discuss your service needs\./);
    assert.match(text(html), /Indicative prices are confirmed with the service scope before acceptance\./);
});

testCase('hours, backup and on-site wording agree across the page', () => {
    const page = text(html);
    assert.match(page, /during NZ business hours, Monday to Friday\./);
    assert.match(page, /Endpoint security with managed detection and response \(MDR\), patching tools and endpoint backup come with both options\./);
    assert.match(text(pricing), /Support is remote, on a 12-month minimum term\./);
    assert.doesNotMatch(page, /agreed business hours/);
    assert.doesNotMatch(page, /\bme\b/);
});

testCase('pricing navigation describes the enquiry destination without promising a price list', () => {
    // The header carries only the shared public links; the in-page links sit with the hero actions.
    const navigation = html.match(/<nav aria-label="Main navigation">([\s\S]*?)<\/nav>/)[1].replace('<a class="site-menu" href="#site-links">Menu</a>', '');
    assert.doesNotMatch(navigation, /href="#/);
    const actions = html.match(/<div class="managed-it-actions">([\s\S]*?)<\/div>/)[1];
    assert.match(actions, /<a class="text-link" href="\/pricing#pricing-managed-it">Plans and prices <span aria-hidden="true">→<\/span><\/a>/);
    assert.match(html, /<section class="managed-it-enquiry" id="enquire" aria-labelledby="enquiry-title">/);
    assert.doesNotMatch(html, /Service pricing|Plan your managed service|Open the existing scoping workspace/);
});

testCase('dashboard access and planned automation are stated without new service commitments', () => {
    assert.match(text(html), /view results calculated from submitted answers\. Access depends on your organisation’s permissions\./);
    assert.match(text(html), /Managed IT is a separate, optional service\./);
    assert.match(text(html), /Automatic updates and connected data feeds are planned\./);
    // The page must now show the real tier prices customers sign against (Fair
    // Trading), each carrying "+ GST", but still make no over-reaching claims.
    assert.doesNotMatch(text(html), /24\/7|guaranteed|unlimited|certified|response time|service-level agreement/i);
});

testCase('the hero offers to look after IT, with 24x7 MDR through a global SOC and business-hours user support (Joel, 7 Dec 2026)', () => {
    const hero = html.match(/<section class="managed-it-hero"[\s\S]*?<\/section>/)[0];
    assert.match(text(hero), /Let us look after your IT\. You focus on your clients and growing your business\./);
    assert.match(text(hero), /24x7 managed detection and response through a global security operations centre/);
    assert.match(text(hero), /Self managed NZ\$39 \+ GST or Fully managed NZ\$99 \+ GST, per user each month\./);
    assert.match(hero, /<img src="\/images\/managed-it\/hero\.webp" width="1320" height="711" alt="Sketch of three paper cards\./);
    assert.ok(fs.existsSync(path.join(__dirname, '../images/managed-it/hero.webp')));
    const band = html.match(/<section class="managed-it-mdr"[\s\S]*?<\/section>/)[0];
    assert.match(text(band), /managed detection and response \(MDR\) through a global security operations centre \(SOC\)\./);
    // 24x7 belongs to security monitoring only; people support stays in NZ business hours.
    assert.match(text(band), /day-to-day support during NZ business hours, Monday to Friday\./);
    for (const [, sentence] of text(html).matchAll(/([^.]*24x7[^.]*)/g)) {
        assert.match(sentence, /managed detection and response|24x7 clock|^\s*24x7\s+managed/i, `24x7 outside MDR: ${sentence}`);
        assert.doesNotMatch(sentence, /help ?desk|user support|phone/i);
    }
    // Site copy names no supplier and never refers to a customer's existing IT provider.
    assert.doesNotMatch(html, /datto|kaseya|your (?:current|existing) (?:IT )?provider/i);
});

testCase('the plans and pricing section renders the two options with GST-exclusive copy and a recommended badge', () => {
    const plansText = text(pricing);
    const policyTiers = MANAGED_IT_POLICY.pricing.tiers;
    for (const tier of policyTiers) {
        assert.match(plansText, new RegExp(`NZ\\$${tier.perUserMonthly} \\+ GST`),
            `tier ${tier.id} price must render with + GST`);
        assert.ok(plansText.includes(tier.tagline), `tier ${tier.id} tagline must render`);
        for (const feature of tier.additionalFeatures) {
            assert.ok((plansText + text(html)).includes(feature), `missing tier feature: ${feature}`);
        }
    }
    // Fully managed is the recommended option and carries a visible badge.
    assert.match(pricing, /<li class="managed-it-tier is-recommended" data-tier="fully_managed">/);
    assert.match(pricing, /class="managed-it-tier-badge">Recommended</);
    // Fully managed builds on Self managed.
    assert.match(plansText, /Everything in Self managed, plus:/);
    assert.equal(policyTiers.length, 2);
    assert.doesNotMatch(pricing, /Essentials|data-tier="secure"|id="endpoint-offer"|href="\/offer"/);
    // Add-on note keeps every price GST-qualified.
    assert.match(plansText, /Set-up from NZ\$750 \+ GST\. Extra computers NZ\$20 \+ GST each per month, extra locations NZ\$125 \+ GST each per month\. Support is remote, on a 12-month minimum term\./);
    // Every NZ$ figure on the page is immediately followed by "+ GST".
    for (const match of pricing.matchAll(/NZ\$\d[\d,]*(?:\.\d+)?/g)) {
        const after = text(pricing.slice(match.index, match.index + match[0].length + 60));
        if (match[0] === 'NZ$0') continue;
        assert.match(after, /^NZ\$\d[\d,]*(?:\.\d+)? \+ GST/, `price without + GST near: ${after.slice(0, 40)}`);
    }
});

testCase('viewing the source page introduces no form, independent bot or background side effect', () => {
    assert.doesNotMatch(html, /<form\b|<script\b|<iframe\b|<dialog\b|\bon\w+=|data-start-discovery|id="prospect-assistant"/i);
    assert.doesNotMatch(html, /\/api\/|\/scope\.html|api\/shared\/serviceScope|\bfetch\s*\(|localStorage|sessionStorage/);
    assert.match(html, /href="\/managed-it\.css"/);
    const styles = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(match => match[1]);
    assert.deepEqual(styles, ['/style.css', '/home.css', '/managed-it.css']);
});

testCase('organisations can request MDR, patching, backups or remote break-fix on their own (#986)', () => {
    const section = html.match(/<section[^>]*id="just-the-help"[\s\S]*?<\/section>/)[0];
    assert.match(text(section), /Just the help you need\./);
    assert.deepEqual([...section.matchAll(/href="\/contact\.html\?service=([a-z0-9_]+)"/g)].map(match => match[1]),
        ['endpoint_security', 'managed_endpoint', 'work_file_backup', 'tier1_support']);
    assert.match(section, /href="\/dashboard#services">Open Services<\/a>/);
    assert.match(text(section), /confirmed with you before anything is installed/);
    assert.match(html, /<a class="text-link" href="#just-the-help">/);
});
