'use strict';
const { createDom } = require('./fixtures/dashboardDom');
const { mount } = require('../api/shared/protectedAssets/staffChecklist');

function open() {
    const { root, window } = createDom();
    const createObjectURL = jest.fn(() => 'blob:synthetic');
    const revokeObjectURL = jest.fn();
    Object.assign(window, { Blob, URL: { createObjectURL, revokeObjectURL }, setTimeout: fn => fn(), confirm: jest.fn() });
    let current = true;
    const handle = mount(root, () => current);
    const [staff, due, version] = root.querySelectorAll('input');
    const [flow, owner] = root.querySelectorAll('select');
    const click = label => root.querySelectorAll('button').find(button => button.textContent === label && !button.hidden).click();
    staff.value = '007';
    due.value = '2026-08-20';
    version.value = 'ACCESS-v1.2';
    owner.value = 'IT manager';
    const choose = value => {
        flow.value = value;
        for (const update of flow.events.change) update();
    };
    return { root, handle, staff, due, version, choose, click, window, createObjectURL, revokeObjectURL,
        expire() { current = false; }, rows: () => root.querySelectorAll('.staff-task') };
}

test('onboarding keeps policy acceptance separate from training and downloads only confirmed dates', async () => {
    const h = open();
    h.click('Add checklist');
    expect(h.rows()).toHaveLength(4);
    const [, , training, policy] = h.rows();
    expect(policy.textContent).toContain('ACCESS-v1.2');
    training.querySelector('input').value = '2026-08-01';
    training.querySelector('button').click();
    expect(training.textContent).toContain('Complete · 2026-08-01');
    expect(policy.textContent).toContain('Pending');
    policy.querySelector('input').value = '9999-01-01';
    h.click('Record acknowledgement');
    expect(policy.textContent).toContain('Pending');
    policy.querySelector('input').value = '2026-08-02';
    h.click('Download CSV');
    expect(h.createObjectURL).not.toHaveBeenCalled();
    h.click('Record acknowledgement');
    expect(h.root.textContent).toContain('2 of 4 complete.');
    h.click('Download CSV');
    const lines = (await h.createObjectURL.mock.calls[0][0].text()).split('\r\n');
    expect(lines).toHaveLength(5);
    expect(lines[1]).toMatch(/,Pending,$/);
    expect(lines[3]).toBe('Staff-007,IT manager,2026-08-20,Security awareness training,,Complete,2026-08-01');
    expect(lines[4]).toBe('Staff-007,IT manager,2026-08-20,Policy acknowledgement,ACCESS-v1.2,Acknowledged,2026-08-02');
    expect(h.revokeObjectURL).toHaveBeenCalledWith('blob:synthetic');
    policy.querySelectorAll('button')[1].click();
    expect(policy.textContent).toContain('Pending');
    expect(policy.querySelector('input').value).toBe('');
});

test.each([['staff', 'Name'], ['staff', '0012345'], ['staff', '1,2'], ['version', ''], ['version', '=CODE-v2'],
    ['version', 'ACCESS'], ['version', 'a@example.invalid-v2'], ['due', '2026-02-29']])('rejects invalid %s (%s)', (field, value) => {
    const h = open();
    h[field].value = value;
    h.click('Add checklist');
    expect(h.rows()).toHaveLength(0);
});

test('separate leaver and training records preserve draft dates, reject duplicates and require confirmation to remove', () => {
    const h = open();
    h.choose('Leaving work');
    expect(h.version.parentElement.hidden).toBe(true);
    h.click('Add checklist');
    expect(h.rows()).toHaveLength(3);
    expect(h.root.textContent).toContain('Remove access');
    expect(h.root.textContent).not.toContain('ACCESS-v1.2');
    h.rows()[0].querySelector('input').value = '2026-08-05';
    h.staff.value = '007';
    h.click('Add checklist');
    expect(h.root.textContent).toContain('already listed');
    h.choose('Training only');
    h.staff.value = '008';
    h.click('Add checklist');
    expect(h.rows()[0].querySelector('input').value).toBe('2026-08-05');
    h.click('Remove checklist');
    expect(h.rows()).toHaveLength(4);
    h.window.confirm.mockReturnValue(true);
    h.click('Remove checklist');
    expect(h.rows()).toHaveLength(1);
    expect(h.root.textContent).not.toContain('Staff-007');
});

test('stale or detached controls cannot record or download anything', () => {
    const h = open();
    h.choose('Policy only');
    h.click('Add checklist');
    const [row] = h.rows();
    row.querySelector('input').value = '2026-08-01';
    h.expire();
    h.click('Record acknowledgement');
    h.click('Download CSV');
    expect(row.textContent).toContain('Pending');
    expect(h.createObjectURL).not.toHaveBeenCalled();
    h.handle.destroy();
    expect(h.root.textContent).toBe('');
});

test('leaving with changes prompts until download, then a new edit re-arms the warning', () => {
    const h = open();
    const accept = jest.fn();
    h.click('Add checklist');
    h.handle.requestLeave(accept);
    expect(accept).not.toHaveBeenCalled();
    expect(h.window.listenerCount('beforeunload')).toBe(1);
    h.click('Download CSV');
    h.handle.requestLeave(accept);
    expect(accept).toHaveBeenCalledTimes(1);
    h.rows()[0].querySelector('input').value = '2026-08-01';
    h.handle.requestLeave(accept);
    expect(accept).toHaveBeenCalledTimes(1);
    h.handle.destroy();
    expect(h.window.listenerCount('beforeunload')).toBe(0);
});
