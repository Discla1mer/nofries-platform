'use strict';

const registry = require('../api/shared/protectedAssets/dashboardRegistry');
const { mount } = require('../api/shared/protectedAssets/dashboardShell');
const { projectDashboard } = require('../api/shared/appLifecycle/dashboardProjection');
const { fixture } = require('./fixtures/dashboardFixture');
const { createDom } = require('./fixtures/dashboardDom');

const health = registry.paidFrameworks.find(ref => ref.profileId === 'nf-health-level-2-readiness');
const tick = () => new Promise(resolve => setImmediate(resolve));
async function hub({ paid, unavailable, missing } = {}) {
    const model = JSON.parse(JSON.stringify(projectDashboard(fixture())));
    for (const item of model.modules) item.state = 'ready';
    model.modules.push(...registry.readinessChecks.filter(item => item.key !== missing)
        .map(({ key }) => ({ key, state: key === unavailable ? 'disabled' : 'ready' })));
    const dom = createDom();
    const mountCheck = jest.fn(() => ({ destroy() {} }));
    const readToolCheckStatus = jest.fn(() => ({ state: 'empty' }));
    const collection = { summary: () => ({ assessmentId: 'fictional-1', answered: 1, total: 2 }),
        mount: jest.fn(() => ({ destroy() {} })) };
    const paidHost = jest.fn((ref, live) => ({ live, destroy() {}, renderer: async () => collection }));
    const controller = mount(dom.root, model, {
        initialRoute: 'cyber-security', paidFrameworks: paid, paidHost, readToolCheckStatus,
        mountCyber: Object.assign(() => {}, { readCheckStatus: () => ({ state: 'empty' }) }),
        readinessMounts: Object.fromEntries(registry.readinessChecks.map(item => [item.key, mountCheck])),
        mountItOptimisation: mountCheck, mountAiGovernance: mountCheck
    });
    await tick();
    const chooser = dom.root.querySelector('.check-job-chooser');
    const select = chooser?.querySelector('select');
    const choose = key => {
        select.value = key;
        for (const listener of select.events.change) listener();
    };
    return { ...dom, controller, chooser, select, choose, readToolCheckStatus, mountCheck, paidHost, collection };
}

test.each([
    ['nz_privacy', 'Brief an NZ privacy officer', 'NZ Privacy · Free', 'Access and correction requests'],
    ['essential_eight_ml1', 'Respond to an AU tender', 'Essential Eight ML1 · Free', 'Regular backups']
])('the optional %s example leaves all six checks in place and opens the usual route', async (key, job, title, example) => {
    const h = await hub({ paid: [] });
    const cards = h.root.querySelector('.dashboard-service-cards');
    const before = [...cards.children];
    expect(cards.querySelectorAll('.check-hub-card')).toHaveLength(6);
    expect(h.chooser.querySelector('button')).toBeNull();
    expect(h.select.querySelectorAll('option').find(row => row.value === key).textContent).toBe(job);
    h.readToolCheckStatus.mockClear();
    h.choose(key);
    const result = h.chooser.querySelector('[aria-live="polite"]');
    expect(result.textContent).toContain(title);
    expect(result.textContent).toContain('Fictional example');
    expect(result.textContent).toContain(example);
    h.choose('');
    expect(result.textContent).toBe('');
    expect(cards.children).toEqual(before);
    expect(h.readToolCheckStatus).not.toHaveBeenCalled();
    expect(h.mountCheck).not.toHaveBeenCalled();
    h.choose(key);
    result.querySelector('button').click();
    await tick();
    expect(h.window.location.hash).toBe('#' + key.replaceAll('_', '-'));
    expect(h.mountCheck).toHaveBeenCalledTimes(1);
    h.controller.destroy();
});

test('a locked clinic example focuses the existing Health tile without reading a paid record', async () => {
    const h = await hub({ paid: [] });
    h.choose(health.profileId);
    expect(h.chooser.textContent).toContain('Health Level 2 readiness · Paid');
    expect(h.chooser.textContent).toContain('Privileged account MFA is unverified');
    h.chooser.querySelector('button').click();
    expect(h.document.activeElement.classList.contains('dashboard-paid-check-tile')).toBe(true);
    expect(h.document.activeElement.textContent).toContain(health.label);
    expect(h.root.querySelectorAll('.dashboard-framework-contact')).toHaveLength(1);
    expect(h.paidHost).not.toHaveBeenCalled();
    h.controller.destroy();
});

test('an included clinic check reuses the saved draft from its card', async () => {
    const h = await hub({ paid: [health] });
    h.choose(health.profileId);
    expect(h.paidHost).toHaveBeenCalledTimes(1);
    h.chooser.querySelector('button').click();
    await tick();
    expect(h.collection.mount).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        ref: health, assessmentId: 'fictional-1'
    }));
    h.controller.destroy();
});

test('no job is offered for an unavailable or omitted check, or when paid checks are off', async () => {
    const h = await hub({ unavailable: 'nz_privacy', missing: 'essential_eight_ml1' });
    expect(h.chooser).toBeNull();
    expect(h.root.querySelector('.check-hub-card')).toBeTruthy();
    h.controller.destroy();
});
