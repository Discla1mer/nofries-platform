'use strict';

const assert = require('node:assert/strict');
const test = global.test || require('node:test');
const shell = require('../api/shared/protectedAssets/dashboardShell');
const { projectDashboard } = require('../api/shared/appLifecycle/dashboardProjection');
const { fixture } = require('./fixtures/dashboardFixture');
const { createDom } = require('./fixtures/dashboardDom');

const model = options => projectDashboard(fixture(options));
const consultant = { initialRoute: 'services', onOpenOrganisations() {} };
function overview(root) {
    return root.querySelectorAll('section').find(node => node.querySelector('h2')?.textContent === 'Client service overview');
}

test('shows only included service states on the selected client, without requesting or activating anything', () => {
    const dom = createDom();
    const first = model({ name: 'Kauri Test', service: 'managed_endpoint' });
    let sends = 0;
    shell.mount(dom.root, first, { ...consultant, contactRequest() { sends++; } });
    const section = overview(dom.root);
    assert.match(section.textContent, /Dashboard plan: Governance plan/);
    assert.deepEqual(section.querySelectorAll('h3').map(node => node.textContent), ['Patching and monitoring (RMM)']);
    assert.match(section.textContent, /Waiting for setup/);
    assert.doesNotMatch(section.textContent, /Backups|MDR|is active/i);
    assert.equal(section.querySelectorAll('button').length, 0);
    assert.equal(section.querySelectorAll('a').length, 0);
    assert.equal(sends, 0);
    const disclosure = dom.root.querySelectorAll('details').find(node =>
        node.querySelector('summary')?.textContent === 'Service catalogue and enquiries');
    assert.ok(disclosure); assert.ok(!disclosure.open);
    assert.ok(disclosure.querySelector('.dashboard-offer-panel'));

    shell.mount(dom.root, model({ name: 'Rimu Test', organisationId: 'synthetic-rimu', service: 'work_file_backup',
        enabled: { 'service:work_file_backup': false } }), consultant);
    const second = overview(dom.root);
    assert.match(second.textContent, /Backups\s*Included · unavailable/);
    assert.doesNotMatch(second.textContent, /Patching|Waiting for setup/);
    assert.doesNotMatch(dom.root.textContent, /Kauri Test/);
});

test('unreported rows are distinct from no included services', () => {
    const dom = createDom(), empty = model({ tier: 'dashboard_score' });
    shell.mount(dom.root, empty, consultant);
    assert.match(overview(dom.root).textContent, /No services are marked as included/);
    shell.mount(dom.root, { ...empty, services: [] }, consultant);
    assert.match(overview(dom.root).textContent, /No service status was reported/);
});

test('company Services and a projection without permission retain their original views', () => {
    const dom = createDom();
    shell.mount(dom.root, model(), { initialRoute: 'services' });
    assert.equal(overview(dom.root), undefined);
    assert.ok(dom.root.querySelector('.dashboard-subscription-panel'));
    shell.mount(dom.root, model({ role: 'fractional_advisor', service: 'fractional_advisory' }), consultant);
    assert.equal(overview(dom.root), undefined);
    assert.doesNotMatch(dom.root.textContent, /Service catalogue and enquiries/);
});
