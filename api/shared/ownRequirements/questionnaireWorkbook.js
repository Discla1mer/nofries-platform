(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesQuestionnaireWorkbook = factory();
}(globalThis, function () {
    'use strict';
    // Local, read-only SpreadsheetML. Never render workbook markup, resolve
    // external targets, evaluate formulas or load a spreadsheet library remotely.
    const sheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const relNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const packageNs = 'http://schemas.openxmlformats.org/package/2006/relationships';
    function requireValid(test) {
        if (!test) throw new Error('unsupported_workbook');
    }

    // Same package markers as the evidence reader. Only open the parts needed
    // for the chosen worksheet. Check actual output as well as declared sizes.
    function archive(buffer) {
        const bytes = new Uint8Array(buffer), view = new DataView(buffer);
        const u16 = offset => view.getUint16(offset, true), u32 = offset => view.getUint32(offset, true);
        const decode = data => new TextDecoder('utf-8', { fatal: true }).decode(data);
        requireValid(bytes.length >= 22 && bytes.length <= 1024 * 1024 && u32(0) === 0x04034b50);
        const end = bytes.length - 22;
        requireValid(u32(end) === 0x06054b50 && !u32(end + 4) && !u16(end + 20));
        const count = u16(end + 10), start = u32(end + 16);
        requireValid(count <= 256 && u16(end + 8) === count && start + u32(end + 12) === end);
        const entries = new Map();
        let at = start;
        for (let i = 0; i < count; i++) {
            requireValid(at + 46 <= end && u32(at) === 0x02014b50 && !(u16(at + 8) & 1));
            const length = u16(at + 28), name = decode(bytes.subarray(at + 46, at + 46 + length));
            requireValid(!entries.has(name) && !/\.(bin|exe|dll|js|vbs|ps1|bat|cmd|scr)$/i.test(name));
            entries.set(name, { method: u16(at + 10), crc: u32(at + 16), packed: u32(at + 20),
                size: u32(at + 24), offset: u32(at + 42) });
            at += 46 + length + u16(at + 30) + u16(at + 32);
        }
        requireValid(at === end && entries.has('[Content_Types].xml') && entries.has('_rels/.rels'));
        async function read(name) {
            const { method, crc, packed, size, offset } = entries.get(name);
            requireValid(size <= 2 * 1024 * 1024 && [0, 8].includes(method) && u32(offset) === 0x04034b50);
            const nameEnd = offset + 30 + u16(offset + 26), data = nameEnd + u16(offset + 28);
            requireValid(u16(offset + 8) === method && !(u16(offset + 6) & 1) && decode(bytes.subarray(offset + 30, nameEnd)) === name &&
                data + packed <= start);
            const input = bytes.subarray(data, data + packed);
            let output = input;
            if (method === 8) {
                const reader = new Blob([input]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
                output = new Uint8Array(size);
                let written = 0;
                try {
                    for (;;) {
                        const chunk = await reader.read();
                        if (chunk.done) break;
                        requireValid(written + chunk.value.length <= size);
                        output.set(chunk.value, written);
                        written += chunk.value.length;
                    }
                    requireValid(written === size);
                } finally { await reader.cancel(); }
            }
            let sum = -1;
            for (const byte of output) {
                sum ^= byte;
                for (let bit = 0; bit < 8; bit++) sum = sum >>> 1 ^ (sum & 1 ? 0xedb88320 : 0);
            }
            requireValid(output.length === size && (~sum >>> 0) === crc);
            return decode(output);
        }
        return { read, has: name => entries.has(name) };
    }

    function children(parent, tag, ns = sheetNs) {
        return Array.from(parent.children).filter(child => child.namespaceURI === ns && child.localName === tag);
    }
    function text(item) {
        // Ignore phonetic annotations. Keep spaces, rich-text runs and escaped
        // carriage returns as part of the question, in document order.
        const nodes = [...children(item, 't'), ...children(item, 'r').flatMap(run => children(run, 't'))];
        const value = nodes.map(t => t.textContent).join('').replace(/_x([a-f0-9]{4})_/gi,
            (_, unit) => String.fromCharCode(parseInt(unit, 16)));
        requireValid(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value) && value.isWellFormed());
        return value;
    }
    function readRows(sheet, shared) {
        const rows = [];
        const hidden = el => ['1', 'true'].includes(el.getAttribute('hidden'));
        if (children(sheet, 'cols').some(cols => children(cols, 'col').some(hidden))) {
            throw new RangeError('Unhide the columns before you import this sheet.');
        }
        let previous = 0;
        for (const row of children(children(sheet, 'sheetData')[0], 'row')) {
            if (hidden(row)) throw new RangeError('Unhide the rows before you import this sheet.');
            const number = Number(row.getAttribute('r')), cells = [];
            requireValid(Number.isInteger(number) && number > previous && number <= 1048576);
            previous = number;
            for (const c of children(row, 'c')) {
                const ref = /^([A-Z]{1,3})([1-9][0-9]*)$/.exec(c.getAttribute('r'));
                requireValid(ref && Number(ref[2]) === number);
                const column = [...ref[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
                if (column >= 64) throw new RangeError('Use up to 64 columns.');
                requireValid(!Object.hasOwn(cells, column));
                const type = c.getAttribute('t'), value = children(c, 'v')[0]?.textContent;
                if (children(c, 'f').length) cells[column] = null;
                else if (type === 'inlineStr') cells[column] = text(children(c, 'is')[0]);
                else if (type === 's') {
                    requireValid(/^\d+$/.test(value) && Object.hasOwn(shared, Number(value)));
                    cells[column] = shared[Number(value)];
                } else cells[column] = value ? null : '';
            }
            if (cells.some(value => value === null || value.trim())) rows.push({ number, cells });
            if (rows.length > 201) throw new RangeError('Use up to 200 questions at a time.');
        }
        if (!rows.length) throw new RangeError('Choose a sheet with at least one question.');
        return rows;
    }

    async function workbook(buffer) {
        const parts = archive(buffer);
        async function xml(path, tag, ns = sheetNs) {
            const source = await parts.read(path);
            requireValid(!/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(source));
            const root = new DOMParser().parseFromString(source, 'application/xml').documentElement;
            requireValid(root.localName === tag && root.namespaceURI === ns && !root.getElementsByTagName('parsererror').length);
            return root;
        }
        const book = await xml('xl/workbook.xml', 'workbook');
        const relations = await xml('xl/_rels/workbook.xml.rels', 'Relationships', packageNs);
        const links = children(relations, 'Relationship', packageNs);
        const sheets = [];
        for (const sheet of children(children(book, 'sheets')[0], 'sheet')) {
            if (!['visible', null].includes(sheet.getAttribute('state'))) continue;
            const id = sheet.getAttributeNS(relNs, 'id'), name = sheet.getAttribute('name');
            const targets = links.filter(link => link.getAttribute('Id') === id);
            requireValid(id && name && name.length <= 31 && targets.length === 1 && !sheets.some(other => other.name === name));
            const link = targets[0];
            if (link.getAttribute('Type') !== relNs + '/worksheet') continue;
            const path = (link.getAttribute('Target') || '').replace(/^\/xl\//, '');
            requireValid([null, 'Internal'].includes(link.getAttribute('TargetMode')) && /^worksheets\/sheet[0-9]+\.xml$/.test(path));
            sheets.push({ name, async read() {
                const strings = 'xl/sharedStrings.xml';
                const shared = parts.has(strings) ? children(await xml(strings, 'sst'), 'si').map(text) : [];
                return readRows(await xml('xl/' + path, 'worksheet'), shared);
            } });
        }
        requireValid(sheets.length && sheets.length <= 64);
        return sheets;
    }
    return { workbook, archive };
}));
