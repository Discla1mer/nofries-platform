'use strict';
const { createDom } = require('./fixtures/dashboardDom');
const content = require('../api/shared/tools/essentialEightMl1Content');
const { createEssentialEightFrameworkProfile } = require('../api/shared/assessmentEngine/essentialEightFrameworkProfile');
const { mount } = require('../api/shared/protectedAssets/essentialEightCheck');

test('uses every question and stable answer ID from the published ML1 profile', () => {
    const profile = createEssentialEightFrameworkProfile();
    const pairs = list => list.map(({ id, prompt }) => [id, prompt]).sort();
    expect(pairs(content.groups.flatMap(g => g.questions))).toEqual(pairs(profile.questions));
    expect(profile.questions).toHaveLength(36);
    expect(content.caveat).toBe(profile.statements.limitations[0]);
    expect(content.groups).toHaveLength(8);
    expect(Object.keys(content.choices).sort()).toEqual(profile.responseOptions.map(o => o.id).sort());
    expect(content.result(Object.fromEntries(profile.questions.map(q => [q.id, 'yes'])))).toEqual({ answered: 36, total: 36, actions: [] });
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
    expect(root.textContent).toMatch(/1 of 36 answered/);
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
test('start here follows risk order, not question order', () => {
    const order = answers => content.result(answers).actions.map(q => q.id);
    // Browser and application-control gaps come before MFA in question order but not in risk.
    expect(order({ 'ml1-apps-find': 'no', 'ml1-browser-lock': 'no', 'ml1-app-control-allow': 'no', 'ml1-macros-need': 'no',
        'ml1-admin-approve': 'no', 'ml1-backup-sync': 'no', 'ml1-os-online': 'no', 'ml1-mfa-factors': 'no' }))
        .toEqual(['ml1-mfa-factors', 'ml1-os-online', 'ml1-backup-sync']);
    expect(order({ 'ml1-apps-find': 'no', 'ml1-browser-lock': 'no', 'ml1-app-control-allow': 'no', 'ml1-macros-need': 'no',
        'ml1-admin-approve': 'no' })).toEqual(['ml1-admin-approve', 'ml1-macros-need', 'ml1-app-control-allow']);
    // Within the same risk, known gaps come before Partly and Partly before Unknown.
    expect(order({ 'ml1-mfa-staff': 'unknown', 'ml1-mfa-other': 'partial', 'ml1-mfa-customers': 'no', 'ml1-apps-online': 'no' }))
        .toEqual(['ml1-mfa-customers', 'ml1-mfa-other', 'ml1-mfa-staff']);
    expect(order({ 'ml1-apps-staff': 'no', 'ml1-apps-online': 'unknown' })).toEqual(['ml1-apps-online', 'ml1-apps-staff']);
});

describe('saved admin access comparison', () => {
    const model = createEssentialEightFrameworkProfile();
    const answers = { 'ml1-admin-approve': 'yes', 'ml1-admin-dedicated': 'unknown',
        'ml1-admin-online': 'partial', 'ml1-admin-separate': 'no' };
    function toggle(view, index, checked = true) {
        const box = view.querySelectorAll('input')[index];
        box.checked = checked;
        for (const change of box.events.change) change();
        return view.querySelectorAll('section')[index];
    }
    const read = section => section.querySelectorAll('li').map(li => [
        li.querySelector('a').textContent.split(' · ').at(-1), ...li.querySelectorAll('strong').map(el => el.textContent)]);
    test('requires a choice, shows the exact December controls and does not infer historical passes', () => {
        const { root } = page({ answers: { answers: { ...answers, 'ISM-1873': 'yes', 'ISM-1874': 'yes' } } });
        const view = root.querySelector('.admin-comparison');
        expect(view.textContent).toContain('Check version ' + model.profile.version);
        expect(view.querySelectorAll('li')).toHaveLength(0);
        expect(view.querySelector('a').href).toBe(content.source);
        const ism = toggle(view, 0);
        expect(read(ism)).toEqual([
            ['ISM-1507 rev 4', 'Yes'], ['ISM-0445 rev 9', 'Not sure'],
            ['ISM-1175 rev 6', 'Partly'], ['ISM-1883 rev 2', 'Partly'],
            ['ISM-1380 rev 6', 'No'], ['ISM-1688 rev 2', 'No'], ['ISM-1689 rev 2', 'Unanswered']
        ]);
        for (const [i, link] of ism.querySelectorAll('a').entries()) {
            expect(link.textContent).toContain('December 2026');
            expect(link.href).toBe('https://www.cyber.gov.au/ism/2026-12/guidelines-for-system-' + (i < 4 ? 'access' : 'management'));
            expect(link.rel).toBe('noopener noreferrer');
        }
        expect(view.textContent).not.toMatch(/ISM-187[34]|passed|compliant/i);
        expect(root.textContent).toContain('4 of 36 answered');
        toggle(view, 0, false);
        expect(view.querySelectorAll('li')).toHaveLength(0);
    });
    test('keeps the guide editions and the buyer’s criterion separate from answer scope', () => {
        const { root } = page({ answers: { answers } });
        const view = root.querySelector('.admin-comparison');
        const guide = toggle(view, 1);
        expect(guide.textContent).toContain('15 October 2026');
        expect(guide.textContent).toContain('ISM v2026.09.4 and Essential Eight of 2 October 2024');
        expect(read(guide)).toEqual([['IT.PRO-12.3', 'Yes', 'Not sure', 'Partly'], ['IT.PRO-05.1', 'No', 'Unanswered']]);
        expect(guide.querySelector('a').href).toBe('https://www.cyber.gov.au/essentials/publication/assessment-evidence-guide-for-enterprise-it');
        const buyer = toggle(view, 2);
        expect(buyer.textContent).toContain('APRA-regulated buyer whose information assets you manage');
        expect(buyer.textContent).toContain('1 July 2019');
        expect(read(buyer)).toEqual([['Paragraph 22', 'Yes', 'Not sure', 'Partly', 'No', 'Unanswered']]);
        expect(buyer.querySelector('a').href).toBe('https://www.apra.gov.au/standards/cps-234');
        expect(root.querySelector('button')).toBeNull();
        expect(view.querySelectorAll('li')).toHaveLength(3);
        expect(view.textContent).not.toMatch(/SMB1001|pass(ed)?\b|maturity level/i);
    });
    test('failed saves leave the previous comparison intact, successful saves require a fresh choice', async () => {
        const save = jest.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce(true);
        const { root } = page({ answers: { answers }, canWrite: true, save });
        const view = root.querySelector('.admin-comparison');
        const approval = model.questions.find(q => q.id === 'ml1-admin-approve');
        const field = root.querySelectorAll('label').find(label => label.textContent.startsWith(approval.prompt)).querySelector('select');
        field.value = 'no';
        field.events.change.forEach(fn => fn());
        expect(read(toggle(view, 0))[0][1]).toBe('Yes');
        expect(save).not.toHaveBeenCalled();
        root.querySelector('button').click(); await new Promise(setImmediate);
        expect(read(toggle(view, 0))[0][1]).toBe('Yes');
        root.querySelector('button').click(); await new Promise(setImmediate);
        expect(save).toHaveBeenLastCalledWith({ answers: { ...answers, 'ml1-admin-approve': 'no' } });
        expect(view.querySelectorAll('li')).toHaveLength(0);
        expect(read(toggle(view, 0))[0][1]).toBe('No');
        mount(root, { answers: { answers: {} } });
        expect(read(toggle(root.querySelector('.admin-comparison'), 0))[0][1]).toBe('Unanswered');
    });
});
