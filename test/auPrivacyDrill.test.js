'use strict';
const { mount, mountDrill } = require('../api/shared/protectedAssets/auPrivacyCheck');
const { drill, ndbAssessment } = require('../api/shared/tools/auPrivacyContent');
const { createDom } = require('./fixtures/dashboardDom');
const flush = () => new Promise(resolve => setImmediate(resolve));

async function open(confirmAccess) {
    const { root } = createDom();
    mountDrill(root, confirmAccess);
    root.querySelector('button').click();
    await flush();
    return root;
}
function choose(root, value) {
    const choice = root.querySelector('select');
    choice.value = value;
    for (const callback of choice.events.change) callback();
    root.querySelector('button').click();
}
test.each(Object.keys(drill.findings))('fictional drill checks access before showing %s', async finding => {
    const confirm = jest.fn().mockResolvedValue(true);
    const root = await open(confirm);
    choose(root, finding); await flush();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(root.textContent).toContain(drill.findings[finding].next);
    expect(root.textContent.includes('Draft notice for human review')).toBe(finding === 'eligible');
    expect(root.querySelectorAll('a').map(a => a.href)).toContain(ndbAssessment.citation.url);
    expect(root.querySelectorAll('input')).toHaveLength(0);
    expect(root.querySelectorAll('textarea')).toHaveLength(0);
});
test('denial or a failure on start or review clears the exercise', async () => {
    expect((await open(async () => false)).querySelector('select')).toBe(null);
    const root = await open(jest.fn().mockResolvedValueOnce(true).mockRejectedValueOnce(new Error()));
    choose(root, 'eligible'); await flush();
    expect(root.textContent).toContain('unavailable');
    expect(root.textContent).not.toContain('Draft notice');
    expect(root.querySelector('select')).toBe(null);
});
test('a revoked decision supersedes an earlier sample draft and no notification is possible', async () => {
    const root = await open(jest.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false));
    choose(root, 'eligible'); await flush();
    expect(root.querySelectorAll('dt')).toHaveLength(4);
    choose(root, 'suspected'); await flush();
    expect(root.textContent).not.toContain('Draft notice');
    expect(root.querySelectorAll('button')).toHaveLength(0);
});

test.each([[true, null], [false, jest.fn()]])('no drill entry without both access and write authority', (canWrite, checkDrillAccess) => {
    const { root } = createDom();
    mount(root, { canWrite, save: jest.fn(), checkDrillAccess });
    expect(root.textContent).not.toContain('Start fictional breach drill');
});
test('the ordinary AU mount shows the drill with an authorised callback', async () => {
    const { root } = createDom();
    mount(root, { canWrite: true, save: jest.fn(), checkDrillAccess: async () => true });
    root.querySelectorAll('button').find(b => b.textContent === 'Start fictional breach drill').click();
    await flush();
    expect(root.textContent).toContain('fictional Australian business');
});
