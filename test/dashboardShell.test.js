'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = global.test || require('node:test');
const registry = require('../api/shared/protectedAssets/dashboardRegistry');
const shell = require('../api/shared/protectedAssets/dashboardShell');
const { projectDashboard } = require('../api/shared/appLifecycle/dashboardProjection');
const { fixture, scenarios } = require('./fixtures/dashboardFixture');
const { createDom } = require('./fixtures/dashboardDom');
const clone = value => JSON.parse(JSON.stringify(value));
const view = options => projectDashboard(fixture(options));
const keys = value => value.modules.map(item => item.key);
const mount = (model = view(), options = {}) => { const dom = createDom(); return { ...dom, controller: shell.mount(dom.root, model, options) }; };
const buttons = dom => dom.root.querySelectorAll('button');

test('organisation hash delegates to the host while retaining the current view for its leave guard', () => {
    let requests = 0;
    const dom = mount(view(), { initialRoute: 'cyber-security', onOpenOrganisations() { requests++; } });
    const before = dom.root.textContent;
    dom.window.location.hash = '#organisations';
    dom.window.dispatch('hashchange');
    assert.equal(requests, 1);
    assert.equal(dom.window.location.hash, '#cyber-security');
    assert.equal(dom.root.textContent, before);
    dom.controller.destroy();
});

test('registry preserves approved eight-module order and canonical mobile groups', () => {
    assert.deepEqual(registry.modules.map(item => item.key), ['overview', 'ai_governance', 'cyber_security', 'it_optimisation', 'improvement_plan', 'evidence', 'board_reports', 'services']);
    assert.deepEqual(registry.groups, ['Home', 'Assess', 'Plan', 'Proof', 'More']);
    assert.ok(Object.isFrozen(registry.modules[0]));
});

test('connected picture preserves existing attention items and disposes before action detail', () => {
    const model = clone(view()); model.modules.find(item => item.key === 'cyber_security').state = 'ready';
    let disposed = 0;
    const dom = mount(model, { mountPicture: () => ({ destroy() { disposed++; }, requestLeave(commit) { commit(); return Promise.resolve(true); } }) });
    assert.match(dom.root.textContent, /Confirm backup restoration evidence/);
    dom.root.querySelector('[data-attention="0"]').click();
    assert.equal(disposed, 1);
    assert.match(dom.root.textContent, /Next action/);
});

test('connected picture Overview omits the unused metric grid and the repeated navigation list', () => {
    const picture = () => ({ destroy() {}, requestLeave(commit) { commit(); return Promise.resolve(true); } });
    for (const empty of [false, true]) {
        const model = clone(view({ empty })); model.modules.find(item => item.key === 'cyber_security').state = 'ready';
        const dom = mount(model, { mountPicture: picture });
        assert.equal(dom.root.querySelector('.dashboard-overview-grid'), null);
        assert.equal(dom.root.querySelector('.dashboard-metrics'), null);
        assert.equal(dom.root.querySelector('.dashboard-availability'), null);
        assert.doesNotMatch(dom.root.textContent, /Other dashboard areas and availability|The current picture|Start your cyber check|baseline/);
        assert.equal(!!dom.root.querySelector('.dashboard-attention'), !empty);
    }
});

test('server projection reuses product entitlement and permission policy without provider identifiers', () => {
    assert.equal(keys(view()).length, 8);
    const score = view({ tier: 'dashboard_score' });
    // Joel, 6 Dec 2026: the AI use check and IT review are free on every plan, Score included.
    assert.ok(keys(score).includes('ai_governance'));
    assert.ok(keys(score).includes('it_optimisation'));
    // A Score plan that orders neither the plan nor the cyber check still gets no Evidence or Board Reports.
    const bare = view({ tier: 'dashboard_score', modules: ['overview', 'services'] });
    assert.ok(!keys(bare).includes('evidence')); assert.ok(!keys(bare).includes('board_reports'));
    assert.ok(score.services.every(item => item.operational === false));
    assert.equal(score.admissionGranted, false); assert.equal(score.providerAccessGranted, false);
});

test('viewer/board projection does not disclose assessment, evidence or action summaries', () => {
    const model = view({ role: 'viewer' });
    assert.deepEqual(keys(model), ['overview', 'board_reports', 'services']);
    assert.deepEqual(model.summary.attention, []); assert.deepEqual(model.summary.metrics, []);
    assert.equal(model.audience, 'Executive / board');
});

test('advisor projection requires exact assignment and shows only the permitted module', () => {
    const input = fixture({ role: 'fractional_advisor', service: 'fractional_advisory' });
    assert.deepEqual(keys(projectDashboard(input)), ['cyber_security']);
    input.advisorAssignments = {};
    assert.throws(() => projectDashboard(input), { code: 'dashboard_unavailable' });
});

test('advisor assignment from a different tenant never reveals a module', () => {
    const input = clone(fixture({ role: 'fractional_advisor', service: 'fractional_advisory' }));
    input.advisorAssignments.cyber_security.tenantId = 'other';
    assert.throws(() => projectDashboard(input), { code: 'dashboard_unavailable' });
});

for (const [name, mutate] of Object.entries({
    missing: input => { input.entitlementState.grants = input.entitlementState.grants.slice(0, 1); },
    disabled: input => { input.flags.enabled['service:fractional_advisory'] = false; },
    revoked: input => { input.entitlementState.grants[1].status = 'revoked'; },
    expired: input => { input.entitlementState.grants[1].validUntil = input.now; }
})) test(`advisor projection with ${name} advisory purchase reveals no module`, () => {
    const input = clone(fixture({ role: 'fractional_advisor', service: 'fractional_advisory' }));
    mutate(input);
    assert.throws(() => projectDashboard(input), { code: 'dashboard_unavailable' });
});

test('mixed viewer and advisor projection omits unpaid Cyber navigation and summaries', () => {
    const input = clone(fixture({ role: 'fractional_advisor' }));
    for (const row of [...input.membershipState.memberships, ...input.membershipState.invitations]) {
        row.roles = ['viewer', 'fractional_advisor'];
    }
    const model = projectDashboard(input);
    assert.deepEqual(keys(model), ['overview', 'board_reports', 'services']);
    assert.deepEqual(model.summary.attention, []);
    assert.deepEqual(model.summary.metrics, []);
    const dom = mount(model, { initialRoute: 'cyber-security' });
    assert.doesNotMatch(dom.root.textContent, /64%|Confirm backup restoration evidence/);
});

for (const role of ['admin', 'editor']) test(`${role} projection does not require an advisory purchase for independent permissions`, () => {
    const input = clone(fixture({ role: 'fractional_advisor' }));
    for (const row of [...input.membershipState.memberships, ...input.membershipState.invitations]) {
        row.roles = [role, 'fractional_advisor'];
    }
    input.advisorAssignments.cyber_security.status = 'revoked';
    const model = projectDashboard(input);
    assert.deepEqual(keys(model), registry.modules.map(item => item.key));
    assert.equal(model.summary.metrics.length, 4);
});

for (const role of ['end_user', 'customer_admin', 'operator']) test(`legacy/unmapped ${role} is not silently promoted to a dashboard role`, () => {
    const input = clone(fixture());
    input.membershipState.memberships[0].roles = [role]; input.membershipState.invitations[0].roles = [role];
    assert.throws(() => projectDashboard(input), { code: 'dashboard_unavailable' });
});

for (const mutate of [input => { input.scope.tenantId = 'other'; }, input => { input.scope.organisationId = 'other'; },
    input => { input.subjectKey = '10000000-0000-4000-8000-000000000000:10000000-0000-4000-8000-000000000002'; },
    input => { input.entitlementState.grants = []; }, input => { input.entitlementState.grants[0].status = 'revoked'; },
    input => { input.membershipState.memberships[0].status = 'suspended'; }, input => { input.flags.enabled.dashboard = false; }]) {
    test('missing/currently unauthorised context fails closed with no record detail', () => {
        const input = clone(fixture()); mutate(input);
        assert.throws(() => projectDashboard(input), error => error.code === 'dashboard_unavailable' && !error.message.includes('synthetic'));
    });
}

test('disabled capability retains an honest module notice but removes its summaries', () => {
    const model = view({ enabled: { cyber_security: false } });
    assert.equal(model.modules.find(item => item.key === 'cyber_security').state, 'disabled');
    assert.equal(model.summary.metrics.length, 0); assert.equal(model.summary.attention.length, 0);
    const dom = mount(model, { initialRoute: 'cyber-security' });
    assert.match(dom.root.textContent, /temporarily unavailable/); assert.doesNotMatch(dom.root.textContent, /64%/);
});

test('service purchase is distinct from availability and never claims operational readiness', () => {
    const model = view({ service: 'managed_endpoint' });
    assert.equal(model.services.find(item => item.key === 'managed_endpoint').state, 'setup_required');
    assert.equal(view({ service: 'managed_endpoint', enabled: { 'service:managed_endpoint': false } }).services.find(item => item.key === 'managed_endpoint').state, 'disabled');
    assert.ok(model.services.every(item => !item.operational));
});

test('projection excludes agreements, grants, identities, provider bindings and raw extra fields', () => {
    const input = clone(fixture()); input.summary.attention[0].privateField = 'private-canary';
    const result = JSON.stringify(projectDashboard(input));
    for (const forbidden of ['agreementRef', 'grantId', 'subjectKey', 'providerBinding', 'private-canary', 'synthetic-private-order']) assert.ok(!result.includes(forbidden));
});

test('foreign summary is refused rather than relabelled for the current organisation', () => {
    const input = clone(fixture()); input.summary.organisationId = 'foreign';
    assert.throws(() => projectDashboard(input), { code: 'dashboard_unavailable' });
});

test('unpermitted summary modules cannot leak through overview', () => {
    // The plan lists AI governance but the organisation's switch for it is off.
    const input = clone(fixture({ enabled: { ai_governance: false } }));
    input.summary.attention.push({ module: 'ai_governance', title: 'private-AI-record' });
    assert.ok(!JSON.stringify(projectDashboard(input)).includes('private-AI-record'));
});

test('missing metrics are displayed as not assessed, never zero', () => {
    const dom = mount(view({ empty: true }));
    assert.equal(dom.root.querySelectorAll('.dashboard-metric-value').length, 4);
    assert.ok(dom.root.querySelectorAll('.dashboard-metric-value').every(item => item.textContent === 'Not assessed'));
    assert.match(dom.root.textContent, /Start your cyber check/);
});

test('Overview leads with attention and distinct versioned metrics', () => {
    const dom = mount();
    assert.equal(dom.root.querySelector('h1').textContent, 'Overview');
    assert.equal(dom.root.querySelectorAll('.dashboard-attention-item').length, 3);
    for (const text of ['Implementation attainment', 'Evidence confidence', 'Risk priority', 'Trend', 'Synthetic profile 1.0', 'Assessment revision 3', 'Sample evidence only']) assert.ok(dom.root.textContent.includes(text));
    assert.equal(dom.root.querySelectorAll('h1').length, 1);
});

test('only permitted module links and mobile groups exist for viewer and advisor', () => {
    for (const model of [view({ role: 'viewer' }), view({ role: 'fractional_advisor', service: 'fractional_advisory' })]) {
        const dom = mount(model);
        assert.ok(dom.root.querySelectorAll('[data-module]').every(item => keys(model).includes(item.dataset.module)));
        assert.deepEqual(dom.root.querySelector('.dashboard-mobile-nav').querySelectorAll('[data-module]')
            .map(item => item.dataset.module).sort(), keys(model).slice().sort());
    }
});

test('ready Improvement Plan is a direct desktop and mobile task when its workspace is connected', () => {
    const model = clone(view());
    model.modules.find(item => item.key === 'improvement_plan').state = 'ready';
    let opens = 0;
    const dom = mount(model, { mountImprovement() {
        opens++;
        return { destroy() {}, requestLeave(commit) { commit(); return Promise.resolve(true); } };
    } });
    const menus = [dom.root.querySelector('.dashboard-rail').querySelector('nav'), dom.root.querySelector('.dashboard-mobile-nav')];
    for (const menu of menus) {
        const plan = menu.querySelector('.dashboard-menu-primary').querySelector('[data-module="improvement_plan"]');
        assert.ok(plan);
        assert.equal(plan.href, '#improvement-plan');
        assert.equal(menu.querySelector('.dashboard-menu-other').querySelector('[data-module="improvement_plan"]'), null);
        assert.equal(menu.querySelectorAll('[data-module="improvement_plan"]').length, 1);
    }
    menus[1].querySelector('[data-module="improvement_plan"]').click();
    assert.equal(opens, 1);
    assert.equal(dom.root.querySelector('h1').textContent, 'Improvement Plan');
    assert.equal(dom.window.location.hash, '#improvement-plan');
    for (const menu of menus) assert.equal(menu.querySelector('[aria-current="page"]').dataset.module, 'improvement_plan');
});

test('menu promotion does not expose unpermitted tools or advertise an unavailable planning workspace', () => {
    const connected = () => ({ destroy() {}, requestLeave(commit) { commit(); return Promise.resolve(true); } });
    for (const state of ['planned', 'disabled', 'ready']) {
        const model = clone(view());
        model.modules.find(item => item.key === 'improvement_plan').state = state;
        // A ready server projection still needs the actual workspace renderer.
        const dom = mount(model, state === 'ready' ? {} : { mountImprovement: connected });
        for (const menu of [dom.root.querySelector('.dashboard-rail').querySelector('nav'), dom.root.querySelector('.dashboard-mobile-nav')]) {
            const plan = menu.querySelector('.dashboard-menu-primary').querySelector('[data-module="improvement_plan"]');
            assert.equal(plan.querySelector('.dashboard-menu-state').textContent, state === 'disabled' ? 'Unavailable' : 'Coming next');
            assert.equal(menu.querySelectorAll('[data-module="improvement_plan"]').length, 1);
        }
    }
    const viewer = mount(view({ role: 'viewer' }), { mountImprovement: connected });
    assert.equal(viewer.root.querySelectorAll('[data-module="improvement_plan"]').length, 0);
    assert.equal(viewer.root.querySelectorAll('[data-module="cyber_security"]').length, 0);
});

for (const route of ['#ai-governance', '#cyber-security/foreign-record', '#evidence?organisation=foreign', '#%63yber-security', '#unknown', '#__proto__']) {
    test(`unpermitted or object route ${route} returns safely without echoing details`, () => {
        const dom = mount(view({ role: 'viewer' }), { initialRoute: route });
        assert.equal(dom.root.querySelector('h1').textContent, 'Overview');
        assert.match(dom.root.textContent, /We couldn't find that page/);
        assert.ok(!dom.root.textContent.includes('foreign-record'));
    });
}

test('keyboard-compatible navigation updates title, route and current-link semantics', () => {
    const dom = mount(); dom.root.querySelectorAll('[data-module]').find(item => item.dataset.module === 'services').click();
    assert.equal(dom.window.location.hash, '#services');
    assert.equal(dom.document.title, 'Services · No Fries Dashboard');
    assert.equal(dom.document.activeElement.textContent, 'Services');
    assert.equal(dom.root.querySelector('.dashboard-rail').querySelector('[aria-current="page"]').dataset.module, 'services');
    dom.window.location.hash = '#cyber-security'; dom.window.dispatch('popstate');
    assert.equal(dom.root.querySelector('h1').textContent, 'All checks');
    assert.equal(dom.document.title, 'All checks · No Fries Dashboard');
});

test('consultants see the mounted client in the breadcrumb and tab, and no client survives unmount', () => {
    for (const name of ['Kauri Joinery Test', 'Harbour Test']) {
        const dom = mount(view({ name }), { onOpenOrganisations() {} });
        for (const [route, label] of [['overview', 'Overview'], ['cyber-security', 'All checks'],
            ['improvement-plan', 'Improvement Plan']]) {
            dom.controller.navigate(route);
            assert.equal(dom.root.querySelector('.dashboard-page-heading').querySelector('.dashboard-eyebrow').textContent,
                name + ' / ' + (route === 'cyber-security' ? 'Checks' : label));
            assert.equal(dom.document.title, name + ' · ' + label + ' · No Fries');
        }
        dom.controller.destroy();
        assert.equal(dom.document.title, '');
    }
    const company = mount(view({ name: 'Company Test' }));
    assert.equal(company.root.querySelector('.dashboard-page-heading').querySelector('.dashboard-eyebrow').textContent,
        'Your organisation / Overview');
    assert.equal(company.document.title, 'Overview · No Fries Dashboard');
});

test('a host skip link is not repeated inside the dashboard', () => {
    const dom = mount(view(), { omitSkipLink: true });
    assert.equal(dom.root.querySelector('.dashboard-skip'), null);
    assert.equal(dom.root.querySelector('main').id, 'dashboard-content');
    assert.equal(dom.document.title, 'Overview · No Fries Dashboard');
    dom.controller.destroy();
    assert.equal(dom.document.title, '');
});

test('attention drill-down has source, owner, next action and focus restoration', () => {
    const dom = mount(); dom.root.querySelector('[data-attention="0"]').click();
    assert.equal(dom.document.activeElement.tagName, 'H1');
    assert.match(dom.root.textContent, /Operations lead/); assert.match(dom.root.textContent, /Synthetic Cyber Security \/ Recovery/);
    buttons(dom).find(item => item.textContent === 'Back to Overview').click();
    assert.equal(dom.document.activeElement.dataset.attention, '0');
});

test('service scope control opens information without a purchase/write channel', () => {
    const dom = mount(view(), { initialRoute: 'services' });
    const control = buttons(dom).find(item => item.textContent === 'How to scope this service');
    control.click(); assert.equal(control.getAttribute('aria-expanded'), 'true');
    assert.match(dom.root.textContent, /No request, purchase, assignment or activation has been submitted/);
    control.click(); assert.equal(control.getAttribute('aria-expanded'), 'false');
    assert.equal(dom.root.querySelectorAll('form').length, 0);
});

test('each service card links to the contact form with only its own service key', () => {
    const dom = mount(view(), { initialRoute: 'services' });
    const links = Array.from(dom.root.querySelectorAll('a')).filter(item => item.textContent === 'Ask No Fries about this service');
    assert.ok(links.length > 0);
    const keys = registry.services.map(item => item.key);
    links.forEach(link => {
        const match = /^\/contact\.html\?service=([a-z0-9_]+)$/.exec(String(link.href));
        assert.ok(match && keys.includes(match[1]));
    });
    assert.match(dom.root.textContent, /Nothing is sent until you send the form/);
});

test('the Services tab leads with the Managed IT offer as a plain contact link', () => {
    const dom = mount(view(), { initialRoute: 'services' });
    const offer = dom.root.querySelector('.dashboard-offer-panel');
    assert.ok(offer);
    assert.equal(offer.querySelector('h2').textContent, 'Managed IT · from NZ$39 + GST per user / month');
    assert.match(offer.textContent, /fixes the gaps in your assessment with you/);
    const link = Array.from(offer.querySelectorAll('a')).find(item => item.textContent === 'Ask about Managed IT');
    assert.equal(link.href, '/contact.html?service=managed_it');
    const pricing = Array.from(offer.querySelectorAll('a')).find(item => item.href === '/pricing#pricing-managed-it');
    assert.ok(pricing);
    assert.equal(pricing.parentElement, link.parentElement, 'pricing stays with the Contact action');
    assert.equal(pricing.parentElement.parentElement, offer, 'offer actions stay in the visible offer');
    const details = dom.root.querySelectorAll('.dashboard-service-detail');
    assert.ok(details.length >= 2);
    details.forEach(detail => assert.ok(!Array.from(detail.querySelectorAll('a')).includes(pricing)));
    assert.equal(offer.querySelectorAll('form').length, 0);
});

test('Services offers MDR, patching, backups and remote break-fix as one-step requests', async () => {
    const keys = ['endpoint_security', 'managed_endpoint', 'work_file_backup', 'tier1_support'];
    const plain = mount(view(), { initialRoute: 'services' });
    const help = plain.root.querySelector('.dashboard-help-panel');
    assert.ok(help);
    assert.match(help.textContent, /No Fries can run it for you/);
    assert.deepEqual(Array.from(help.querySelectorAll('a')).map(link => link.href), keys.map(key => '/contact.html?service=' + key));
    keys.forEach(key => assert.ok(registry.services.some(item => item.key === key)));
    plain.controller.destroy();

    const sent = [];
    const dom = mount(view(), { initialRoute: 'services', contactRequest: async topic => { sent.push(topic); return 'requested'; } });
    const panelNode = dom.root.querySelector('.dashboard-help-panel');
    const ask = Array.from(panelNode.querySelectorAll('button')).find(item => item.textContent === 'Request patching');
    assert.equal(ask.getAttribute('aria-label'), 'Request Patching and updates');
    ask.click();
    Array.from(ask.parentElement.querySelectorAll('button')).find(item => item.textContent === 'Send request').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(sent, ['managed_endpoint']);
    assert.match(panelNode.textContent, /Request sent/);
});

// #1582: with in-dashboard requests, "Want it done for you?" stays in the dashboard and asks about Managed IT.
test('"Want it done for you?" opens the Managed IT request on Services when requests are available', async () => {
    const sent = [];
    const dom = mount(view(), { contactRequest: async topic => { sent.push(topic); return 'requested'; } });
    const managed = dom.root.querySelector('.dashboard-subscription').querySelector('a');
    assert.equal(managed.textContent, 'Want it done for you?');
    assert.equal(managed.href, '#' + registry.modules.find(item => item.key === 'services').route);
    managed.click(); await tick();
    const offer = dom.root.querySelector('.dashboard-offer-panel');
    assert.ok(offer);
    assert.equal(dom.document.activeElement, offer);
    assert.ok(!Array.from(offer.querySelectorAll('a')).some(link => String(link.href).startsWith('/contact.html')));
    const ask = Array.from(offer.querySelectorAll('button')).find(item => item.textContent === 'Ask about Managed IT');
    ask.click();
    assert.match(offer.textContent, /your organisation name, your sign-in email/);
    Array.from(offer.querySelectorAll('button')).find(item => item.textContent === 'Send request').click();
    await tick();
    assert.deepEqual(sent, ['managed_it_core']);
    assert.match(offer.textContent, /Request sent/);
});

test('the Managed IT request on Services sits behind the details gate', async () => {
    const dom = mount(view(), { initialRoute: 'services', contactRequest: async () => 'requested',
        representativeDetails: { read: async () => ({ status: 'details_required' }) } });
    await tick();
    const offer = dom.root.querySelector('.dashboard-offer-panel');
    assert.ok(offer.querySelector('.dashboard-details-gate'));
    assert.ok(!Array.from(offer.querySelectorAll('button')).some(item => item.textContent === 'Ask about Managed IT'));
    assert.deepEqual(Array.from(offer.querySelectorAll('a')).map(link => link.href), ['/pricing#pricing-managed-it']);
});

// #657 (owner decision, 28 Nov 2026): the offer links open public pages only,
// so they show before name, role and address are saved. Actions that share
// details stay behind the details gate.
test('Services shows both paths to the offer before representative details are saved', async () => {
    for (const status of ['details_required', 'result_required', 'ready']) {
        const dom = mount(view(), {
            initialRoute: 'services',
            representativeDetails: { read: async () => ({ status }) }
        });
        await new Promise(resolve => setImmediate(resolve));
        const offer = dom.root.querySelector('.dashboard-offer-panel');
        assert.equal(offer.querySelector('.dashboard-details-gate'), null);
        assert.deepEqual(Array.from(offer.querySelectorAll('a')).map(link => link.href),
            ['/contact.html?service=managed_it', '/pricing#pricing-managed-it']);
        dom.controller.destroy();
    }
});

test('disabled services explain policy availability rather than implying provider setup is sufficient', () => {
    const dom = mount(view({ service: 'managed_endpoint', enabled: { 'service:managed_endpoint': false } }), { initialRoute: 'services' });
    buttons(dom).find(item => item.textContent === 'About availability').click();
    assert.match(dom.root.textContent, /not available yet\. Contact No Fries if you need it\./);
    assert.doesNotMatch(dom.root.textContent, /current build|provider connection alone/);
});

test('stale display is explicit and loading/denial clear old organisation content', () => {
    const dom = mount(view({ stale: true })); assert.match(dom.root.textContent, /snapshot needs a refresh/);
    shell.showState(dom.root, 'loading'); assert.doesNotMatch(dom.root.textContent, /Harbour Workshop/);
    assert.equal(dom.window.listenerCount('hashchange'), 0);
    shell.showState(dom.root, 'error'); assert.match(dom.root.textContent, /could not load/);
});

test('switching organisation clears selected detail and disposes old listeners/controller', () => {
    const dom = mount(); dom.root.querySelector('[data-attention="0"]').click();
    shell.mount(dom.root, view({ organisationId: 'other-org', name: 'Other synthetic organisation', empty: true }), { initialRoute: '' });
    assert.doesNotMatch(dom.root.textContent, /Harbour Workshop|Confirm backup restoration evidence/);
    assert.match(dom.root.textContent, /Other synthetic organisation/);
    assert.equal(dom.window.listenerCount('hashchange'), 1);
    dom.controller.navigate('services'); assert.equal(dom.root.querySelector('h1').textContent, 'Overview');
    dom.controller.destroy(); assert.equal(dom.root.querySelector('h1').textContent, 'Overview');
    assert.equal(dom.window.listenerCount('hashchange'), 1);
});

test('stale loading/error controller cannot destroy a replacement dashboard', () => {
    const dom = createDom(); const loading = shell.showState(dom.root, 'loading');
    shell.mount(dom.root, view()); loading.destroy(); loading.destroy();
    assert.equal(dom.root.querySelector('h1').textContent, 'Overview');
    assert.equal(dom.window.listenerCount('hashchange'), 1);
});

for (const instant of [1, null, '2026-09-06T08:30:00-12:00', '2026-09-06', '2026-02-30T09:00:00.000Z', '2026-09-06T09:00:01.000Z']) {
    test(`metric timestamp ${instant} cannot cause a crash or masquerade as current`, () => {
        const input = clone(fixture()); input.summary.metrics[0].asAt = instant;
        assert.throws(() => projectDashboard(input), { code: 'dashboard_unavailable' });
        const model = clone(view()); model.summary.metrics[0].asAt = instant;
        assert.throws(() => shell.validate(model));
    });
}

test('projection generation time must be a canonical string in the browser contract', () => {
    const model = clone(view()); model.generatedAt = 1; assert.throws(() => shell.validate(model));
});

test('malformed replacement clears previous data before failing closed', () => {
    const dom = mount(); shell.mount(dom.root, { schemaVersion: 999 });
    assert.match(dom.root.textContent, /not available/); assert.doesNotMatch(dom.root.textContent, /Harbour Workshop/);
    assert.equal(dom.window.listenerCount('hashchange'), 0);
});

test('customer-supplied text is text content, never HTML or a navigable URL', () => {
    const model = clone(view()); model.context.displayName = '<img src=x onerror=alert(1)>';
    model.summary.attention[0].title = '<script>alert(1)</script>';
    const dom = mount(model); assert.match(dom.root.textContent, /<img/);
    assert.equal(dom.root.querySelectorAll('img').length, 0); assert.equal(dom.root.querySelectorAll('script').length, 0);
});

for (const mutate of [model => model.modules.push(model.modules[0]), model => { model.modules[0].key = 'foreign'; },
    model => { model.services[0].operational = true; }, model => { model.summary.metrics[0].asAt = '2099-01-01T00:00:00.000Z'; },
    model => { model.summary.attention[0].module = 'unknown'; }, model => { model.admissionGranted = true; }]) {
    test('invalid display contract fails closed', () => {
        const model = clone(view()); mutate(model); assert.throws(() => shell.validate(model));
    });
}

test('all development scenarios use the actual server projection and renderer contract', () => {
    for (const model of Object.values(scenarios())) assert.doesNotThrow(() => shell.validate(model));
});

test('CSS encodes responsive layout, text labels, focus and comfortable targets without inline styles', () => {
    const css = fs.readFileSync(path.join(__dirname, '../app/dashboard.css'), 'utf8');
    assert.match(css, /max-width: 48rem/); assert.match(css, /max-width: 25rem/);
    assert.match(css, /:focus-visible/); assert.match(css, /min-height: 2\.875rem/);
    assert.match(css, /safe-area-inset-bottom/); assert.match(css, /prefers-reduced-motion/);
    const source = fs.readFileSync(path.join(__dirname, '../api/shared/protectedAssets/dashboardShell.js'), 'utf8');
    assert.doesNotMatch(source, /\.innerHTML|\.style\.|\bfetch\s*\(|localStorage|sessionStorage|window\.open/);
    const dom = mount(); dom.root.querySelector('.dashboard-skip').click(); assert.equal(dom.document.activeElement.id, 'dashboard-content');
});

// The optional module adapter is synthetic presentation, never a readiness or
// permission grant. Keep this projection change local to these tests.
const readyCyber = () => { const model = clone(view()); model.modules.find(item => item.key === 'cyber_security').state = 'ready'; return model; };
const tick = () => new Promise(resolve => setImmediate(resolve));
const pendingDecision = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

function syntheticChild() {
    const child = { mounts: [], destroys: 0, requests: 0, decision: null, firstCommit: null };
    child.adapter = (root, options) => {
        const input = root.ownerDocument.createElement('input'); input.value = 'unsaved synthetic text'; root.append(input);
        child.mounts.push({ root, options, input });
        let destroyed = false;
        return {
            requestLeave(commit) {
                child.requests += 1;
                if (!child.decision) { child.decision = pendingDecision(); child.firstCommit = commit; }
                return child.decision.promise.then(allowed => { if (allowed && !destroyed && child.firstCommit === commit) commit?.(); return allowed && !destroyed; });
            },
            destroy() { if (!destroyed) { destroyed = true; child.destroys += 1; } }
        };
    };
    return child;
}

test('a submitted result opens the improvement plan for that assessment', async () => {
    const model = readyCyber();
    model.modules.find(item => item.key === 'improvement_plan').state = 'ready';
    const source = { assessmentId: 'assessment-shown', revision: 2, revisionSha256: 'c'.repeat(64),
        profileRef: { profileId: 'shown-profile' }, outputSha256: 'd'.repeat(64) };
    let presentation;
    const improvement = syntheticChild();
    const dom = mount(model, {
        initialRoute: 'cyber-security',
        mountCyber(_root, value) { presentation = value; return { destroy() {}, requestLeave(commit) { commit(); return Promise.resolve(true); } }; },
        mountImprovement: improvement.adapter
    });
    const opened = presentation.openImprovement(source);
    assert.equal(await opened, true);
    assert.equal(improvement.mounts.length, 1);
    assert.equal(improvement.mounts[0].options.sourceAssessment, source);
    assert.equal(dom.window.location.hash, '#improvement-plan');
    dom.controller.destroy();
});

test('Overview carries the exact selected source through the accepted Improvement transition only', async () => {
    const model = readyCyber(); model.modules.find(item => item.key === 'improvement_plan').state = 'ready';
    const source = Object.freeze({ assessmentId: 'assessment-selected', revision: 2, revisionSha256: 'a'.repeat(64),
        profileRef: Object.freeze({ profileId: 'selected-profile' }), outputSha256: 'b'.repeat(64) });
    const picture = syntheticChild(), improvement = syntheticChild();
    const dom = mount(model, { initialRoute: 'overview', mountPicture: picture.adapter, mountImprovement: improvement.adapter });
    const open = picture.mounts[0].options.openImprovement;
    const navigation = open(source); assert.equal(improvement.mounts.length, 0);
    picture.decision.resolve(true); assert.equal(await navigation, true);
    assert.equal(picture.destroys, 1); assert.equal(improvement.mounts.length, 1);
    assert.equal(improvement.mounts[0].options.sourceAssessment, source);
    assert.equal(improvement.mounts[0].options.generation, picture.mounts[0].options.generation);
    assert.equal(dom.window.location.hash, '#improvement-plan');
    assert.equal(await open(source), false);
    assert.ok(!JSON.stringify(dom.window.history.state ?? null).includes('assessment-selected'));
    const leaving = dom.controller.navigate('services'); improvement.decision.resolve(true); await leaving;
    await dom.controller.navigate('improvement-plan');
    assert.equal(improvement.mounts.length, 2);
    assert.equal(Object.hasOwn(improvement.mounts[1].options, 'sourceAssessment'), false);
    dom.controller.destroy(); assert.equal(improvement.destroys, 2);
});

test('the public demo starts with the assessment and explains the plan instead of a dead end', async () => {
    const model = readyCyber();
    model.modules.find(item => item.key === 'improvement_plan').state = 'planned';
    let opened;
    const dom = mount(model, {
        demoGuide: true,
        mountPicture: () => ({ destroy() {}, requestLeave(commit) { commit(); return Promise.resolve(true); } }),
        mountCyber: (_root, presentation) => {
            opened = presentation;
            return { destroy() {}, requestLeave(commit) { commit(); return Promise.resolve(true); } };
        }
    });
    assert.match(dom.root.textContent, /Start here/);
    assert.match(dom.root.textContent, /only an example/);
    const menu = dom.root.querySelector('.dashboard-rail').querySelector('[data-module="improvement_plan"]');
    assert.equal(menu.querySelector('.dashboard-menu-state').textContent, 'With an account');
    const start = [...buttons(dom)].find(item => item.textContent === 'Take the assessment');
    assert.ok(start);
    start.click();
    for (let step = 0; step < 5; step += 1) await Promise.resolve();
    assert.equal(opened.startNew, true);
    assert.equal(dom.root.querySelector('h1').textContent, 'All checks');
    await dom.controller.navigate('improvement-plan');
    assert.match(dom.root.textContent, /An improvement plan lists what to fix/);
    assert.match(dom.root.textContent, /You can give each item an owner and a due date/);
    assert.doesNotMatch(dom.root.textContent, /with an owner and a due date/);
    assert.match(dom.root.textContent, /Create an account to make one from your own result/);
    const account = [...dom.root.querySelectorAll('a')].find(item => item.textContent === 'Create an account');
    assert.ok(account);
    assert.match(account.getAttribute('href'), /\/login\?intent=create$/);
    assert.doesNotMatch(dom.root.textContent, /appears after you submit your first assessment/);
    assert.doesNotMatch(dom.root.textContent, /Included · coming next/);
    dom.controller.destroy();
});

test('Evidence alone illustrates its workspace placeholder', async () => {
    const dom = mount();
    await dom.controller.navigate('evidence');
    const image = dom.root.querySelector('img');
    assert.equal(image.src, '/images/illustrations/evidence-empty.webp');
    assert.equal(image.alt, '');
    assert.equal(image.parentElement.children[0], image);
    await dom.controller.navigate('board-reports');
    assert.equal(dom.root.querySelector('img'), null);
    dom.controller.destroy();
});

test('planned improvement plan distinguishes a draft from a submitted baseline', async () => {
    const model = readyCyber();
    model.modules.find(item => item.key === 'improvement_plan').state = 'planned';
    let opened;
    const dom = mount(model, {
        readBaseline: async () => ({ submittedId: null, draftId: 'draft-assessment' }),
        mountCyber: (_root, presentation) => {
            opened = presentation;
            return { destroy() {}, requestLeave(commit) { commit(); return Promise.resolve(true); } };
        }
    });
    await dom.controller.navigate('improvement-plan');
    for (let step = 0; step < 5; step += 1) await Promise.resolve();
    assert.match(dom.root.textContent, /appears after you submit your first assessment/);
    assert.equal(dom.root.querySelector('img').src, '/images/illustrations/plan-empty.webp');
    assert.match(dom.root.textContent, /You have a draft assessment/);
    const resume = [...buttons(dom)].find(item => item.textContent === 'Continue your draft');
    assert.ok(resume);
    resume.click();
    assert.equal(opened.initialAssessmentId, 'draft-assessment');
    assert.equal(dom.root.querySelector('h1').textContent, 'All checks');
    dom.controller.destroy();
});

test('planned improvement plan links a submitted baseline to its results', async () => {
    const model = readyCyber();
    model.modules.find(item => item.key === 'improvement_plan').state = 'planned';
    let opened;
    const dom = mount(model, {
        readBaseline: async () => ({ submittedId: 'submitted-assessment', draftId: 'draft-assessment' }),
        mountCyber: (_root, presentation) => {
            opened = presentation;
            return { destroy() {}, requestLeave(commit) { commit(); return Promise.resolve(true); } };
        }
    });
    await dom.controller.navigate('improvement-plan');
    for (let step = 0; step < 5; step += 1) await Promise.resolve();
    assert.match(dom.root.textContent, /Review the gaps in your submitted assessment/);
    const review = [...buttons(dom)].find(item => item.textContent === 'Review gaps in your results');
    assert.ok(review);
    review.click();
    assert.equal(opened.initialAssessmentId, 'submitted-assessment');
    dom.controller.destroy();
});

test('an unfinished assessment scan does not claim that no baseline exists', async () => {
    const model = readyCyber();
    model.modules.find(item => item.key === 'improvement_plan').state = 'planned';
    const dom = mount(model, {
        readBaseline: async () => ({ submittedId: null, draftId: 'draft-assessment', complete: false }),
        mountCyber: () => ({ destroy() {}, requestLeave(commit) { commit(); return Promise.resolve(true); } })
    });
    await dom.controller.navigate('improvement-plan');
    for (let step = 0; step < 5; step += 1) await Promise.resolve();
    assert.match(dom.root.textContent, /could not check every saved assessment/);
    assert.doesNotMatch(dom.root.textContent, /There is no submitted assessment yet/);
    assert.doesNotMatch(dom.root.textContent, /You have a draft assessment/);
    assert.ok([...buttons(dom)].some(item => item.textContent === 'Open All checks'));
    dom.controller.destroy();
});

for (const state of ['planned', 'disabled']) test(`Improvement ${state} cannot expose a picture callback or mount`, async () => {
    const model = readyCyber(); model.modules.find(item => item.key === 'improvement_plan').state = state;
    const picture = syntheticChild(), improvement = syntheticChild();
    const dom = mount(model, { mountPicture: picture.adapter, mountImprovement: improvement.adapter });
    assert.equal(typeof picture.mounts[0].options.openImprovement, 'undefined');
    const navigation = dom.controller.navigate('improvement-plan'); picture.decision.resolve(true); await navigation;
    assert.equal(improvement.mounts.length, 0); dom.controller.destroy();
});

test('an unavailable Improvement adapter does not expose planning and a destroyed shell cannot replay it', async () => {
    const model = readyCyber(); model.modules.find(item => item.key === 'improvement_plan').state = 'ready';
    const picture = syntheticChild();
    const dom = mount(model, { mountPicture: picture.adapter });
    assert.equal(typeof picture.mounts[0].options.openImprovement, 'undefined');
    const improvement = syntheticChild(), nextPicture = syntheticChild();
    shell.mount(dom.root, model, { mountPicture: nextPicture.adapter, mountImprovement: improvement.adapter });
    const open = nextPicture.mounts[0].options.openImprovement;
    dom.controller.destroy(); // The already-replaced controller cannot destroy the new mount.
    shell.mount(dom.root, model, {});
    assert.equal(await open({ assessmentId: 'stale' }), false); assert.equal(improvement.mounts.length, 0);
});

test('Overview passes the selected read target only through its accepted transition and not into history or later ordinary navigation', async () => {
    const picture = syntheticChild(), cyber = syntheticChild();
    const dom = mount(readyCyber(), { initialRoute: 'overview', mountPicture: picture.adapter, mountCyber: cyber.adapter });
    const open = picture.mounts[0].options.openCyber;
    const navigation = open('assessment-selected');
    assert.equal(cyber.mounts.length, 0);
    picture.decision.resolve(true); assert.equal(await navigation, true);
    assert.equal(picture.destroys, 1); assert.equal(cyber.mounts.length, 1);
    assert.equal(cyber.mounts[0].options.initialAssessmentId, 'assessment-selected');
    assert.equal(cyber.mounts[0].options.generation, picture.mounts[0].options.generation);
    assert.equal(dom.window.location.hash, '#cyber-security');
    assert.equal(await open('assessment-stale'), false);
    const leaving = dom.controller.navigate('services'); cyber.decision.resolve(true); await leaving;
    await dom.controller.navigate('cyber-security');
    assert.equal(cyber.mounts.length, 2);
    assert.equal(Object.hasOwn(cyber.mounts[1].options, 'initialAssessmentId'), false);
    dom.controller.destroy();
});

test('cancelled Overview navigation and a replaced shell cannot retain or replay a selected target', async () => {
    let presentation, allow = false;
    const cyber = syntheticChild();
    const picture = () => ({ destroy() {}, requestLeave(commit) { if (allow) commit(); return Promise.resolve(allow); } });
    const dom = mount(readyCyber(), { initialRoute: 'overview', mountPicture: (_root, options) => {
        presentation = options; return picture();
    }, mountCyber: cyber.adapter });
    const oldOpen = presentation.openCyber;
    assert.equal(await oldOpen('assessment-cancelled'), false);
    assert.equal(cyber.mounts.length, 0); assert.equal(dom.root.querySelector('h1').textContent, 'Overview');
    allow = true; await dom.controller.navigate('cyber-security');
    assert.equal(cyber.mounts.length, 1);
    assert.equal(Object.hasOwn(cyber.mounts[0].options, 'initialAssessmentId'), false);
    shell.mount(dom.root, readyCyber(), { initialRoute: 'overview' });
    const stable = dom.root.textContent;
    assert.equal(await oldOpen('assessment-foreign-shell'), false);
    assert.equal(dom.root.textContent, stable); assert.equal(cyber.mounts.length, 1);
});

for (const state of ['planned', 'disabled']) test(`optional Cyber adapter never mounts a ${state} module`, () => {
    const child = syntheticChild(), model = clone(view()); model.modules.find(item => item.key === 'cyber_security').state = state;
    mount(model, { initialRoute: 'cyber-security', mountCyber: child.adapter });
    assert.equal(child.mounts.length, 0);
});

test('the demo host opens its assessment directly when it has no hub status reader', () => {
    const model = readyCyber(), cyber = syntheticChild();
    model.modules.find(item => item.key === 'ai_governance').state = 'ready';
    const dom = mount(model, { initialRoute: 'cyber-security', mountCyber: cyber.adapter, mountAiGovernance() {} });
    assert.equal(cyber.mounts.length, 1);
    assert.doesNotMatch(dom.root.textContent, /Checking saved progress|Choose an assessment/);
});

test('Cyber ready without an explicit adapter retains the original honest placeholder', () => {
    const dom = mount(readyCyber(), { initialRoute: 'cyber-security' });
    assert.equal(dom.root.querySelector('h1').textContent, 'All checks');
    assert.equal(dom.root.querySelectorAll('input').length, 0);
});

test('an unpermitted Cyber route never invokes the supplied adapter', () => {
    const child = syntheticChild(); mount(view({ role: 'viewer' }), { initialRoute: 'cyber-security', mountCyber: child.adapter });
    assert.equal(child.mounts.length, 0);
});

test('explicit ready Cyber receives an opaque generation and is destroyed exactly once before replacement', async () => {
    const child = syntheticChild(), dom = mount(readyCyber(), { initialRoute: 'cyber-security', mountCyber: child.adapter });
    assert.equal(child.mounts.length, 1); assert.ok(child.mounts[0].options.generation);
    const navigation = dom.controller.navigate('services'); await tick();
    assert.equal(child.destroys, 0); assert.equal(dom.root.querySelector('h1').textContent, 'All checks');
    child.decision.resolve(true); await navigation; await tick();
    assert.equal(child.destroys, 1); assert.equal(dom.root.querySelector('h1').textContent, 'Services');
    dom.controller.destroy(); assert.equal(child.destroys, 1);
});

test('Stay preserves the editor, focused control, fragment and current module link', async () => {
    const child = syntheticChild(), dom = mount(readyCyber(), { initialRoute: 'cyber-security', mountCyber: child.adapter });
    dom.window.location.hash = '#cyber-security'; child.mounts[0].input.focus();
    const navigation = dom.controller.navigate('services'); await tick(); child.decision.resolve(false); await navigation; await tick();
    assert.equal(child.destroys, 0); assert.equal(dom.root.querySelector('h1').textContent, 'All checks');
    assert.equal(dom.window.location.hash, '#cyber-security');
    assert.equal(dom.document.activeElement, child.mounts[0].input);
    assert.equal(dom.root.querySelector('.dashboard-rail').querySelector('[aria-current="page"]').dataset.module, 'cyber_security');
});

test('refused mobile navigation preserves the focused control and allows a later retry', async () => {
    let allowLeave = false, destroys = 0;
    const dom = mount(readyCyber(), { initialRoute: 'cyber-security', mountCyber: () => ({
        requestLeave(commit) { if (allowLeave) commit(); return Promise.resolve(allowLeave); },
        destroy() { destroys++; }
    }) });
    dom.window.location.hash = '#cyber-security';
    const navigation = dom.root.querySelector('.dashboard-mobile-nav');
    const home = navigation.querySelectorAll('[data-module]').find(item => item.dataset.module === 'overview');
    home.focus(); home.click(); await tick();
    assert.equal(navigation.querySelectorAll('[data-module]').find(item => item.dataset.module === 'overview'), home);
    assert.equal(home.closest('nav'), navigation);
    assert.equal(dom.document.activeElement, home);
    assert.equal(dom.root.querySelector('h1').textContent, 'All checks');
    assert.equal(dom.window.location.hash, '#cyber-security');
    assert.equal(navigation.querySelector('[aria-current="page"]').dataset.module, 'cyber_security');
    assert.equal(destroys, 0);

    allowLeave = true; home.click(); await tick();
    assert.equal(dom.root.querySelector('h1').textContent, 'Overview');
    assert.equal(dom.window.location.hash, '#overview');
    assert.equal(dom.document.activeElement.tagName, 'H1');
    assert.equal(navigation.querySelector('[aria-current="page"]').dataset.module, 'overview');
    assert.equal(destroys, 1);
});

test('repeated module destinations retain only the first accepted target', async () => {
    const child = syntheticChild(), dom = mount(readyCyber(), { initialRoute: 'cyber-security', mountCyber: child.adapter });
    const first = dom.controller.navigate('services'), second = dom.controller.navigate('overview');
    await tick(); child.decision.resolve(true); await Promise.all([first, second]); await tick();
    assert.equal(dom.root.querySelector('h1').textContent, 'Services');
    assert.equal(dom.window.location.hash, '#services'); assert.equal(child.destroys, 1);
});

test('forced tenant replacement destroys a pending child and invalidates its later navigation callback', async () => {
    const child = syntheticChild(), dom = mount(readyCyber(), { initialRoute: 'cyber-security', mountCyber: child.adapter });
    const priorGeneration = child.mounts[0].options.generation;
    const navigation = dom.controller.navigate('services'); await tick();
    const next = syntheticChild(); shell.mount(dom.root, readyCyber(), { initialRoute: 'cyber-security', mountCyber: next.adapter });
    assert.equal(child.destroys, 1); assert.notEqual(next.mounts[0].options.generation, priorGeneration);
    const stable = dom.root.textContent, focus = dom.document.activeElement, hash = dom.window.location.hash;
    child.decision.resolve(true); await navigation; await tick(); dom.controller.destroy();
    assert.equal(dom.root.textContent, stable); assert.equal(dom.document.activeElement, focus); assert.equal(dom.window.location.hash, hash);
    assert.equal(next.destroys, 0);
});

// A local deterministic history model can assert cursor/branch invariants. Real
// popstate/hashchange ordering and native browser acceptance remain separate.
function historyDom(options = {}) {
    const dom = createDom(), { window } = dom;
    const listeners = new Map();
    window.addEventListener = (name, handler) => { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(handler); };
    window.removeEventListener = (name, handler) => listeners.get(name)?.delete(handler);
    window.dispatch = name => { for (const handler of listeners.get(name) || []) handler({ type: name, state: window.history.state }); };
    window.listenerCount = name => listeners.get(name)?.size || 0;
    let cursor = 0, hash = '', entries = [{ state: { host: 'preserved' }, hash: '' }];
    const calls = [], pendingMoves = [];
    const emit = () => queueMicrotask(() => {
        window.dispatch('popstate');
        if (options.splitEvents) setImmediate(() => window.dispatch('hashchange'));
        else window.dispatch('hashchange');
    });
    const move = delta => { const next = cursor + delta; if (next < 0 || next >= entries.length) return; cursor = next; hash = entries[cursor].hash; emit(); };
    const push = (state, nextHash) => { entries = entries.slice(0, cursor + 1); entries.push({ state, hash: nextHash }); cursor += 1; hash = nextHash; };
    Object.defineProperty(window.location, 'hash', { get: () => hash, set: value => { if (value !== hash) { push(null, String(value)); queueMicrotask(() => window.dispatch('hashchange')); } } });
    window.history = {
        get state() { return entries[cursor].state; }, get length() { return entries.length; },
        pushState(state, _title, nextHash) { calls.push(['push', nextHash]); push(state, nextHash); },
        replaceState(state, _title, nextHash) { calls.push(['replace', nextHash]); hash = nextHash; entries[cursor] = { state, hash }; },
        go(delta) { calls.push(['go', delta]); if (options.deferGo) pendingMoves.push(delta); else move(delta); },
        back() { this.go(-1); }, forward() { this.go(1); }
    };
    return { ...dom, flushGo: () => { if (pendingMoves.length) move(pendingMoves.shift()); },
        historyState: () => ({ cursor, entries: clone(entries), calls: clone(calls), pendingMoves: [...pendingMoves] }) };
}

test('question history moves within the mounted assessment and restores its pointer only for the same organisation', async () => {
    const dom = historyDom();
    let presentation, shown, leaves = 0, mounts = 0;
    const adapter = (_root, input) => {
        presentation = input; mounts++;
        return { destroy() {}, requestLeave(commit) { leaves++; commit(); return Promise.resolve(true); },
            showQuestion(location) { if (location.assessmentId !== 'saved-assessment') return false; shown = location.questionIndex; return true; } };
    };
    const model = readyCyber();
    const controller = shell.mount(dom.root, model, { window: dom.window, initialRoute: 'cyber-security', mountCyber: adapter });
    presentation.onLocation({ assessmentId: 'saved-assessment', questionIndex: 0 });
    presentation.onLocation({ assessmentId: 'saved-assessment', questionIndex: 1 });
    presentation.onLocation({ assessmentId: 'saved-assessment', questionIndex: 2 });
    const count = dom.window.history.length;
    presentation.onLocation({ assessmentId: 'saved-assessment', questionIndex: 2 });
    assert.equal(dom.window.history.length, count);
    dom.window.history.back(); await tick();
    assert.equal(shown, 1); assert.equal(leaves, 0); assert.equal(mounts, 1);
    dom.window.history.forward(); await tick(); assert.equal(shown, 2);
    controller.destroy();
    const resumed = shell.mount(dom.root, model, { window: dom.window, initialRoute: 'cyber-security', mountCyber: adapter });
    assert.equal(presentation.initialAssessmentId, 'saved-assessment'); assert.equal(presentation.initialQuestionIndex, 2);
    dom.window.history.back(); await tick(); assert.equal(shown, 1);
    dom.window.history.forward(); await tick(); assert.equal(shown, 2);
    resumed.destroy();
    const another = clone(model); another.context.organisationId = 'another-organisation';
    const changed = shell.mount(dom.root, another, { window: dom.window, initialRoute: 'cyber-security', mountCyber: adapter });
    assert.equal(presentation.initialAssessmentId, undefined);
    changed.destroy();
});

test('cancelled organisation navigation returns to the actual history cursor without duplicate identities', async () => {
    const dom = historyDom(); let requests = 0;
    const controller = shell.mount(dom.root, readyCyber(), { initialRoute: 'cyber-security',
        mountCyber: () => ({ destroy() {}, requestLeave(commit) { commit(); return Promise.resolve(true); } }),
        onOpenOrganisations() { requests++; } });
    dom.window.location.hash = '#organisations'; await tick(); await tick();
    assert.equal(requests, 1);
    assert.equal(dom.historyState().cursor, 0);
    const ids = dom.historyState().entries.map(entry => entry.state.nofriesDashboard.entry);
    assert.equal(new Set(ids).size, ids.length);
    await controller.navigate('services');
    dom.window.history.back(); await tick(); await tick();
    assert.equal(dom.root.querySelector('h1').textContent, 'All checks');
    await controller.navigate('overview');
    assert.equal(dom.root.querySelector('h1').textContent, 'Overview');
    controller.destroy();
});

for (const managed of [false, true]) test(`repeating the current Services route preserves Back and Forward (${managed ? 'managed' : 'unmanaged'} history)`, async () => {
    const dom = historyDom();
    const options = { initialRoute: 'overview' };
    if (managed) options.mountCyber = () => ({ destroy() {}, requestLeave(commit) { commit(); return Promise.resolve(true); } });
    const controller = shell.mount(dom.root, readyCyber(), options);
    await controller.navigate('services');
    const repeatServices = async () => {
        const before = dom.historyState();
        dom.root.querySelector('.dashboard-rail').querySelector('[data-module="services"]').click();
        await tick();
        assert.equal(dom.historyState().cursor, before.cursor);
        assert.deepEqual(dom.historyState().entries, before.entries);
        assert.equal(dom.document.activeElement, dom.root.querySelector('h1'));
        for (const nav of [dom.root.querySelector('.dashboard-rail'), dom.root.querySelector('.dashboard-mobile-nav')]) {
            assert.equal(nav.querySelector('[aria-current="page"]').dataset.module, 'services');
        }
    };
    await repeatServices();
    dom.window.history.back(); await tick(); await tick();
    assert.equal(dom.root.querySelector('h1').textContent, 'Overview');
    dom.window.history.forward(); await tick(); await tick();
    assert.equal(dom.root.querySelector('h1').textContent, 'Services');
    await controller.navigate('cyber-security');
    dom.window.history.back(); await tick(); await tick();
    assert.equal(dom.root.querySelector('h1').textContent, 'Services');
    await repeatServices();
    dom.window.history.forward(); await tick(); await tick();
    assert.equal(dom.root.querySelector('h1').textContent, 'All checks');
});

test('#685: /dashboard#evidence without the Evidence module says so instead of "couldn\'t find that page"', () => {
    const dom = mount(view({ role: 'viewer' }), { initialRoute: '#evidence' });
    assert.equal(dom.root.querySelector('h1').textContent, 'Overview');
    assert.match(dom.root.textContent, /Evidence storage isn't available on this account yet, so we've taken you to Overview\./);
    assert.doesNotMatch(dom.root.textContent, /We couldn't find that page/);
});

test('selecting the current fallback module still replaces an invalid fragment with its canonical route', async () => {
    const dom = historyDom();
    dom.window.location.hash = '#unknown'; await tick();
    const controller = shell.mount(dom.root, view());
    assert.match(dom.root.textContent, /We couldn't find that page/);
    await controller.navigate('overview');
    assert.equal(dom.window.location.hash, '#overview');
    assert.equal(dom.root.querySelector('h1').textContent, 'Overview');
    assert.equal(dom.document.activeElement, dom.root.querySelector('h1'));
    assert.doesNotMatch(dom.root.textContent, /We couldn't find that page/);
});

test('the current Overview link returns from attention detail without adding a history entry', async () => {
    const dom = historyDom();
    dom.window.location.hash = '#overview'; await tick();
    shell.mount(dom.root, view());
    dom.root.querySelector('[data-attention="0"]').click();
    assert.match(dom.root.textContent, /Next action/);
    const before = dom.historyState();
    dom.root.querySelector('.dashboard-rail').querySelector('[data-module="overview"]').click();
    await tick();
    assert.equal(dom.root.querySelector('h1').textContent, 'Overview');
    assert.ok(dom.root.querySelector('[data-attention="0"]'));
    assert.equal(dom.document.activeElement, dom.root.querySelector('h1'));
    assert.deepEqual(dom.historyState().entries, before.entries);
});

test('owned Back cancellation restores the cursor and preserves the original forward branch', async () => {
    const dom = historyDom(), child = syntheticChild();
    const controller = shell.mount(dom.root, readyCyber(), { initialRoute: 'overview', mountCyber: child.adapter });
    await controller.navigate('cyber-security'); await tick(); child.mounts[0].input.focus();
    const before = dom.historyState(); assert.equal(before.cursor, 1);
    dom.window.history.back(); await tick(); assert.equal(dom.root.querySelector('h1').textContent, 'All checks');
    child.decision.resolve(false); await tick(); await tick();
    const after = dom.historyState();
    assert.equal(after.cursor, before.cursor); assert.deepEqual(after.entries, before.entries);
    assert.equal(dom.window.location.hash, '#cyber-security'); assert.equal(dom.document.activeElement, child.mounts[0].input);
    assert.equal(after.calls.filter(call => call[0] === 'push').length, before.calls.filter(call => call[0] === 'push').length);
});

test('owned Back acceptance navigates without adding or overwriting history entries', async () => {
    const dom = historyDom(), child = syntheticChild();
    const controller = shell.mount(dom.root, readyCyber(), { initialRoute: 'overview', mountCyber: child.adapter });
    await controller.navigate('cyber-security'); await tick(); const before = dom.historyState();
    dom.window.history.back(); await tick(); child.decision.resolve(true); await tick(); await tick();
    const after = dom.historyState(); assert.equal(after.cursor, 0); assert.deepEqual(after.entries, before.entries);
    assert.equal(dom.root.querySelector('h1').textContent, 'Overview'); assert.equal(child.destroys, 1);
    dom.window.history.forward(); await tick(); assert.equal(dom.root.querySelector('h1').textContent, 'All checks');
    assert.equal(child.mounts.length, 2);
});

test('split-task history pairs schedule only one deferred compensation and preserve the history cursor', async () => {
    const dom = historyDom({ splitEvents: true, deferGo: true }), child = syntheticChild();
    const controller = shell.mount(dom.root, readyCyber(), { initialRoute: 'overview', mountCyber: child.adapter });
    await controller.navigate('cyber-security'); await tick();
    const before = dom.historyState(); dom.window.history.back(); dom.flushGo();
    await tick(); await tick();
    assert.deepEqual(dom.historyState().pendingMoves, [1]);
    dom.flushGo(); await tick(); await tick();
    child.decision.resolve(false); await tick(); await tick();
    assert.deepEqual(dom.historyState().pendingMoves, []); assert.equal(dom.historyState().cursor, 1);
    assert.deepEqual(dom.historyState().entries, before.entries); assert.equal(child.destroys, 0);
});

test('foreign popstate followed in a later task by hashchange never tags the foreign entry as owned', async () => {
    const dom = historyDom({ splitEvents: true }), child = syntheticChild();
    const controller = shell.mount(dom.root, readyCyber(), { initialRoute: 'overview', mountCyber: child.adapter });
    await controller.navigate('cyber-security'); await tick();
    const foreign = { externalOwner: 'different-host-session' };
    dom.window.history.pushState(foreign, '', '#services'); dom.window.dispatch('popstate'); await tick();
    const goCount = dom.historyState().calls.filter(call => call[0] === 'go').length;
    dom.window.dispatch('hashchange'); await tick();
    assert.deepEqual(dom.window.history.state, foreign);
    assert.equal(dom.historyState().calls.filter(call => call[0] === 'go').length, goCount);
});


test('first baseline skips planned AI and opens the ready authorized Cyber module', () => {
    const model = clone(view({ empty: true }));
    model.modules.find(item => item.key === 'cyber_security').state = 'ready';
    let opened = 0;
    const dom = mount(model, { mountCyber: () => { opened++; return { destroy() {}, requestLeave(commit) { commit(); return Promise.resolve(true); } }; } });
    const baseline = buttons(dom).find(item => item.textContent === 'View All checks');
    assert.ok(baseline); assert.ok(!buttons(dom).some(item => item.textContent === 'View AI use check'));
    baseline.click(); assert.equal(opened, 1);
    assert.equal(dom.root.querySelector('h1').textContent, 'All checks');
});

test('first baseline has no action into planned or disabled assessment modules', () => {
    const dom = mount(view({ empty: true }));
    assert.ok(!buttons(dom).some(item => /^View (AI use check|All checks|IT review)$/.test(item.textContent)));
    assert.match(dom.root.textContent, /administrator can confirm your assessment scope/);
});


test('Overview uses the main navigation without duplicate module call-to-action cards', () => {
    const dom = mount(view({ empty: true }));
    assert.equal(dom.root.querySelectorAll('.dashboard-module-card').length, 0);
    assert.equal(dom.root.querySelector('.dashboard-availability'), null);
    assert.doesNotMatch(dom.root.textContent, /Other dashboard areas and availability/);
});

test('mobile Workspace opens the ready authorized Cyber module ahead of planned AI', () => {
    const model = clone(view({ empty: true })); model.modules.find(item => item.key === 'cyber_security').state = 'ready';
    let opened = 0;
    const dom = mount(model, { mountCyber: () => { opened++; return { destroy() {}, requestLeave(commit) { commit(); return Promise.resolve(true); } }; } });
    dom.root.querySelector('.dashboard-mobile-nav').querySelectorAll('[data-module]').find(item => item.dataset.module === 'cyber_security').click();
    assert.equal(opened, 1); assert.equal(dom.root.querySelector('h1').textContent, 'All checks');
});


test('disabled Board Reports keeps the disabled label even when Cyber picture is available', () => {
    const model = clone(view()); model.modules.find(item => item.key === 'cyber_security').state = 'ready';
    model.modules.find(item => item.key === 'board_reports').state = 'disabled';
    const options = { mountPicture: () => ({ destroy() {}, requestLeave(commit) { commit(); return Promise.resolve(true); } }) };
    const overview = mount(model, options);
    assert.doesNotMatch(overview.root.textContent, /Draft assessment snapshot/);
    const board = mount(model, { ...options, initialRoute: 'board-reports' });
    assert.doesNotMatch(board.root.textContent, /Draft assessment snapshot/);
    assert.match(board.root.textContent, /temporarily unavailable/);
});

test('the plan uses a customer-friendly name, not the stored code', () => {
    const dom = mount();
    const plan = dom.root.querySelector('.dashboard-subscription');
    assert.match(plan.textContent, /Your plan/);
    assert.match(plan.textContent, /Governance plan/);
    assert.doesNotMatch(plan.textContent, /Plan: Govern|not a security score/);
    const free = clone(view()); free.subscription = 'Score';
    const freeDom = mount(free);
    const freePlan = freeDom.root.querySelector('.dashboard-subscription');
    assert.match(freePlan.textContent, /Free plan/);
    assert.doesNotMatch(freePlan.textContent, /Score/);
    // #1092: the plan card links to a Managed IT enquiry.
    const managed = freePlan.querySelector('a');
    assert.equal(managed.textContent, 'Want it done for you?');
    assert.equal(managed.href, '/contact.html?service=managed_it');
    const help = [...freePlan.querySelectorAll('a')].find(link => link.textContent === 'Help');
    assert.equal(help.href, '/help.html');
    const services = mount(free, { initialRoute: 'services' });
    assert.match(services.root.querySelector('.dashboard-subscription-panel').textContent, /Your plan: Free plan/);
    assert.doesNotMatch(services.root.querySelector('.dashboard-subscription-panel').textContent, /Score/);
});

test('a free workspace with paid checks granted says so instead of Free plan (#1453)', () => {
    const free = clone(view()); free.subscription = 'Score';
    const paid = mount(free, { paidFrameworks: [{ profileId: 'nf-nist-csf-2-0-core', version: '2026-09-08.1' }] });
    assert.match(paid.root.querySelector('.dashboard-subscription').textContent, /Paid checks plan/);
    assert.doesNotMatch(paid.root.querySelector('.dashboard-subscription').textContent, /Free plan/);
    const none = mount(free, { paidFrameworks: [] });
    assert.match(none.root.querySelector('.dashboard-subscription').textContent, /Free plan/);
});

test('Checks stays expanded', () => {
    const dom = mount();
    const menu = dom.root.querySelector('.dashboard-menu-other');
    assert.equal(menu.tagName, 'DIV');
    assert.equal(menu.querySelector('summary'), null);
    assert.ok(menu.querySelector('[data-module="cyber_security"]'));
});

test('error summaries and scroll targets clear the sticky organisation bar', () => {
    const css = fs.readFileSync(path.join(__dirname, '../app/dashboard.css'), 'utf8');
    const bar = css.match(/\.nofries-dashboard \.dashboard-topbar \{ max-height: (\d+)rem;/);
    assert.ok(bar, 'the sticky bar has a bounded height');
    assert.match(css, /\.nofries-dashboard \.dashboard-topbar \{[^}]*position: sticky; top: 0;/);
    const rule = css.match(/\.nofries-dashboard :is\(([^)]*)\) \{ scroll-margin-top: (\d+)rem; \}/);
    assert.ok(rule);
    for (const target of ['.ncsc-errors', '.picture-top-gaps h3', '.ncsc-question', '.dashboard-main h1']) assert.ok(rule[1].split(', ').includes(target), target);
    assert.ok(Number(rule[2]) >= Number(bar[1]), 'scroll margin covers the tallest sticky bar');
});

test('the footer information time moves forward only for a later valid read', () => {
    const model = clone(view());
    const dom = mount(model);
    const stamp = () => dom.root.querySelector('.dashboard-provenance').querySelector('time');
    assert.equal(stamp().dateTime, model.generatedAt);
    // #1551 item 6: no caveat line on every page; the footer holds only the hidden stamp.
    const footer = dom.root.querySelector('.dashboard-provenance');
    assert.equal(footer.hidden, true);
    assert.doesNotMatch(footer.textContent, /audit|assurance|certification/);
    const original = stamp().textContent;
    const later = new Date(Date.parse(model.generatedAt) + 3 * 60000).toISOString();
    dom.controller.informationRead(later);
    assert.equal(stamp().dateTime, later);
    assert.notEqual(stamp().textContent, original);
    assert.match(stamp().textContent, /NZ time$/);
    for (const ignored of [model.generatedAt, '2000-01-01T00:00:00.000Z', 'not a time', 5, null]) {
        dom.controller.informationRead(ignored);
        assert.equal(stamp().dateTime, later);
    }
    dom.controller.navigate('services');
    assert.equal(stamp().dateTime, later);
    dom.controller.destroy();
});

test('the dashboard footer disclosure and organisations pill follow the page grid with 44px tap targets', () => {
    const home = fs.readFileSync(path.join(__dirname, '../home.css'), 'utf8');
    const css = fs.readFileSync(path.join(__dirname, '../app/dashboard.css'), 'utf8');
    // "About this site" uses the footer's width and margins, not x=0.
    assert.match(home, /body\[data-page="operator-dashboard"\] \.site-details \{ width: min\(1180px, calc\(100% - 40px\)\); margin-inline: auto;/);
    assert.match(home, /body\[data-page="operator-dashboard"\] \.site-details \{ width: min\(100% - 24px, 1180px\); \}/);
    assert.match(home, /body\[data-page="operator-dashboard"\] \.site-details > summary \{[^}]*min-height: 44px;/);
    // Full-width ready layouts keep the pill and footer on the header's gutter.
    const wide = css.slice(css.indexOf('keep the organisations pill and the footer'));
    assert.match(wide, /^[^]*?@media screen and \(min-width: 1220px\) \{[^]*?#dashboardChooser \{ margin-inline-start: 1rem; \}/);
    assert.match(wide, /:is\(\.dashboard-release-footer, \.site-details\) \{ width: auto; margin-inline: 1rem; \}/);
    const html = fs.readFileSync(path.join(__dirname, '../app/dashboard.html'), 'utf8');
    assert.match(html, /<details class="site-details">\s*<summary>About this site<\/summary>/);
});

test('keyboard focus scrolls clear of the sticky organisation bar on wider screens (#715)', () => {
    const css = fs.readFileSync(path.join(__dirname, '../app/dashboard.css'), 'utf8');
    assert.match(css, /@media screen and \(min-width: 48\.0625rem\) \{\s*html:has\(\.nofries-dashboard \.dashboard-topbar\) \{ scroll-padding-top: calc\(4\.5rem \+ 8px\); \}/);
    // The bar stops being sticky at 48rem and below, exactly where the padding stops.
    assert.match(css, /@media screen and \(max-width: 48rem\) \{[\s\S]*?\.nofries-dashboard \.dashboard-topbar \{ position: static;/);
});

test('#1084: ready Evidence, Board Reports, AI and IT pages open the host page, and stay Coming next without one', () => {
    const covered = [];
    for (const [key, option, route, title] of [['evidence', 'mountEvidence', 'evidence', 'Evidence'],
        ['board_reports', 'mountBoardReports', 'board-reports', 'Board Reports'],
        // #1082, #1083: the free AI use check and IT review use the same host hook.
        ['ai_governance', 'mountAiGovernance', 'ai-governance', 'AI use check'],
        ['it_optimisation', 'mountItOptimisation', 'it-optimisation', 'IT review']]) {
        const model = clone(view());
        const row = model.modules.find(item => item.key === key);
        if (!row) continue;
        row.state = 'ready'; covered.push(key);
        let opened = null, destroyed = 0;
        const dom = mount(model, { initialRoute: route, [option](root, presentation) {
            opened = presentation; root.textContent = 'host page';
            return { destroy() { destroyed++; } };
        } });
        assert.equal(dom.root.querySelector('h1').textContent, title);
        assert.ok(opened && typeof opened.navigate === 'function');
        assert.match(dom.root.querySelector('.dashboard-tool-workspace').textContent, /host page/);
        const link = dom.root.querySelector('.dashboard-rail').querySelector('[data-module="' + key + '"]');
        assert.doesNotMatch(link.textContent, /Coming next/);
        dom.controller.destroy();
        assert.equal(destroyed, 1);

        const bare = mount(model, { initialRoute: route });
        assert.match(bare.root.querySelector('.dashboard-rail').querySelector('[data-module="' + key + '"]').textContent, /Coming next/);
        assert.equal(bare.root.querySelector('.dashboard-tool-workspace'), null);
    }
    assert.deepEqual(covered, ['evidence', 'board_reports', 'ai_governance', 'it_optimisation']);
});

test('#1084: a page that fails to mount says so instead of breaking the dashboard', () => {
    const model = clone(view());
    const row = model.modules.find(item => item.key === 'evidence');
    if (!row) return;
    row.state = 'ready';
    const dom = mount(model, { initialRoute: 'evidence', mountEvidence() { throw new Error('boom'); } });
    assert.match(dom.root.querySelector('.dashboard-tool-workspace').textContent, /Evidence could not load/);
});

test('the sidebar shows the No Fries sign as inline SVG, not the old "NF" square (6 Dec 2026)', () => {
    const source = fs.readFileSync(path.join(__dirname, '../api/shared/protectedAssets/dashboardShell.js'), 'utf8');
    assert.match(source, /brand\.append\(brandSign\(\), element\('strong', '', 'No Fries'\)\);/);
    assert.doesNotMatch(source, /element\('span', 'dashboard-brand-mark', 'NF'\)/);
    // Inline SVG needs no image fetch, so it shows under the demo's img-src 'none'.
    assert.match(source, /doc\.createElementNS\(ns, 'svg'\)/);
    const favicon = fs.readFileSync(path.join(__dirname, '../favicon.svg'), 'utf8');
    for (const d of ['M18.5 24.5C27 28.5 37 28.5 45.5 24.5L42.5 50C42 53 22 53 21.5 50Z', 'M13.3 13.3L50.7 50.7']) {
        assert.ok(favicon.includes(d) && source.includes(d), d);
    }
});

test('wide desktop layouts spread cards and long lists across the screen, and only from 1220px', () => {
    const css = fs.readFileSync(path.join(__dirname, '../app/dashboard.css'), 'utf8');
    const start = css.indexOf('/* Wide desktop layouts:');
    assert.ok(start > 0, 'the wide layout block exists');
    const wide = css.slice(start);
    assert.match(wide, /^[^@]*@media screen and \(min-width: 1220px\) \{/);
    // Improvement Plan actions, Overview's first row and the answer pack no longer stack in one column.
    assert.match(wide, /\.improvement-plan-content > \.dashboard-panel:has\(> \.improvement-action-card\) \{ display: grid; grid-template-columns: repeat\(auto-fill, minmax\(min\(100%, 26rem\), 1fr\)\);/);
    assert.match(wide, /> :not\(\.improvement-action-card\) \{ grid-column: 1 \/ -1; \}/);
    assert.match(wide, /\.organisation-picture > div:has\(> \.picture-priority\):has\(> \.picture-actions\) \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
    assert.match(wide, /\.ncsc-questionnaire-answers > ol, \.nofries-dashboard \.ncsc-next-steps > ol \{ columns: 2 24rem;/);
    assert.match(wide, /> li \{ break-inside: avoid; \}/);
    // The demo matches the signed-in page width, and form controls keep a sensible size.
    assert.match(wide, /\.nofries-dashboard \.dashboard-main \{ max-width: none; \}/);
    assert.match(wide, /\.ncsc-questionnaire :is\(select, textarea, input:not\(\[type="checkbox"\], \[type="radio"\]\)\) \{ max-width: 48rem; \}/);
    // All five NCSC functions share one row only on very wide screens.
    assert.match(wide, /@media screen and \(min-width: 100rem\) \{\s*\/\*[^*]*\*\/\s*\.nofries-dashboard \.picture-live-grid \{ grid-template-columns: minmax\(0, 1\.4fr\) repeat\(5, minmax\(0, 1fr\)\); \}/);
});

test('design review 9 Dec: the Overview NCSC card leads with the gauge the picture supplies', () => {
    let figure = null;
    const picture = (_root, options) => {
        figure = _root.ownerDocument.createElement('svg');
        figure.setAttribute('class', 'nf-chart nf-chart-gauge');
        options.summary.report({ headline: '32% in place', band: { key: 'low', label: 'Needs work', percent: 32 }, note: 'Up to 41% if your 3 Unknown answers are Yes', figure }, () => {});
        return { destroy() {}, requestLeave(commit) { commit(); return Promise.resolve(true); } };
    };
    const dom = mount(readyCyber(), { mountPicture: picture, readOverviewCheck: () => Promise.resolve(null) });
    const card = dom.root.querySelector('.overview-check');
    assert.ok(card.classList.contains('has-figure'));
    assert.equal(card.children[1], figure);
    assert.equal(figure.getAttribute('aria-hidden'), 'true');
    assert.equal(card.querySelector('.overview-headline').textContent, '32% in place');
    // #1551: a plain verdict sits beside the score, coloured by its band.
    assert.equal(card.querySelector('.score-band').className, 'score-band score-band-low');
    assert.equal(card.querySelector('.score-band').textContent, 'Needs work');
    const plain = mount(readyCyber(), { mountPicture: (_root, options) => {
        options.summary.report({ headline: 'In progress', note: '3 of 16 answered' }, () => {});
        return { destroy() {}, requestLeave(commit) { commit(); return Promise.resolve(true); } };
    }, readOverviewCheck: () => Promise.resolve(null) });
    assert.ok(!plain.root.querySelector('.overview-check').classList.contains('has-figure'));
    assert.equal(plain.root.querySelector('.score-band'), null);
    // Mockup match: the headline stays for screen readers, the action is a small arrow button.
    assert.match(card.querySelector('.overview-headline').className, /visually-hidden/);
    assert.equal(card.querySelector('a').textContent, 'View results →');
});

test('checks that came with a paid plan are in the menu and open directly (#1566)', async () => {
    const opened = [];
    const paidHost = ref => { opened.push(ref.profileId); return { renderer: () => new Promise(() => {}), destroy() {}, live: () => true }; };
    const leave = { destroy() {}, requestLeave(commit) { commit(); return Promise.resolve(true); } };
    const dom = mount(readyCyber(), { paidHost, mountCyber: () => leave, mountPicture: () => leave,
        paidFrameworks: [{ moduleId: 'cyber_security', profileId: 'nf-nist-csf-2-0-core', version: '2026-09-08.1' }] });
    const menu = dom.root.querySelector('.dashboard-rail').querySelector('.dashboard-menu-other');
    const links = menu.querySelectorAll('.dashboard-paid-menu-link');
    assert.equal(links.length, 1);
    assert.match(links[0].textContent, /NIST CSF 2\.0/);
    assert.match(links[0].textContent, /Paid plan/);
    assert.doesNotMatch(menu.textContent, /ISO 27001|Health Level 2/);
    const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
    opened.length = 0;
    links[0].click(); await settle();
    assert.deepEqual(opened, ['nf-nist-csf-2-0-core']);
    assert.match(dom.root.textContent, /Opening assessment/);
    assert.equal(links[0].getAttribute('aria-current'), null);
    // From inside the checks area the same link opens the check again.
    const back = [...buttons(dom)].find(item => item.textContent === 'Back to assessment choices');
    back.click(); await settle();
    assert.match(dom.root.textContent, /Included with your paid plan/);
    opened.length = 0;
    dom.root.querySelector('.dashboard-rail').querySelector('.dashboard-paid-menu-link').click(); await settle();
    assert.deepEqual(opened, ['nf-nist-csf-2-0-core']);
    assert.match(dom.root.textContent, /Opening assessment/);
    dom.controller.destroy();
});

test('no paid checks means no paid menu links (#1566)', () => {
    const dom = mount(view(), { paidFrameworks: [], paidHost: () => ({ renderer: () => new Promise(() => {}), destroy() {}, live: () => true }) });
    assert.equal(dom.root.querySelectorAll('.dashboard-paid-menu-link').length, 0);
    dom.controller.destroy();
});
