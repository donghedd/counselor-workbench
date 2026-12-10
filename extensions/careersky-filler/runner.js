/* Floating-panel orchestrator. Runs inside the school page (content script
 * world), so every navigation reloads it: all progress is persisted in
 * chrome.storage.session (memory only, cleared when the browser closes) and the
 * run resumes from whatever page it lands on. Never writes secrets to disk.
 */
const KEY = 'careersky:batch';
const INITIAL_PASSWORD = 'SWPU123456';
const POLL_MS = 700;
const PAGE_ROUTES = ['/jixun/Account/signIn', '/jixun/UserInfo/RegisterUser', '/jixun/UserInfo/BindWx',
  '/jixun/Account/Default', '/jixun/Interest/Interest'];
// The site links use mixed case ("/jixun/Account/default"); compare canonically.
const canonicalPath = (value) => {
  const lower = String(value || '').toLowerCase();
  return PAGE_ROUTES.find((route) => route.toLowerCase() === lower) || String(value || '');
};
const LIMITS = { login: 30000, submit: 60000, job: 30000, upload: 30000,
  parse: 300000, optimize: 120000, exportModal: 20000, exportFile: 180000,
  home: 25000, logout: 25000, nav: 25000 };
const TRANSIENT = new Set(['UNKNOWN_ROUTE', 'TAB_NAVIGATING', 'INVALID_PAGE_RESPONSE',
  'EXECUTION_UNKNOWN', 'PAGE_NOT_READY', 'WRONG_PAGE', 'WRONG_STEP', 'TAB_NOT_FOUND']);

let root = null;
let ui = null;
let runtime = { running: false, stopRequested: false, gate: null, tabId: null, runId: null, state: null };

// Sleep that also wakes up as soon as the operator presses 停止.
const sleep = (ms) => new Promise((resolve) => {
  if (runtime.stopRequested) { resolve(); return; }
  const timer = setTimeout(finish, ms);
  const ticker = setInterval(() => { if (runtime.stopRequested) finish(); }, 200);
  function finish() { clearTimeout(timer); clearInterval(ticker); resolve(); }
});
const uuid = () => crypto.randomUUID();

function byId(id) { return root ? root.getElementById(id) : null; }

function cacheUi() {
  ui = {
    page: byId('cs-page'), student: byId('cs-student'), stage: byId('cs-stage'),
    template: byId('cs-template'), excel: byId('cs-excel'), resumes: byId('cs-resumes'),
    importStatus: byId('cs-import-status'), preflight: byId('cs-preflight'), errors: byId('cs-errors'),
    authorized: byId('cs-authorized'), start: byId('cs-start'), stop: byId('cs-stop'),
    count: byId('cs-count'), progress: byId('cs-progress'), progressText: byId('cs-progress-text'),
    status: byId('cs-status'), captchaCard: byId('cs-captcha-card'), captchaDone: byId('cs-captcha-done'),
    smsCard: byId('cs-sms-card'), smsCode: byId('cs-sms-code'), smsReuse: byId('cs-sms-reuse'), gateBackdrop: byId('cs-gate-backdrop'),
    smsContinue: byId('cs-sms-continue'), results: byId('cs-results'), log: byId('cs-log'),
    localLoad: byId('cs-local-load'), downloadErrors: byId('cs-download-errors'), resume: byId('cs-resume')
  };
}

const setStatus = (text) => { if (ui.status) ui.status.textContent = text; };
const setStage = (text) => { if (ui.stage) ui.stage.textContent = text; };
const setPage = (text) => { if (ui.page) ui.page.textContent = text; };

function log(text) {
  if (!ui.log) return;
  const item = document.createElement('li');
  item.textContent = `${new Date().toLocaleTimeString()} ${text}`;
  ui.log.prepend(item);
  while (ui.log.children.length > 200) ui.log.lastElementChild.remove();
}

function progress(done, total) {
  if (ui.count) ui.count.textContent = `已完成 ${done} / ${total}`;
  if (ui.progress) { ui.progress.max = Math.max(total, 1); ui.progress.value = done; }
  if (ui.progressText) ui.progressText.textContent = total ? `${Math.round((done / total) * 100)}%` : '尚未开始';
}

function renderResult(studentId, name, stage, code) {
  if (!ui.results) return;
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

async function addResult(studentId, name, stage, code) {
  renderResult(studentId, name, stage, code);
  const st = await loadState();
  if (st) {
    const results = [...(st.results || []), { id: studentId, name, stage, code }].slice(-200);
    await patchState({ results });
  }
}

function renderErrors(list) {
  if (!ui.errors) return;
  ui.errors.replaceChildren();
  for (const item of list.slice(0, 200)) {
    const li = document.createElement('li');
    const where = item.row === '—' ? '' : `第 ${item.row} 行 ${item.studentId || ''} `;
    li.textContent = `${where}${item.field ? `[${item.field}] ` : ''}${item.message}`;
    ui.errors.append(li);
  }
  if (list.length > 200) {
    const more = document.createElement('li');
    more.textContent = `……其余 ${list.length - 200} 条请下载错误清单查看`;
    ui.errors.append(more);
  }
  if (ui.downloadErrors) ui.downloadErrors.hidden = list.length === 0;
}

// ---- persistence ---------------------------------------------------------
async function loadState() {
  try {
    const got = await chrome.storage.session.get(KEY);
    return got[KEY] || null;
  } catch (_) { return null; }
}

async function patchState(patch) {
  const current = (await loadState()) || {};
  const next = { ...current, ...patch };
  try { await chrome.storage.session.set({ [KEY]: next }); } catch (_) { /* memory only */ }
  runtime.state = next;
  return next;
}

// ---- RPC -----------------------------------------------------------------
function command(op, args = {}, extra = {}) {
  const message = { type: 'careersky:command', op, args, ...extra };
  if (runtime.tabId !== null) message.tabId = runtime.tabId;
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) { resolve({ ok: false, error: { code: 'EXTENSION_UNAVAILABLE' } }); return; }
        resolve(response && typeof response === 'object' ? response : { ok: false, error: { code: 'NO_RESPONSE' } });
      });
    } catch (_) { resolve({ ok: false, error: { code: 'EXTENSION_UNAVAILABLE' } }); }
  });
}

async function write(op, args, extra = {}) {
  const result = await command(op, args, { runId: runtime.runId, actionId: uuid(), ...extra });
  // A stop request takes effect the moment the in-flight action answers.
  if (runtime.stopRequested) throw fail('STOPPED');
  return result;
}

function fail(code, stage) { return Object.assign(new Error(code), { code, stage }); }

// React re-renders can briefly duplicate or disable the same control; these fill
// actions are safe to repeat, so retry them instead of failing the student.
const RETRYABLE_FILL = new Set(['DOM_AMBIGUOUS', 'CONTROL_AMBIGUOUS', 'FIELD_AMBIGUOUS',
  'GENDER_AMBIGUOUS', 'CONTROL_DISABLED', 'FIELD_NOT_EDITABLE']);
async function writeStable(op, args, extra = {}, attempts = 3) {
  let result = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    result = await write(op, args, extra);
    if (result.ok || !RETRYABLE_FILL.has(result.error.code)) return result;
    await sleep(500);
  }
  return result;
}

async function until(operation, predicate, timeout, label, pollMs = POLL_MS) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    if (runtime.stopRequested) throw fail('STOPPED', label);
    const value = await operation();
    if (value && value.ok) {
      last = value.data;
      if (predicate(last)) return last;
    } else if (value && value.error) {
      last = value.error.code;
      if (!TRANSIENT.has(value.error.code)) throw fail(value.error.code, label);
    }
    await sleep(pollMs);
  }
  throw fail('TIMEOUT', label);
}

async function waitRouteChange(fromPath, timeout) {
  const deadline = Date.now() + (timeout || LIMITS.nav);
  while (Date.now() < deadline) {
    await sleep(400);
    if (location.pathname !== fromPath) return true;
  }
  return false;
}

// ---- gates ---------------------------------------------------------------
function hideGates() {
  if (ui.captchaCard) ui.captchaCard.hidden = true;
  if (ui.smsCard) ui.smsCard.hidden = true;
  if (ui.gateBackdrop) ui.gateBackdrop.hidden = true;
}

function waitGate(kind) {
  if (ui.captchaCard) ui.captchaCard.hidden = kind !== 'captcha';
  if (ui.smsCard) ui.smsCard.hidden = kind !== 'sms';
  if (ui.gateBackdrop) ui.gateBackdrop.hidden = false;
  if (ui.captchaDone) ui.captchaDone.disabled = kind !== 'captcha';
  if (ui.smsContinue) ui.smsContinue.disabled = kind !== 'sms';
  return new Promise((resolve) => { runtime.gate = resolve; });
}

async function captchaGate() {
  setStage('等待图片验证码');
  setStatus('请在网页输入图片验证码，然后点“已输入完成”。');
  await waitGate('captcha');
  hideGates();
}

async function smsGate(st) {
  setStage('等待短信验证');
  if (ui.smsCode) ui.smsCode.value = st.smsReuse || '';
  setStatus('请在网页点“获取验证码”，填入短信验证码并提交；完成后点“使用验证码继续”。');
  await waitGate('sms');
  const code = ui.smsCode ? ui.smsCode.value.trim() : '';
  hideGates();
  if (ui.smsReuse && ui.smsReuse.checked && code) await patchState({ smsReuse: code });
  return code;
}

// ---- payload -------------------------------------------------------------
function toBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(fail('RESUME_READ_FAILED'));
    reader.onload = () => {
      const text = String(reader.result || '');
      const comma = text.indexOf(',');
      if (comma < 0) reject(fail('RESUME_READ_FAILED'));
      else resolve(text.slice(comma + 1));
    };
    reader.readAsDataURL(file);
  });
}

function fromBase64(entry) {
  const bin = atob(entry.b64);
  const bytes = new Uint8Array(bin.length);
  for (let index = 0; index < bin.length; index += 1) bytes[index] = bin.charCodeAt(index);
  return new File([bytes], entry.name, { type: entry.type || 'application/octet-stream' });
}

function field(row, columns, name) {
  const value = row[columns[name]];
  return typeof value === 'string' ? value : '';
}

// ---- per-page stages -----------------------------------------------------
async function ensureTab() {
  if (runtime.tabId !== null) return;
  const bound = await command('bind', {});
  if (!bound.ok) {
    if (bound.error.code === 'UNKNOWN_ROUTE') {
      // The tab drifted to another careersky page (video player, edit form...).
      // Send it back to the fixed home route; the reload resumes this batch.
      setStage('返回工作页');
      setStatus('当前页面不在工作区，正在返回就业网首页后继续…');
      await patchState({ halted: null });
      location.assign('/jixun/Account/Default');
      await new Promise((resolve) => setTimeout(resolve, 10000));
      throw fail('ROUTE_RECOVERY_FAILED', '连接页面');
    }
    throw fail(bound.error.code, '连接页面');
  }
  runtime.tabId = bound.data.tabId;
  setPage(bound.data.path);
}

async function doLogin(st) {
  const meta = st.payload.rows[st.index];
  const studentId = meta.studentId;
  await patchState({ step: 'login' });
  if (ui.student) ui.student.textContent = `${studentId} ${meta.name || ''}`;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const inspected = await command('inspect', { studentId });
    if (!inspected.ok) throw fail(inspected.error.code, '登录前检查');
    if (inspected.data.kind === 'unknown') {
      // The login form may not have rendered yet; wait instead of returning idle.
      setStage('等待登录页');
      setStatus('登录页尚未就绪，稍后重试…');
      await sleep(2000);
      continue;
    }
    if (inspected.data.kind !== 'login') return; // already navigated/registered
    const prefilled = await writeStable('loginPrefill', { studentId });
    if (!prefilled.ok) throw fail(prefilled.error.code, '登录预填');
    await captchaGate();
    let submitted = await write('loginSubmit', { studentId });
    if (!submitted.ok && submitted.error.code === 'REPLAY_BLOCKED') {
      const rearm = await write('rearmLogin', { studentId });
      if (!rearm.ok) throw fail(rearm.error.code, '验证码重试');
      submitted = await write('loginSubmit', { studentId });
    }
    if (!submitted.ok) throw fail(submitted.error.code, '提交登录');

    const changed = await waitRouteChange('/jixun/Account/signIn', LIMITS.login);
    if (changed) return;
    const after = await command('inspect', { studentId });
    if (after.ok && after.data.loginError === 'captcha') {
      const rearm = await write('rearmLogin', { studentId });
      if (!rearm.ok) throw fail(rearm.error.code, '验证码重试');
      setStatus('图片验证码未通过，请重新输入。');
      continue;
    }
    if (after.ok && after.data.loginError === 'credentials') throw fail('LOGIN_CREDENTIALS_REJECTED', '登录');
    throw fail('LOGIN_UNCONFIRMED', '登录');
  }
  throw fail('CAPTCHA_ATTEMPTS_EXCEEDED', '登录');
}

async function doRegister(st) {
  const meta = st.payload.rows[st.index];
  const studentId = meta.studentId;
  const row = meta.fields;
  await patchState({ step: 'register' });
  setStage('填写注册信息');

  const inspected = await command('inspect', { studentId });
  if (!inspected.ok) throw fail(inspected.error.code, '注册前检查');
  if (inspected.data.kind !== 'register') throw fail('WRONG_PAGE', '注册前检查');

  const basics = await writeStable('registerBasics', {
    studentId, name: row.name, password: row.password, confirmation: row.confirmation,
    gender: row.gender, phone: row.phone
  });
  if (!basics.ok) throw fail(basics.error.code, '填写基本信息');

  if (row.birthDate) {
    const birth = await writeStable('setBirthDate', { studentId, birthDate: row.birthDate });
    if (!birth.ok) throw fail(birth.error.code, '填写出生日期');
  }

  const selections = await writeStable('registerSelections', { studentId, major: row.major });
  if (!selections.ok) throw fail(selections.error.code, '选择院系专业');

  if (inspected.data.phoneVerified !== true) {
    const opened = await write('phoneOpen', { studentId, phone: row.phone });
    if (!opened.ok) throw fail(opened.error.code, '打开手机验证');
    let verified = false;
    const reuse = String(st.smsReuse || '');
    if (reuse) {
      // Reuse the code the operator pinned; a rejection only falls back to asking
      // for a fresh one, it never retries the same dead code.
      const sent = await write('phoneSubmit', { studentId, phone: row.phone, otp: reuse });
      if (sent.ok) {
        try {
          await until(() => command('inspect', { studentId }), (item) => item.phoneVerified === true,
            15000, '手机号验证', 1500);
          verified = true;
          log('沿用的短信验证码通过');
        } catch (error) {
          if (error.code !== 'TIMEOUT') throw error;
          log('沿用的短信验证码已失效，等待新验证码');
          await patchState({ smsReuse: '' });
        }
      }
    }
    if (!verified) {
      const code = await smsGate(st);
      if (code) {
        const sent = await write('phoneSubmit', { studentId, phone: row.phone, otp: code });
        if (!sent.ok) throw fail(sent.error.code, '提交短信验证码');
      }
      await until(() => command('inspect', { studentId }), (item) => item.phoneVerified === true,
        300000, '手机号验证未完成');
    }
  }

  const submitted = await write('registerSubmit', {
    studentId, name: row.name, password: row.password, confirmation: row.confirmation,
    gender: row.gender, phone: row.phone, birthDate: row.birthDate || '',
    major: row.major, classSelection: selections.data.classSelection
  });
  if (!submitted.ok) throw fail(submitted.error.code, '提交注册');
  await patchState({ step: 'bind' });
  await waitRouteChange('/jixun/UserInfo/RegisterUser', LIMITS.submit);
}

async function doSkipWechat(st) {
  const studentId = st.payload.rows[st.index].studentId;
  const skipped = await write('skipWechat', { studentId });
  if (!skipped.ok) throw fail(skipped.error.code, '跳过微信绑定');
  await patchState({ step: 'job' });
  await waitRouteChange('/jixun/UserInfo/BindWx', LIMITS.nav);
}

async function doOpenResume(st) {
  const studentId = st.payload.rows[st.index].studentId;
  await patchState({ step: 'job' });
  const opened = await write('resumeOpen', { studentId });
  if (!opened.ok) throw fail(opened.error.code, '打开简历优化');
  await waitRouteChange('/jixun/Account/Default', LIMITS.nav);
}

async function doResumeFlow(st) {
  const meta = st.payload.rows[st.index];
  const studentId = meta.studentId;
  const row = meta.fields;

  if (st.step === 'job') {
    if (!String(location.hash || '').startsWith('#/resume1')) {
      // The upload page was reached without a persisted step change: do not
      // refill the job form on a page that no longer has it.
      await patchState({ step: 'upload' });
    } else {
      // The resume SPA needs a moment after the fixed-route navigation before its
      // controls exist; wait a fixed 3s and never touch the page earlier.
      setStage('等待简历页加载');
      setStatus('简历页已打开，等待 3 秒后继续…');
      await sleep(3000);
      setStage('填写求职岗位');
      const filled = await write('jobFill', {
        studentId, jobTitle: row.jobTitle, responsibilities: row.jobDuties, requirements: row.jobRequirements
      });
      if (!filled.ok) throw fail(filled.error.code, '填写求职岗位');
      await patchState({ step: 'upload' });
    }
  }

  if ((await loadState()).step === 'upload') {
    setStage('上传简历');
    const entry = meta.resume;
    if (!entry) throw fail('RESUME_MISSING', '简历匹配');
    const file = fromBase64(entry);
    const base64 = await toBase64(file);
    const attached = await write('attachResume', { studentId }, { resumeBase64: base64 });
    if (!attached.ok) throw fail(attached.error.code, '上传简历');
    await patchState({ step: 'parse' });
  }

  if ((await loadState()).step === 'parse') {
    setStage('等待简历解析');
    await until(() => command('resumeState', {}), (v) => v.step === 4 || v.parsed === true, LIMITS.parse, '简历解析超时', 3000);
    await patchState({ step: 'ai' });
  }

  if ((await loadState()).step === 'ai') {
    setStage('AI 简历优化');
    const optimized = await write('aiOptimize', { studentId });
    if (!optimized.ok) throw fail(optimized.error.code, 'AI 简历优化');
    await sleep(4000);
    await patchState({ step: 'save' });
  }

  if ((await loadState()).step === 'save') {
    setStage('保存简历');
    const saved = await write('resumeSave', { studentId });
    if (!saved.ok) throw fail(saved.error.code, '保存简历');
    await patchState({ step: 'export' });
  }

  if ((await loadState()).step === 'export') {
    setStage('导出简历');
    const opened = await write('exportOpen', { studentId });
    if (!opened.ok) throw fail(opened.error.code, '打开导出');
    await until(() => command('resumeState', {}), (v) => v.exportModal === true, LIMITS.exportModal, '导出弹窗未出现');
    const exportSince = Date.now();
    const chosen = await write('exportChoose', { studentId });
    if (!chosen.ok) throw fail(chosen.error.code, '选择模板导出');
    await waitExportFile(studentId, exportSince);
    await patchState({ step: 'home' });
  }

  setStage('返回首页');
  const home = await write('goHome', { studentId });
  if (!home.ok) throw fail(home.error.code, '返回首页');
  await waitRouteChange('/jixun/Interest/Interest', LIMITS.home);
}

async function doLogout(st) {
  const studentId = st.payload.rows[st.index].studentId;
  // The account menu only renders after the home page settles; give it 4s.
  setStage('返回首页');
  setStatus('已回到首页，等待 4 秒后退出登录…');
  await sleep(4000);
  setStage('退出登录');
  // Persist the step before the click: the click itself navigates and can tear
  // this context down before any later write lands.
  await patchState({ step: 'logout' });
  const out = await write('logout', { studentId });
  if (!out.ok) throw fail(out.error.code, '退出登录');
  await waitRouteChange('/jixun/Account/Default', LIMITS.logout);
}

async function waitExportFile(studentId, since) {
  // Content scripts cannot read chrome.downloads; the worker records the resume
  // download it renamed and this polls that marker.
  const deadline = Date.now() + LIMITS.exportFile;
  while (Date.now() < deadline) {
    await sleep(1500);
    const seen = await command('downloadState', {});
    if (seen.ok && seen.data.studentId === studentId && seen.data.at >= since) return seen.data;
  }
  throw fail('EXPORT_FILE_UNCONFIRMED', '导出文件未确认');
}

// ---- driver --------------------------------------------------------------
function stopRun(message, code, stage) {
  runtime.running = false;
  setStage('已停止');
  setStatus(message);
  const st = runtime.state;
  if (st) addResult(st.payload?.rows?.[st.index]?.studentId || '-',
    st.payload?.rows?.[st.index]?.name || '', stage || '停止', code || 'STOPPED');
  log(`${stage || ''} ${code || ''}`);
}
async function drive() {
  runtime.running = true;
  if (ui.start) ui.start.disabled = true;
  if (ui.stop) ui.stop.disabled = false;

  try {
    await ensureTab();
    for (;;) {
      const st = await loadState();
      if (!st || !st.active) return;
      if (!st.lastBeat || Date.now() - st.lastBeat > 3000) await patchState({ lastBeat: Date.now() });
      if (st.stopped) { stopRun(`已停止：完成 ${st.done} / ${st.total}`, 'STOPPED', '停止'); return; }
      if (st.index >= st.total) {
        await patchState({ active: false });
        setStatus(`全部完成：${st.done} / ${st.total}`);
        setStage('已完成');
        return;
      }
      if (st.halted) {
        setStage('已暂停');
        setStatus(`上次停止在：${st.halted.stage || '未知'} / ${st.halted.code || 'FAILED'}。核对后点“继续上次中断的批次”。`);
        if (ui.resume) ui.resume.hidden = false;
        return;
      }
      runtime.runId = st.runId;
      if (runtime.startedRunId !== st.runId) {
        const started = await command('startRun', {}, { runId: st.runId, tabId: runtime.tabId });
        if (!started.ok) throw fail(started.error.code, '启动批次');
        runtime.startedRunId = st.runId;
      }
      const studentId = st.payload.rows[st.index].studentId;
      if (ui.student) ui.student.textContent = `${studentId} ${st.payload.rows[st.index].name || ''}`;
      const active = await command('setActiveStudent', { studentId }, { runId: st.runId });
      if (!active.ok) throw fail(active.error.code, '标记当前学生');

      const path = canonicalPath(location.pathname);
      setPage(path);

      if (!PAGE_ROUTES.includes(path)) {
        // The tab drifted to another careersky page (video player, edit form...):
        // go back to the fixed home route; the reload resumes this batch.
        setStage('返回工作页');
        setStatus('当前页面不在工作区，正在返回就业网首页后继续…');
        await patchState({ halted: null });
        location.assign('/jixun/Account/Default');
        await sleep(10000);
        throw fail('ROUTE_RECOVERY_FAILED', '连接页面');
      }

      if (path === '/jixun/Account/signIn') {
        if (st.step === 'logout') {
          const done = st.done + 1;
          progress(done, st.total);
          await addResult(studentId, '', '完成', 'DONE');
          log(`完成 ${studentId}`);
          const next = st.payload.rows[st.index + 1];
          if (next) log(`下一位 ${next.studentId}`);
          await patchState({ index: st.index + 1, step: 'login', done });
          continue;
        }
        await doLogin(st);
        return; // navigation expected
      }

      if (path === '/jixun/UserInfo/RegisterUser') { await doRegister(st); return; }
      if (path === '/jixun/UserInfo/BindWx') { await doSkipWechat(st); return; }
      if (path === '/jixun/Account/Default') {
        if (st.step === 'home') { await doLogout(st); return; }
        await doOpenResume(st);
        return;
      }
      if (path === '/jixun/Interest/Interest') { await doResumeFlow(st); return; }

      throw fail('UNSUPPORTED_PAGE', `无法识别的页面 ${path}`);
    }
  } catch (error) {
    if (error && error.code === 'STOPPED') {
      stopRun('已停止', 'STOPPED', error.stage);
      return;
    }
    stopRun(`已停止：${error.stage || '未知'} / ${error.code || 'FAILED'}`, error.code, error.stage);
    await patchState({ halted: { stage: error.stage || '未知', code: error.code || 'FAILED', at: Date.now() } });
    if (ui.resume) ui.resume.hidden = false;
  } finally {
    runtime.running = false;
    if (ui.stop) ui.stop.disabled = true;
    refreshGating();
  }
}

// ---- import / preflight ---------------------------------------------------
function collectIssues(validation) {
  const out = [];
  if (!validation.valid) {
    for (const issue of validation.issues) {
      out.push({ row: '—', studentId: '', field: issue.field || '', message: issue.message });
    }
  }
  for (const row of validation.rows) {
    if (!row.issues.length) continue;
    for (const issue of row.issues) {
      out.push({
        row: row.rowIndex + 1, studentId: row.studentId || '', name: row.name || '',
        field: issue.field || '', message: issue.message
      });
    }
  }
  return out;
}

let staged = { rawRows: null, files: [], validation: null, matches: null };

function refreshGating() {
  const ready = Boolean(staged.matches && staged.matches.ready && staged.validation && staged.validation.valid);
  if (ui.preflight) ui.preflight.disabled = !(staged.rawRows && staged.files.length);
  if (ui.start) ui.start.disabled = !(ready && ui.authorized && ui.authorized.checked && !runtime.running);
  return ready;
}

async function preflight() {
  renderErrors([]);
  // Self-heal: if the table was cleared by a failed parse, re-read the chosen file.
  if ((!staged.rawRows || !staged.rawRows.length) && ui.excel && ui.excel.files && ui.excel.files[0]) {
    try {
      const reparsed = await window.CareerSkyXlsx.parseXlsx(await ui.excel.files[0].arrayBuffer());
      staged.rawRows = reparsed && Array.isArray(reparsed.rows) ? reparsed.rows : reparsed;
      staged.rawSheets = (reparsed && reparsed.sheetNames) || [];
      log(`重新读取表格：${staged.rawRows.length} 行`);
    } catch (_) { staged.rawRows = null; }
  }
  if (!staged.rawRows || !staged.rawRows.length || !staged.files.length) {
    setStatus('请先选择表格与简历文件夹。');
    if (ui.importStatus) ui.importStatus.textContent = '表格或简历未就绪，请重新选择表格。';
    return false;
  }
  const validation = window.CareerSkySchema.validateRows(staged.rawRows, { now: new Date() });
  let matches;
  try { matches = window.CareerSkySchema.matchResumes(validation.rows, staged.files); }
  catch (_) { matches = { ready: false, issues: [{ message: '简历匹配失败，请检查所选文件夹。' }] }; }
  staged.validation = validation;
  staged.matches = matches;
  const issues = [...collectIssues(validation), ...(matches.issues || []).map((i) => ({
    row: '—', studentId: '', field: '', message: i.message || String(i)
  }))];
  staged.issues = issues;
  renderErrors(issues);
  if (ui.importStatus) {
    ui.importStatus.textContent = validation.valid && matches.ready
      ? `预检通过：${validation.total} 名学生，简历已匹配。`
      : `预检未通过：共 ${issues.length} 个问题，整批不会执行。可在下方逐条核对或下载错误清单。`;
  }
  refreshGating();
  return validation.valid && matches.ready;
}

async function startRun() {
  if (!(await preflight())) return;
  runtime.tabId = null;
  runtime.stopRequested = false;
  const rows = [];
  const columns = staged.validation.columns;
  for (const meta of staged.matches.rows) {
    const raw = staged.rawRows[meta.rowIndex];
    const fields = {
      name: field(raw, columns, 'name'), password: field(raw, columns, 'password'),
      confirmation: field(raw, columns, 'confirmation'), gender: field(raw, columns, 'gender'),
      birthDate: field(raw, columns, 'birthDate').trim(), major: field(raw, columns, 'major'),
      phone: field(raw, columns, 'phone').trim(), jobTitle: field(raw, columns, 'jobTitle'),
      jobDuties: field(raw, columns, 'jobDuties'), jobRequirements: field(raw, columns, 'jobRequirements')
    };
    const file = Number.isInteger(meta.fileIndex) ? staged.files[meta.fileIndex] : null;
    rows.push({
      studentId: meta.studentId, name: fields.name, fields,
      resume: file ? { name: file.name, type: file.type, b64: await toBase64(file) } : null
    });
  }
  const stale = (await loadState());
  if (stale && stale.active) {
    if (stale.halted) {
      // Same batch was paused by a failure: "开始" resumes it instead of refusing.
      ui.resume && (ui.resume.hidden = true);
      await patchState({ halted: null });
      await drive();
      return;
    }
    // A reload can leave an active run whose driver is gone: no panel can stop
    // it, and refusing here leaves the operator stuck. Release the orphan; the
    // per-student local journal still blocks real resubmissions.
    await patchState({ active: false, stopped: true, halted: null });
    log('已清理上次中断且无人接管的批次。');
  }
  await patchState({
    v: 1, active: true, stopped: false, halted: null, runId: uuid(), index: 0, done: 0,
    total: rows.length, step: 'login', smsReuse: '',
    payload: { rows }, startedAt: Date.now()
  });
  log(`批次开始，共 ${rows.length} 人`);
  if (ui.results) ui.results.replaceChildren();
  await drive();
}

// ---- wiring ---------------------------------------------------------------
export function mount(shadowRoot) {
  if (!shadowRoot || shadowRoot.__careerskyMounted) return;
  shadowRoot.__careerskyMounted = true;
  root = shadowRoot;
  cacheUi();

  const done = (kind) => { if (runtime.gate) { const gate = runtime.gate; runtime.gate = null; gate(kind); } };
  if (ui.captchaDone) ui.captchaDone.addEventListener('click', () => done('captcha'));
  if (ui.smsContinue) ui.smsContinue.addEventListener('click', () => done('sms'));

  if (ui.template) {
    ui.template.addEventListener('click', async () => {
      try {
        const response = await fetch(chrome.runtime.getURL('template.xlsx'));
        const blob = await response.blob();
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = '就业信息网批量填写模板.xlsx';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 10000);
        log('已开始下载模板');
      } catch (_) { setStatus('模板下载失败。'); }
    });
  }

  if (ui.excel) {
    ui.excel.addEventListener('change', async () => {
      const file = ui.excel.files && ui.excel.files[0];
      staged = { rawRows: null, files: staged.files, validation: null, matches: null };
      if (!file) { refreshGating(); return; }
      try {
        const parsed = await window.CareerSkyXlsx.parseXlsx(await file.arrayBuffer());
        staged.rawRows = parsed && Array.isArray(parsed.rows) ? parsed.rows : parsed;
        staged.rawSheets = (parsed && parsed.sheetNames) || [];
        log(`表格：${staged.rawSheets.join('/') || '未命名'}，${staged.rawRows.length} 行`);
        if (!staged.rawRows.length) {
          if (ui.importStatus) {
            ui.importStatus.textContent = '表格里没有可读取的数据行：请确认文件不是 .xls、未被加密，且第一张表就是数据表。';
          }
          refreshGating();
          return;
        }
        const validation = window.CareerSkySchema.validateRows(staged.rawRows, { now: new Date() });
        if (ui.importStatus) {
          ui.importStatus.textContent = validation.valid
            ? `已读取 ${validation.total} 名学生，等待选择简历文件夹。`
            : `表格未通过校验：${validation.issues.map((i) => i.message).join('；')}`;
        }
      } catch (error) {
        staged.rawRows = null;
        log(`表格读取失败：${(error && (error.code || error.message)) || 'UNKNOWN'}`);
        if (ui.importStatus) ui.importStatus.textContent = '无法读取该表格，请使用下载的模板另存为 .xlsx。';
      }
      refreshGating();
    });
  }

  if (ui.resumes) {
    ui.resumes.addEventListener('change', () => {
      staged.files = Array.from(ui.resumes.files || []);
      staged.matches = null;
      if (ui.importStatus) {
        ui.importStatus.textContent = staged.files.length
          ? `已选择 ${staged.files.length} 个文件，请点击预检。`
          : '尚未选择简历文件夹';
      }
      refreshGating();
    });
  }

  if (ui.preflight) ui.preflight.addEventListener('click', () => { preflight().catch(() => setStatus('预检失败')); });
  if (ui.resume) {
    ui.resume.addEventListener('click', async () => {
      const st = await loadState();
      if (!st || !st.active) { setStatus('没有可继续的批次。'); return; }
      ui.resume.hidden = true;
      await patchState({ halted: null });
      await drive();
    });
  }

  // Debug-only path: a local .data manifest lets the operator load the batch
  // without a file dialog. Nothing here touches disk; it fetches packaged files.
  if (ui.downloadErrors) {
    ui.downloadErrors.addEventListener('click', () => {
      const issues = staged.issues || [];
      if (!issues.length) return;
      const rows = [['行号', '学号', '姓名', '字段', '问题']];
      for (const item of issues) {
        rows.push([item.row, item.studentId, item.name || '', item.field || '', item.message]);
      }
      const bytes = window.CareerSkyXlsxWrite.buildXlsx(rows, '预检错误');
      const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = '就业网预检错误.xlsx';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    });
  }

  if (ui.localLoad) {
    ui.localLoad.hidden = false;
    ui.localLoad.addEventListener('click', async () => {
      try {
        const manifestUrl = chrome.runtime.getURL('localdata/manifest.json');
        const plan = await (await fetch(manifestUrl)).json();
        const toFile = async (path, name) => {
          const response = await fetch(chrome.runtime.getURL(`localdata/${path}`));
          const blob = await response.blob();
          return new File([blob], name, { type: blob.type || 'application/octet-stream' });
        };
        staged = { rawRows: null, files: [], validation: null, matches: null };
        const excel = await toFile(plan.excel, plan.excel.split('/').pop());
        const parsed = await window.CareerSkyXlsx.parseXlsx(await excel.arrayBuffer());
        staged.rawRows = parsed.rows || parsed;
        staged.files = [];
        for (const entry of plan.resumes || []) {
          staged.files.push(await toFile(entry.path, entry.name));
        }
        if (ui.importStatus) {
          ui.importStatus.textContent = `本机载入：${staged.files.length} 个简历文件，等待预检。`;
        }
        refreshGating();
      } catch (_) {
        if (ui.importStatus) ui.importStatus.textContent = '本机载入不可用（缺少 localdata/manifest.json）。';
      }
    });
  }
  if (ui.authorized) ui.authorized.addEventListener('change', refreshGating);
  if (ui.start) ui.start.addEventListener('click', () => { startRun().catch(() => setStatus('启动失败')); });
  if (ui.stop) {
    ui.stop.addEventListener('click', async () => {
      // Immediate stop: the batch ends now, the page action already in flight is
      // allowed to finish on its own but its result is ignored.
      runtime.stopRequested = true;
      runtime.running = false;
      await patchState({ active: false, stopped: true, halted: null });
      if (ui.resume) ui.resume.hidden = true;
      if (ui.stop) ui.stop.disabled = true;
      setStage('已停止');
      setStatus('已立即停止（页面上已发出的操作可能仍会完成）。');
      refreshGating();
      log('用户立即停止');
    });
  }

  // Resume an interrupted run on every page load.
  (async () => {
    const st = await loadState();
    if (!st || !st.active) {
      setPage(location.pathname);
      setStatus('等待导入数据。');
      progress(0, 0);
      refreshGating();
      return;
    }
    runtime.runId = st.runId;
    setPage(location.pathname);
progress(st.done, st.total);
    // Every navigation rebuilds this panel, so the file inputs look empty again;
    // the batch data itself lives in storage, so say so instead of "未选择文件".
    if (st.payload && Array.isArray(st.payload.rows) && st.payload.rows.length) {
      if (ui.importStatus) {
        ui.importStatus.textContent = `${st.active ? '批次进行中' : '上一批次'}：共 ${st.payload.rows.length} 人`;
      }
    }
    if (st.halted) {
      if (ui.resume) ui.resume.hidden = false;
      if (ui.stop) ui.stop.disabled = false;
      setStage('已暂停');
      setStatus(`上次停止在：${st.halted.stage || '未知'} / ${st.halted.code || 'FAILED'}。核对后点“继续上次中断的批次”。`);
      return;
    }
    hideGates();
    if (ui.stop) ui.stop.disabled = false;
    if (ui.start) ui.start.disabled = true;
    if (ui.stop) ui.stop.disabled = false;
    // Render the stored history only; never write it back (that duplicated rows).
    for (const item of (st.results || []).slice(-30)) renderResult(item.id, item.name, item.stage, item.code);
    await drive();
  })();

  // Watchdog: an active batch with no fresh heartbeat means the driver died with
  // the page (navigation, reload, worker restart); start one instead of idling.
  setInterval(async () => {
    if (runtime.running) return;
    const st = await loadState();
    if (!st || !st.active || st.halted || st.stopped) return;
    if (Date.now() - (st.lastBeat || 0) < 12000) return;
    log('检测到驱动停滞，自动恢复…');
    drive().catch(() => {});
  }, 6000);
}
