/* Side-panel orchestrator. Secrets and file bytes stay in this page's memory:
 * they are never written to storage, never logged, and never echoed to results.
 * Every write goes through bg.js, which enforces run/tab/student/actionId and a
 * cross-run journal. This file never retries a write by itself.
 */
(function () {
  'use strict';

  const INITIAL_PASSWORD = 'SWPU123456';
  const TEMPLATE_FILE = 'template.xlsx';
  const TEMPLATE_NAME = '就业信息网批量填写模板.xlsx';
  const EXPORT_TEMPLATE = '行政总裁';
  const POLL_MS = 700;
  const LIMITS = { login: 30000, registerSubmit: 60000, jobStep: 30000, uploadModal: 30000,
    parse: 240000, optimize: 90000, exportModal: 20000, exportFile: 180000, home: 25000, logout: 25000 };

  const byId = (id) => document.getElementById(id);
  const ui = {
    page: byId('cs-page'), student: byId('cs-student'), stage: byId('cs-stage'),
    template: byId('cs-template'), excel: byId('cs-excel'), resumes: byId('cs-resumes'),
    importStatus: byId('cs-import-status'), preflight: byId('cs-preflight'), errors: byId('cs-errors'),
    authorized: byId('cs-authorized'), start: byId('cs-start'), stop: byId('cs-stop'),
    count: byId('cs-count'), progress: byId('cs-progress'), progressText: byId('cs-progress-text'),
    status: byId('cs-status'), captchaCard: byId('cs-captcha-card'), captchaDone: byId('cs-captcha-done'),
    smsCard: byId('cs-sms-card'), smsCode: byId('cs-sms-code'), smsReuse: byId('cs-sms-reuse'),
    smsContinue: byId('cs-sms-continue'), results: byId('cs-results'), log: byId('cs-log')
  };

  const state = {
    rawRows: null, validation: null, files: [], matches: null,
    runId: null, tabId: null, running: false, stopRequested: false,
    total: 0, done: 0, smsReusable: '', gate: null
  };

  function uuid() { return crypto.randomUUID(); }

  function log(text) {
    const item = document.createElement('li');
    item.textContent = `${new Date().toLocaleTimeString()} ${text}`;
    ui.log.prepend(item);
    while (ui.log.children.length > 200) ui.log.lastElementChild.remove();
  }

  function setStatus(text) { ui.status.textContent = text; }
  function setStage(text) { ui.stage.textContent = text; }
  function setPage(text) { ui.page.textContent = text; }

  function progress(done, total) {
    ui.count.textContent = `已完成 ${done} / ${total}`;
    ui.progress.max = Math.max(total, 1);
    ui.progress.value = done;
    ui.progressText.textContent = total ? `${Math.round((done / total) * 100)}%` : '尚未开始';
  }

  function addResult(studentId, name, stage, code) {
    const row = document.createElement('tr');
    const who = document.createElement('td');
    who.textContent = name ? `${studentId} ${name}` : studentId;
    const stageCell = document.createElement('td');
    stageCell.textContent = stage;
    const codeCell = document.createElement('td');
    codeCell.textContent = code;
    row.append(who, stageCell, codeCell);
    ui.results.prepend(row);
    while (ui.results.children.length > 600) ui.results.lastElementChild.remove();
  }

  function renderErrors(list) {
    ui.errors.replaceChildren();
    for (const item of list.slice(0, 60)) {
      const li = document.createElement('li');
      li.textContent = item;
      ui.errors.append(li);
    }
  }

  function refreshGating() {
    const ready = Boolean(state.matches && state.matches.ready && state.validation && state.validation.valid);
    ui.preflight.disabled = !(state.rawRows && state.files.length);
    ui.start.disabled = !(ready && ui.authorized.checked && !state.running);
    if (!state.running) ui.stop.disabled = true;
    return ready;
  }

  // ---- RPC ----------------------------------------------------------------
  function command(op, args = {}, extra = {}) {
    const message = { type: 'careersky:command', op, args, ...extra };
    if (state.tabId !== null) message.tabId = state.tabId;
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: { code: 'EXTENSION_UNAVAILABLE' } });
            return;
          }
          resolve(response && typeof response === 'object' ? response : { ok: false, error: { code: 'NO_RESPONSE' } });
        });
      } catch (_) {
        resolve({ ok: false, error: { code: 'EXTENSION_UNAVAILABLE' } });
      }
    });
  }

  function write(op, args, extra = {}) {
    return command(op, args, { runId: state.runId, actionId: uuid(), ...extra });
  }

  // Codes that simply mean "the page is between states" and are worth polling
  // through. Any other failure is thrown immediately: no silent waiting on a
  // rejected or duplicated write.
  const TRANSIENT = new Set(['UNKNOWN_ROUTE', 'TAB_NAVIGATING', 'INVALID_PAGE_RESPONSE',
    'EXECUTION_UNKNOWN', 'PAGE_NOT_READY', 'WRONG_PAGE', 'TAB_NOT_FOUND']);

  async function until(operation, predicate, timeout, label) {
    const deadline = Date.now() + timeout;
    let last = null;
    while (Date.now() < deadline) {
      if (state.stopRequested) throw Object.assign(new Error('STOPPED'), { code: 'STOPPED' });
      const value = await operation();
      if (value && value.ok) {
        last = value.data;
        if (predicate(last)) return last;
      } else if (value && value.error) {
        last = value.error.code;
        if (!TRANSIENT.has(value.error.code)) throw fail(value.error.code, label);
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    throw Object.assign(new Error(label), { code: 'TIMEOUT', stage: label, detail: last });
  }

  function fail(code, stage) {
    return Object.assign(new Error(code), { code, stage });
  }

  // ---- Gates --------------------------------------------------------------
  function waitForGate(which) {
    ui.captchaCard.hidden = which !== 'captcha';
    ui.smsCard.hidden = which !== 'sms';
    ui.captchaDone.disabled = which !== 'captcha';
    ui.smsContinue.disabled = which !== 'sms';
    return new Promise((resolve) => { state.gate = resolve; });
  }

  async function captchaGate() {
    setStage('等待图片验证码');
    setStatus('请在网页输入图片验证码，然后点“已输入完成”。');
    await waitForGate('captcha');
    ui.captchaCard.hidden = true;
    ui.captchaDone.disabled = true;
  }

  async function smsGate(studentId, phone) {
    setStage('等待短信验证');
    if (state.smsReusable) ui.smsCode.value = state.smsReusable;
    else ui.smsCode.value = '';
    setStatus('请在网页点“获取验证码”，填入短信验证码并提交；完成后点“使用验证码继续”。');
    await waitForGate('sms');
    const code = ui.smsCode.value.trim();
    if (ui.smsReuse.checked && code) state.smsReusable = code;
    ui.smsCard.hidden = true;
    ui.smsContinue.disabled = true;
    if (code && code !== state.smsReusable) {
      const sent = await write('phoneSubmit', { studentId, phone, otp: code });
      if (!sent.ok) throw fail(sent.error.code, '短信验证码提交');
    }
    return code;
  }

  function bindGateButtons() {
    ui.captchaDone.addEventListener('click', () => { if (state.gate) { const g = state.gate; state.gate = null; g(); } });
    ui.smsContinue.addEventListener('click', () => { if (state.gate) { const g = state.gate; state.gate = null; g(); } });
  }

  // ---- Files --------------------------------------------------------------
  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(fail('RESUME_READ_FAILED'));
      reader.onload = () => {
        const result = String(reader.result || '');
        const comma = result.indexOf(',');
        if (comma < 0) { reject(fail('RESUME_READ_FAILED')); return; }
        resolve(result.slice(comma + 1));
      };
      reader.readAsDataURL(file);
    });
  }

  function resumeType(fileName) {
    return /\.pdf$/i.test(fileName)
      ? 'application/pdf'
      : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }

  // ---- Import -------------------------------------------------------------
  async function readExcel(file) {
    const buffer = await file.arrayBuffer();
    const parsed = window.CareerSkyXlsx.parseXlsx(buffer);
    const sheet = parsed.rows || parsed;
    return sheet;
  }

  function collectIssues(validation) {
    const out = [];
    if (!validation.valid) {
      for (const issue of validation.issues) out.push(issue.message);
      if (!validation.issues.length) out.push('整批预检未通过。');
    }
    for (const row of validation.rows) {
      if (!row.issues.length) continue;
      const who = row.studentId || `第 ${row.rowIndex + 1} 行`;
      for (const issue of row.issues) out.push(`${who}：${issue.message}`);
    }
    return out;
  }

  async function preflight() {
    renderErrors([]);
    if (!state.rawRows || !state.files.length) { setStatus('请先选择表格与简历文件夹。'); return; }
    const validation = window.CareerSkySchema.validateRows(state.rawRows, { now: new Date() });
    let matches;
    try {
      matches = window.CareerSkySchema.matchResumes(validation.rows, state.files);
    } catch (error) {
      matches = { ready: false, issues: [{ message: '简历匹配失败，请检查文件夹。' }] };
    }
    state.validation = validation;
    state.matches = matches;
    const resumes = (matches.issues || []).map((issue) => issue.message || issue);
    const issues = [...collectIssues(validation), ...resumes];
    renderErrors(issues);
    ui.importStatus.textContent = validation.valid && matches.ready
      ? `预检通过：${validation.total} 名学生，简历匹配 ${matches.stats ? matches.stats.matched : validation.total} 个。`
      : `预检未通过：${issues.length} 个问题，整批不会执行。`;
    refreshGating();
    log(validation.valid && matches.ready ? '预检通过' : '预检未通过');
  }

  // ---- Stages -------------------------------------------------------------
  async function waitLoginResult(studentId) {
    let last = null;
    const deadline = Date.now() + LIMITS.login;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      const inspected = await command('inspect', { studentId });
      if (!inspected.ok) { last = inspected.error.code; continue; }
      const value = inspected.data;
      if (value.kind !== 'login') return value;
      if (value.loginError) return value;
      last = 'login';
    }
    return { kind: 'login', loginError: null, stalled: true, last };
  }

  async function login(studentId) {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const inspected = await command('inspect', { studentId });
      if (!inspected.ok) throw fail(inspected.error.code, '登录前检查');
      if (inspected.data.kind === 'register') return;
      if (inspected.data.kind !== 'login') throw fail('PAGE_UNKNOWN', '登录前检查');

      const prefilled = await write('loginPrefill', { studentId });
      if (!prefilled.ok) throw fail(prefilled.error.code, '登录预填');
      await captchaGate();
      const submitted = await write('loginSubmit', { studentId });
      if (!submitted.ok) throw fail(submitted.error.code, '提交登录');

      const result = await waitLoginResult(studentId);
      if (result.kind !== 'login') return;
      if (result.loginError === 'credentials') throw fail('LOGIN_CREDENTIALS_REJECTED', '登录');
      if (result.loginError === 'captcha') {
        if (attempt === 3) throw fail('CAPTCHA_ATTEMPTS_EXCEEDED', '登录');
        const rearm = await write('rearmLogin', { studentId });
        if (!rearm.ok) throw fail(rearm.error.code, '验证码重试');
        setStatus('图片验证码未通过，请重新输入。');
        continue;
      }
      throw fail('LOGIN_UNCONFIRMED', '登录');
    }
  }

  async function register(studentId, fields) {
    const inspected = await command('inspect', { studentId });
    if (!inspected.ok) throw fail(inspected.error.code, '注册前检查');
    if (inspected.data.kind !== 'register') throw fail('WRONG_PAGE', '注册前检查');

    const basics = await write('registerBasics', {
      studentId, name: fields.name, password: fields.password,
      confirmation: fields.confirmation, gender: fields.gender, phone: fields.phone
    });
    if (!basics.ok) throw fail(basics.error.code, '填写基本信息');

    const birth = fields.birthDate && fields.birthDate.trim()
      ? await write('setBirthDate', { studentId, birthDate: fields.birthDate })
      : { ok: true, data: { readback: true } };
    if (!birth.ok) throw fail(birth.error.code, '填写出生日期');

    const selections = await write('registerSelections', { studentId, major: fields.major });
    if (!selections.ok) throw fail(selections.error.code, '选择院系专业');
    const classSelection = selections.data.classSelection;

    if (inspected.data.phoneVerified !== true) {
      const opened = await write('phoneOpen', { studentId, phone: fields.phone });
      if (!opened.ok) throw fail(opened.error.code, '打开手机验证');
      await smsGate(studentId, fields.phone);
      const verified = await until(
        () => command('inspect', { studentId }),
        (value) => value.phoneVerified === true,
        300000, '手机号验证未完成'
      );
      if (!verified) throw fail('PHONE_NOT_VERIFIED', '手机号验证');
    }

    const submitted = await write('registerSubmit', {
      studentId, name: fields.name, password: fields.password, confirmation: fields.confirmation,
      gender: fields.gender, phone: fields.phone, birthDate: fields.birthDate,
      major: fields.major, classSelection
    });
    if (!submitted.ok) throw fail(submitted.error.code, '提交注册');

    await until(() => command('resumeState', {}), (value) => value.route !== '/jixun/UserInfo/RegisterUser',
      LIMITS.registerSubmit, '注册提交未跳转');
  }

  async function skipWechatIfNeeded() {
    const snapshot = await command('resumeState', {});
    if (!snapshot.ok) return;
    if (snapshot.data.route !== '/jixun/UserInfo/BindWx') return;
    const skipped = await write('skipWechat', { studentId: state.currentId });
    if (!skipped.ok) throw fail(skipped.error.code, '跳过微信绑定');
    await until(() => command('resumeState', {}),
      (value) => value.route !== '/jixun/UserInfo/BindWx', LIMITS.home, '跳过微信绑定未跳转');
  }

  async function resumeFlow(studentId, match) {
    const opened = await write('resumeOpen', { studentId });
    if (!opened.ok && opened.error.code !== 'UNSUPPORTED_OPERATION') throw fail(opened.error.code, '打开简历优化');
    await until(() => command('resumeState', {}), (value) => value.jobStepReady === true, LIMITS.jobStep, '简历岗位页未就绪');

    const fields = state.fields;
    const filled = await write('jobFill', {
      studentId, jobTitle: fields.jobTitle,
      responsibilities: fields.jobDuties, requirements: fields.jobRequirements
    });
    if (!filled.ok) throw fail(filled.error.code, '填写求职岗位');

    await until(() => command('resumeState', {}),
      (value) => value.fileInputPresent === true || value.uploadModal === true, LIMITS.uploadModal, '上传入口未出现');

    const base64 = await fileToBase64(match.file);
    setStage('上传简历');
    const attached = await write('attachResume', { studentId }, { resumeBase64: base64 });
    if (!attached.ok) throw fail(attached.error.code, '上传简历');

    setStage('等待简历解析');
    await until(() => command('resumeState', {}), (value) => value.step === 4, LIMITS.parse, '简历解析超时');

    setStage('AI 简历优化');
    const optimized = await write('aiOptimize', { studentId });
    if (!optimized.ok) throw fail(optimized.error.code, 'AI 简历优化');
    await new Promise((resolve) => setTimeout(resolve, 4000));

    const saved = await write('resumeSave', { studentId });
    if (!saved.ok) throw fail(saved.error.code, '保存简历');

    setStage('导出简历');
    const openedExport = await write('exportOpen', { studentId });
    if (!openedExport.ok) throw fail(openedExport.error.code, '打开导出');
    await until(() => command('resumeState', {}), (value) => value.exportModal === true, LIMITS.exportModal, '导出弹窗未出现');

    const chosen = await write('exportChoose', { studentId });
    if (!chosen.ok) throw fail(chosen.error.code, '选择模板导出');
    await waitExportFile(studentId);

    setStage('返回首页');
    const home = await write('goHome', { studentId });
    if (!home.ok) throw fail(home.error.code, '返回首页');
    await until(() => command('resumeState', {}), (value) => value.route === '/jixun/Account/Default', LIMITS.home, '未返回首页');

    setStage('退出登录');
    const out = await write('logout', { studentId });
    if (!out.ok) throw fail(out.error.code, '退出登录');
    await until(() => command('resumeState', {}), (value) => value.loggedOut === true, LIMITS.logout, '退出未确认');
  }

  async function waitExportFile(studentId) {
    const deadline = Date.now() + LIMITS.exportFile;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const found = await new Promise((resolve) => {
        try {
          chrome.downloads.search({ limit: 20, orderBy: ['-startTime'] }, (items) => {
            if (chrome.runtime.lastError || !Array.isArray(items)) { resolve(null); return; }
            resolve(items.find((item) =>
              typeof item.filename === 'string' &&
              item.filename.includes(`简历导出`) &&
              (item.filename.endsWith('.docx') || item.filename.endsWith('.pdf')) &&
              item.filename.includes(studentId) &&
              (item.state === 'complete' || item.state === 'in_progress')) || null);
          });
        } catch (_) { resolve(null); }
      });
      if (found && found.state === 'complete') return found;
    }
    throw fail('EXPORT_FILE_UNCONFIRMED', '导出文件未确认');
  }

  // ---- Batch --------------------------------------------------------------
  function rowFields(rowIndex) {
    const columns = state.validation.columns;
    const raw = state.rawRows[rowIndex];
    const text = (field) => {
      const value = raw[columns[field]];
      return typeof value === 'string' ? value : '';
    };
    return {
      studentId: text('studentId').trim(),
      name: text('name'),
      password: text('password'),
      confirmation: text('confirmation'),
      gender: text('gender'),
      birthDate: text('birthDate'),
      major: text('major'),
      phone: text('phone').trim(),
      jobTitle: text('jobTitle'),
      jobDuties: text('jobDuties'),
      jobRequirements: text('jobRequirements')
    };
  }

  async function runBatch() {
    state.running = true;
    state.stopRequested = false;
    state.done = 0;
    ui.start.disabled = true;
    ui.stop.disabled = false;
    ui.authorized.disabled = true;
    ui.excel.disabled = true;
    ui.resumes.disabled = true;
    ui.preflight.disabled = true;
    progress(0, state.total);
    log('开始批量处理');

    try {
      const bound = await command('bind', {});
      if (!bound.ok) throw fail(bound.error.code, '绑定页面');
      state.tabId = bound.data.tabId;
      setPage(bound.data.path);
      state.runId = uuid();
      const started = await command('startRun', {}, { runId: state.runId, tabId: state.tabId });
      if (!started.ok) throw fail(started.error.code, '启动批次');

      for (const meta of state.matches.rows) {
        if (state.stopRequested) break;
        const fields = rowFields(meta.rowIndex);
        state.currentId = fields.studentId;
        state.fields = fields;
        // Tell the relay which student owns the next download filename.
        const active = await command('setActiveStudent', { studentId: fields.studentId }, { runId: state.runId });
        if (!active.ok) throw fail(active.error.code, '标记当前学生');
        ui.student.textContent = `${fields.studentId} ${fields.name}`;
        setStage('登录');
        setStatus(`正在处理 ${fields.studentId}`);

        try {
          await login(fields.studentId);
          await register(fields.studentId, fields);
          await skipWechatIfNeeded();
          const file = Number.isInteger(meta.fileIndex) ? state.files[meta.fileIndex] : null;
          if (!file) throw fail('RESUME_MISSING', '简历匹配');
          await resumeFlow(fields.studentId, { file });
          state.done += 1;
          progress(state.done, state.total);
          addResult(fields.studentId, fields.name, '完成', 'DONE');
          log(`${fields.studentId} 完成`);
        } catch (error) {
          if (error && error.code === 'STOPPED') {
            addResult(fields.studentId, fields.name, error.stage || '已停止', 'STOPPED');
            log(`${fields.studentId} 已停止`);
            break;
          }
          addResult(fields.studentId, fields.name, error.stage || '未知阶段', error.code || 'FAILED');
          setStatus(`已停止：${error.stage || '未知阶段'} / ${error.code || 'FAILED'}`);
          log(`${fields.studentId} 停止于 ${error.stage || '?'} / ${error.code || 'FAILED'}`);
          break;
        } finally {
          // Drop per-student secrets as soon as the student is finished.
          state.fields = null;
          state.currentId = null;
        }
      }

      if (!state.stopRequested && state.done === state.total) {
        setStatus(`全部完成：${state.done} / ${state.total}`);
        setStage('已完成');
      } else if (state.stopRequested) {
        setStatus(`已停止：完成 ${state.done} / ${state.total}`);
        setStage('已停止');
      }
    } catch (error) {
      setStatus(`批次停止：${error.stage || '准备'} / ${error.code || 'FAILED'}`);
      addResult('-', '-', error.stage || '准备', error.code || 'FAILED');
      log(`批次停止 ${error.stage || ''} ${error.code || ''}`);
    } finally {
      state.running = false;
      state.runId = null;
      state.tabId = null;
      state.stopRequested = false;
      ui.authorized.disabled = false;
      ui.excel.disabled = false;
      ui.resumes.disabled = false;
      ui.stop.disabled = true;
      refreshGating();
    }
  }

  // ---- Wiring -------------------------------------------------------------
  function wire() {
    bindGateButtons();

    ui.template.addEventListener('click', async () => {
      try {
        const url = chrome.runtime.getURL(TEMPLATE_FILE);
        const response = await fetch(url);
        if (!response.ok) throw new Error('TEMPLATE_FETCH_FAILED');
        const blob = await response.blob();
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = TEMPLATE_NAME;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 10000);
        log('已开始下载模板');
      } catch (_) {
        setStatus('模板下载失败，请改用扩展目录中的 template.xlsx。');
      }
    });

    ui.excel.addEventListener('change', async () => {
      const file = ui.excel.files && ui.excel.files[0];
      state.validation = null; state.matches = null;
      if (!file) { ui.importStatus.textContent = '尚未选择表格与简历'; refreshGating(); return; }
      try {
        state.rawRows = await readExcel(file);
        const validation = window.CareerSkySchema.validateRows(state.rawRows, { now: new Date() });
        ui.importStatus.textContent = validation.valid
          ? `已读取 ${validation.total} 名学生，等待选择简历文件夹。`
          : `表格未通过校验：${validation.issues.map((issue) => issue.message).join('；')}`;
      } catch (error) {
        state.rawRows = null;
        ui.importStatus.textContent = '无法读取该表格，请使用下载的模板并保存为 .xlsx。';
      }
      refreshGating();
    });

    ui.resumes.addEventListener('change', () => {
      state.files = Array.from(ui.resumes.files || []);
      state.matches = null;
      ui.importStatus.textContent = state.files.length
        ? `已选择 ${state.files.length} 个文件，请点击预检。`
        : '尚未选择简历文件夹';
      refreshGating();
    });

    ui.preflight.addEventListener('click', () => { preflight().catch(() => setStatus('预检失败')); });
    ui.authorized.addEventListener('change', refreshGating);
    ui.start.addEventListener('click', () => { if (refreshGating()) runBatch(); });
    ui.stop.addEventListener('click', () => {
      state.stopRequested = true;
      setStatus('将在当前步骤结束后停止。');
    });

    refreshGating();
    progress(0, 0);
    // Restore page label without touching the site.
    command('bind', {}).then((bound) => {
      if (bound.ok) { setPage(bound.data.path); log('已连接就业网标签页'); }
      else setPage('等待就业网标签页');
    }).catch(() => setPage('等待就业网标签页'));
  }

  wire();
})();
