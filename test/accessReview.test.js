'use strict';

const { parse } = require('../api/shared/protectedAssets/accessReview');
const { command, auditEventId } = require('../api/shared/adminReports/accessReview');
const code = 'a'.repeat(24);
const header = 'organisation,account,access\r\n';
const row = 'org-' + code + ',A12,admin';

test('reads a bounded organisation-specific list and keeps user and admin access separate', () => {
    expect(parse('\uFEFF' + header + row + '\r\norg-' + code + ',B-22,user\r\n', code)).toEqual([
        { account: 'A12', access: 'admin' }, { account: 'B-22', access: 'user' }
    ]);
    expect(() => parse(header + row, 'b'.repeat(24))).toThrow();
});

test.each(['', row + ',extra', row.replace('admin', 'owner'), row.replace('A12', 'a@example.org'),
    row.replace('A12', 'A 12'), row + '\n' + row.replace('A12', 'a12'), row + '\norg-other,B,user',
    Array.from({ length: 501 }, (_, i) => row.replace('A12', 'A' + i)).join('\n')])('refuses invalid list %#', rows => {
    expect(() => parse(header + rows, code)).toThrow('invalid_csv');
});

test('only explicit sign-off with a digest can link a record and the audit ID binds its exact contents', () => {
    const input = { action: 'sign', operationId: '11111111-2222-3333-4444-555555555555', confirmed: true,
        reviewDigest: 'b'.repeat(64), recordSha256: 'c'.repeat(64) };
    expect(command(input)).toEqual(input);
    for (const change of [{ action: 'start' }, { confirmed: false }, { account: 'A12' }, { reviewerCode: 'abc' }]) {
        expect(() => command({ ...input, ...change })).toThrow();
    }
    const scope = { tenantId: 'T', organisationId: 'A' };
    const key = { operationId: input.operationId, subjectKey: 'actor', recordSha256: input.recordSha256 };
    expect(auditEventId(scope, key)).not.toBe(auditEventId({ ...scope, organisationId: 'B' }, key));
    expect(auditEventId(scope, key)).not.toBe(auditEventId(scope, { ...key, recordSha256: 'd'.repeat(64) }));
});

const { schedule, calendar } = require('../api/shared/protectedAssets/accessReview');
const uid = 'cc89d616-5888-4148-85c2-506e96f18d6b';
const signedAt = '2026-12-31T11:15:44.567Z';
test.each([
    ['2027-01-31', 'monthly', '2027-02-28', '2027-03-31'],
    ['2027-11-30', 'quarterly', '2028-02-29', '2028-05-30'],
    ['2028-02-29', 'yearly', '2029-02-28', '2030-02-28'],
    ['2026-09-27', 'monthly', '2026-10-27', '2026-11-27']
])('previews civil dates from %s %s', (first, cadence, second, third) => {
    expect(schedule(first, cadence).dates).toEqual([first, second, third]);
});

test('the optional calendar contains one generic all-day event with no invite or account details', () => {
    const file = calendar('2027-01-30', 'quarterly', uid, signedAt);
    expect(file.split('\r\n')).toEqual(['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//No Fries//Access Reviews//EN',
        'BEGIN:VEVENT', 'UID:' + uid, 'DTSTAMP:20261231T111544Z', 'DTSTART;VALUE=DATE:20270130',
        'RRULE:FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=30,-1;BYSETPOS=1', 'SUMMARY:Review Microsoft 365 access',
        'CLASS:PRIVATE', 'TRANSP:TRANSPARENT', 'END:VEVENT', 'END:VCALENDAR', '']);
    expect(calendar('2027-03-02', 'yearly', uid, signedAt)).toContain('RRULE:FREQ=MONTHLY;INTERVAL=12\r\n');
});

test.each([['2027-02-29', 'monthly'], ['2027-01-01', ''], ['9999-12-01', 'yearly'],
    ['2027-01-01', 'quarterly\r\nSUMMARY:extra']])('refuses invalid series %#', (first, cadence) => {
    expect(() => calendar(first, cadence, uid, signedAt)).toThrow();
});
