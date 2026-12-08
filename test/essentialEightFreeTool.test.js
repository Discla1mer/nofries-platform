'use strict';
const { createDom } = require('./fixtures/dashboardDom');
const content = require('../api/shared/tools/essentialEightMl1Content');
const { createEssentialEightFrameworkProfile } = require('../api/shared/assessmentEngine/essentialEightFrameworkProfile');
const { mount } = require('../api/shared/protectedAssets/essentialEightCheck');

test('uses every question and stable answer ID from the published ML1 profile', () => {
    const profile = createEssentialEightFrameworkProfile();
    const pairs = list => list.map(({ id, prompt }) => [id, prompt]).sort();
    expect(pairs(content.groups.flatMap(g => g.questions))).toEqual(pairs(profile.questions));
    expect(profile.questions).toHaveLength(29);
    expect(content.groups).toHaveLength(8);
    expect(Object.keys(content.choices).sort()).toEqual(profile.responseOptions.map(o => o.id).sort());
    expect(content.result(Object.fromEntries(profile.questions.map(q => [q.id, 'yes'])))).toEqual({ answered: 29, total: 29, actions: [] });
});

function page(props) {
    const { root } = createDom();
    mount(root, props);
    const select = root.querySelector('select');
    const choose = value => {
        select.value = value;
        if (select.dispatchEvent) select.dispatchEvent(new select.ownerDocument.defaultView.Event('change'));
        else select.events.change.forEach(f => f());
    };
    return { root, select, choose };
}
test('does not count unanswered or invalid choices and keeps Unknown distinct', () => {
    const { root, select } = page({ answers: { answers: { 'ml1-apps-find': 'unknown', 'ml1-apps-scan': 'wrong' } } });
    expect(select.disabled).toBe(true);
    expect(root.querySelector('button')).toBe(null);
    expect(root.textContent).toMatch(/1 of 29 answered/);
    expect(root.textContent).toContain('To confirm:');
    expect(root.textContent).not.toMatch(/your (IT )?provider/i);
});
test('save rejection retains the choice for retry and saves plain answers', async () => {
    const save = jest.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce({});
    const { root, select, choose } = page({ canWrite: true, save });
    choose('partial');
    const button = root.querySelector('button');
    button.click(); await new Promise(setImmediate);
    expect(select.value).toBe('partial');
    expect(root.textContent).toMatch(/Could not save/);
    button.click(); await new Promise(setImmediate);
    expect(save).toHaveBeenLastCalledWith({ answers: { 'ml1-apps-find': 'partial' } });
    expect(root.textContent).toMatch(/Answers saved/);
    expect(button.disabled).toBe(true);
});
test('next actions are capped, prioritise known gaps and never infer maturity', () => {
    expect(content.result({ 'ml1-apps-find':'unknown','ml1-apps-scan':'partial','ml1-apps-online':'no','ml1-apps-staff':'no' }).actions.map(q=>q.id))
        .toEqual(['ml1-apps-online','ml1-apps-staff','ml1-apps-scan']);
});
