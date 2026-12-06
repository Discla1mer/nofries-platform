'use strict';
const { mount } = require('../api/shared/protectedAssets/ncscChanges');
const { createDom } = require('./fixtures/dashboardDom');

function setup() {
    const { root, document } = createDom();
    // Model the fragment transfer used to append one complete history page.
    document.createDocumentFragment = () => ({ children: [], append(item) { this.children.push(item); } });
    const create = document.createElement;
    document.createElement = tag => {
        const element = create(tag);
        if (tag === 'ol') {
            const append = element.append.bind(element);
            element.append = fragment => append(...fragment.children);
        }
        return element;
    };
    const live = jest.fn();
    const options = { session: { liveAssessmentAvailable: true }, client: { live }, isCurrent: () => true,
        metadata: { questions: [{ id: 'q', prompt: 'Do you test backups?' }],
            responseOptions: [{ id: 'a', label: 'Sometimes' }, { id: 'b', label: 'Yes' }] } };
    return { root, document, live, options };
}
const change = (byYou, supersedesAssessmentId) => ({ assessmentId: 'newer', supersedesAssessmentId, byYou,
    changedAt: '2026-01-12T09:00:00Z', answers: [{ itemId: 'q', from: 'a', to: 'b' }] });

test.each([undefined, false, 'true'])('disabled capability %p preserves Overview and skips the read', flag => {
    const { root, live, options } = setup();
    root.textContent = 'Overview';
    options.session.liveAssessmentAvailable = flag;
    expect(mount(root, options)).toBeNull();
    expect(root.textContent).toBe('Overview');
    expect(live).not.toHaveBeenCalled();
});

test('a failed next page retains existing answers and retries the same cursor', async () => {
    const { root, document, live, options } = setup();
    live.mockResolvedValueOnce({ changes: [change(true, 'prior')], more: true })
        .mockRejectedValueOnce(Error('unavailable'))
        .mockResolvedValueOnce({ changes: [change(false, 'first')], more: false });
    mount(root, options);
    await Promise.resolve();
    const next = root.querySelector('button');
    expect(root.querySelector('h4').textContent).toMatch(/^You · /);
    expect(root.textContent).toContain('Do you test backups?');
    expect(root.textContent).toContain('Sometimes → Yes');
    next.click();
    await Promise.resolve();
    expect(root.querySelectorAll('li')).toHaveLength(1);
    expect(next.textContent).toBe('Try again');
    next.click();
    await Promise.resolve();
    expect(live.mock.calls).toEqual([[{ view: 'history' }], [{ view: 'history', before: 'prior' }], [{ view: 'history', before: 'prior' }]]);
    expect(root.querySelectorAll('li')).toHaveLength(2);
    expect(document.activeElement.textContent).toMatch(/^Someone in your organisation · /);
    expect(next.hidden).toBe(true);
});

test('a response arriving after a context change removes the timeline', async () => {
    const { root, live, options } = setup();
    let resolve, current = true;
    options.isCurrent = () => current;
    live.mockReturnValue(new Promise(done => { resolve = done; }));
    mount(root, options);
    current = false;
    resolve({ changes: [change(true, 'prior')], more: false });
    await Promise.resolve();
    expect(root.children).toHaveLength(0);
});

test('#1163 a scope change shows in the timeline', async () => {
    const { root, live, options } = setup();
    live.mockResolvedValueOnce({ changes: [{ ...change(true, 'prior'), answers: [], scopeChanged: true }], more: false });
    mount(root, options);
    await Promise.resolve();
    expect(root.textContent).toContain('Changed the assessment scope');
});
