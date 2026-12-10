/* Local, pure preflight only. No site state, login credentials, or logging.
 * rowIndex is the original input array index (header = 0); display rowIndex + 1.
 * Results contain metadata only. Keep source rows/files separately, never log them.
 */
(function () {
  'use strict';

  const HEADERS = Object.freeze([
    '学号', '姓名', '新密码', '确认密码', '性别', '出生日期', '专业',
    '移动电话', '求职岗位', '岗位职责', '岗位要求'
  ]);
  const FIELDS = Object.freeze([
    'studentId', 'name', 'password', 'confirmation', 'gender', 'birthDate', 'major',
    'phone', 'jobTitle', 'jobDuties', 'jobRequirements'
  ]);
  const CONFIG = Object.freeze({
    education: '本科', majorPath: Object.freeze(['工学', '计算机类']),
    department: '计算机与软件学院', grade: 'preserve', classPolicy: 'unique-only',
    maxStudents: 500, maxFiles: 1000,
    // Conservative local preflight limit, NOT a verified website upload limit.
    resumeMaxBytes: 25 * 1024 * 1024,
    resumeExtensions: Object.freeze(['doc', 'docx', 'pdf'])
  });
  const MESSAGES = Object.freeze({
    INVALID_ROWS: '请导入有效的学生数据表。',
    INVALID_HEADERS: '表头必须恰好包含固定的11列，不得缺少、重复或增加列。',
    NO_STUDENTS: '表格中没有学生数据。',
    TOO_MANY_STUDENTS: '单批最多允许500名学生。',
    INVALID_ROW: '数据行格式不正确。',
    EXTRA_CELLS: '数据行包含固定11列以外的内容。',
    REQUIRED: '固定11项均为必填，请检查缺失项。',
    TEXT_REQUIRED: '请使用文本填写此项。',
    INVALID_STUDENT_ID: '学号须为6至32位数字，请使用文本保留前导零。',
    DUPLICATE_STUDENT_ID: '学号重复，必须修正后才能处理整批。',
    INVALID_GENDER: '性别只能填写男或女。',
    INVALID_BIRTH_DATE: '出生日期须为真实且非未来的YYYY-MM-DD文本日期。',
    INVALID_NOW: '日期校验基准无效，无法完成预检。',
    INVALID_PASSWORD: '新密码须至少6位，且包含英文字母和数字；不可使用占位文字。',
    PASSWORD_MISMATCH: '确认密码必须与新密码完全一致（含空格）。',
    INVALID_PHONE: '移动电话须为11位大陆手机号码。',
    SAFE_EXAMPLE: '示例行不可启动，请删除整条示例行并填写实际授权数据。',
    INVALID_FILES: '请选择有效的简历文件列表。',
    TOO_MANY_FILES: '一次最多允许选择1000个文件。',
    INVALID_MATCH_ROWS: '请先完成学生数据预检。',
    RESUME_MISSING: '根目录中缺少以完整学号命名的doc、docx或pdf简历。',
    RESUME_MULTIPLE: '同一学号有多个简历候选，不能自动任选。',
    RESUME_SIZE: '简历须为非空文件且不超过本地25MiB预检限制。',
    BATCH_BLOCKED: '整批预检未通过，不能跳过错误行执行。'
  });

  function issue(code, field) {
    return field ? { code, field, message: MESSAGES[code] } : { code, message: MESSAGES[code] };
  }

  function finish(rows, issues, extra = {}) {
    const valid = rows.length > 0 && issues.length === 0 && rows.every((row) => !row.issues.length);
    for (const row of rows) {
      row.ready = valid;
      row.code = row.issues[0]?.code || (valid ? 'READY' : 'BATCH_BLOCKED');
    }
    return { ...extra, rows, issues, total: rows.length, ready: valid ? rows.length : 0, valid };
  }

  function todayISO(now) {
    if (typeof now === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(now)) {
      return realDate(now) ? now : null;
    }
    const date = now === undefined ? new Date() : new Date(now);
    return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : null;
  }

  function realDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [year, month, day] = value.split('-').map(Number);
    if (year < 1 || month < 1 || month > 12 || day < 1) return false;
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    return day <= days[month - 1];
  }

  // No normalized secret records are returned. columns maps field names to source
  // column indices; passwords MUST be read verbatim, not trimmed, by the caller.
  function validateRows(input, { now } = {}) {
    const columns = {};
    const reject = (code) => finish([], [issue(code)], { columns });
    if (!Array.isArray(input) || !input.length) return reject('INVALID_ROWS');
    const header = input[0];
    if (!Array.isArray(header) || header.length !== HEADERS.length ||
        HEADERS.some((name) => header.filter((cell) => cell === name).length !== 1)) {
      return reject('INVALID_HEADERS');
    }
    FIELDS.forEach((field, index) => { columns[field] = header.indexOf(HEADERS[index]); });
    if (input.length - 1 > CONFIG.maxStudents) return reject('TOO_MANY_STUDENTS');
    if (input.length === 1) return reject('NO_STUDENTS');
    const today = todayISO(now);
    if (!today) return reject('INVALID_NOW');
    const rows = [];
    const ids = new Map();
    for (let rowIndex = 1; rowIndex < input.length; rowIndex += 1) {
      const source = input[rowIndex];
      const row = { rowIndex, studentId: '', safeExample: false, issues: [], ready: false };
      rows.push(row);
      if (!Array.isArray(source)) { row.issues.push(issue('INVALID_ROW')); continue; }
      if (source.length > HEADERS.length) row.issues.push(issue('EXTRA_CELLS'));
      const values = {};
      for (const field of FIELDS) {
        const value = source[columns[field]];
        // All cells must be text; do not guess/reconstruct numeric identifiers or dates.
        if (value == null || (typeof value === 'string' && !value.trim())) {
          // 出生日期与学校网页一致：可以不填；其余固定列必填。
          if (field !== 'birthDate') row.issues.push(issue('REQUIRED', field));
        } else if (typeof value !== 'string') row.issues.push(issue('TEXT_REQUIRED', field));
        values[field] = typeof value === 'string' ? value : '';
      }
      const id = values.studentId.trim();
      const phone = values.phone.trim();
      if (/^\d{6,32}$/.test(id)) {
        row.studentId = id;
        if (!ids.has(id)) ids.set(id, []);
        ids.get(id).push(row);
      } else row.issues.push(issue('INVALID_STUDENT_ID', 'studentId'));
      if (!['男', '女'].includes(values.gender)) row.issues.push(issue('INVALID_GENDER', 'gender'));
      if (values.birthDate && (!realDate(values.birthDate) || values.birthDate > today)) {
        row.issues.push(issue('INVALID_BIRTH_DATE', 'birthDate'));
      }
      if (values.password.length < 6 || !/[A-Za-z]/.test(values.password) ||
          !/[0-9]/.test(values.password) || /请填写|占位|示例/.test(values.password)) {
        row.issues.push(issue('INVALID_PASSWORD', 'password'));
      }
      if (values.password !== values.confirmation) row.issues.push(issue('PASSWORD_MISMATCH', 'confirmation'));
      if (!/^1[3-9]\d{9}$/.test(phone)) row.issues.push(issue('INVALID_PHONE', 'phone'));
      row.safeExample = /^0+$/.test(id) || /^0+$/.test(phone) ||
        values.name.trim() === '示例学生' || values.major.trim() === '示例专业';
      if (row.safeExample) row.issues.push(issue('SAFE_EXAMPLE'));
    }
    for (const group of ids.values()) {
      if (group.length > 1) group.forEach((row) => row.issues.push(issue('DUPLICATE_STUDENT_ID', 'studentId')));
    }
    return finish(rows, [], { columns });
  }

  // Accept validateRows(...).rows and Array/FileList of File or metadata fakes.
  // fileIndex refers to the original files collection; never expose filenames or
  // File objects in diagnostics. Only immediate children of a selected folder count.
  function matchResumes(inputRows, files) {
    const stats = { files: 0, rootFiles: 0, nestedFiles: 0, unrelatedFiles: 0, matched: 0 };
    const reject = (code) => finish([], [issue(code)], { stats });
    if (!Array.isArray(inputRows) || !inputRows.length) return reject('INVALID_MATCH_ROWS');
    if (inputRows.length > CONFIG.maxStudents) return reject('TOO_MANY_STUDENTS');
    const rows = inputRows.map((row, index) => {
      const goodId = typeof row?.studentId === 'string' && /^\d{6,32}$/.test(row.studentId);
      return {
        rowIndex: Number.isInteger(row?.rowIndex) && row.rowIndex > 0 ? row.rowIndex : index + 1,
        studentId: goodId ? row.studentId : '', safeExample: row?.safeExample === true,
        issues: row?.ready === true && goodId && row?.safeExample !== true ? [] : [issue('INVALID_MATCH_ROWS')],
        ready: false, fileIndex: null
      };
    });
    if (!files || !Number.isSafeInteger(files.length) || files.length < 0) {
      return finish(rows, [issue('INVALID_FILES')], { stats });
    }
    stats.files = files.length;
    if (files.length > CONFIG.maxFiles) return finish(rows, [issue('TOO_MANY_FILES')], { stats });
    const candidates = new Map(rows.filter((row) => row.studentId).map((row) => [row.studentId, []]));
    const groups = new Map();
    for (const row of rows) {
      if (!groups.has(row.studentId)) groups.set(row.studentId, []);
      groups.get(row.studentId).push(row);
    }
    for (const group of groups.values()) {
      if (group.length > 1) group.forEach((row) => row.issues.push(issue('DUPLICATE_STUDENT_ID', 'studentId')));
    }
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      const name = typeof file?.name === 'string' ? file.name : '';
      const path = typeof file?.webkitRelativePath === 'string' ? file.webkitRelativePath : '';
      const parts = path ? path.split('/') : [name];
      if (parts.length > 2) { stats.nestedFiles += 1; continue; }
      if (!name || /[\\/\u0000]/.test(name) || parts.some((part) => !part || part === '.' || part === '..') ||
          parts[parts.length - 1] !== name || parts.some((part) => /[\\\u0000]/.test(part))) {
        stats.unrelatedFiles += 1; continue;
      }
      stats.rootFiles += 1;
      const match = /^(\d{6,32})\.(doc|docx|pdf)$/i.exec(name);
      if (!match || !candidates.has(match[1])) { stats.unrelatedFiles += 1; continue; }
      candidates.get(match[1]).push({ index, size: file.size });
    }
    for (const row of rows) {
      const matches = candidates.get(row.studentId) || [];
      if (!matches.length) row.issues.push(issue('RESUME_MISSING'));
      else if (matches.length !== 1) row.issues.push(issue('RESUME_MULTIPLE'));
      else if (!Number.isSafeInteger(matches[0].size) || matches[0].size <= 0 || matches[0].size > CONFIG.resumeMaxBytes) {
        row.issues.push(issue('RESUME_SIZE'));
      } else {
        row.fileIndex = matches[0].index;
        stats.matched += 1;
      }
    }
    return finish(rows, [], { stats });
  }

  globalThis.CareerSkySchema = Object.freeze({ HEADERS, FIELDS, CONFIG, validateRows, matchResumes });
}());
