'use strict';
// "Your requirements" page component (#1056) against the minimal test DOM.
const register = require('../api/shared/protectedAssets/ownRequirementsRegister');
const { createDom } = require('./fixtures/dashboardDom');

const all = (root, tag) => Array.from(root.querySelectorAll(tag));
const button = (root, text) => all(root, 'button').find(el => el.textContent === text);
const flush = () => new Promise(resolve => setImmediate(resolve));
const row = (n, values = {}) => ({ requirementId: `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`, displayOrder: n,
    name: 'Requirement ' + n, source: 'Accenture contract', owner: '', status: 'not_started', ...values });
function mounted(options) {
    const { root } = createDom();
    root.isConnected = true;
    register.mount(root, options);
    return root;
}

test('lists requirements in order with status counts and literal text', () => {
    const root = mounted({ requirements: [row(1, { name: '<b>R01 MFA</b>', status: 'met', owner: 'DC' }), row(2)] });
    expect(all(root, 'h3').map(h => h.textContent)).toEqual(['<b>R01 MFA</b>', 'Requirement 2']);
    expect(root.textContent).toContain('2 requirements. Not started: 1, In progress: 0, Met: 1.');
    expect(root.textContent).toContain('Unassigned');
    // Read-only people see no editing controls.
    expect(button(root, 'Add requirements')).toBeUndefined();
    expect(button(root, 'Edit')).toBeUndefined();
});

test('a pasted list is checked before one confirmed import saves it', async () => {
    const importRequirements = jest.fn(async draft => ({ status: 'saved',
        requirements: draft.names.map((name, index) => row(index + 1, { name, source: draft.source, owner: draft.owner })) }));
    const root = mounted({ requirements: [], canWrite: true, importRequirements, update: jest.fn() });
    button(root, 'Add requirements').click();
    const [text] = all(root, 'textarea');
    const [source, owner] = all(root, 'input');
    text.value = '1. R01 Multi-factor authentication\n2. R02 Penetration test';
    button(root, 'Check the list').click();
    expect(root.textContent).toContain('Say where these requirements come from.');
    source.value = 'Accenture contract'; owner.value = 'DC';
    button(root, 'Check the list').click();
    expect(all(root, 'li').map(li => li.textContent)).toEqual(['R01 Multi-factor authentication', 'R02 Penetration test']);
    expect(importRequirements).not.toHaveBeenCalled();
    button(root, 'Save 2 requirements').click();
    await flush();
    expect(importRequirements).toHaveBeenCalledWith({ names: ['R01 Multi-factor authentication', 'R02 Penetration test'],
        source: 'Accenture contract', owner: 'DC' });
    expect(root.textContent).toContain('2 requirements saved.');
    expect(all(root, 'h3')).toHaveLength(2);
});

test('an edit sends what the person saw and what they changed; a conflict shows the latest list', async () => {
    const latest = [row(1, { status: 'in_progress', owner: 'Eric' })];
    const update = jest.fn(async () => ({ status: 'conflict', requirements: latest }));
    const root = mounted({ requirements: [row(1)], canWrite: true, importRequirements: jest.fn(), update });
    button(root, 'Edit').click();
    const status = all(root, 'select')[0];
    status.value = 'met';
    button(root, 'Save').click();
    await flush();
    expect(update).toHaveBeenCalledWith(row(1).requirementId,
        { name: 'Requirement 1', source: 'Accenture contract', owner: '', status: 'not_started' },
        { name: 'Requirement 1', source: 'Accenture contract', owner: '', status: 'met' });
    expect(root.textContent).toContain('Someone else changed this list just now');
    expect(root.textContent).toContain('Eric');
});

test('a failed save keeps the form open and says nothing was saved', async () => {
    const update = jest.fn(async () => { throw new Error('offline'); });
    const root = mounted({ requirements: [row(1)], canWrite: true, importRequirements: jest.fn(), update });
    button(root, 'Edit').click();
    button(root, 'Save').click();
    await flush();
    expect(root.textContent).toContain('The change was not saved.');
    expect(button(root, 'Save').disabled).toBe(false);
});

test('a requirement over 2,000 characters is named before anything can be saved', () => {
    const importRequirements = jest.fn();
    const root = mounted({ requirements: [], canWrite: true, importRequirements, update: jest.fn() });
    button(root, 'Add requirements').click();
    all(root, 'textarea')[0].value = 'R01 Short\n' + 'x'.repeat(2001);
    all(root, 'input')[0].value = 'Contract';
    button(root, 'Check the list').click();
    expect(root.textContent).toContain('Requirement 2 is over 2,000 characters.');
    expect(button(root, 'Save 2 requirements')).toBeUndefined();
});

// #1392: the printable independent review, prepared from the list on screen.
function printable(options) {
    const { document, window, root } = createDom();
    root.isConnected = true;
    document.body = document.createElement('body');
    const page = document.createElement('main');
    document.body.append(page, root);
    // The minimal DOM has no cloneNode; a shallow stand-in is enough to follow the print copy.
    Object.getPrototypeOf(root).cloneNode = function () {
        const copy = document.createElement(this.tagName.toLowerCase());
        copy.className = this.className;
        copy.append(...this.children);
        return copy;
    };
    const printed = [];
    window.print = jest.fn(() => printed.push({
        sheet: document.body.children.find(el => el.classList.contains('picture-print-only')),
        hidden: document.body.children.filter(el => el.classList.contains('picture-print-hide'))
    }));
    register.mount(root, { organisationName: 'Inkstone', ...options });
    return { document, window, root, page, printed };
}

test('no review report is offered without rows or a print function', () => {
    expect(button(mounted({ requirements: [row(1)] }), 'Prepare a review report')).toBeUndefined();
    expect(button(printable({ requirements: [] }).root, 'Prepare a review report')).toBeUndefined();
});

test('a review report needs who it is for, who reviewed and when, and saves nothing', () => {
    const importRequirements = jest.fn(), update = jest.fn();
    const { root } = printable({ requirements: [row(2, { status: 'met', owner: 'DC' }), row(1, { name: '<i>R01</i>' })],
        canWrite: true, importRequirements, update });
    button(root, 'Prepare a review report').click();
    const [preparedFor, reviewer, , reviewedOn] = all(root, 'input');
    expect(reviewedOn.type).toBe('date');
    expect(reviewedOn.value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(all(root, 'textarea')[0].value).toBe('The 2 requirements recorded in No Fries for Inkstone.');
    button(root, 'Show the report').click();
    expect(root.textContent).toContain('Say who the report is for, who reviewed it and when.');
    preparedFor.value = 'Accenture'; reviewer.value = 'Joel Harvey';
    button(root, 'Show the report').click();
    const paper = all(root, 'article')[0];
    expect(paper.className).toContain('customer-review-report');
    expect(paper.textContent).toContain('Independent review of security requirements');
    expect(paper.textContent).toContain('Inkstone');
    expect(paper.textContent).toContain('Accenture');
    // Rows keep the order shown on the page; Met without evidence prints as self-reported; text stays literal.
    expect(all(paper, 'strong').map(el => el.textContent)).toEqual(['Requirement 2', 'Met (self-reported)', '<i>R01</i>', 'Not started']);
    expect(importRequirements).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    button(root, 'Change the details').click();
    expect(all(root, 'input')[0].value).toBe('Accenture');
    button(root, 'Show the report').click();
    button(root, 'Back to the list').click();
    expect(all(root, 'h3')).toHaveLength(2);
});

test('printing shows only a copy of the report, then restores the page', () => {
    const { document, window, root, page, printed } = printable({ requirements: [row(1)] });
    button(root, 'Prepare a review report').click();
    const [preparedFor, reviewer] = all(root, 'input');
    preparedFor.value = 'Accenture'; reviewer.value = 'Joel Harvey';
    button(root, 'Show the report').click();
    button(root, 'Print review report').click();
    expect(window.print).toHaveBeenCalledTimes(1);
    expect(printed[0].sheet.className).toContain('customer-review-report');
    expect(printed[0].hidden).toEqual([page, root]);
    expect(document.body.children).toEqual([page, root]);
    expect(page.classList.contains('picture-print-hide')).toBe(false);
    expect(root.classList.contains('picture-print-hide')).toBe(false);
});

describe('custom framework from chosen requirements', () => {
    const requirements = [
        row(1, { name: 'Access', owner: 'Kay', source: 'Customer v1', status: 'met' }),
        row(2, { name: 'Leavers', source: 'Customer v1', status: 'in_progress' }),
        row(3, { name: 'Access', source: 'Customer v10', owner: 'Lee' }),
        row(4, { name: 'Unrelated', source: 'Another agreement' })
    ];
    const choose = root => button(root, 'Build a custom framework').click();
    const review = root => button(root, 'Review selection').click();
    function toggle(el, checked = true) {
        el.checked = checked;
        for (const change of el.events.change) change({ currentTarget: el });
    }
    const boxes = root => all(root, 'input').filter(el => el.type === 'checkbox');
    function name(root) {
        const [title, edition] = all(root, 'input');
        title.value = 'Service <b>review</b>';
        edition.value = '2026.4';
    }
    test('needs an explicit name, edition and selection and never preselects a status', () => {
        expect(button(mounted({}), 'Build a custom framework')).toBeUndefined();
        const root = mounted({ requirements });
        choose(root);
        expect(boxes(root).every(box => !box.checked)).toBe(true);
        review(root);
        expect(root.textContent).toContain('Enter a framework name.');
        all(root, 'input')[0].value = 'Policy';
        review(root);
        expect(root.textContent).toContain('Enter an edition or date.');
        name(root);
        review(root);
        expect(root.textContent).toContain('Choose at least one requirement.');
        expect(all(root, 'article')).toHaveLength(0);
    });
    test('selects by exact source and row, keeps statuses and prints only the confirmed set', () => {
        const update = jest.fn(), importRequirements = jest.fn();
        const { root, printed } = printable({ requirements, update, importRequirements, canWrite: true });
        choose(root);
        name(root);
        const [group, access, leavers, other] = boxes(root);
        toggle(group);
        expect(access.checked && leavers.checked).toBe(true);
        expect(other.checked).toBe(false);
        toggle(leavers, false);
        expect(group.indeterminate).toBe(true);
        toggle(other);
        review(root);
        const paper = all(root, 'article')[0];
        expect(paper.textContent).toContain('Service <b>review</b>');
        expect(all(paper, 'b')).toHaveLength(0);
        expect(paper.textContent).toContain('Edition · 2026.4');
        expect(paper.textContent).toContain('Inkstone');
        expect(paper.textContent).toContain('Not started 1 · In progress 0 · Met 1');
        expect(paper.textContent).toContain('Met (self-reported)');
        expect(all(paper, 'li').map(el => el.textContent)).toEqual([
            'Access Customer v10 · Lee · Not started', 'Access Customer v1 · Kay · Met']);
        button(root, 'Print framework').click();
        expect(printed[0].sheet.textContent).toEqual(paper.textContent);
        expect(printed[0].sheet.textContent).not.toMatch(/Unrelated|Leavers/);
        button(root, 'Change selection').click();
        expect(all(root, 'input')[0].value).toBe('Service <b>review</b>');
        expect(boxes(root).map(el => el.checked)).toEqual([false, true, false, true, false]);
        toggle(boxes(root)[0], false);
        review(root);
        expect(all(root, 'li')).toHaveLength(1);
        button(root, 'Back to the list').click();
        expect(all(root, 'h3')).toHaveLength(4);
        expect(importRequirements).not.toHaveBeenCalled();
        expect(update).not.toHaveBeenCalled();
        choose(root);
        expect(boxes(root).every(box => !box.checked)).toBe(true);
    });
    test('missing status remains unknown and the selection is never shared between mounts', () => {
        const root = mounted({ requirements: [row(1, { status: undefined })] });
        choose(root); name(root); toggle(boxes(root)[0]); review(root);
        expect(root.textContent).toContain('Unknown 1');
        expect(root.textContent).toContain('Needs attention (1)');
        expect(button(root, 'Print framework')).toBeUndefined();
        expect(button(root, 'Edit')).toBeUndefined();
        register.mount(root, { requirements: [row(5)] });
        choose(root);
        expect(root.textContent).not.toContain('Requirement 1');
        expect(boxes(root)[0].checked).toBe(false);
        expect(all(root, 'input')[0].value).toBe('');
    });
});
