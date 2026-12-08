'use strict';
const { parse, sample } = require('../api/shared/protectedAssets/adminReportPreview');

const now = Date.parse('2026-12-08T00:00:00.000Z');
const [header, mfa, devices] = sample(now).trimEnd().split('\n');

test('sample and admin summaries contain only named counts, provenance and observation times', () => {
    expect(parse('\uFEFF' + sample(now).replaceAll('\n', '\r\n'), now)).toEqual([
        { key: 'mfa_registered', source: 'Fictional sample CSV', covered: 18, total: 20, time: now },
        { key: 'devices_managed', source: 'Fictional sample CSV', covered: 12, total: 15, time: now }
    ]);
    expect(parse([header, mfa.replace('sample', 'admin_csv')].join('\n'), now)[0].source).toBe('Admin CSV');
});

test.each([
    [header], [header + ',notes', mfa], [header, mfa + ',unexpected'], [header, mfa, mfa],
    [header, mfa, devices, devices], [header, mfa.replace('sample', 'other')],
    [header, mfa, devices.replace('sample', 'admin_csv')], [header, mfa.replace('18', '=1+1')],
    [header, mfa.replace('18', '21')], [header, mfa.replace('18', '-1')], [header, mfa.replace('18', '1.5')],
    [header, mfa.replace('20,', '999999999,')], [header, mfa.replace('mfa_registered', 'constructor')],
    [header, mfa.replace('12-08', '02-30')], [header, mfa.replace('12-08', '12-09')],
    [header, mfa.replace('00.000Z', '00')], [header, 'x'.repeat(2048)]
].map(lines => [lines.join('\n')]))('rejects unsupported report %s', value => {
    expect(() => parse(value, now)).toThrow('Use the sample column order');
});
