'use strict';

const fs = require('fs');
const { createDom } = require('./fixtures/dashboardDom');
const { fixture } = require('./fixtures/paidResults');
const { createIso27001FrameworkProfile } = require('../api/shared/assessmentEngine/iso27001FrameworkProfile');
const results = require('../api/shared/protectedAssets/paidResults');
const grid = require('../api/shared/protectedAssets/paidCategoryGrid');
const { protectedDashboardApplication } = require('../api/shared/protectedDashboardApplication');
const { packagedAsset } = require('../api/shared/paidRendererAssets');
const registry = require('../api/shared/protectedAssets/dashboardRegistry');

function mount(iso, settings = {}) {
    const dom = createDom(), data = iso ? fixture(true, createIso27001FrameworkProfile()) : fixture(false);
    const options = { ...data, results, session: { liveAssessmentAvailable: true }, isCurrent: () => true, ...settings };
    const handle = grid.mount(dom.root, options);
    return { ...dom, data, options, handle };
}
test.each([[false, 6], [true, 11]])('ISO=%s renders %i existing group values, then opens only the requested group', (iso, count) => {
    const ui = mount(iso), cards = ui.root.querySelectorAll('article'), selected = ui.data.publication.domains[1];
    expect(cards).toHaveLength(count);
    expect(cards.map(card => card.querySelector('strong').textContent)).toEqual(results.groups(ui.data.record, ui.data.publication).map(group => group.readiness));
    const opener = cards[1].querySelector('button'); opener.click();
    const questions = ui.data.publication.questions.filter(q => ui.data.publication.controls.find(c => c.id === q.controlId).domainId === selected.id);
    const rows = ui.root.querySelectorAll('details');
    expect(rows).toHaveLength(questions.length);
    expect(rows[0].querySelector('summary').textContent).toContain(questions[0].controlId);
    expect(ui.root.querySelectorAll('input')).toHaveLength(0);
    ui.root.querySelectorAll('button').find(button => button.textContent === 'Back to categories').click();
    expect(ui.root.querySelectorAll('details')).toHaveLength(0);
    expect(ui.document.activeElement).toBe(opener);
    ui.handle.destroy(); expect(ui.root.children).toHaveLength(0);
});
test.each([false, 'true', undefined])('capability %p does not read or render the publication', flag => {
    const reader = { groups: jest.fn() };
    const ui = mount(false, { session: { liveAssessmentAvailable: flag }, results: reader });
    expect(ui.root.children).toHaveLength(0); expect(reader.groups).not.toHaveBeenCalled();
});
test('an expired selection cannot open its old panel; profile mismatch fails before display', () => {
    let authorised = true;
    const ui = mount(true, { isCurrent: () => authorised }); authorised = false;
    ui.root.querySelector('button').click(); expect(ui.root.children).toHaveLength(0);
    const { root } = createDom(), other = fixture(false);
    expect(() => grid.mount(root, { ...ui.options, isCurrent: () => true, record: other.record })).toThrow('paid_results_unavailable');
    expect(root.children).toHaveLength(0);
});
test('the panel stays out of free assets and the three pinned paid renderers retain their reviewed bytes', () => {
    expect(protectedDashboardApplication()).not.toContain('NoFriesPaidCategoryGrid');
    expect(fs.readFileSync('js/dashboard-loader.js', 'utf8')).not.toContain('NoFriesPaidCategoryGrid');
    for (const ref of registry.paidFrameworks) for (const name of ['collection', 'questionnaire', 'results']) {
        const asset = registry.rendererAsset(ref, name);
        expect(packagedAsset({ ref, name, integrity: asset.integrity }).status).toBe(200);
    }
});
