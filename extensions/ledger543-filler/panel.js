(() => {
  'use strict';

  class UserError extends Error {}
  class FrameLostError extends UserError {
    constructor() { super('543页面已变化，请重新读取当前页面'); }
  }
  class UnknownOperationError extends UserError {
    constructor() { super('操作结果未知，请到学校页面人工核对'); }
  }

  if (window.top !== window) return;
  const OPEN_KEY = 'l543.panelOpen';
  const POSITION_KEY = 'l543.panelPos';
  const SIZE_KEY = 'l543.panelSize';
  const CONTEXT_REFRESH_MESSAGE = '扩展已更新，请刷新本页（Ctrl+R）后重试';
  let host = null;
  let shadow = null;
  let mounting = null;
  let isOpen = false;
  let openRevision = 0;
  let draggedPosition = null;
  let panelSize = null;
  let ledgerContextVisible = false;
  let contextStopped = false;
  let runningFrameWindow = null;
  const watchedDocuments = new Map();

  const SCHEMAS = {
    talk: ['记录编号', '谈话类型', '学号', '学生姓名', '谈话日期', '开始时间', '结束时间', '谈话地点', '谈话主题', '谈话内容', '照片组'],
    dorm: ['记录编号', '走访公寓', '走访寝室', '走访日期', '开始时间', '结束时间', '发现问题及开展工作', '照片组'],
    family: ['记录编号', '学号', '学生姓名', '联系方式', '联系日期', '联系时间', '主要内容', '家长反馈', '照片组']
  };
  const LEDGERS = {
    talk: { name: '谈心谈话', template: 'template.xlsx', routes: ['HeartList', 'HeartAdd'], preview: ['姓名', '日期'] },
    dorm: { name: '走访寝室', template: 'template-dorm.xlsx', routes: ['DormitoryList', 'DormitoryAdd'], preview: ['公寓', '寝室', '日期'] },
    family: { name: '家校联系', template: 'template-family.xlsx', routes: ['FamilyList', 'FamilyAdd', 'ContactList', 'ContactAdd'], preview: ['学号', '姓名', '联系方式', '日期'] }
  };
  const WRITE_OPS = ['fill', 'fillDorm', 'fillFamily', 'submit', 'clickAdd', 'setSendType'];
  const TOPICS = new Set(['思想引领', '校园安全', '学业指导', '生涯规划', '心理健康', '资助帮扶']);
  const STORAGE_KEY = 'ledger543.submitted';
  const LAST_SUBMIT_KEY = 'l543.lastSubmitAt';
  const SUBMIT_INTERVAL = 10000;
  let lastSubmitAt = 0;
  const MAX_EXCEL = 8 * 1024 * 1024;
  const MAX_PHOTO = 10 * 1024 * 1024;
  const IDS = ['download-template', 'download-errors', 'refresh-page', 'page-detection', 'page-type', 'activity-name', 'page-hint', 'pick-excel', 'excel-input', 'excel-name', 'pick-images', 'images-input', 'strict-images', 'image-count', 'total-count', 'ready-count', 'error-count', 'preview-body', 'validation-errors', 'fill-only', 'fill-only-hint', 'start', 'stop', 'progress', 'progress-text', 'results'];
  const elements = {};
  let records = [];
  let importErrors = [];
  let imageErrors = [];
  let photoGroups = new Map();
  // Include oversized supported images in strict range/bijection checks too.
  let imageEntries = [];
  let groupErrors = new Map();
  let photosImported = false;
  let selectedTabId = null;
  let target = null;
  let selectedPage = null;
  let running = false;
  let refreshing = false;
  let importing = false;
  let stopRequested = false;
  let excelRevision = 0;
  let diagnosing = false;
  let checkingStructure = false;
  let activeLedger = null;
  // Retain only the last batch's type across failed detections, never its authority.
  let lastDetectedLedger = null;
  let detectionRevision = 0;

  const text = value => String(value == null ? '' : value).trim();
  const split = value => text(value).split(/[;；]/).map(text);
  const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
  const activityId = page => text(page && (page.activityId || page.activity?.id));
  const activityName = page => text(page && (page.activityName || page.activity?.name));
  const activityDate = (page, edge) => text(page && (page[`activity${edge}`] || page[`${edge.toLowerCase()}Date`] || page.activity?.[`${edge.toLowerCase()}Date`]));
  const errorsFor = record => [...record.errors, ...record.photoErrors, ...record.runtimeErrors, ...(record.studentErrors || [])];
  // skipped：学校以「同一时间段已有谈话」拒收，重试必然再冲突，直到改表重新导入。
  const eligible = record => errorsFor(record).length === 0 && Boolean(record.photo) && !record.committed && !record.skipped;
  // Student preflight failures are retryable, but must never disappear from the batch.
  const canPreflight = record => record.errors.length === 0 && record.photoErrors.length === 0 && record.runtimeErrors.length === 0 && Boolean(record.photo) && !record.committed && !record.skipped;

  function pageRoute(page) {
    return page?.route || (() => {
      try { return new URL(page?.url).pathname.split('/').filter(Boolean).pop() || ''; }
      catch (_) { return ''; }
    })();
  }

  function detectedLedger(page) {
    if (!['form', 'list'].includes(page?.pageType)) return null;
    const route = pageRoute(page);
    return Object.keys(LEDGERS).find(type => LEDGERS[type].routes.includes(route)) || null;
  }

  function ledgerPageMatches(page, formOnly = false) {
    return Boolean(activeLedger) && detectedLedger(page) === activeLedger && (!formOnly || (page.pageType === 'form' && pageRoute(page).endsWith('Add')));
  }

  function hasDetectedLedger() {
    return !refreshing && selectedTabId != null && Boolean(target) && ledgerPageMatches(selectedPage);
  }

  function canImport() {
    return !running && !importing && !checkingStructure && hasDetectedLedger();
  }

  function ledgerPageHint() {
    if (!activeLedger) return '请在学校页面打开台账列表或表单，再点击“检测”';
    return `请切换到 ${LEDGERS[activeLedger].name} 台账列表`;
  }

  function assertLedgerPage(page, formOnly = false) {
    if (!ledgerPageMatches(page, formOnly)) throw new UserError(ledgerPageHint());
  }

  function setText(id, value) {
    if (elements[id]) elements[id].textContent = String(value);
  }

  function hint(message) {
    setText('page-hint', message);
    if (elements['page-hint']) elements['page-hint'].hidden = !message;
  }

  function bind(id, event, handler) {
    if (!elements[id]) return;
    elements[id].addEventListener(event, async eventObject => {
      try {
        await handler(eventObject);
      } catch (_) {
        hint('操作失败，请检查文件和学校页面后重试');
      }
    });
  }

  function controls() {
    if (elements.l543Structure) elements.l543Structure.disabled = running || importing || refreshing || checkingStructure;
    if (elements['refresh-page']) elements['refresh-page'].disabled = running || importing || refreshing || checkingStructure;
    for (const id of ['download-template', 'pick-excel', 'excel-input', 'pick-images', 'images-input', 'pick-images-files', 'image-files-input', 'strict-images', 'fill-only']) {
      if (elements[id]) elements[id].disabled = !canImport();
    }
    const readyForMode = elements['fill-only']?.checked ? eligible : canPreflight;
    if (elements.start) elements.start.disabled = !canImport() || !records.some(record => record.ledger === activeLedger && readyForMode(record));
    if (elements.stop) elements.stop.disabled = !running || stopRequested;
  }

  async function dependency(globalName, filename) {
    if (window[globalName]) return window[globalName];
    // xlsx.js is loaded first in the same isolated content-script world.
    throw new Error(`依赖组件不可用：${filename}`);
  }

  function pageRank(page) {
    if (page.pageType === 'form' && page.complete === true) return 0;
    if (page.pageType === 'list') return 1;
    if (page.pageType === 'form' && page.complete === null) return 2;
    if (page.pageType === 'form') return 2;
    return page.pageType === 'applynext' ? 3 : Infinity;
  }

  function frameCandidates(tabId, results) {
    return results.filter(entry => Number.isInteger(entry.frameId) && entry.result && pageRank(entry.result) < Infinity)
      .map(entry => ({ tabId: entry.tabId ?? tabId, frameId: entry.frameId, page: entry.result }));
  }

  function chooseFrame(candidates) {
    if (!candidates.length) throw new UserError('请在 Edge 中打开学校543页面');
    const bestRank = Math.min(...candidates.map(candidate => pageRank(candidate.page)));
    const best = candidates.filter(candidate => pageRank(candidate.page) === bestRank);
    if (best.length !== 1) throw new UserError('检测到多个543页面，请只保留一个');
    return best[0];
  }

  function rememberFrame(candidate) {
    target = { tabId: candidate.tabId, frameId: candidate.frameId, docKey: candidate.page.docKey };
    selectedTabId = candidate.tabId;
    return candidate.page;
  }

  function detectedActivities(results) {
    const topPage = results.find(entry => entry.frameId === 0)?.result;
    // Read Hall's rendered top-level text locally; retain only this bounded match.
    // The host is outside body, and neither the body text nor iframe text is relayed.
    const match = /20\d{2}年\s*(上|下)半年[^<\n]{0,30}/.exec(document.body?.innerText || '');
    const hallName = match ? text(match[0].slice(0, 40)) : '';
    return results.map(entry => {
      const page = entry.result;
      if (!page || typeof page !== 'object') return entry;
      const id = activityId(page) || activityId(topPage);
      const sameActivity = (!id || !activityId(selectedPage) || id === activityId(selectedPage)) && (!hallName || !activityName(selectedPage) || hallName === activityName(selectedPage));
      const previous = sameActivity ? selectedPage : null;
      return { ...entry, result: {
        ...page,
        activityId: id || activityId(previous),
        activityName: hallName || activityName(previous),
        activityStart: activityDate(page, 'Start') || activityDate(topPage, 'Start') || activityDate(previous, 'Start'),
        activityEnd: activityDate(page, 'End') || activityDate(topPage, 'End') || activityDate(previous, 'End')
      } };
    });
  }

  async function inject(tabId, name, args) {
    // Re-read the actual rendered frame tree at every dispatch boundary. A stale
    // detection (or a hidden, cached Hall iframe) is never permission to write.
    if (WRITE_OPS.includes(name)) {
      syncLedgerContext();
      if (!ledgerContextVisible || (running && contextStopped)) throw new UserError('已离开台账页面，填报已停止；请返回后手动重新开始');
    }
    const allFrames = name === 'detect' || name === 'clickAdd' || name === 'structure';
    if (!allFrames && (!target || target.tabId !== tabId)) throw new FrameLostError();
    const message = { type: 'l543:exec', op: name, args };
    if (!allFrames) message.frameId = target.frameId;
    const readOnlyRetry = name === 'detect' || name === 'readResult';
    let response;
    for (let attempt = 0; attempt < (readOnlyRetry ? 2 : 1); attempt += 1) {
      try {
        response = await chrome.runtime.sendMessage(message);
        if (!response || typeof response.ok !== 'boolean') throw new Error('NO_RESPONSE');
        break;
      } catch (error) {
        if (/Extension context invalidated|message port closed|Receiving end does not exist|Could not establish connection|The message port closed/i.test(String(error?.message || error))) {
          throw new UserError(CONTEXT_REFRESH_MESSAGE);
        }
        if (readOnlyRetry && attempt === 0) {
          await sleep(250);
          continue;
        }
        if (WRITE_OPS.includes(name)) throw new UnknownOperationError();
        throw new UserError('扩展后台未就绪，请重新点一次');
      }
    }
    try {
      if (!response.ok) {
        if (WRITE_OPS.includes(name)) throw new UnknownOperationError();
        if (response.reason === 'FRAME_LOST') throw new FrameLostError();
        throw new UserError('无法读取或操作学校页面，请确认已登录且标签页未关闭');
      }
      const results = response.results;
      if (!Array.isArray(results) || !results.length) {
        if (WRITE_OPS.includes(name)) throw new UnknownOperationError();
        throw new FrameLostError();
      }
      const detected = name === 'detect' ? detectedActivities(results) : results;
      return detected.map(entry => ({ ...entry, tabId: response.tabId }));
    } catch (error) {
      if (error instanceof UserError) throw error;
      if (/no frame|frame.*(?:removed|not found|does not exist)|frame with id/i.test(String(error?.message || ''))) throw new FrameLostError();
      throw new UserError('无法读取或操作学校页面，请确认已登录且标签页未关闭');
    }
  }

  async function recoverFrame(tabId, recovery, results) {
    if (!recovery || recovery.used) throw new FrameLostError();
    recovery.used = true;
    const candidates = frameCandidates(tabId, results || await inject(tabId, 'detect'));
    if (!candidates.length) throw new FrameLostError();
    const replacement = chooseFrame(candidates);
    if (replacement.page.pageType !== 'list' && !(replacement.page.pageType === 'form' && [true, null].includes(replacement.page.complete))) {
      throw new UserError('学校页面框架已变化，请手动点“添加”打开一张空白表单后重试');
    }
    assertActivity(replacement.page, recovery.activity);
    return rememberFrame(replacement);
  }

  async function operation(tabId, name, args, options = {}) {
    try {
      const results = await inject(tabId, name, args);
      if (name === 'detect') {
        const lockedFrameId = options.lockedFrameId ?? (options.recovery && target?.tabId === tabId ? target.frameId : undefined);
        if (Number.isInteger(lockedFrameId)) {
          const locked = results.find(entry => entry.frameId === lockedFrameId);
          if (!locked || !locked.result || typeof locked.result !== 'object') throw new FrameLostError();
          return rememberFrame({ tabId, frameId: locked.frameId, page: locked.result });
        }
        const candidates = frameCandidates(tabId, results);
        if (!candidates.length && options.recovery) throw new FrameLostError();
        return rememberFrame(chooseFrame(candidates));
      }
      const entry = results.find(result => result.frameId === target?.frameId);
      if (!entry || !entry.result || typeof entry.result !== 'object') {
        if (WRITE_OPS.includes(name)) throw new UnknownOperationError();
        throw new FrameLostError();
      }
      return entry.result;
    } catch (error) {
      if (name === 'cancelForm') {
        // 点「取消」会离开表单，回复可能随文档销毁而丢失；只复核是否已离开表单，绝不重放。
        const page = await operation(tabId, 'detect', undefined).catch(() => null);
        if (page && page.pageType !== 'form') return { ok: true, cancelled: true };
        throw error;
      }
      if (error instanceof UnknownOperationError && name === 'clickAdd') {
        // A lost response may follow a real click. Only inspect; never replay it.
        const page = await operation(tabId, 'detect', undefined, options).catch(error => {
          if (error instanceof UserError && error.message === CONTEXT_REFRESH_MESSAGE) throw error;
          return null;
        });
        if (page?.pageType === 'form' && [true, null].includes(page.complete)) return { clicked: true };
        throw error;
      }
      // Never replay fill or submit: a vanished response may follow a real write.
      if (!(error instanceof FrameLostError) || !options.recovery || WRITE_OPS.filter(op => op !== 'clickAdd').includes(name)) throw error;
      const page = await recoverFrame(tabId, options.recovery);
      if (name === 'detect') return page;
      if (name === 'clickAdd' && page.pageType === 'form') return { clicked: true };
      return operation(tabId, name, args, options);
    }
  }

  function showPage(page) {
    const typeNames = { list: '记录列表', form: '填写表单', applynext: '活动选择页' };
    const type = detectedLedger(page);
    setText('page-type', page ? type ? `${LEDGERS[type].name} · ${typeNames[page.pageType]}` : page.pageType === 'applynext' ? typeNames.applynext : '未识别页面' : '检测失败');
    const name = page ? activityName(page) : '';
    setText('activity-name', name);
    if (elements['activity-name']) elements['activity-name'].hidden = !name;
    if (elements['page-detection']) {
      elements['page-detection'].dataset.state = type ? 'detected' : 'error';
      elements['page-detection'].setAttribute('aria-busy', 'false');
    }
  }

  async function refreshPage() {
    if (running || refreshing || importing || checkingStructure) return;
    refreshing = true;
    detectionRevision += 1;
    activeLedger = null;
    selectedTabId = null;
    target = null;
    selectedPage = null;
    controls();
    setText('page-type', '检测中…');
    setText('activity-name', '');
    if (elements['activity-name']) elements['activity-name'].hidden = true;
    if (elements['page-detection']) {
      elements['page-detection'].dataset.state = 'reading';
      elements['page-detection'].setAttribute('aria-busy', 'true');
    }
    hint('');
    try {
      const candidates = frameCandidates(null, await inject(null, 'detect'));
      selectedPage = rememberFrame(chooseFrame(candidates));
      const type = detectedLedger(selectedPage);
      if (type) bindDetectedLedger(type);
      showPage(selectedPage);
      hint(selectedPage.pageType === 'applynext' ? '请在学校页面选择活动，再点击“检测”' : !ledgerPageMatches(selectedPage) ? ledgerPageHint() : selectedPage.pageType === 'form' && selectedPage.complete === null ? '当前表单尚未验证，开始前请核对学校页面' : selectedPage.pageType === 'form' && !selectedPage.complete ? '当前表单控件不完整，请手动点“添加”打开一张空白表单后重试' : '');
    } catch (error) {
      activeLedger = null;
      selectedPage = null;
      selectedTabId = null;
      target = null;
      showPage(null);
      hint(error instanceof UserError ? error.message : '无法读取学校页面，请在 Edge 中打开学校543页面后重试');
    } finally {
      refreshing = false;
      controls();
    }
  }

  async function downloadTemplate() {
    if (!canImport()) return;
    const revision = detectionRevision;
    const type = activeLedger;
    let url;
    const ledger = LEDGERS[type];
    const filename = `543台账-${ledger.name}.xlsx`;
    const stillValid = () => revision === detectionRevision && type === activeLedger && hasDetectedLedger();
    try {
      // 交给后台用下载 API 的「另存为」，让用户自己选保存地址
      const saved = await chrome.runtime.sendMessage({ type: 'l543:save-template', file: ledger.template, filename });
      if (saved?.ok) {
        if (stillValid()) hint('模板已保存到所选位置');
        return;
      }
      if (saved?.cancelled) {
        if (stillValid()) hint('已取消保存');
        return;                       // 用户取消「另存为」就不再偷偷下载
      }
      // 下载 API 不可用或失败时退回页面默认下载，不阻断原有功能
      const response = await fetch(chrome.runtime.getURL(ledger.template));
      if (!response.ok) throw new Error('下载失败');
      const blob = await response.blob();
      if (!canImport() || revision !== detectionRevision || type !== activeLedger) return;
      url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      shadow.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } catch (_) {
      if (stillValid()) hint('模板下载失败');
    } finally {
      if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  // 预检错误清单：只收集插件本地能判定的错误，名册/寝室号类仍须到工作台核对。
  function errorReportRows() {
    const rows = [['行号', '记录编号', '学号', '学生姓名', '错误说明']];
    for (const message of importErrors) rows.push(['整批', '', '', '', message]);
    for (const message of imageErrors) rows.push(['整批', '', '', '', message]);
    for (const record of records) {
      const messages = [...errorsFor(record), ...(record.pending || [])];
      if (!messages.length) continue;
      rows.push([
        String(record.rowNumber), record.id,
        record.student_ids.join('；'),
        record.students.map(student => student.name).join('；'),
        messages.join('；')
      ]);
    }
    return rows;
  }

  function toBase64(bytes) {
    let binary = '';
    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 0x8000));
    }
    return btoa(binary);
  }

  async function downloadErrors() {
    const rows = errorReportRows();
    const type = activeLedger || lastDetectedLedger;
    const filename = `543台账-${LEDGERS[type]?.name || '台账'}-预检错误.xlsx`;
    let url;
    try {
      const xlsx = await dependency('LedgerXlsx', 'xlsx.js');
      const bytes = xlsx.buildXlsx(rows);
      // 内容脚本没有 chrome.downloads，交给后台弹「另存为」，用户自己选保存地址。
      const saved = await chrome.runtime.sendMessage({
        type: 'l543:save-errors', filename, base64: toBase64(bytes)
      });
      if (saved?.ok) { hint('错误清单已保存到所选位置'); return; }
      if (saved?.cancelled) { hint('已取消保存'); return; }
      // 下载 API 不可用时退回页面默认下载，不阻断功能。
      const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      shadow.appendChild(anchor);
      anchor.click();
      anchor.remove();
      hint('错误清单已下载');
    } catch (_) {
      hint('错误清单下载失败');
    } finally {
      if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  function localToday() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }

  function validDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [year, month, day] = value.split('-').map(Number);
    if (year < 1 || month < 1 || month > 12 || day < 1) return false;
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  }

  // 日期输入同时接受 2026-01-01 与 2026/1/1 这类写法，内部统一成 YYYY-MM-DD。
  function normalizeDate(value) {
    const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(text(value).trim());
    if (!match) return null;
    const iso = `${match[1]}-${String(Number(match[2])).padStart(2, '0')}-${String(Number(match[3])).padStart(2, '0')}`;
    return validDate(iso) ? iso : null;
  }

  // 时间输入同时接受 16:05 与 16:05:00 / 16:05:30，秒一律忽略，内部统一成 HH:MM。
  function normalizeTime(value) {
    const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text(value).trim());
    if (!match) return null;
    const hour = Number(match[1]);
    if (hour > 23 || Number(match[2]) > 59) return null;
    if (match[3] !== undefined && Number(match[3]) > 59) return null;
    return `${String(hour).padStart(2, '0')}:${match[2]}`;
  }

  function minutes(value) {
    if (!/^\d{1,2}:\d{2}$/.test(value)) return null;
    const [hour, minute] = value.split(':').map(Number);
    return hour < 24 && minute < 60 ? hour * 60 + minute : null;
  }

  function validateRows(rows, header) {
    const columns = SCHEMAS[activeLedger];
    const indexes = columns.map(column => header.indexOf(column));
    const today = localToday();
    const output = rows.map((row, index) => {
      const data = Object.fromEntries(columns.map((column, columnIndex) => [column, text(row[indexes[columnIndex]])]));
      const ids = split(data['学号']);
      const names = split(data['学生姓名']);
      const dateColumn = { talk: '谈话日期', dorm: '走访日期', family: '联系日期' }[activeLedger];
      const record = {
        ledger: activeLedger, rowNumber: index + 2, id: data['记录编号'], type: data['谈话类型'],
        student_ids: activeLedger === 'dorm' ? [] : ids,
        students: activeLedger === 'dorm' ? [] : ids.map((studentId, position) => ({ studentId, name: names[position] || '' })),
        date: normalizeDate(data[dateColumn]) || data[dateColumn],
        startTime: normalizeTime(data['开始时间'] || '') || data['开始时间'] || '',
        endTime: normalizeTime(data['结束时间'] || '') || data['结束时间'] || '',
        location: data['谈话地点'], topics: split(data['谈话主题']),
        apartment: data['走访公寓'], bedrooms: split(data['走访寝室']),
        sendType: data['联系方式'], time: normalizeTime(data['联系时间']) || text(data['联系时间']),
        feedback: data['家长反馈'],
        content: data[{ talk: '谈话内容', dorm: '发现问题及开展工作', family: '主要内容' }[activeLedger]], photoGroup: data['照片组'].replace(/\\/g, '/'),
        errors: [], photoErrors: [], runtimeErrors: [], photo: null, ready: false, committed: false, status: ''
      };
      const add = message => record.errors.push(message);
      for (const column of columns.slice(0, -1)) if (!data[column]) add(`${column}不能为空`);
      if (activeLedger !== 'dorm') {
        if (ids.some(id => !id) || names.some(name => !name)) add('学号和学生姓名不允许空项');
        if (ids.length !== names.length) add('学号与学生姓名数量不一致');
        if (new Set(ids).size !== ids.length) add('学号不得重复');
      }
      if (record.date && !validDate(record.date)) add(`${dateColumn}必须是合法的日期（YYYY-MM-DD 或 YYYY/M/D）`);
      else if (record.date > today) add(`${dateColumn}不得晚于今天`);
      if (activeLedger === 'family') {
        if (ids.length !== 1 || names.length !== 1) add('家校联系的学号和学生姓名必须各为1人');
        if (!['电话', '邮件', '面谈', '短信联系'].includes(record.sendType)) add('联系方式只能是 电话/邮件/面谈/短信联系');
        if (data['联系时间'] && (!/^\d{1,2}:\d{2}(?::\d{2})?$/.test(data['联系时间']) || minutes(record.time) === null)) add('联系时间必须是合法的 HH:MM 或 HH:MM:SS 时间');
      } else {
        const start = minutes(record.startTime);
        const end = minutes(record.endTime);
        if (record.startTime && (start === null || (activeLedger === 'dorm' && !/^\d{2}:\d{2}$/.test(record.startTime)))) add('开始时间必须是合法的HH:MM时间');
        if (record.endTime && (end === null || (activeLedger === 'dorm' && !/^\d{2}:\d{2}$/.test(record.endTime)))) add('结束时间必须是合法的HH:MM时间');
        if (start !== null && end !== null && end <= start) add('结束时间必须严格晚于开始时间，且须在同一天');
        if (activeLedger === 'dorm') {
          if ((start !== null && start % 5) || (end !== null && end % 5)) add('走访时间分钟必须为5的倍数');
          if (record.bedrooms.some(bedroom => !bedroom)) add('走访寝室不允许空项，请用分号分隔寝室号');
          if (new Set(record.bedrooms).size !== record.bedrooms.length) add('走访寝室不允许重复项');
          const now = new Date();
          if (record.date === today && end !== null && end > now.getHours() * 60 + now.getMinutes()) add('走访结束时间不得晚于当前时间');
        } else {
          if (record.type && !['一对一谈话', '一对多谈话'].includes(record.type)) add('谈话类型只能是“一对一谈话”或“一对多谈话”');
          if (record.type === '一对一谈话' && ids.length !== 1) add('一对一谈话必须为1人');
          if (record.type === '一对多谈话' && ids.length < 2) add('一对多谈话至少为2人');
          if (record.topics.some(topic => !topic)) add('谈话主题不允许空项');
          if (record.topics.some(topic => topic && !TOPICS.has(topic))) add('谈话主题包含不支持的选项');
          if (new Set(record.topics).size !== record.topics.length) add('谈话主题不允许重复项');
        }
      }
      return record;
    });
    const byId = new Map();
    for (const record of output) {
      if (!record.id) continue;
      if (!byId.has(record.id)) byId.set(record.id, []);
      byId.get(record.id).push(record);
    }
    for (const duplicates of byId.values()) {
      if (duplicates.length > 1) for (const record of duplicates) record.errors.push('记录编号批内重复');
    }
    return output;
  }

  function assignPhotos() {
    const strict = Boolean(elements['strict-images']?.checked);
    const stem = file => file.name.replace(/\.[^.]+$/, '');
    const byStem = new Map();
    const idCounts = new Map();
    const used = new Set();
    if (strict) {
      for (const entry of imageEntries) {
        const id = stem(entry.file);
        if (!byStem.has(id)) byStem.set(id, []);
        byStem.get(id).push(entry);
      }
      for (const record of records) idCounts.set(record.id, (idCounts.get(record.id) || 0) + 1);
    }
    for (const record of records) {
      record.photoErrors = [];
      record.pending = [];
      const candidates = photoGroups.get(record.photoGroup) || [];
      if (groupErrors.has(record.photoGroup)) record.photoErrors.push(...groupErrors.get(record.photoGroup));
      const matches = strict ? (byStem.get(record.id) || []) : candidates.filter(file => stem(file) === record.id);
      if (strict) {
        record.photo = null;
        if (idCounts.get(record.id) > 1) record.photoErrors.push('严格一致：记录编号批内重复');
        if (!matches.length) record.photoErrors.push('严格一致：缺少与记录编号同名的照片');
        else if (matches.length > 1) record.photoErrors.push('严格一致：同名照片存在歧义');
        else {
          const { file, group } = matches[0];
          if (group !== record.photoGroup) record.photoErrors.push('严格一致：同名照片的照片组不一致');
          else if (!candidates.includes(file)) record.photoErrors.push('严格一致：同名照片不可用');
          else if (used.has(file)) record.photoErrors.push('严格一致：同一照片不能用于多条记录');
          else if (idCounts.get(record.id) === 1) {
            record.photo = file;
            used.add(file);
          }
        }
      } else if (matches.length > 1) {
        record.photo = null;
        record.photoErrors.push('照片歧义：照片组内有多张与记录编号同名的图片');
      } else if (matches.length === 1) {
        record.photo = matches[0];
      } else if (!candidates.length) {
        record.photo = null;
        record.pending.push(photosImported ? '待补充照片：照片组下没有可用图片' : '待选择照片');
      } else if (!candidates.includes(record.photo)) {
        record.photo = candidates[Math.floor(Math.random() * candidates.length)];
      }
    }
    // Any invalid row or broken bijection (including an unreferenced-group
    // orphan) blocks the whole strict batch, matching workbench preflight.
    if (strict && (records.some(record => record.errors.length || record.photoErrors.length) || imageEntries.some(entry => !used.has(entry.file)))) {
      for (const record of records) record.photoErrors.push('严格一致：所选照片与全部记录未形成一一对应');
    }
  }

  function render() {
    const previewLedger = activeLedger || lastDetectedLedger;
    const previewColumns = ['序号', ...(LEDGERS[previewLedger]?.preview || []), '状态'];
    const table = shadow.getElementById('preview-table');
    if (table) table.dataset.ledger = previewLedger || '';
    const heading = shadow.getElementById('preview-head');
    if (heading) {
      heading.replaceChildren();
      for (const label of previewColumns) {
        const cell = document.createElement('span');
        cell.textContent = label;
        heading.appendChild(cell);
      }
    }
    for (const record of records) record.ready = eligible(record);
    setText('total-count', records.length);
    setText('ready-count', records.filter(record => record.ready).length);
    setText('error-count', records.filter(record => errorsFor(record).length).length);
    const body = elements['preview-body'];
    if (body) {
      body.replaceChildren();
      for (const record of records) {
        const row = document.createElement('div');
        row.className = 'preview-row';
        row.setAttribute('role', 'listitem');
        const errors = errorsFor(record);
        const status = record.committed ? '已提交'
          : record.skipped ? '已跳过'
          : record.runtimeErrors.length ? '失败'
          : errors.length ? '错误'
          : !record.photo ? '待选照片'
          : record.status === '已填写（未提交）' ? record.status : '就绪';
        row.dataset.status = status;
        const names = record.students.map(student => student.name).join('；');
        const detail = record.ledger === 'dorm' ? [record.apartment, record.bedrooms.join('；')] : record.ledger === 'family' ? [record.student_ids[0], names, record.sendType] : [names];
        const values = [String(record.rowNumber - 1), ...detail, record.date, status];
        for (const value of values) {
          const cell = document.createElement('span');
          cell.textContent = value;
          row.appendChild(cell);
        }
        body.appendChild(row);
      }
      if (!records.length) {
        const row = document.createElement('div');
        row.className = 'empty-state';
        row.setAttribute('role', 'listitem');
        row.textContent = '等待导入数据';
        body.appendChild(row);
      }
    }
    const hasErrors = Boolean(
      importErrors.length || imageErrors.length ||
      records.some(record => errorsFor(record).length || record.pending?.length)
    );
    if (elements['validation-errors']) elements['validation-errors'].hidden = !hasErrors;
    if (elements['download-errors']) elements['download-errors'].hidden = !hasErrors;
    controls();
  }

  async function importExcel() {
    if (!canImport()) return;
    const detectedRevision = detectionRevision;
    const type = activeLedger;
    const files = Array.from(elements['excel-input']?.files || []);
    const revision = ++excelRevision;
    records = [];
    importErrors = [];
    if (['请选择单个.xlsx文件', 'Excel文件不能超过8MiB', 'Excel读取失败，请使用模板保存为.xlsx后重试'].includes(elements['page-hint']?.textContent)) hint('');
    setText('excel-name', files.length === 1 ? files[0].name : '未选择文件');
    if (files.length !== 1 || !/\.xlsx$/i.test(files[0].name)) {
      importErrors.push('请选择单个.xlsx文件');
      hint('请选择单个.xlsx文件');
      render();
      return;
    }
    if (files[0].size > MAX_EXCEL) {
      importErrors.push('Excel文件不能超过8MiB');
      hint('Excel文件不能超过8MiB');
      render();
      return;
    }
    importing = true;
    render();
    try {
      const xlsx = await dependency('LedgerXlsx', 'xlsx.js');
      const parsed = await xlsx.parseXlsx(await files[0].arrayBuffer());
      if (revision !== excelRevision || detectedRevision !== detectionRevision || type !== activeLedger || !hasDetectedLedger()) return;
      if (!Array.isArray(parsed.rows) || !parsed.rows.length) {
        importErrors.push('第一个工作表没有数据');
        return;
      }
      const header = parsed.rows[0].map(text);
      const columns = SCHEMAS[activeLedger];
      const missing = columns.filter(column => !header.includes(column));
      if (missing.length) {
        importErrors.push(`缺少表头列：${missing.join('、')}`);
        return;
      }
      const duplicateHeaders = columns.filter(column => header.indexOf(column) !== header.lastIndexOf(column));
      if (duplicateHeaders.length) {
        importErrors.push(`表头列重复：${duplicateHeaders.join('、')}`);
        return;
      }
      records = validateRows(parsed.rows.slice(1), header);
      if (!records.length) importErrors.push('第一个工作表没有可导入的记录');
      assignPhotos();
    } catch (_) {
      if (revision === excelRevision && detectedRevision === detectionRevision && type === activeLedger && hasDetectedLedger()) {
        importErrors.push('Excel读取失败，请使用模板保存为.xlsx后重试');
        hint('Excel读取失败，请使用模板保存为.xlsx后重试');
      }
    } finally {
      importing = false;
      render();
    }
  }

  function importImages(input) {
    if (!canImport()) return;
    if (elements['page-hint']?.textContent === '部分照片超过10MiB，请更换后重新选择照片') hint('');
    photosImported = true;
    photoGroups = new Map();
    imageEntries = [];
    groupErrors = new Map();
    imageErrors = [];
    let count = 0;
    for (const file of Array.from(input?.files || [])) {
      if (!/\.(png|jpe?g|gif)$/i.test(file.name)) continue;
      const parts = (file.webkitRelativePath || file.name).replace(/\\/g, '/').split('/').filter(Boolean);
      const group = parts.length > 2 ? parts.slice(1, -1).join('/') : '';
      imageEntries.push({ file, group });
      if (!photoGroups.has(group)) photoGroups.set(group, []);
      if (file.size > MAX_PHOTO) {
        const message = `照片“${file.name}”超过10MiB`;
        if (!groupErrors.has(group)) groupErrors.set(group, []);
        groupErrors.get(group).push(message);
        imageErrors.push(`${group || '根目录'}：${message}`);
        continue;
      }
      photoGroups.get(group).push(file);
      count += 1;
    }
    setText('image-count', `共 ${count} 张，${photoGroups.size} 个照片组`);
    if (imageErrors.length) hint('部分照片超过10MiB，请更换后重新选择照片');
    assignPhotos();
    render();
  }

  function failureMessage(reason) {
    const code = typeof reason === 'string' && /^[A-Z_]{1,40}$/.test(reason) ? reason : 'UNKNOWN';
    const ledgerMessages = {
      dorm: {
        APARTMENT_NOT_FOUND: '找不到该走访公寓，请核对名称',
        BEDROOM_NOT_FOUND: '找不到该寝室号',
        UNIT_NOT_SELECTED: '走访单元没有自动带出，请手动选择',
        TIME_INVALID: '走访时间没有被学校接受'
      },
      family: {
        SEND_TYPE_INVALID: '联系方式不在学校选项中',
        TIME_INVALID: '联系时间没有被学校接受',
        STUDENT_COUNT_INVALID: '家校联系必须且只能选择1名学生'
      }
    };
    if (Object.hasOwn(ledgerMessages[activeLedger] || {}, code)) return ledgerMessages[activeLedger][code];
    const messages = {
      FORM_NOT_EMPTY: '当前表单已有内容，请先清空或重新点“添加”',
      FORM_INCOMPLETE: '当前表单控件不完整，请手动点“添加”打开一张空白表单后重试',
      INCOMPLETE: '当前表单控件不完整，请手动点“添加”打开一张空白表单后重试',
      STUDENT_NOT_FOUND: '查不到学生，请核对学号',
      STUDENT_NAME_MISMATCH: '学号与姓名不一致',
      NAME_MISMATCH: '学号与姓名不一致',
      STUDENT_AMBIGUOUS: '学生重名，无法唯一匹配',
      AMBIGUOUS: '学生重名，无法唯一匹配',
      ACTIVITY_CHANGED: '活动已变化，请重新读取学校页面',
      UPLOAD_FAILED: '照片上传失败',
      PHOTO_UPLOAD_FAILED: '照片上传失败',
      STUDENT_MISMATCH: '学生信息不匹配',
      NOT_FOUND: '学号与姓名不匹配或查不到学生，请核对',
      NETWORK: '学生查询失败，请检查学校登录状态',
      BAD_RESPONSE: '学校返回的学生信息不完整',
      NOT_FORM: '当前不是填写表单，请重新读取学校页面',
      INVALID_INPUT: '填报数据格式不正确，请重新检查',
      TYPE_MISMATCH: '谈话类型与学生人数不符',
      STUDENT_FAILED: '学生选择失败，请人工检查学校页面',
      TOPIC_FAILED: '谈话主题选择失败，请人工检查学校页面',
      IMAGE_FAILED: '照片上传失败，请检查图片文件',
      DOCUMENT_CHANGED: '学校页面已变化，请重新读取',
      CONTROL_FAILED: '学校表单控件写入失败',
      SERIALIZE_FAILED: '学校表单校验失败，请人工检查'
    };
    return Object.hasOwn(messages, code) ? messages[code] : `学校页面操作失败（${code}），请人工检查后重试`;
  }

  async function fingerprint(record) {
    const normalize = value => text(value).replace(/\r\n?/g, '\n').normalize('NFC');
    const normalizedTime = value => value.split(':').map(part => part.padStart(2, '0')).join(':');
    // Keep talk's existing fingerprint stable so previous submissions still deduplicate.
    const data = record.ledger === 'dorm'
      ? ['dorm', normalize(record.apartment), record.bedrooms.map(normalize).sort(), record.date, normalizedTime(record.startTime), normalizedTime(record.endTime), normalize(record.content)]
      : record.ledger === 'family'
        ? ['family', record.students.map(student => [normalize(student.studentId), normalize(student.name)]), normalize(record.sendType), record.date, record.time, normalize(record.content), normalize(record.feedback)]
        : [record.students.map(student => [normalize(student.studentId), normalize(student.name)]).sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1])), record.type, record.date, normalizedTime(record.startTime), normalizedTime(record.endTime), normalize(record.location), record.topics.map(normalize).sort(), normalize(record.content)];
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(data)));
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  }

  async function submittedStore() {
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    const value = stored[STORAGE_KEY];
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  }

  function storedRecord(store, key, id) {
    return Object.hasOwn(store, key) && Object.hasOwn(store[key] || {}, id) ? store[key][id] : null;
  }

  async function saveSubmitted(key, record, hash, status = 'committed') {
    const store = await submittedStore();
    const entries = Object.hasOwn(store, key) && store[key] && typeof store[key] === 'object' ? store[key] : {};
    // Computed own properties also safely support record identifiers such as __proto__.
    await chrome.storage.local.set({ [STORAGE_KEY]: { ...store, [key]: { ...entries, [record.id]: { fingerprint: hash, status, at: new Date().toISOString() } } } });
  }

  function resultLine(record, message) {
    record.status = message;
    if (elements.results) {
      const item = document.createElement('li');
      item.textContent = `第${record.rowNumber}行（${record.id}）：${message}`;
      elements.results.appendChild(item);
    }
  }

  function progress(done, total, label = '已处理') {
    if (elements.progress) {
      elements.progress.max = Math.max(total, 1);
      elements.progress.value = done;
    }
    setText('progress-text', `${label} ${done}/${total}`);
  }

  function assertActivity(page, expected) {
    if (expected && activityId(page) && activityId(page) !== expected) throw new UserError('活动已变化，请重新读取学校页面');
  }

  async function readyForm(tabId, expectedActivity, recovery) {
    let page = await operation(tabId, 'detect', undefined, { recovery });
    assertActivity(page, expectedActivity);
    assertLedgerPage(page);
    if (page.pageType === 'list') {
      // 单独打开标签页时学校的「添加」是 window.location.href 整页跳转，
      // 会连同面板和已导入的 Excel/照片一起销毁，这里提前拦下并说明正确入口。
      if (target.frameId === 0) throw new UserError('当前 543 页面是单独打开的标签页：点“添加”会整页跳转，已导入的 Excel 和照片会丢失。请从“办事大厅 →「543」台账”在门户内打开后再填报。');
      const oldKey = target.docKey;
      const added = await operation(tabId, 'clickAdd', undefined, { recovery });
      let lockedFrameId = target.frameId;
      let addedDocument = { ...target };
      if (added.ok === false || added.clicked === false) throw new UserError('无法唯一找到“添加”按钮，请手动打开一张空白表单后重试');
      const deadline = Date.now() + 12000;
      let opened = false;
      while (Date.now() < deadline) {
        await sleep(400);
        page = await operation(tabId, 'detect', undefined, { lockedFrameId, recovery });
        lockedFrameId = target.frameId;
        assertActivity(page, expectedActivity);
        assertLedgerPage(page);
        if (page.pageType === 'list' && (target.frameId !== addedDocument.frameId || target.docKey !== addedDocument.docKey)) {
          const retry = await operation(tabId, 'clickAdd', undefined, { recovery });
          if (retry.ok === false || retry.clicked === false) throw new UserError('无法唯一找到“添加”按钮，请手动打开一张空白表单后重试');
          lockedFrameId = target.frameId;
          addedDocument = { ...target };
        }
        if (page.pageType === 'form' && [true, null].includes(page.complete) && page.docKey && page.docKey !== oldKey) {
          opened = true;
          break;
        }
      }
      if (!opened) throw new UserError('打开表单超时，请手动点“添加”后重试');
    }
    if (page.pageType === 'form' && ![true, null].includes(page.complete)) throw new UserError(failureMessage('FORM_INCOMPLETE'));
    if (page.pageType !== 'form' || ![true, null].includes(page.complete)) throw new UserError('请先在学校页面打开记录列表或完整表单');
    assertLedgerPage(page, true);
    return page;
  }

  async function waitAfterSubmit(tabId, before, recovery, expectedActivity) {
    const deadline = Date.now() + 150000;
    while (Date.now() < deadline) {
      if (contextStopped) return false;
      await sleep(400);
      let results;
      try {
        results = await inject(tabId, 'detect');
      } catch (error) {
        // Navigation can briefly leave no injectable document. Keep the bounded wait.
        if (error instanceof FrameLostError) continue;
        throw error;
      }
      const original = results.find(entry => entry.frameId === before.frameId);
      if (original) {
        const page = original.result;
        if (!page || typeof page !== 'object') continue;
        assertActivity(page, expectedActivity);
        if (page.pageType === 'list' && ledgerPageMatches(page)) {
          rememberFrame({ tabId, frameId: original.frameId, page });
          return true;
        }
      } else {
        const candidates = frameCandidates(tabId, results).filter(candidate => candidate.page.pageType === 'list' && ledgerPageMatches(candidate.page));
        if (!candidates.length) continue;
        const replacement = chooseFrame(candidates);
        assertActivity(replacement.page, expectedActivity);
        rememberFrame(replacement);
        return true;
      }
    }
    return false;
  }

  async function photoPayload(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
    const types = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif' };
    const type = types[file.name.split('.').pop().toLowerCase()];
    return { name: file.name, mime: type, base64: btoa(binary) };
  }

  async function fillRecord(tabId, record, expectedActivity) {
    if (!hasDetectedLedger() || tabId !== selectedTabId || record.ledger !== activeLedger) throw new UserError(ledgerPageHint());
    const revision = detectionRevision;
    const image = await photoPayload(record.photo);
    for (;;) {
      if (revision !== detectionRevision || !hasDetectedLedger() || record.ledger !== activeLedger) throw new UserError(ledgerPageHint());
      const page = await readyForm(tabId, expectedActivity, record.recovery);
      if (revision !== detectionRevision || !hasDetectedLedger() || record.ledger !== activeLedger) throw new UserError(ledgerPageHint());
      const before = { ...target };
      try {
        const students = record.students.map(student => ({ id: student.studentId, name: student.name }));
        const common = { date: record.date, content: record.content, image, docKey: page.docKey };
        const op = { talk: 'fill', dorm: 'fillDorm', family: 'fillFamily' }[record.ledger];
        const args = record.ledger === 'dorm' ? {
          ...common, apartment: record.apartment, bedrooms: record.bedrooms,
          startTime: record.startTime, endTime: record.endTime
        } : record.ledger === 'family' ? {
          ...common, students, sendType: record.sendType, time: record.time, feedback: record.feedback
        } : {
          recordId: record.id, talkType: record.type,
          students,
          date: record.date, startTime: record.startTime.padStart(5, '0'), endTime: record.endTime.padStart(5, '0'),
          location: record.location, topics: record.topics, content: record.content,
          image, docKey: page.docKey
        };
        const filled = await operation(tabId, op, args);
        if (filled.ok !== true) {
          let message = failureMessage(filled.reason);
          if (filled.detail && typeof filled.detail === 'object' && !Array.isArray(filled.detail)) {
            const detail = filled.detail;
            const parts = [];
            for (const [key, label, limit] of [['missing', '缺', 5], ['sample', '样例', 10], ['keys', 'keys', 30]]) {
              if (Array.isArray(detail[key])) parts.push(`${label}：${detail[key].filter(value => typeof value === 'string').slice(0, limit).map(value => value.slice(0, 120)).join('、') || '—'}`);
            }
            for (const key of ['options', 'scrolled', 'selectedCount']) {
              if (Number.isInteger(detail[key]) && detail[key] >= 0) parts.push(key === 'options' ? `下拉 ${detail[key]} 项` : `${key}：${detail[key]}`);
            }
            if (Number.isInteger(detail.panelOptions) && detail.panelOptions >= 0) parts.push(`panelOptions：${detail.panelOptions}`);
            else if (detail.panelOptions && typeof detail.panelOptions === 'object') {
              const counts = {};
              for (const key of ['reset', 'final']) {
                if (Number.isInteger(detail.panelOptions[key]) && detail.panelOptions[key] >= 0) counts[key] = detail.panelOptions[key];
              }
              if (Object.keys(counts).length) parts.push(`panelOptions：${JSON.stringify(counts)}`);
            }
            for (const key of ['triedApi', 'popupSeen']) {
              if (typeof detail[key] === 'boolean') parts.push(`${key}：${detail[key]}`);
            }
            for (const key of ['searchValue', 'inputValue']) {
              if (typeof detail[key] === 'string') parts.push(`${key}：${detail[key].slice(0, 160)}`);
            }
            for (const key of ['step', 'errorName']) {
              if (typeof detail[key] === 'string' && /^[A-Za-z_]{1,30}$/.test(detail[key])) parts.push(`${key}：${detail[key]}`);
            }
            if (typeof detail.wanted === 'string') parts.push(`wanted：${detail.wanted.slice(0, 20)}`);
            if (Array.isArray(detail.available)) parts.push(`available：${detail.available.filter(value => typeof value === 'string').slice(0, 8).map(value => value.slice(0, 20)).join('、') || '—'}`);
            if (parts.length) message += `（${parts.join('；')}）`;
          }
          throw new UserError(message);
        }
        if (record.ledger === 'family') {
          record.fillWarnings = Array.isArray(filled.warnings)
            ? filled.warnings.filter(value => typeof value === 'string' && (/^[A-Za-z0-9_:.-]{1,40}$/.test(value) || /^sendType:(电话|邮件|面谈|短信联系)$/.test(value))).slice(0, 4)
            : [];
        }
        return before;
      } catch (error) {
        if (!(error instanceof FrameLostError)) throw error;
        await recoverFrame(tabId, record.recovery);
        // A missing response is not permission to replay a write into the same document.
        if (target.frameId === before.frameId && target.docKey === before.docKey) throw new FrameLostError();
      }
    }
  }

  async function waitForSubmitSlot() {
    const stored = await chrome.storage.local.get(LAST_SUBMIT_KEY);
    const previous = stored[LAST_SUBMIT_KEY];
    if (typeof previous === 'number' && Number.isFinite(previous) && previous > 0) lastSubmitAt = Math.max(lastSubmitAt, previous);
    while (!stopRequested) {
      const remaining = lastSubmitAt ? SUBMIT_INTERVAL - (Date.now() - lastSubmitAt) : 0;
      if (remaining <= 0) return true;
      setText('progress-text', `等待 ${Math.ceil(remaining / 1000)} 秒（每 ${SUBMIT_INTERVAL / 1000} 秒最多提交 1 条）`);
      await sleep(Math.min(500, remaining));
    }
    setText('progress-text', '已停止（未提交当前记录）');
    return false;
  }

  async function confirmSubmittedRecord(tabId, before, record, key, expectedActivity) {
    let returnedToList = false;
    try { returnedToList = await waitAfterSubmit(tabId, before, record.recovery, expectedActivity); }
    catch (_) { /* A lost frame is not proof that the list has loaded. */ }
    if (returnedToList) {
      record.committed = true;
      resultLine(record, '提交成功');
      try {
        await saveSubmitted(key, record, record.fingerprint, 'committed');
        return true;
      } catch (_) {
        hint('该条已提交，但保存去重记录失败。已停止，请勿重复提交');
        return false;
      }
    }
    const message = '已提交，但页面未返回列表';
    record.runtimeErrors.push(message);
    resultLine(record, message);
    hint('已提交，但页面未返回列表。已停止整批，请到学校页面人工核对，不要重复提交');
    try {
      await saveSubmitted(key, record, record.fingerprint, 'unknown');
    } catch (_) { hint('页面未返回列表且保存去重记录失败，请勿重复提交，请到学校页面人工核对'); }
    return false;
  }

  async function fillOnlyRecord(tabId, record) {
    progress(0, 1, '试填');
    const expectedActivity = activityId(selectedPage);
    const initial = await operation(tabId, 'detect', undefined, { recovery: record.recovery });
    assertActivity(initial, expectedActivity);
    assertLedgerPage(initial);
    if (!['form', 'list'].includes(initial.pageType)) throw new UserError('请先在学校页面选择活动并打开记录列表或表单');
    const currentActivity = activityId(initial) || expectedActivity;
    record.recovery.activity = currentActivity;
    selectedPage = { ...initial, activityId: currentActivity };
    showPage(selectedPage);
    if (stopRequested) {
      hint('已停止，尚未写入学校页面');
      return;
    }
    await fillRecord(tabId, record, currentActivity);
    const warnings = record.ledger === 'family' && Array.isArray(record.fillWarnings) ? record.fillWarnings : [];
    resultLine(record, '已填写（未提交）' + (warnings.length ? `（提示：${warnings.join(', ')}）` : ''));
    const message = '请到学校页面核对填写结果；确认无误后点学校页面的‘取消’放弃这次试填，再取消勾选正式填报';
    if (elements.results) {
      const item = document.createElement('li');
      item.textContent = message;
      elements.results.appendChild(item);
    }
    progress(1, 1);
    setText('progress-text', '试填完成（未提交）');
    hint(message);
  }

  async function start() {
    if (!canImport()) return;
    assignPhotos();
    render();
    if (records.some(record => record.ledger !== activeLedger)) { hint('记录类型与检测结果不一致，请重新导入'); return; }
    const fillOnly = Boolean(elements['fill-only']?.checked);
    const batch = fillOnly ? records.filter(eligible).slice(0, 1) : records.filter(canPreflight);
    if (!batch.length) return;
    const confirmation = fillOnly ? '将只填写第 1 条记录，不会提交。继续？' : `即将向学校提交 ${batch.length} 条${LEDGERS[activeLedger].name}记录，提交后不可编辑。请确认已打开正确的543页面，填报期间不要切换或关闭该标签页。`;
    if (!window.confirm(confirmation)) return;
    const { ledgerWindows } = visibleLedgerDocuments();
    runningFrameWindow = [...ledgerWindows].find(current => current.document.documentElement.dataset.ledger543DocKey === target?.docKey) || (ledgerWindows.size === 1 ? [...ledgerWindows][0] : null);
    running = true;
    stopRequested = false;
    contextStopped = false;
    for (const record of batch) {
      record.studentErrors = [];
      record.recovery = { used: false, activity: activityId(selectedPage) };
    }
    const tabId = selectedTabId;
    let processed = 0;
    let halted = false;
    if (elements.results) elements.results.replaceChildren();
    controls();
    // A separate early-return branch keeps trial fills out of the formal batch.
    if (fillOnly) {
      try {
        await fillOnlyRecord(tabId, batch[0]);
      } catch (error) {
        const message = error instanceof UserError && error.message === failureMessage('FORM_NOT_EMPTY') ? '当前表单已有内容，请先点学校页面的“取消”放弃上次试填后重试' : error instanceof UserError ? error.message : '填写失败，请检查学校页面和照片后重试';
        resultLine(batch[0], message);
        hint(message);
        setText('progress-text', '试填已停止（未提交）');
      } finally {
        running = false;
        controls();
        render();
      }
      return;
    }
    const preflightLabel = activeLedger === 'dorm' ? '提交预检（无需学生查询）' : '学生预检';
    progress(0, batch.length, preflightLabel);
    try {
      const initial = await operation(tabId, 'detect', undefined, { recovery: batch[0].recovery });
      const expectedActivity = activityId(selectedPage);
      assertActivity(initial, expectedActivity);
      assertLedgerPage(initial);
      if (!['form', 'list'].includes(initial.pageType)) throw new Error('请先在学校页面选择活动并打开记录列表或表单');
      const currentActivity = activityId(initial) || expectedActivity;
      for (const record of batch) record.recovery.activity = currentActivity;
      const activityKey = currentActivity || activityName(initial) || activityName(selectedPage) || 'unknown';
      const key = activeLedger === 'talk' ? activityKey : `${activeLedger}:${activityKey}`;
      selectedPage = { ...initial, activityId: currentActivity };
      showPage(selectedPage);
      let store;
      try {
        store = await submittedStore();
      } catch (_) {
        throw new Error('无法读取提交记录，为防止重复提交，已停止');
      }
      // Complete every student's read-only preflight before the first write.
      for (let index = 0; index < batch.length; index += 1) {
        if (stopRequested) break;
        const record = batch[index];
        record.fingerprint = await fingerprint(record);
        const previous = storedRecord(store, key, record.id);
        if (previous) {
          if (previous.fingerprint === record.fingerprint) {
            if (previous.status === 'unknown') {
              const message = '上次结果未知，请先到学校页面核对';
              record.runtimeErrors.push(message);
              resultLine(record, message);
              hint(message);
              setText('progress-text', '已停止（上次结果未知）');
              return;
            }
            record.committed = true;
            resultLine(record, '已提交，跳过');
          } else {
            record.runtimeErrors.push('记录编号内容已变更，禁止重复提交');
            resultLine(record, '记录编号内容已变更，禁止重复提交');
          }
          processed += 1;
        } else {
          for (const student of record.ledger === 'dorm' ? [] : record.students) {
            let reason = '';
            try {
              const checked = await operation(tabId, 'preflightStudent', { studentId: student.studentId, studentName: student.name }, { recovery: record.recovery });
              if (checked.ok !== true) reason = failureMessage(checked.reason);
            } catch (error) {
              if (error instanceof UserError && error.message === CONTEXT_REFRESH_MESSAGE) throw error;
              reason = error instanceof UserError && error.message === '扩展后台未就绪，请重新点一次' ? error.message : '学生查询未完成，请检查学校页面后重试';
            }
            if (reason) record.studentErrors.push(`${student.studentId}/${student.name}：${reason}`);
          }
          if (record.studentErrors.length) {
            resultLine(record, '学生预检未通过，本批暂不提交');
            processed += 1;
          } else record.status = record.ledger === 'dorm' ? '无需学生预检' : '学生预检通过';
        }
        progress(index + 1, batch.length, preflightLabel);
        render();
      }
      if (stopRequested) {
        hint('已停止，尚未写入学校页面');
        return;
      }
      if (batch.some(record => record.studentErrors.length)) {
        hint('预检未通过，本批未提交任何记录，请修正后重试');
        setText('progress-text', '已停止（预检未通过）');
        render();
        return;
      }
      progress(processed, batch.length);
      for (const record of batch) {
        if (!eligible(record)) continue;
        if (stopRequested) break;
        let submitting = false;
        let beforeSubmit = null;
        try {
          beforeSubmit = await fillRecord(tabId, record, currentActivity);
          try {
            if (!await waitForSubmitSlot()) break;
            // Recheck the exact form immediately before dispatch, including DormitoryAdd.
            const submitPage = await operation(tabId, 'detect', undefined, { lockedFrameId: beforeSubmit.frameId });
            assertActivity(submitPage, currentActivity);
            assertLedgerPage(submitPage, true);
            if (submitPage.docKey !== beforeSubmit.docKey) throw new FrameLostError();
          } catch (error) {
            halted = true;
            throw error;
          }
          try {
            // Persist at the dispatch boundary, before any submit request can run.
            // Keep the reservation for every outcome, including a lost response.
            lastSubmitAt = Date.now();
            await chrome.storage.local.set({ [LAST_SUBMIT_KEY]: lastSubmitAt });
          } catch (_) {
            halted = true;
            throw new UserError(`无法读取或保存提交时间，为保证每 ${SUBMIT_INTERVAL / 1000} 秒最多提交 1 条，已停止`);
          }
          progress(processed, batch.length, '正在提交');
          submitting = true;
          const submitted = await operation(tabId, 'submit');
          const outcome = submitted.kind || submitted.status || submitted.outcome || submitted.state || (submitted.committed ? 'committed' : submitted.rejected ? 'rejected' : 'unknown');
          if (outcome === 'committed') {
            submitting = false;
            halted = !await confirmSubmittedRecord(tabId, beforeSubmit, record, key, currentActivity);
          } else if (outcome === 'time_conflict') {
            submitting = false;
            record.skipped = '时间冲突';
            resultLine(record, '时间冲突，已跳过');
            // 学校因「同一时间段已有谈话」拒收：先点「确定」关提示，再点「取消」回列表继续。
            let cancelled = false;
            // 留一点时间给弹层和遮罩退场，否则「取消」可能被遮罩挡住。
            await sleep(400);
            try {
              const result = await operation(tabId, 'cancelForm');
              // NOT_FORM 说明点「确定」后页面已经自己回到列表，同样算返回成功。
              cancelled = result.cancelled === true || result.reason === 'NOT_FORM';
            } catch (error) {
              // 返回列表会换文档，脚本回复可能丢失，此时按已返回处理。
              cancelled = error instanceof FrameLostError;
            }
            if (cancelled) {
              // 让目标与页面状态跟到列表，下一条的 readyForm 才能直接点「添加」。
              try {
                const page = await operation(tabId, 'detect', undefined);
                if (page && page.pageType === 'list') { selectedPage = page; showPage(page); }
              } catch (_) { /* 下一条会重新检测 */ }
              hint(`第${record.rowNumber}行谈话时间冲突，已跳过；继续下一条`);
            } else {
              record.skipped = '时间冲突，未返回列表';
              halted = true;
              hint('谈话时间冲突，但未能自动点“取消”返回列表。已停止，请手动返回列表后重新开始');
            }
          } else if (outcome === 'rejected') {
            record.runtimeErrors.push('学校拒绝提交');
            resultLine(record, '提交失败：学校拒绝');
            halted = true;
            hint('学校拒绝提交，已停止后续记录，请到学校页面检查');
          } else {
            record.runtimeErrors.push('结果未知，请人工核对，不要重复提交');
            resultLine(record, '结果未知');
            halted = true;
            hint('请到学校页面人工核对这条记录，不要重复提交');
            try {
              await saveSubmitted(key, record, record.fingerprint, 'unknown');
            } catch (_) { hint('结果未知且保存去重记录失败，请勿重复提交，请到学校页面人工核对'); }
          }
        } catch (error) {
          if (submitting) {
            // A real navigation can destroy executeScript's reply. Inspect only;
            // never repeat submit, and confirm the list before declaring success.
            halted = !await confirmSubmittedRecord(tabId, beforeSubmit, record, key, currentActivity);
          } else {
            const message = error instanceof UserError ? error.message : '填写失败，请检查学校页面和照片后重试';
            record.runtimeErrors.push(message);
            resultLine(record, message);
          }
          if (!submitting && (error instanceof UnknownOperationError || (error instanceof UserError && error.message === CONTEXT_REFRESH_MESSAGE))) {
            halted = true;
            hint(error.message);
          }
        }
        processed += 1;
        progress(processed, batch.length);
        render();
        if (halted) break;
      }
      if (!halted) hint(stopRequested ? '已停止，当前记录已处理完毕' : '本批处理完成，请核对逐条结果');
    } catch (error) {
      hint(error instanceof UserError ? error.message : '预检未完成，已停止且尚未写入。请检查学校页面、学生信息和本地存储后重试');
    } finally {
      running = false;
      controls();
      render();
    }
  }

  function bindDetectedLedger(type) {
    if (lastDetectedLedger !== type) {
      excelRevision += 1;
      records = [];
      importErrors = [];
      imageErrors = [];
      photoGroups = new Map();
      imageEntries = [];
      groupErrors = new Map();
      photosImported = false;
      for (const id of ['excel-input', 'images-input', 'image-files-input']) {
        const input = shadow.getElementById(id);
        if (input) input.value = '';
      }
      setText('excel-name', '未选择文件');
      setText('image-count', '共 0 张，0 个照片组');
      elements.results?.replaceChildren();
      progress(0, 0);
    }
    lastDetectedLedger = type;
    activeLedger = type;
    render();
  }

  async function inspectStructure() {
    if (checkingStructure || running || importing || refreshing) return;
    checkingStructure = true;
    controls();
    let item = elements.results?.querySelector('[data-l543-structure]');
    if (!item && elements.results) {
      item = document.createElement('li');
      item.setAttribute('data-l543-structure', '');
      elements.results.appendChild(item);
    }
    if (item) item.textContent = '正在读取当前页面结构…';
    try {
      let frameId = target?.frameId;
      let tabId = target?.tabId ?? selectedTabId;
      const detected = await inject(tabId, 'detect');
      let current = detected.find(entry => entry.frameId === frameId && entry.result && typeof entry.result === 'object');
      if (!current) {
        const known = frameCandidates(tabId, detected).filter(candidate => ['form', 'list'].includes(candidate.page.pageType));
        if (known.length) {
          const candidate = chooseFrame(known);
          frameId = candidate.frameId;
          tabId = candidate.tabId;
          current = detected.find(entry => entry.frameId === frameId);
        }
      }
      if (current) {
        tabId = current.tabId ?? tabId;
        rememberFrame({ tabId, frameId, page: current.result });
        if (current.result.pageType === 'list') {
          const added = await operation(tabId, 'clickAdd');
          if (added.clicked !== true) {
            const reasons = { not_found: '页面里找不到“添加”按钮，请手动打开表单后重试', ambiguous: '无法唯一找到“添加”按钮，请手动打开表单后重试', not_list: '当前页面不是记录列表，请重新读取后重试' };
            throw new UserError(reasons[added.reason] || '无法打开表单，请手动点“添加”后重试');
          }
          let page;
          for (let attempt = 0; attempt < 2; attempt += 1) {
            await sleep(1500);
            page = await operation(tabId, 'detect', undefined, { lockedFrameId: frameId });
            if (page.pageType !== 'list') break;
          }
          frameId = target.frameId;
          selectedPage = page;
          showPage(page);
        }
      }
      const snapshots = await inject(tabId, 'structure');
      if (!Number.isInteger(frameId)) {
        // New ledger types have no HeartAdd/HeartList route. Select a unique
        // control-bearing frame without changing the form-filling target/state.
        const scored = snapshots.filter(entry => entry.result && Array.isArray(entry.result.inputs) &&
          detected?.some(page => page.frameId === entry.frameId)).map(entry => ({ entry,
            score: entry.result.inputs.length + entry.result.selects.length + entry.result.textareas.length }));
        const highest = Math.max(0, ...scored.map(candidate => candidate.score));
        const best = scored.filter(candidate => candidate.score === highest);
        if (best.length !== 1) throw new UserError('无法唯一确定待检查页面，请打开一张台账表单后重试');
        frameId = best[0].entry.frameId;
      }
      const snapshot = snapshots.find(entry => entry.frameId === frameId)?.result;
      if (!snapshot || typeof snapshot.url_path !== 'string' || !Array.isArray(snapshot.inputs)) {
        throw new UserError('结构检查失败，目标页面已变化，请重新打开表单后重试');
      }
      if (item) item.textContent = JSON.stringify(snapshot, null, 2);
    } catch (error) {
      if (item) item.textContent = `结构检查失败：${error instanceof UserError ? error.message : '无法读取当前页面结构，请重新打开学校表单后重试'}`;
    } finally {
      checkingStructure = false;
      controls();
    }
  }

  async function diagnosePage() {
    if (diagnosing) return;
    diagnosing = true;
    try {
      if (selectedTabId == null || !target) await refreshPage();
      if (selectedTabId == null || !target) return;
      const diagnostic = await operation(selectedTabId, 'diagnose');
      if (elements.results) {
        const item = document.createElement('li');
        item.textContent = JSON.stringify(diagnostic, null, 2);
        elements.results.appendChild(item);
      }
    } catch (error) {
      hint(error instanceof UserError ? error.message : '诊断未完成，请重新读取学校页面后重试');
    } finally { diagnosing = false; }
  }

  function init() {
    for (const id of IDS) {
      elements[id] = shadow.getElementById(id);
      if (!elements[id]) console.warn(`543填报：缺少页面元素 #${id}，已跳过相关界面操作`);
    }
    elements.l543Structure = shadow.getElementById('l543Structure');
    bind('l543Structure', 'click', inspectStructure);
    for (const id of ['pick-images-files', 'image-files-input']) {
      elements[id] = shadow.getElementById(id);
    }
    bind('download-template', 'click', downloadTemplate);
    bind('download-errors', 'click', downloadErrors);
    bind('refresh-page', 'click', refreshPage);
    bind('pick-excel', 'click', () => { if (canImport()) elements['excel-input']?.click(); });
    bind('excel-input', 'change', importExcel);
    bind('pick-images', 'click', () => { if (canImport()) elements['images-input']?.click(); });
    bind('images-input', 'change', event => importImages(event.target));
    if (elements['strict-images']) elements['strict-images'].checked = false;
    bind('strict-images', 'change', () => {
      if (!canImport()) return;
      assignPhotos();
      render();
    });
    const syncFillOnlyHint = () => {
      if (elements['fill-only-hint']) elements['fill-only-hint'].hidden = !elements['fill-only']?.checked;
      controls();
    };
    bind('fill-only', 'change', syncFillOnlyHint);
    syncFillOnlyHint();
    bind('start', 'click', start);
    bind('stop', 'click', () => {
      stopRequested = true;
      hint('正在停止，将完成当前记录后停止');
      controls();
    });
    const extraPicker = shadow.getElementById('pick-images-files');
    const extraInput = shadow.getElementById('image-files-input');
    if (extraPicker && extraInput) {
      extraPicker.addEventListener('click', () => { if (canImport()) extraInput.click(); });
      extraInput.addEventListener('change', () => importImages(extraInput));
    }
    setText('image-count', '共 0 张，0 个照片组');
    render();
    if (!selectedPage) {
      setText('page-type', '待检测');
      hint('请先点击“检测”');
    }
    initPanelControls();
    document.addEventListener('keydown', event => {
      if (!event.ctrlKey || !event.altKey || event.repeat || (event.code !== 'KeyD' && event.key?.toLowerCase() !== 'd')) return;
      event.preventDefault();
      void diagnosePage();
    });
    void (async () => {
      try {
        await chrome.runtime.sendMessage({ type: 'l543:ping' });
      } catch (error) {
        if (/invalidated/i.test(String(error))) hint(CONTEXT_REFRESH_MESSAGE);
      }
    })();
  }

  function clampPosition(position) {
    const rect = host.getBoundingClientRect();
    return {
      left: Math.max(0, Math.min(position.left, Math.max(0, window.innerWidth - rect.width))),
      top: Math.max(0, Math.min(position.top, Math.max(0, window.innerHeight - rect.height)))
    };
  }

  function positionPanel(position) {
    draggedPosition = clampPosition(position);
    host.style.setProperty('position', 'fixed', 'important');
    host.style.setProperty('right', 'auto', 'important');
    host.style.setProperty('bottom', 'auto', 'important');
    host.style.setProperty('left', `${draggedPosition.left}px`, 'important');
    host.style.setProperty('top', `${draggedPosition.top}px`, 'important');
  }

  function panelSizeLimits() {
    const maxWidth = Math.max(1, window.innerWidth - 16);
    const maxHeight = Math.max(1, window.innerHeight - 16);
    return { minWidth: Math.min(300, maxWidth), minHeight: Math.min(240, maxHeight), maxWidth, maxHeight };
  }

  function applyPanelSize() {
    const panel = shadow.getElementById('l543-panel');
    if (!panel || !panelSize) return;
    const limits = panelSizeLimits();
    panel.style.width = `${Math.max(limits.minWidth, Math.min(panelSize.width, limits.maxWidth))}px`;
    panel.style.height = `${Math.max(limits.minHeight, Math.min(panelSize.height, limits.maxHeight))}px`;
  }

  function savePanelGeometry() {
    const values = {};
    if (draggedPosition) values[POSITION_KEY] = draggedPosition;
    if (panelSize) values[SIZE_KEY] = panelSize;
    void chrome.storage.local.set(values).catch(() => hint('无法保存面板大小和位置，请重试'));
  }

  function initPanelResize() {
    const panel = shadow.getElementById('l543-panel');
    let origin = null;
    const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
    for (const handle of panel.querySelectorAll('[data-resize]')) {
      handle.addEventListener('pointerdown', event => {
        if (event.button !== 0 || panel.classList.contains('is-collapsed')) return;
        const rect = host.getBoundingClientRect();
        origin = { x: event.clientX, y: event.clientY, rect, edge: handle.dataset.resize, pointerId: event.pointerId };
        positionPanel({ left: rect.left, top: rect.top });
        panel.classList.add('is-resizing');
        handle.setPointerCapture(event.pointerId);
        event.preventDefault();
        event.stopPropagation();
      });
      handle.addEventListener('pointermove', event => {
        if (!origin || origin.pointerId !== event.pointerId) return;
        const { rect, edge } = origin;
        const limits = panelSizeLimits();
        const dx = event.clientX - origin.x;
        const dy = event.clientY - origin.y;
        let { left, top, right, bottom } = rect;
        if (edge.includes('e')) right = left + clamp(rect.width + dx, limits.minWidth, Math.min(limits.maxWidth, window.innerWidth - left));
        if (edge.includes('s')) bottom = top + clamp(rect.height + dy, limits.minHeight, Math.min(limits.maxHeight, window.innerHeight - top));
        if (edge.includes('w')) left = clamp(rect.left + dx, Math.max(0, right - limits.maxWidth), right - limits.minWidth);
        if (edge.includes('n')) top = clamp(rect.top + dy, Math.max(0, bottom - limits.maxHeight), bottom - limits.minHeight);
        panelSize = { width: right - left, height: bottom - top };
        applyPanelSize();
        positionPanel({ left, top });
      });
      const finishResize = event => {
        if (!origin || origin.pointerId !== event.pointerId) return;
        origin = null;
        panel.classList.remove('is-resizing');
        if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
        savePanelGeometry();
      };
      handle.addEventListener('pointerup', finishResize);
      handle.addEventListener('pointercancel', finishResize);
      handle.addEventListener('lostpointercapture', finishResize);
    }
    panel.querySelector('[data-resize="se"]')?.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const rect = host.getBoundingClientRect();
      const step = event.shiftKey ? 40 : 10;
      panelSize = {
        width: rect.width + (event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0),
        height: rect.height + (event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0)
      };
      applyPanelSize();
      positionPanel({ left: rect.left, top: rect.top });
      savePanelGeometry();
    });
  }

  function initPanelControls() {
    initPanelResize();
    shadow.getElementById('help-toggle')?.addEventListener('click', () => {
      const help = shadow.getElementById('help');
      if (!help) return;
      help.hidden = !help.hidden;
      shadow.getElementById('help-toggle').setAttribute('aria-expanded', String(!help.hidden));
    });
    shadow.getElementById('panel-collapse')?.addEventListener('click', () => {
      const collapsed = host.classList.toggle('is-collapsed');
      // The supplied stylesheet keys its compact mode off the inner aside.
      shadow.getElementById('l543-panel')?.classList.toggle('is-collapsed', collapsed);
      const button = shadow.getElementById('panel-collapse');
      button?.setAttribute('aria-expanded', String(!collapsed));
      button?.setAttribute('aria-label', collapsed ? '展开面板' : '折叠面板');
      button?.setAttribute('title', collapsed ? '展开面板' : '折叠面板');
      if (!collapsed) applyPanelSize();
      if (draggedPosition) positionPanel(draggedPosition);
    });
    shadow.getElementById('panel-close')?.addEventListener('click', () => {
      void setPanelOpen(false, true).catch(() => hint('无法保存面板状态，请重试'));
    });
    const drag = shadow.getElementById('panel-drag');
    let origin = null;
    drag?.addEventListener('pointerdown', event => {
      if (event.button !== 0 || event.composedPath().some(node => node instanceof Element && node.matches('button,a,input,select,textarea'))) return;
      const rect = host.getBoundingClientRect();
      origin = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, pointerId: event.pointerId };
      drag.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    drag?.addEventListener('pointermove', event => {
      if (!origin || origin.pointerId !== event.pointerId) return;
      positionPanel({ left: origin.left + event.clientX - origin.x, top: origin.top + event.clientY - origin.y });
    });
    const finishDrag = event => {
      if (!origin || origin.pointerId !== event.pointerId) return;
      origin = null;
      if (drag.hasPointerCapture(event.pointerId)) drag.releasePointerCapture(event.pointerId);
      if (draggedPosition) void chrome.storage.local.set({ [POSITION_KEY]: draggedPosition }).catch(() => hint('无法保存面板位置，请重试'));
    };
    drag?.addEventListener('pointerup', finishDrag);
    drag?.addEventListener('pointercancel', finishDrag);
    drag?.addEventListener('lostpointercapture', finishDrag);
    window.addEventListener('resize', () => {
      if (!isOpen) return;
      applyPanelSize();
      const rect = host.getBoundingClientRect();
      positionPanel(draggedPosition || { left: rect.left, top: rect.top });
    });
  }

  async function mountPanel() {
    host = document.createElement('div');
    host.id = 'l543-host';
    host.style.setProperty('position', 'fixed', 'important');
    host.style.setProperty('right', '16px', 'important');
    host.style.setProperty('top', '16px', 'important');
    host.style.setProperty('z-index', '2147483647', 'important');
    host.style.setProperty('display', 'none', 'important');
    shadow = host.attachShadow({ mode: 'open' });
    document.documentElement.appendChild(host);
    const [markup, stylesheet, stored] = await Promise.all([
      fetch(chrome.runtime.getURL('panel.html')).then(response => { if (!response.ok) throw new Error('PANEL_FAILED'); return response.text(); }),
      fetch(chrome.runtime.getURL('panel.css')).then(response => { if (!response.ok) throw new Error('PANEL_FAILED'); return response.text(); }),
      chrome.storage.local.get([POSITION_KEY, SIZE_KEY])
    ]);
    // Only packaged extension markup is parsed; imported values always use textContent.
    const parsed = new DOMParser().parseFromString(markup, 'text/html');
    const style = document.createElement('style');
    style.textContent = stylesheet;
    shadow.appendChild(style);
    for (const node of Array.from(parsed.body.childNodes)) shadow.appendChild(document.importNode(node, true));
    // The host owns fixed positioning so drag coordinates move the whole panel.
    // The inner aside supplies sizing; the host supplies screen coordinates.
    const panel = shadow.getElementById('l543-panel');
    if (panel) {
      panel.style.position = 'relative';
      panel.style.top = 'auto';
      panel.style.right = 'auto';
    }
    init();
    const position = stored[POSITION_KEY];
    if (position && Number.isFinite(position.left) && Number.isFinite(position.top)) draggedPosition = position;
    const size = stored[SIZE_KEY];
    if (size && Number.isFinite(size.width) && size.width > 0 && Number.isFinite(size.height) && size.height > 0) panelSize = size;
    applyPanelSize();
    if (isOpen && ledgerContextVisible) {
      host.style.removeProperty('display');
      if (draggedPosition) positionPanel(draggedPosition);
    }
  }

  async function setPanelOpen(value, remove = false) {
    isOpen = value;
    openRevision += 1;
    const saving = chrome.storage.local.set({ [OPEN_KEY]: value });
    if (isOpen) {
      if (!ledgerContextVisible) { await saving; return; }
      if (!mounting) mounting = mountPanel().catch(error => { host?.remove(); mounting = null; throw error; });
      await Promise.all([mounting, saving]);
      if (isOpen && ledgerContextVisible) {
        if (!host.isConnected) document.documentElement.appendChild(host);
        host.style.removeProperty('display');
        applyPanelSize();
        if (draggedPosition) positionPanel(draggedPosition);
      }
    } else if (host) {
      host.style.setProperty('display', 'none', 'important');
      if (remove) host.remove();
    }
    await saving;
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || message?.type !== 'l543:toggle') return false;
    syncLedgerContext();
    if (!ledgerContextVisible) { respond({ ok: false }); return false; }
    setPanelOpen(!isOpen).then(() => respond({ ok: true }), () => {
      hint('扩展面板加载失败，请重新点一次');
      respond({ ok: false });
    });
    return true;
  });

  // Read only URLs and layout, never business data or iframe src attributes.
  // Same-origin traversal sees the loaded document, including navigations that
  // leave src unchanged; inaccessible/cross-origin frames fail closed.
  function visibleLedgerDocuments() {
    const documents = new Set();
    const ledgerWindows = new Set();
    let visible = false;
    const visit = current => {
      try {
        const doc = current.document;
        documents.add(doc);
        const url = new URL(current.location.href);
        if (url.origin !== 'https://me.swpu.edu.cn' || doc.visibilityState === 'hidden' || current.innerWidth <= 0 || current.innerHeight <= 0) return;
        if (/^\/studentwork\/InstructorWorkApply\/(?:Heart|Dormitory|Family)(?:List|Add)$/i.test(url.pathname)) { visible = true; ledgerWindows.add(current); }
        for (const frame of doc.querySelectorAll('iframe,frame')) {
          let shown = frame.isConnected;
          for (let node = frame; shown && node; node = node.parentElement) {
            const style = current.getComputedStyle(node);
            if (node.hidden || style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility) || Number(style.opacity) === 0 || style.contentVisibility === 'hidden') shown = false;
          }
          const rect = frame.getBoundingClientRect();
          if (shown && rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 && rect.left < current.innerWidth && rect.top < current.innerHeight && frame.contentWindow) visit(frame.contentWindow);
        }
      } catch (_) { /* An unloaded, removed or foreign frame is not a ledger. */ }
    };
    visit(window);
    return { visible, documents, ledgerWindows };
  }

  let contextMisses = 0;
  function syncLedgerContext() {
    const { visible, documents, ledgerWindows } = visibleLedgerDocuments();
    ledgerContextVisible = visible;
    // iframe 内换页有一瞬间既不可见也不在台账列表里，连续多次才算真的离开。
    const lost = !visible || (runningFrameWindow && !ledgerWindows.has(runningFrameWindow));
    contextMisses = running && lost ? contextMisses + 1 : 0;
    if (running && contextMisses >= 4) {
      contextStopped = true;
      stopRequested = true;
      hint('已离开台账页面，填报已停止；返回后请手动重新开始');
      controls();
    }
    if (host) {
      if (visible && isOpen) {
        if (!host.isConnected) document.documentElement.appendChild(host);
        host.style.removeProperty('display');
      } else host.style.setProperty('display', 'none', 'important');
    }
    if (visible && isOpen && !mounting) {
      mounting = mountPanel().catch(() => { host?.remove(); mounting = null; });
    }
    if (typeof MutationObserver !== 'undefined') {
      for (const [doc, observer] of watchedDocuments) {
        if (!documents.has(doc)) { observer.disconnect(); watchedDocuments.delete(doc); }
      }
      for (const doc of documents) {
        if (watchedDocuments.has(doc) || !doc.documentElement) continue;
        const observer = new MutationObserver(mutations => {
          if (mutations.some(item => item.target !== host && !host?.contains(item.target))) syncLedgerContext();
        });
        observer.observe(doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'style', 'class', 'hidden'] });
        watchedDocuments.set(doc, observer);
      }
    }
    return visible;
  }

  const initialRevision = openRevision;
  chrome.storage.local.get(OPEN_KEY).then(stored => {
    if (openRevision === initialRevision) {
      isOpen = stored[OPEN_KEY] !== false;
      syncLedgerContext();
    }
  }).catch(() => console.warn('543填报：扩展面板加载失败，请重新点一次'));

  syncLedgerContext();
  // Persistent cheap layout/URL fallback covers history changes, stylesheet
  // changes, late loading and replacement, without a business detect heartbeat.
  setInterval(syncLedgerContext, 500);
  window.addEventListener('load', syncLedgerContext, true);
  window.addEventListener('resize', syncLedgerContext);
  document.addEventListener('visibilitychange', syncLedgerContext);
})();
