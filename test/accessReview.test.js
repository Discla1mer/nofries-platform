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
