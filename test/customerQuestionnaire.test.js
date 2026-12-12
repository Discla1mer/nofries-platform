'use strict';

const { readCsv, questions, reviewedCsv } = require('../api/shared/ownRequirements/questionnaire');
const register = require('../api/shared/protectedAssets/ownRequirementsRegister');
const { createDom } = require('./fixtures/dashboardDom');
const tick = () => new Promise(resolve => setImmediate(resolve));

test('choose one column, keeping exact wording, repeats, clause numbers and original rows', () => {
    const question = '1. Do you test "restores", too?\r\n Include exceptions. ';
    const record = '"Kōwhai","' + question.replaceAll('"', '""') + '",Private note';
    const rows = readCsv('Client,Question,Notes\r\n' + record + '\r\n\r\n' + record + '\r\n');
    expect(questions(rows, 1, true)).toEqual([{ source: 'Row 2', question }, { source: 'Row 4', question }]);
    expect(questions(readCsv('No heading?'), 0, false)[0].question).toBe('No heading?');
});

test.each(['', '  \n', 'bad\u0000file', '"open', '"closed"x', 'a"b', 'Question\nHas a comma, and no quotes',
    ','.repeat(64), 'Q\n'.repeat(202)])('invalid CSV fails as a whole (%#)', value => {
    expect(() => readCsv(value)).toThrow(RangeError);
});

test('preview rejects empty, incomplete or oversized selections instead of dropping or shortening rows', () => {
    expect(() => questions(readCsv('Question'), 0, true)).toThrow(/200 questions/);
    expect(() => questions(readCsv('Ref,Question\n1,First?\n2,'), 1, true)).toThrow(/Row 3/);
    expect(() => questions(readCsv('A'.repeat(2001)), 0, false)).toThrow(/2,000/);
    expect(() => questions(readCsv('A\n'.repeat(201)), 0, false)).toThrow(/200 questions/);
    expect(() => questions(readCsv(('A'.repeat(2000) + '\n').repeat(21)), 0, false)).toThrow(/40,000/);
    expect(questions(readCsv('Question\n' + 'A\n'.repeat(200)), 0, true)).toHaveLength(200);
});

test('download requires a non-empty review of every answer and keeps spreadsheet cells literal', () => {
    const row = { source: '=A1', question: '\t@question', answer: ' +1, "two"\nthree', reviewed: true };
    expect(reviewedCsv([row])).toBe('"Source","Question","Answer","Status"\r\n"\'=A1","\'\t@question","\' +1, ""two""\nthree","Reviewed"');
    for (const rows of [[], [row, { ...row, reviewed: false }], [{ ...row, answer: ' ' }]]) {
        expect(() => reviewedCsv(rows)).toThrow(/review_required/);
    }
});

function open({ canWrite = true, gate = content => content(), sources, savedSources } = {}) {
    const { root, window } = createDom();
    const requirements = [{ requirementId: 'first', name: 'Record <b>restores</b>?', source: 'Insurer', status: 'met' },
        { requirementId: 'second', name: 'Unrelated terms', source: 'Customer', status: 'not_started' }];
    const check = jest.fn(async () => ({ canWrite, requirements }));
    const isCurrent = jest.fn(() => true);
    const write = jest.fn();
    window.URL = { createObjectURL: jest.fn(() => 'blob:local'), revokeObjectURL: jest.fn() };
    window.setTimeout = callback => callback();
    window.Blob = Blob;
    window.confirm = () => true;
    const view = register.mount(root, { canWrite, requirements, importRequirements: write, update: write,
        questionnairePort: { gate, check, isCurrent, sources, savedSources } });
    const button = label => root.querySelectorAll('button').find(el => el.textContent === label);
    const answer = value => {
        const area = root.querySelector('textarea');
        area.value = value;
        for (const fn of area.events.input) fn();
    };
    button('Answer a questionnaire')?.click();
    return { root, view, button, answer, check, isCurrent, write, requirements, url: window.URL };
}

test('the register offers the entry only to editors, even when the host provides a port', () => {
    const { root, button } = open({ canWrite: false });
    expect(button('Answer a questionnaire')).toBeUndefined();
    expect(root.querySelector('textarea')).toBeNull();
});

test('a Met requirement still starts blank and needs review after every edit', async () => {
    const { root, button, answer, url, write, check } = open();
    button('Insurer (1)').click();
    expect(root.textContent).toContain('Record <b>restores</b>?');
    expect(root.querySelector('b')).toBeNull();
    expect(root.textContent).not.toContain('Unrelated terms');
    expect(root.querySelector('textarea').value).toBe('');
    button('Mark as reviewed').click();
    expect(root.textContent).toContain('Write an answer');
    answer('Partly.');
    button('Mark as reviewed').click();
    const previous = button('Download reviewed CSV');
    button('Edit answer 1').click();
    answer('No. Testing is booked.');
    expect(root.textContent).toContain('Draft');
    button('All answers').click();
    previous.click();
    expect(check).not.toHaveBeenCalled();
    expect(button('Download reviewed CSV')).toBeUndefined();
    button('Review next draft').click();
    button('Mark as reviewed').click();
    button('Download reviewed CSV').click();
    await tick();
    expect(check.mock.calls).toEqual([[]]);
    expect(write).not.toHaveBeenCalled();
    expect(url.revokeObjectURL).toHaveBeenCalledWith('blob:local');
    expect(await url.createObjectURL.mock.calls[0][0].text()).toContain('"No. Testing is booked.","Reviewed"');
});

test.each(['lost access', 'changed question', 'switch', 'leave', 'edit', 'offline'])('no download after %s', async scenario => {
    const { view, button, answer, check, isCurrent, requirements, url } = open();
    button('Insurer (1)').click();
    answer('Yes.');
    button('Mark as reviewed').click();
    if (scenario === 'lost access') check.mockResolvedValue({ canWrite: false, requirements });
    if (scenario === 'changed question') requirements[0].name = 'New wording';
    if (scenario === 'offline') check.mockRejectedValue(new Error('offline'));
    button('Download reviewed CSV').click();
    if (scenario === 'switch') isCurrent.mockReturnValue(false);
    if (scenario === 'leave') view.destroy();
    if (scenario === 'edit') button('Edit answer 1').click();
    await tick();
    expect(url.createObjectURL).not.toHaveBeenCalled();
});

test('a pending details gate never receives questions or answers and withholds download', () => {
    const gate = jest.fn(() => createDom().root);
    const { button, answer } = open({ gate });
    button('Insurer (1)').click();
    answer('Not sure.');
    expect(gate).not.toHaveBeenCalled();
    button('Mark as reviewed').click();
    expect(gate.mock.calls).toEqual([[expect.any(Function)]]);
    expect(button('Download reviewed CSV')).toBeUndefined();
});

function selectFile(root, file) {
    const input = root.querySelector('input');
    expect(input.type).toBe('file');
    input.files = [file];
    return [...input.events.change][0]();
}

test('file changes are local, use the chosen column and keep the header choice explicit', async () => {
    const { root, button, write, check } = open();
    const data = '\uFEFFRef,Question,Notes\r\n7,1. How often?,Private\r\n8,2. Why?,Other';
    await selectFile(root, new File([data], 'insurer.CSV'));
    expect(root.querySelector('input').checked).toBe(true);
    button('Column 2 · Question').click();
    expect(root.textContent).toContain('1. How often?');
    expect(root.textContent).not.toMatch(/Private|insurer.CSV/);
    button('Next').click();
    expect(root.textContent).toContain('2. Why?');
    expect(write).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
});

test('rejects oversized and non-UTF-8 files, then ignores a read after cancellation', async () => {
    const { root, button } = open();
    const arrayBuffer = jest.fn();
    await selectFile(root, { name: 'large.csv', size: 1024 * 1024 + 1, arrayBuffer });
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(root.textContent).toContain('up to 1 MB');
    await selectFile(root, new File([Uint8Array.of(255)], 'invalid.csv'));
    expect(root.textContent).toContain('UTF-8');
    const pending = selectFile(root, new File(['Question\nSecret?'], 'cancel.csv'));
    button('Cancel').click();
    await pending;
    expect(button('Answer a questionnaire')).toBeDefined();
    expect(root.textContent).not.toMatch(/Secret|Choose the question column/);
});

const match = { source: 'NCSC self-assessment · 17 May 2026', label: 'NCSC self-assessment',
    prompt: 'How do you test your restores?', scope: 'Internal scope', question: 'Record <b>restores</b>?',
    answer: 'Partly.', followUp: 'Check the last test.', notes: [], revision: 'private', attribution: 'Original credit' };

test('suggestions are requested without file data, require adoption and remain drafts until reviewed', async () => {
    const sources = jest.fn(async () => [match]);
    const { button, root, answer, url, write } = open({ sources });
    button('Insurer (1)').click();
    expect(sources).not.toHaveBeenCalled();
    button('Find a draft from my check').click();
    await tick();
    expect(root.querySelector('textarea').value).toBe('');
    expect(root.textContent).toContain(match.scope);
    button('Use this draft').click();
    expect(root.querySelector('textarea').value).toBe('Partly.');
    expect(root.textContent).toContain('Draft');
    answer('Testing is in progress.');
    button('All answers').click();
    expect(button('Download reviewed CSV')).toBeUndefined();
    expect(root.textContent).toContain('Partly.');
    button('Review next draft').click();
    button('Mark as reviewed').click();
    button('Download reviewed CSV').click();
    await tick();
    expect(sources.mock.calls).toEqual([[], []]);
    expect(write).not.toHaveBeenCalled();
    const csv = await url.createObjectURL.mock.calls[0][0].text();
    for (const text of [match.prompt, match.answer, match.followUp, match.attribution, 'Testing is in progress.']) expect(csv).toContain(text);
    expect(csv).not.toMatch(/Internal scope|private/);
});

test('a changed source reopens only the affected draft and blocks review until it is cleared', async () => {
    const sources = jest.fn().mockResolvedValueOnce([match]).mockResolvedValueOnce([{ ...match, revision: 'new' }]);
    const { button, root, url } = open({ sources });
    button('Insurer (1)').click();
    button('Find a draft from my check').click();
    await tick();
    button('Use this draft').click();
    button('Mark as reviewed').click();
    button('Download reviewed CSV').click();
    await tick();
    expect(url.createObjectURL).not.toHaveBeenCalled();
    expect(button('Download reviewed CSV')).toBeUndefined();
    button('Review next draft').click();
    expect(button('Mark as reviewed')).toBeUndefined();
    expect(root.querySelector('textarea').readOnly).toBe(true);
    button('Start this answer again').click();
    expect(root.querySelector('textarea').value).toBe('');
    expect(root.textContent).not.toContain(match.prompt);
});

test.each(['edit', 'leave', 'switch'])('late suggestions cannot overwrite a draft or follow the reviewer after %s', async change => {
    let resolve;
    const sources = () => new Promise(done => { resolve = done; });
    const { button, root, answer, isCurrent, view } = open({ sources });
    button('Insurer (1)').click();
    button('Find a draft from my check').click();
    if (change === 'edit') answer('I have started.');
    if (change === 'leave') view.destroy();
    if (change === 'switch') isCurrent.mockReturnValue(false);
    resolve([match]);
    await tick();
    expect(root.textContent).not.toContain(match.prompt);
    if (change === 'edit') expect(root.querySelector('textarea').value).toBe('I have started.');
});

test('saved wording needs explicit confirmation, fresh review and an unchanged library at download', async () => {
    const saved = { ...match, saved: true, history: ['Saved draft reviewed 6 May 2026'] };
    const savedSources = jest.fn().mockResolvedValueOnce([saved]).mockResolvedValueOnce([{ ...saved, revision: 'changed' }]);
    const { root, button, answer, url, write } = open({ sources: jest.fn(), savedSources });
    button('Insurer (1)').click();
    expect(savedSources).not.toHaveBeenCalled();
    button('Find a saved draft').click();
    await tick();
    expect(root.textContent).toContain(saved.history[0]);
    const use = button('Use saved wording');
    expect(use.disabled).toBe(true);
    use.click();
    expect(root.querySelector('textarea').value).toBe('');
    const confirm = root.querySelector('input');
    confirm.checked = true;
    for (const fn of confirm.events.change) fn();
    expect(use.disabled).toBe(false);
    use.click();
    expect(root.querySelector('textarea').value).toBe(match.answer);
    expect(root.textContent).toContain('Draft');
    answer('New wording');
    button('Mark as reviewed').click();
    button('Download reviewed CSV').click();
    await tick();
    expect(savedSources.mock.calls).toEqual([[], []]);
    expect(root.textContent).toContain('A saved draft or its source has changed');
    expect(button('Download reviewed CSV')).toBeUndefined();
    expect(url.createObjectURL).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
});

test('unavailable library leaves ordinary check drafts and download independent', async () => {
    const savedSources = jest.fn().mockRejectedValue(new Error('unavailable'));
    const { root, button, url } = open({ sources: async () => [match], savedSources });
    button('Insurer (1)').click();
    button('Find a saved draft').click();
    await tick();
    expect(root.textContent).toContain('Saved drafts are unavailable');
    button('Find a draft from my check').click();
    await tick();
    button('Use this draft').click();
    button('Mark as reviewed').click();
    button('Download reviewed CSV').click();
    await tick();
    expect(savedSources).toHaveBeenCalledTimes(1);
    expect(url.createObjectURL).toHaveBeenCalledTimes(1);
});
