'use strict';
const { mount } = require('../api/shared/protectedAssets/nzPrivacy');
const { createDom } = require('./fixtures/dashboardDom');
const tick = () => new Promise(resolve => setImmediate(resolve));

test.each([[false, true], [true, false]])('drill requires editor and paid capability (%s, %s)', (canWrite, paid) => {
    const { root } = createDom();
    mount(root, { canWrite, checkDrillAccess: paid ? jest.fn() : undefined });
    expect(root.textContent).not.toContain('Start fictional breach drill');
});

test('rechecks access at start and for each decision, and clears the draft on revocation', async () => {
    const { root } = createDom();
    const checkDrillAccess = jest.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValue(false);
    const save = jest.fn();
    mount(root, { canWrite: true, checkDrillAccess, save });
    const button = name => root.querySelectorAll('button').find(el => el.textContent === name);
    expect(root.querySelector('blockquote')).toBeNull();
    const start = button('Start fictional breach drill');
    start.click();
    start.click();
    await tick();
    const panel = start.parentElement;
    panel.querySelector('select').value = 'notify';
    button('Review decision').click();
    await tick();
    expect(root.querySelector('blockquote').textContent).toContain('You may complain');
    button('Review decision').click();
    await tick();
    expect(root.querySelector('blockquote')).toBeNull();
    expect(panel.textContent).toContain('Access could not be confirmed');
    expect(checkDrillAccess).toHaveBeenCalledTimes(3);
    expect(save).not.toHaveBeenCalled();
});
