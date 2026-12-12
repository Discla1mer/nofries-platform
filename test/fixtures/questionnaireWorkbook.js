'use strict';

const Zip = require('adm-zip');

// Synthetic fragments for the local reader. Excel is not needed to run the tests.
function sampleWorkbook({ heading = 'Question', data = '', extra = {}, hidden = false } = {}) {
    const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const zip = new Zip();
    const parts = {
        '[Content_Types].xml': '<Types/>',
        '_rels/.rels': '<Relationships/>',
        'xl/workbook.xml': `<workbook xmlns="${main}" xmlns:r="${rel}"><sheets>
            <sheet name="Internal" sheetId="1" state="hidden" r:id="r1"/>
            <sheet name="Site &amp; scope" sheetId="2" r:id="r2"/>
        </sheets></workbook>`,
        'xl/_rels/workbook.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
            <Relationship Id="r1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/>
            <Relationship Id="r2" Type="${rel}/worksheet" Target="/xl/worksheets/sheet2.xml" TargetMode="Internal"/>
        </Relationships>`,
        'xl/sharedStrings.xml': `<sst xmlns="${main}"><si><t>${heading}</t></si>
            <si><r><t xml:space="preserve">2. Is </t></r><r><t>MFA required?</t></r>
            <rPh sb="0" eb="1"><t>annotation</t></rPh></si></sst>`,
        'xl/worksheets/sheet1.xml': `<worksheet xmlns="${main}"><sheetData/></worksheet>`,
        'xl/worksheets/sheet2.xml': `<worksheet xmlns="${main}"><sheetData>
            <row r="1"><c r="B1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Result</t></is></c></row>
            <row r="3"${hidden ? ' hidden="1"' : ''}><c r="B3" t="s"><v>1</v></c>
                <c r="C3"><f>1+2</f><v>3</v></c></row>
            <row r="5"><c r="B5" t="inlineStr"><is><t>3. Kōwhai &amp; backups?&#10;Include exceptions.</t></is></c></row>
            ${data}
        </sheetData></worksheet>`,
        ...extra
    };
    for (const [path, xml] of Object.entries(parts)) if (xml) zip.addFile(path, Buffer.from(xml));
    return Uint8Array.from(zip.toBuffer()).buffer;
}

module.exports = { sampleWorkbook };
