'use strict';

const { reportDetails } = require('../api/shared/protectedAssets/dashboardShell');
const { createDom } = require('./fixtures/dashboardDom');

const flush = () => new Promise(resolve => setImmediate(resolve));

test('a repaint keeps the open form and its pending save, then checks the current slots before creating either export', async () => {
    const { document, root } = createDom();
    let finish, status = 'details_required';
    const port = { isCurrent: () => true, read: jest.fn(async () => ({ status })),
        save: jest.fn(() => new Promise(resolve => { finish = resolve; })) };
    const reports = reportDetails(document, port);
    function paint() {
        reports.begin(() => true);
        const board = jest.fn(() => document.createElement('textarea'));
        const pack = jest.fn(() => document.createElement('button'));
        root.replaceChildren(reports.gate(board), reports.gate(pack));
        return { board, pack };
    }
    const first = paint(); await flush();
    expect(root.querySelectorAll('button')).toHaveLength(1);
    root.querySelector('button').click(); await flush();
    const form = root.querySelector('form');
    const fields = form.querySelectorAll('input');
    ['Synthetic Name', 'Fixture role', 'Fixture address'].forEach((value, i) => { fields[i].value = value; });
    form.reportValidity = () => true;
    for (const submit of form.events.submit) submit({ preventDefault() {} });
    const second = paint();
    expect(root.querySelector('form')).toBe(form);
    expect(fields.map(f => f.value)).toEqual(['Synthetic Name', 'Fixture role', 'Fixture address']);
    expect(port.save).toHaveBeenCalledTimes(1);
    const before = port.read.mock.calls.length;
    finish({ status: 'ready' }); await flush();
    expect(port.read).toHaveBeenCalledTimes(before + 2);
    expect(second.board).not.toHaveBeenCalled(); expect(second.pack).not.toHaveBeenCalled();
    expect(form.textContent).toContain('could not be confirmed');
    status = 'ready';
    form.querySelectorAll('button').find(btn => btn.textContent === 'Cancel').click(); await flush();
    expect(first.board).not.toHaveBeenCalled(); expect(first.pack).not.toHaveBeenCalled();
    expect(second.board).toHaveBeenCalledTimes(1); expect(second.pack).toHaveBeenCalledTimes(1);
});

test('a late ready read from the previous selection cannot populate the next report', async () => {
    const { document } = createDom();
    let finish, current = 'first';
    const port = { isCurrent: () => true, read: jest.fn().mockImplementationOnce(() => new Promise(r => { finish = r; }))
        .mockResolvedValue({ status: 'details_required' }) };
    const reports = reportDetails(document, port);
    const content = jest.fn(() => document.createElement('button'));
    reports.begin(() => current === 'first'); reports.gate(content); await flush();
    current = 'second'; reports.clearIfStale();
    reports.begin(() => current === 'second'); const next = reports.gate(content); await flush();
    finish({ status: 'ready' }); await flush();
    expect(content).not.toHaveBeenCalled();
    expect(next.querySelector('button').textContent).toBe('Add your details');
});
