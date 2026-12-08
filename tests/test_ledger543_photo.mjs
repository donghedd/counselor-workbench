// Isolated plugin regression tests: no browser, network, submission, or product hooks.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const filename = path.join(root, 'extensions/ledger543-filler/panel.js');
const source = fs.readFileSync(filename, 'utf8');
const node = () => ({ checked: false, disabled: false, hidden: false, textContent: '', dataset: {}, children: [],
  replaceChildren() { this.children = []; }, appendChild(child) { this.children.push(child); }, setAttribute() {} });
const window = {}; window.top = window;
const context = vm.createContext({ window, console, Date, Math, Map, Set, String, Number, Boolean,
  document: { createElement: node }, chrome: { runtime: { sendMessage() { throw Error('Unexpected school operation'); } } } });
// Expose lexical functions only in this in-memory test copy; production is unchanged.
vm.runInContext(source.slice(0, source.indexOf('  chrome.runtime.onMessage.addListener')) + `
  window.test = { validateRows, assignPhotos, importImages, importExcel, start, controls, render,
    get records() { return records; }, get elements() { return elements; }, get schemas() { return SCHEMAS; },
    replaceRecords(value) { records = value; },
    setup(type) {
      for (const id of IDS) elements[id] = window.node();
      elements['image-files-input'] = window.node();
      shadow = { getElementById: id => elements[id] || null };
      lastDetectedLedger = null;
      this.detect(type);
    },
    detect(type) {
      selectedTabId = 1; target = { tabId: 1, frameId: 0 };
      selectedPage = { route: LEDGERS[type].routes[0], pageType: 'list' };
      detectionRevision += 1; bindDetectedLedger(type);
    },
    running(value) { running = value; controls(); },
    parser(parseXlsx) { window.LedgerXlsx = { parseXlsx }; }
  };
})();`, context, { filename });
window.node = node;
const api = window.test;
let passed = 0;
const check = (name, run) => { run(); passed += 1; console.log('PASS', name); };
const rows = {
  talk: ['001', '一对一谈话', '20260001', '测试同学', '2026-01-01', '18:54', '19:01', '办公室', '学业指导', '内容', ''],
  family: ['001', '20260001', '测试同学', '电话', '2026-01-01', '18:54', '内容', '反馈', ''],
  dorm: ['001', '公寓', '310', '2026-01-01', '18:54', '19:00', '内容', '']
};
const load = (type = 'talk', entries = [rows[type]]) => {
  api.setup(type); api.replaceRecords(api.validateRows(entries, api.schemas[type])); api.assignPhotos(); api.render();
};
const file = (name, group = '', size = 4) => ({ name, size, webkitRelativePath: group ? `root/${group}/${name}` : '' });
const images = (...files) => api.importImages({ files });
const strict = value => { api.elements['strict-images'].checked = value; api.assignPhotos(); api.render(); };
const counts = (ready, errors) => {
  assert.equal(Number(api.elements['ready-count'].textContent), ready);
  assert.equal(Number(api.elements['error-count'].textContent), errors);
  assert.equal(api.elements.start.disabled, ready === 0);
};

check('talk accepts 18:54 and non-grid end', () => { load(); assert.equal(api.records[0].errors.length, 0); });
check('family accepts 18:54 without changing time', () => { load('family'); assert.equal(api.records[0].errors.length, 0); assert.equal(api.records[0].time, '18:54'); });
check('family ignores seconds instead of rejecting them', () => {
  load('family', [rows.family.with(5, '18:54:01')]);
  assert.equal(api.records[0].errors.length, 0, api.records[0].errors.join('；')); assert.equal(api.records[0].time, '18:54');
  load('family', [rows.family.with(5, '18:54:00')]);
  assert.equal(api.records[0].errors.length, 0); assert.equal(api.records[0].time, '18:54');
});
check('dates accept slash form and normalize to YYYY-MM-DD', () => {
  load('family', [rows.family.with(4, '2026/1/1')]);
  assert.equal(api.records[0].errors.length, 0); assert.equal(api.records[0].date, '2026-01-01');
  load('talk', [rows.talk.with(4, '2026/11/30')]);
  assert.equal(api.records[0].errors.length, 0); assert.equal(api.records[0].date, '2026-11-30');
});
check('invalid slash dates still fail', () => {
  load('family', [rows.family.with(4, '2026/13/1')]);
  assert.match(api.records[0].errors.join(), /必须是合法的日期/);
});
check('dorm rejects 18:54 in preview', () => { load('dorm'); images(file('001.png')); counts(0, 1); assert.match(api.records[0].errors.join(), /5的倍数/); });
check('dorm accepts 18:55', () => { load('dorm', [rows.dorm.with(4, '18:55')]); images(file('001.png')); counts(1, 0); });
check('unselected photos remain pending, not errors', () => { load(); counts(0, 0); assert.equal(api.records[0].pending.length, 1); });
check('strict missing before import is error, never pending', () => { strict(true); counts(0, 1); assert.equal(api.records[0].pending.length, 0); });
check('unique exact stem takes priority and preserves File identity', () => { load(); const match = file('001.JpG'); images(file('random.png'), match); assert.equal(api.records[0].photo, match); counts(1, 0); });
check('new unique same-name replaces a previously selected random file', () => { load(); const random = file('random.png'), match = file('001.gif'); images(random); assert.equal(api.records[0].photo, random); images(random, match); assert.equal(api.records[0].photo, match); });
check('duplicate stem extensions are ambiguity, no random fallback', () => { images(file('001.png'), file('001.jpg'), file('random.png')); counts(0, 1); assert.equal(api.records[0].photo, null); });
check('repeated selected File is ambiguity', () => { const image = file('001.png'); images(image, image); counts(0, 1); });
check('nonmatching stem remains random only inside matching group', () => { load('talk', [rows.talk.with(10, 'A/B')]); const correct = file('random.png', 'A/B'); images(file('else.png', 'A'), correct); assert.equal(api.records[0].photo, correct); });
check('nested group and Excel backslash normalize without flattening', () => { load('talk', [rows.talk.with(10, 'A\\B')]); const match = file('001.PNG', 'A/B'); images(match); strict(true); counts(1, 0); assert.equal(api.records[0].photoGroup, 'A/B'); assert.equal(api.records[0].photo, match); });
check('strict photo in wrong group blocks', () => { images(file('001.png', 'A')); counts(0, 1); });
check('strict ignores non-image files', () => { images(file('001.png', 'A/B'), file('README.txt', 'unused')); counts(1, 0); });
check('strict orphan in unreferenced nested group blocks every row', () => { images(file('001.png', 'A/B'), file('orphan.png', 'unused/deep')); counts(0, 1); assert.match(api.records[0].photoErrors.join(), /一一对应/); });
check('toggle strict off restores nonstrict readiness, toggle on blocks', () => { strict(false); counts(1, 0); strict(true); counts(0, 1); });
check('reimport photos removes orphan and restores readiness', () => { images(file('001.jpeg', 'A/B')); counts(1, 0); });
check('multiple rows strict bijection uses distinct Files', () => { load('talk', [rows.talk, rows.talk.with(0, '002')]); strict(true); const one = file('001.png'), two = file('002.png'); images(two, one); counts(2, 0); assert.equal(api.records[0].photo, one); assert.equal(api.records[1].photo, two); });
check('extra image anywhere attaches photoErrors to every row and globally disables start', () => { images(file('001.png'), file('002.png'), file('orphan.png', 'unused/deep')); counts(0, 2); assert(api.records.every(record => record.photoErrors.some(error => error.includes('一一对应')))); });
check('strict missing image globally gates even a valid paired row', () => { images(file('001.png')); counts(0, 2); assert.equal(api.records[1].pending.length, 0); });
check('strict business error blocks all paired rows; toggling off restores valid rows', () => { load('talk', [rows.talk, rows.talk.with(0, '002').with(4, '2099-01-01')]); images(file('001.png'), file('002.png')); counts(1, 1); strict(true); counts(0, 2); assert(api.records.every(record => record.photoErrors.length)); strict(false); counts(1, 1); assert(api.records.every(record => record.photoErrors.length === 0)); });
check('strict duplicate IDs cannot share one File', () => { load('talk', [rows.talk, rows.talk]); strict(true); images(file('001.png')); counts(0, 2); assert(api.records.every(record => record.photo === null)); });
check('strict duplicate stems across groups are not unique', () => { load(); strict(true); images(file('001.png'), file('001.jpg', 'other')); counts(0, 1); });
check('text ID trims only edges, retaining zeros, internal whitespace and case', () => { load('talk', [rows.talk.with(0, ' 00 a ')]); images(file('00 a.PNG')); strict(true); counts(1, 0); assert.equal(api.records[0].id, '00 a'); images(file('00a.png')); counts(0, 1); images(file('00 A.png')); counts(0, 1); });
check('whitespace padded 001 matches 001 filename without losing leading zeros', () => { load('talk', [rows.talk.with(0, ' 001 ')]); images(file('001.png')); strict(true); counts(1, 0); assert.equal(api.records[0].id, '001'); });
check('oversized photos retain group blocking in either mode', () => { load(); images(file('001.png'), file('extra.png', '', 10 * 1024 * 1024 + 1)); counts(0, 1); strict(true); counts(0, 1); images(file('001.png')); counts(1, 0); });
check('photos multi-file entry cannot bypass strict matching', () => { load('talk', [rows.talk.with(10, 'A/B')]); strict(true); images(file('001.png')); counts(0, 1); });
check('runtime disables strict control and photo import', () => { load(); images(file('001.png')); api.running(true); assert(api.elements['strict-images'].disabled); images(file('wrong.png')); assert.equal(api.records[0].photo.name, '001.png'); api.running(false); assert(!api.elements['strict-images'].disabled); });
check('detection switch clears images and recomputes next import', () => { strict(true); api.detect('family'); assert.equal(api.records.length, 0); api.replaceRecords(api.validateRows([rows.family], api.schemas.family)); api.assignPhotos(); api.render(); counts(0, 1); });

// Exercise real asynchronous Excel import/revision handling with isolated parse results.
load(); strict(true); images(file('001.png'));
api.elements['excel-input'].files = [{ name: 'fixture.xlsx', size: 4, arrayBuffer: async () => new ArrayBuffer(0) }];
api.parser(async () => ({ rows: [api.schemas.talk, rows.talk.with(0, '002')] }));
await api.importExcel();
check('Excel reimport reassigns photos and errors', () => { counts(0, 1); assert.equal(api.records[0].id, '002'); });
let resolveParse;
let parseEntered;
const parseStarted = new Promise(resolve => { parseEntered = resolve; });
api.parser(() => new Promise(resolve => { resolveParse = resolve; parseEntered(); }));
const pendingImport = api.importExcel();
await parseStarted;
api.detect('family');
resolveParse({ rows: [api.schemas.talk, rows.talk] });
await pendingImport;
check('stale asynchronous Excel result cannot restore previous detected type', () => { assert.equal(api.records.length, 0); });

// Defense-in-depth: start itself reruns strict checks before any operation.
load(); images(file('random.png'));
api.elements['strict-images'].checked = true;
await api.start();
check('start cannot bypass an unchecked change event and strict errors', () => { counts(0, 1); });
load('talk', [rows.talk, rows.talk.with(0, '002').with(4, '2099-01-01')]);
images(file('001.png'), file('002.png'));
api.elements['strict-images'].checked = true;
await api.start();
check('start recomputes business-error strict batch and controls before any operation', () => { counts(0, 2); assert(api.records.every(record => record.photoErrors.length)); });
console.log(JSON.stringify({ passed, schoolRequests: 0, submitCalls: 0 }));
