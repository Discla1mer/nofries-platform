'use strict';

// Settings → Your account shows the signed-in name and email. Microsoft fills an
// unset display name with "unknown", which must not be shown as a name.
const shell = require('../api/shared/protectedAssets/dashboardShell');
const { projectDashboard } = require('../api/shared/appLifecycle/dashboardProjection');
const { fixture } = require('./fixtures/dashboardFixture');
const { createDom } = require('./fixtures/dashboardDom');

function accountText(settingsAccount) {
    const dom = createDom();
    const controller = shell.mount(dom.root, projectDashboard(fixture()), { initialRoute: 'settings', settingsAccount });
    const walk = node => [node, ...node.children.flatMap(walk)];
    const texts = walk(dom.root).filter(node => node.tagName === 'P').map(node => node.textContent);
    controller.destroy();
    return texts;
}

test('a real name and the email are both shown', () => {
    const texts = accountText({ name: 'Alex Example', label: 'alex@example.test' });
    expect(texts).toContain('Alex Example');
    expect(texts).toContain('alex@example.test');
});

test.each(['unknown', 'Unknown', ' UNKNOWN '])('the placeholder name %p is hidden and the email stays', name => {
    const texts = accountText({ name, label: 'alex@example.test' });
    expect(texts.some(text => text.trim().toLocaleLowerCase() === 'unknown')).toBe(false);
    expect(texts).toContain('alex@example.test');
});

test('with only the placeholder name and no email, Settings says you are signed in', () => {
    expect(accountText({ name: 'unknown' })).toContain('You are signed in.');
});
