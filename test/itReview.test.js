'use strict';
const {findings} = require('../api/shared/tools/itReviewContent');
const {mount} = require('../api/shared/protectedAssets/itReview');
const example = require('./fixtures/itReview/example.json');
const {createDom} = require('./fixtures/dashboardDom');

test('only unused seats get an estimate, independent of overlap or support spend', () => {
    const result = findings(example);
    expect(result.map(item => item.id)).toEqual(['seats:l1', 'overlap:Storage', 'windows:d1', 'restore']);
    expect(result.map(item => item.monthlyNZD)).toEqual([37.5, null, null, null]);
    expect(example.licence[0]).toEqual({id: 'l1', name: 'Studio workspace', paid: 12, used: 9, perSeat: 12.5, job: 'Storage'});
});
test.each([null, '', undefined, '12', -1, 1.005, Infinity])('unknown or invalid unit price %s stays unknown', perSeat => {
    expect(findings({licence: [{id: 'one', paid: 3, used: 0, perSeat}]})[0].monthlyNZD).toBeNull();
});
test('counts, zeroes and cents are distinct', () => {
    const seats = (paid, used, perSeat) => findings({licence: [{id: 'one', paid, used, perSeat}]});
    expect(seats(3, null, 10)).toEqual([]);
    expect(seats(3.5, 2, 10)).toEqual([]);
    expect(seats(0, 2, 10)[0]).toMatchObject({kind: 'risk', monthlyNZD: null});
    expect(seats(3, 0, 0.29)[0].monthlyNZD).toBe(0.87);
    expect(seats(3, 0, 0)[0].monthlyNZD).toBe(0);
    expect(seats(3, 3, 10)).toEqual([]);
    expect(findings()).toEqual([]);
});
test('device age and warranty share a follow-up, and unknown restore history stays unknown', () => {
    const row = {id: 'a', age: 'Over 5 years', warranty: 'Expired'};
    expect(findings({device_group: [row], support: {method: 'No arrangement'}}).map(x => x.id)).toEqual(['device:a', 'support']);
    expect(findings({device_group: [{...row, count: 0}]})).toEqual([]);
});

// CI uses the repo DOM fixture. The same interactions run with jsdom in the browser check environment.
function setup(options) {
    let root;
    if (process.env.IT_REVIEW_JSDOM === '1') {
        const {JSDOM} = require('jsdom');
        root = new JSDOM('<main></main>').window.document.querySelector('main');
    } else root = createDom().root;
    const host = {inputs: structuredClone(example), canWrite: true, save: jest.fn(), requestHelp: jest.fn(), ...options};
    mount(root, host);
    const getButton = text => Array.from(root.querySelectorAll('button')).find(el => el.textContent === text);
    const field = (name, tag = 'input') => Array.from(root.querySelectorAll(tag)).find(el => el.name === name);
    return {root, host, getButton, field};
}
function fire(el, type) {
    const win = el.ownerDocument.defaultView;
    if (win.Event) el.dispatchEvent(new win.Event(type, {bubbles: true, cancelable: true}));
    else for (const fn of el.events[type] || []) fn({preventDefault() {}});
}
test('renders user text literally and help runs only on request', () => {
    const inputs = structuredClone(example);
    inputs.licence[0].name = '<img src=x>';
    const {root, host, getButton} = setup({inputs});
    expect(root.textContent).toContain('<img src=x>');
    expect(root.querySelector('img')).toBeNull();
    expect(root.textContent).toContain('NZ$37.50');
    expect(host.requestHelp).not.toHaveBeenCalled();
    getButton('Have No Fries manage this').click();
    expect(host.requestHelp.mock.calls).toEqual([['managed_it_core']]);
    expect(host.save).not.toHaveBeenCalled();
});
test('shows each entered seat calculation and verification step before the dashboard help button', () => {
    const inputs = {licence: [
        {id: 'a', paid: 8, used: 5, perSeat: 20}, {id: 'b', paid: 4, used: 2, perSeat: 0.29},
        {id: 'c', paid: 2, used: 1, perSeat: null}
    ]};
    const {root, host} = setup({inputs, layout: 'findings-first'});
    const [first, second, unknown] = Array.from(root.querySelectorAll('article'));
    expect(first.textContent).toContain('NZ$60.00');
    expect(first.textContent).toContain('(8 paid − 5 in use) × NZ$20.00 per seat per month');
    expect(second.textContent).toContain('NZ$0.58');
    expect(second.textContent).toContain('(4 paid − 2 in use) × NZ$0.29 per seat per month');
    expect(unknown.textContent).toContain('Monthly saving unknown.');
    expect(unknown.textContent).not.toContain('NZ$');
    const verification = 'Check your renewal terms and which seats you can remove.';
    expect(first.textContent).toContain(verification);
    expect(root.textContent.indexOf('Have No Fries manage this')).toBeGreaterThan(root.textContent.indexOf(verification));
    expect(host.requestHelp).not.toHaveBeenCalled();
});

test('keeps follow-ups keyed to the module finding and preserves other entries', async () => {
    const {root, field, host} = setup();
    field('owner').value = 'Workshop lead';
    fire(field('owner'), 'input');
    fire(root.querySelector('form'), 'submit');
    await Promise.resolve();
    expect(host.inputs.actions['seats:l1'].owner).toBe('Office team');
    expect(host.save.mock.calls[0][0]).toEqual({...example, actions: {'seats:l1': {
        owner: 'Workshop lead', status: 'Open', dueDate: '2027-01-15'
    }}});
});
test('edits seats, preserves a failed save for retry, and recalculates the finding', async () => {
    const {root, host, getButton, field} = setup({save: jest.fn().mockRejectedValueOnce(Error())});
    getButton('Review entries').click();
    field('used').value = '11';
    fire(field('used'), 'input');
    const form = root.querySelector('form');
    fire(form, 'submit');
    fire(form, 'submit');
    await Promise.resolve();
    expect(root.textContent).toMatch(/try again/);
    fire(form, 'submit');
    await Promise.resolve();
    expect(root.textContent).toContain('NZ$12.50');
    expect(host.save).toHaveBeenCalledTimes(2);
});
test('can start a blank review and assign a stable id to a new licence', async () => {
    const {root, host, getButton, field} = setup({inputs: {}});
    getButton('Add licence').click();
    field('paid').value = '3';
    fire(field('paid'), 'input');
    fire(root.querySelector('form'), 'submit');
    await Promise.resolve();
    expect(host.save.mock.calls[0][0].licence).toEqual([{id: expect.any(String), paid: 3}]);
    expect(root.textContent).toContain('No findings');
});
test('viewers can inspect entries, but cannot change data or raise a request', () => {
    const {root, host, getButton} = setup({canWrite: false});
    expect(getButton('Have No Fries manage this')).toBeUndefined();
    expect(getButton('Save follow-up actions')).toBeUndefined();
    getButton('View entries').click();
    expect(Array.from(root.querySelector('form').querySelectorAll('input')).every(x => x.disabled)).toBe(true);
    fire(root.querySelector('form'), 'submit');
    expect(host.save).not.toHaveBeenCalled();
    getButton('See findings').click();
    expect(root.textContent).toContain('NZ$37.50');
});


test('the public Brightwater sample shows the seat calculation before managed IT help', () => {
    const dom = createDom();
    const demo = require('../demo/try/try-demo');
    const win = { document: dom.document, NoFriesItReview: { mount },
        NoFriesNcscAssessmentClient: { createClient: () => ({}) } };
    demo.mountOptions(win, {}).mountItOptimisation(dom.root, {});
    expect(dom.root.textContent).toMatch(/14 paid − 10 in use[\s\S]*NZ\$26\.40[\s\S]*renewal terms[\s\S]*Have No Fries manage this/);
});
test('parts show as a row of buttons with one part open at a time (no arrow drop-downs, Joel 10 Dec 2026)', () => {
    const {root, getButton} = setup({inputs: {}});
    const parts = Array.from(root.querySelectorAll('details')).filter(el => el.classList.contains('panel-tab-body'));
    expect(parts.map(part => part.querySelector('summary').textContent)).toEqual(['Devices (0)', 'Licences (0)', 'Other subscriptions (0)', 'Support and backups']);
    expect(parts.map(part => Boolean(part.open))).toEqual([true, false, false, false]);
    expect(getButton('Devices (0)').getAttribute('aria-pressed')).toBe('true');
    getButton('Licences (0)').click();
    expect(parts.map(part => Boolean(part.open))).toEqual([false, true, false, false]);
    expect(getButton('Licences (0)').getAttribute('aria-pressed')).toBe('true');
    getButton('Add licence').click();
    expect(getButton('Licences (1)').getAttribute('aria-pressed')).toBe('true');
});
