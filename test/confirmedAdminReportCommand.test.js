'use strict';

const { randomUUID } = require('node:crypto');
const { command, importReport } = require('../api/shared/adminReports/confirmedImport');

test('the digest is independent of CSV row order and the writer requires its own immutable validated rows', async () => {
    const row = { source: 'admin_csv', check: 'mfa_registered', covered: 1, total: 2, observedAt: '2026-09-01T00:00:00.000Z' };
    const rows = [row, { ...row, check: 'devices_managed' }];
    const input = { action: 'review', operationId: randomUUID(), rows };
    const result = command(input);
    expect(command({ ...input, rows: [...rows].reverse() }).reportDigest).toBe(result.reportDigest);
    row.covered++;
    expect(command(input).reportDigest).not.toBe(result.reportDigest);
    expect(result.rows.find(item => item.check === row.check).covered).toBe(1);
    expect(() => { result.rows[0].total = 17; }).toThrow();
    await expect(importReport(null, null, { ...result, rows })).rejects.toMatchObject({ code: 'evidence_input_invalid' });
});
