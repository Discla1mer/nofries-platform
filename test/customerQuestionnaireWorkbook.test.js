'use strict';

const { archive } = require('../api/shared/ownRequirements/questionnaireWorkbook');
const { questions } = require('../api/shared/ownRequirements/questionnaire');
const { sampleWorkbook } = require('./fixtures/questionnaireWorkbook');

test('reads only requested package parts and decodes their UTF-8 contents', async () => {
    const packageFile = archive(sampleWorkbook());
    expect(packageFile.has('xl/sharedStrings.xml')).toBe(true);
    expect(await packageFile.read('xl/worksheets/sheet2.xml')).toContain('Kōwhai &amp; backups?');
    await expect(packageFile.read('xl/worksheets/unknown.xml')).rejects.toThrow();
});

test('out-of-budget files and missing Office markers are rejected', async () => {
    expect(() => archive(new ArrayBuffer(1024 * 1024 + 1))).toThrow();
    for (const name of ['[Content_Types].xml', '_rels/.rels']) {
        expect(() => archive(sampleWorkbook({ extra: { [name]: null } }))).toThrow();
    }
    const parts = archive(sampleWorkbook({ data: ' '.repeat(2 * 1024 * 1024) }));
    await expect(parts.read('xl/worksheets/sheet2.xml')).rejects.toThrow();
});

test('keep sheet and row together and refuse non-text questions or missing cells', () => {
    const rows = [{ number: 3, cells: ['2. Is MFA required?', null] }, { number: 5, cells: ['Backups?'] }];
    expect(questions(rows, 0, false, 'Site & scope')).toEqual([
        { source: 'Site & scope · Row 3', question: '2. Is MFA required?' },
        { source: 'Site & scope · Row 5', question: 'Backups?' }
    ]);
    expect(() => questions(rows, 1, false)).toThrow(/plain text.*row 3/);
    expect(() => questions(rows, 1, true)).toThrow(/Row 5 has no question/);
});
