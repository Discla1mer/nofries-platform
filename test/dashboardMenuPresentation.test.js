'use strict';

const assert = require('node:assert/strict');
const test = global.test || require('node:test');
const registry = require('../api/shared/protectedAssets/dashboardRegistry');
const shell = require('../api/shared/protectedAssets/dashboardShell');
const { projectDashboard } = require('../api/shared/appLifecycle/dashboardProjection');
const { fixture } = require('./fixtures/dashboardFixture');
const { createDom } = require('./fixtures/dashboardDom');

const clone = value => JSON.parse(JSON.stringify(value));
const projection = options => projectDashboard(fixture(options));
const ready = () => {
    const model = clone(projection());
    model.modules.find(item => item.key === 'cyber_security').state = 'ready';
    return model;
};
const mount = (model = ready(), options = {}) => {
    const dom = createDom();
    return { ...dom, controller: shell.mount(dom.root, model, options) };
};
const menus = dom => [dom.root.querySelector('.dashboard-rail').querySelector('nav'),
    dom.root.querySelector('.dashboard-mobile-nav')];
const links = node => node ? node.querySelectorAll('[data-module]') : [];
const moduleKeys = node => links(node).map(item => item.dataset.module);
const primary = menu => menu.querySelector('.dashboard-menu-primary');
const other = menu => menu.querySelector('.dashboard-menu-other');
const linkFor = (menu, key) => links(menu).find(item => item.dataset.module === key);
const currentKeys = menu => menu.querySelectorAll('[aria-current="page"]').map(item => item.dataset.module);
const tick = () => new Promise(resolve => setImmediate(resolve));

// Joel, 6 Dec 2026: every page is listed; "More tools" is a heading, not a collapsed group.
test('ready workspace destinations lead both menus while every other permitted page is listed under More tools', () => {
    const dom = mount();
    for (const menu of menus(dom)) {
        assert.equal(primary(menu).querySelector('.dashboard-eyebrow').textContent, 'Workspace');
        assert.deepEqual(moduleKeys(primary(menu)), ['overview', 'cyber_security', 'services']);
        assert.equal(other(menu).tagName, 'DIV');
        assert.equal(other(menu).querySelector('.dashboard-eyebrow').textContent, 'More tools');
        assert.equal(other(menu).querySelector('summary'), null);
        assert.deepEqual(moduleKeys(other(menu)), ['ai_governance', 'it_optimisation', 'improvement_plan', 'evidence', 'board_reports']);
        assert.deepEqual(currentKeys(menu), ['overview']);
        assert.equal(menu.querySelectorAll('button').length, 0);
        assert.equal(menu.querySelectorAll('[role="menu"]').length, 0);
        assert.equal(menu.querySelectorAll('[role="menuitem"]').length, 0);
    }
});

for (const options of [{ role: 'viewer' }, { tier: 'dashboard_score' },
    { role: 'fractional_advisor', service: 'fractional_advisory' }]) {
    test(`grouping preserves the server permission subset for ${options.role || options.tier}`, () => {
        const model = projection(options), before = JSON.stringify(model);
        const dom = mount(model);
        const permitted = registry.modules.filter(item => model.modules.some(module => module.key === item.key));
        const expectedPrimary = permitted.filter(item => ['overview', 'cyber_security', 'services'].includes(item.key) &&
            model.modules.find(module => module.key === item.key).state === 'ready');
        for (const menu of menus(dom)) {
            assert.deepEqual(moduleKeys(primary(menu)), expectedPrimary.map(item => item.key));
            assert.deepEqual(moduleKeys(menu).slice().sort(), permitted.map(item => item.key).sort());
            for (const item of registry.modules) {
                assert.equal(links(menu).filter(link => link.dataset.module === item.key).length,
                    permitted.includes(item) ? 1 : 0);
            }
        }
        assert.equal(JSON.stringify(model), before);
    });
}

test('planned and disabled modules stay secondary with truthful state labels, including disabled Cyber', () => {
    const model = ready();
    model.modules.find(item => item.key === 'cyber_security').state = 'disabled';
    model.modules.find(item => item.key === 'board_reports').state = 'ready';
    model.summary = { state: 'empty', attention: [], metrics: [] };
    // #1084: a ready Board Reports page is Available once the host supplies its renderer.
    const dom = mount(model, { mountBoardReports() { return { destroy() {} }; } });
    for (const menu of menus(dom)) {
        assert.deepEqual(moduleKeys(primary(menu)), ['overview', 'services']);
        assert.match(linkFor(other(menu), 'cyber_security').textContent, /Cyber Security.*Unavailable/);
        assert.match(linkFor(other(menu), 'ai_governance').textContent, /AI Governance and Strategy.*Coming next/);
        assert.doesNotMatch(linkFor(other(menu), 'ai_governance').textContent, /Included/);
        assert.equal(model.modules.find(item => item.key === 'improvement_plan').state, 'planned');
        assert.equal(linkFor(other(menu), 'improvement_plan').querySelector('.dashboard-menu-state').textContent, 'Included · coming next');
        // A ready page needs no note now that every page is listed.
        assert.equal(linkFor(other(menu), 'board_reports').querySelector('.dashboard-menu-state'), null);
    }
    linkFor(menus(dom)[0], 'cyber_security').click();
    assert.match(dom.root.querySelector('main').textContent, /temporarily unavailable/);
    assert.equal(dom.root.querySelector('.ncsc-questionnaire'), null);
});

test('menu links retain canonical fragments and native anchor semantics', () => {
    const dom = mount();
    for (const menu of menus(dom)) {
        for (const link of links(menu)) {
            const item = registry.modules.find(module => module.key === link.dataset.module);
            assert.equal(link.tagName, 'A');
            assert.equal(link.href, '#' + item.route);
            assert.equal(link.getAttribute('role'), null);
            assert.equal(link.getAttribute('tabindex'), null);
        }
        assert.equal(other(menu).getAttribute('role'), null);
        assert.doesNotMatch(menu.textContent, /Settings|Billing|Users/);
    }
});

test('secondary deep links expose the current route through accepted navigation', async () => {
    const dom = mount(ready(), { initialRoute: '#board-reports' });
    for (const menu of menus(dom)) {
        assert.deepEqual(currentKeys(menu), ['board_reports']);
    }
    await dom.controller.navigate('services', true);
    for (const menu of menus(dom)) assert.deepEqual(currentKeys(menu), ['services']);
    await dom.controller.navigate('evidence', true);
    for (const menu of menus(dom)) {
        assert.deepEqual(currentKeys(menu), ['evidence']);
    }
    assert.equal(dom.window.location.hash, '#evidence');
    assert.equal(dom.document.activeElement.textContent, 'Evidence');
});

test('ready Cyber has no duplicate planned sibling links above the assessment workspace', () => {
    const dom = mount(ready(), { initialRoute: '#cyber-security' });
    assert.equal(dom.root.querySelector('main').querySelector('.dashboard-group-links'), null);
    for (const menu of menus(dom)) assert.ok(linkFor(other(menu), 'ai_governance'));
});

test('secondary links retain the existing leave guard through Stay, repeated clicks and a later accepted route', async () => {
    let resolveDecision, pendingCommit, requests = 0, destroys = 0, input;
    const dom = mount(ready(), { initialRoute: '#cyber-security', mountCyber(root) {
        input = root.ownerDocument.createElement('input');
        input.value = 'Synthetic unsaved assessment'; root.append(input);
        return { destroy() { destroys++; }, requestLeave(commit) {
            requests++; pendingCommit = commit;
            return new Promise(resolve => { resolveDecision = allowed => { if (allowed) pendingCommit(); resolve(allowed); }; });
        } };
    } });
    dom.window.location.hash = '#cyber-security';
    const menu = menus(dom)[1], disclosure = other(menu), evidence = linkFor(menu, 'evidence');
    evidence.focus(); evidence.click(); linkFor(menu, 'services').click(); await tick();
    assert.equal(requests, 1);
    assert.deepEqual(currentKeys(menu), ['cyber_security']);
    assert.equal(dom.root.querySelector('h1').textContent, 'Cyber Security');
    resolveDecision(false); await tick();
    assert.equal(destroys, 0);
    assert.equal(input.value, 'Synthetic unsaved assessment');
    assert.ok(input.parentElement);
    assert.equal(dom.document.activeElement, evidence);
    assert.equal(dom.window.location.hash, '#cyber-security');
    assert.equal(other(menu), disclosure);
    assert.equal(linkFor(menu, 'evidence'), evidence);
    evidence.click(); await tick(); resolveDecision(true); await tick();
    assert.equal(requests, 2); assert.equal(destroys, 1);
    assert.equal(dom.root.querySelector('h1').textContent, 'Evidence');
    assert.equal(dom.window.location.hash, '#evidence');
    assert.equal(dom.document.activeElement.textContent, 'Evidence');
    assert.deepEqual(currentKeys(menu), ['evidence']);
});

test('compact menu retains the same permitted links, names, states and navigation', async () => {
    const dom = mount();
    const toggle = dom.root.querySelector('.dashboard-rail-toggle');
    const menu = menus(dom)[0];
    assert.ok(linkFor(menu, 'overview').querySelector('.dashboard-icon').querySelector('svg'));
    const before = links(menu).map(link => [link.href, link.textContent]);
    assert.equal(toggle.getAttribute('aria-controls'), menu.id);
    toggle.click();
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(toggle.getAttribute('aria-label'), 'Expand workspace menu');
    assert.deepEqual(links(menu).map(link => [link.href, link.textContent]), before);
    linkFor(menu, 'services').click();
    await tick();
    assert.deepEqual(currentKeys(menu), ['services']);
    toggle.click();
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(toggle.getAttribute('aria-label'), 'Collapse workspace menu');
});
