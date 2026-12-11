'use strict';
const { questions, score } = require('../api/shared/tools/aiUseCheckContent');
const check = require('../api/shared/protectedAssets/aiUseCheck');
const register = require('../api/shared/protectedAssets/aiToolRegister');
const { createDom } = require('./fixtures/dashboardDom');

const all = (root, tag) => Array.from(root.querySelectorAll(tag));
const button = (root, text) => all(root, 'button').find(el => el.textContent === text);
const flush = () => new Promise(resolve => setImmediate(resolve));
function submit(form) {
    if (form.dispatchEvent) form.dispatchEvent(new form.ownerDocument.defaultView.Event('submit', { cancelable: true }));
    else for (const fn of form.events.submit) fn({ preventDefault() {} });
}
const draft = { version: 1, answers: { owner: 'not_sure', review: 'yes' },
    actions: { review: { owner: 'Hana', status: 'completed', dueDate: null } } };
const tool = { id: 'sample', name: '<b>Kōwhai</b>', usedFor: 'Draft notices', owner: 'Hana',
    data: 'Public notices', account: 'company', approved: false, reviewDate: '2027-03-01' };

test('scores only explicit answers, including uncertainty, with weighted half credit', () => {
    expect(new Set(questions.map(q => q.id)).size).toBe(13);
    expect(score({ owner: 'later', madeUp: 'yes' })).toEqual({ score: null, answered: 0, gaps: [] });
    expect(score({ human_review: 'partly', purpose: 'yes' })).toMatchObject({ score: 63, answered: 2 });
    expect(score({ purpose: 'not_sure' })).toMatchObject({ score: 0, answered: 1, gaps: [{ questionId: 'purpose' }] });
    expect(score(Object.fromEntries(questions.map(q => [q.id, 'yes'])))).toEqual({ score: 100, answered: 13, gaps: [] });
});

test('answers saved before the add-ons question keep their score and leave it unanswered (F22)', () => {
    const saved = Object.fromEntries(questions.filter(q => q.id !== 'add_ons').map(q => [q.id, 'yes']));
    expect(score(saved)).toEqual({ score: 100, answered: 12, gaps: [] });
    const byId = Object.fromEntries(questions.map(q => [q.id, q]));
    expect(byId.add_ons.prompt).toMatch(/connector, plug-in, browser extension and meeting note-taker/);
    expect(byId.information.nextStep).toContain('Privacy Act 2020');
    expect(byId.privacy.nextStep).toContain('privacy impact assessment');
});

test('orders five by weight times distance, breaking ties by question order', () => {
    const answers = Object.freeze({ review: 'no', privacy: 'not_sure', training: 'no', supplier: 'partly',
        accounts: 'no', policy: 'partly', information: 'no', inventory: 'no' });
    expect(score(answers).gaps.map(gap => gap.questionId)).toEqual(['information', 'privacy', 'inventory', 'accounts', 'training']);
    expect(score({ policy: 'no', supplier: 'partly' }).gaps[0]).toEqual({ questionId: 'policy', weight: 2,
        title: questions[1].title, nextStep: questions[1].nextStep });
});

test('the dashboard leads with the saved headline and shows the highest-ranked step once', () => {
    const { root } = createDom();
    const answers = { human_review: 'no', owner: 'no', policy: 'yes' };
    const [first, second] = score(answers).gaps;
    check.mount(root, { answers: { answers }, layout: 'action-first', canWrite: false });
    const text = root.textContent;
    expect(text).toContain(first.nextStep);
    expect(text.split(first.title)).toHaveLength(2);
    expect(text).toContain('1 of 13 in place');
    expect(text.indexOf(first.nextStep)).toBeGreaterThan(text.indexOf('1 of 13 in place'));
    expect(text.indexOf(second.nextStep)).toBeGreaterThan(text.indexOf(first.nextStep));
});

test.each([[{ owner: 'no' }, '0 of 13 in place'], [{ owner: 'yes' }, 'No gaps'], [{}, 'Answer a question']])(
    'the dashboard handles a single step or no gaps for %j', (answers, expected) => {
        const { root } = createDom();
        check.mount(root, { answers: { answers }, layout: 'action-first', canWrite: false });
        expect(root.textContent).toContain(expected);
        expect(root.textContent).not.toContain('Other next steps');
        expect(root.textContent.includes('Start here')).toBe(answers.owner === 'no');
        expect(root.textContent.includes('No gaps')).toBe(answers.owner === 'yes');
    });

test('saves and clears answers while retaining module actions and version', async () => {
    const { root } = createDom(), save = jest.fn();
    check.mount(root, { answers: draft, canWrite: true, save });
    button(root, 'Edit answers').click();
    const fields = all(root, 'select');
    expect(fields).toHaveLength(13);
    fields[10].value = '';
    fields[0].value = 'partly';
    button(root, 'Save answers').click();
    await flush();
    expect(save).toHaveBeenCalledWith({ ...draft, answers: { inventory: 'partly', review: 'yes' } });
    expect(root.textContent).toContain('1 of 13 in place');
    expect(draft.answers.owner).toBe('not_sure');
});

test('keeps failed edits for retry, blocks overlapping saves and renders owner text literally', async () => {
    const { root } = createDom(), save = jest.fn().mockRejectedValueOnce(new Error()).mockResolvedValueOnce();
    check.mount(root, { answers: draft, canWrite: true, save });
    button(root, 'Edit action').click();
    const [owner, dueDate] = all(root, 'input');
    owner.value = '<b>Moana</b>';
    dueDate.value = '2027-02-12';
    all(root, 'select')[0].value = 'in_progress';
    const saveButton = button(root, 'Save action');
    saveButton.click();
    saveButton.click();
    await flush();
    expect(save).toHaveBeenCalledTimes(1);
    expect(root.textContent).toContain('Try again');
    saveButton.click();
    await flush();
    expect(save).toHaveBeenLastCalledWith({ ...draft, actions: { ...draft.actions,
        owner: { owner: owner.value, dueDate: dueDate.value, status: 'in_progress' } } });
    expect(root.textContent).toContain(owner.value);
    expect(root.querySelector('b')).toBeNull();
});

test('a saved due date reads as a date, not as YYYY-MM-DD', () => {
    const { root } = createDom();
    check.mount(root, { answers: { ...draft, actions: { owner: { owner: 'Hana', status: 'open', dueDate: '2027-02-12' } } }, canWrite: false });
    expect(root.textContent).toContain('Due 12 Feb 2027');
    expect(root.textContent).not.toContain('2027-02-12');
});

test('a register review date reads as a date', () => {
    const { root } = createDom();
    register.mount(root, { records: [tool], canWrite: false });
    expect(root.textContent).toContain('1 Mar 2027');
    expect(root.textContent).not.toContain('2027-03-01');
});

test('read-only users can inspect answers and open help without writing', () => {
    const { root } = createDom(), save = jest.fn(), requestHelp = jest.fn();
    check.mount(root, { answers: draft, canWrite: false, save, requestHelp });
    button(root, 'Ask No Fries for help with AI').click();
    expect(requestHelp).toHaveBeenCalledWith();
    check.mount(root, { answers: draft, canWrite: false, save });
    expect(button(root, 'Edit action')).toBeUndefined();
    button(root, 'View answers').click();
    expect(all(root, 'select').every(el => el.disabled)).toBe(true);
    expect(button(root, 'Save answers')).toBeUndefined();
    expect(save).not.toHaveBeenCalled();
});

test('register saves an addition and an edit under the id returned by the host', async () => {
    const { root } = createDom(), add = jest.fn().mockResolvedValue({ id: tool.id }), update = jest.fn();
    register.mount(root, { records: [], canWrite: true, add, update });
    button(root, 'Add a tool').click();
    const [name, usedFor, owner, data, date] = all(root, 'input');
    [name.value, usedFor.value, owner.value, data.value, date.value] = [tool.name, tool.usedFor, tool.owner, tool.data, tool.reviewDate];
    const [account, approved] = all(root, 'select');
    account.value = 'company';
    approved.value = 'no';
    submit(root.querySelector('form'));
    await flush();
    const { id, ...payload } = tool;
    expect(add).toHaveBeenCalledWith(payload);
    expect(root.textContent).toContain(tool.name);
    expect(root.querySelector('b')).toBeNull();
    button(root, 'Edit tool').click();
    all(root, 'select')[1].value = 'yes';
    submit(root.querySelector('form'));
    await flush();
    expect(update).toHaveBeenCalledWith(id, { ...payload, approved: true });
});

test('register filters archived records and ignores detached controls after a read-only remount', () => {
    const { root } = createDom(), records = [tool, { ...tool, archived: true }], update = jest.fn(), add = jest.fn();
    register.mount(root, { records, canWrite: true, add, update });
    button(root, 'Edit tool').click();
    const form = root.querySelector('form');
    register.mount(root, { records, canWrite: false, add, update });
    submit(form);
    expect(update).not.toHaveBeenCalled();
    expect(all(root.querySelector('tbody'), 'tr')).toHaveLength(1);
    expect(all(root, 'button')).toHaveLength(0);
});

test('a rejected register save keeps the draft and can be retried once the host settles', async () => {
    const { root } = createDom(), update = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce();
    register.mount(root, { records: [tool], canWrite: true, update });
    button(root, 'Edit tool').click();
    const form = root.querySelector('form');
    all(form, 'input')[0].value = 'Tūī Draft';
    submit(form);
    submit(form);
    await flush();
    expect(update).toHaveBeenCalledTimes(1);
    expect(root.textContent).toContain('Try again');
    submit(form);
    await flush();
    expect(root.textContent).toContain('Tūī Draft');
    expect(tool.name).toBe('<b>Kōwhai</b>');
});

test('a host remount while a write is pending keeps the newer view', async () => {
    let finish;
    const { root } = createDom(), save = () => new Promise(resolve => { finish = resolve; });
    check.mount(root, { canWrite: true, save });
    all(root, 'select')[0].value = 'yes';
    button(root, 'Save answers').click();
    check.mount(root, { answers: draft, canWrite: false });
    finish();
    await flush();
    expect(root.textContent).toContain('1 of 13 in place');
    expect(button(root, 'Edit answers')).toBeUndefined();
});


test('the public Brightwater sample places its first AI action after the headline', () => {
    const dom = createDom();
    const demo = require('../demo/try/try-demo');
    const win = { document: dom.document, NoFriesAiUseCheck: check, NoFriesAiToolRegister: register,
        NoFriesNcscAssessmentClient: { createClient: () => ({}) } };
    demo.mountOptions(win, {}).mountAiGovernance(dom.root, {});
    expect(dom.root.textContent).toMatch(/1 of 13 in place[\s\S]*Start here[\s\S]*Set limits on what goes in[\s\S]*Other next steps/);
});

test('sorting read-only rows leaves host order intact and identifies one active column', () => {
    const { root } = createDom();
    const records = [{ ...tool, name: 'Tool 11', reviewDate: null }, { ...tool, name: 'Tool 2', reviewDate: '2027-01-01' }];
    register.mount(root, { records, canWrite: false });
    const names = () => all(root.querySelector('tbody'), 'th').map(cell => cell.children[1].textContent);
    button(root, 'Tool name').click();
    expect(names()).toEqual(['Tool 2', 'Tool 11']);
    button(root, 'Tool name').click();
    expect(names()).toEqual(['Tool 11', 'Tool 2']);
    button(root, 'Review date').click();
    expect(names()).toEqual(['Tool 2', 'Tool 11']);
    expect(all(root, '[aria-sort]').map(th => th.textContent)).toEqual(['Review date']);
    expect(root.querySelector('[aria-sort]').getAttribute('aria-sort')).toBe('ascending');
    expect(records.map(row => row.name)).toEqual(['Tool 11', 'Tool 2']);
    expect(button(root, 'Edit tool')).toBeUndefined();
});

test('usability pass (#1506): a first visit has no Back to saved results button', () => {
    const empty = createDom();
    check.mount(empty.root, { answers: { version: 0, answers: {}, actions: {} }, canWrite: true, save: jest.fn() });
    expect(button(empty.root, 'Save answers')).toBeDefined();
    expect(button(empty.root, 'Back to saved results')).toBeUndefined();
    const saved = createDom();
    check.mount(saved.root, { answers: draft, canWrite: true, save: jest.fn() });
    button(saved.root, 'Edit answers').click();
    expect(button(saved.root, 'Back to saved results')).toBeDefined();
});
