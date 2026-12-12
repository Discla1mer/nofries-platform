'use strict';

const { mount } = require('../api/shared/protectedAssets/evidenceRegister');
const { plan, sample, file } = require('./fixtures/evidenceRegisterPlan');
const { createDom } = require('./fixtures/dashboardDom');

const btn = (root, label) => Array.from(root.querySelectorAll('button')).find(button => button.textContent === label || button.children[0]?.textContent === label);
const titles = root => Array.from(root.querySelectorAll('[scope="row"]'), el => el.children[1].textContent);
const counts = root => Array.from(root.querySelectorAll('strong'), el => el.textContent);
const disclaimer = 'An attached file does not independently verify a control.';
const empty = 'No evidence yet.';
// CI uses its existing DOM fixture. Set EVIDENCE_TEST_DOM=jsdom with jsdom on NODE_PATH
// to run these same assertions against the browser DOM implementation.
const doc = process.env.EVIDENCE_TEST_DOM === 'jsdom' ? new (require('jsdom').JSDOM)().window.document : null;
function render(rows, options = {}) {
    const root = doc ? doc.createElement('div') : createDom().root;
    if (doc) doc.body.append(root);
    const handle = mount(root, { plan: plan(rows), now: '2027-04-03T11:00:00Z', ...options });
    return { root, handle };
}

test('uses current completed actions and distinguishes an upload, a location note, and missing proof', () => {
    const { root } = render([...sample, { title: 'No proof recorded', nextReviewDate: '2027-04-03' }, { title: 'Still open', open: true }]);
    expect(counts(root)).toEqual(['3', '1', '2', '1', '1', '1']);
    const all = [...sample.map(row => row.title), 'No proof recorded'];
    expect(titles(root)).toEqual(all);
    const controls = root.querySelector('.evidence-filters').querySelectorAll('button');
    expect(controls).toHaveLength(6);
    const status = root.querySelector('[role="status"]');
    expect(status.textContent).toBe('All · Showing 3 of 3 completed actions.');
    expect(root.textContent).not.toContain(file);
    expect(root.textContent).toContain('Attached file');
    expect(root.textContent).toContain(sample[1].reference);
    expect(root.textContent).toContain('Recovery lead');
    expect(root.textContent).toContain('Unassigned');
    expect(root.textContent).toContain('2 Mar 2027');
    expect(root.textContent).toContain('4 Apr 2027');
    expect(root.textContent).toContain('No review recorded');
    // #1551 item 6: no caveat line under the register.
    expect(root.textContent).not.toContain(disclaimer);
    for (const [filter, expected] of [
        ['Review due', [sample[0].title]], ['Overdue', [sample[1].title, 'No proof recorded']],
        ['Written reference', [sample[1].title]], ['File attached', [sample[0].title]],
        ['Missing proof', ['No proof recorded']], ['All', all]
    ]) {
        const current = btn(root, filter);
        current.focus();
        current.click();
        expect(btn(root, filter)).toBe(current);
        expect(root.ownerDocument.activeElement).toBe(current);
        expect(current.getAttribute('aria-label')).toBe(filter + ' ' + expected.length);
        expect(status.textContent).toContain(filter + ' · Showing ' + expected.length + ' of 3 completed actions');
        expect(btn(root, filter).getAttribute('aria-pressed')).toBe('true');
        expect(titles(root)).toEqual(expected);
        expect(counts(root)).toEqual(['3', '1', '2', '1', '1', '1']);
    }
});

test.each([
    ['2027-04-03T10:59:59Z', '2027-04-03', '2027-05-03', '2027-05-04'],
    ['2027-04-03T11:00:00Z', '2027-04-04', '2027-05-04', '2027-05-05'],
    ['2027-09-25T12:00:00Z', '2027-09-26', '2027-10-26', '2027-10-27'],
    ['2027-09-26T11:00:00Z', '2027-09-27', '2027-10-27', '2027-10-28']
])('counts today through day 30 inclusive across NZ midnight and DST at %s', (now, today, end, later) => {
    const { root } = render([today, end, later, '2027-03-02'].map(nextReviewDate => ({
        title: nextReviewDate, reference: file, nextReviewDate
    })), { now: new Date(now) });
    expect(counts(root)).toEqual(['4', '2', '1', '0', '0', '4']);
    btn(root, 'File attached').click();
    expect(root.querySelector('[role="status"]').textContent).toContain('Showing 4 of 4 completed actions · 1 file.');
    btn(root, 'Review due').click();
    expect(titles(root)).toEqual([today, end]);
    btn(root, 'Overdue').click();
    expect(titles(root)).toEqual(['2027-03-02']);
});

test('completed work without proof stays visible and can open the plan', () => {
    const openPlan = jest.fn();
    const { root } = render([{ title: 'Recovery log' }, { title: 'In progress', open: true }], { openPlan, readOnly: true });
    expect(counts(root)).toEqual(['1', '0', '0', '1', '0', '0']);
    expect(titles(root)).toEqual(['Recovery log']);
    expect(root.textContent).toContain('No reference recorded');
    btn(root, 'Open Improvement Plan').click();
    expect(openPlan).toHaveBeenCalledTimes(1);
    btn(root, 'Missing proof').click();
    expect(titles(root)).toEqual(['Recovery log']);
    expect(root.textContent).toContain('Not scheduled');
    btn(root, 'Overdue').click();
    expect(root.textContent).toContain('No completed actions match this filter.');
    expect(root.querySelector('[role="status"]').textContent).toBe('Overdue · Showing 0 of 1 completed action.');
    expect(root.textContent).not.toContain(empty);
});

test('a missing reference and an overdue review share one route to the plan', () => {
    const openPlan = jest.fn();
    const { root } = render([sample[0], { title: 'Restore log', nextReviewDate: '2027-04-03' }], { openPlan });
    expect(root.textContent).toContain('Review due includes today and the next 30 days.');
    btn(root, 'Missing proof').click();
    const links = Array.from(root.querySelectorAll('button')).filter(item => item.textContent === 'Open Improvement Plan');
    expect(links).toHaveLength(1);
    links[0].click();
    expect(openPlan).toHaveBeenCalledTimes(1);
    btn(root, 'Written reference').click();
    expect(btn(root, 'Open Improvement Plan')).toBeUndefined();
});

test('with no completed actions the page shows only the next step on a card (#1449)', () => {
    const openPlan = jest.fn();
    const { root } = render([{ title: 'In progress', open: true }], { openPlan });
    expect(root.textContent).toContain(empty);
    expect(btn(root, 'Missing proof')).toBeUndefined();
    expect(root.textContent).not.toContain('File attached');
    btn(root, 'Open Improvement Plan').click();
    expect(openPlan).toHaveBeenCalledTimes(1);
});

test('treats titles, owners and references as text and keeps opaque subject keys out of the UI', () => {
    const reference = 'https://example.invalid/<img>';
    const { root } = render([{ title: '<img src=x>', reference, ownerLabel: 'Alex Example' },
        { title: 'Second action', reference: 'ev-example.pdf', subject: true }], { downloadEvidence: jest.fn() });
    expect(root.textContent).toContain('<img src=x>');
    expect(root.textContent).toContain(reference);
    expect(root.textContent).toContain('Assigned to someone in your organisation');
    expect(root.textContent).not.toContain('11111111-1111-4111');
    expect(root.querySelector('img')).toBeNull();
    expect(root.querySelector('a')).toBeNull();
    expect(btn(root, 'Download file')).toBeUndefined();
});

test('delegates only active file downloads, reports host failure and releases the button for retry', async () => {
    const downloadEvidence = jest.fn().mockRejectedValueOnce(new Error('private detail')).mockResolvedValueOnce(true);
    const { root } = render(sample, { downloadEvidence });
    const download = btn(root, 'Download file');
    download.click();
    expect(download.disabled).toBe(true);
    await Promise.resolve();
    expect(root.textContent).toContain('The file could not be downloaded.');
    expect(root.textContent).not.toContain('private detail');
    download.click();
    await Promise.resolve();
    expect(downloadEvidence.mock.calls).toEqual([[file], [file]]);
    expect(root.textContent).not.toContain('The file could not be downloaded.');
    btn(root, 'Written reference').click();
    download.click();
    expect(downloadEvidence).toHaveBeenCalledTimes(2);
});

test('read-only and absent callbacks are inert, and an old handle cannot affect a newer mount', () => {
    const downloadEvidence = jest.fn();
    const { root, handle } = render(sample, { readOnly: true, downloadEvidence });
    const readOnlyDownload = btn(root, 'Download file');
    expect(readOnlyDownload.disabled).toBe(true);
    readOnlyDownload.click();
    btn(root, 'Overdue').click();
    expect(titles(root)).toEqual([sample[1].title]);
    const next = mount(root, { plan: plan(sample), downloadEvidence });
    const stale = btn(root, 'Download file');
    handle.destroy();
    expect(titles(root)).toHaveLength(2);
    next.destroy();
    stale.click();
    expect(downloadEvidence).not.toHaveBeenCalled();
    expect(root.textContent).toBe('');
    expect(btn(render(sample).root, 'Download file').disabled).toBe(true);
    expect(btn(render([]).root, 'Open Improvement Plan').disabled).toBe(true);
});

test('sorting preserves file controls, filter scope and the announced direction', () => {
    const { root } = render(sample, { downloadEvidence: jest.fn() });
    const download = btn(root, 'Download file');
    btn(root, 'Next review').click();
    expect(titles(root)).toEqual([sample[1].title, sample[0].title]);
    expect(btn(root, 'Download file')).toBe(download);
    expect(root.querySelector('[aria-sort]').getAttribute('aria-sort')).toBe('ascending');
    btn(root, 'Next review').click();
    expect(titles(root)).toEqual(sample.map(row => row.title));
    btn(root, 'Written reference').click();
    expect(titles(root)).toEqual([sample[1].title]);
    expect(root.querySelector('[aria-sort]').getAttribute('aria-sort')).toBe('descending');
    expect(btn(root, 'Download file')).toBeUndefined();
});

test('dated proof reminders share the NZ review window and keep the owner with the proof', () => {
    const openPlan = jest.fn();
    const { root, handle } = render([
        { title: 'Backup', ownerLabel: 'Recovery lead', reference: file, nextReviewDate: '2027-04-03' },
        { title: 'Accounts', reference: 'Ticket 23', nextReviewDate: '2027-04-04' },
        { title: 'Updates', reference: 'Ticket 24', nextReviewDate: '2027-04-05' },
        { title: 'Network', reference: 'Ticket 25', nextReviewDate: '2027-05-04' },
        { title: 'Devices', reference: 'Ticket 26', nextReviewDate: '2027-05-05' }
    ], { openPlan });
    expect(root.querySelector('section').getAttribute('data-review-policy')).toBe('1');
    const rows = () => Array.from(root.querySelector('tbody').querySelectorAll('tr'), row => row.textContent);
    const [late, today, tomorrow, end, later] = rows();
    expect(late).toMatch(/Recovery lead.*File first recorded 33 days ago.*3 Apr 2027.*Proof out of date · 1 day overdue/);
    expect(late).not.toContain(file);
    expect(today).toMatch(/Reference first recorded 33 days ago.*Due today/);
    expect(tomorrow).toContain('Due in 1 day');
    expect(end).toContain('Due in 30 days');
    expect(later).not.toMatch(/Due in|out of date/);
    expect(root.textContent).not.toMatch(/\b(?:ready|current|verified)\b/i);
    btn(root, 'Overdue').click();
    expect(rows()).toEqual([late]);
    const link = btn(root, 'Open Improvement Plan');
    link.click();
    btn(root, 'Review due').click();
    expect(rows()).toEqual([today, tomorrow, end]);
    link.click();
    const next = btn(root, 'Open Improvement Plan');
    handle.destroy();
    next.click();
    expect(openPlan).toHaveBeenCalledTimes(1);
});

test('unknown ages, an absent threshold and missing proof never imply a current record', () => {
    const { root } = render([sample[0], { title: 'Unscheduled', reference: 'Log' },
        { title: 'Missing', nextReviewDate: '2027-04-01' }]);
    expect(root.textContent).toContain('Record date unknown');
    expect(root.textContent).toContain('Not scheduled');
    expect(btn(root, 'Open Improvement Plan')).toBeUndefined();
    btn(root, 'Overdue').click();
    expect(root.textContent).toMatch(/No reference recorded.*Review 3 days overdue/);
    expect(root.textContent).not.toMatch(/first recorded|Proof out of date|\bcurrent\b/i);
    const early = render([{ title: 'Clock mismatch', reference: file }], { now: '2027-03-01T10:59:59Z', openPlan: jest.fn() });
    expect(early.root.textContent).toContain('Record date in the future');
    expect(btn(early.root, 'Open Improvement Plan')).toBeUndefined();
});
