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
test('a fictional NZ-incorporated company operating Australian shops and exceeding the threshold can follow the ordinary payment path', () => {
    const { root } = createDom();
    mount(root, { canWrite: false });
    const panel = root.querySelectorAll('details').find(node => node.textContent.includes('Check ransomware payment reporting'));
    expect(panel.textContent).toContain('NZ-incorporated company operating shops in Australia');
    expect(paymentCheck.entity.business).toContain('carrying on business in Australia');
    const radios = panel.querySelectorAll('input');
    for (const value of ['business', 'above', 'own']) {
        for (const change of radios.find(input => input.value === value).events.change) change();
    }
    expect(panel.querySelector('[role="status"]').textContent).toContain('within 72 hours of when the entity made the payment');
    expect(panel.querySelectorAll('a').find(a => a.textContent === 'Mandatory ransomware payment report via Cyber.gov.au').href)
        .toBe('https://www.cyber.gov.au/srp/ransomware-payment');
});
