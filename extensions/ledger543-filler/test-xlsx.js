/* Self-contained Node 18+ tests: node test-xlsx.js. No npm dependencies. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const { Blob } = require('node:buffer');
const { TransformStream, DecompressionStream: NativeDecompressionStream } = require('node:stream/web');

// Node has no DOMParser. This fixture-only DOM adapter implements the XML DOM
// surface consumed by xlsx.js; production ALWAYS uses the browser's DOMParser.
function unescapeXml(text) {
  return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, entity) => {
    if (entity[0] === '#') return String.fromCodePoint(
      entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1))
    );
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[entity];
  });
}

class XmlNode {
  constructor(name, attributes = {}, parent = null) {
    this.name = name;
    this.localName = name.split(':').pop();
    this.attributes = attributes;
    this.parent = parent;
    this.parts = [];
  }
  get children() { return this.parts.filter((part) => part instanceof XmlNode); }
  get textContent() { return this.parts.map((part) => typeof part === 'string' ? part : part.textContent).join(''); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  getAttributeNS(namespace, name) {
    for (const key of Object.keys(this.attributes)) {
      const [prefix, local] = key.split(':');
      if (local !== name) continue;
      for (let node = this; node; node = node.parent) {
        const uri = node.getAttribute(`xmlns:${prefix}`);
        if (uri !== null) {
          if (uri === namespace) return this.attributes[key];
          break;
        }
      }
    }
    return null;
  }
}

class FixtureDOMParser {
  parseFromString(xml) {
    const document = new XmlNode('#document');
    const stack = [document];
    try {
      const tokens = xml.match(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<[^>]*>|[^<]+/g) || [];
      for (const token of tokens) {
        if (token.startsWith('<?') || token.startsWith('<!--')) continue;
        const current = stack[stack.length - 1];
        if (token.startsWith('<![CDATA[')) current.parts.push(token.slice(9, -3));
        else if (token.startsWith('</')) {
          if (stack.length === 1 || current.name !== token.slice(2, -1).trim()) throw new Error();
          stack.pop();
        } else if (token.startsWith('<')) {
          const match = /^<([\w:.-]+)([\s\S]*?)\/?\s*>$/.exec(token);
          if (!match) throw new Error();
          const attributes = {};
          const leftovers = match[2].replace(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
            (_, key, double, single) => { attributes[key] = unescapeXml(double ?? single); return ''; });
          if (leftovers.trim()) throw new Error();
          const node = new XmlNode(match[1], attributes, current);
          current.parts.push(node);
          if (!/\/\s*>$/.test(token)) stack.push(node);
        } else current.parts.push(unescapeXml(token));
      }
      if (stack.length !== 1 || document.children.length !== 1) throw new Error();
    } catch (_) {
      document.parts = [new XmlNode('parsererror')];
    }
    const root = document.children[0] || null;
    return {
      documentElement: root,
      doctype: null,
      getElementsByTagNameNS(_namespace, name) {
        const found = [];
        function visit(node) {
          if (node.localName === name) found.push(node);
          node.children.forEach(visit);
        }
        if (root) visit(root);
        return found;
      }
    };
  }
}

// Node 18's DecompressionStream may lack deflate-raw. Only the test harness
// bridges that gap with Node zlib, never the browser parser.
let TestDecompressionStream = NativeDecompressionStream;
try { new NativeDecompressionStream('deflate-raw'); }
catch (_) {
  TestDecompressionStream = class {
    constructor(format) {
      assert.equal(format, 'deflate-raw');
      const chunks = [];
      const stream = new TransformStream({
        transform(chunk) { chunks.push(Buffer.from(chunk)); },
        flush(controller) { controller.enqueue(zlib.inflateRawSync(Buffer.concat(chunks))); }
      });
      this.readable = stream.readable;
      this.writable = stream.writable;
    }
  };
}

const sandbox = {
  window: {}, ArrayBuffer, Uint8Array, DataView, TextDecoder, TextEncoder, Blob,
  DOMParser: FixtureDOMParser, DecompressionStream: TestDecompressionStream
};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, 'xlsx.js'), 'utf8'), sandbox, { filename: 'xlsx.js' });
const { parseXlsx, buildXlsx } = sandbox.window.LedgerXlsx;

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zip(parts, method = 8, descriptor = false) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(parts)) {
    const filename = Buffer.from(name);
    const data = Buffer.from(text);
    const compressed = method === 8 ? zlib.deflateRawSync(data) : data;
    const crc = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(descriptor ? 8 : 0, 6);
    header.writeUInt16LE(method, 8);
    if (!descriptor) {
      header.writeUInt32LE(crc, 14);
      header.writeUInt32LE(compressed.length, 18);
      header.writeUInt32LE(data.length, 22);
    }
    header.writeUInt16LE(filename.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(descriptor ? 8 : 0, 8);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(compressed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(filename.length, 28);
    entry.writeUInt32LE(offset, 42);
    local.push(header, filename, compressed);
    offset += header.length + filename.length + compressed.length;
    if (descriptor) {
      const footer = Buffer.alloc(16);
      footer.writeUInt32LE(0x08074b50);
      footer.writeUInt32LE(crc, 4);
      footer.writeUInt32LE(compressed.length, 8);
      footer.writeUInt32LE(data.length, 12);
      local.push(footer);
      offset += footer.length;
    }
    central.push(entry, filename);
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relationshipNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const parts = {
  'xl/workbook.xml': `<workbook xmlns="${ns}" xmlns:r="${relationshipNs}"><sheets><sheet name="学生 &amp; 记录" sheetId="8" r:id="first"/><sheet name="Ignored" sheetId="1" r:id="second"/></sheets></workbook>`,
  'xl/_rels/workbook.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="second" Target="worksheets/sheet1.xml"/><Relationship Id="first" Target="/xl/worksheets/sheet7.xml"/></Relationships>',
  'xl/sharedStrings.xml': `<sst xmlns="${ns}"><si><r><t xml:space="preserve">  张</t></r><r><t>三 &amp; 四</t></r><t xml:space="preserve">  </t><rPh><t>ignored phonetic</t></rPh></si><si><t></t></si></sst>`,
  'xl/worksheets/sheet7.xml': `<worksheet xmlns="${ns}"><sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1"><v>45200.5000</v></c><c r="E1" t="inlineStr"><is><r><t xml:space="preserve"> x </t></r><r><t>y</t></r></is></c></row>
    <row r="2"><c r="B2"/><c r="D2" t="s"><v>1</v></c></row>
    <row r="5"><c r="C5" t="str"><v>plain &lt;text&gt;</v></c><c r="D5"><v>0</v></c><c r="F5"/></row>
    <row r="8"><c t="inlineStr"><is><t xml:space="preserve"> </t></is></c><c><v>-1.20E+03</v></c></row>
    <row r="9"><c r="AA9" t="inlineStr"><is><t>wide</t></is></c></row>
  </sheetData></worksheet>`,
  'xl/worksheets/sheet1.xml': '<not-the-first-sheet/>'
};
const expected = {
  sheetNames: ['学生 & 记录', 'Ignored'],
  rows: [
    ['  张三 & 四  ', '', '45200.5000', '', ' x y'],
    ['', '', 'plain <text>', '0', '', ''],
    [' ', '-1.20E+03'],
    [...Array(26).fill(''), 'wide']
  ]
};
const arrayBuffer = (buffer) => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
const plain = (value) => JSON.parse(JSON.stringify(value));
const withSheet = (xml) => ({ ...parts, 'xl/worksheets/sheet7.xml': xml });
const sheetXml = (cells) => `<worksheet xmlns="${ns}"><sheetData><row>${cells}</row></sheetData></worksheet>`;

async function main() {
  let passed = 0;
  async function test(name, run) {
    await run();
    passed += 1;
    console.log(`PASS ${name}`);
  }
  async function rejects(name, bytes, code) {
    await test(name, () => assert.rejects(parseXlsx(arrayBuffer(bytes)), (error) => error.message === code));
  }
  for (const method of [0, 8]) {
    await test(`ZIP method ${method}: ${expected.rows.length} rows, first-sheet relationships and string fidelity`, async () => {
      assert.deepEqual(plain(await parseXlsx(arrayBuffer(zip(parts, method)))), expected);
    });
  }
  await test('deflate data descriptors', async () => {
    assert.deepEqual(plain(await parseXlsx(arrayBuffer(zip(parts, 8, true)))), expected);
  });
  await test('optional shared strings and relative relationship target', async () => {
    const fixture = withSheet(sheetXml('<c r="B1"><v>001.00</v></c>'));
    delete fixture['xl/sharedStrings.xml'];
    fixture['xl/_rels/workbook.xml.rels'] = parts['xl/_rels/workbook.xml.rels']
      .replace('/xl/worksheets/sheet7.xml', './worksheets/sheet7.xml');
    assert.deepEqual(plain((await parseXlsx(arrayBuffer(zip(fixture)))).rows), [['', '001.00']]);
  });
  await test('empty worksheet returns zero rows', async () => {
    assert.deepEqual(plain((await parseXlsx(arrayBuffer(zip(withSheet(sheetXml('')))))).rows), []);
  });
  await rejects('input size limit', Buffer.alloc(8 * 1024 * 1024 + 1), 'FILE_TOO_LARGE');
  await rejects('invalid ZIP', Buffer.from('not a zip'), 'INVALID_ZIP');
  const zip64 = zip(parts);
  zip64.writeUInt16LE(0xffff, zip64.length - 12);
  await rejects('ZIP64 EOCD sentinel', zip64, 'ZIP64_UNSUPPORTED');
  const zip64Entry = zip(parts);
  zip64Entry.writeUInt32LE(0xffffffff, zip64Entry.readUInt32LE(zip64Entry.length - 6) + 24);
  await rejects('ZIP64 central entry sentinel', zip64Entry, 'ZIP64_UNSUPPORTED');
  await rejects('external XML entities rejected', zip(withSheet('<!DOCTYPE worksheet [<!ENTITY x SYSTEM "file:///secret">]><worksheet>&x;</worksheet>')), 'XML_ENTITIES_UNSUPPORTED');
  await rejects('malformed XML sanitized', zip(withSheet('<worksheet><sheetData></worksheet>')), 'INVALID_XML');
  await rejects('shared string index checked', zip(withSheet(sheetXml('<c t="s"><v>99</v></c>'))), 'INVALID_SHARED_STRING');
  await test('shared-string cells without a value are treated as empty', async () => {
    // WPS leaves t="s" with no <v> after clearing a cell; that is a blank, not a broken index.
    const fixture = withSheet(sheetXml(
      '<c r="A1" t="s"/><c r="B1" t="s"><v></v></c><c r="C1" t="inlineStr"><is><t>ok</t></is></c>'
    ));
    assert.deepEqual(plain((await parseXlsx(arrayBuffer(zip(fixture)))).rows), [['', '', 'ok']]);
  });
  await rejects('sparse cell allocation limit', zip(withSheet(sheetXml('<c r="ZZZZ1"><v>1</v></c>'))), 'SHEET_TOO_LARGE');
  await rejects('physical cell limit', zip(withSheet(sheetXml('<c/>'.repeat(20001)))), 'SHEET_TOO_LARGE');
  const external = { ...parts, 'xl/_rels/workbook.xml.rels': parts['xl/_rels/workbook.xml.rels'].replace('Id="first"', 'Id="first" TargetMode="External"') };
  await rejects('external relationships rejected', zip(external), 'EXTERNAL_RELATIONSHIP_UNSUPPORTED');
  const corrupt = zip(parts, 0);
  corrupt[30 + Buffer.byteLength('xl/workbook.xml') + 3] ^= 1;
  await rejects('CRC corruption detected', corrupt, 'ZIP_CRC_MISMATCH');
  const largePart = { ...parts, 'xl/sharedStrings.xml': ' '.repeat(8 * 1024 * 1024 + 1) };
  await rejects('expanded XML part limit', zip(largePart), 'FILE_TOO_LARGE');
  await test('buildXlsx round-trips Chinese, XML metacharacters and blank cells', async () => {
    const rows = [
      ['行号', '记录编号', '学号', '学生姓名', '错误说明'],
      ['2', 'R-001', '2023001', '张三 & 李四', '联系方式只能是 电话/邮件/面谈/短信联系；<微信> 不允许'],
      ['整批', '', '', '', '严格一致：所选照片与全部记录未形成一一对应'],
      ['3', 'R-002', '', '', '照片歧义：照片组内有多张与记录编号同名的图片']
    ];
    const bytes = buildXlsx(rows);
    assert.equal(bytes[0], 0x50);
    assert.equal(bytes[1], 0x4b);
    assert.deepEqual(plain((await parseXlsx(arrayBuffer(Buffer.from(bytes)))).rows), rows);
  });
  await test('buildXlsx rejects invalid report shapes', () => {
    assert.throws(() => buildXlsx([]), /INVALID_REPORT/);
    assert.throws(() => buildXlsx('not rows'), /INVALID_REPORT/);
    assert.throws(() => buildXlsx([Array(65).fill('x')]), /INVALID_REPORT/);
  });
  console.log(`PASS total=${passed}; parsed_rows=${expected.rows.length}`);
}

main().catch((error) => {
  console.error('FAIL', error);
  process.exitCode = 1;
});
