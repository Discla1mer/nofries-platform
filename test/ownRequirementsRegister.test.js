'use strict';
const { createRegister, statuses } = require('../api/shared/ownRequirements/requirementsRegister');
const item = { name: ' Check backups ', source: ' Insurer ', owner: ' Finance ', status: 'Not started' };
test('keeps order, user text and distinct entries even with matching names', () => {
    const register = createRegister();
    const first = register.save(item), second = register.save({ ...item, source: 'Contract' });
    register.save({ ...item, name: '<draft> & notes', owner: '', status: 'Met' }, first);
    expect(register.list()).toEqual([
        { id: first, name: '<draft> & notes', source: 'Insurer', owner: '', status: 'Met' },
        { id: second, name: 'Check backups', source: 'Contract', owner: 'Finance', status: 'Not started' }
    ]);
});
test.each([{ name: '  ' }, { source: ' ' }, { status: 'Approved' }])('rejects an invalid entry without changing the list (%j)', change => {
    const register = createRegister();
    expect(() => register.save({ ...item, ...change })).toThrow(RangeError);
    expect(register.list()).toHaveLength(0);
});
test('isolates each view, protects row values and forgets them on clear', () => {
    const a = createRegister(), b = createRegister();
    const key = a.save({ ...item, status: statuses[1] });
    expect(b.list()).toHaveLength(0);
    expect(() => { a.list()[0].owner = 'unexpected'; }).toThrow();
    a.clear();
    expect(() => a.save(item, key)).toThrow(/Unknown/);
    expect(a.list()).toHaveLength(0);
});

test('adds a confirmed import in order and leaves an existing register unchanged after rejection', () => {
    const register = createRegister();
    register.save(item);
    expect(() => register.addBatch(['Valid', ' '], 'Insurance renewal')).toThrow(RangeError);
    expect(register.list()).toHaveLength(1);
    const ids = register.addBatch([' First edited?\r\n  Check the next part too. ', '<em>Second</em>'], ' Insurer ');
    expect(ids).toEqual([2, 3]);
    expect(register.list().slice(1)).toEqual([
        { id: 2, name: 'First edited? Check the next part too.', source: 'Insurer', owner: '', status: 'Not started' },
        { id: 3, name: '<em>Second</em>', source: 'Insurer', owner: '', status: 'Not started' }
    ]);
});
