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

test('leads with ranked open actions, separates earlier completions and counts upcoming reviews', () => {
    const { root } = setup();
    const paper = root.querySelector('article');
    expect(Array.from(paper.querySelector('ol').querySelectorAll('li'), el => el.textContent.split(' · ')[0]))
        .toEqual(sample.latest.gaps.slice(2, 5).map(g => g.title));
    expect(paper.textContent).toMatch(/Done since this check\s*Test recovery/);
    expect(paper.textContent).toMatch(/Other completed actions\s*Update internet-facing systems/);
    expect(paper.textContent).toContain('2 done, 1 in progress, 2 not started. 1 overdue.');
    expect(paper.textContent).toContain('2 reviews are due in the next 30 days.');
    expect(paper.textContent).toContain('This is a self-assessment that has not been independently verified.');
});

test('adds the saved assignment only to its matching ranked question, including in the copied paper', async () => {
    const latest = { ...sample.latest, gaps: [{ title: 'Check access', itemId: 'coverage' }, { title: 'Check access', itemId: 'method' }] };
    const plan = [{ itemId: 'method', ownerLabel: 'Example lead', dueDate: '2027-04-04', status: 'open' },
        { itemId: 'other', ownerLabel: 'Different owner', status: 'blocked', rationale: { suggestedAction: 'Other work' } }];
    const { root, copied, button } = setup({ latest, plan });
    const rows = Array.from(root.querySelector('article').querySelectorAll('li'), row => row.textContent);
    expect(rows).toEqual(['Check access · Owner: Example lead · Due 4 April 2027 · Not started',
        'Other work · Owner: Different owner · No due date · Blocked', 'Check access']);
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

test('a check with no plan yet says so instead of reading as an error (#1449)', () => {
    const { root } = setup({ previous: null, plan: null, planMissing: true, openShare: null });
    expect(root.textContent).toContain('No improvement plan for this check yet.');
    expect(root.textContent).not.toContain('Plan progress and review dates are unavailable.');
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
        expect(root.querySelector('.board-report-side').classList.contains('picture-print-hide')).toBe(true);
        expect(paper.querySelector('button')).toBeNull();
    });
    button('Print board summary').click();
    expect(window.print).toHaveBeenCalledTimes(1);
    expect(root.querySelector('.picture-print-hide')).toBeNull();
    expect(root.querySelector('.picture-print-only')).toBeNull();
    button('Copy board summary').click();
    await Promise.resolve();
    const [body] = copied.mock.calls[0];
    expect(body).toContain('2 reviews are due in the next 30 days.');
    expect(body).toContain('Confirm supplier payment changes');
    expect(body).toContain('Gaps without a plan action\nReview guest Wi-Fi access');
    expect(body).not.toMatch(/Past reports|Download report/);
    expect(downloadReport).not.toHaveBeenCalled();
    expect(openShare).not.toHaveBeenCalled();
    const downloads = buttons().filter(b => b.textContent.startsWith('Download'));
    expect(downloads).toHaveLength(1);
    downloads[0].click();
    expect(downloadReport.mock.calls.map(([assessmentId]) => assessmentId)).toEqual(['sample-dec']);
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
    expect(Array.from(root.querySelector('section').querySelectorAll('span'), el => el.textContent)).toEqual([
        '5 December 2026 · NCSC cyber check · Current report', '4 September 2026 · A different check'
    ]);
});

function chooseReport(radio) {
    radio.checked = true;
    if (radio.dispatchEvent) radio.dispatchEvent(new radio.ownerDocument.defaultView.Event('change'));
    else for (const listener of radio.events.change) listener();
}

test('same-day reports have distinct visible names and download the chosen assessment', () => {
    const previous = { ...sample.previous, submittedAt: '2026-12-04T22:15:01Z' };
    const latest = { ...sample.latest, submittedAt: '2026-12-04T22:15:59Z' };
    const { root, downloadReport, button } = setup({ latest, previous });
    const rows = Array.from(root.querySelector('.dashboard-attention-list').querySelectorAll('li'));
    expect(rows).toHaveLength(2);
    rows.forEach((row, i) => {
        const label = row.querySelector('span').textContent;
        expect(label).toMatch(/5 December 2026.*11:15.*NZ time/);
        expect(label).toContain('Report ' + (2 - i) + ' of 2');
        expect(label.includes('Current report')).toBe(i === 0);
        chooseReport(row.querySelector('input'));
        button('Download detailed assessment report').click();
    });
    expect(downloadReport.mock.calls.map(([assessmentId]) => assessmentId)).toEqual([latest.assessmentId, previous.assessmentId]);
});

test('downloads issued at the same instant have distinct file labels', () => {
    const { root, button, downloadReport } = setup({ latest: { ...sample.latest, assessmentId: 'z-current' },
        previous: { ...sample.previous, submittedAt: sample.latest.submittedAt } });
    expect(root.querySelector('article').textContent).toContain('rose by 8 percentage points');
    const download = button('Download detailed assessment report');
    download.click();
    chooseReport(root.querySelectorAll('input')[1]);
    download.click();
    const [first, second] = downloadReport.mock.calls;
    expect(first[1]).toBe('2026-12-04T22-15-00.000Z');
    expect(second[1]).toBe('2026-12-04T22-15-00.000Z-2');
});

test.each([true, false])('includes the same dated saved line on paper, clipboard and print with NCSC present: %s', async hasNcsc => {
    const savedChecks = [{ label: 'Essential Eight ML1', headline: '18 of 29 practices in place', updatedAt: '2026-12-08T20:00:00.000Z' }];
    const { root, window, copied, button } = setup({ savedChecks, checksUnavailable: true,
        latest: hasNcsc ? { ...sample.latest, headline: { headline: '62% in place', note: 'Up to 75% if your 2 Unknown answers are Yes' } } : null,
        previous: null });
    const paper = root.querySelector('article');
    const dated = 'Essential Eight ML1: 18 of 29 practices in place · 9 Dec 2026';
    expect(paper.textContent).toContain(dated);
    expect(paper.textContent).toContain('Some saved checks could not load.');
    if (hasNcsc) expect(paper.textContent).toContain('Up to 75% if your 2 Unknown answers are Yes');
    else expect(button('Download detailed assessment report')).toBeUndefined();
    window.print.mockImplementation(() => expect(root.querySelector('.picture-print-only').textContent).toContain(dated));
    button('Print board summary').click();
    expect(window.print).toHaveBeenCalledTimes(1);
    button('Copy board summary').click();
    await Promise.resolve();
    expect(copied.mock.calls[0][0].split('\n')).toContain(dated);
});

test('filters completed work before limiting priorities, and uses Evidence’s inclusive NZ review window', () => {
    const gaps = Array.from({ length: 7 }, (_, n) => ({ title: 'Action ' + n, itemId: 'q' + n }));
    const dates = ['2026-12-05', '2026-12-06', '2027-01-05', '2027-01-06'];
    const plan = gaps.map(({ itemId }, i) => dates[i] ? { itemId, status: 'completed',
        completion: { at: sample.now, nextReviewDate: dates[i] } } : { itemId, status: 'open' });
    const { root } = setup({ latest: { ...sample.latest, gaps }, plan });
    const paper = root.querySelector('article');
    expect(paper.querySelector('ol').textContent).toContain('Action 6');
    expect(paper.querySelector('ol').textContent).not.toContain('Action 0');
    expect(paper.textContent).toContain('2 reviews are due in the next 30 days.');
});

test.each([{ plan: [] }, { plan: [{ itemId: 'older-gap', status: 'completed', completion: { at: sample.now } }] }])(
    'retains a newly reported gap when an amendment carries forward only part of the plan', ({ plan }) => {
        const gaps = [{ itemId: 'new-gap', title: 'New gap from the amendment' }];
        const { root, button, copied } = setup({ latest: { ...sample.latest, gaps }, plan });
        expect(root.querySelector('article').textContent).toMatch(/Gaps without a plan action\s*New gap from the amendment/);
        button('Copy board summary').click();
        expect(copied.mock.calls[0][0]).toContain('Gaps without a plan action\nNew gap from the amendment');
    });

test('design review 9 Dec (#1461): a range score gets the decorative gauge and the top two gaps are marked', () => {
    const { root } = setup({ latest: { ...sample.latest, score: range(32, 41) } });
    const paper = root.querySelector('article');
    const box = paper.querySelector('.board-paper-score');
    expect(box.children[0].getAttribute('aria-hidden')).toBe('true');
    expect(box.textContent).toContain(sample.latest.headline?.headline || '32–41%');
    const top = paper.querySelectorAll('.board-paper-top');
    expect(top.length).toBe(2);
    expect(setup({ latest: { ...sample.latest, score: range(32, 41) }, plan: null }).root.querySelectorAll('.board-paper-top').length).toBe(2);
    const points = setup({ latest: { ...sample.latest, score: { kind: 'points', value: 4, max: 20 } } });
    expect(points.root.querySelector('.board-paper-score').children.length).toBe(1);
});

test('mockup match (#1475): plan status is its own note beside the paper and the detail card lists the real report sections', () => {
    const { root } = setup({ latest: { ...sample.latest, score: range(32, 41) } });
    const note = root.querySelector('.board-report-plan-note');
    expect(note.querySelector('h2').textContent).toBe('Improvement Plan');
    // The paper keeps the plan block for print, copy and download.
    expect(root.querySelector('article').querySelector('.board-paper-plan').textContent).toContain('Improvement Plan');
    expect(root.querySelector('.board-report-inside').textContent).toContain('Scope and limitations');
    // The text figure is hidden only when the gauge draws the number itself.
    const box = root.querySelector('.board-paper-score');
    const centre = JSON.stringify(require('../api/shared/protectedAssets/organisationPicture').charts.gaugeSpec(32, 41, '', { value: '32%' })).includes('"data-centre"');
    expect(box.classList.contains('has-gauge')).toBe(centre);
});

test('usability pass (#1506): the gauge rounds like the side card and the plan note opens the plan', () => {
    const openPlan = jest.fn();
    const { root, button } = setup({ latest: { ...sample.latest, score: range(53.6, 61) }, openPlan });
    const gauge = root.querySelector('.board-paper-score svg');
    if (gauge) {
        expect(gauge.textContent).toContain('54%');
        expect(gauge.textContent).not.toContain('53.6');
    }
    button('Open Improvement Plan').click();
    expect(openPlan).toHaveBeenCalledTimes(1);
    expect(setup().button('Open Improvement Plan')).toBeUndefined();
});

test('#1551: the board paper shows whole numbers only, with the verdict for the in-place figure', () => {
    const { root } = setup({ latest: { ...sample.latest, headline: undefined, score: range(53.6, 61.2) },
        previous: { ...sample.previous, score: range(39.4, 47.5) } });
    const box = root.querySelector('.board-paper-score');
    expect(box.querySelector('.score-band').textContent).toBe('Getting there');
    expect(box.querySelector('.score-band').className).toBe('score-band score-band-fair');
    expect(box.textContent).toContain('54–61%');
    expect(box.textContent).toContain('rose by 15 percentage points since the previous check (39–48%)');
    expect(root.textContent).not.toMatch(/\d\.\d%/);
    expect(setup({ latest: { ...sample.latest, score: range(72, 80) } }).root.querySelector('.score-band').textContent).toBe('In good shape');
    expect(setup({ latest: { ...sample.latest, score: points(4) } }).root.querySelector('.score-band')).toBeNull();
});

// #1529: the copied Board Reports summary carries the same assessment reference as the Results paper.
test('the paper and its copy carry the assessment reference', async () => {
    const latest = { ...sample.latest, assessmentId: 'abcdef12-3456-7890' };
    const { root, copied, button } = setup({ latest });
    expect(root.querySelector('article').textContent).toContain('Assessment reference: abcdef12');
    button('Copy board summary').click();
    await Promise.resolve();
    expect(copied.mock.calls[0][0]).toContain('Assessment reference: abcdef12');
});

// #1529: Board Reports names who prepared the summary, like the Results paper, only when details are saved.
test('the paper and its copy say who prepared it when details are saved', async () => {
    const latest = { ...sample.latest, assessmentId: 'abcdef12-3456-7890' };
    const { root, copied, button } = setup({ latest, preparedBy: { name: ' Avery Example (synthetic) ', role: 'Operations lead' } });
    expect(root.querySelector('.board-paper').textContent).toContain('Prepared by: Avery Example (synthetic), Operations lead');
    button('Copy board summary').click();
    await Promise.resolve();
    expect(copied.mock.calls[0][0]).toContain('Prepared by: Avery Example (synthetic), Operations lead');
    for (const preparedBy of [undefined, null, { name: 'Avery' }, { name: ' ', role: 'Lead' }])
        expect(setup({ latest, preparedBy }).root.textContent).not.toContain('Prepared by');
});

describe('#1582: live assessment shows one current record per framework', () => {
    // A correction 47 minutes after the first save seals a new version of the same live record.
    const first = { ...sample.latest, assessmentId: 'live-v1', submittedAt: '2026-12-10T21:00:00Z', score: range(40.2, 55) };
    const corrected = { ...sample.latest, assessmentId: 'live-v2', submittedAt: '2026-12-10T21:47:00Z', score: range(43.3, 55) };
    const live = extra => setup({ live: true, latest: corrected, previous: first, submitted: [first, corrected], ...extra });
    const change = root => root.querySelector('.board-paper-change').textContent;

    test('a same-day correction is not movement and the paper dates the answers', () => {
        const { root } = live({ trend: [{ at: corrected.submittedAt, lower: 43.3, upper: 55 }] });
        const paper = root.querySelector('article');
        expect(paper.textContent).toContain('NCSC cyber check · Answers as at 11 December 2026');
        expect(change(root)).toBe('No answers from an earlier day to compare with yet.');
        expect(root.textContent).not.toMatch(/previous check|Report \d of \d/);
    });

    test('movement compares with how the record stood at the end of an earlier NZ day', () => {
        const trend = [{ at: '2026-12-01T03:00:00Z', lower: 30, upper: 50 }, { at: '2026-12-09T04:00:00Z', lower: 40.2, upper: 55 },
            { at: corrected.submittedAt, lower: 43.3, upper: 55 }];
        expect(change(live({ trend }).root)).toBe('Up 3 points since your answers on 9 Dec (40% in place then).');
        expect(change(live({ trend: [{ ...trend[1], lower: 44 }, trend[2]] }).root)).toBe('Down 1 point since your answers on 9 Dec (44% in place then).');
        expect(change(live({ trend: [{ ...trend[1], lower: 43 }] }).root)).toBe('No change since your answers on 9 Dec (43% in place then).');
        expect(change(live({ trend: [{ at: '2025-12-09T04:00:00Z', lower: 40, upper: 50 }] }).root)).toContain('on 9 Dec 2025');
        // 10:30 pm NZ on 10 Dec is an earlier NZ day than 10:47 am on 11 Dec, though both are 10 Dec in UTC.
        expect(change(live({ trend: [{ at: '2026-12-10T09:30:00Z', lower: 38, upper: 50 }] }).root)).toContain('Up 5 points since your answers on 10 Dec');
        expect(change(live({ trend: null }).root)).toBe('Movement since earlier answers is unavailable.');
    });

    test('one current report per framework, with earlier versions kept under Change history', () => {
        const paid = { ...sample.previous, assessmentId: 'iso-1', framework: 'ISO 27001 readiness', submittedAt: '2026-12-02T01:00:00Z' };
        const { root, button, downloadReport } = live({ trend: [], submitted: [first, corrected, paid] });
        const side = root.querySelector('.board-report-detail');
        const current = Array.from(side.querySelector('.dashboard-attention-list').children, item => item.querySelector('span').textContent);
        expect(current).toEqual(['NCSC cyber check · Answers as at 11 December 2026', 'ISO 27001 readiness · Answers as at 2 December 2026']);
        const changes = side.querySelector('.board-report-history');
        expect(changes.tagName).toBe('DETAILS');
        expect(changes.querySelector('summary').textContent).toBe('Change history (1 earlier version)');
        const older = changes.querySelector('li');
        expect(older.querySelector('span').textContent).toMatch(/^Saved 11 December 2026 · 10:00\s?am NZ time · NCSC cyber check/);
        button('Download detailed assessment report').click();
        chooseReport(older.querySelector('input'));
        button('Download detailed assessment report').click();
        expect(downloadReport.mock.calls.map(([id]) => id)).toEqual(['live-v2', 'live-v1']);
    });

    test('a single live record has no Change history and the session without live mode keeps check wording', () => {
        const single = live({ previous: null, submitted: [corrected], trend: [] }).root;
        expect(single.querySelector('.board-report-history')).toBeNull();
        expect(single.querySelector('.board-report-detail').querySelector('h3').textContent).toBe('NCSC cyber check · Answers as at 11 December 2026');
        const plain = setup({ latest: corrected, previous: first, trend: [] }).root;
        expect(change(plain)).toContain('since the previous check');
        expect(plain.textContent).toContain('Report 2 of 2');
        expect(plain.textContent).not.toContain('Answers as at');
    });
});
