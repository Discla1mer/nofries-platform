'use strict';
const { reformWatch, nextActions, questions, isValidAnswers } = require('../api/shared/tools/auPrivacyContent');
const { mount } = require('../api/shared/protectedAssets/auPrivacyCheck');
const { createDom } = require('./fixtures/dashboardDom');

test('the versioned exposure draft appears in sources for viewers without adding a duty or answer', () => {
    const { root } = createDom();
    mount(root, { canWrite: false });
    const sources = root.querySelectorAll('details').find(el => el.querySelector('summary').textContent === 'Sources and dated changes');
    expect(sources.textContent).toContain('Watch item');
    expect(sources.textContent).toContain('Consultation closed on 18 September 2026');
    expect(sources.querySelectorAll('a').some(link => link.href === reformWatch.source)).toBe(true);
    expect(reformWatch.publication).toBe('draft');
    expect(questions.map(q => q.id)).not.toContain(reformWatch.id);
    expect(isValidAnswers({ [reformWatch.id]: 'no' })).toBe(false);
    const complete = { scope: 'covered', ...Object.fromEntries(questions.map(q => [q.id, 'yes'])) };
    expect(nextActions(complete)).toEqual([]);
    expect(sources.querySelectorAll('select')).toHaveLength(0);
});
