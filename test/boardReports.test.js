'use strict';
const { mount } = require('../api/shared/protectedAssets/boardReports');
const { createDom } = require('./fixtures/dashboardDom');
const sample = require('./fixtures/boardReports/sample.json');

// Run the same cases against jsdom when installed in the local browser-test environment.
// The normal repository suite uses its dependency-free dashboard DOM.
function setup(options = {}) {
    let dom;
    if (process.env.NOFRIES_BOARD_TEST_DOM === 'jsdom') {
        const { JSDOM } = require('jsdom');
        const { window } = new JSDOM('<main></main>');
        dom = { window, root: window.document.querySelector('main') };
    } else dom = createDom();
    const { root, window } = dom;
    const copied = jest.fn().mockResolvedValue(undefined);
    window.navigator ??= {};
    Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: copied } });
    window.print = jest.fn();
    const callbacks = { downloadReport: jest.fn(), openShare: jest.fn(), openCyber: jest.fn() };
    const controller = mount(root, { ...sample, ...callbacks, ...options });
    const buttons = () => Array.from(root.querySelectorAll('button'));
    const button = text => buttons().find(b => b.textContent === text);
    return { root, window, controller, copied, buttons, button, ...callbacks };
}
const points = (value, max = 20) => ({ kind: 'points', value, max });
const range = (lower, upper) => ({ kind: 'range', lower, upper });

test.each([
    [range(62, 75), range(54, 80), 'rose by 8 percentage points'],
    [range(62, 75), range(62, 80), 'share reported in place is unchanged'],
    [points(0), points(1), 'fell by 1 point'],
    [points(4), points(4), 'score is unchanged'],
    [points(4), points(4, 10), 'no comparable score'],
    [range(0, 15), points(10), 'no comparable score'],
    [null, points(10), 'Score unavailable'],
    [range(40, 35), null, 'Score unavailable']
])('shows movement with its recorded unit (%j vs %j)', (current, prior, expected) => {
    const { root } = setup({ latest: { ...sample.latest, score: current }, previous: { ...sample.previous, score: prior } });
    expect(root.querySelector('article').textContent).toContain(expected);
});

test('shows five titles, current plan statuses and reviews due as of the NZ day', () => {
    const { root } = setup();
    const paper = root.querySelector('article');
    expect(Array.from(paper.querySelectorAll('li'), el => el.textContent)).toEqual(sample.latest.gaps.slice(0, 5).map(g => g.title));
    expect(paper.textContent).toContain('2 done, 1 in progress, 2 not started. 1 overdue.');
    expect(paper.textContent).toContain('1 review is due.');
    expect(paper.textContent).toContain('This is a self-assessment that has not been independently verified.');
});

test('adds the saved assignment only to its matching ranked question, including in the copied paper', async () => {
    const latest = { ...sample.latest, gaps: [{ title: 'Check access', itemId: 'coverage' }, { title: 'Check access', itemId: 'method' }] };
    const plan = [{ itemId: 'method', ownerLabel: 'Example lead', dueDate: '2027-04-04', status: 'open' },
        { itemId: 'other', ownerLabel: 'Different owner', status: 'open' }];
    const { root, copied, button } = setup({ latest, plan });
    const rows = Array.from(root.querySelector('article').querySelectorAll('li'), row => row.textContent);
    expect(rows).toEqual(['Check access', 'Check access · Owner: Example lead · Due 4 April 2027']);
    button('Copy board summary').click();
    await Promise.resolve();
    expect(copied.mock.calls[0][0]).toContain(rows[1]);
    expect(root.querySelector('section').textContent).not.toContain('Example lead');
});

test('missing details stay unavailable and customer text stays text', () => {
    const title = '<a href="https://fictional.invalid">Follow up</a>';
    const { root, button } = setup({ previous: null, latest: { ...sample.latest, gaps: [{ title }] }, plan: null, openShare: null });
    expect(root.textContent).toContain('first submitted check');
    expect(root.textContent).toContain('Plan progress and review dates are unavailable.');
    expect(root.textContent).toContain(title);
    expect(root.querySelector('a')).toBeNull();
    expect(button('Share a read-only link')).toBeUndefined();
});

test('empty state supports explicit navigation and tolerates an absent callback', () => {
    const empty = { latest: null, previous: null, submitted: [{ ...sample.latest, status: 'draft' }] };
    const { root, button, openCyber } = setup(empty);
    expect(root.textContent).toContain('Submit a cyber check to build your first board report.');
    expect(openCyber).not.toHaveBeenCalled();
    button('Open Cyber Security').click();
    expect(openCyber).toHaveBeenCalledTimes(1);
    mount(root, empty);
    expect(root.querySelector('button')).toBeNull();
});

test('exports only the summary on click and restores the print target', async () => {
    const { root, window, controller, copied, downloadReport, openShare, button, buttons } =
        setup({ submitted: [sample.previous, sample.latest] });
    expect(copied).not.toHaveBeenCalled();
    expect(window.print).not.toHaveBeenCalled();
    const paper = root.querySelector('article');
    window.print.mockImplementation(() => {
        expect(paper.classList.contains('picture-print-only')).toBe(true);
        expect(root.querySelector('section').classList.contains('picture-print-hide')).toBe(true);
        expect(paper.querySelector('button')).toBeNull();
    });
    button('Print board summary').click();
    expect(window.print).toHaveBeenCalledTimes(1);
    expect(root.querySelector('.picture-print-hide')).toBeNull();
    expect(root.querySelector('.picture-print-only')).toBeNull();
    button('Copy board summary').click();
    await Promise.resolve();
    const [body] = copied.mock.calls[0];
    expect(body).toContain('1 review is due.');
    expect(body).toContain('Confirm supplier payment changes');
    expect(body).not.toMatch(/Past reports|Download report|Review guest Wi-Fi/);
    expect(downloadReport).not.toHaveBeenCalled();
    expect(openShare).not.toHaveBeenCalled();
    const downloads = buttons().filter(b => b.textContent === 'Download report');
    expect(downloads).toHaveLength(3);
    downloads.forEach(b => b.click());
    expect(downloadReport.mock.calls.map(([assessmentId]) => assessmentId)).toEqual(['sample-dec', 'sample-dec', 'sample-sep']);
    const share = button('Share a read-only link');
    share.click();
    expect(openShare.mock.calls).toEqual([['sample-dec']]);
    controller.destroy();
    share.click();
    expect(openShare).toHaveBeenCalledTimes(1);
    expect(root.textContent).toBe('');
});

test('history alone supplies the latest check and ignores scores from a different framework', () => {
    const { root } = setup({ latest: null, previous: null,
        submitted: [{ ...sample.previous, framework: 'A different check' }, sample.latest] });
    expect(root.textContent).toContain('no comparable score');
    expect(Array.from(root.querySelector('section').querySelectorAll('h3'), el => el.textContent)).toEqual([
        '5 December 2026 · NCSC cyber check · Current report', '4 September 2026 · A different check'
    ]);
});

test('same-day reports have distinct visible names and download the chosen assessment', () => {
    const previous = { ...sample.previous, submittedAt: '2026-12-04T22:15:01Z' };
    const latest = { ...sample.latest, submittedAt: '2026-12-04T22:15:59Z' };
    const { root, downloadReport } = setup({ latest, previous });
    const rows = Array.from(root.querySelector('section').querySelectorAll('li'));
    expect(rows).toHaveLength(2);
    rows.forEach((row, i) => {
        const label = row.querySelector('h3').textContent;
        expect(label).toMatch(/5 December 2026.*11:15.*NZ time/);
        expect(label).toContain('Report ' + (2 - i) + ' of 2');
        expect(label.includes('Current report')).toBe(i === 0);
        const button = row.querySelector('button');
        expect(button.getAttribute('aria-label')).toBe('Download report for ' + label);
        button.click();
    });
    expect(downloadReport.mock.calls.map(([assessmentId]) => assessmentId)).toEqual([latest.assessmentId, previous.assessmentId]);
});

test('downloads issued at the same instant have distinct file labels', () => {
    const { root, buttons, downloadReport } = setup({ latest: { ...sample.latest, assessmentId: 'z-current' },
        previous: { ...sample.previous, submittedAt: sample.latest.submittedAt } });
    expect(root.querySelector('article').textContent).toContain('rose by 8 percentage points');
    buttons().filter(b => b.textContent === 'Download report').forEach(b => b.click());
    const [current, first, second] = downloadReport.mock.calls;
    expect(current).toEqual(first);
    expect(first[1]).toBe('2026-12-04T22-15-00.000Z');
    expect(second[1]).toBe('2026-12-04T22-15-00.000Z-2');
});
