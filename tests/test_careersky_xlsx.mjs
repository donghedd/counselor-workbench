// VM reader tests, synthetic ZIPs plus the frozen public safe-example template.
// This minimal DOM adapter handles these fixtures only, not arbitrary user XML;
// browser DOMParser conformance is deliberately outside this Node-only test.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const decode = (text) => text.replace(/&(amp|lt|gt|quot|apos);/g, (_, key) =>
  ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[key]);
class FixtureNode {
  constructor(name, attributes = {}) { this.localName = name.split(':').pop(); this.attributes = attributes; this.children = []; this.parts = []; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  getAttributeNS(_namespace, name) { return this.attributes[`r:${name}`] ?? null; }
  get textContent() { return this.parts.map((part) => typeof part === 'string' ? part : part.textContent).join(''); }
}
class FixtureDOMParser {
  parseFromString(xml) {
    const stack = [];
    let root = null;
    let bad = false;
    for (const token of xml.match(/<[^>]*>|[^<]+/g) || []) {
      if (token.startsWith('<?') || token.startsWith('<!--')) continue;
      if (token.startsWith('</')) {
        if (stack.pop()?.localName !== token.slice(2, -1).split(':').pop()) bad = true;
      } else if (token.startsWith('<')) {
        const name = /^<([^\s/>]+)/.exec(token)?.[1];
        if (!name) { bad = true; continue; }
        const attributes = Object.fromEntries([...token.matchAll(/([\w:.-]+)="([^"]*)"/g)]
          .map((match) => [match[1], decode(match[2])]));
        const node = new FixtureNode(name, attributes);
        if (stack.length) { stack.at(-1).children.push(node); stack.at(-1).parts.push(node); }
        else if (root) bad = true;
        else root = node;
        if (!token.endsWith('/>')) stack.push(node);
      } else if (stack.length) stack.at(-1).parts.push(decode(token));
    }
    bad ||= stack.length > 0;
    return { documentElement: root, doctype: null, getElementsByTagNameNS: () => bad ? [{}] : [] };
  }
}

const context = vm.createContext({ ArrayBuffer, Uint8Array, DataView, TextDecoder, Blob,
  DecompressionStream, DOMParser: FixtureDOMParser });
const readerSource = fs.readFileSync(new URL('../extensions/careersky-filler/xlsx.js', import.meta.url), 'utf8');
vm.runInContext(readerSource, context);
vm.runInContext(fs.readFileSync(new URL('../extensions/careersky-filler/schema.js', import.meta.url), 'utf8'), context);
const parse = context.CareerSkyXlsx.parseXlsx;
const buffer = (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
const crc32 = (bytes) => {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
};
function zip(parts) {
  const local = [], directory = [];
  let offset = 0;
  for (const [name, xml] of parts) {
    const raw = Buffer.from(xml), nameBytes = Buffer.from(name), crc = crc32(raw);
    const h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50); h.writeUInt16LE(20, 4);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(raw.length, 18); h.writeUInt32LE(raw.length, 22);
    h.writeUInt16LE(nameBytes.length, 26);
    c.writeUInt32LE(0x02014b50); c.writeUInt16LE(20, 6);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(raw.length, 20); c.writeUInt32LE(raw.length, 24);
    c.writeUInt16LE(nameBytes.length, 28); c.writeUInt32LE(offset, 42);
    local.push(h, nameBytes, raw); directory.push(c, nameBytes); offset += 30 + nameBytes.length + raw.length;
  }
  const central = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(parts.length, 8); end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, central, end]);
}
const workbook = (sheet, relationship = '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/>') => zip([
  ['xl/workbook.xml', '<workbook><sheets><sheet name="Synthetic" r:id="rId1"/></sheets></workbook>'],
  ['xl/_rels/workbook.xml.rels', `<Relationships>${relationship}</Relationships>`],
  ['xl/worksheets/sheet1.xml', sheet]
]);
let passed = 0;
const check = async (label, run) => { await run(); passed += 1; console.log('PASS', label); };
const rejects = async (raw, code) => assert.rejects(parse(buffer(raw)), (error) => error.message === code);

await check('reader is unchanged safe parser copy and exports parse only', () => {
  const original = fs.readFileSync(new URL('../extensions/ledger543-filler/xlsx.js', import.meta.url), 'utf8');
  const prefix = original.split('  // Minimal XLSX writer for the "download errors" report.')[0];
  assert.equal(readerSource.startsWith(prefix), true);
  assert.equal(Object.keys(context.CareerSkyXlsx).join(), 'parseXlsx');
  assert.equal(readerSource.includes('buildXlsx'), false);
});

await check('frozen template parses as text and its safe example is blocked', async () => {
  const raw = fs.readFileSync(new URL('../extensions/careersky-filler/template.xlsx', import.meta.url));
  const parsed = await parse(buffer(raw));
  assert.equal(parsed.sheetNames.join('|'), '学生信息|填写说明');
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].length, 11);
  assert.equal(parsed.rows[1][0] === '000000000000', true);
  assert.equal(parsed.rows[1][7] === '00000000000', true);
  const result = context.CareerSkySchema.validateRows(parsed.rows, { now: '2026-12-09' });
  assert.equal(result.ready, 0);
  assert.equal(result.rows[0].safeExample, true);
  assert.equal(result.rows[0].issues.some((item) => item.code === 'INVALID_PASSWORD'), true);
});

await check('sparse inline and numeric values stay strings without date guessing', async () => {
  const raw = workbook('<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>00123456</t></is></c>' +
    '<c r="C1"><v>45293.5</v></c></row></sheetData></worksheet>');
  const parsed = await parse(buffer(raw));
  assert.equal(parsed.rows[0].length, 3);
  assert.equal(parsed.rows[0][0] === '00123456', true);
  assert.equal(parsed.rows[0][1], '');
  assert.equal(parsed.rows[0][2] === '45293.5', true);
});

await check('malformed oversized ZIP CRC and ZIP64 fail with fixed codes', async () => {
  await rejects(Buffer.from('synthetic non-zip'), 'INVALID_ZIP');
  await rejects(Buffer.alloc(8 * 1024 * 1024 + 1), 'FILE_TOO_LARGE');
  const raw = workbook('<worksheet><sheetData/></worksheet>');
  const corrupt = Buffer.from(raw); corrupt[30 + corrupt.readUInt16LE(26)] ^= 1;
  await rejects(corrupt, 'ZIP_CRC_MISMATCH');
  const zip64 = Buffer.from(raw); zip64.writeUInt16LE(0xffff, zip64.length - 12);
  await rejects(zip64, 'ZIP64_UNSUPPORTED');
});

await check('external paths entities and out-of-bounds cells fail closed', async () => {
  const sheet = '<worksheet><sheetData/></worksheet>';
  await rejects(workbook(sheet, '<Relationship Id="rId1" Target="https://invalid.test/data" TargetMode="External"/>'),
    'EXTERNAL_RELATIONSHIP_UNSUPPORTED');
  await rejects(workbook(sheet, '<Relationship Id="rId1" Target="../../../outside.xml"/>'), 'INVALID_RELATIONSHIP');
  await rejects(workbook('<!DOCTYPE worksheet [<!ENTITY synthetic "value">]>' + sheet), 'XML_ENTITIES_UNSUPPORTED');
  await rejects(workbook('<worksheet><sheetData><row><c r="ZZZZZZ1"><v>1</v></c></row></sheetData></worksheet>'),
    'SHEET_TOO_LARGE');
  await rejects(workbook('<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>'),
    'INVALID_SHARED_STRING');
});

console.log(`CareerSky XLSX: ${passed} focused checks passed (no site operations).`);
