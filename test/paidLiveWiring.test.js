'use strict';

// #948 L13: a submitted NIST or ISO result shows the live category grid above
// the results, only when the paid host reports the live session.
const { createDom } = require('./fixtures/dashboardDom');
const { fixture } = require('./fixtures/paidResults');
const collection = require('../api/shared/protectedAssets/paidCollection');
const results = require('../api/shared/protectedAssets/paidResults');
const { packagedAsset } = require('../api/shared/paidRendererAssets');
const registry = require('../api/shared/protectedAssets/dashboardRegistry');

const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };

async function open(liveAssessment, iso = false) {
    const { document, root } = createDom();
    const data = fixture(iso), { record } = data, publication = { status: 'published', sources: [], ...data.publication };
    const id = record.assessment.assessmentId;
    const ref = { moduleId: 'cyber_security', profileId: publication.profile.id, version: publication.profile.version, label: 'NIST CSF 2.0' };
    let live = true;
    const requests = [];
    const host = {
        prefix: '/api/dashboard/frameworks/nist', editable: true, liveAssessment, live: () => live,
        invalid: () => new Error('invalid'), newId: () => 'fictional-id', canonicalDate: () => true,
        fields: (value, keys) => !!value && keys.every(key => Object.hasOwn(value, key)),
        renderer: jest.fn(async () => results),
        request: jest.fn(async path => {
            requests.push(path);
            if (path === '/assessments') return { schemaVersion: 1, publication, nextAfterAssessmentId: null,
                assessments: [{ assessmentId: id, status: 'submitted', revision: 3, updatedAt: '2026-11-19T08:00:00.000Z' }] };
            if (path === '/assessments/' + id) return record;
            throw new Error('unexpected ' + path);
        })
    };
    const element = (tag, className, text) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text) node.textContent = text;
        return node;
    };
    const button = (text, action) => { const node = element('button', '', text); node.addEventListener('click', action); return node; };
    const controller = collection.mount(root, { ref, element, button, back: element('a'), host, win: {}, assessmentId: id });
    await settle();
    return { root, host, requests, controller, publication, end() { live = false; } };
}

test('the packaged results asset hands the category grid to the results reader only', () => {
    // #1582: the reader wraps the grid's mount only to learn when the grid is shown (see the live tests below).
    expect(Object.keys(results.categoryGrid)).toEqual(Object.keys(require('../api/shared/protectedAssets/paidCategoryGrid')));
    expect(Object.isFrozen(results.categoryGrid)).toBe(true);
    const nist = registry.paidFrameworks.find(ref => ref.profileId === 'nf-nist-csf-2-0-core');
    const asset = registry.rendererAsset(nist, 'results');
    expect(asset.withLiveGrid).toBe(true);
    const body = packagedAsset({ ref: nist, name: 'results', integrity: asset.integrity }).body;
    expect(body.indexOf('root.NoFriesPaidCategoryGrid = factory')).toBeLessThan(body.indexOf('root.NoFriesPaidResults = factory'));
    for (const name of ['collection', 'questionnaire']) expect(registry.rendererAsset(nist, name).withLiveGrid).toBe(false);
});

test.each([false, undefined])('without the live session (%p) the results show alone', async liveAssessment => {
    const view = await open(liveAssessment);
    expect(view.root.querySelector('.paid-results')).not.toBeNull();
    expect(view.root.querySelector('.paid-live-categories')).toBeNull();
    expect(view.requests).toEqual(['/assessments', '/assessments/synthetic-board']);
});

test('with the live session the category grid sits above the results and leaves with them', async () => {
    const view = await open(true);
    const slot = view.root.querySelector('.paid-live-categories');
    expect(slot).not.toBeNull();
    const display = slot.parentElement;
    expect(display.children.indexOf(slot)).toBeLessThan(display.children.indexOf(view.root.querySelector('.paid-results')));
    expect(slot.querySelectorAll('article')).toHaveLength(view.publication.domains.length);
    view.controller.destroy();
    expect(slot.children).toHaveLength(0);
});

test.each([[false, 'NIST'], [true, 'ISO']])('the results page shows the NZ date of the answers, not internal IDs (ISO %p)', async iso => {
    const view = await open(undefined, iso), panel = view.root.querySelector('.paid-results');
    expect(panel.children[1].textContent).toBe('Answers as at 19 Nov 2026');
    expect(panel.textContent).not.toMatch(/synthetic-board|Revision|UTC/);
});

test.each([[false, false], [true, true]])('with the live session, ISO (%p) does not repeat the groups the grid lists', async (iso, hidden) => {
    const view = await open(true, iso);
    expect(view.root.querySelector('.paid-live-categories')).not.toBeNull();
    const list = view.root.querySelector('.paid-readiness-groups');
    expect(list.hidden === true).toBe(hidden);
    const siblings = list.parentElement.children;
    expect(siblings[siblings.indexOf(list) - 1].hidden === true).toBe(hidden);
    // Without the live grid the groups stay in the board summary.
    const plain = await open(false, iso);
    expect(plain.root.querySelector('.paid-readiness-groups').hidden === true).toBe(false);
});

test('leaving the results waits for the grid to save its pending answers', async () => {
    const view = await open(true);
    const slot = view.root.querySelector('.paid-live-categories');
    slot.querySelector('button').click();
    const select = slot.querySelectorAll('select')[1];
    select.value = select.value === 'yes' ? 'no' : 'yes';
    for (const listener of select.events.change) listener();
    view.host.request.mockRejectedValueOnce({ status: 503 });
    const commit = jest.fn();
    await expect(view.controller.requestLeave(commit)).resolves.toBe(false);
    expect(commit).not.toHaveBeenCalled();
    expect(view.host.request.mock.calls.at(-1)[0]).toBe('/assessments/synthetic-board/amend');
    expect(view.root.querySelector('.paid-live-categories').textContent).toContain('Save unconfirmed');
});
