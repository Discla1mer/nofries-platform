'use strict';

const { mount } = require('../api/shared/protectedAssets/evidenceRegister');
const { plan, sample, file } = require('./fixtures/evidenceRegisterPlan');
const { createDom } = require('./fixtures/dashboardDom');

const btn = (root, label) => Array.from(root.querySelectorAll('button')).find(button => button.textContent === label);
const titles = root => Array.from(root.querySelectorAll('[scope="row"]'), el => el.children[1].textContent);
const counts = root => Array.from(root.querySelectorAll('strong'), el => el.textContent);
const disclaimer = 'An attached file does not independently verify a control.';
const empty = 'No evidence yet.';
// CI uses its existing DOM fixture. Set EVIDENCE_TEST_DOM=jsdom with jsdom on NODE_PATH
// to run these same assertions against the browser DOM implementation.
const doc = process.env.EVIDENCE_TEST_DOM === 'jsdom' ? new (require('jsdom').JSDOM)().window.document : null;
function render(rows, options = {}) {
    const root = doc ? doc.createElement('div') : createDom().root;
    const handle = mount(root, { plan: plan(rows), now: '2027-04-03T11:00:00Z', ...options });
    return { root, handle };
}

test('uses current completed actions and distinguishes an upload, a location note, and missing proof', () => {
    const { root } = render([...sample, { title: 'No proof recorded', nextReviewDate: '2027-04-03' }, { title: 'Still open', open: true }]);
    expect(counts(root)).toEqual(['1', '1', '1', '2']);
    expect(titles(root)).toEqual(sample.map(row => row.title));
    // #1594: proof written down is counted apart from attached files.
    expect(root.querySelector('.ncsc-review-counts').textContent).toMatch(/1\s*Proof written down\s*1\s*Files attached/);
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
        ['No file yet', [sample[1].title, 'No proof recorded']], ['All', sample.map(row => row.title)]
    ]) {
        btn(root, filter).click();
        expect(btn(root, filter).getAttribute('aria-pressed')).toBe('true');
        expect(titles(root)).toEqual(expected);
        expect(counts(root)).toEqual(['1', '1', '1', '2']);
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
    expect(counts(root)).toEqual(['0', '1', '2', '1']);
    btn(root, 'Review due').click();
    expect(titles(root)).toEqual([today, end]);
    btn(root, 'Overdue').click();
    expect(titles(root)).toEqual(['2027-03-02']);
});

test('empty register opens the plan and no-file filter still finds completed work without a reference', () => {
    const openPlan = jest.fn();
    const { root } = render([{ title: 'Recovery log' }, { title: 'In progress', open: true }], { openPlan, readOnly: true });
    expect(counts(root)).toEqual(['0', '0', '0', '0']);
    expect(root.textContent).toContain(empty);
    btn(root, 'Open Improvement Plan').click();
    expect(openPlan).toHaveBeenCalledTimes(1);
    btn(root, 'No file yet').click();
    expect(titles(root)).toEqual(['Recovery log']);
    expect(root.textContent).toContain('Not scheduled');
    btn(root, 'Overdue').click();
    expect(root.textContent).toContain('No completed actions match this filter.');
    expect(root.textContent).not.toContain(empty);
});

test('with no completed actions the page shows only the next step on a card (#1449)', () => {
    const openPlan = jest.fn();
    const { root } = render([{ title: 'In progress', open: true }], { openPlan });
    expect(root.textContent).toContain(empty);
    expect(btn(root, 'No file yet')).toBeUndefined();
    expect(root.textContent).not.toContain('Files attached');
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
    btn(root, 'No file yet').click();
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
    btn(root, 'No file yet').click();
    expect(titles(root)).toEqual([sample[1].title]);
    expect(root.querySelector('[aria-sort]').getAttribute('aria-sort')).toBe('descending');
    expect(btn(root, 'Download file')).toBeUndefined();
});
