'use strict';
const { mount } = require('../api/shared/protectedAssets/nzPrivacy');
const { createDom } = require('./fixtures/dashboardDom');

test('access and correction examples are reachable from their own question cards', () => {
    const { root } = createDom();
    mount(root, { canWrite: false });
    const examples = root.querySelector('.ncsc-result-metrics').querySelectorAll('details');
    expect(examples.map(item => item.parentElement.querySelector('h3').textContent))
        .toEqual(['IPP 6 · Access', 'IPP 7 · Correction']);
    expect(examples[0].textContent).toMatch(/withholding.*20 working days.*Fictional reply/);
    expect(examples[1].textContent).toMatch(/previous recipients.*Fictional reply/);
});
