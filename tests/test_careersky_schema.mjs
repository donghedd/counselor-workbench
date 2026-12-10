// Synthetic local-only fixtures. No browser, site, account operations, or PII logs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const context = vm.createContext({ console: {
  log() { throw Error('Unexpected logging'); }, warn() { throw Error('Unexpected logging'); },
  error() { throw Error('Unexpected logging'); }
} });
const source = fs.readFileSync(new URL('../extensions/careersky-filler/schema.js', import.meta.url), 'utf8');
vm.runInContext(source, context);
const api = context.CareerSkySchema;
const headers = [...api.HEADERS];
const now = '2026-12-09';
const sample = () => ['00123456', '合成测试甲', 'Synthetic7!', 'Synthetic7!', '女', '2000-02-29',
  '合成专业（仅测试）', '13900000001', '合成岗位', '合成职责', '合成要求'];
const set = (row, field, value) => row.map((cell, index) => index === headers.indexOf(field) ? value : cell);
const validate = (...rows) => api.validateRows([headers, ...rows], { now });
const codes = (row) => row.issues.map((item) => item.code);
const has = (result, code) => result.issues.some((item) => item.code === code) ||
  result.rows.some((row) => codes(row).includes(code));
const file = (name = '00123456.docx', webkitRelativePath = '', size = 1) =>
  ({ name, webkitRelativePath, size, type: '' });
const match = (...files) => api.matchResumes(validate(sample()).rows, files);
let passed = 0;
const check = (label, run) => { run(); passed += 1; console.log('PASS', label); };

check('fixed headers, policy and global API contain no login or challenge defaults', () => {
  assert.equal(headers.join('|'), '学号|姓名|新密码|确认密码|性别|出生日期|专业|移动电话|求职岗位|岗位职责|岗位要求');
  assert.equal(headers.length, 11);
  assert.equal(api.CONFIG.education, '本科');
  assert.equal(api.CONFIG.majorPath.join('/'), '工学/计算机类');
  assert.equal(api.CONFIG.department, '计算机与软件学院');
  assert.equal(api.CONFIG.grade, 'preserve');
  assert.equal(api.CONFIG.classPolicy, 'unique-only');
  assert.equal(Object.isFrozen(api.CONFIG.majorPath), true);
  assert.equal(/login|initial|captcha|otp/i.test(JSON.stringify(api.CONFIG)), false);
});

check('valid synthetic row has metadata only and does not mutate source', () => {
  const input = [headers, sample()];
  const before = JSON.stringify(input);
  const result = api.validateRows(input, { now });
  assert.equal(result.ready, 1);
  assert.equal(result.valid, true);
  assert.equal(result.rows[0].rowIndex, 1);
  assert.equal(result.rows[0].code, 'READY');
  assert.equal(JSON.stringify(input) === before, true);
  assert.equal(JSON.stringify(result).includes(input[1][2]), false);
  assert.equal(JSON.stringify(result).includes(input[1][7]), false);
  assert.equal(JSON.stringify(result).includes(input[1][1]), false);
});

check('header names allow reordered columns but reject missing duplicate and extra columns', () => {
  const order = [10, 2, 0, 4, 7, 1, 3, 8, 6, 5, 9];
  const result = api.validateRows([order.map((i) => headers[i]), order.map((i) => sample()[i])], { now });
  assert.equal(result.ready, 1);
  assert.equal(result.columns.studentId, 2);
  assert.equal(result.columns.password, 1);
  for (const bad of [headers.slice(1), [...headers, '验证码'], headers.map((h, i) => i === 1 ? '学号' : h),
    headers.map((h, i) => i === 0 ? ' 学号 ' : h)]) {
    const rejected = api.validateRows([bad, sample()], { now });
    assert.equal(has(rejected, 'INVALID_HEADERS'), true);
    assert.equal(rejected.ready, 0);
  }
});

check('frozen-template example is recognized and never ready', () => {
  const example = ['000000000000', '示例学生', '请填写新密码', '请填写新密码', '男', '1999-01-01',
    '示例专业', '00000000000', '示例求职岗位',
    '示例岗位职责（必须删除整条示例行；示例不可启动填报）', '示例岗位要求（仅演示格式，不可提交）'];
  const result = validate(example);
  assert.equal(result.ready, 0);
  assert.equal(result.rows[0].safeExample, true);
  assert.equal(has(result, 'SAFE_EXAMPLE'), true);
  assert.equal(has(result, 'INVALID_PASSWORD'), true);
  for (const [field, value] of [['学号', '000000'], ['移动电话', '00000000000'], ['姓名', '示例学生'], ['专业', '示例专业']]) {
    assert.equal(validate(set(sample(), field, value)).rows[0].safeExample, true);
  }
});

check('every required field is required; birth date may be blank; malformed or extra cells fail closed', () => {
  for (const header of headers) {
    // 出生日期与学校网页一致，允许留空（网页上没有红色星号）。
    if (header === '出生日期') continue;
    const result = validate(set(sample(), header, ' \t '));
    assert.equal(has(result, 'REQUIRED'), true);
    assert.equal(result.ready, 0);
  }
  const blankBirth = validate(set(sample(), '出生日期', ''));
  assert.equal(blankBirth.valid, true);
  assert.equal(blankBirth.ready, 1);
  for (const input of [null, {}, []]) assert.equal(api.validateRows(input, { now }).ready, 0);
  assert.equal(has(api.validateRows([headers], { now }), 'NO_STUDENTS'), true);
  assert.equal(has(validate(null), 'INVALID_ROW'), true);
  assert.equal(has(validate([...sample(), 'extra']), 'EXTRA_CELLS'), true);
  assert.equal(validate([]).ready, 0);
  assert.equal(has(validate(set(sample(), '学号', 123456)), 'TEXT_REQUIRED'), true);
});

check('strict dates reject serials decimals impossible leap dates and future dates', () => {
  for (const value of [45293, 45293.5, '45293', '45293.5', '2000-02-29.0', '2026/01/01',
    '2001-02-29', '1900-02-29', '2000-04-31', '0000-01-01', '2026-12-10', ' 2000-02-29 ']) {
    const result = validate(set(sample(), '出生日期', value));
    assert.equal(result.ready, 0);
    // 非文本单元格先报 TEXT_REQUIRED，文本但非法日期才报 INVALID_BIRTH_DATE。
    assert.equal(has(result, 'INVALID_BIRTH_DATE') || has(result, 'TEXT_REQUIRED'), true);
  }
  for (const value of ['2000-02-29', '2004-02-29', '2026-12-09', '0001-01-01']) {
    assert.equal(validate(set(sample(), '出生日期', value)).ready, 1);
  }
  assert.equal(api.validateRows([headers, sample()], { now: new Date('2026-12-09T00:00:00Z') }).ready, 1);
  assert.equal(has(api.validateRows([headers, sample()], { now: '2026-02-30' }), 'INVALID_NOW'), true);
});

check('passwords are verbatim and confirmation is exact', () => {
  const row = sample();
  row[2] = row[3] = '  Synthetic7!  ';
  const before = row[2];
  assert.equal(validate(row).ready, 1);
  assert.equal(row[2] === before, true);
  row[3] = row[2].trim();
  assert.equal(has(validate(row), 'PASSWORD_MISMATCH'), true);
  for (const value of ['abc12', 'abcdef', '123456', '请填写新密码', '示例Ab123', '占位Ab123']) {
    const bad = sample(); bad[2] = bad[3] = value;
    assert.equal(has(validate(bad), 'INVALID_PASSWORD'), true);
  }
  const six = sample(); six[2] = six[3] = 'Ab1234';
  assert.equal(validate(six).ready, 1);
});

check('phone boundaries reject global prefixes wrong length and invalid mainland prefix', () => {
  for (const phone of ['12900000001', '1390000000', '139000000001', '+8613900000001', '139 00000001', '０１３９０００００００']) {
    assert.equal(has(validate(set(sample(), '移动电话', phone)), 'INVALID_PHONE'), true);
  }
  for (const phone of [' 13900000001\t', '19900000001', '13000000001']) {
    assert.equal(validate(set(sample(), '移动电话', phone)).ready, 1);
  }
});

check('student IDs trim edges preserve zeros and use exact numeric text', () => {
  assert.equal(validate(set(sample(), '学号', '\t00123456 ')).rows[0].studentId === '00123456', true);
  assert.equal(validate(set(sample(), '学号', '0'.repeat(31) + '1')).ready, 1);
  for (const id of ['12345', '1'.repeat(33), '12 3456', '1.23456E+6', '123456.0', 'ABC123456']) {
    assert.equal(has(validate(set(sample(), '学号', id)), 'INVALID_STUDENT_ID'), true);
  }
  const result = validate(sample(), set(sample(), '学号', ' 00123456 '));
  assert.equal(result.ready, 0);
  assert.equal(result.rows.every((row) => codes(row).includes('DUPLICATE_STUDENT_ID')), true);
  assert.equal(validate(set(sample(), '学号', '00123456'), set(sample(), '学号', '123456')).ready, 2);
});

check('major is nonempty exact text without guessed option list; gender exact', () => {
  assert.equal(validate(set(sample(), '专业', '任意现场精确选项')).ready, 1);
  assert.equal(validate(set(sample(), '专业', ' 现场精确文本 ')).ready, 1);
  for (const gender of ['男 ', 'M', '其他']) assert.equal(has(validate(set(sample(), '性别', gender)), 'INVALID_GENDER'), true);
});

check('one bad row blocks every row and errors never embed raw values', () => {
  const row = set(sample(), '学号', '00123457'); row[3] = 'Different9!'; row[7] = '+8613900000001';
  const result = validate(sample(), row);
  assert.equal(result.ready, 0);
  assert.equal(result.rows.every((entry) => entry.ready === false), true);
  assert.equal(result.rows[0].code, 'BATCH_BLOCKED');
  const encoded = JSON.stringify(result);
  for (const value of [row[2], row[3], row[7]]) assert.equal(encoded.includes(value), false);
  assert.equal(has(api.validateRows([headers, ...Array(501).fill(sample())], { now }), 'TOO_MANY_STUDENTS'), true);
  const many = Array.from({ length: 500 }, (_, i) => set(sample(), '学号', String(i + 100000)));
  assert.equal(validate(...many).ready, 500);
});

check('resume exact stem and extension match root and selected-folder children', () => {
  for (const ext of ['doc', 'DOCX', 'Pdf']) {
    const result = match(file(`00123456.${ext}`));
    assert.equal(result.ready, 1); assert.equal(result.rows[0].fileIndex, 0);
  }
  assert.equal(match(file('00123456.pdf', 'folder/00123456.pdf')).ready, 1);
  assert.equal(match(file('合成测试甲.pdf'), file('00123456-name.pdf'), file('123456.docx')).ready, 0);
  assert.equal(match(file('00123456.docx.exe')).ready, 0);
});

check('missing nested and repeated resumes never select randomly', () => {
  assert.equal(has(match(), 'RESUME_MISSING'), true);
  const nested = match(file('00123456.docx', 'folder/sub/00123456.docx'));
  assert.equal(has(nested, 'RESUME_MISSING'), true);
  assert.equal(nested.stats.nestedFiles, 1);
  for (const files of [[file(), file()], [file(), file('00123456.pdf')],
    [file('00123456.pdf', 'folder/00123456.pdf'), file('00123456.pdf', 'folder/00123456.pdf')]]) {
    const result = match(...files);
    assert.equal(has(result, 'RESUME_MULTIPLE'), true);
    assert.equal(result.rows[0].fileIndex, null);
    assert.equal(result.ready, 0);
  }
  assert.equal(match(file(), file('00123456.pdf', 'folder/sub/00123456.pdf')).ready, 1);
});

check('unrelated files including duplicate unrelated stems do not block valid match', () => {
  const result = match(file('99999999.pdf'), file(), file('99999999.pdf'), file('notes.txt', '', 999999999));
  assert.equal(result.ready, 1);
  assert.equal(result.rows[0].fileIndex, 1);
  assert.equal(result.stats.unrelatedFiles, 3);
  assert.equal(result.stats.files, 4);
  assert.equal(JSON.stringify(result).includes('.docx'), false);
  assert.equal(JSON.stringify(result).includes('webkitRelativePath'), false);
});

check('resume size and selection limits are bounded including FileList-shaped input', () => {
  for (const size of [0, -1, 1.5, undefined, NaN, api.CONFIG.resumeMaxBytes + 1]) {
    const candidate = file(); candidate.size = size;
    assert.equal(has(match(candidate), 'RESUME_SIZE'), true);
  }
  assert.equal(match(file('00123456.docx', '', api.CONFIG.resumeMaxBytes)).ready, 1);
  const files = Array.from({ length: 1000 }, () => file('unrelated.txt'));
  files[17] = file();
  assert.equal(api.matchResumes(validate(sample()).rows, files).ready, 1);
  files.push(file('unrelated.txt'));
  assert.equal(has(api.matchResumes(validate(sample()).rows, files), 'TOO_MANY_FILES'), true);
  assert.equal(api.matchResumes(validate(sample()).rows, { 0: file(), length: 1 }).ready, 1);
  assert.equal(has(api.matchResumes(validate(sample()).rows, null), 'INVALID_FILES'), true);
  assert.equal(has(api.matchResumes(Array(501).fill({}), []), 'TOO_MANY_STUDENTS'), true);
});

check('resume preflight retains all-or-none schema gating and duplicate protection', () => {
  const input = validate(sample(), set(sample(), '学号', '00123457'));
  const result = api.matchResumes(input.rows, [file()]);
  assert.equal(result.ready, 0);
  assert.equal(result.rows.every((row) => !row.ready), true);
  assert.equal(result.rows[0].code, 'BATCH_BLOCKED');
  const invalid = validate(set(sample(), '出生日期', 'tomorrow'));
  assert.equal(api.matchResumes(invalid.rows, [file()]).ready, 0);
  assert.equal(has(api.matchResumes([...input.rows, input.rows[0]], [file()]), 'DUPLICATE_STUDENT_ID'), true);
  assert.equal(has(api.matchResumes([], []), 'INVALID_MATCH_ROWS'), true);
});

console.log(`CareerSky schema: ${passed} focused checks passed (synthetic fixtures only).`);
