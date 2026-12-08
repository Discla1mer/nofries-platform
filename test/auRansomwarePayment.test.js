'use strict';
const { paymentNextStep, paymentCheck, isValidAnswers } = require('../api/shared/tools/auPrivacyContent');
const { mount } = require('../api/shared/protectedAssets/auPrivacyCheck');
const { createDom } = require('./fixtures/dashboardDom');
test.each([
    ['business', 'above', 'own', 'when the entity made the payment'],
    ['business', 'above', 'behalf', 'became aware of the payment'],
    ['business', 'below', 'own', 'turnover test is not met'],
    ['business', 'unknown', 'own', 'Confirm the entity'],
    ['critical', 'below', 'behalf', 'within 72 hours'],
    ['critical', 'above', 'demand', 'does not start'],
    ['other', 'above', 'own', 'Part 2B'],
    ['critical', '', 'unknown', 'Establish whether a payment'],
    ['', '', '', 'Choose a payment event']
])('scope and trigger for %s %s %s', (entity, turnover, event, expected) => {
    expect(paymentNextStep(entity, turnover, event)).toContain(expected);
});
test('the free check can be used without write permission and has no incident fields', () => {
    const { root } = createDom();
    mount(root, { canWrite: false });
    const detail = root.querySelectorAll('details').find(d => d.querySelector('summary').textContent === 'Check ransomware payment reporting');
    expect(detail.querySelectorAll('a').map(a => a.href)).toEqual(paymentCheck.sources.map(s => s[1]));
    const inputs = detail.querySelectorAll('input');
    expect(inputs.every(i => i.type === 'radio')).toBe(true);
    for (const value of ['critical', 'behalf']) {
        const input = inputs.find(i => i.value === value);
        for (const fn of input.events.change) fn();
    }
    expect(detail.querySelector('[role="status"]').textContent).toContain('72 hours');
    expect(isValidAnswers({ payment: 'behalf' })).toBe(false);
    expect(detail.querySelector('button')).toBe(null);
});
