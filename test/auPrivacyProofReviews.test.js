'use strict';
const { mount } = require('../api/shared/protectedAssets/auPrivacyCheck');
const { publication, vocabulary } = require('../api/shared/obligations/packs/auPrivacy');
const { createDom } = require('./fixtures/dashboardDom');
const flush = () => new Promise(resolve => setImmediate(resolve));

test('the edition used on each practice card is exactly pinned in the AU catalogue', () => {
    expect(publication.editions.map(row => row.id)).toEqual([1,5,8,11,12,13].map(i => 'au.privacy.app' + i));
    for (const rule of publication.editions) {
        expect(rule.version).toBe('2026-12-09.1');
        expect(rule.sourceType).toBe('law');
        expect(rule.citation.url).toMatch(/^https:\/\/www\.legislation\.gov\.au\//);
        expect(rule.appliesWhen).toContainEqual({ field: 'appEntity', value: 'yes' });
        for (const condition of [...rule.appliesWhen, ...rule.exceptions]) {
            expect(vocabulary[condition.field]).toContain(condition.value);
        }
    }
});
test('the editor opens the matching practice card and a second access denial removes its proof', async () => {
    const { root } = createDom();
    const check = jest.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    mount(root, { canWrite: true, save: jest.fn(), checkDrillAccess: check });
    const button = root.querySelectorAll('button').find(el => el.textContent === 'Review an overseas disclosure');
    button.click(); await flush();
    expect(root.textContent).toContain('A reviewed recipient');
    button.click(); await flush();
    expect(root.textContent).not.toContain('A reviewed recipient');
    expect(root.textContent).toContain('could not be opened');
});
test.each([[false, jest.fn()], [true, undefined]])('free or read-only sessions have the practice questions only', (canWrite, checkDrillAccess) => {
    const { root } = createDom();
    mount(root, { canWrite, save: jest.fn(), checkDrillAccess });
    expect(root.textContent).toContain('APP 8');
    expect(root.textContent).not.toContain('Review an overseas disclosure');
});
