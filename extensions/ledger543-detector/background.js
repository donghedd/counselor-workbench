"use strict";

importScripts("executor.js");
// Detection sends counts only. Explicitly connected task operations are fixed,
// document-bound; authentication remains exclusively in this worker.
const DEFAULT_SERVER = "http://127.0.0.1:8787";
const SCHOOL_PATTERN = "https://me.swpu.edu.cn/*";
const HEARTBEAT_ALARM = "ledger543-heartbeat";
const STORAGE_KEYS = ["server_url", "token", "client_instance", "task_generation", "task_journal", "task_receipts", "last_control_diagnostic"];
const executor = Ledger543Executor.createDriver();
let clientInstance = "";
let generation = "";
let journal = null;
let receipts = [];
const memoryResults = new Map();
let taskBlocked = false;
let pendingResult = null;
let taskTimer;
let pollQueued = false;
let taskActiveUntil = 0;
let executionState = "disconnected";
let executionError = null;
let controlDiagnostic = null;
function validateNavigationDiagnostic(value) {
  const labels = ["添加", "新增", "添加记录", "新增记录", "添加谈心谈话", "新增谈心谈话", ""];
  const identifier = item => typeof item === "string" && (item === "" || /^[A-Za-z][A-Za-z0-9_-]{0,29}$/.test(item) && !/\d{4}/.test(item));
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 3 ||
      !Object.keys(value).every(key => ["phase", "markers", "candidates"].includes(key)) ||
      !["list.enter", "heart.inspect"].includes(value.phase) || !Array.isArray(value.markers) ||
      value.markers.length !== 1 || !["ADD_ENTRY", "ADD_ENTRY_AMBIGUOUS", "ADD_CLICK_FAILED", "ADD_NAV_FAILED", "ACT_GLOBAL_READ", "ACT_GLOBAL_MISSING", "ACT_NAME_DERIVED"].includes(value.markers[0]) ||
      !Array.isArray(value.candidates) || value.candidates.length > 6 || value.candidates.some(item =>
        !item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).length !== 4 ||
        !Object.keys(item).every(key => ["tag", "id", "cls", "text"].includes(key)) ||
        !["BUTTON", "A", "INPUT", "DIV", "SPAN", ""].includes(item.tag) || !identifier(item.id) || !identifier(item.cls) || !labels.includes(item.text))) return null;
  return { phase: value.phase, markers: value.markers.slice(), candidates: value.candidates.map(item => ({ tag: item.tag, id: item.id, cls: item.cls, text: item.text })) };
}
async function statusWithNavigationDiagnostic() {
  const saved = await chrome.storage.local.get(["nav_diagnostic", "bind_diag"]);
  return { ...publicStatus(), nav_diagnostic: validateNavigationDiagnostic(saved.nav_diagnostic) || undefined,
    bind_diag: validateBindDiagnostic(saved.bind_diag) || undefined };
}
function validateBindDiagnostic(value) {
  const steps = ["ACT_GLOBAL_MISSING", "INDEX_NAV", "INFO_CLICK", "ADD_CLICK", "ADD_NOT_FOUND", "ADD_AMBIGUOUS", "NEW_DOC_WAIT_FAILED", "CONTROLS_MISSING", "THEME_MISSING"];
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 4 ||
      !Object.keys(value).every(key => ["chosen", "flow", "steps", "last_step"].includes(key)) ||
      !["direct", "index"].includes(value.flow) || !Array.isArray(value.steps) || !value.steps.length || value.steps.length > steps.length ||
      !value.steps.every(step => steps.includes(step)) || new Set(value.steps).size !== value.steps.length ||
      !steps.includes(value.last_step) || !value.steps.includes(value.last_step)) return null;
  const chosen = value.chosen;
  const optional = ["renderer", "init_fn", "init_threw"];
  if (!chosen || typeof chosen !== "object" || Array.isArray(chosen) || Object.keys(chosen).length < 4 || Object.keys(chosen).length > 7 ||
      !Object.keys(chosen).every(key => ["page_type", "usable", "visible", "missing_count", ...optional].includes(key)) ||
      !["HeartAdd", "HeartList", "ApplyNext", "Index", "other"].includes(chosen.page_type) ||
      typeof chosen.usable !== "boolean" || typeof chosen.visible !== "boolean" ||
      !Number.isInteger(chosen.missing_count) || chosen.missing_count < 0 || chosen.missing_count > 17 ||
      optional.some(key => Object.prototype.hasOwnProperty.call(chosen, key) && typeof chosen[key] !== "boolean")) return null;
  return { chosen: { page_type: chosen.page_type, usable: chosen.usable, visible: chosen.visible, missing_count: chosen.missing_count,
    ...Object.fromEntries(optional.filter(key => Object.prototype.hasOwnProperty.call(chosen, key)).map(key => [key, chosen[key]])) },
    flow: value.flow, steps: value.steps.slice(), last_step: value.last_step };
}
const state = {
  serverUrl: DEFAULT_SERVER,
  token: "",
  connected: false,
  error: "",
  scanComplete: false,
  matchedCount: 0,
};
let operationTail = Promise.resolve();
let scanQueued = false;
let scanRunning = false;
let scanAgain = false;
let debounceTimer;

function validateServerUrl(value) {
  // Check the raw authority as well: URL normalization must not hide a path,
  // empty userinfo, alternate numeric IP, query, or fragment.
  if (typeof value !== "string" ||
      !/^http:\/\/(?:127\.0\.0\.1|localhost):[0-9]{1,5}\/?$/.test(value)) {
    throw new Error("工作台地址必须为 http://127.0.0.1:端口 或 http://localhost:端口。");
  }
  const url = new URL(value);
  const port = Number(value.match(/:([0-9]+)\/?$/)[1]);
  if (port < 1 || port > 65535 || url.username || url.password) {
    throw new Error("工作台端口须为 1–65535。");
  }
  // Keep an explicit port, including :80, so the persisted endpoint validates
  // identically after a worker restart.
  return "http://" + url.hostname + ":" + port;
}

function matchesLedgerFrame(value) {
  try {
    const url = new URL(value);
    return url.origin === "https://me.swpu.edu.cn" &&
      /^\/studentwork\/InstructorWorkApply\/(?:Index|ApplyNext|HeartList|HeartAdd)$/i.test(url.pathname);
  } catch {
    return false;
  }
}

function publicStatus() {
  return {
    ok: true,
    server_url: state.serverUrl,
    paired: Boolean(state.token),
    connected: state.connected,
    connection: state.connected ? "connected" : (state.error ? "error" : "unpaired"),
    error: state.error || undefined,
    message: state.error || (state.connected ? "已连接工作台，仅检测已打开的543页面。" : "请在工作台生成配对码后配对。"),
    scan_complete: state.scanComplete,
    matched_count: state.matchedCount,
    execution_state: executionState,
    execution_error: executionError || undefined,
    control_diagnostic: controlDiagnostic || undefined,
  };
}

function enqueue(operation) {
  const result = operationTail.then(operation);
  // Keep the queue usable after a failed operation, without unhandled rejects.
  operationTail = result.catch(() => {});
  return result;
}

async function initialize() {
  try {
    if (chrome.storage.local.setAccessLevel) {
      await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
    }
    const saved = await chrome.storage.local.get(STORAGE_KEYS);
    if (saved.server_url) state.serverUrl = validateServerUrl(saved.server_url);
    if (typeof saved.token === "string" && saved.token) state.token = saved.token;
    clientInstance = typeof saved.client_instance === "string" && saved.client_instance || crypto.randomUUID();
    generation = typeof saved.task_generation === "string" && saved.task_generation || crypto.randomUUID();
    journal = saved.task_journal || null;
    receipts = Array.isArray(saved.task_receipts) ? saved.task_receipts : [];
    controlDiagnostic = Ledger543Executor.validateControlDiagnostic(saved.last_control_diagnostic);
    if (saved.last_control_diagnostic && !controlDiagnostic) await chrome.storage.local.remove("last_control_diagnostic");
    await chrome.storage.local.set({ client_instance: clientInstance, task_generation: generation });
  } catch {
    state.error = "无法恢复扩展配置，请重新配对或重试。";
  }
  try {
    await chrome.alarms.create(HEARTBEAT_ALARM, { periodInMinutes: 0.5 });
  } catch {
    state.error = "无法启动定时检测，请重新加载扩展。";
  }
}

const ready = initialize();

async function postJson(serverUrl, endpoint, payload, token, limit = 65536) {
  const controller = new AbortController();
  let timedOut = false;
  let receivedResponse = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 7000);
  try {
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    return await fetch(serverUrl + "/api/ledger543-extension/v1/" + endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal: controller.signal,
    }).then(async response => {
      receivedResponse = true;
      let data = null;
      const connectError = endpoint === "task/connect" && !response.ok;
      if ((response.ok && endpoint !== "heartbeat") || connectError) {
        try {
          if (response.body && response.body.getReader) {
            const reader = response.body.getReader();
            const chunks = [];
            let size = 0;
            try {
              while (true) {
                const chunk = await reader.read();
                if (chunk.done) break;
                size += chunk.value.byteLength;
                if (size > limit) { await reader.cancel(); throw Error("RESPONSE_TOO_LARGE"); }
                chunks.push(chunk.value);
              }
              const bytes = new Uint8Array(size);
              let offset = 0;
              for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
              data = JSON.parse(new TextDecoder().decode(bytes));
            } finally { reader.releaseLock(); }
          } else {
            data = await response.json();
            if (new TextEncoder().encode(JSON.stringify(data)).length > limit) throw Error("RESPONSE_TOO_LARGE");
          }
        } catch (error) {
          // A malformed/oversized error body must not hide its HTTP status.
          // Only task/connect reads non-2xx bodies; other RPC semantics stay put.
          if (!connectError) throw error;
        }
      }
      return { status: response.status, ok: response.ok, data };
    });
  } catch (error) {
    if (endpoint === "task/connect") throw connectionFailure(timedOut ? "TASK_TIMEOUT" :
      receivedResponse ? "TASK_INVALID_RESPONSE" : "TASK_NETWORK_ERROR");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function tabIsGone(tabId) {
  try {
    // A rejected getAllFrames is not proof of closure. Query IDs (no "tabs"
    // permission needed); a navigated, still-live tab must remain incomplete.
    const remaining = await chrome.tabs.query({});
    return !remaining.some(tab => tab.id === tabId);
  } catch {
    return false;
  }
}

async function scanFrames() {
  let tabs;
  try {
    tabs = await chrome.tabs.query({ url: SCHOOL_PATTERN });
  } catch {
    return { scan_complete: false, matched_count: 0 };
  }
  let complete = true;
  const matches = new Set();
  const visitedTabs = new Set();
  for (const tab of tabs) {
    if (!Number.isInteger(tab.id)) {
      complete = false;
      continue;
    }
    if (visitedTabs.has(tab.id)) continue;
    visitedTabs.add(tab.id);
    // Discarded tabs are not loaded pages. Do not wake them or count them.
    if (tab.discarded) continue;
    try {
      const frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id });
      if (!Array.isArray(frames) || !frames.some(frame => frame.frameId === 0)) {
        if (!(await tabIsGone(tab.id))) complete = false;
        continue;
      }
      for (const frame of frames) {
        if (!Number.isInteger(frame.frameId) || typeof frame.url !== "string") {
          complete = false;
          continue;
        }
        if (frame.errorOccurred || (frame.documentLifecycle !== undefined &&
            frame.documentLifecycle !== "active")) continue;
        if (matchesLedgerFrame(frame.url)) matches.add(tab.id + ":" + frame.frameId);
      }
    } catch {
      if (!(await tabIsGone(tab.id))) complete = false;
    }
  }
  return { scan_complete: complete, matched_count: matches.size };
}

async function scanAndHeartbeat() {
  if (!state.token) return;
  const scan = await scanFrames();
  state.scanComplete = scan.scan_complete;
  state.matchedCount = scan.matched_count;
  try {
    let bindDiagnostic;
    try {
      const saved = await chrome.storage.local.get("bind_diag");
      const checked = validateBindDiagnostic(saved.bind_diag);
      if (checked && new TextEncoder().encode(JSON.stringify(checked)).length <= 2048) bindDiagnostic = checked;
    } catch { /* optional diagnostics must never interrupt detection heartbeat */ }
    const response = await postJson(state.serverUrl, "heartbeat", {
      protocol: 1,
      extension_version: chrome.runtime.getManifest().version,
      ...scan,
      ...(bindDiagnostic ? { bind_diag: bindDiagnostic } : {}),
    }, state.token);
    if (response.status === 401) {
      state.token = "";
      executor.reset();
      executionState = "disconnected";
      executionError = null;
      clearTimeout(taskTimer);
      state.connected = false;
      state.error = "配对已失效，请在工作台生成新配对码后重新配对。";
      await chrome.storage.local.remove("token");
      return;
    }
    if (!response.ok) throw new Error("heartbeat rejected");
    state.connected = true;
    state.error = scan.scan_complete ? "" : "页面扫描未完成，未将结果当作零个页面；将自动重试。";
  } catch {
    state.connected = false;
    state.error = state.token ? "无法连接工作台，请确认工作台已启动；将自动重试。" :
      "配对已失效，请重新配对。";
  }
}

function requestScan() {
  if (scanRunning) {
    scanAgain = true;
    return;
  }
  if (scanQueued) return;
  scanQueued = true;
  void enqueue(async () => {
    await ready;
    scanQueued = false;
    scanRunning = true;
    try {
      await scanAndHeartbeat();
    } finally {
      scanRunning = false;
      if (scanAgain) {
        scanAgain = false;
        scheduleScan();
      }
    }
  }).catch(() => {
    state.connected = false;
    state.error = "检测暂时失败，将自动重试。";
  });
}

function scheduleScan() {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(requestScan, 200);
}

async function pair(server, code) {
  let serverUrl;
  try {
    serverUrl = validateServerUrl(server);
    if (typeof code !== "string" || !/^[0-9]{8}$/.test(code)) {
      return { ok: false, error: "请输入工作台生成的8位配对码。" };
    }
  } catch (error) {
    return { ok: false, error: error.message };
  }
  return enqueue(async () => {
    await ready;
    if (executionState !== "disconnected" || Date.now() < taskActiveUntil || (journal && journal.phase === "STARTED")) {
      return { ok: false, error: "执行连接或任务仍活跃，请先在工作台停止任务后再换绑。" };
    }
    try {
      const response = await postJson(serverUrl, "pair", { protocol: 1, pair_code: code });
      const data = response.data;
      if (!response.ok || !data || data.ok !== true || data.protocol !== 1 ||
          typeof data.token !== "string" || !/^[\x21-\x7e]{32,512}$/.test(data.token) ||
          data.heartbeat_seconds !== 30 || data.ttl_seconds !== 90) {
        state.error = "配对失败，配对码可能已过期，请在工作台重新生成。";
        return { ...publicStatus(), ok: false };
      }
      // Commit config together only on success. Never send an old token to a
      // newly entered server, including during overlapping popup requests.
      const nextGeneration = crypto.randomUUID();
      await chrome.storage.local.set({ server_url: serverUrl, token: data.token, task_generation: nextGeneration });
      state.serverUrl = serverUrl;
      state.token = data.token;
      generation = nextGeneration;
      executor.reset();
      executionState = "disconnected";
      pendingResult = null;
      executionError = null;
      memoryResults.clear();
      taskBlocked = false;
      clearTimeout(taskTimer);
      state.connected = false;
      state.error = "";
      await scanAndHeartbeat();
      requestPoll();
      return { ...publicStatus(), ok: true };
    } catch {
      state.connected = false;
      state.error = "无法连接工作台或保存配对，请确认工作台已启动后重试。";
      return { ...publicStatus(), ok: false };
    }
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || sender.tab) return false;
  let response;
  if (message && message.type === "pair") response = pair(message.server_url, message.code);
  else if (message && message.type === "get_status") response = ready.then(statusWithNavigationDiagnostic);
  else if (message && message.type === "inspect_control_state") response = ready.then(inspectControlState);
  else if (message && message.type === "list_execution_targets") response = ready.then(async () => {
    try { return { ok: true, targets: (await measureTargetVisibility(await executor.listTargets(true))).targets }; }
    catch { return { ok: false, error: "TARGET_SCAN_FAILED", targets: [] }; }
  });
  else if (message && message.type === "connect_execution") response = enqueue(() => connectExecution(message.target));
  else return false;
  void response.then(sendResponse).catch(() => sendResponse({ ok: false, error: "扩展暂不可用，请重试。" }));
  return true;
});
chrome.tabs.onUpdated.addListener(scheduleScan);
chrome.tabs.onRemoved.addListener(scheduleScan);
const schoolFilter = { url: [{ hostEquals: "me.swpu.edu.cn", schemes: ["https"] }] };
function schoolNavigationChanged(details) {
  try {
    if (new URL(details.url).origin !== "https://me.swpu.edu.cn") return;
  } catch {
    return;
  }
  scheduleScan();
}
chrome.webNavigation.onCompleted.addListener(schoolNavigationChanged, schoolFilter);
chrome.webNavigation.onErrorOccurred.addListener(schoolNavigationChanged, schoolFilter);
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === HEARTBEAT_ALARM) { requestScan(); requestPoll(); }
});
chrome.runtime.onStartup.addListener(requestScan);
chrome.runtime.onInstalled.addListener(requestScan);
void ready.then(requestScan);
void ready.then(requestPoll);

function taskError(code) { return { ok: false, kind: "error", data: { code } }; }
// A fixed, read-only popup probe. It is NOT a sixth task operation and receives
// no authentication, student data, arbitrary script, selector or navigation URL.
function readControlState() {
  const url = new URL(location.href);
  if (url.origin !== "https://me.swpu.edu.cn" ||
      !/^\/studentwork\/InstructorWorkApply\/(Index|ApplyNext|HeartList|HeartAdd)$/i.test(url.pathname)) return null;
  const missing = ["HeartType", "ID-laydate-demo", "timeRange", "TimeStr", "Address", "HeartContent", "upload", "studeltidListtwo"]
    .filter(id => !document.getElementById(id));
  for (const name of ["AddTableStudentTwoParent", "GetStudentAllArrayTwo", "ProgessFromData", "btnSubmit"]) {
    if (typeof window[name] !== "function") missing.push(name);
  }
  if (!window.ApartmentXmSel) missing.push("ApartmentXmSel");
  if (!window.pageGlobal) missing.push("pageGlobal");
  if (!window.pageGlobal || typeof window.pageGlobal.confirm !== "function") missing.push("pageGlobal.confirm");
  if (!window.customguid) missing.push("customguid");
  if (typeof window.info !== "function" && !/\/HeartAdd$/i.test(url.pathname)) missing.push("info");
  const ready = document.readyState;
  return {
    phase: /\/HeartAdd$/i.test(url.pathname) ? "heart.inspect" : "index.enter",
    ready_state: ["loading", "interactive", "complete"].includes(ready) ? ready : "unknown",
    missing,
    apartment_window_present: Boolean(window.ApartmentXmSel),
    apartment_lexical_present: typeof ApartmentXmSel !== "undefined",
    init_function_type: typeof window.GetHeartTopicXmSelect,
    renderer_available: Boolean(window.xmSelect && typeof window.xmSelect.render === "function"),
    topic_dom_present: Boolean(document.querySelector("#selectX_HeartTopic xm-select")),
  };
}
function validateControlState(value) {
  const keys = ["phase", "ready_state", "missing", "apartment_window_present", "apartment_lexical_present",
    "init_function_type", "renderer_available", "topic_dom_present"];
  const names = ["HeartType", "ID-laydate-demo", "timeRange", "TimeStr", "Address", "HeartContent", "upload", "studeltidListtwo",
    "AddTableStudentTwoParent", "GetStudentAllArrayTwo", "ProgessFromData", "ApartmentXmSel", "btnSubmit", "pageGlobal", "pageGlobal.confirm", "customguid", "info"];
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== keys.length ||
      !Object.keys(value).every(key => keys.includes(key)) || !["heart.inspect", "index.enter"].includes(value.phase) ||
      !["loading", "interactive", "complete", "unknown"].includes(value.ready_state) ||
      !Array.isArray(value.missing) || value.missing.length > names.length ||
      !value.missing.every(name => typeof name === "string" && names.includes(name)) || new Set(value.missing).size !== value.missing.length ||
      !["undefined", "function", "object", "boolean", "number", "string", "symbol", "bigint"].includes(value.init_function_type) ||
      keys.slice(3).filter(key => key !== "init_function_type").some(key => typeof value[key] !== "boolean")) return null;
  return Object.fromEntries(keys.map(key => [key, key === "missing" ? value.missing.slice() : value[key]]));
}
async function inspectControlState() {
  try {
    let targets = await executor.listTargets(true);
    if (!targets.length) targets = await executor.listTargets(false);
    if (targets.length !== 1) return { ok: false, error: targets.length ? "TARGET_AMBIGUOUS" : "TARGET_NOT_FOUND" };
    const target = targets[0];
    async function currentFrame() {
      const tabs = await chrome.tabs.query({ url: SCHOOL_PATTERN });
      if (!tabs.some(tab => tab.id === target.tab_id && !tab.discarded)) return null;
      const frames = await chrome.webNavigation.getAllFrames({ tabId: target.tab_id });
      const frame = frames && frames.find(item => item.frameId === target.frame_id && item.documentId === target.document_id);
      return frame && matchesLedgerFrame(frame.url) && !frame.errorOccurred &&
        (!frame.documentLifecycle || frame.documentLifecycle === "active") ? frame : null;
    }
    const before = await currentFrame();
    if (!before) return { ok: false, error: "TARGET_CHANGED" };
    const result = await chrome.scripting.executeScript({ world: "MAIN",
      target: { tabId: target.tab_id, documentIds: [target.document_id] }, func: readControlState, args: [] });
    const after = await currentFrame();
    if (!after || before.url !== after.url || result.length !== 1 || result[0].frameId !== target.frame_id ||
        result[0].documentId !== target.document_id) return { ok: false, error: "TARGET_CHANGED" };
    const diagnostic = validateControlState(result[0].result);
    return diagnostic ? { ok: true, diagnostic } : { ok: false, error: "CONTROL_STATE_INVALID" };
  } catch { return { ok: false, error: "CONTROL_STATE_UNAVAILABLE" }; }
}
function uncertain() { return { ok: false, kind: "uncertain", data: { code: "WRITE_OUTCOME_UNKNOWN" } }; }
const CONNECTION_MESSAGES = Object.freeze({
  NOT_PAIRED: "请先配对本机工作台，再连接学校页面。",
  TASK_ACTIVE: "已有执行任务或连接请求，请先在工作台停止或断开后再连接。",
  TARGET_NOT_FOUND: "当前标签页没有已加载的543页面，请手动打开后重试。",
  TARGET_AMBIGUOUS: "发现多个543页面，请选择唯一目标后再连接。",
  TARGET_SCAN_FAILED: "无法扫描当前543页面，请确认学校页面权限并重新加载扩展。",
  TASK_NETWORK_ERROR: "无法连接本机工作台，请确认工作台已启动且地址正确。",
  TASK_TIMEOUT: "连接本机工作台超时（7秒），请确认工作台响应后重试。",
  TASK_INVALID_RESPONSE: "本机工作台返回的连接响应无效，请确认地址和工作台版本。",
  TASK_HTTP_401: "扩展配对已失效，请重新配对本机工作台。",
  TASK_HTTP_403: "本机工作台拒绝扩展访问（HTTP 403），请检查配对及本机扩展认证。",
  TASK_HTTP_409: "本机工作台当前状态不允许连接（HTTP 409），请检查旧连接、扩展实例或心跳。",
  TASK_HTTP_410: "本机工作台连接请求已失效（HTTP 410），请重新连接。",
  TASK_HTTP_413: "本机工作台拒绝了过大的连接请求（HTTP 413）。",
  TASK_HTTP_500: "本机工作台内部错误（HTTP 500），请查看工作台诊断。",
  CONNECT_FAILED: "连接未完成，请确认已配对并在学校页面登录后重试。",
});
// _extension_post exposes BrokerError's fixed local literals, never arbitrary
// school responses. Allow only reviewed literals anyway: no reflected body,
// account, pairing code, token, stack trace or HTML can become a diagnostic.
const SAFE_BROKER_MESSAGES = new Set([
  "检测扩展接口仅接受本机合法扩展Origin",
  "检测请求包含重复认证头或Content-Type",
  "检测扩展必须发送application/json",
  "检测请求为空、过大或编码不支持",
  "检测请求必须是JSON对象",
  "检测请求格式无效，请发送协议要求的JSON对象",
  "检测扩展操作失败，请检查本地数据目录或重新配对",
  "扩展认证无效，请重新配对",
  "扩展任务协议或实例标识无效",
  "请更新并重载1.1.0扩展，等待新鲜心跳后连接自动填报",
  "当前认证已绑定另一扩展实例，请断开后重新配对",
  "目标页面标识无效",
  "扩展认证代次在连接前已变化，请重新连接",
  "已有自动填报连接，请先断开旧连接",
  "请使用1.1.0扩展配对并启动任务轮询后再连接",
  "扩展心跳已过期，请重载扩展后再试",
  "自动填报连接已失效或任务仍在进行",
]);
function connectionFailure(code, message) {
  const error = new Error(code);
  error.code = code;
  error.safeMessage = message || CONNECTION_MESSAGES[code] || CONNECTION_MESSAGES.CONNECT_FAILED;
  return error;
}
function connectionRejected(code, message) {
  const failure = connectionFailure(code, message);
  executionError = { error: failure.code, message: failure.safeMessage };
  return { ok: false, ...executionError };
}
function safeBrokerMessage(value) {
  if (typeof value !== "string" || value.length > 240) return "";
  const cleaned = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
  return SAFE_BROKER_MESSAGES.has(cleaned) ? cleaned : "";
}
async function taskPost(endpoint, body, limit) {
  if (!state.token) throw connectionFailure("NOT_PAIRED");
  const response = await postJson(state.serverUrl, "task/" + endpoint,
    { protocol: 1, client_instance: clientInstance, ...body }, state.token, limit);
  if (response.status === 401) {
    state.token = "";
    await chrome.storage.local.remove("token");
    executor.reset();
    executionState = "disconnected";
    state.connected = false;
    state.error = "配对已失效，请重新配对。";
  }
  if (endpoint === "ack" && response.status === 409) throw Error("ACK_CONFLICT");
  if (endpoint === "connect" && !response.ok) {
    const status = Number.isInteger(response.status) && response.status >= 400 && response.status <= 599 ? response.status : 500;
    const code = "TASK_HTTP_" + status;
    throw connectionFailure(code, safeBrokerMessage(response.data && response.data.error) ||
      CONNECTION_MESSAGES[code] || `本机工作台拒绝连接（HTTP ${status}），请查看工作台诊断。`);
  }
  if (endpoint === "connect" && (!response.data || response.data.ok !== true)) throw connectionFailure("TASK_INVALID_RESPONSE");
  if (!response.ok || !response.data || response.data.ok !== true) throw Error("TASK_SERVER_REJECTED");
  return response.data;
}
async function connectExecution(target) {
  await ready;
  if (!state.token) return connectionRejected("NOT_PAIRED");
  if (Date.now() < taskActiveUntil || (journal && journal.phase === "STARTED")) return connectionRejected("TASK_ACTIVE");
  try {
    let targets;
    try { targets = await executor.listTargets(true); }
    catch { return connectionRejected("TARGET_SCAN_FAILED"); }
    let chosen;
    if (target) {
      // Explicit user selection retains the exact original document binding,
      // independent of visibility and without running an automatic selection.
      chosen = targets.filter(t => t.tab_id === target.tab_id && t.frame_id === target.frame_id && t.document_id === target.document_id);
    } else {
      chosen = await automaticExecutionTargets(targets);
    }
    if (chosen.length !== 1) return connectionRejected(chosen.length ? "TARGET_AMBIGUOUS" : "TARGET_NOT_FOUND");
    const selected = chosen[0];
    const minimal = { tab_id: selected.tab_id, frame_id: selected.frame_id, document_id: selected.document_id };
    const result = await taskPost("connect", { target: minimal }, 4096);
    if (result.state !== "connecting") throw connectionFailure("TASK_INVALID_RESPONSE");
    executor.reset();
    executionState = "connecting";
    executionError = null;
    taskActiveUntil = Date.now() + 120000;
    requestPoll();
    return { ok: true, state: "connecting", message: "正在连接选定543页面。" };
  } catch (error) {
    const code = error && error.code;
    if (Object.prototype.hasOwnProperty.call(CONNECTION_MESSAGES, code) || /^TASK_HTTP_[45][0-9]{2}$/.test(code)) {
      return connectionRejected(code, error.safeMessage);
    }
    return connectionRejected("CONNECT_FAILED");
  }
}
// Fixed read-only measurement: no DOM, page text, URL or task data is read.
function readFrameVisibility() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  return { width, height, visible: document.visibilityState === "visible" &&
    Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 };
}
async function measureTargetVisibility(targets) {
  let failedCount = 0;
  const measured = [];
  for (const target of targets) {
    let visible = false;
    try {
      const results = await chrome.scripting.executeScript({ world: "MAIN",
        target: { tabId: target.tab_id, documentIds: [target.document_id] }, func: readFrameVisibility, args: [] });
      const result = results.length === 1 && results[0];
      const value = result && result.result;
      if (!result || result.frameId !== target.frame_id || result.documentId !== target.document_id ||
          !value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 3 ||
          !Object.keys(value).every(key => ["width", "height", "visible"].includes(key)) ||
          !Number.isFinite(value.width) || !Number.isFinite(value.height) || value.width < 0 || value.height < 0 ||
          typeof value.visible !== "boolean") throw Error("VISIBILITY_UNAVAILABLE");
      visible = value.visible && value.width > 0 && value.height > 0;
    } catch {
      // A closed/replaced/inaccessible frame is invisible for selection. Keep
      // a local failure count, but never expose dimensions or exception text.
      failedCount += 1;
    }
    measured.push({ tab_id: target.tab_id, frame_id: target.frame_id, document_id: target.document_id,
      page_type: target.page_type, visible });
  }
  return { targets: measured, failed_count: failedCount };
}
async function automaticExecutionTargets(targets) {
  const usable = [];
  for (const target of targets) {
    try {
      const results = await chrome.scripting.executeScript({ world: "MAIN",
        target: { tabId: target.tab_id, documentIds: [target.document_id] }, func: readUsableForm, args: [] });
      if (results.length === 1 && results[0].frameId === target.frame_id && results[0].documentId === target.document_id &&
          results[0].result && Object.keys(results[0].result).length === 1 && results[0].result.usable === true) usable.push(target);
    } catch { /* read-only capability failures are unusable, not fatal */ }
  }
  if (usable.length === 1) return usable;
  const measured = (await measureTargetVisibility(usable.length ? usable : targets)).targets;
  const visible = measured.filter(item => item.visible);
  return visible.length ? visible : measured;
}
function readUsableForm() {
  // No values leave MAIN: capability is a single boolean, never an identity,
  // student/field value, document text or URL.
  const url = new URL(location.href);
  if (url.origin !== "https://me.swpu.edu.cn" || !/^\/studentwork\/InstructorWorkApply\/HeartAdd$/i.test(url.pathname)) return { usable: false };
  const ids = ["HeartType", "ID-laydate-demo", "timeRange", "TimeStr", "Address", "HeartContent", "upload", "studeltidListtwo"];
  if (!ids.every(id => document.getElementById(id)) ||
      !["AddTableStudentTwoParent", "GetStudentAllArrayTwo", "ProgessFromData", "btnSubmit"].every(name => typeof window[name] === "function") ||
      !window.pageGlobal || typeof window.pageGlobal.confirm !== "function" || !window.customguid ||
      !window.ApartmentXmSel || !["getData", "getValue", "setValue"].every(name => typeof window.ApartmentXmSel[name] === "function")) return { usable: false };
  if (["ID-laydate-demo", "timeRange", "TimeStr", "Address", "HeartContent"].some(id => String(document.getElementById(id).value || "").trim())) return { usable: false };
  const students = window.GetStudentAllArrayTwo();
  return { usable: (Array.isArray(students) ? students.length === 0 : typeof students === "string" && !students.trim()) &&
    window.ApartmentXmSel.getValue("name").length === 0 && Array.isArray(window.imgFile) && window.imgFile.length === 0 &&
    document.getElementById("upload").files.length === 0 };
}
function commandIds(command) {
  return { job_id: command.job_id, command_id: command.command_id, nonce: command.nonce };
}
function sameCommand(a, b) {
  return ["job_id", "command_id", "nonce"].every(key => a[key] === b[key]);
}
function schedulePoll(delay = 1000) {
  clearTimeout(taskTimer);
  if (state.token && Date.now() < taskActiveUntil) taskTimer = setTimeout(requestPoll, Math.min(5000, Math.max(1000, delay)));
}
function requestPoll() {
  if (pollQueued) return;
  pollQueued = true;
  void enqueue(async () => {
    await ready;
    try { await pollTask(); }
    catch (error) {
      state.error = state.error || "执行服务暂不可用；不会重复执行已交付命令。";
      if (["ACK_CONFLICT", "COMMAND_CONFLICT", "JOURNAL_CAPACITY"].includes(error.message)) {
        taskBlocked = true;
        executor.reset();
        executionState = "disconnected";
      } else schedulePoll();
    }
    finally { pollQueued = false; }
  }).catch(() => {});
}
async function loadAsset(command, meta) {
  if (command.op !== "prepare") throw Error("ASSET_NOT_ALLOWED");
  if (!meta || typeof meta.asset_id !== "string") throw Error("ASSET_INVALID");
  const asset = await taskPost("asset", { ...commandIds(command), asset_id: meta.asset_id }, 14 * 1024 * 1024);
  if (asset.asset_id !== meta.asset_id || !Number.isInteger(asset.size) || asset.size <= 0 || asset.size > 10 * 1024 * 1024 ||
      typeof asset.filename !== "string" || !/^[^\\/\x00-\x1f]{1,200}$/.test(asset.filename) ||
      !["image/png", "image/jpeg", "image/gif"].includes(asset.mime) ||
      typeof asset.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(asset.sha256) ||
      typeof asset.base64 !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(asset.base64)) throw Error("ASSET_INVALID");
  for (const key of ["size", "mime", "sha256", "filename"]) if (meta[key] !== undefined && meta[key] !== asset[key]) throw Error("ASSET_CHANGED");
  const bytes = Uint8Array.from(atob(asset.base64), char => char.charCodeAt(0));
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(x => x.toString(16).padStart(2, "0")).join("");
  const png = bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((b, i) => bytes[i] === b);
  const jpg = bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  const gif = ["GIF87a", "GIF89a"].includes(String.fromCharCode(...bytes.slice(0, 6)));
  if (bytes.length !== asset.size || hash !== asset.sha256 ||
      !({ "image/png": png && /\.png$/i.test(asset.filename), "image/jpeg": jpg && /\.jpe?g$/i.test(asset.filename),
        "image/gif": gif && /\.gif$/i.test(asset.filename) }[asset.mime])) throw Error("ASSET_INVALID");
  return asset;
}
function durableResult(result) {
  // No row content, student objects, cards, account or image data in storage.
  if (["committed", "rejected", "uncertain", "error"].includes(result.kind)) return result;
  return taskError("RESULT_NOT_RESTORABLE");
}
async function ackJournal() {
  if (!journal || journal.generation !== generation) return;
  const result = pendingResult || journal.result || (journal.op === "commit" ? uncertain() : taskError("WORKER_RESTARTED"));
  const body = { ...commandIds(journal), result };
  if (new TextEncoder().encode(JSON.stringify({ protocol: 1, client_instance: clientInstance, ...body })).length > 65536) {
    body.result = journal.op === "commit" ? uncertain() : taskError("RESULT_TOO_LARGE");
  }
  const response = await taskPost("ack", body);
  if (response.accepted !== true) throw Error("ACK_CONFLICT");
  journal.phase = "ACKED";
  journal.result = durableResult(body.result);
  memoryResults.set(journal.command_id, body.result);
  const index = receipts.findIndex(item => sameCommand(item, journal) && item.generation === generation);
  if (index < 0) receipts.push({ ...journal });
  await chrome.storage.local.set({ task_journal: journal, task_receipts: receipts });
  pendingResult = null;
  if (body.result.kind === "connected" || body.result.kind === "prepared" || body.result.kind === "session") executionState = "ready";
  if (body.result.kind === "uncertain" || body.result.kind === "error") {
    executionState = "disconnected";
    executor.reset();
    state.error = body.result.kind === "uncertain" ? "学校写入结果不明，禁止自动重试，请人工核对。" : "执行已停止，请在工作台查看结果。";
  }
}
async function pollTask() {
  if (!state.token || taskBlocked) return;
  if (journal && journal.generation === generation && journal.phase !== "ACKED") await ackJournal();
  const response = await taskPost("poll", {});
  const command = response.command;
  if (!command) { schedulePoll(response.poll_after_ms); return; }
  taskActiveUntil = Date.now() + 120000;
  const expires = typeof command.expires_at === "number" ? command.expires_at * (command.expires_at < 1e12 ? 1000 : 1) : Date.parse(command.expires_at);
  if (!["job_id", "command_id", "nonce"].every(key => typeof command[key] === "string" && command[key].length > 0 && command[key].length <= 200)) throw Error("COMMAND_INVALID");
  const receipt = receipts.find(item => item.generation === generation && item.command_id === command.command_id);
  if (receipt && !sameCommand(receipt, command)) throw Error("COMMAND_CONFLICT");
  if (receipt) { journal = { ...receipt }; pendingResult = memoryResults.get(command.command_id) || null; }
  if (journal && journal.generation === generation && sameCommand(journal, command)) {
    // Defensive even if a broken/malicious broker violates deliver-once.
    if (journal.phase === "ACKED") journal.phase = "RESULT";
    await ackJournal();
    schedulePoll();
    return;
  }
  if (receipts.length >= 512) throw Error("JOURNAL_CAPACITY");
  journal = { ...commandIds(command), generation, op: command.op, phase: "STARTED" };
  pendingResult = null;
  await chrome.storage.local.set({ task_journal: journal }); // durable BEFORE any school action
  let result;
  if (!["connect", "session", "preflight_student", "prepare", "commit"].includes(command.op)) result = taskError("OP_NOT_ALLOWED");
  else if (!Number.isFinite(expires) || expires <= Date.now() || expires > Date.now() + 121000) result = taskError("COMMAND_EXPIRED");
  else {
    try {
      let executionCommand = command;
      if (command.op === "connect" && (!command.payload || !command.payload.target)) {
        const chosen = await automaticExecutionTargets(await executor.listTargets(true));
        if (chosen.length !== 1) result = taskError(chosen.length ? "TARGET_AMBIGUOUS" : "TARGET_NOT_FOUND");
        else {
          const selected = chosen[0];
          executionCommand = { ...command, payload: { ...command.payload,
            target: { tab_id: selected.tab_id, frame_id: selected.frame_id, document_id: selected.document_id } } };
        }
      }
      if (!result) result = await executor.execute(executionCommand, meta => loadAsset(command, meta));
    }
    catch { result = command.op === "commit" ? uncertain() : taskError("SCHOOL_OPERATION_FAILED"); }
  }
  // Diagnostics are local fixed enums, never part of the broker ACK/result.
  // Validate again at the storage boundary, including restored worker state.
  try {
    if (result.kind === "error" && result.data.code === "CONTROLS_CHANGED") {
      controlDiagnostic = Ledger543Executor.validateControlDiagnostic(
        typeof executor.getDiagnostics === "function" ? executor.getDiagnostics() : null);
      if (controlDiagnostic) await chrome.storage.local.set({ last_control_diagnostic: controlDiagnostic });
      else await chrome.storage.local.remove("last_control_diagnostic");
    } else if (result.ok && result.kind === "connected") {
      controlDiagnostic = null;
      await chrome.storage.local.remove("last_control_diagnostic");
    }
  } catch { /* optional local diagnostics must not change the school outcome */ }
  pendingResult = result;
  journal.phase = "RESULT";
  journal.result = durableResult(result);
  await chrome.storage.local.set({ task_journal: journal });
  await ackJournal();
  schedulePoll(response.poll_after_ms);
}
