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

async function open(liveAssessment) {
    const { document, root } = createDom();
    const { publication, record } = fixture(false);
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
    expect(results.categoryGrid).toBe(require('../api/shared/protectedAssets/paidCategoryGrid'));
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
