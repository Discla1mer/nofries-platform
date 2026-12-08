'use strict';
const { mount } = require('../api/shared/protectedAssets/nzPrivacy');
const { createDom } = require('./fixtures/dashboardDom');

test('supplier PIA choices are transient, actionable and excluded from saved answers', async () => {
    const { root } = createDom();
    const save = jest.fn().mockResolvedValue(true);
    mount(root, { canWrite: true, save, answers: { answers: { ipp1: 'yes' } } });
    function openPia() {
        const guide = root.querySelectorAll('details').find(item => item.querySelector('summary').textContent === 'Check a new supplier or AI tool');
        guide.open = true;
        for (const fn of guide.events.toggle) fn();
        return guide;
    }
    const guide = openPia();
    const fields = guide.querySelectorAll('select');
    expect(fields).toHaveLength(5);
    fields.forEach(field => { field.value = 'yes'; });
    fields[2].value = 'unknown';
    for (const fn of fields[2].events.change) fn();
    expect(guide.querySelector('li').textContent).toContain('training settings');
    fields[2].value = 'yes';
    for (const fn of fields[2].events.change) fn();
    expect(guide.textContent).toContain('review remaining risks');
    expect(guide.querySelectorAll('li')).toHaveLength(0);
    root.querySelector('button').click();
    expect(save).toHaveBeenCalledWith({ answers: { ipp1: 'yes' } });
    mount(root, { canWrite: false });
    expect(openPia().textContent).toContain('0 of 5 reviewed');
});
