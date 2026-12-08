/* Browser-only XLSX reader. No styles/date conversion; values stay strings. */
(function () {
  'use strict';

  const MAX_BYTES = 8 * 1024 * 1024;
  const MAX_CELLS = 20000;
  const CODES = new Set([
    'FILE_TOO_LARGE', 'SHEET_TOO_LARGE', 'ZIP64_UNSUPPORTED', 'INVALID_XLSX',
    'INVALID_ZIP', 'MULTIDISK_UNSUPPORTED', 'ENCRYPTED_ZIP_UNSUPPORTED',
    'ZIP_METHOD_UNSUPPORTED', 'DECOMPRESSION_UNSUPPORTED', 'DECOMPRESSION_FAILED',
    'ZIP_SIZE_MISMATCH', 'ZIP_CRC_MISMATCH', 'MISSING_XLSX_PART', 'INVALID_XML',
    'XML_ENTITIES_UNSUPPORTED', 'INVALID_WORKBOOK', 'INVALID_RELATIONSHIP',
    'EXTERNAL_RELATIONSHIP_UNSUPPORTED', 'INVALID_CELL', 'INVALID_SHARED_STRING'
  ]);
  const fail = (code) => { throw new Error(code); };
  const elements = (node, name) => Array.from(node.children || [])
    .filter((child) => child.localName === name);

  function checkExtra(view, start, length) {
    const end = start + length;
    while (start < end) {
      if (start + 4 > end) fail('INVALID_ZIP');
      const tag = view.getUint16(start, true);
      const size = view.getUint16(start + 2, true);
      if (tag === 1) fail('ZIP64_UNSUPPORTED');
      start += 4 + size;
      if (start > end) fail('INVALID_ZIP');
    }
  }

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) {
        crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
      }
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function openZip(buffer) {
    if (!(buffer instanceof ArrayBuffer)) fail('INVALID_XLSX');
    if (buffer.byteLength > MAX_BYTES) fail('FILE_TOO_LARGE');
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let end = -1;
    for (let pos = bytes.length - 22; pos >= Math.max(0, bytes.length - 65557); pos -= 1) {
      if (view.getUint32(pos, true) === 0x06054b50 &&
          pos + 22 + view.getUint16(pos + 20, true) === bytes.length) {
        end = pos;
        break;
      }
    }
    if (end < 0) fail('INVALID_ZIP');
    if (end >= 20 && view.getUint32(end - 20, true) === 0x07064b50) {
      fail('ZIP64_UNSUPPORTED');
    }
    const count = view.getUint16(end + 10, true);
    const directorySize = view.getUint32(end + 12, true);
    const directoryOffset = view.getUint32(end + 16, true);
    if (count === 0xffff || view.getUint16(end + 8, true) === 0xffff ||
        directorySize === 0xffffffff || directoryOffset === 0xffffffff ||
        view.getUint16(end + 4, true) === 0xffff || view.getUint16(end + 6, true) === 0xffff) {
      fail('ZIP64_UNSUPPORTED');
    }
    if (view.getUint16(end + 4, true) || view.getUint16(end + 6, true) ||
        view.getUint16(end + 8, true) !== count) fail('MULTIDISK_UNSUPPORTED');
    if (directoryOffset + directorySize !== end) fail('INVALID_ZIP');
    const entries = new Map();
    let pos = directoryOffset;
    for (let index = 0; index < count; index += 1) {
      if (pos + 46 > end || view.getUint32(pos, true) !== 0x02014b50) fail('INVALID_ZIP');
      const flags = view.getUint16(pos + 8, true);
      const method = view.getUint16(pos + 10, true);
      const crc = view.getUint32(pos + 16, true);
      const compressed = view.getUint32(pos + 20, true);
      const size = view.getUint32(pos + 24, true);
      const nameLength = view.getUint16(pos + 28, true);
      const extraLength = view.getUint16(pos + 30, true);
      const commentLength = view.getUint16(pos + 32, true);
      const disk = view.getUint16(pos + 34, true);
      const offset = view.getUint32(pos + 42, true);
      const next = pos + 46 + nameLength + extraLength + commentLength;
      if (size === 0xffffffff || compressed === 0xffffffff || offset === 0xffffffff || disk === 0xffff) {
        fail('ZIP64_UNSUPPORTED');
      }
      if (disk) fail('MULTIDISK_UNSUPPORTED');
      if (next > end) fail('INVALID_ZIP');
      checkExtra(view, pos + 46 + nameLength, extraLength);
      if (flags & 0x41) fail('ENCRYPTED_ZIP_UNSUPPORTED');
      if (method !== 0 && method !== 8) fail('ZIP_METHOD_UNSUPPORTED');
      const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLength));
      if (!name || entries.has(name)) fail('INVALID_ZIP');
      entries.set(name, { name, flags, method, crc, compressed, size, offset });
      pos = next;
    }
    if (pos !== end) fail('INVALID_ZIP');

    // Bounds apply to expanded parts too, preventing tiny ZIP bombs from allocating freely.
    let expanded = 0;
    return async function readPart(name, optional = false) {
      const entry = entries.get(name);
      if (!entry) {
        if (optional) return null;
        fail('MISSING_XLSX_PART');
      }
      const { offset, compressed, size, method, flags, crc } = entry;
      if (size > MAX_BYTES || expanded + size > MAX_BYTES * 4) fail('FILE_TOO_LARGE');
      if (offset + 30 > directoryOffset || view.getUint32(offset, true) !== 0x04034b50) {
        fail('INVALID_ZIP');
      }
      const localCompressed = view.getUint32(offset + 18, true);
      const localSize = view.getUint32(offset + 22, true);
      if (localCompressed === 0xffffffff || localSize === 0xffffffff) fail('ZIP64_UNSUPPORTED');
      const nameLength = view.getUint16(offset + 26, true);
      const extraLength = view.getUint16(offset + 28, true);
      const start = offset + 30 + nameLength + extraLength;
      if (start + compressed > directoryOffset) fail('INVALID_ZIP');
      checkExtra(view, offset + 30 + nameLength, extraLength);
      if (view.getUint16(offset + 6, true) !== flags || view.getUint16(offset + 8, true) !== method ||
          decoder.decode(bytes.subarray(offset + 30, offset + 30 + nameLength)) !== name) {
        fail('INVALID_ZIP');
      }
      if (!(flags & 8) && (localSize !== size || localCompressed !== compressed ||
          view.getUint32(offset + 14, true) !== crc)) fail('INVALID_ZIP');
      let output;
      const input = bytes.subarray(start, start + compressed);
      if (method === 0) {
        output = input;
      } else {
        let stream;
        try { stream = new DecompressionStream('deflate-raw'); }
        catch (_) { fail('DECOMPRESSION_UNSUPPORTED'); }
        const reader = new Blob([input]).stream().pipeThrough(stream).getReader();
        const chunks = [];
        let length = 0;
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            length += chunk.value.byteLength;
            if (length > MAX_BYTES || length > size) {
              await reader.cancel().catch(() => {});
              fail(length > MAX_BYTES ? 'FILE_TOO_LARGE' : 'ZIP_SIZE_MISMATCH');
            }
            chunks.push(chunk.value);
          }
        } catch (error) {
          if (CODES.has(error.message)) throw error;
          fail('DECOMPRESSION_FAILED');
        } finally { reader.releaseLock(); }
        output = new Uint8Array(length);
        let at = 0;
        for (const chunk of chunks) { output.set(chunk, at); at += chunk.byteLength; }
      }
      if (output.length !== size) fail('ZIP_SIZE_MISMATCH');
      if (crc32(output) !== crc) fail('ZIP_CRC_MISMATCH');
      expanded += size;
      return output;
    };
  }

  function parseXml(bytes) {
    let text;
    try {
      const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' :
        bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
      text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch (_) { fail('INVALID_XML'); }
    // DOMParser never fetches entities, and DTDs/entities are rejected before parsing.
    if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) fail('XML_ENTITIES_UNSUPPORTED');
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (!doc.documentElement || doc.doctype || doc.getElementsByTagNameNS('*', 'parsererror').length) {
      fail('INVALID_XML');
    }
    return doc.documentElement;
  }

  function richText(node) {
    let text = '';
    for (const child of Array.from(node.children || [])) {
      if (child.localName === 't') text += child.textContent;
      if (child.localName === 'r') {
        for (const run of elements(child, 't')) text += run.textContent;
      }
    }
    return text;
  }

  function relationshipPath(target) {
    if (!target || /[\\:?#\u0000]/.test(target)) fail('INVALID_RELATIONSHIP');
    const parts = target.startsWith('/') ? [] : ['xl'];
    for (const part of target.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (!parts.length) fail('INVALID_RELATIONSHIP');
        parts.pop();
      } else parts.push(part);
    }
    return parts.join('/');
  }

  async function parseXlsx(arrayBuffer) {
    try {
      const readPart = openZip(arrayBuffer);
      const workbook = parseXml(await readPart('xl/workbook.xml'));
      const sheets = elements(elements(workbook, 'sheets')[0] || {}, 'sheet');
      if (!sheets.length) fail('INVALID_WORKBOOK');
      const sheetNames = sheets.map((sheet) => sheet.getAttribute('name') || '');
      const firstId = sheets[0].getAttributeNS(
        'http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id'
      ) || sheets[0].getAttributeNS('http://purl.oclc.org/ooxml/officeDocument/relationships', 'id') ||
        sheets[0].getAttribute('r:id');
      if (!firstId) fail('INVALID_WORKBOOK');
      const relationships = parseXml(await readPart('xl/_rels/workbook.xml.rels'));
      const matches = elements(relationships, 'Relationship')
        .filter((rel) => rel.getAttribute('Id') === firstId);
      if (matches.length !== 1) fail('INVALID_RELATIONSHIP');
      const rel = matches[0];
      if ((rel.getAttribute('TargetMode') || '').toLowerCase() === 'external') {
        fail('EXTERNAL_RELATIONSHIP_UNSUPPORTED');
      }
      const sheetPath = relationshipPath(rel.getAttribute('Target'));
      const stringsBytes = await readPart('xl/sharedStrings.xml', true);
      const strings = stringsBytes ? elements(parseXml(stringsBytes), 'si').map(richText) : [];
      const sheet = parseXml(await readPart(sheetPath));
      const data = elements(sheet, 'sheetData')[0];
      if (!data) return { sheetNames, rows: [] };
      const rows = [];
      let cells = 0;
      let slots = 0;
      for (const rowNode of elements(data, 'row')) {
        const values = new Map();
        let next = 0;
        let width = 0;
        for (const cell of elements(rowNode, 'c')) {
          if (++cells > MAX_CELLS) fail('SHEET_TOO_LARGE');
          const reference = cell.getAttribute('r');
          let column = next;
          if (reference) {
            const match = /^([A-Za-z]+)[1-9][0-9]*$/.exec(reference);
            if (!match) fail('INVALID_CELL');
            column = 0;
            for (const letter of match[1].toUpperCase()) {
              column = column * 26 + letter.charCodeAt(0) - 64;
              if (column > MAX_CELLS) fail('SHEET_TOO_LARGE');
            }
            column -= 1;
          }
          if (values.has(column)) fail('INVALID_CELL');
          width = Math.max(width, column + 1);
          if (slots + width > MAX_CELLS) fail('SHEET_TOO_LARGE');
          next = column + 1;
          const type = cell.getAttribute('t');
          const v = elements(cell, 'v')[0];
          let value = v ? v.textContent : '';
          if (type === 's' && value !== '') {
            if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) >= strings.length) {
              fail('INVALID_SHARED_STRING');
            }
            value = strings[Number(value)];
          } else if (type === 'inlineStr') {
            const inline = elements(cell, 'is')[0];
            value = inline ? richText(inline) : '';
          }
          values.set(column, value);
        }
        slots += width;
        if (Array.from(values.values()).every((value) => value === '')) continue;
        const row = Array(width).fill('');
        for (const [column, value] of values) row[column] = value;
        rows.push(row);
      }
      return { sheetNames, rows };
    } catch (error) {
      throw new Error(error && CODES.has(error.message) ? error.message : 'INVALID_XLSX');
    }
  }

  // Minimal XLSX writer for the "download errors" report. Every cell is an
  // inline string, so no sharedStrings part is needed and the file can be read
  // back by parseXlsx (and by Excel/WPS). Entries are stored uncompressed.
  const SHEET_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const DOC_REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const PKG_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const CONTENT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
  const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

  function xmlEscape(value) {
    return String(value == null ? '' : value)
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  }

  function columnName(index) {
    let name = '';
    for (let number = index + 1; number > 0; number = Math.floor((number - 1) / 26)) {
      name = String.fromCharCode(65 + ((number - 1) % 26)) + name;
    }
    return name;
  }

  function zipStore(parts) {
    const encoder = new TextEncoder();
    const local = [];
    const central = [];
    let offset = 0;
    for (const [name, raw] of parts) {
      const nameBytes = encoder.encode(name);
      const size = raw.length;
      const crc = crc32(raw);
      const header = new Uint8Array(30);
      const hview = new DataView(header.buffer);
      hview.setUint32(0, 0x04034b50, true);
      hview.setUint16(4, 20, true);
      hview.setUint16(8, 0, true);            // flags: none, names are ASCII
      hview.setUint16(10, 0, true);           // method: stored
      hview.setUint32(14, crc, true);
      hview.setUint32(18, size, true);
      hview.setUint32(22, size, true);
      hview.setUint16(26, nameBytes.length, true);
      const entry = new Uint8Array(46);
      const eview = new DataView(entry.buffer);
      eview.setUint32(0, 0x02014b50, true);
      eview.setUint16(4, 20, true);
      eview.setUint16(6, 20, true);
      eview.setUint16(10, 0, true);
      eview.setUint32(16, crc, true);
      eview.setUint32(20, size, true);
      eview.setUint32(24, size, true);
      eview.setUint16(28, nameBytes.length, true);
      eview.setUint32(42, offset, true);
      local.push(header, nameBytes, raw);
      central.push(entry, nameBytes);
      offset += 30 + nameBytes.length + size;
    }
    const directorySize = central.reduce((sum, part) => sum + part.length, 0);
    const end = new Uint8Array(22);
    const endView = new DataView(end.buffer);
    endView.setUint32(0, 0x06054b50, true);
    endView.setUint16(8, parts.length, true);
    endView.setUint16(10, parts.length, true);
    endView.setUint32(12, directorySize, true);
    endView.setUint32(16, offset, true);
    const chunks = [...local, ...central, end];
    const output = new Uint8Array(chunks.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const chunk of chunks) { output.set(chunk, at); at += chunk.length; }
    return output;
  }

  function buildXlsx(rows) {
    if (!Array.isArray(rows) || !rows.length || rows.length > MAX_CELLS) throw new Error('INVALID_REPORT');
    let total = 0;
    for (const row of rows) {
      if (!Array.isArray(row) || row.length > 64) throw new Error('INVALID_REPORT');
      for (const value of row) {
        total += String(value == null ? '' : value).length;
        if (total > 4 * 1024 * 1024) throw new Error('INVALID_REPORT');
      }
    }
    let sheet = XML_HEADER + `<worksheet xmlns="${SHEET_NS}"><sheetData>`;
    rows.forEach((row, rowIndex) => {
      sheet += `<row r="${rowIndex + 1}">`;
      row.forEach((value, columnIndex) => {
        sheet += `<c r="${columnName(columnIndex)}${rowIndex + 1}" t="inlineStr">` +
          `<is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
      });
      sheet += '</row>';
    });
    sheet += '</sheetData></worksheet>';
    const encoder = new TextEncoder();
    const parts = [
      ['[Content_Types].xml', encoder.encode(XML_HEADER +
        `<Types xmlns="${CONTENT_NS}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '</Types>')],
      ['_rels/.rels', encoder.encode(XML_HEADER +
        `<Relationships xmlns="${PKG_REL_NS}">` +
        `<Relationship Id="rId1" Type="${DOC_REL_NS}/officeDocument" Target="xl/workbook.xml"/>` +
        '</Relationships>')],
      ['xl/workbook.xml', encoder.encode(XML_HEADER +
        `<workbook xmlns="${SHEET_NS}" xmlns:r="${DOC_REL_NS}">` +
        '<sheets><sheet name="预检错误" sheetId="1" r:id="rId1"/></sheets></workbook>')],
      ['xl/_rels/workbook.xml.rels', encoder.encode(XML_HEADER +
        `<Relationships xmlns="${PKG_REL_NS}">` +
        `<Relationship Id="rId1" Type="${DOC_REL_NS}/worksheet" Target="worksheets/sheet1.xml"/>` +
        '</Relationships>')],
      ['xl/worksheets/sheet1.xml', encoder.encode(sheet)]
    ];
    return zipStore(parts);
  }

  window.LedgerXlsx = Object.freeze({ parseXlsx, buildXlsx });
}());
