'use strict';
const { render } = require('../api/shared/protectedAssets/essentialEightResults');
const { fixture } = require('./fixtures/essentialEightResults');
const { createDom } = require('./fixtures/dashboardDom');

test('shows the four distinct answers, keeps omissions separate and groups every published question once', () => {
    const { profile, result } = fixture(), { root } = createDom();
    result.responses.reverse();
    render(root, profile, result);
    // Only Yes counts toward a strategy; Partly earns no credit.
    const yes = new Set(result.responses.filter(r => r.optionId === 'yes').map(r => r.itemId));
    expect(root.querySelectorAll('summary').map(n => n.textContent)).toEqual(profile.domains.map(d => {
        const items = profile.questions.filter(q => q.controlId === 'ml1-' + d.id);
        return d.title + ' · ' + items.filter(q => yes.has(q.id)).length + ' of ' + items.length + ' Yes';
    }));
    expect(root.querySelector('summary').textContent).toBe('Patch applications · 2 of 6 Yes');
    expect(root.querySelectorAll('li').map(n => n.textContent)).toEqual(profile.statements.limitations);
    expect(root.textContent).toContain('newer Essentials guidance, released on 15 October 2026');
    expect(root.querySelectorAll('dt').map(n => n.textContent)).toEqual(profile.questions.map(q => q.prompt));
    expect(root.querySelectorAll('dd').slice(0, 5).map(n => n.textContent)).toEqual(['Yes', 'Partly', 'No', 'Not sure', 'Not answered']);
    expect(root.textContent).toContain('Yes: 8 · Partly: 7 · No: 7 · Not sure: 7 · Not answered: 7');
    expect(root.querySelector('aside').textContent).toContain(profile.statements.attribution);
    expect(root.querySelectorAll('a')[1].getAttribute('href')).toBe('https://creativecommons.org/licenses/by/4.0/');
    expect(root.textContent).toContain(profile.statements.claim);
    render(root, profile, { ...result, responses: [] });
    expect(root.querySelectorAll('dd').every(n => n.textContent === 'Not answered')).toBe(true);
    expect(root.querySelectorAll('aside')).toHaveLength(1);
});

test.each(['unrecognised answer', 'unrecognised question', 'duplicate', 'different profile', 'different source'])(
    'rejects %s rather than rendering misleading totals', kind => {
        const { profile, result } = fixture(), { root } = createDom();
        render(root, profile, result); // A rejected update must not leave a previous result on screen.
        if (kind === 'unrecognised answer') result.responses[0].optionId = 'not_applicable';
        if (kind === 'unrecognised question') result.responses[0].itemId = 'missing';
        if (kind === 'duplicate') result.responses.push(result.responses[0]);
        if (kind === 'different profile') result.profileRef.profileId = 'other';
        if (kind === 'different source') result.profileRef.sourceCatalogueSha256 = '0'.repeat(64);
        expect(() => render(root, profile, result)).toThrow('essential_eight_result_invalid');
        expect(root.children).toHaveLength(0);
    });
