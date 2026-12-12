'use strict';

const { createDom } = require('./fixtures/dashboardDom');
require('../api/shared/protectedAssets/policyLibrary');

test('the old draft stays locked until the published policy has loaded', async () => {
    const { root, window } = createDom();
    window.confirm = () => true;
    const policy = { id: 'policy', title: 'Backup', version: 1, revision: 1, controls: [], body: 'Restore monthly',
        due: '2027-06-01', owner: 'Lead', approver: 'Director' };
    let finish;
    const published = new Promise(resolve => { finish = resolve; });
    const send = jest.fn(async ({ action }) => {
        if (action === 'published') return published;
        const value = { list: { policies: [policy], controls: [] }, draft: { policy, review: 'review' },
            publish: { published: true } }[action];
        return { status: 200, value };
    });
    const library = globalThis.NoFriesPolicyLibrary.mount(root, () => true, send);
    const click = async label => {
        root.querySelectorAll('button').find(button => button.textContent === label).click();
        await new Promise(resolve => setImmediate(resolve));
    };
    await click('Open policy list');
    await click('Review draft');
    await click('Approve and publish');
    expect(send).toHaveBeenLastCalledWith({ action: 'published', id: policy.id });
    await click('Edit draft');
    expect(root.querySelector('form')).toBeNull();
    finish({ status: 200, value: { policy: { ...policy, approvedAt: '2026-12-12T01:00:00Z' } } });
    await new Promise(resolve => setImmediate(resolve));
    expect(root.textContent).toContain('Published · Version 1');
    await click('Draft next version');
    expect(root.querySelector('form').textContent).toContain('Version 2');
    library.destroy();
});
