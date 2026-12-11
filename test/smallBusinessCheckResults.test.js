'use strict';
const { render } = require('../api/shared/protectedAssets/smallBusinessCheckResults');
const { createDom } = require('./fixtures/dashboardDom');
const { fixture } = require('./fixtures/smallBusinessCheckResults');

describe.each(['ai', 'it'])('%s fictional results', kind => {
    test('shows every question once in topic order, not response order; distinguishes omissions', () => {
        const { root } = createDom(), { profile, result } = fixture(kind);
        result.responses.reverse();
        render(root, profile, result);
        expect(root.querySelector('h2').textContent).toBe(profile.profile.title);
        expect(root.querySelectorAll('summary').map(n => n.textContent)).toEqual(profile.domains.map(d => d.title));
        expect(root.querySelectorAll('dt').map(n => n.textContent)).toEqual(profile.questions.map(q => q.prompt));
        const shown = ['Yes', 'Partly', 'No', 'Unknown', 'Not answered'];
        expect(root.querySelectorAll('dd').map(n => n.textContent)).toEqual(profile.questions.map((q, i) => shown[i % 5]));
        expect(root.textContent).toContain(kind === 'ai'
            ? 'Yes: 3 · Partly: 2 · No: 2 · Unknown: 2 · Not answered: 2'
            : 'Yes: 2 · Partly: 2 · No: 2 · Unknown: 2 · Not answered: 2');
        expect(root.textContent).toContain(profile.statements.attribution);
        expect(root.textContent).toContain(profile.statements.claim);
        render(root, profile, { ...result, responses: [] });
        expect(root.querySelectorAll('h2')).toHaveLength(1);
        expect(root.querySelectorAll('dd').map(n => n.textContent)).toEqual(Array(profile.questions.length).fill('Not answered'));
    });

    test.each(['answer', 'question', 'duplicate', 'mixed profile', 'profileVersion', 'frameworkVersion',
        'catalogueSha256', 'sourceCatalogueSha256', 'responses'])('rejects invalid %s and clears earlier content', error => {
        const { root } = createDom(), { profile, result } = fixture(kind);
        render(root, profile, result);
        if (error === 'answer') result.responses[0].optionId = 'not_applicable';
        else if (error === 'question') result.responses[0].itemId = 'other';
        else if (error === 'duplicate') result.responses.push(result.responses[0]);
        else if (error === 'mixed profile') result.profileRef = fixture(kind === 'ai' ? 'it' : 'ai').result.profileRef;
        else if (error === 'responses') result.responses = null;
        else result.profileRef[error] = 'mismatch';
        expect(() => render(root, profile, result)).toThrow('small_business_result_invalid');
        expect(root.children).toHaveLength(0);
    });
});
