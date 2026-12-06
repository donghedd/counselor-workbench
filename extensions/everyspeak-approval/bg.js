'use strict';
importScripts('pageop.js');

const EA_KEY = 'everyspeakApproval.state.v1';
const EA_INTERVAL = 3000;
const EA_ORIGIN = 'https://me.swpu.edu.cn';
// Fixed, non-secret build tag: lets the panel prove which background version
// actually answered, so a stale unpacked extension cannot be mistaken for a fix.
const BUILD = 'dsh-2026-12-06T20:16';
let serial = Promise.resolve();
const need = (condition, reason) => { if (!condition) throw new Error(reason); };
// Chrome storage and cross-realm cloning may reorder object keys. Compare JSON
// values structurally: object key order is irrelevant; array order is not.
function same(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => same(value, b[index]));
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.prototype.hasOwnProperty.call(b, key) && same(a[key], b[key]));
}
const uuid = () => crypto.randomUUID();
const EA_REASONS = new Set(['OPERATION_FAILED', 'SERVER_CALLBACK', 'SUBMISSION_TIMEOUT', 'NETWORK_FAILURE', 'POST_PAYLOAD_CHANGED', 'DUPLICATE_POST_BLOCKED', 'BRIDGE_TIMEOUT', 'INDEX_CHANGED', 'INDEX_CHANGED_DURING_HASH', 'INDEX_LOST', 'HALL_CONTEXT_LOST', 'DISPATCH_GRANT_EXPIRED', 'ATTEMPT_FINISHED', 'DETAIL_ID_MISMATCH', 'DETAIL_DOCUMENT_LOST', 'DETAIL_CONTROLS_MISSING', 'PASS_HANDLER_CHANGED', 'DETAIL_INPUT_CHANGED', 'AWAITING_EXPLICIT_SERVER_RESULT', 'BATCH_STOPPED', 'OWNER_DOCUMENT_LOST', 'LEGACY_STATE_DISCARDED', 'RATE_LIMIT', 'STORAGE_TOO_SLOW', 'STORAGE_NOT_DURABLE']);
const safeReason = value => EA_REASONS.has(value) ? value : 'OPERATION_FAILED';
function safeSnapshot(snapshot) {
  try {
    const context = JSON.parse(snapshot.contextKey);
    return typeof snapshot.docKey === 'string' && Array.isArray(context) && context.length === 3 && typeof context[0] === 'string' && context[1] === '/Hall/NewIndex' && context[2] === '/studentwork/EveryspeakCheck/Index' && snapshot.rows.every(row => typeof row.id === 'string' && /^[a-f0-9]{64}$/.test(row.signature));
  } catch (_) { return false; }
}
async function load() {
  const value = (await chrome.storage.local.get(EA_KEY))[EA_KEY];
  if (value === undefined) return { lastAttemptAt: 0, attempts: {}, lock: null };
  need(value && Number.isFinite(value.lastAttemptAt) && value.lastAttemptAt >= 0 && value.attempts && typeof value.attempts === 'object', 'STORAGE_CORRUPT');
  let scrubbed = false;
  for (const attempt of Object.values(value.attempts)) {
    if (attempt && attempt.reason !== safeReason(attempt.reason)) { attempt.reason = safeReason(attempt.reason); scrubbed = true; }
  }
  // Scrub any pre-hardening lock in place; never retain legacy Hall/row text.
  // Its current record remains quarantined, and its throttle is not reset.
  if (value.lock && (!safeSnapshot(value.lock.snapshot) || !Number.isInteger(value.lock.segmentDone) || !Array.isArray(value.lock.admittedIds) || !Array.isArray(value.lock.forbiddenIds))) {
    const id = value.lock.current?.id;
    if (typeof id === 'string') value.attempts[id] = { outcome: 'unknown', at: Date.now(), reason: 'LEGACY_STATE_DISCARDED' };
    value.lock = null;
    scrubbed = true;
  }
  if (scrubbed) await save(value);
  return value;
}
async function save(state) {
  need(!state.lock || safeSnapshot(state.lock.snapshot), 'UNSAFE_STORAGE_SNAPSHOT');
  for (const attempt of Object.values(state.attempts)) if (attempt) attempt.reason = safeReason(attempt.reason);
  await chrome.storage.local.set({ [EA_KEY]: state });
  need(same((await chrome.storage.local.get(EA_KEY))[EA_KEY], state), 'STORAGE_NOT_DURABLE');
}
const stageFor = op => ({ filter: 'FILTER', scan: 'SCAN', pageInfo: 'PAGE_INFO', probe: 'PROBE' }[op] || 'DETAIL');
function stagedError(reason, stage) { const error = new Error(reason); error.stage = stage; return error; }
function incompleteProbe() { const error = stagedError('FRAME_LOST', 'PROBE'); error.probeIncomplete = true; return error; }
function unwrapMain(entry, stage) {
  if (entry && Object.prototype.hasOwnProperty.call(entry, 'error')) throw stagedError('FRAME_LOST', stage);
  const envelope = entry?.result;
  if (envelope === undefined) { const error = stagedError('FRAME_LOST', stage); error.probeIncomplete = true; throw error; }
  if (!envelope || typeof envelope.ok !== 'boolean') { const error = stagedError('FRAME_LOST', stage); error.probeUnreadable = true; throw error; }
  if (!envelope.ok) throw stagedError(EA_MAIN_CODES.has(envelope.reason) ? envelope.reason : 'MAIN_OPERATION_FAILED', stage);
  if (!Object.prototype.hasOwnProperty.call(envelope, 'value')) { const error = stagedError('FRAME_LOST', stage); error.probeUnreadable = true; throw error; }
  return envelope.value;
}
const EA_MAIN_CODES = new Set(['HALL_CONTEXT_LOST', 'INDEX_LOST', 'GRID_MISSING', 'GRID_BUSY', 'AMBIGUOUS_ROW', 'ROW_ID_MISMATCH', 'DUPLICATE_ROW_ID', 'INDEX_CHANGED_DURING_HASH', 'INDEX_CHANGED', 'PAGE_OR_FILTER_CHANGED', 'PAGER_AMBIGUOUS', 'PAGER_STRUCTURE_CHANGED', 'PAGER_TOTAL_AMBIGUOUS', 'PAGER_NOT_LOADED', 'INVALID_PAGER', 'DETAIL_ID_MISMATCH', 'DETAIL_DOCUMENT_LOST', 'DETAIL_CONTROLS_MISSING', 'PASS_HANDLER_CHANGED', 'DETAIL_INPUT_CHANGED', 'CONFIRM_DIALOG_AMBIGUOUS', 'CONFIRM_BUTTON_AMBIGUOUS', 'FILTER_MISSING', 'FILTER_OPTION_AMBIGUOUS', 'FILTER_NOT_APPLIED', 'REFRESH_MISSING', 'ROW_LOST', 'ROW_BUTTON_LOST', 'ALREADY_ARMED', 'POST_HOOK_UNAVAILABLE', 'UNKNOWN_OPERATION', 'MAIN_OPERATION_FAILED']);
async function exec(tabId, frameId, op, args = {}) {
  const stage = stageFor(op);
  let results;
  try { results = await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, world: 'MAIN', func: globalThis.EveryspeakPageOperation, args: [op, args] }); }
  catch (_) { throw stagedError('FRAME_LOST', stage); }
  if (results.length !== 1) throw stagedError('FRAME_LOST', stage);
  return unwrapMain(results[0], stage);
}
async function details(lock) {
  // Counters only (never frame URLs, names or page text) so a stop can name the
  // exact probe shape: how many frames answered, failed, or stayed silent.
  const diag = { frames: 0, frameErrors: 0, missing: 0, unreadable: 0, readable: 0, details: 0 };
  let results;
  try { results = await chrome.scripting.executeScript({ target: { tabId: lock.tabId, allFrames: true }, world: 'MAIN', func: globalThis.EveryspeakPageOperation, args: ['probe', {}] }); }
  catch (_) { const error = incompleteProbe(); error.probe = diag; throw error; }
  if (!results.length) { const error = incompleteProbe(); error.probe = diag; throw error; }
  diag.frames = results.length;
  const complete = [];
  let incomplete;
  let foreignFrameError = false;
  for (const entry of results) {
    const owned = entry.frameId === lock.frameId || Boolean(lock.current && entry.frameId === lock.current.detailFrameId);
    if (entry && Object.prototype.hasOwnProperty.call(entry, 'error')) {
      diag.frameErrors++;
      // A frame that refuses injection cannot answer with detail evidence. It is
      // only fatal when it is the frozen Index frame or the already bound detail
      // frame; every other frame (editor, sandboxed helper) must not abort the batch.
      if (owned) { const error = stagedError('FRAME_LOST', 'PROBE'); error.probe = diag; throw error; }
      foreignFrameError = true;
      continue;
    }
    try { complete.push({ frameId: entry.frameId, value: unwrapMain(entry, 'PROBE') }); diag.readable++; }
    catch (error) {
      if (error.probeIncomplete === true) { diag.missing++; if (owned) { error.probe = diag; throw error; } incomplete = error; continue; }
      // A null/malformed envelope from an unrelated frame carries no detail
      // evidence: it must not abort discovery, but it also never lets us bind.
      if (error.probeUnreadable === true) { diag.unreadable++; if (owned) { error.probe = diag; throw error; } foreignFrameError = true; continue; }
      error.probe = diag;
      throw error;
    }
  }
  // Inspect every entry before classifying a missing reply as transient: an
  // explicit failure elsewhere always wins. Never bind from partial results.
  if (incomplete) { incomplete.probe = diag; throw incomplete; }
  const found = complete.filter(entry => entry.value?.indexDocKey === lock.snapshot.docKey).map(entry => ({ frameId: entry.frameId, ...entry.value }));
  diag.details = found.length;
  // No detail answered while another frame errored: the detail may still be
  // loading, so let the bounded discovery retry rather than bind anything else.
  if (!found.length && foreignFrameError) { const error = incompleteProbe(); error.probe = diag; throw error; }
  return found;
}
async function currentRowPresent(lock) {
  const results = await chrome.scripting.executeScript({
    target: { tabId: lock.tabId, frameIds: [lock.frameId] }, world: 'MAIN',
    func: id => [...document.querySelectorAll('#gride1 tr.jqgrow')].some(row => row.id === id),
    args: [lock.current.id]
  });
  need(results.length === 1 && !results[0].error && typeof results[0].result === 'boolean', 'FRAME_LOST');
  return results[0].result;
}
// Freeze one segment at a time. Refreshed tail rows become work only after the
// frozen suffix has completed; no processed/previously attempted ID may recur.
// Keep the freshly checked full DOM view ephemeral for pageop's exact guard.
const checkedViews = new WeakMap();
const expected = lock => {
  const view = checkedViews.get(lock);
  need(view, 'INDEX_VIEW_NOT_CHECKED');
  return view;
};
function validatePrefix(lock, view, completed = lock.segmentDone) {
  need(view.filter && view.docKey === lock.snapshot.docKey && view.contextKey === lock.snapshot.contextKey, 'INDEX_CONTEXT_LOST');
  need(safeSnapshot(view) && view.rows.every(row => row.id && row.pending === true) && new Set(view.rows.map(row => row.id)).size === view.rows.length, 'INVALID_REFRESH_ROWS');
  const remaining = lock.snapshot.rows.slice(completed);
  need(view.rows.length >= remaining.length && same(view.rows.slice(0, remaining.length), remaining), 'LIST_REORDERED_OR_QUEUE_CHANGED');
  const originalIds = new Set([...lock.admittedIds, ...lock.forbiddenIds]);
  need(view.rows.slice(remaining.length).every(row => !originalIds.has(row.id)), 'COMPLETED_OR_ORIGINAL_ID_REAPPEARED');
}
async function guard(lock) {
  const now = await exec(lock.tabId, lock.frameId, 'scan');
  const info = await exec(lock.tabId, lock.frameId, 'pageInfo');
  need(info.filter && info.page === 1 && lock.page === 1, 'PAGE_OR_FILTER_CHANGED');
  validatePrefix(lock, now);
  checkedViews.set(lock, now);
  return now;
}
function owner(lock, sender, message) {
  need(lock && lock.runId === message.runId && lock.clientId === message.clientId && lock.tabId === sender.tab.id && lock.frameId === sender.frameId && lock.documentId === sender.documentId, 'LOCK_NOT_OWNED');
}
function detailArgs(lock) {
  return { id: lock.current.id, detailDocKey: lock.current.detailDocKey, expected: expected(lock), token: lock.current.token };
}
function preserveAttemptOnRelease(state, reason) {
  const current = state.lock.current;
  if (!current) return;
  if (Object.prototype.hasOwnProperty.call(state.attempts, current.id)) {
    const existing = state.attempts[current.id];
    // Keep original outcome/reason/at/token. Only an unfinished return proof
    // becomes unknown; never downgrade a confirmed return or infer success.
    if (existing?.outcome === 'success' && existing.returnState !== 'confirmed') existing.returnState = 'unknown';
    return;
  }
  // Authorize runs on the same serial queue and durably writes its attempt
  // before releasing any grant. After this lock is released a queued authorize
  // fails owner(), so these explicitly pre-grant phases cannot dispatch later.
  if (['opening', 'detail', 'prepared', 'confirming'].includes(current.phase)) return;
  // Missing evidence after dispatch, an unknown phase, or corrupt phase must
  // remain quarantined. Never use lastAttemptAt to erase historical attempts.
  state.attempts[current.id] = { outcome: 'unknown', at: Date.now(), reason };
}
async function clearLostOwner(state) {
  if (!state.lock) return;
  let alive = false;
  try {
    const reply = await chrome.tabs.sendMessage(state.lock.tabId, { type: 'everyspeak-approval:alive', runId: state.lock.runId }, { frameId: state.lock.frameId, documentId: state.lock.documentId });
    alive = reply?.clientId === state.lock.clientId && reply?.running === true;
  } catch (_) { /* Closed/reloaded document cannot retain authority. */ }
  need(!alive, 'BATCH_LOCKED');
  preserveAttemptOnRelease(state, 'OWNER_DOCUMENT_LOST');
  state.lock = null;
  await save(state);
}
function reviewState(state, view, hasDetail) {
  const blockedCount = view.rows.filter(row => Object.prototype.hasOwnProperty.call(state.attempts, row.id)).length;
  let latestAttempt = null;
  for (const [id, attempt] of Object.entries(state.attempts)) {
    if (!attempt || !Number.isFinite(attempt.at) || !['success', 'failed', 'unknown'].includes(attempt.outcome)) continue;
    if (!latestAttempt || attempt.at > latestAttempt.at) latestAttempt = {
      id, outcome: attempt.outcome,
      returnState: ['pending', 'confirmed', 'unknown'].includes(attempt.returnState) ? attempt.returnState : null,
      reason: safeReason(attempt.reason), at: attempt.at
    };
  }
  // Count only: never relay row text or a potentially unbounded list of IDs.
  return { blocked: blockedCount > 0, blockedCount, hasDetail, latestAttempt };
}
async function handle(message, sender) {
  need(sender.id === chrome.runtime.id && Number.isInteger(sender.tab?.id) && Number.isInteger(sender.frameId) && typeof sender.documentId === 'string', 'INVALID_SENDER');
  const url = new URL(sender.url);
  need(url.origin === EA_ORIGIN && url.pathname === '/studentwork/EveryspeakCheck/Index', 'INVALID_PAGE');
  need(typeof message.clientId === 'string', 'INVALID_CLIENT');
  if (message.op === 'filter' || message.op === 'scan' || message.op === 'pageInfo') {
    const state = await load();
    if (state.lock && !(message.op !== 'filter' && state.lock.clientId === message.clientId && state.lock.documentId === sender.documentId)) await clearLostOwner(state);
    need(!state.lock || message.op !== 'filter', 'BATCH_LOCKED');
    const value = await exec(sender.tab.id, sender.frameId, message.op);
    if (message.op === 'filter') return { value };
    const view = message.op === 'scan' ? value : await exec(sender.tab.id, sender.frameId, 'scan');
    const hasDetail = (await details({ tabId: sender.tab.id, snapshot: view })).length > 0;
    return { value, ...reviewState(state, view, hasDetail) };
  }
  let state = await load();
  if (message.op === 'begin') {
    need(typeof message.requestedRunId === 'string' && /^[a-zA-Z0-9-]{12,100}$/.test(message.requestedRunId), 'INVALID_START_ID');
    if (state.lock) await clearLostOwner(state);
    const snapshot = await exec(sender.tab.id, sender.frameId, 'scan');
    const info = await exec(sender.tab.id, sender.frameId, 'pageInfo');
    need(info.filter && info.page === 1 && info.total >= snapshot.rows.length, 'START_FROM_FILTERED_FIRST_PAGE');
    need(snapshot.filter && snapshot.rows.length > 0 && same(snapshot, message.snapshot), 'QUEUE_CHANGED');
    need(snapshot.rows.every(row => !Object.prototype.hasOwnProperty.call(state.attempts, row.id)), 'PREVIOUS_ATTEMPT_REQUIRES_MANUAL_REVIEW');
    const lock = { runId: message.requestedRunId, clientId: message.clientId, tabId: sender.tab.id, frameId: sender.frameId, documentId: sender.documentId, snapshot, completed: 0, segmentDone: 0, admittedIds: snapshot.rows.map(row => row.id), forbiddenIds: Object.keys(state.attempts), initialTotal: info.total, page: info.page, pages: info.pages, current: null };
    need((await details(lock)).length === 0, 'DETAIL_ALREADY_OPEN');
    state.lock = lock;
    await save(state);
    return { runId: lock.runId, total: info.total, page: info.page, pages: info.pages };
  }
  owner(state.lock, sender, message);
  const lock = state.lock;
  if (message.op === 'end') {
    preserveAttemptOnRelease(state, 'BATCH_STOPPED');
    state.lock = null;
    await save(state);
    return {};
  }
  if (message.op === 'state' || message.op === 'receipt') {
    // Delivery of a detail-frame execution reply may race its own close. This
    // read-only path exposes the durable receipt, never completion authority:
    // returned still requires the original Index/filter and exact queue proof.
    if (message.op === 'state' && (!lock.current || lock.current.phase !== 'result')) {
      await guard(lock);
      if (lock.current?.detailDocKey) {
        const found = await details(lock);
        need(found.length === 1 && found[0].docKey === lock.current.detailDocKey && found[0].frameId === lock.current.detailFrameId, 'DETAIL_DOCUMENT_LOST');
      }
    }
    return { current: lock.current, attempt: lock.current ? state.attempts[lock.current.id] || null : null, waitMs: Math.max(0, state.lastAttemptAt + EA_INTERVAL - Date.now()) };
  }
  if (message.op === 'open') {
    need(!lock.current && lock.segmentDone < lock.snapshot.rows.length, 'CURRENT_RECORD_UNFINISHED');
    await guard(lock);
    need((await details(lock)).length === 0, 'UNEXPECTED_DETAIL');
    lock.current = { id: lock.snapshot.rows[lock.segmentDone].id, token: uuid(), phase: 'opening' };
    await save(state);
    await exec(lock.tabId, lock.frameId, 'open', { id: lock.current.id, expected: expected(lock) });
    return { id: lock.current.id };
  }
  if (message.op === 'nextWork') {
    need(!lock.current, 'CURRENT_RECORD_UNFINISHED');
    let info, view;
    try {
      info = await exec(lock.tabId, lock.frameId, 'pageInfo');
      view = await exec(lock.tabId, lock.frameId, 'scan');
    } catch (error) {
      if (/GRID_BUSY|PAGER_NOT_LOADED/.test(String(error.message))) return { waiting: true };
      throw error;
    }
    need(info.filter && view.filter && view.docKey === lock.snapshot.docKey && view.contextKey === lock.snapshot.contextKey, 'INDEX_CONTEXT_LOST');
    need(info.page === 1 && lock.page === 1, 'PAGE_OR_FILTER_CHANGED');
    validatePrefix(lock, view);
    if (lock.segmentDone < lock.snapshot.rows.length) return { ready: true, page: info.page, pages: info.pages };
    if (view.rows.length) {
      need(view.rows.every(row => !Object.prototype.hasOwnProperty.call(state.attempts, row.id)), 'PREVIOUS_ATTEMPT_REAPPEARED');
      lock.snapshot = view;
      lock.segmentDone = 0;
      lock.admittedIds.push(...view.rows.map(row => row.id));
      lock.pages = info.pages;
      await save(state);
      return { ready: true, page: info.page, pages: info.pages };
    }
    need(info.pages <= 1, 'EMPTY_LIST_WITH_MULTIPLE_PAGES');
    return { complete: true, page: info.page, pages: info.pages };
  }
  need(lock.current, 'NO_CURRENT_RECORD');
  if (message.op === 'findDetail') {
    await guard(lock);
    let found;
    try { found = await details(lock); }
    catch (error) {
      if (error.probeIncomplete === true && lock.current.phase === 'opening' && lock.current.detailDocKey === undefined && lock.current.detailFrameId === undefined) return { waiting: true, stage: 'DETAIL_DISCOVERY', lastReadError: 'FRAME_LOST', operation: 'findDetail' };
      throw error;
    }
    if (!found.length) return { waiting: true };
    need(found.length === 1 && found[0].id === lock.current.id, 'DETAIL_ID_MISMATCH');
    if (lock.current.detailDocKey) need(found[0].docKey === lock.current.detailDocKey && found[0].frameId === lock.current.detailFrameId, 'DETAIL_DOCUMENT_LOST');
    lock.current.detailDocKey = found[0].docKey;
    lock.current.detailFrameId = found[0].frameId;
    lock.current.phase = 'detail';
    await save(state);
    return { ready: true };
  }
  if (message.op === 'prepare' || message.op === 'confirm') {
    need(lock.current.phase === (message.op === 'prepare' ? 'detail' : 'prepared'), 'INVALID_PHASE');
    await guard(lock);
    const found = await details(lock);
    need(found.length === 1 && found[0].docKey === lock.current.detailDocKey && found[0].frameId === lock.current.detailFrameId && found[0].id === lock.current.id, 'DETAIL_LOST');
    if (message.op === 'prepare') need(Date.now() >= state.lastAttemptAt + EA_INTERVAL, 'RATE_LIMIT');
    lock.current.phase = message.op === 'prepare' ? 'prepared' : 'confirming';
    await save(state);
    await exec(lock.tabId, lock.current.detailFrameId, message.op, detailArgs(lock));
    return { token: lock.current.token, id: lock.current.id };
  }
  if (message.op === 'bridge') {
    need(message.token === lock.current.token, 'INVALID_TOKEN');
    if (message.kind === 'authorize') {
      need(lock.current.phase === 'confirming' && !Object.prototype.hasOwnProperty.call(state.attempts, lock.current.id), 'ATTEMPT_ALREADY_USED');
      await guard(lock);
      await exec(lock.tabId, lock.current.detailFrameId, 'inspect', detailArgs(lock));
      const now = Date.now();
      need(now >= state.lastAttemptAt + EA_INTERVAL, 'RATE_LIMIT');
      // Future upper bound: actual dispatch must occur BEFORE dispatchBy. This
      // prevents IPC/storage latency from making consecutive writes <5s apart.
      const dispatchBy = now + 1500;
      state.lastAttemptAt = dispatchBy;
      state.attempts[lock.current.id] = { outcome: 'unknown', at: now, token: lock.current.token, reason: 'AWAITING_EXPLICIT_SERVER_RESULT' };
      lock.current.phase = 'dispatched';
      await save(state); // failure => no grant => the intercepted request stays blocked
      need(Date.now() <= dispatchBy, 'STORAGE_TOO_SLOW');
      return { dispatchFrom: now, dispatchBy };
    }
    if (message.kind === 'result') {
      need(['success', 'failed', 'unknown'].includes(message.outcome), 'INVALID_RESULT');
      const existing = state.attempts[lock.current.id];
      need(!existing || existing.outcome === 'unknown', 'RESULT_ALREADY_FINAL');
      // Only an authorized dispatch can produce a successful/failed receipt.
      need(message.outcome === 'unknown' || (existing?.token === message.token && lock.current.phase === 'dispatched'), 'RESULT_WITHOUT_DISPATCH');
      state.attempts[lock.current.id] = { outcome: message.outcome, at: existing?.at || Date.now(), reason: message.reason ? safeReason(message.reason) : 'SERVER_CALLBACK', token: message.token };
      if (message.outcome === 'success') state.attempts[lock.current.id].returnState = 'pending';
      lock.current.phase = 'result';
      await save(state);
      return {};
    }
    throw new Error('INVALID_BRIDGE');
  }
  if (message.op === 'returned') {
    need(state.attempts[lock.current.id]?.outcome === 'success', 'NO_EXPLICIT_SUCCESS');
    if ((await details(lock)).length) return { waiting: true };
    let snapshot, info;
    try {
      snapshot = await exec(lock.tabId, lock.frameId, 'scan');
      info = await exec(lock.tabId, lock.frameId, 'pageInfo');
    } catch (error) {
      if (/GRID_BUSY|PAGER_NOT_LOADED/.test(String(error.message))) return { waiting: true };
      throw error;
    }
    need(info.filter && info.page === 1 && lock.page === 1, 'PAGE_OR_FILTER_CHANGED');
    // The server receipt and list-refresh evidence are separate. The school's
    // grid can lag by seconds: wait only while every other frozen row is intact.
    const pendingCurrent = snapshot.rows.some(row => row.id === lock.current.id);
    if (pendingCurrent || await currentRowPresent(lock)) {
      validatePrefix(lock, snapshot, lock.segmentDone + (pendingCurrent ? 0 : 1));
      return { waiting: true };
    }
    validatePrefix(lock, snapshot, lock.segmentDone + 1);
    const oldRemaining = lock.snapshot.rows.length - lock.segmentDone - 1;
    const refill = snapshot.rows.slice(oldRemaining);
    lock.snapshot.rows.push(...refill);
    lock.admittedIds.push(...refill.map(row => row.id));
    lock.completed++;
    lock.segmentDone++;
    lock.pages = info.pages;
    state.attempts[lock.current.id].returnState = 'confirmed';
    lock.current = null;
    await save(state);
    return { returned: true, completed: lock.completed, page: info.page, pages: info.pages };
  }
  throw new Error('UNKNOWN_OPERATION');
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type !== 'everyspeak-approval:command') return false;
  const work = serial.then(() => handle(message, sender));
  serial = work.catch(() => {});
  work.then(value => respond({ ok: true, build: BUILD, ...value }), error => respond({ ok: false, build: BUILD, reason: String(error?.message || 'UNKNOWN_ERROR'), ...(['FILTER', 'SCAN', 'PAGE_INFO', 'PROBE', 'DETAIL'].includes(error?.stage) ? { stage: error.stage } : {}), ...(error?.probe ? { probe: error.probe } : {}) }));
  return true;
});
