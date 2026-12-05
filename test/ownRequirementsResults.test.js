'use strict';
const { groupRequirements, mountRequirementsResults } = require('../api/shared/ownRequirements/requirementsResults');

test('groups only explicitly met records as met, preserving order and literal text', () => {
    const rows = Object.freeze([
        Object.freeze({ name: 'Restore files?', status: 'In progress', score: 100 }),
        Object.freeze({ name: '<em>Use MFA?</em>', status: 'Met', owner: 'Finance lead', source: ' Insurer ' }),
        Object.freeze({ name: 'Prepare a list?', status: 'Automatically passed' }),
        Object.freeze({ name: 'Confirm sign-off?', status: 'Not started' }),
        Object.freeze({ name: 'Lock cupboards?', status: 'Met' })
    ]);
    expect(groupRequirements(rows)).toEqual({
        needsAttention: [
            { name: 'Restore files?', status: 'In progress', source: '', owner: '' },
            { name: 'Prepare a list?', status: 'Status not recorded', source: '', owner: '' },
            { name: 'Confirm sign-off?', status: 'Not started', source: '', owner: '' }
        ],
        met: [
            { name: '<em>Use MFA?</em>', status: 'Met', source: 'Insurer', owner: 'Finance lead' },
            { name: 'Lock cupboards?', status: 'Met', source: '', owner: '' }
        ]
    });
});
test('omits missing names but does not guess a status for a named requirement', () => {
    expect(groupRequirements([null, {}, { name: ' ' }, { name: 'Document our process?' }])).toEqual({
        needsAttention: [{ name: 'Document our process?', source: '', owner: '', status: 'Status not recorded' }], met: []
    });
});
test('disabled mount consumes neither host nor rows', () => {
    expect(() => mountRequirementsResults()()).not.toThrow();
    expect(() => mountRequirementsResults(null, null, { enabled: 'true' })()).not.toThrow();
});
