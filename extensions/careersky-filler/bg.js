/* MV3 relay only. Secrets/files remain in panel memory; never log RPCs.
 * RPC: {type:'careersky:command', op, args:{}, tabId?, runId?, actionId?, resumeBase64?}.
 * bind -> {tabId,path}; startRun requires runId/tabId. All DOM writes require
 * that run and args.studentId. Critical writes additionally require actionId.
 * Only rearmLogin can rearm a dispatched login, after fresh DOM captcha rejection.
 */
'use strict';
importScripts('pageops.js');

const HOST = 'https://swpu.careersky.cn/*';
const ORIGIN = 'https://swpu.careersky.cn';
const ROUTES = new Set(['/jixun/Account/signIn', '/jixun/Account/Default',
  '/jixun/UserInfo/RegisterUser', '/jixun/UserInfo/BindWx', '/jixun/Interest/Interest']);
// The school links use mixed case ("/jixun/Account/default"); always compare the
// canonical spelling so route checks do not depend on the site's casing.
const routeOf = (value) => {
  const lower = String(value || '').toLowerCase();
  for (const route of ROUTES) if (route.toLowerCase() === lower) return route;
  return null;
};
const OPS = new Set(['inspect', 'loginPrefill', 'loginSubmit', 'registerBasics',
  'registerSelections', 'setBirthDate', 'phoneOpen', 'phoneSubmit', 'registerSubmit',
  'skipWechat', 'resumeOpen', 'jobFill', 'attachResume', 'aiOptimize', 'resumeSave',
  'resumeState', 'exportOpen', 'exportChoose', 'goHome', 'logout', 'downloadState']);
const READONLY = new Set(['inspect', 'resumeState', 'downloadState']);
const CRITICAL = new Set(['loginSubmit', 'registerSubmit', 'attachResume',
  'aiOptimize', 'resumeSave', 'exportChoose', 'logout']);
const MAX_RESUME_CHARS = 34 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RUN_KEY = 'careersky:run';
const DOWNLOAD_KEY = 'careersky:download';
let activeDownloadRun = null;
const COMMON = ['studentId'];
const BASICS = [...COMMON, 'name', 'password', 'confirmation', 'gender', 'phone'];
const FIELDS = {
  inspect: COMMON, loginPrefill: COMMON, loginSubmit: COMMON,
  registerBasics: BASICS, registerSelections: [...COMMON, 'major'],
  setBirthDate: [...COMMON, 'birthDate'], phoneOpen: [...COMMON, 'phone'],
  phoneSubmit: [...COMMON, 'phone', 'otp'],
  registerSubmit: [...BASICS, 'birthDate', 'major', 'classSelection'],
  jobFill: [...COMMON, 'jobTitle', 'responsibilities', 'requirements']
};
const PAGE_CODES = new Set(('DOM_OPERATION_FAILED UNSUPPORTED_OPERATION TOP_LEVEL_REQUIRED '
  + 'ORIGIN_NOT_ALLOWED PAGE_NOT_READY WRONG_PAGE INVALID_ARGUMENTS ACCOUNT_MISMATCH '
  + 'ACCOUNT_NOT_LOCKED CONTROL_DISABLED FIELD_AMBIGUOUS DOM_AMBIGUOUS BUTTON_AMBIGUOUS '
  + 'FIELD_NOT_EDITABLE READBACK_FAILED CONFIRMATION_MISMATCH GENDER_AMBIGUOUS '
  + 'SELECT_NOT_INSPECTED POPUP_AMBIGUOUS POPUP_CLOSED SELECT_TIMEOUT SELECT_SCROLL_STALLED '
  + 'SELECT_LIMIT CLASS_AMBIGUOUS OPTION_AMBIGUOUS OPTION_NOT_FOUND CASCADE_AMBIGUOUS '
  + 'GRADE_CHANGED GRADE_NOT_LOCKED BIRTH_DATE_REQUIRES_PICKER INVALID_BIRTH_DATE '
  + 'DATE_PICKER_NOT_INSPECTED DATE_PICKER_TIMEOUT DATE_NAVIGATION_LIMIT DATE_DISABLED '
  + 'LOGIN_FIELDS_REQUIRED PHONE_MISMATCH PHONE_MODAL_NOT_INSPECTED PHONE_NOT_VERIFIED '
  + 'AGREEMENT_NOT_INSPECTED ATTACH_READBACK_FAILED BIRTH_DATE_FAILED CASCADE_TIMEOUT CONTROL_AMBIGUOUS EXPORT_MODAL_NOT_OPEN INVALID_RESUME_BASE64 RESUME_TOO_LARGE UNKNOWN_ROUTE UNSUPPORTED_TEMPLATE DATE_PICKER_AMBIGUOUS UPLOAD_INPUT_NOT_FOUND UPLOAD_INPUT_INVALID WRONG_STEP').split(' '));
const failures = new WeakSet();
function fail(code) { const error = { code }; failures.add(error); throw error; }
function record(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function keys(value, allowed) {
  return record(value) && Object.keys(value).every((key) => allowed.includes(key));
}
function exact(value, allowed) { return keys(value, allowed) && Object.keys(value).length === allowed.length; }
function success(data) { return { ok: true, data }; }
function failure(code) { return { ok: false, error: { code } }; }
function trustedSender(sender) {
  const panel = chrome.runtime.getURL('panel.html');
  const origin = `chrome-extension://${chrome.runtime.id}`;
  if (sender && sender.id === chrome.runtime.id && sender.url === panel &&
    panel === `${origin}/panel.html` && (!sender.origin || sender.origin === origin)) return true;
  // The floating panel is a content script on the school page (top frame only).
  if (!sender || sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0) return false;
  let url;
  try { url = new URL(sender.url); } catch (_) { return false; }
  return url.origin === ORIGIN;
}
function validateMessage(message) {
  if (!keys(message, ['type', 'op', 'args', 'tabId', 'runId', 'actionId', 'resumeBase64']) ||
      message.type !== 'careersky:command' || typeof message.op !== 'string') fail('INVALID_REQUEST');
  if (!OPS.has(message.op) && !['bind', 'startRun', 'setActiveStudent', 'rearmLogin'].includes(message.op)) fail('UNSUPPORTED_OPERATION');
  if (message.op === 'attachResume') {
    if (typeof message.resumeBase64 !== 'string' || !message.resumeBase64) fail('INVALID_ARGUMENTS');
    if (message.resumeBase64.length > MAX_RESUME_CHARS) fail('RESUME_TOO_LARGE');
  } else if (Object.hasOwn(message, 'resumeBase64')) fail('INVALID_ARGUMENTS');
  const { resumeBase64, ...smallMessage } = message;
  let encoded;
  try { encoded = JSON.stringify(smallMessage); } catch (_) { fail('INVALID_ARGUMENTS'); }
  if (new TextEncoder().encode(encoded).length > 64 * 1024) fail('PAYLOAD_TOO_LARGE');
  const args = message.args === undefined ? {} : message.args;
  const fields = FIELDS[message.op] || (['bind', 'startRun'].includes(message.op) ? [] : COMMON);
  if (!keys(args, fields) || Object.values(args).some((value) => typeof value !== 'string')) fail('INVALID_ARGUMENTS');
  if (!['bind', 'startRun'].includes(message.op) && !READONLY.has(message.op) &&
      (typeof args.studentId !== 'string' || !/^\d{1,64}$/.test(args.studentId))) fail('INVALID_ARGUMENTS');
  if (args.studentId !== undefined && !/^\d{1,64}$/.test(args.studentId)) fail('INVALID_ARGUMENTS');
  if (message.op !== 'bind' && (!Number.isInteger(message.tabId) || message.tabId < 0)) fail('INVALID_TAB');
  if ((message.op !== 'bind' && !READONLY.has(message.op)) &&
      (typeof message.runId !== 'string' || !UUID.test(message.runId))) fail('RUN_REQUIRED');
  if ((CRITICAL.has(message.op) || message.op === 'rearmLogin') &&
      (typeof message.actionId !== 'string' || !UUID.test(message.actionId))) fail('ACTION_ID_REQUIRED');
  return { ...message, args };
}
function safeTab(tab) {
  let url;
  try { url = new URL(tab.url); } catch (_) { fail('TAB_NOT_ALLOWED'); }
  if (url.origin !== ORIGIN || url.username || url.password) fail('TAB_NOT_ALLOWED');
  const route = routeOf(url.pathname);
  if (!route) fail('UNKNOWN_ROUTE');
  // Pending navigations must not move a write onto another origin/account page.
  if (tab.pendingUrl && tab.pendingUrl !== tab.url) fail('TAB_NAVIGATING');
  return { tabId: tab.id, path: route };
}
async function getTab(tabId) {
  let tab;
  try { tab = await chrome.tabs.get(tabId); } catch (_) { fail('TAB_NOT_FOUND'); }
  if (!tab || tab.id !== tabId) fail('TAB_NOT_FOUND');
  return safeTab(tab);
}
async function originTab(tabId) {
  let tab;
  try { tab = await chrome.tabs.get(tabId); } catch (_) { fail('TAB_NOT_FOUND'); }
  if (!tab || tab.id !== tabId) fail('TAB_NOT_FOUND');
  let url;
  try { url = new URL(tab.url); } catch (_) { fail('TAB_NOT_ALLOWED'); }
  if (url.origin !== ORIGIN || url.username || url.password) fail('TAB_NOT_ALLOWED');
  return { tabId: tab.id, path: routeOf(url.pathname) || url.pathname };
}
async function bind(sender) {
  // A content-script panel already knows its tab; trust only its own top frame.
  if (sender && sender.tab && Number.isInteger(sender.tab.id) && sender.tab.id >= 0) {
    let url;
    try { url = new URL(sender.url); } catch (_) { fail('TAB_NOT_ALLOWED'); }
    if (url.origin !== ORIGIN) fail('TAB_NOT_ALLOWED');
    return success({ tabId: sender.tab.id, path: routeOf(url.pathname) || url.pathname });
  }
  let active, all;
  try {
    active = await chrome.tabs.query({ active: true, currentWindow: true, url: HOST });
    all = await chrome.tabs.query({ url: HOST });
  } catch (_) { fail('TAB_QUERY_FAILED'); }
  if (!Array.isArray(active) || !Array.isArray(all)) fail('TAB_QUERY_FAILED');
  const candidates = active.length === 1 ? active : active.length === 0 && all.length === 1 ? all : [];
  if (candidates.length !== 1) fail(all.length === 0 ? 'TAB_NOT_FOUND' : 'TAB_AMBIGUOUS');
  return success(await getTab(candidates[0].id));
}
async function load(area, key) {
  try { return await chrome.storage[area].get(key); } catch (_) { fail('STORAGE_UNAVAILABLE'); }
}
async function save(area, values) {
  try { await chrome.storage[area].set(values); } catch (_) { fail('STORAGE_UNAVAILABLE'); }
}
function sameRecord(actual, expected) {
  return exact(actual, Object.keys(expected)) && Object.keys(expected).every((key) => actual[key] === expected[key]);
}
async function studentHash(studentId) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${ORIGIN}\n${studentId}`));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
// The content script cannot read chrome.downloads, so the worker records the last
// resume download it renamed and the driver polls this marker instead.
async function downloadState() {
  const saved = (await load('session', DOWNLOAD_KEY))[DOWNLOAD_KEY];
  const valid = saved && typeof saved.studentId === 'string' && /^\d{1,64}$/.test(saved.studentId) && Number.isInteger(saved.at);
  return success(valid ? { studentId: saved.studentId, at: saved.at } : { studentId: '', at: 0 });
}
async function startRun(message) {
  // A batch may start on any page of the school origin; the driver itself sends
  // the tab back to a working route before doing anything.
  const tab = await originTab(message.tabId);
  const saved = (await load('session', RUN_KEY))[RUN_KEY];
  // A new batch may move to another tab only when that tab is gone or no batch is
  // still active anywhere; a live driver elsewhere must not be forked.
  if (saved && saved.tabId !== message.tabId) {
    let alive = false;
    try { await getTab(saved.tabId); alive = true; } catch (_) { alive = false; }
    if (alive) {
      const state = (await chrome.storage.session.get('careersky:batch'))['careersky:batch'];
      if (state && state.active) fail('RUN_TAB_MISMATCH');
    }
  }
  const run = { runId: message.runId, tabId: message.tabId };
  activeDownloadRun = null;
  await save('session', { [RUN_KEY]: run });
  if (!sameRecord((await load('session', RUN_KEY))[RUN_KEY], run)) fail('STORAGE_VERIFY_FAILED');
  activeDownloadRun = run;
  return success(tab);
}
function cleanPageResponse(results, op) {
  if (!Array.isArray(results) || results.length !== 1 || !record(results[0]) ||
      results[0].frameId !== 0 || results[0].error) fail('INVALID_PAGE_RESPONSE');
  const result = results[0].result;
  if (keys(result, ['ok', 'code', 'op', 'detail']) && Object.hasOwn(result, 'detail') &&
      !(typeof result.detail === 'string' && /^[a-z0-9:._-]{1,60}$/i.test(result.detail))) fail('INVALID_PAGE_RESPONSE');
  if (['ok', 'code', 'op', 'detail'].includes('detail') && result && Object.hasOwn(result, 'detail') &&
      record(result) && result.ok === false && !keys(result, ['detail', 'ok', 'code', 'op'])) fail('INVALID_PAGE_RESPONSE');
  if (record(result) && result.ok === false && result.op === op && PAGE_CODES.has(result.code) &&
      keys(result, ['ok', 'code', 'op', 'detail'])) {
    return { ok: false, error: { code: result.code, ...(result.detail ? { detail: result.detail } : {}) } };
  }
  if (!exact(result, ['ok', 'value']) || result.ok !== true) fail('INVALID_PAGE_RESPONSE');
  const value = result.value;
  if (op === 'inspect') {
    const fields = ['pageReady', 'kind', 'accountId', 'phoneVerified', 'classSelection', 'loginError', 'registrationErrors'];
    const errorFields = ['studentId', 'name', 'password', 'confirmation', 'gender', 'birthDate',
      'education', 'majorType', 'grade', 'department', 'major', 'classSelection', 'phone'];
    if (!exact(value, fields) || value.pageReady !== true || !['login', 'register', 'unknown'].includes(value.kind) ||
        !(value.accountId === null || (Number.isSafeInteger(value.accountId) && value.accountId >= 0)) ||
        typeof value.phoneVerified !== 'boolean' ||
        !(value.classSelection === null || (typeof value.classSelection === 'string' && value.classSelection.length <= 512)) ||
        ![null, 'captcha', 'credentials'].includes(value.loginError) || !Array.isArray(value.registrationErrors) ||
        value.registrationErrors.length > errorFields.length || !value.registrationErrors.every((key) => errorFields.includes(key))) fail('INVALID_PAGE_RESPONSE');
  } else if (op === 'resumeState') {
    const fields = ['route', 'hash', 'step', 'uploadModal', 'fileInputPresent', 'jobStepReady', 'exportModal', 'loggedOut', 'parsed'];
    if (!exact(value, fields) || typeof value.route !== 'string' || value.route.length > 80 || !ROUTES.has(value.route) ||
        typeof value.hash !== 'string' || value.hash.length > 200 ||
        !/^(?:#\/resume[1-5](?:\/\d+){0,2})?$/.test(value.hash) ||
        !(value.step === null || (Number.isInteger(value.step) && value.step >= 1 && value.step <= 5)) ||
        !fields.slice(3).every((key) => typeof value[key] === 'boolean')) fail('INVALID_PAGE_RESPONSE');
  } else if (op === 'registerSelections') {
    if (!exact(value, ['readback', 'classSelection']) || value.readback !== true ||
        typeof value.classSelection !== 'string' || !value.classSelection || value.classSelection.length > 512) fail('INVALID_PAGE_RESPONSE');
  } else if (['loginPrefill', 'registerBasics', 'setBirthDate'].includes(op)) {
    if (!exact(value, ['readback']) || value.readback !== true) fail('INVALID_PAGE_RESPONSE');
  } else if (op === 'resumeOpen') {
    if (!((exact(value, ['navigating']) && value.navigating === true) ||
        (exact(value, ['ready']) && value.ready === true))) fail('INVALID_PAGE_RESPONSE');
  } else if (op === 'attachResume') {
    if (!exact(value, ['attached', 'size']) || value.attached !== true ||
        !Number.isSafeInteger(value.size) || value.size <= 0) fail('INVALID_PAGE_RESPONSE');
  } else if (['loginSubmit', 'phoneOpen', 'phoneSubmit', 'registerSubmit', 'skipWechat', 'jobFill',
    'aiOptimize', 'resumeSave', 'exportOpen', 'exportChoose', 'goHome', 'logout'].includes(op)) {
    if (!exact(value, ['dispatched']) || value.dispatched !== true) fail('INVALID_PAGE_RESPONSE');
  } else fail('INVALID_PAGE_RESPONSE');
  return success(value);
}
async function dispatch(message) {
  await getTab(message.tabId);
  let results;
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId: message.tabId, frameIds: [0] }, world: 'ISOLATED',
      func: globalThis.CareerSkyPageOperation, args: [message.op, message.op === 'attachResume'
        ? { ...message.args, resumeBase64: message.resumeBase64 } : message.args]
    });
  } catch (_) { fail('EXECUTION_UNKNOWN'); }
  return cleanPageResponse(results, message.op);
}
async function command(message, sender) {
  if (message.op === 'bind') return bind(sender);
  if (message.op === 'startRun') return startRun(message);
  if (message.op === 'downloadState') return downloadState();
  await getTab(message.tabId);
  const run = (await load('session', RUN_KEY))[RUN_KEY];
  if (run && run.tabId !== message.tabId) fail('RUN_TAB_MISMATCH');
  // rearm is allowed to cross batches for a stage that never reached the site;
  // it validates its own run/entry rules and writes nothing else.
  if (message.op === 'rearmLogin') return rearmLogin(message);
  if (!READONLY.has(message.op) && (!run || run.runId !== message.runId)) fail('RUN_MISMATCH');
  if (message.op === 'setActiveStudent') {
    const updated = { runId: run.runId, tabId: run.tabId, activeStudentId: message.args.studentId };
    activeDownloadRun = null;
    await save('session', { [RUN_KEY]: updated });
    if (!sameRecord((await load('session', RUN_KEY))[RUN_KEY], updated)) fail('STORAGE_VERIFY_FAILED');
    activeDownloadRun = updated;
    return success({ activeStudentId: updated.activeStudentId });
  }
  if (!CRITICAL.has(message.op)) return dispatch(message);
  const hash = await studentHash(message.args.studentId);
  const stageKey = `careersky:journal:${hash}:${message.op}`;
  const actionKey = `careersky:action:${message.actionId.toLowerCase()}`;
  const existing = await load('local', [stageKey, actionKey]);
  // Only the two server submissions are one-shot per student. Uploading the same
  // file, re-running the optimizer, saving, exporting and logging out are
  // repeatable, so a retry must not be walled off by an earlier attempt; the
  // exact actionId is still single-use for every critical op.
  const ONE_SHOT = new Set(['loginSubmit', 'registerSubmit']);
  const stageBlocked = Object.hasOwn(existing, stageKey) && ONE_SHOT.has(message.op) &&
    !(message.op === 'loginSubmit' && existing[stageKey].result === 'rejected_rearmed');
  if (stageBlocked || Object.hasOwn(existing, actionKey)) fail('REPLAY_BLOCKED');
  const entry = { runId: message.runId, studentHash: hash, stage: message.op,
    actionId: message.actionId.toLowerCase(), started: Date.now(), result: 'started' };
  await save('local', { [stageKey]: entry, [actionKey]: entry });
  const readback = await load('local', [stageKey, actionKey]);
  if (!sameRecord(readback[stageKey], entry) || !sameRecord(readback[actionKey], entry)) fail('STORAGE_VERIFY_FAILED');
  let response;
  try {
    response = await dispatch(message);
  } catch (error) {
    // A click that navigates destroys the page world before it can answer. If the
    // tab has left the page the click belonged to, the click demonstrably worked;
    // anything else stays unknown and blocks a resend.
    const NAVIGATES = { loginSubmit: '/jixun/Account/signIn',
      registerSubmit: '/jixun/UserInfo/RegisterUser', skipWechat: '/jixun/UserInfo/BindWx',
      resumeOpen: '/jixun/Account/Default', goHome: '/jixun/Interest/Interest',
      logout: '/jixun/Account/Default' };
    if (Object.hasOwn(NAVIGATES, message.op)) {
      let after = null;
      try { after = await getTab(message.tabId); } catch (_) { after = null; }
      if (after && after.path !== NAVIGATES[message.op]) {
        const moved = { ...entry, result: 'dispatched' };
        await save('local', { [stageKey]: moved, [actionKey]: moved });
        return success({ dispatched: true });
      }
    }
    // Even executeScript timeout/navigation errors may have happened after click.
    await save('local', { [stageKey]: { ...entry, result: 'unknown' }, [actionKey]: { ...entry, result: 'unknown' } });
    throw error;
  }
  const finished = { ...entry, result: response.ok ? 'dispatched' : 'rejected' };
  await save('local', { [stageKey]: finished, [actionKey]: finished });
  return response;
}

async function rearmLogin(message) {
  const hash = await studentHash(message.args.studentId);
  const stageKey = `careersky:journal:${hash}:loginSubmit`;
  const existing = await load('local', stageKey);
  const entry = existing[stageKey];
  if (!entry || !['dispatched', 'rejected', 'rejected_rearmed'].includes(entry.result)) fail('REARM_NOT_ALLOWED');
  // A rejected stage never reached the site, so it is rearmable even from an
  // earlier batch; a dispatched stage must belong to the current run.
  if (entry.result !== 'rejected' && entry.runId !== message.runId) fail('REARM_NOT_ALLOWED');
  const tab = await getTab(message.tabId);
  if (tab.path !== '/jixun/Account/signIn') fail('REARM_NOT_ALLOWED');
  let response;
  try { response = await dispatch({ ...message, op: 'inspect' }); } catch (_) { fail('REARM_NOT_ALLOWED'); }
  if (!response.ok || response.data.kind !== 'login' ||
      (await getTab(message.tabId)).path !== '/jixun/Account/signIn') fail('REARM_NOT_ALLOWED');
  // A page-level rejection (control missing / disabled) never reached the site,
  // so it may be retried; a dispatched attempt needs an explicit captcha error.
  if (entry.result === 'dispatched' && response.data.loginError !== 'captcha') fail('REARM_NOT_ALLOWED');
  // No rearm stage/action index: repeated captcha failures must be rearmable.
  // Leave every old login action index untouched so those UUIDs cannot replay.
  if (entry.result === 'rejected_rearmed') return success({ rearmed: true });
  const rearmed = { ...entry, result: 'rejected_rearmed', rearmedAt: Date.now() };
  await save('local', { [stageKey]: rearmed });
  if (!sameRecord((await load('local', stageKey))[stageKey], rearmed)) fail('STORAGE_VERIFY_FAILED');
  return success({ rearmed: true });
}

// Hydrate only non-secret run metadata on a worker restart. The normal RPC queue
// waits for this one read, so a new run cannot race an old download-name snapshot.
let queue = load('session', RUN_KEY).then((saved) => {
  const run = saved[RUN_KEY];
  if (run && UUID.test(run.runId) && Number.isInteger(run.tabId) &&
      typeof run.activeStudentId === 'string' && /^\d{1,64}$/.test(run.activeStudentId)) activeDownloadRun = run;
}).catch(() => {});
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!trustedSender(sender)) { sendResponse(failure('SENDER_NOT_ALLOWED')); return false; }
  let request;
  try { request = validateMessage(message); } catch (error) {
    sendResponse(failure(failures.has(error) ? error.code : 'INVALID_REQUEST'));
    return false;
  }
  const operation = queue.then(() => command(request, sender));
  queue = operation.then(() => undefined, () => undefined);
  operation.then(sendResponse, (error) => sendResponse(failure(failures.has(error) ? error.code : 'INTERNAL_ERROR')));
  return true;
});

// The floating panel (content script) keeps the batch in chrome.storage.session:
// memory only, cleared when the browser closes. Enable that access level here
// because session storage is restricted to trusted contexts by default.
const allowSessionPanel = () => {
  try { chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' }).catch(() => {}); } catch (_) {}
};
allowSessionPanel();

// The toolbar action opens the legacy side panel when it is still installed.
chrome.runtime.onInstalled.addListener(() => {
  allowSessionPanel();
  if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
});

function schoolDownload(item) {
  return [item.referrer, item.finalUrl, item.url].some((source) => {
    try { return new URL(source).origin === ORIGIN; } catch (_) { return false; }
  });
}
// Synchronous suggest only for an identified school resume download. Never keep
// unrelated downloads pending, and never register a global default filename.
try {
  chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
    const studentId = activeDownloadRun && activeDownloadRun.activeStudentId;
    if (!studentId || !/^\d{1,64}$/.test(studentId) || !item ||
        typeof item.filename !== 'string' || !/\.(docx|pdf)$/i.test(item.filename) || !schoolDownload(item)) return false;
    try { suggest({ filename: `简历导出/${studentId}_行政总裁.docx`, conflictAction: 'uniquify' }); } catch (_) {}
    try { chrome.storage.session.set({ [DOWNLOAD_KEY]: { studentId, at: Date.now() } }); } catch (_) {}
    return false;
  });
} catch (_) { /* downloads permission/API unavailable: never block the batch. */ }
