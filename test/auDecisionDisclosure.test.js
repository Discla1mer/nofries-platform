'use strict';
const { decisionDisclosure, decisionOutcome, sources } = require('../api/shared/tools/auPrivacyContent');
const { mount } = require('../api/shared/protectedAssets/auPrivacyCheck');
const { createDom } = require('./fixtures/dashboardDom');
const complete = Object.fromEntries(decisionDisclosure.fields.map(([key]) => [key, 'yes']));
const flush = () => new Promise(resolve => setImmediate(resolve));

test('APP 1.7 commencement is controlled by a valid local decision day', () => {
    expect(decisionOutcome(complete, '2026-12-09')).toBe('future');
    expect(decisionOutcome(complete, '2026-12-10')).toBe('inScope');
    for (const day of ['yesterday', '2026-02-31', null]) expect(decisionOutcome(complete, day)).toBe('unknown');
});
test.each(decisionDisclosure.fields)('requires the statutory condition %s', key => {
    expect(decisionOutcome({ ...complete, [key]: 'no' }, '2026-12-11')).toBe('outside');
    expect(decisionOutcome({ ...complete, [key]: 'unknown' }, '2026-12-11')).toBe('unknown');
});
test.each([[false, jest.fn()], [true, undefined]])('a protected register reader and an editor are both required', (canWrite, readDecisionTools) => {
    const { root } = createDom();
    mount(root, { canWrite, save: jest.fn(), readDecisionTools });
    expect(root.textContent).not.toContain('Review a registered tool');
});
async function open(reader) {
    const { root } = createDom();
    mount(root, { canWrite: true, save: jest.fn(), readDecisionTools: reader });
    root.querySelectorAll('button').find(b => b.textContent === 'Review a registered tool').click(); await flush();
    return root;
}
test('revocation or a changed tool removes the register selection before any disclosure', async () => {
    const item = { id: 'example', name: 'Fictional classifier', revision: 'v1' };
    for (const later of [() => Promise.resolve([{ ...item, revision: 'v2' }]), () => Promise.reject(new Error())]) {
        const reader = jest.fn().mockResolvedValueOnce([item]).mockImplementationOnce(later);
        const root = await open(reader);
        const section = root.querySelectorAll('section').find(el => el.querySelector('h3')?.textContent === 'Automated decisions in your privacy policy');
        section.querySelector('select').value = item.id;
        section.querySelectorAll('button').find(b => b.textContent === 'Check privacy policy duty').click(); await flush();
        expect(section.querySelector('select')).toBe(null);
        expect(section.textContent).not.toContain(item.name);
    }
});
test('empty authorised register prompts a check of rules-based decisions without declaring the duty applies', async () => {
    const root = await open(async () => []);
    expect(root.textContent).toContain('There are no active tools');
    expect(root.textContent).toContain('fixed rules and an applicant’s income to approve or decline a loan');
    expect(root.textContent).toContain('From 10 December 2026, APP 1.7 can apply if an APP entity arranges');
    expect(root.textContent).toContain('directly and substantially assist a decision');
    expect(root.querySelectorAll('a').some(a => a.textContent === 'OAIC guidance on decisions made by computer programs' &&
        a.href === sources.automated)).toBe(true);
    expect(root.querySelectorAll('button').some(b => b.textContent === 'Check privacy policy duty')).toBe(false);
    expect(root.querySelectorAll('a').some(a => a.href === '#ai-governance')).toBe(true);
});
