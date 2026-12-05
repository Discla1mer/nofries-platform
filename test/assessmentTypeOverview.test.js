'use strict';
const { types, render } = require('../api/shared/assessmentTypes/overview');
const { createDom } = require('./fixtures/dashboardDom');

test('distinguishes each option by the problem it answers and the result it gives', () => {
    const { root } = createDom();
    render(root);
    const list = root.querySelector('ul');
    expect(list.getAttribute('role')).toBe('list');
    const items = list.querySelectorAll('li');
    expect(items.map(item => item.querySelector('h3').textContent)).toEqual([
        'NCSC cyber security check', 'NIST CSF 2.0', 'ISO 27001 readiness self-assessment'
    ]);
    const outcomes = [/biggest gaps.*sign-in and backups/i, /six functions.*recovering/i, /readiness.*which safeguards apply/i];
    items.forEach((item, index) => {
        const [purpose, result] = item.querySelectorAll('p');
        expect(purpose.textContent).toBe(types[index].purpose);
        expect(result.textContent).toMatch(outcomes[index]);
    });
});

test('renders twice without duplicating cards or introducing a second framework picker', () => {
    const { root } = createDom();
    render(root);
    render(root);
    expect(root.querySelectorAll('h2')).toHaveLength(1);
    expect(root.querySelectorAll('li')).toHaveLength(3);
    for (const selector of ['a', 'input', 'select', 'button', 'form', '[tabindex]']) {
        expect(root.querySelectorAll(selector)).toHaveLength(0);
    }
    expect(root.textContent).not.toMatch(/locked|included|NZ\$|\bcertified\b|\bcompliant\b|\baudit\b/i);
});
