'use strict';

// Settings > Data and privacy (#734 C) in the dashboard shell, with a scripted sender.
const shell = require('../api/shared/protectedAssets/dashboardShell');
const { projectDashboard } = require('../api/shared/appLifecycle/dashboardProjection');
const { fixture } = require('./fixtures/dashboardFixture');
const { createDom } = require('./fixtures/dashboardDom');

const flush = () => new Promise(resolve => setImmediate(resolve));
function mount(contactRequest) {
    const dom = createDom();
    const controller = shell.mount(dom.root, projectDashboard(fixture()), { initialRoute: 'settings', settingsAccount: { name: 'Alex Example' },
        ...(contactRequest ? { contactRequest } : {}) });
    const walk = node => [node, ...node.children.flatMap(walk)];
    const byId = id => walk(dom.root).find(node => node.id === id) || null;
    const links = () => walk(dom.root).filter(node => node.tagName === 'A');
    return { controller, byId, links };
}

test('without contact requests Settings keeps the privacy notice link only', () => {
    const h = mount();
    expect(h.byId('privacy-request-export')).toBeNull();
    expect(h.links().some(link => link.textContent === 'Request a data export or deletion' && link.href === '/privacy.html#requests')).toBe(true);
    h.controller.destroy();
});

test('an export request is sent once per click and confirmed with the response time', async () => {
    const send = jest.fn(async () => 'requested');
    const h = mount(send);
    h.byId('privacy-request-export').click(); await flush();
    expect(send).toHaveBeenCalledWith('privacy_export');
    expect(h.byId('privacy-request-status').textContent).toBe('We have your request for a copy of your information. We will reply by email within 20 working days.');
    send.mockResolvedValueOnce('already_requested');
    h.byId('privacy-request-export').click(); await flush();
    expect(h.byId('privacy-request-status').textContent).toContain('A request like this was already sent for your organisation today.');
    send.mockResolvedValueOnce('failed');
    h.byId('privacy-request-export').click(); await flush();
    expect(h.byId('privacy-request-status').textContent).toContain('Your request was not sent.');
    h.controller.destroy();
});

test('a deletion request needs a second click and deletes nothing itself', async () => {
    const send = jest.fn(async () => 'requested');
    const h = mount(send);
    const deletion = h.byId('privacy-request-deletion');
    deletion.click(); await flush();
    expect(send).not.toHaveBeenCalled();
    expect(deletion.textContent).toBe('Confirm deletion request');
    expect(h.byId('privacy-request-status').textContent).toBe('We will confirm with you by email before deleting anything.');
    deletion.click(); await flush();
    expect(send).toHaveBeenCalledWith('privacy_deletion');
    expect(h.byId('privacy-request-status').textContent).toBe('We have your request to delete your information. We will reply by email within 20 working days.');
    expect(h.links().some(link => link.textContent === 'How we handle privacy requests' && link.href === '/privacy.html#requests')).toBe(true);
    h.controller.destroy();
});
