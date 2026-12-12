'use strict';

const { mount } = require('../api/shared/protectedAssets/policyDraft');
const { createDom } = require('./fixtures/dashboardDom');

function setup() {
    const { root, window } = createDom();
    let current = true;
    const handle = mount(root, () => current, {
        controls: [{ id: 'test-1', title: 'Restore test' }], profileRef: { profileVersion: 'test' }
    });
    const button = text => root.querySelectorAll('button').find(el => el.textContent === text);
    const select = root.querySelector('select');
    const form = root.querySelector('form');
    const inputs = form.querySelectorAll('input');
    const start = index => { select.selectedIndex = index; button('Start draft').click(); };
    const fire = event => form.events[event].forEach(fn => fn({ preventDefault() {} }));
    return { root, window, handle, inputs, start, fire, body: root.querySelector('textarea'), expire() { current = false; } };
}

test.each(['Information security', 'Acceptable use', 'Access', 'Backup', 'Incident response', 'Privacy', 'AI use']
    .map((title, i) => [i + 1, title]))('template %i starts a new %s draft', (i, title) => {
    const { inputs, start, body } = setup();
    start(i);
    expect(inputs[0].value).toBe(title);
    expect(body.value).toMatch(/^We /);
});

test('leaving a changed draft needs confirmation and a stale draft cannot be previewed', () => {
    const { root, window, handle, inputs, start, fire, body, expire } = setup();
    const accept = jest.fn();
    handle.requestLeave(accept);
    start(0);
    expect(body.value).toBe('');
    body.value = 'Synthetic policy';
    ['Backup', 'Owner', 'Director', '1', '2027-01-01'].forEach((value, i) => { inputs[i].value = value; });
    expect(window.listenerCount('beforeunload')).toBe(0);
    fire('input');
    fire('input');
    expect(window.listenerCount('beforeunload')).toBe(1);
    window.confirm = jest.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    handle.requestLeave(accept);
    expect(accept).toHaveBeenCalledTimes(1);
    handle.requestLeave(accept);
    expect(accept).toHaveBeenCalledTimes(2);
    expire();
    fire('submit');
    expect(root.querySelector('.policy-copy').textContent).toBe('');
    handle.destroy();
    expect(window.listenerCount('beforeunload')).toBe(0);
    expect(body.value).toBe('');
    expect(root.children).toEqual([]);
});

test('an unowned history entry cannot silently destroy a changed Evidence draft', async () => {
    const { projectDashboard } = require('../api/shared/appLifecycle/dashboardProjection');
    const shell = require('../api/shared/protectedAssets/dashboardShell');
    const { fixture } = require('./fixtures/dashboardFixture');
    const model = JSON.parse(JSON.stringify(projectDashboard(fixture())));
    model.modules.find(item => item.key === 'evidence').state = 'ready';
    const { root, window } = createDom();
    window.history.go = jest.fn();
    const listen = window.addEventListener;
    window.addEventListener = (type, fn) => listen(type, type === 'popstate' ? () => fn({ type }) : fn);
    window.confirm = jest.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    const controller = shell.mount(root, model, { initialRoute: 'evidence', mountImprovement: jest.fn(),
        mountEvidence: node => mount(node, () => true, { controls: [], profileRef: { profileVersion: 'test' } }) });
    const form = root.querySelector('.policy-draft').querySelector('form');
    form.events.change.forEach(fn => fn());
    window.location.hash = '#overview';
    window.dispatch('popstate');
    await new Promise(resolve => setImmediate(resolve));
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe('#evidence');
    expect(window.listenerCount('beforeunload')).toBe(1);
    await controller.navigate('overview');
    expect(window.confirm).toHaveBeenCalledTimes(2);
    expect(window.listenerCount('beforeunload')).toBe(0);
    controller.destroy();
});
