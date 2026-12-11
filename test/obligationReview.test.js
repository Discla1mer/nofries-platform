'use strict';
// Monthly review section on Your requirements (#1401) against the minimal test DOM.
const review = require('../api/shared/protectedAssets/obligationReview');
const { createDom } = require('./fixtures/dashboardDom');

const all = (root, tag) => Array.from(root.querySelectorAll(tag));
const button = (root, text) => all(root, 'button').find(el => el.textContent === text);
const flush = () => new Promise(resolve => setImmediate(resolve));
const REQ = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const requirements = [{ requirementId: REQ, name: 'Answer access requests', source: 'Privacy', owner: '', status: 'not_started' }];
const edition = { id: 'nz.privacy.review.requests', version: '1', title: 'Access and correction requests', sourceType: 'guidance',
    citation: { label: 'Office of the Privacy Commissioner', url: 'https://www.privacy.org.nz/x' }, effectiveOn: '2026-12-09', requiredProof: ['A dated request log.'] };
const item = (values = {}) => ({ requirementId: REQ, id: edition.id, version: '1', applicability: 'applies', dueOn: null, proof: null, ...values });
const data = (items = [], profile = {}, next = null) => ({ schemaVersion: 1, scope: { revision: Object.keys(profile).length ? 1 : null, profile },
    queue: { schemaVersion: 1, asOf: '2026-12-10', items, next }, editions: [edition] });
function mounted(options) {
    const { root } = createDom();
    root.isConnected = true;
    review.mount(root, { requirements, canWrite: false, read: jest.fn(), send: jest.fn(), newId: () => 'new-id', ...options });
    return root;
}

test('shows what is due with the guide, its source and the last self-reported check', () => {
    const root = mounted({ data: data([item({ dueOn: '2026-12-01', proof: { reviewId: 'r1', kind: 'self_reported', observedOn: '2026-10-30', ageDays: 41, reviewedOn: '2026-11-01', reviewedBy: 'colleague' } })]) });
    expect(all(root, 'h4').map(h => h.textContent)).toEqual(['Answer access requests']);
    expect(root.textContent).toContain('Guide: Access and correction requests. Source: ');
    expect(all(root, 'a')[0].href).toBe('https://www.privacy.org.nz/x');
    expect(root.textContent).toContain('Last checked on 30 Oct 2026 by a colleague (41 days ago, self-reported).');
    expect(root.textContent).toContain('Your readiness records. Not legal advice.');
    expect(root.textContent).not.toContain('proof of compliance');
    // Read-only people see no controls.
    expect(all(root, 'button')).toEqual([]);
});

test('an unconfirmed guide asks for answers and cannot be marked checked', () => {
    const root = mounted({ canWrite: true, data: data([item({ applicability: 'unknown' })]) });
    expect(root.textContent).toContain('Answer the questions below to confirm');
    expect(button(root, 'Mark as checked')).toBeUndefined();
    expect(button(root, 'Save answers')).toBeDefined();
});

test('marking as checked sends one self-report with the shown predecessor, then re-reads', async () => {
    const send = jest.fn(async () => ({ status: 'saved', value: { schemaVersion: 1 } }));
    const read = jest.fn(async () => data([]));
    const root = mounted({ canWrite: true, send, read, data: data([item({ proof: { reviewId: 'r1', kind: 'self_reported', observedOn: '2026-11-01', ageDays: 39, reviewedOn: '2026-11-01', reviewedBy: 'you' } })]) });
    all(root, 'input').find(el => el.type === 'date').value = '2026-12-09';
    button(root, 'Mark as checked').click();
    await flush(); await flush();
    expect(send).toHaveBeenCalledWith({ action: 'review', requirementId: REQ, id: edition.id, version: '1', reviewId: 'new-id', expectedReviewId: 'r1', observedOn: '2026-12-09' });
    expect(read).toHaveBeenCalledTimes(1);
    expect(root.textContent).toContain('Nothing is due for review right now.');
    expect(root.textContent).toContain('Recorded. It is due again in a month.');
});

test('answers save as a whole profile; Not sure leaves a field out', async () => {
    const send = jest.fn(async () => ({ status: 'saved', value: {} }));
    const root = mounted({ canWrite: true, send, read: jest.fn(async () => data([], { dataKinds: ['personal'] })), data: data([], { sector: 'retail' }) });
    const boxes = all(root, 'input').filter(el => el.type === 'checkbox');
    // dataKinds: three choices then Not sure (checked because it was never answered).
    expect(boxes[3].checked).toBe(true);
    boxes[3].checked = false; boxes[1].checked = true;
    button(root, 'Save answers').click();
    await flush(); await flush();
    expect(send).toHaveBeenCalledWith({ action: 'scope', profile: { dataKinds: ['personal'], sector: 'retail' }, expectedRevision: 1 });
});

test('ticking an answer clears Not sure, and ticking Not sure clears the answers', async () => {
    const send = jest.fn(async () => ({ status: 'saved', value: {} }));
    const root = mounted({ canWrite: true, send, read: jest.fn(async () => data([])), data: data([]) });
    const boxes = all(root, 'input').filter(el => el.type === 'checkbox');
    const change = el => { for (const fn of el.events.change || []) fn({ currentTarget: el }); };
    boxes[1].checked = true; change(boxes[1]);
    expect(boxes[3].checked).toBe(false);
    boxes[3].checked = true; change(boxes[3]);
    expect(boxes[1].checked).toBe(false);
    // Without a change event (for example, a script ticks the box), a ticked answer still saves.
    boxes[0].checked = true;
    button(root, 'Save answers').click();
    await flush(); await flush();
    expect(send.mock.calls[0][0].profile.dataKinds).toEqual([boxes[0].value]);
});

test('linking sends the chosen requirement and pinned guide edition', async () => {
    const send = jest.fn(async () => ({ status: 'saved', value: {} }));
    const root = mounted({ canWrite: true, send, read: jest.fn(async () => data([item()])), data: data([]) });
    button(root, 'Add to review').click();
    await flush(); await flush();
    expect(send).toHaveBeenCalledWith({ action: 'link', id: edition.id, version: '1', requirementId: REQ });
    expect(all(root, 'h4').map(h => h.textContent)).toEqual(['Answer access requests']);
});

test('a refused or conflicting save says so', async () => {
    const send = jest.fn(async () => ({ status: 'refused', message: 'On your current answers this guide does not apply yet.' }));
    const root = mounted({ canWrite: true, send, read: jest.fn(), data: data([item()]) });
    button(root, 'Mark as checked').click();
    await flush();
    expect(root.textContent).toContain('On your current answers this guide does not apply yet.');
    send.mockResolvedValueOnce({ status: 'conflict', value: null });
    const read = jest.fn(async () => data([item()]));
    const again = mounted({ canWrite: true, send, read, data: data([item()]) });
    button(again, 'Mark as checked').click();
    await flush(); await flush();
    expect(again.textContent).toContain('Someone else changed this just now.');
});

test('Show more reads the next page with the cursor the server returned', async () => {
    const cursor = { requirementId: REQ, id: edition.id, version: '1' };
    const send = jest.fn(async () => ({ status: 'saved', value: { schemaVersion: 1, queue: { items: [item({ id: 'nz.privacy.review.breach' })], next: null } } }));
    const root = mounted({ send, data: data([item()], {}, cursor) });
    button(root, 'Show more').click();
    await flush();
    expect(send).toHaveBeenCalledWith({ action: 'queue', cursor });
    expect(all(root, 'h4')).toHaveLength(2);
    expect(button(root, 'Show more')).toBeUndefined();
});

test('a second Show more click while a page loads asks once and appends the page once', async () => {
    const cursor = { requirementId: REQ, id: edition.id, version: '1' };
    let answer;
    const send = jest.fn(() => new Promise(resolve => { answer = resolve; }));
    const root = mounted({ send, data: data([item()], {}, cursor) });
    const more = button(root, 'Show more');
    more.click();
    expect(more.disabled).toBe(true);
    more.click();
    answer({ status: 'saved', value: { schemaVersion: 1, queue: { items: [item({ id: 'nz.privacy.review.breach' })], next: null } } });
    await flush(); await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(all(root, 'h4')).toHaveLength(2);
});

test('a save while a page loads leaves the new Show more button usable', async () => {
    const cursor = { requirementId: REQ, id: edition.id, version: '1' };
    let answerPage;
    const send = jest.fn(body => body.action === 'queue'
        ? new Promise(resolve => { answerPage = resolve; })
        : Promise.resolve({ status: 'saved', value: { schemaVersion: 1 } }));
    const read = jest.fn(async () => data([item()], {}, cursor));
    const root = mounted({ canWrite: true, send, read, data: data([item()], {}, cursor) });
    button(root, 'Show more').click();
    all(root, 'input').find(el => el.type === 'date').value = '2026-12-09';
    button(root, 'Mark as checked').click();
    await flush(); await flush();
    const fresh = button(root, 'Show more');
    expect(fresh.disabled).toBe(false);
    answerPage({ status: 'saved', value: { schemaVersion: 1, queue: { items: [item({ id: 'nz.privacy.review.breach' })], next: null } } });
    await flush(); await flush();
    // The old page belongs to the list before the save, so it is dropped.
    expect(all(root, 'h4')).toHaveLength(1);
    expect(button(root, 'Show more').disabled).toBe(false);
});

test('loading another page keeps unsaved answers and check dates', async () => {
    const cursor = { requirementId: REQ, id: edition.id, version: '1' };
    let answer;
    const send = jest.fn(() => new Promise(resolve => { answer = resolve; }));
    const root = mounted({ canWrite: true, send, data: data([item()], { sector: 'retail' }, cursor) });
    button(root, 'Show more').click();
    // Typed while the page loads.
    const date = all(root, 'input').find(el => el.type === 'date');
    date.value = '2026-12-01';
    const sector = all(root, 'select').find(el => el.value === 'retail');
    sector.value = 'health';
    answer({ status: 'saved', value: { schemaVersion: 1, queue: { items: [item({ id: 'nz.privacy.review.breach' })], next: null } } });
    await flush(); await flush();
    expect(all(root, 'h4')).toHaveLength(2);
    expect(all(root, 'input').includes(date)).toBe(true);
    expect(date.value).toBe('2026-12-01');
    expect(all(root, 'select').includes(sector)).toBe(true);
    expect(sector.value).toBe('health');
    expect(button(root, 'Show more')).toBeUndefined();
});
