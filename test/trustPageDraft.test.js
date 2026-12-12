'use strict';

const shell = require('../api/shared/protectedAssets/dashboardShell');
const { projectDashboard } = require('../api/shared/appLifecycle/dashboardProjection');
const { fixture } = require('./fixtures/dashboardFixture');
const { createDom } = require('./fixtures/dashboardDom');

const flush = () => new Promise(resolve => setImmediate(resolve));
const done = headline => ({ state: 'done', date: '2026-12-11T23:15:00.000Z',
    result: { headline, note: 'private explanation' }, id: 'private identifier' });
const listing = { schemaVersion: 1, resultsAvailable: true, expiryDays: [30, 90], defaultExpiryDays: 90, links: [] };
const walk = root => [root, ...root.children.flatMap(walk)];

function mount(extra = {}) {
    const { root } = createDom();
    const base = projectDashboard(fixture({ empty: true }));
    const model = { ...base, services: [], modules: ['overview', 'cyber_security', 'essential_eight_ml1', 'nz_privacy']
        .map(key => ({ key, state: 'ready' })) };
    const shareLinks = { read: jest.fn(async () => listing), isCurrent: () => true, create: jest.fn(), revoke: jest.fn() };
    const cyber = jest.fn(async () => done('81% in place'));
    const tool = jest.fn(async () => done('7 of 8 practices in place'));
    const controller = shell.mount(root, model, { initialRoute: 'settings', settingsAccount: { name: 'Synthetic editor' },
        shareLinks, mountCyber: Object.assign(() => {}, { readCheckStatus: cyber }),
        readinessMounts: { essential_eight_ml1() {}, nz_privacy() {}, au_privacy() {} }, readToolCheckStatus: tool, ...extra });
    const section = walk(root).find(node => node.id === 'trust-page-draft');
    const nodes = section ? walk(section) : [];
    const inputs = nodes.filter(node => node.type === 'checkbox');
    const [preview, clear] = nodes.filter(node => node.tagName === 'BUTTON');
    const page = () => walk(section).find(node => node.tagName === 'ARTICLE');
    function toggle(index) {
        const input = inputs[index];
        input.checked = !input.checked;
        for (const change of input.events.change) change();
    }
    return { root, section, controller, inputs, preview, clear, toggle, page, cyber, tool, shareLinks };
}

test('requires a negotiated share port and mounted checks in the selected organisation', () => {
    for (const extra of [{ shareLinks: undefined }, { mountCyber: undefined, readinessMounts: {} }]) {
        const h = mount(extra);
        expect(h.section).toBeUndefined();
        h.controller.destroy();
    }
});

test('starts empty, reads only the chosen checks, projects just the headlines and NZ dates and never shares', async () => {
    const h = mount();
    expect(h.inputs).toHaveLength(3);
    expect(h.section.textContent).not.toContain('AU Privacy');
    expect(h.preview.disabled).toBe(true);
    expect(h.inputs.some(item => item.checked)).toBe(false);
    expect(h.cyber).not.toHaveBeenCalled();
    expect(h.tool).not.toHaveBeenCalled();
    h.toggle(0); h.toggle(1);
    h.preview.click(); await flush();
    expect(h.cyber).toHaveBeenCalledTimes(1);
    expect(h.tool).toHaveBeenCalledTimes(1);
    expect(h.tool).toHaveBeenCalledWith('essential_eight_ml1', expect.any(Function));
    expect(h.section.textContent).toContain('Private preview');
    expect(h.section.textContent).toContain('90 days');
    expect(h.section.textContent).toContain('revoke');
    const text = h.page().textContent;
    expect(text).toContain('Harbour Workshop');
    expect(text).toContain('81% in place');
    expect(text).toContain('7 of 8 practices in place');
    expect(text).toContain('12 Dec 2026');
    expect(text).not.toMatch(/NZ Privacy|Synthetic editor|private explanation|private identifier/);
    expect(h.shareLinks.create).not.toHaveBeenCalled();
    expect(h.shareLinks.revoke).not.toHaveBeenCalled();
    h.toggle(1);
    expect(h.page()).toBeUndefined();
    h.clear.click();
    expect(h.inputs.some(item => item.checked)).toBe(false);
    expect(h.preview.disabled).toBe(true);
    h.controller.destroy();
});

test.each([null, { state: 'draft' }, done('private notes'), done('9 of 8 practices in place'), { ...done('1 of 2 practices in place'), date: null }])(
    'a missing or incomplete check withholds the entire preview', async result => {
        const h = mount();
        h.toggle(0); h.toggle(1);
        h.tool.mockResolvedValueOnce(result);
        h.preview.click(); await flush();
        expect(h.page()).toBeUndefined();
        expect(h.section.textContent).toContain('No completed score for Essential Eight');
        expect(h.section.textContent).not.toContain('private notes');
        h.controller.destroy();
    });

test('rechecks share access and replaces stale results before retrying', async () => {
    const h = mount();
    h.toggle(0); h.preview.click(); await flush();
    expect(h.page()).toBeDefined();
    h.shareLinks.read.mockRejectedValueOnce(new Error('private detail'));
    h.preview.click();
    expect(h.page()).toBeUndefined();
    await flush();
    expect(h.section.textContent).toContain('Could not confirm');
    expect(h.section.textContent).not.toContain('private detail');
    expect(h.cyber).toHaveBeenCalledTimes(1);
    h.cyber.mockResolvedValueOnce(done('59% in place'));
    h.preview.click(); await flush();
    expect(h.page().textContent).toContain('59% in place');
    h.controller.destroy();
});

test.each(['clear', 'change', 'lost access', 'switch'])('ignores a late check after %s', async action => {
    const h = mount();
    let finish;
    h.cyber.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    h.toggle(0); h.preview.click(); await flush();
    if (action === 'clear') h.clear.click();
    if (action === 'change') h.toggle(1);
    if (action === 'lost access') h.shareLinks.isCurrent = () => false;
    if (action === 'switch') h.controller.destroy();
    finish(done('81% in place')); await flush();
    expect(h.page()).toBeUndefined();
    h.controller.destroy();
});

test('a saved name correction updates the open preview and subsequent previews', async () => {
    const profile = { revision: 0, displayName: null, website: null, industry: null, region: null, sizeBand: null,
        boardName: null, boardRole: null, choices: { industries: [], regions: [], sizeBands: [] } };
    const h = mount({ organisationProfile: { read: async () => profile,
        save: async values => ({ status: 'saved', profile: { ...profile, ...values, revision: 1 } }) } });
    h.toggle(0); h.preview.click(); await flush();
    const field = walk(h.root).find(node => node.id === 'organisation-profile-displayName');
    field.value = 'Kauri Example';
    for (const submit of field.closest('form').events.submit) submit({ preventDefault() {} });
    await flush();
    expect(h.page().textContent).toContain('Kauri Example');
    h.preview.click(); await flush();
    expect(h.page().textContent).toContain('Kauri Example');
    h.controller.destroy();
});
