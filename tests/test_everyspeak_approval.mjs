// Local, invented DOM + mocked chrome/jQuery only. No browser, school access,
// network requests or actual submissions. Executes the shipped MAIN and worker code.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';

const base = new URL('../extensions/everyspeak-approval/', import.meta.url);
const [pageSource, workerSource, contentSource, manifestSource] = await Promise.all(
  ['pageop.js', 'bg.js', 'content.js', 'manifest.json'].map(file => readFile(new URL(file, base), 'utf8'))
);
const ORIGIN = 'https://me.swpu.edu.cn'; // URL fixture only; never fetched.
const INDEX = `${ORIGIN}/studentwork/EveryspeakCheck/Index?id=4&code=000006`;
const STATE_KEY = 'everyspeakApproval.state.v1';
const PENDING = '待辅导员审核';
const QUESTION = '是否“通过”该学生的申请？通过后，学生申请将进入下一节点审批！';
const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const reorderKeys = value => Array.isArray(value) ? value.map(reorderKeys) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().reverse().map(key => [key, reorderKeys(value[key])])) : value;
const drain = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };
// Only semantic completion, never a fixed number of event-loop turns. These
// timers use Node's real monotonic clock; they do not advance the fixture clock.
async function boundedFixtureWait(predicate, describe, timeoutMs = 5000) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const value = predicate();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 1));
  }
  assert.fail(`fixture wait timed out: ${JSON.stringify(describe())}`);
}
const receiptDiagnostics = f => {
  const state = f.storage[STATE_KEY], current = state?.lock?.current;
  const attempt = current ? state.attempts[current.id] : null;
  return { phase: current?.phase, outcome: attempt?.outcome, reason: attempt?.reason, requests: f.requests.length };
};
const waitForReceipt = f => boundedFixtureWait(() => {
  const state = f.storage[STATE_KEY], current = state?.lock?.current;
  const attempt = current ? state.attempts[current.id] : null;
  return current?.phase === 'result' && attempt ? { current: clone(current), attempt: clone(attempt) } : null;
}, () => receiptDiagnostics(f));

class Node {
  constructor(text = '') {
    this.textContent = text;
    this.isConnected = true;
    this.disabled = false;
    this.checked = false;
    this.value = '';
    this.visible = true;
    this.clicks = 0;
    this.events = [];
    this.attrs = {};
    this.map = {};
  }
  querySelectorAll(selector) { return this.map[selector] || []; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  getClientRects() { return this.visible && this.isConnected ? [{}] : []; }
  getAttribute(name) { return this.attrs[name] ?? null; }
  dispatchEvent(event) { this.events.push(event.type); }
  click() { this.clicks++; this.onClick?.(); }
  cloneNode() { const node = new Node(this.textContent); return node; }
  remove() { this.isConnected = false; }
}

function fixture() {
  let now = 100000;
  let next = 0;
  let listener;
  const storage = {};
  const tabs = new Map();
  const timers = new Map();
  const requests = [];
  const unrelated = [];
  const storageWrites = [];
  const consoleCalls = [];
  const errors = [];
  const alive = new Map();
  const options = { failStorage: false, corruptReadback: false, failReadbackOnce: false, badNextRead: false, reorderKeys: false, hashDelayMs: 0, dropMainException: false, postResult: true, loseResult: false, disconnectBeforeResult: false, slowWrite: 0 };
  class Clock extends Date { static now() { return now; } }
  const crypto = {
    randomUUID: () => `fictional-token-${++next}`,
    subtle: { async digest(...args) {
      if (options.hashDelayMs) await new Promise(resolve => setTimeout(resolve, options.hashDelayMs));
      return webcrypto.subtle.digest(...args);
    } }
  };
  const mockConsole = Object.fromEntries(['log', 'warn', 'error', 'info', 'debug'].map(name => [name, (...args) => consoleCalls.push(args)]));
  const setTimer = (fn, ms) => { const id = ++next; timers.set(id, { fn, at: now + ms }); return id; };
  const frameContext = win => vm.createContext({ console: mockConsole, URL, Date: Clock, crypto, TextEncoder, Uint8Array, window: win, document: win.document, location: win.location, Event: class { constructor(type) { this.type = type; } }, setTimeout: setTimer, clearTimeout: id => timers.delete(id) });

  function addTab(tabId = 1, { ids = ['fiction-A', 'fiction-B'], pageSize = ids.length } = {}) {
    const topDoc = new Node();
    topDoc.body = new Node('虚构学校 · 虚构辅导员甲 · 注销');
    const top = { location: { href: `${ORIGIN}/Hall/NewIndex` }, document: topDoc };
    top.top = top; top.parent = top;
    const doc = new Node();
    doc.documentElement = new Node();
    const win = { location: { href: INDEX }, document: doc, parent: top, top };
    const select = new Node(); select.value = '2';
    const span = new Node(PENDING);
    const title = new Node(); title.map.span = [span];
    const item = new Node(PENDING);
    const wrapper = new Node();
    wrapper.map['.boxwrap > a.select-tit > span'] = [span];
    wrapper.map['.boxwrap > a.select-tit'] = [title];
    wrapper.map['.select-items li'] = [item];
    select.closest = selector => selector === '.rule-single-select.single-select' ? wrapper : null;
    item.visible = false;
    title.onClick = () => { item.visible = true; };
    item.onClick = () => { select.value = '2'; span.textContent = PENDING; item.visible = false; };
    const grid = new Node();
    const rows = ids.map(id => {
      const row = new Node(); row.id = id;
      const action = new Node('审批'); action.attrs.onclick = `info('${id}')`;
      action.onClick = () => addDetail(tabId, id);
      row.map.td = [new Node(`虚构学生-${id}`), new Node(PENDING), new Node('审批')];
      row.map['a, button, input[type="button"]'] = [action];
      return row;
    });
    grid.map['tr.jqgrow'] = rows.slice(0, pageSize);
    doc.map['#ApplyState'] = [select]; doc.map['#gride1'] = [grid];
    const toolRefresh = new Node('刷新'); toolRefresh.attrs.onclick = 'refresh()';
    doc.map['#tool-refresh'] = [toolRefresh];
    doc.map['#gride1 tr.jqgrow'] = grid.map['tr.jqgrow'];
    const pager = new Node(), pageInput = new Node(), pagesNode = new Node(), nextButton = new Node(), pagingInfo = new Node();
    pageInput.value = '1';
    pager.contains = node => [pageInput, pagesNode, nextButton, pagingInfo].includes(node);
    pager.map['.ui-paging-info'] = [pagingInfo];
    doc.map['#pg_grid_pager_gride1'] = [pager];
    doc.map['#input_grid_pager_gride1 input.ui-pg-input'] = [pageInput];
    doc.map['#sp_1_grid_pager_gride1'] = [pagesNode];
    doc.map['#next_grid_pager_gride1'] = [nextButton];
    const tab = { tabId, indexFrame: 11, detailFrame: 12, doc, win, top, topDoc, select, span, title, item, wrapper, grid, rows, pageSize, pager, pageInput, pagesNode, nextButton, pagingInfo, toolRefresh, detail: null, callbacks: 0 };
    tab.refreshPager = () => {
      pagesNode.textContent = String(Math.ceil(tab.rows.length / pageSize));
      pagingInfo.textContent = `1 - ${Math.min(pageSize, tab.rows.length)}　共 ${tab.rows.length} 条`;
      nextButton.attrs.class = tab.rows.length > pageSize ? 'ui-pg-button' : 'ui-pg-button ui-disabled';
    };
    tab.refreshPager();
    tabs.set(tabId, tab);
    return tab;
  }

  function addDetail(tabId, id) {
    const tab = tabs.get(tabId);
    const doc = new Node(); doc.documentElement = new Node();
    const checkbox = new Node(); checkbox.onClick = () => { checkbox.checked = !checkbox.checked; };
    const opinion = new Node();
    const pass = new Node(); pass.attrs.onclick = 'btnTwoClickPass(1)';
    const content = new Node(QUESTION);
    const confirm = new Node('确认');
    const layer = new Node(); layer.visible = false;
    layer.map['.layui-layer-content'] = [content];
    layer.map['.layui-layer-btn a, .layui-layer-btn button'] = [confirm];
    pass.onClick = () => { layer.visible = true; };
    const listeners = [];
    const win = { location: { href: `${ORIGIN}/studentwork/EveryspeakCheck/StudentInfo?ApplyId=${id}` }, document: doc, parent: tab.win, top: tab.top };
    win.addEventListener = (type, fn) => { if (type === 'message') listeners.push(fn); };
    win.removeEventListener = (type, fn) => { if (type === 'message') { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); } };
    win.postMessage = message => { for (const fn of listeners) fn({ data: message, origin: ORIGIN, source: tab.win }); };
    const jq = { post(...args) {
      if (new URL(args[0], win.location.href).pathname !== '/studentwork/EveryspeakCheck/InfoSubmit') { const result = { unrelated: true }; unrelated.push({ args, receiver: this, result }); return result; }
      const state = storage[STATE_KEY];
      // Every actual intercepted dispatch must have a durable, bounded grant.
      assert.equal(state.attempts[id].outcome, 'unknown');
      assert.ok(state.lastAttemptAt >= now);
      const captured = { tabId, id, at: now, args };
      requests.push(captured);
      if (!options.loseResult) queueMicrotask(() => {
        if (options.disconnectBeforeResult) tab.detail = null;
        args[2]({ isok: options.postResult });
      });
      return { fail(fn) { captured.failHandler = fn; } };
    } };
    win.jQuery = jq; win.$ = jq;
    confirm.onClick = () => {
      // School's own callback: failure ALSO closes and refreshes the list.
      win.$.post('/studentwork/EveryspeakCheck/InfoSubmit', { aresult: 1, checkText: opinion.value, applyID: id }, () => {
        tab.callbacks++;
        tab.detail = null;
        tab.rows = tab.rows.filter(row => row.id !== id);
        tab.grid.map['tr.jqgrow'] = tab.rows.slice(0, tab.pageSize);
        tab.doc.map['#gride1 tr.jqgrow'] = tab.grid.map['tr.jqgrow'];
        tab.refreshPager();
      });
      layer.visible = false; // Actual layer can close before authorization arrives.
    };
    doc.map['#hasCheckRadio_0545'] = [checkbox]; doc.map['#checkText'] = [opinion]; doc.map['#btnPass'] = [pass]; doc.map['.layui-layer'] = [layer];
    const detail = { id, doc, win, checkbox, opinion, pass, content, confirm, layer, listeners };
    tab.detail = detail;
    return detail;
  }

  const chrome = {
    runtime: { id: 'fiction-extension', onMessage: { addListener(fn) { listener = fn; } } },
    storage: { local: {
      async get(key) { const value = clone(storage[key]); const bad = options.corruptReadback || options.badNextRead; options.badNextRead = false; return { [key]: bad ? null : options.reorderKeys ? reorderKeys(value) : value }; },
      async set(value) {
        if (options.failStorage) throw new Error('MOCK_STORAGE_FAILURE');
        now += options.slowWrite;
        storageWrites.push(clone(value));
        Object.assign(storage, clone(value));
        if (options.failReadbackOnce) { options.failReadbackOnce = false; options.badNextRead = true; }
      }
    } },
    tabs: { async sendMessage(tabId, message) { if (!alive.has(tabId)) throw new Error('NO_DOCUMENT'); const value = alive.get(tabId); return typeof value === 'function' ? value(message) : value; } },
    scripting: { async executeScript(spec) {
      assert.equal(spec.world, 'MAIN');
      const tab = tabs.get(spec.target.tabId);
      if (!tab) throw new Error('TAB_LOST');
      const ids = spec.target.allFrames ? [tab.indexFrame, ...(tab.detail ? [tab.detailFrame] : [])] : spec.target.frameIds;
      const results = [];
      for (const frameId of ids) {
        const win = frameId === tab.indexFrame ? tab.win : frameId === tab.detailFrame ? tab.detail?.win : null;
        if (!win) throw new Error('FRAME_LOST');
        const context = win.context ||= frameContext(win);
        context.__args = options.reorderKeys ? reorderKeys(spec.args) : spec.args;
        try {
          const result = vm.runInContext(`(${spec.func.toString()})(...__args)`, context);
          results.push({ frameId, result: clone(await result) });
        } catch (error) {
          // Explicit simulation of absent InjectionResult on an async MAIN
          // exception. Actual Chromium transport must be tested separately.
          if (!options.dropMainException) throw error;
          results.push({ frameId });
        }
      }
      if (spec.target.allFrames && options.probeTransport) return options.probeTransport(results);
      return results;
    } }
  };
  const worker = vm.createContext({ chrome, URL, crypto, Date: Clock, console: mockConsole, importScripts() { vm.runInContext(pageSource, worker); } });
  vm.runInContext(workerSource, worker);
  function client(tabId = 1, clientId = `client-${tabId}`, documentId = `doc-${tabId}`) {
    const c = { clientId, runId: undefined, tabId, documentId };
    c.send = (op, args = {}) => new Promise(resolve => {
      const sender = { id: 'fiction-extension', tab: { id: tabId }, frameId: 11, documentId, url: INDEX };
      assert.equal(listener({ type: 'everyspeak-approval:command', op, clientId, runId: c.runId, ...args }, sender, resolve), true);
    });
    c.begin = async () => {
      const scan = await c.send('scan');
      const reply = await c.send('begin', { snapshot: scan.value, requestedRunId: `requested-run-${++next}` });
      if (reply.ok) {
        c.runId = reply.runId;
        alive.set(tabId, message => ({ clientId, running: message.runId === reply.runId }));
      }
      return reply;
    };
    c.setup = async () => {
      assert.equal((await c.send('open')).ok, true);
      assert.equal((await c.send('findDetail')).ready, true);
      const prepared = await c.send('prepare');
      assert.equal(prepared.ok, true, prepared.reason);
      const tab = tabs.get(tabId);
      tab.win.postMessage = async data => {
        try {
          const reply = await c.send('bridge', { token: data.token, kind: data.kind, outcome: data.outcome, reason: data.reason });
          tab.detail?.win.postMessage({ channel: 'everyspeak-approval:reply', token: data.token, requestId: data.requestId, ...reply });
        } catch (error) { errors.push(error); }
      };
      return prepared;
    };
    return c;
  }
  async function advance(ms) {
    now += ms;
    for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.fn(); }
    await drain();
  }
  return { addTab, addDetail, client, tabs, options, storage, storageWrites, consoleCalls, requests, unrelated, errors, alive, advance, now: () => now };
}

test('manifest is independent, Index-only all_frames MAIN permissions, no release changes', () => {
  const manifest = JSON.parse(manifestSource);
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.content_scripts[0].all_frames, true);
  assert.deepEqual(manifest.content_scripts[0].js, ['content.js']);
  assert.deepEqual(manifest.content_scripts[0].matches, [`${ORIGIN}/studentwork/EveryspeakCheck/Index*`]);
  assert.deepEqual(manifest.permissions, ['scripting', 'storage']);
  assert.match(contentSource, /window\.confirm\(/);
  assert.match(contentSource, /stopRequested/);
  assert.match(contentSource, /approval-/);
  assert.doesNotMatch(pageSource, /fetch\(|XMLHttpRequest/);
});

test('filter clicks real title and exact li, then the school refresh control, and verifies native + visible layers', async () => {
  const f = fixture(), tab = f.addTab(), c = f.client();
  tab.select.value = '0'; tab.span.textContent = '全部';
  assert.equal((await c.send('filter')).ok, true);
  assert.equal(tab.title.clicks, 1); assert.equal(tab.item.clicks, 1);
  assert.equal(tab.toolRefresh.clicks, 1);
  assert.equal((await c.send('scan')).value.filter, true);
  tab.item.onClick = () => { tab.select.value = '2'; }; // stale visual label
  tab.span.textContent = '全部';
  const bad = await c.send('filter');
  assert.equal(bad.ok, false); assert.match(bad.reason, /FILTER_NOT_APPLIED/);
  assert.equal(tab.toolRefresh.clicks, 1);
  assert.equal(f.requests.length, 0);
});

test('explicit true receipt is persisted before callback closes detail, then list update advances', async () => {
  const f = fixture(), tab = f.addTab(), c = f.client();
  assert.equal((await c.begin()).ok, true);
  await c.setup();
  assert.equal(tab.detail.checkbox.checked, true);
  assert.equal(tab.detail.opinion.value, '通过');
  assert.equal((await c.send('confirm')).ok, true);
  await drain();
  assert.equal(f.requests.length, 1);
  assert.equal(tab.callbacks, 1);
  const state = await c.send('state');
  assert.equal(state.attempt.outcome, 'success');
  assert.equal((await c.send('returned')).completed, 1);
  assert.deepEqual(f.requests[0].args[1], { aresult: 1, checkText: '通过', applyID: 'fiction-A' });
  assert.equal(f.errors.length, 0);
});

test('isok=false still closes school detail but never advances batch', async () => {
  const f = fixture(), tab = f.addTab(), c = f.client(); f.options.postResult = false;
  await c.begin(); await c.setup(); await c.send('confirm'); await drain();
  assert.equal(tab.detail, null);
  assert.equal(tab.callbacks, 1);
  assert.equal((await c.send('state')).attempt.outcome, 'failed');
  assert.equal((await c.send('returned')).ok, false);
  assert.equal((await c.send('open')).ok, false);
  assert.equal(f.requests.length, 1);
});

test('truthy string, absent callback and timeout are unknown, never inferred from disappearance', async t => {
  for (const value of ['true', 1, undefined]) await t.test(`isok=${String(value)}`, async () => {
    const f = fixture(); f.addTab(); const c = f.client(); f.options.postResult = value;
    await c.begin(); await c.setup(); await c.send('confirm'); await drain();
    assert.equal((await c.send('state')).attempt.outcome, 'unknown');
    assert.equal((await c.send('returned')).ok, false);
  });
  await t.test('missing response times out', async () => {
    const f = fixture(); f.addTab(); const c = f.client(); f.options.loseResult = true;
    await c.begin(); await c.setup(); await c.send('confirm'); await drain();
    await f.advance(20001);
    assert.equal((await c.send('state')).attempt.outcome, 'unknown');
    assert.equal((await c.send('state')).current.phase, 'result');
    assert.equal((await c.send('returned')).ok, false);
    assert.equal(f.requests.length, 1);
  });
});

test('wrong row, query ID, confirmation text, duplicate confirm, and changed inputs fail closed', async t => {
  const cases = [
    ['row handler mismatch', (tab) => { tab.rows[0].map['a, button, input[type="button"]'][0].attrs.onclick = "info('WRONG')"; }, 'begin'],
    ['query mismatch', tab => { tab.detail.win.location.href = `${ORIGIN}/studentwork/EveryspeakCheck/StudentInfo?ApplyId=WRONG`; }, 'prepare'],
    ['confirmation text mismatch', tab => { tab.detail.content.textContent = '是否通过？'; }, 'confirm'],
    ['duplicate exact confirmation', tab => { tab.detail.layer.map['.layui-layer-btn a, .layui-layer-btn button'].push(new Node('确认')); }, 'confirm'],
    ['unchecked truthfulness', tab => { tab.detail.checkbox.checked = false; }, 'confirm'],
    ['changed opinion', tab => { tab.detail.opinion.value = '不同意'; }, 'confirm'],
    ['jQuery alias mismatch', tab => { tab.detail.win.$ = { post() { throw new Error('MUST_NOT_CALL'); } }; }, 'confirm']
  ];
  for (const [name, mutate, stage] of cases) await t.test(name, async () => {
    const f = fixture(), tab = f.addTab(), c = f.client();
    if (stage === 'begin') { mutate(tab); assert.equal((await c.begin()).ok, false); }
    else {
      await c.begin();
      if (stage === 'prepare') {
        await c.send('open'); await c.send('findDetail'); mutate(tab);
        assert.equal((await c.send('prepare')).ok, false);
      } else { await c.setup(); mutate(tab); assert.equal((await c.send('confirm')).ok, false); }
    }
    await drain(); assert.equal(f.requests.length, 0);
  });
});

test('account, filter, ordering, iframe loss and Index document loss stop before confirm', async t => {
  const cases = [
    ['Hall document/account context', tab => { tab.top.document = { body: new Node('虚构辅导员乙') }; }],
    ['filter', tab => { tab.select.value = '0'; }],
    ['row reorder', tab => { tab.grid.map['tr.jqgrow'].reverse(); }],
    ['detail iframe lost', tab => { tab.detail = null; }],
    ['Index disconnected', tab => { tab.doc.documentElement.isConnected = false; }]
  ];
  for (const [name, mutate] of cases) await t.test(name, async () => {
    const f = fixture(), tab = f.addTab(), c = f.client();
    await c.begin(); await c.setup(); mutate(tab);
    assert.equal((await c.send('confirm')).ok, false);
    assert.equal(f.requests.length, 0);
  });
});

test('storage failure at authorization gives no durable grant or dispatch; release invents no attempt and restart stays explicit', async () => {
  const f = fixture(); f.addTab(); const c = f.client();
  await c.begin(); await c.setup();
  // confirm must save its phase; fail only the subsequent authorize write.
  const tab = f.tabs.get(1);
  const originalBridge = tab.win.postMessage;
  let authorizeReply, resultReply;
  tab.win.postMessage = async data => {
    if (data.kind === 'authorize') f.options.failStorage = true;
    await originalBridge(data);
    if (data.kind === 'authorize') authorizeReply = true;
    if (data.kind === 'result') resultReply = true;
  };
  await c.send('confirm');
  await boundedFixtureWait(() => authorizeReply && resultReply, () => ({ authorizeReply, resultReply, requests: f.requests.length, state: receiptDiagnostics(f) }));
  assert.equal(f.requests.length, 0);
  assert.equal(f.storage[STATE_KEY].lock.current.phase, 'confirming');
  assert.equal(Object.hasOwn(f.storage[STATE_KEY].attempts, 'fiction-A'), false);
  f.options.failStorage = false;
  assert.equal((await c.send('end')).ok, true);
  assert.equal(Object.hasOwn(f.storage[STATE_KEY].attempts, 'fiction-A'), false);
  assert.equal(f.storage[STATE_KEY].lastAttemptAt, 0);
  assert.equal((await c.begin()).reason, 'DETAIL_ALREADY_OPEN');
  tab.detail = null;
  assert.equal((await c.send('scan')).blocked, false);
  assert.equal(f.storage[STATE_KEY].lock, null);
  assert.equal((await c.begin()).ok, true);
  assert.equal(f.requests.length, 0);
});

test('persistent lock rejects simultaneous second tab and cross-client run spoofing', async () => {
  const f = fixture(); f.addTab(1); f.addTab(2);
  const a = f.client(1), b = f.client(2);
  const [first, second] = await Promise.all([a.begin(), b.begin()]);
  assert.equal(first.ok, true); assert.equal(second.ok, false);
  b.runId = a.runId;
  assert.equal((await b.send('open')).ok, false);
  assert.equal((await a.send('end')).ok, true);
  assert.equal((await b.begin()).ok, true);
});

test('lost owner before any grant releases opening without manufacturing an attempt; restart is explicit', async () => {
  const f = fixture(); f.addTab(); const a = f.client();
  await a.begin(); await a.send('open');
  f.alive.delete(1); f.addTab(); // replace Index document, same pending ID
  const refreshed = f.client(1, 'client-refreshed', 'doc-refreshed');
  assert.equal((await refreshed.send('scan')).blocked, false);
  assert.equal(Object.hasOwn(f.storage[STATE_KEY].attempts, 'fiction-A'), false);
  assert.equal(f.storage[STATE_KEY].lock, null);
  assert.equal((await refreshed.begin()).ok, true);
  assert.equal((await a.send('open')).ok, false);
  assert.equal(f.requests.length, 0);
});

test('three-second wall-clock dispatch lower bound survives release, refresh and worker-independent clients', async () => {
  const f = fixture(), tab = f.addTab(), a = f.client();
  await a.begin(); await a.setup(); await a.send('confirm'); await drain();
  const firstAt = f.requests[0].at;
  assert.equal((await a.send('returned')).completed, 1);
  await a.send('end'); f.alive.delete(1);
  const fresh = f.addTab();
  fresh.grid.map['tr.jqgrow'] = [fresh.rows[1]];
  fresh.doc.map['#gride1 tr.jqgrow'] = fresh.grid.map['tr.jqgrow'];
  const b = f.client(1, 'new-client', 'new-doc');
  assert.equal((await b.begin()).ok, true);
  await b.send('open'); await b.send('findDetail');
  const early = await b.send('prepare');
  assert.equal(early.ok, false); assert.match(early.reason, /RATE_LIMIT/);
  await f.advance(4499);
  assert.equal((await b.send('prepare')).ok, false);
  await f.advance(1);
  const prepared = await b.send('prepare'); assert.equal(prepared.ok, true);
  fresh.win.postMessage = async data => {
    const reply = await b.send('bridge', { token: data.token, kind: data.kind, outcome: data.outcome, reason: data.reason });
    fresh.detail?.win.postMessage({ channel: 'everyspeak-approval:reply', token: data.token, requestId: data.requestId, ...reply });
  };
  await b.send('confirm'); await drain();
  assert.equal(f.requests.length, 2);
  assert.ok(f.requests[1].at - firstAt >= 3000);
  assert.equal(tab.callbacks, 1);
});

test('forward/backward clock changes cannot bypass rate gate or expired dispatch grant', async () => {
  const f = fixture(); f.addTab(); const c = f.client();
  await c.begin(); await c.setup();
  f.options.slowWrite = 1600;
  await c.send('confirm'); await drain();
  assert.equal(f.requests.length, 0); // authorization durable write took past dispatchBy
  f.options.slowWrite = 0;
  await f.advance(-10000);
  assert.ok((await c.send('state')).waitMs > 3000);
});

test('server success without a refreshed list cannot release next record', async () => {
  const f = fixture(), tab = f.addTab(), c = f.client();
  await c.begin(); await c.setup();
  // Simulate a school's callback that closes detail, but fails to refresh grid.
  const originalRows = [...tab.grid.map['tr.jqgrow']];
  await c.send('confirm'); await drain();
  tab.grid.map['tr.jqgrow'] = originalRows;
  tab.doc.map['#gride1 tr.jqgrow'] = originalRows;
  assert.equal((await c.send('state')).attempt.outcome, 'success');
  assert.equal((await c.send('returned')).waiting, true);
  assert.equal((await c.send('open')).ok, false);
  assert.equal(f.requests.length, 1);
});

test('mismatched callback token/result cannot fabricate explicit success', async () => {
  const f = fixture(); f.addTab(); const c = f.client();
  await c.begin(); const prepared = await c.setup();
  assert.equal((await c.send('bridge', { token: 'wrong', kind: 'result', outcome: 'success' })).ok, false);
  assert.equal((await c.send('bridge', { token: prepared.token, kind: 'result', outcome: 'success' })).ok, false);
  assert.equal(f.requests.length, 0);
});

test('confirmation mounted in Index/top instead of detail is untouched; no pre-grant attempt is invented', async t => {
  for (const location of ['Index', 'Hall']) await t.test(location, async () => {
    const f = fixture(), tab = f.addTab(), c = f.client();
    await c.begin(); await c.setup();
    const detail = tab.detail;
    detail.doc.map['.layui-layer'] = [];
    (location === 'Index' ? tab.doc : tab.topDoc).map['.layui-layer'] = [detail.layer];
    const reply = await c.send('confirm');
    assert.equal(reply.ok, false);
    assert.match(reply.reason, /CONFIRM_DIALOG_AMBIGUOUS/);
    assert.equal(detail.confirm.clicks, 0);
    assert.equal(f.requests.length, 0);
    await c.send('end');
    assert.equal(Object.hasOwn(f.storage[STATE_KEY].attempts, 'fiction-A'), false);
    assert.equal(f.storage[STATE_KEY].lock, null);
    // Detail still exists: no new batch may start until manual review/close.
    assert.equal((await c.begin()).ok, false);
  });
});

test('first record also respects persisted preexisting actual-dispatch wall-clock interval', async () => {
  const f = fixture(); f.addTab(); const c = f.client();
  // Prior session dispatched at this wall-clock time; the first item of a new
  // batch must not ignore it simply because the content script was recreated.
  const previousActualDispatch = f.now() - 2000;
  f.storage[STATE_KEY] = { lastAttemptAt: previousActualDispatch, attempts: {}, lock: null };
  await c.begin(); await c.send('open'); await c.send('findDetail');
  assert.equal((await c.send('prepare')).ok, false);
  await f.advance(999);
  assert.equal((await c.send('prepare')).ok, false);
  await f.advance(1);
  const prepared = await c.send('prepare'); assert.equal(prepared.ok, true);
  const tab = f.tabs.get(1);
  tab.win.postMessage = async data => {
    const reply = await c.send('bridge', { token: data.token, kind: data.kind, outcome: data.outcome, reason: data.reason });
    tab.detail?.win.postMessage({ channel: 'everyspeak-approval:reply', token: data.token, requestId: data.requestId, ...reply });
  };
  await c.send('confirm'); await drain();
  assert.equal(f.requests.length, 1);
  assert.ok(f.requests[0].at - previousActualDispatch >= 3000);
});

test('payload applyID or decision mismatch is blocked before any original $.post dispatch', async t => {
  for (const mismatch of ['applyID', 'aresult']) await t.test(mismatch, async () => {
    const f = fixture(), tab = f.addTab(), c = f.client();
    await c.begin(); await c.setup();
    tab.detail.confirm.onClick = () => {
      const payload = { applyID: 'fiction-A', aresult: 1, checkText: '通过' };
      payload[mismatch] = mismatch === 'applyID' ? 'fiction-WRONG' : 0;
      tab.detail.win.$.post('/studentwork/EveryspeakCheck/InfoSubmit', payload, () => { throw new Error('MUST_NOT_INVOKE'); });
    };
    await c.send('confirm'); await drain();
    assert.equal(f.requests.length, 0);
    assert.equal((await c.send('state')).attempt.outcome, 'unknown');
    assert.equal((await c.send('returned')).ok, false);
  });
});

test('detail loss during in-flight attempt stops and stays unknown even after reload', async () => {
  const f = fixture(), tab = f.addTab(), c = f.client(); f.options.loseResult = true;
  await c.begin(); await c.setup(); await c.send('confirm'); await drain();
  assert.equal(f.requests.length, 1);
  tab.detail = null;
  assert.equal((await c.send('state')).ok, false);
  await c.send('end');
  assert.equal(f.storage[STATE_KEY].attempts['fiction-A'].outcome, 'unknown');
  f.alive.delete(1); f.addTab();
  assert.equal((await f.client(1, 'refreshed', 'refreshed-doc').begin()).ok, false);
  assert.equal(f.requests.length, 1);
});

// Exercise the actual isolated-world UI orchestration, not merely string matches.
function contentFixture({ confirmStart = true, outcome = 'success', requestStop = false, returnDelayPolls = 0, neverRefresh = false, beginResponseFailure = false, beginDeferred = false, scanDeferred = false, failNextWorkAfterReturn = false, backend = null } = {}) {
  const nodes = new Map();
  class ContentNode extends Node {
    constructor() { super(); this.children = []; this.handlers = {}; this.dataset = {}; }
    append(...items) { this.children.push(...items); }
    setAttribute(name, value) { this.attrs[name] = value; }
    addEventListener(type, handler) { this.handlers[type] = handler; }
    click() { if (!this.disabled) return this.handlers.click?.(); }
    attachShadow() { return shadow; }
    get firstElementChild() { return this.children[0]; }
  }
  for (const id of ['root', 'start', 'stop', 'scan', 'count', 'progress', 'progress-text', 'current', 'status', 'log', 'filter']) nodes.set(`approval-${id}`, new ContentNode());
  const shadow = new ContentNode(); shadow.getElementById = id => nodes.get(id);
  const document = { documentElement: new ContentNode(), createElement: () => new ContentNode() };
  const calls = [], messages = [], consoleCalls = [], resources = [];
  const url = new URL(INDEX);
  let id = 0, confirmations = 0;
  const window = { top: {}, confirm() { confirmations++; return confirmStart; }, addEventListener() {} };
  const snapshot = { docKey: 'fiction-doc', contextKey: 'fiction-account', filter: true, rows: [{ id: 'fiction-A' }, { id: 'fiction-B' }] };
  let phase = 'start', completed = 0, returnPolls = 0, elapsed = 0;
  let onMessage, pendingBegin, pendingScan, scanReleased = false;
  const review = { blockedCount: null, hasDetail: false, latestAttempt: null, snapshot: null, pager: null, failReadOp: null, failReadReason: 'FRAME_LOST', returnFailure: null };
  const reviewData = () => {
    const blockedCount = review.blockedCount ?? (phase === 'result' && outcome !== 'success' ? 1 : 0);
    return { blocked: blockedCount > 0, blockedCount, hasDetail: review.hasDetail, latestAttempt: review.latestAttempt };
  };
  const chrome = {
    runtime: {
      getURL: file => `chrome-extension://fiction-extension/${file}`,
      onMessage: { addListener(fn) { onMessage = fn; } },
      async sendMessage(message) {
        calls.push(message.op);
        messages.push(message);
        if (backend) return backend(message);
        if (review.failReadOp === message.op) return { ok: false, reason: review.failReadReason, ...(review.failReadStage ? { stage: review.failReadStage } : {}) };
        switch (message.op) {
          case 'filter': return { ok: true };
          case 'scan':
            if (scanDeferred && !scanReleased) return new Promise(resolve => { pendingScan = resolve; });
            return { ok: true, value: review.snapshot || snapshot, ...reviewData() };
          case 'pageInfo': return { ok: true, value: review.pager || { page: 1, pages: 1, total: 2, nextEnabled: false, filter: true }, ...reviewData() };
          case 'begin':
            if (beginResponseFailure) throw new Error('BEGIN_REPLY_LOST');
            if (beginDeferred) return new Promise(resolve => { pendingBegin = () => resolve({ ok: true, runId: message.requestedRunId, total: 2 }); });
            return { ok: true, runId: message.requestedRunId, total: 2 };
          case 'open': phase = 'waiting'; return { ok: true, id: completed ? 'fiction-B' : 'fiction-A' };
          case 'nextWork':
            // Simulate the detail window closing after a successful last record:
            // the post-return list check loses its frame, not the submission.
            if (failNextWorkAfterReturn && completed > 0) return { ok: false, reason: 'FRAME_LOST' };
            return completed === 2 ? { ok: true, complete: true, page: 1, pages: 0 } : { ok: true, ready: true, page: 1, pages: 1 };
          case 'findDetail':
            if (review.discoveryError) return { ok: false, ...review.discoveryError };
            return review.discoveryWaiting ? { ok: true, waiting: true, stage: 'DETAIL_DISCOVERY', lastReadError: 'FRAME_LOST', operation: 'findDetail' } : { ok: true, ready: true };
          case 'state': return phase === 'result' ? { ok: true, attempt: { outcome }, current: { phase: 'result' }, waitMs: 0 } : { ok: true, waitMs: 0 };
          case 'prepare': return { ok: true, token: 'fiction-token' };
          case 'confirm':
            if (requestStop) nodes.get('approval-stop').click();
            phase = 'result';
            return { ok: true };
          case 'returned':
            if (review.returnFailure) return { ok: false, reason: review.returnFailure };
            if (neverRefresh || returnPolls++ < returnDelayPolls) return { ok: true, waiting: true };
            return { ok: true, returned: true, completed: ++completed, page: 1, pages: 1 };
          case 'end': return { ok: true };
          default: throw new Error('UNEXPECTED_COMMAND');
        }
      }
    }
  };
  const context = vm.createContext({
    location: url, window, document, chrome, URL, Date, performance: { now: () => elapsed },
    crypto: { randomUUID: () => `fiction-ui-${++id}` },
    setTimeout: (fn, ms) => setImmediate(() => { elapsed += ms; fn(); }),
    console: { warn: (...args) => consoleCalls.push(args) },
    fetch: async resource => {
      assert.match(resource, /^chrome-extension:\/\/fiction-extension\/panel\.(html|css)$/);
      resources.push(resource);
      return { ok: true, text: async () => '<!-- fictional panel fixture -->' };
    }
  });
  vm.runInContext(contentSource, context);
  return {
    nodes, calls, messages, consoleCalls, resources, review, confirmations: () => confirmations,
    mounted: () => boundedFixtureWait(() => ['scan', 'start', 'stop'].every(name => typeof nodes.get(`approval-${name}`).handlers.click === 'function'), () => ({ mounted: [...nodes].filter(([, node]) => node.handlers.click).map(([id]) => id) })),
    alive(runId) { let reply; onMessage({ type: 'everyspeak-approval:alive', runId }, {}, value => { reply = value; }); return reply; },
    releaseBegin() { pendingBegin(); },
    releaseScan() { scanReleased = true; pendingScan({ ok: true, value: snapshot, ...reviewData() }); }
  };
}

test('explicit start cancellation performs no approval; panel resources are extension-local only', async () => {
  const f = contentFixture({ confirmStart: false }); await drain();
  assert.equal(f.nodes.get('approval-start').disabled, true);
  await f.nodes.get('approval-scan').click();
  assert.equal(f.nodes.get('approval-start').disabled, false);
  await f.nodes.get('approval-start').click();
  assert.equal(f.confirmations(), 1);
  assert.deepEqual(f.calls, ['filter', 'scan', 'scan', 'pageInfo']);
  assert.equal(f.resources.length, 2);
  assert.equal(f.consoleCalls.length, 0);
  assert.equal(f.nodes.get('approval-status').textContent, '');
});

test('stop completes current explicit receipt and return, never opens next record; progress remains numeric', async () => {
  const f = contentFixture({ requestStop: true }); await drain();
  f.nodes.get('approval-progress').value = 0;
  await f.nodes.get('approval-scan').click();
  await f.nodes.get('approval-start').click();
  assert.equal(f.calls.filter(op => op === 'open').length, 1);
  assert.ok(f.calls.indexOf('returned') > f.calls.indexOf('confirm'));
  assert.equal(f.calls.at(-1), 'end');
  // A deliberate user stop ends this round cleanly; it is not an uncertain outcome.
  assert.equal(f.nodes.get('approval-root').dataset.state, 'complete');
  assert.match(f.nodes.get('approval-status').textContent, /^已完成：已按请求停止/);
  assert.equal(f.nodes.get('approval-progress').value, 1);
  assert.equal(f.nodes.get('approval-progress-text').textContent, '1 / 2');
  assert.equal(f.nodes.get('approval-start').disabled, true);
  assert.equal(f.nodes.get('approval-stop').disabled, true);
  assert.equal(f.consoleCalls.length, 0); // IDs stay in panel DOM, not console.
});

test('last record succeeded then final list check loses its frame: completed, not uncertain', async () => {
  const f = contentFixture({ failNextWorkAfterReturn: true }); await drain();
  await f.nodes.get('approval-scan').click();
  await f.nodes.get('approval-start').click();
  assert.equal(f.calls.filter(op => op === 'returned').length, 1);
  assert.equal(f.calls.filter(op => op === 'open').length, 1); // no further record started
  assert.equal(f.nodes.get('approval-root').dataset.state, 'complete');
  assert.match(f.nodes.get('approval-status').textContent, /^已完成：本轮审批队列已处理完毕/);
  assert.match(f.nodes.get('approval-status').textContent, /FRAME_LOST/); // stop code stays visible
  assert.equal(f.nodes.get('approval-start').disabled, true);
  assert.equal(f.calls.at(-1), 'end');
});

test('unknown/failed panel state hard-disables start, no return/next item and no identifying console log', async t => {
  for (const outcome of ['unknown', 'failed']) await t.test(outcome, async () => {
    const f = contentFixture({ outcome }); await drain();
    await f.nodes.get('approval-scan').click();
    await f.nodes.get('approval-start').click();
    assert.equal(f.nodes.get('approval-root').dataset.state, 'uncertain');
    assert.equal(f.nodes.get('approval-start').disabled, true);
    assert.equal(f.nodes.get('approval-stop').disabled, true);
    assert.equal(f.calls.includes('returned'), false);
    assert.equal(f.calls.filter(op => op === 'open').length, 1);
    await f.nodes.get('approval-scan').click();
    assert.equal(f.nodes.get('approval-start').disabled, true);
    assert.equal(f.consoleCalls.length, 0);
  });
});

test('all storage writes and console outputs exclude synthetic name/student number/body/phone; signatures are SHA-256', async t => {
  const secrets = ['合成隐私学生张某', 'FICTION-STUDENT-2026001', '仅限本地虚构申请正文禁止持久化', '19900001111'];
  for (const outcome of ['success', 'failed', 'unknown']) await t.test(outcome, async () => {
    const f = fixture(), tab = f.addTab(), c = f.client();
    tab.topDoc.body.textContent = secrets.join(' ');
    for (const secret of secrets) tab.rows[0].map.td.push(new Node(secret));
    const one = (await c.send('scan')).value;
    const two = (await c.send('scan')).value;
    assert.match(one.rows[0].signature, /^[a-f0-9]{64}$/);
    assert.deepEqual(one, two);
    for (const secret of secrets) assert.equal(JSON.stringify(one).includes(secret), false);
    assert.equal((await c.begin()).ok, true);
    await c.setup();
    if (outcome === 'unknown') f.options.loseResult = true;
    else f.options.postResult = outcome === 'success';
    await c.send('confirm'); await drain();
    if (outcome === 'unknown') await f.advance(20001);
    assert.equal((await c.send('state')).attempt.outcome, outcome);
    await c.send('end');
    assert.ok(f.storageWrites.length >= 6);
    for (const secret of secrets) {
      assert.equal(JSON.stringify(f.storageWrites).includes(secret), false);
      assert.equal(JSON.stringify(f.storage).includes(secret), false);
      assert.equal(JSON.stringify(f.consoleCalls).includes(secret), false);
    }
    assert.equal(f.consoleCalls.length, 0);
  });
});

test('Hall body is never read and a row digest still detects private field changes', async () => {
  const f = fixture(), tab = f.addTab(), c = f.client();
  Object.defineProperty(tab.topDoc, 'body', { get() { throw new Error('HALL_BODY_MUST_NOT_BE_READ'); } });
  const initial = await c.send('scan'); assert.equal(initial.ok, true);
  await c.begin();
  tab.rows[0].map.td[0].textContent = '另一个合成姓名';
  const changed = await c.send('scan'); assert.equal(changed.ok, true);
  assert.notEqual(changed.value.rows[0].signature, initial.value.rows[0].signature);
  assert.equal((await c.send('open')).ok, false);
  assert.equal(JSON.stringify(f.storageWrites).includes('另一个合成姓名'), false);
});

test('legacy plaintext lock is scrubbed, keeps throttle and quarantines current application', async () => {
  const f = fixture(); f.addTab(); const c = f.client();
  f.storage[STATE_KEY] = {
    lastAttemptAt: 99000,
    attempts: { 'fiction-prior': { outcome: 'unknown', at: 98000, reason: '旧版异常申请正文' } },
    lock: { snapshot: { contextKey: '["old-doc","旧版合成姓名手机号"]', rows: [{ id: 'fiction-A', signature: '旧版申请正文' }] }, current: { id: 'fiction-A' } }
  };
  assert.equal((await c.send('scan')).ok, true);
  assert.equal(f.storage[STATE_KEY].lastAttemptAt, 99000);
  assert.equal(f.storage[STATE_KEY].lock, null);
  assert.equal(f.storage[STATE_KEY].attempts['fiction-A'].outcome, 'unknown');
  assert.doesNotMatch(JSON.stringify(f.storage), /旧版合成姓名手机号|旧版申请正文|旧版异常申请正文/);
  assert.doesNotMatch(JSON.stringify(f.storageWrites), /旧版合成姓名手机号|旧版申请正文|旧版异常申请正文/);
});

test('arbitrary thrown school text is not persisted as an unknown reason', async () => {
  const f = fixture(), tab = f.addTab(), c = f.client();
  await c.begin(); await c.setup();
  tab.detail.confirm.onClick = () => { throw new Error('FICTIONALPRIVATEALICE'); };
  await c.send('confirm'); await drain();
  assert.equal((await c.send('state')).attempt.reason, 'OPERATION_FAILED');
  assert.equal(JSON.stringify(f.storageWrites).includes('FICTIONALPRIVATEALICE'), false);
});

test('one-shot post hook restores original on success, false, timeout, network failure and invalid payload', async t => {
  for (const outcome of ['success', 'failed', 'timeout', 'network', 'invalid']) await t.test(outcome, async () => {
    const f = fixture(), tab = f.addTab(), c = f.client();
    await c.begin(); await c.setup();
    const detail = tab.detail, original = detail.win.$.post;
    if (outcome === 'failed') f.options.postResult = false;
    if (['timeout', 'network'].includes(outcome)) f.options.loseResult = true;
    if (outcome === 'invalid') detail.confirm.onClick = () => detail.win.$.post('/studentwork/EveryspeakCheck/InfoSubmit', { aresult: 1, applyID: 'WRONG', checkText: '通过' }, () => {});
    await c.send('confirm'); await drain();
    if (outcome === 'timeout') await f.advance(20001);
    if (outcome === 'network') { f.requests[0].failHandler(); await drain(); }
    assert.equal(detail.win.$.post, original);
    assert.equal(detail.listeners.length, 0);
    const receiver = { tag: 'original receiver' };
    const response = detail.win.$.post.call(receiver, '/fictional-non-target', { private: '合成无关数据' }, () => {});
    assert.equal(f.unrelated.at(-1).receiver, receiver);
    assert.equal(response, f.unrelated.at(-1).result);
    assert.equal(JSON.stringify(f.storageWrites).includes('合成无关数据'), false);
  });
});

test('non-target post is passed through unchanged while hook is armed, never consumed as receipt', async () => {
  const f = fixture(), tab = f.addTab(), c = f.client();
  await c.begin(); await c.setup();
  const detail = tab.detail, original = detail.win.$.post;
  const schoolConfirm = detail.confirm.onClick;
  let unrelatedResult;
  const payload = { arbitrary: '合成无关资料' };
  const callback = () => {};
  detail.confirm.onClick = () => {
    unrelatedResult = detail.win.$.post('/fictional-background-action', payload, callback);
    schoolConfirm();
  };
  await c.send('confirm'); await drain();
  assert.equal(f.unrelated.length, 1);
  assert.equal(f.unrelated[0].args[1], payload);
  assert.equal(f.unrelated[0].args[2], callback);
  assert.equal(unrelatedResult, f.unrelated[0].result);
  assert.equal(detail.win.$.post, original);
  assert.equal((await c.send('state')).attempt.outcome, 'success');
  assert.equal(f.requests.length, 1);
});

test('late true school callback after timeout still runs school logic, never upgrades extension unknown', async () => {
  const f = fixture(), tab = f.addTab(), c = f.client(); f.options.loseResult = true;
  await c.begin(); await c.setup();
  const detail = tab.detail, original = detail.win.$.post;
  await c.send('confirm'); await drain();
  assert.equal(f.requests.length, 1);
  await f.advance(20001);
  assert.equal((await c.send('state')).attempt.outcome, 'unknown');
  assert.equal(detail.win.$.post, original);
  f.requests[0].args[2]({ isok: true }); await drain();
  assert.equal(tab.callbacks, 1);
  assert.equal(tab.detail, null);
  assert.equal((await c.send('state')).attempt.outcome, 'unknown');
  assert.equal((await c.send('returned')).ok, false);
});

test('lost receipt acknowledgment does not swallow school callback or keep hook installed', async () => {
  const f = fixture(), tab = f.addTab(), c = f.client();
  await c.begin(); await c.setup();
  const detail = tab.detail, original = detail.win.$.post;
  const bridge = tab.win.postMessage;
  tab.win.postMessage = data => { if (data.kind !== 'result') bridge(data); };
  await c.send('confirm'); await drain();
  assert.equal(tab.callbacks, 0);
  await f.advance(10001);
  assert.equal(tab.callbacks, 1);
  assert.equal(detail.win.$.post, original);
  assert.equal(detail.listeners.length, 0);
  assert.equal(f.storage[STATE_KEY].attempts['fiction-A'].outcome, 'unknown');
});

const showRows = (tab, rows) => {
  tab.grid.map['tr.jqgrow'] = rows;
  tab.doc.map['#gride1 tr.jqgrow'] = rows;
};

test('36 pending / page size 30: fixed first-page refill continues until zero with shrinking pages and no navigation', async () => {
  const f = fixture();
  const ids = Array.from({ length: 36 }, (_, i) => `fiction-${String(i + 1).padStart(2, '0')}`);
  const tab = f.addTab(1, { ids, pageSize: 30 }), c = f.client();
  assert.equal((await c.begin()).total, 36);
  for (let index = 0; index < 36; index++) {
    if (index) await f.advance(4500);
    assert.equal((await c.send('nextWork')).ready, true);
    await c.setup();
    assert.equal(tab.detail.id, ids[index]);
    assert.equal((await c.send('confirm')).ok, true);
    const receipt = await waitForReceipt(f);
    assert.equal(receipt.attempt.outcome, 'success', JSON.stringify(receiptDiagnostics(f)));
    await boundedFixtureWait(() => tab.detail === null && !tab.grid.map['tr.jqgrow'].some(row => row.id === ids[index]), () => receiptDiagnostics(f));
    assert.equal((await c.send('returned')).completed, index + 1);
    if (index === 0) {
      assert.equal(tab.grid.map['tr.jqgrow'].length, 30);
      assert.deepEqual(tab.grid.map['tr.jqgrow'].map(row => row.id), ids.slice(1, 31));
    }
    const lock = f.storage[STATE_KEY].lock;
    assert.deepEqual(lock.snapshot.rows.slice(0, 30).map(row => row.id), ids.slice(0, 30));
    assert.equal(lock.initialTotal, 36);
    assert.equal(lock.snapshot.rows.length, Math.min(36, 31 + index));
    assert.equal(lock.completed, index + 1);
  }
  assert.deepEqual(f.requests.map(request => request.id), ids);
  assert.deepEqual(tab.grid.map['tr.jqgrow'], []);
  assert.equal((await c.send('nextWork')).complete, true);
  assert.equal(f.storage[STATE_KEY].lock.pages, 0);
  assert.equal(tab.pageInput.value, '1');
  assert.equal(tab.nextButton.clicks, 0);
  assert.equal((await c.send('open')).ok, false);
  assert.equal(f.requests.length, 36);
  for (let i = 1; i < f.requests.length; i++) assert.ok(f.requests[i].at - f.requests[i - 1].at >= 3000);
  assert.equal(f.consoleCalls.length, 0);
});

test('refreshed return and later guard reject head/middle insertion, missing/reordered/changed originals and completed-ID reappearance', async t => {
  const mutations = [
    ['new ID at head', ([b, c], extra) => [extra, b, c]],
    ['new ID in middle', ([b, c], extra) => [b, extra, c]],
    ['missing frozen suffix row', ([b]) => [b]],
    ['reordered frozen suffix', ([b, c]) => [c, b]],
    ['changed private field digest', ([b, c]) => { b.map.td[0].textContent = '合成被改变的姓名'; return [b, c]; }],
    ['completed ID appended', ([b, c], extra, completed) => [b, c, completed]],
    ['duplicate refill ID', ([b, c], extra) => [b, c, extra, extra]]
  ];
  for (const stage of ['returned', 'guard']) for (const [name, mutate] of mutations) await t.test(`${stage}: ${name}`, async () => {
    const f = fixture();
    const tab = f.addTab(1, { ids: ['fiction-A', 'fiction-B', 'fiction-C'] }), c = f.client();
    const completedRow = tab.rows[0];
    const extra = f.addTab(2, { ids: ['fiction-NEW'] }).rows[0];
    await c.begin(); await c.setup(); await c.send('confirm'); await drain();
    assert.equal((await c.send('state')).attempt.outcome, 'success');
    if (stage === 'guard') assert.equal((await c.send('returned')).completed, 1);
    showRows(tab, mutate([...tab.grid.map['tr.jqgrow']], extra, completedRow));
    const reply = await c.send(stage === 'guard' ? 'open' : 'returned');
    assert.equal(reply.ok, false, name);
    assert.equal(f.storage[STATE_KEY].lock.completed, stage === 'guard' ? 1 : 0);
    assert.equal(f.requests.length, 1);
    assert.equal(tab.detail, null);
  });
});

test('explicit success waits for delayed refresh with intact suffix, then disappearance permits next item', async () => {
  const f = fixture(), tab = f.addTab(), c = f.client();
  const originalRows = [...tab.grid.map['tr.jqgrow']];
  const extra = f.addTab(2, { ids: ['fiction-NEW'] }).rows[0];
  await c.begin(); await c.setup(); await c.send('confirm'); await drain();
  assert.equal(tab.detail, null);
  assert.equal((await c.send('state')).attempt.outcome, 'success');
  showRows(tab, [...originalRows, extra]);
  const pending = await c.send('returned');
  assert.equal(pending.ok, true);
  assert.equal(pending.waiting, true);
  assert.equal(f.storage[STATE_KEY].lock.completed, 0);
  assert.equal((await c.send('open')).ok, false);
  showRows(tab, [originalRows[1], extra]);
  assert.equal((await c.send('returned')).completed, 1);
  assert.equal(f.storage[STATE_KEY].attempts['fiction-A'].returnState, 'confirmed');
  await f.advance(4500);
  await c.setup();
  assert.equal(tab.detail.id, 'fiction-B');
  assert.equal(f.requests.length, 1);
});

test('completed current ID moved into tail instead of disappearing cannot count as refreshed completion', async () => {
  const f = fixture(), tab = f.addTab(), c = f.client();
  const originalRows = [...tab.grid.map['tr.jqgrow']];
  await c.begin(); await c.setup(); await c.send('confirm'); await drain();
  showRows(tab, [originalRows[1], originalRows[0]]);
  assert.equal((await c.send('returned')).ok, false);
  assert.equal(f.storage[STATE_KEY].lock.completed, 0);
  assert.equal(f.requests.length, 1);
});

test('current ID still in DOM with a non-pending status cannot be counted as disappeared', async () => {
  const f = fixture(), tab = f.addTab(), c = f.client();
  const originalRows = [...tab.grid.map['tr.jqgrow']];
  await c.begin(); await c.setup(); await c.send('confirm'); await drain();
  originalRows[0].map.td[1].textContent = '下一节点审批';
  showRows(tab, originalRows);
  assert.equal((await c.send('returned')).waiting, true);
  assert.equal(f.storage[STATE_KEY].lock.completed, 0);
  assert.equal((await c.send('open')).ok, false);
  assert.equal(f.requests.length, 1);
});

test('pageInfo is read-only numeric metadata; page 0 normalizes only after rows have loaded', async () => {
  const f = fixture(), tab = f.addTab(), c = f.client();
  tab.pageInput.value = '0';
  const info = await c.send('pageInfo');
  assert.deepEqual(info.value, { page: 1, pages: 1, total: 2, nextEnabled: false, filter: true });
  assert.equal(tab.pageInput.value, '0');
  assert.equal(tab.nextButton.clicks, 0);
  assert.equal((await c.begin()).ok, true);
  assert.doesNotMatch(JSON.stringify(info), /虚构学生|fiction-A|fiction-B/);
  showRows(tab, []);
  assert.match((await c.send('pageInfo')).reason, /PAGER_NOT_LOADED/);
});

test('must start on page 1; page changes at open, confirm, post grant or returned hard-stop without navigation', async t => {
  for (const stage of ['begin', 'open', 'confirm', 'grant', 'returned']) await t.test(stage, async () => {
    const f = fixture(), tab = f.addTab(1, { ids: ['fiction-A', 'fiction-B', 'fiction-C'], pageSize: 2 }), c = f.client();
    if (stage === 'begin') {
      tab.pageInput.value = '2';
      assert.equal((await c.begin()).ok, false);
    } else {
      await c.begin();
      if (stage === 'open') { tab.pageInput.value = '2'; assert.equal((await c.send('open')).ok, false); }
      else {
        await c.setup();
        if (stage === 'confirm') { tab.pageInput.value = '2'; assert.equal((await c.send('confirm')).ok, false); }
        if (stage === 'grant') {
          const bridge = tab.win.postMessage;
          tab.win.postMessage = data => { if (data.kind === 'authorize') tab.pageInput.value = '2'; return bridge(data); };
          await c.send('confirm'); await drain();
          assert.equal(f.storage[STATE_KEY].attempts['fiction-A'].outcome, 'unknown');
        }
        if (stage === 'returned') { await c.send('confirm'); await drain(); tab.pageInput.value = '2'; assert.equal((await c.send('returned')).ok, false); }
      }
    }
    assert.equal(tab.nextButton.clicks, 0);
    assert.equal(f.requests.length, stage === 'returned' ? 1 : 0);
  });
});

test('empty queue with multiple pages is anomalous, never clicks next or declares completion', async () => {
  const f = fixture(), tab = f.addTab(1, { ids: ['fiction-A'], pageSize: 1 }), c = f.client();
  await c.begin(); await c.setup(); await c.send('confirm'); await drain();
  assert.equal((await c.send('returned')).completed, 1);
  tab.pagesNode.textContent = '3';
  tab.pagingInfo.textContent = '0 - 0　共 9 条';
  tab.nextButton.attrs.class = 'ui-pg-button';
  const reply = await c.send('nextWork');
  assert.equal(reply.ok, false);
  assert.match(reply.reason, /EMPTY_LIST_WITH_MULTIPLE_PAGES/);
  assert.equal(tab.nextButton.clicks, 0);
  assert.equal(f.requests.length, 1);
});

test('refilled IDs are frozen immediately and prior unknown attempts never enter the work queue', async t => {
  await t.test('newly admitted refill mutation is detected', async () => {
    const f = fixture(), tab = f.addTab(1, { ids: ['fiction-A', 'fiction-B', 'fiction-C'], pageSize: 2 }), c = f.client();
    await c.begin(); await c.setup(); await c.send('confirm'); await drain();
    assert.equal((await c.send('returned')).completed, 1);
    tab.rows[1].map.td[0].textContent = '已补位但被篡改的合成姓名';
    assert.equal((await c.send('nextWork')).ok, false);
    assert.equal((await c.send('open')).ok, false);
    assert.equal(f.requests.length, 1);
  });
  await t.test('prior unknown attempt appears in refill', async () => {
    const f = fixture(), tab = f.addTab(1, { ids: ['fiction-A', 'fiction-B', 'fiction-C'], pageSize: 2 }), c = f.client();
    f.storage[STATE_KEY] = { lastAttemptAt: 0, attempts: { 'fiction-C': { outcome: 'unknown', at: 0, reason: 'SUBMISSION_TIMEOUT' } }, lock: null };
    await c.begin(); await c.setup(); await c.send('confirm'); await drain();
    assert.equal((await c.send('returned')).ok, false);
    assert.equal(f.requests.length, 1);
    assert.equal(tab.nextButton.clicks, 0);
  });
});

test('content stops only when fixed-first-page queue is empty and keeps initial-total progress denominator', async () => {
  const f = contentFixture(); await drain();
  f.nodes.get('approval-progress').value = 0;
  await f.nodes.get('approval-scan').click();
  await f.nodes.get('approval-start').click();
  assert.equal(f.nodes.get('approval-root').dataset.state, 'complete');
  assert.equal(f.nodes.get('approval-progress-text').textContent, '2 / 2');
  assert.equal(f.nodes.get('approval-progress').max, 2);
  assert.equal(f.calls.filter(op => op === 'open').length, 2);
  assert.equal(f.calls.filter(op => op === 'nextWork').length, 3);
  assert.match(f.nodes.get('approval-status').textContent, /列表已清空/);
  assert.equal(f.consoleCalls.length, 0);
});

test('content polls through short list-refresh delay and does not open next record early', async () => {
  const f = contentFixture({ returnDelayPolls: 6 }); await drain();
  await f.nodes.get('approval-scan').click();
  await f.nodes.get('approval-start').click();
  assert.equal(f.nodes.get('approval-root').dataset.state, 'complete');
  assert.equal(f.calls.filter(op => op === 'returned').length, 8);
  const secondOpen = f.calls.lastIndexOf('open');
  assert.equal(f.calls.slice(0, secondOpen).filter(op => op === 'returned').length, 7);
  assert.equal(f.nodes.get('approval-progress-text').textContent, '2 / 2');
});

test('persistent current row reaches content 20s timeout: stops, no next item, no repeated approval', async () => {
  const f = contentFixture({ neverRefresh: true }); await drain();
  await f.nodes.get('approval-scan').click();
  await f.nodes.get('approval-start').click();
  assert.equal(f.nodes.get('approval-root').dataset.state, 'uncertain');
  assert.match(f.nodes.get('approval-status').textContent, /TIMEOUT_RESULT_UNKNOWN/);
  assert.equal(f.calls.filter(op => op === 'open').length, 1);
  assert.equal(f.calls.filter(op => op === 'confirm').length, 1);
  assert.equal(f.calls.filter(op => op === 'returned').length, 80);
  assert.equal(f.calls.at(-1), 'end');
  assert.equal(f.nodes.get('approval-start').disabled, true);
  assert.equal(f.consoleCalls.length, 0);
});

test('aborted list-return wait preserves server success separately from unknown return evidence', async () => {
  const f = fixture(), tab = f.addTab(), c = f.client();
  const oldRows = [...tab.grid.map['tr.jqgrow']];
  await c.begin(); await c.setup(); await c.send('confirm'); await drain();
  showRows(tab, oldRows);
  assert.equal((await c.send('returned')).waiting, true);
  assert.equal(f.storage[STATE_KEY].attempts['fiction-A'].outcome, 'success');
  assert.equal(f.storage[STATE_KEY].attempts['fiction-A'].returnState, 'pending');
  await c.send('end');
  assert.equal(f.storage[STATE_KEY].attempts['fiction-A'].outcome, 'success');
  assert.equal(f.storage[STATE_KEY].attempts['fiction-A'].returnState, 'unknown');
  assert.equal((await c.begin()).ok, false);
  assert.equal(f.requests.length, 1);
});

test('many refill rounds keep first page, reduce 4 pages to zero and process each ID once', async () => {
  const f = fixture(), ids = Array.from({ length: 11 }, (_, i) => `fiction-round-${i}`);
  const tab = f.addTab(1, { ids, pageSize: 3 }), c = f.client();
  const started = await c.begin(); assert.equal(started.total, 11); assert.equal(started.pages, 4);
  const pages = [];
  for (let i = 0; i < ids.length; i++) {
    assert.equal((await c.send('nextWork')).ready, true);
    if (i) await f.advance(4500);
    await c.setup(); await c.send('confirm'); await drain();
    const result = await c.send('returned');
    assert.equal(result.completed, i + 1);
    pages.push(result.pages);
    assert.equal(f.storage[STATE_KEY].lock.initialTotal, 11);
    assert.equal(f.storage[STATE_KEY].attempts[ids[i]].returnState, 'confirmed');
  }
  assert.equal((await c.send('nextWork')).complete, true);
  assert.ok(pages.includes(3) && pages.includes(2) && pages.includes(1) && pages.includes(0));
  assert.deepEqual(f.requests.map(request => request.id), ids);
  assert.equal(tab.nextButton.clicks, 0);
  assert.equal(tab.pageInput.value, '1');
});

test('while current row lags, changed/missing other rows or attempted refill still stop immediately', async t => {
  for (const variant of ['changed', 'missing', 'attempted']) await t.test(variant, async () => {
    const f = fixture(), tab = f.addTab(1, { ids: ['fiction-A', 'fiction-B', 'fiction-C'] }), c = f.client();
    const old = [...tab.grid.map['tr.jqgrow']];
    if (variant === 'attempted') f.storage[STATE_KEY] = { lastAttemptAt: 0, attempts: { 'fiction-OLD': { outcome: 'unknown', at: 0, reason: 'SUBMISSION_TIMEOUT' } }, lock: null };
    await c.begin(); await c.setup(); await c.send('confirm'); await drain();
    if (variant === 'changed') old[1].map.td[0].textContent = '等待刷新时被修改的合成姓名';
    if (variant === 'missing') old.pop();
    if (variant === 'attempted') old.push(f.addTab(2, { ids: ['fiction-OLD'] }).rows[0]);
    showRows(tab, old);
    assert.equal((await c.send('returned')).ok, false);
    assert.equal(f.storage[STATE_KEY].lock.completed, 0);
    assert.equal(f.requests.length, 1);
  });
});

test('delayed layui callback is still intercepted/authorized and restores hook only on result', async () => {
  const f = fixture(), tab = f.addTab(), c = f.client();
  await c.begin(); await c.setup();
  const detail = tab.detail, originalPost = detail.win.$.post;
  detail.win.context.__deferredConfirm = detail.confirm.onClick;
  detail.confirm.onClick = () => vm.runInContext('setTimeout(() => __deferredConfirm(), 0)', detail.win.context);
  await c.send('confirm');
  assert.notEqual(detail.win.$.post, originalPost);
  assert.equal(f.requests.length, 0);
  await f.advance(0);
  assert.equal(f.requests.length, 1);
  assert.equal((await c.send('state')).attempt.outcome, 'success');
  assert.equal(detail.win.$.post, originalPost);
  assert.equal(detail.listeners.length, 0);
});

test('delayed target retains hook while awaiting result and blocks a second InfoSubmit', async () => {
  const f = fixture(), tab = f.addTab(), c = f.client(); f.options.loseResult = true;
  await c.begin(); await c.setup();
  const detail = tab.detail, originalPost = detail.win.$.post;
  detail.win.context.__deferredConfirm = detail.confirm.onClick;
  detail.confirm.onClick = () => vm.runInContext('setTimeout(() => __deferredConfirm(), 0)', detail.win.context);
  await c.send('confirm');
  await f.advance(0);
  assert.equal(f.requests.length, 1);
  assert.notEqual(detail.win.$.post, originalPost);
  detail.win.$.post('/studentwork/EveryspeakCheck/InfoSubmit', { aresult: 1, checkText: '通过', applyID: 'fiction-A' }, () => { throw new Error('DUPLICATE_MUST_NOT_RUN'); });
  await drain();
  assert.equal(f.requests.length, 1);
  assert.equal((await c.send('state')).attempt.reason, 'DUPLICATE_POST_BLOCKED');
  assert.equal((await c.send('state')).attempt.outcome, 'unknown');
  assert.equal(detail.win.$.post, originalPost);
  f.requests[0].args[2]({ isok: true }); await drain();
  assert.equal(tab.callbacks, 1);
  assert.equal((await c.send('state')).attempt.outcome, 'unknown');
});

test('storage and MAIN bridge key reordering remain semantically equal through actual prepare/confirm/result', async () => {
  const f = fixture(), tab = f.addTab(), c = f.client(); f.options.reorderKeys = true;
  assert.equal((await c.begin()).ok, true);
  await c.setup();
  assert.equal(tab.detail.checkbox.checked, true);
  assert.equal((await c.send('confirm')).ok, true);
  await drain();
  assert.equal((await c.send('state')).attempt.outcome, 'success');
  assert.equal((await c.send('returned')).completed, 1);
  assert.equal(f.requests.length, 1);
  await c.send('end');
  assert.equal(f.storage[STATE_KEY].lock, null);
});

test('scan busy is not ownership; only exact starting/running runId owns a lock', async () => {
  const f = contentFixture({ scanDeferred: true, beginDeferred: true, requestStop: true }); await drain();
  const scanning = f.nodes.get('approval-scan').click(); await drain();
  assert.equal(f.alive('old-orphan-run').running, false);
  assert.equal(f.alive(undefined).running, false);
  f.releaseScan(); await scanning;
  const starting = f.nodes.get('approval-start').click(); await drain();
  const requestedRunId = f.messages.find(message => message.op === 'begin').requestedRunId;
  assert.equal(f.alive(requestedRunId).running, true);
  assert.equal(f.alive('different-active-run').running, false);
  f.releaseBegin(); await starting;
  assert.equal(f.alive(requestedRunId).running, false);
});

test('lost begin response releases only the client-known start token; later scan can explicitly restart', async () => {
  const f = contentFixture({ beginResponseFailure: true }); await drain();
  await f.nodes.get('approval-scan').click();
  await f.nodes.get('approval-start').click();
  const begin = f.messages.find(message => message.op === 'begin');
  const end = f.messages.find(message => message.op === 'end');
  assert.equal(end.runId, begin.requestedRunId);
  assert.equal(f.calls.includes('open'), false);
  assert.equal(f.nodes.get('approval-root').dataset.state, 'stopped');
  assert.equal(f.alive(begin.requestedRunId).running, false);
  await f.nodes.get('approval-scan').click();
  assert.equal(f.nodes.get('approval-start').disabled, false);
});

test('durable orphan after begin readback failure is reclaimed on recheck without changing attempts/throttle or writing', async () => {
  const f = fixture(); f.addTab(); const c = f.client();
  const prior = { 'fiction-OLD': { outcome: 'unknown', at: 5000, reason: 'SUBMISSION_TIMEOUT' } };
  f.storage[STATE_KEY] = { lastAttemptAt: 99000, attempts: clone(prior), lock: null };
  const scan = await c.send('scan');
  f.options.failReadbackOnce = true;
  const reply = await c.send('begin', { snapshot: scan.value, requestedRunId: 'known-lost-start-token' });
  assert.equal(reply.ok, false);
  assert.match(reply.reason, /STORAGE_NOT_DURABLE/);
  assert.equal(f.storage[STATE_KEY].lock.runId, 'known-lost-start-token');
  f.alive.set(1, message => ({ clientId: c.clientId, running: false }));
  assert.equal((await c.send('filter')).ok, true);
  assert.equal((await c.send('scan')).ok, true);
  assert.equal(f.storage[STATE_KEY].lock, null);
  assert.deepEqual(f.storage[STATE_KEY].attempts, prior);
  assert.equal(f.storage[STATE_KEY].lastAttemptAt, 99000);
  assert.equal(f.requests.length, 0);
});

test('a different tab cannot reclaim a legitimately starting lock before its begin response is consumed', async () => {
  const f = fixture(); f.addTab(1); f.addTab(2);
  const a = f.client(1), b = f.client(2), nonce = 'legitimate-starting-token';
  const scan = await a.send('scan');
  f.alive.set(1, message => ({ clientId: a.clientId, running: message.runId === nonce }));
  const pendingReply = await a.send('begin', { snapshot: scan.value, requestedRunId: nonce });
  assert.equal(pendingReply.ok, true);
  assert.equal((await b.send('filter')).reason, 'BATCH_LOCKED');
  assert.equal((await b.begin()).ok, false);
  assert.equal(f.storage[STATE_KEY].lock.runId, nonce);
  assert.equal(f.requests.length, 0);
  a.runId = nonce;
  assert.equal((await a.send('end')).ok, true);
});

test('orphan reclaim before grant does not invent an attempt or reset a nonzero dispatch timestamp', async () => {
  const f = fixture(); f.addTab(); const a = f.client();
  await a.begin(); await a.send('open');
  const timestamp = 99001;
  f.storage[STATE_KEY].lastAttemptAt = timestamp;
  f.alive.delete(1);
  const reloaded = f.client(1, 'new-content', 'new-doc');
  const scan = await reloaded.send('scan');
  assert.equal(scan.ok, true);
  assert.equal(scan.blocked, false);
  assert.equal(Object.hasOwn(f.storage[STATE_KEY].attempts, 'fiction-A'), false);
  assert.equal(f.storage[STATE_KEY].lastAttemptAt, timestamp);
  // Opening created a detail: it must still be manually closed before restart.
  assert.equal((await reloaded.begin()).reason, 'DETAIL_ALREADY_OPEN');
  f.tabs.get(1).detail = null;
  assert.equal((await reloaded.begin()).ok, true);
  assert.equal(f.requests.length, 0);
});

test('receipt wait tolerates slow real WebCrypto: dispatched unknown is not a terminal server result', async () => {
  const f = fixture(), tab = f.addTab(), c = f.client();
  await c.begin(); await c.setup();
  f.options.hashDelayMs = 25;
  const fakeClockBefore = f.now();
  assert.equal((await c.send('confirm')).ok, true);
  const pending = await boundedFixtureWait(() => {
    const evidence = receiptDiagnostics(f);
    return evidence.phase === 'dispatched' && evidence.reason === 'AWAITING_EXPLICIT_SERVER_RESULT' ? evidence : null;
  }, () => receiptDiagnostics(f));
  assert.equal(pending.outcome, 'unknown');
  assert.equal(pending.phase, 'dispatched');
  assert.equal(pending.requests, 0); // final pre-dispatch hash is deliberately still pending
  const receipt = await waitForReceipt(f);
  assert.equal(receipt.current.phase, 'result');
  assert.equal(receipt.attempt.outcome, 'success', JSON.stringify(receiptDiagnostics(f)));
  assert.equal(f.requests.length, 1);
  assert.equal(f.now(), fakeClockBefore); // no hidden fake time advance or timeout
  await boundedFixtureWait(() => tab.detail === null, () => receiptDiagnostics(f));
  assert.equal((await c.send('returned')).completed, 1);
});

test('recovery gate: explicit complete rescan clears only batch uncertainty when previous success is no longer pending', async () => {
  const f = contentFixture({ neverRefresh: true }); await f.mounted();
  await f.nodes.get('approval-scan').click();
  await f.nodes.get('approval-start').click();
  assert.equal(f.nodes.get('approval-root').dataset.state, 'uncertain');
  assert.match(f.nodes.get('approval-status').textContent, /TIMEOUT_RESULT_UNKNOWN/);
  f.review.latestAttempt = { id: '64710', outcome: 'success', returnState: 'unknown', reason: 'SERVER_CALLBACK', at: 100000 };
  f.review.blockedCount = 0;
  const writesBefore = f.calls.filter(op => op === 'confirm').length;
  const beginsBefore = f.calls.filter(op => op === 'begin').length;
  await f.nodes.get('approval-scan').click();
  assert.equal(f.nodes.get('approval-root').dataset.state, 'idle');
  assert.equal(f.nodes.get('approval-start').disabled, false);
  assert.doesNotMatch(f.nodes.get('approval-status').textContent, /原始停止码：/);
  assert.ok(f.nodes.get('approval-log').children.some(item => /原始停止码：TIMEOUT_RESULT_UNKNOWN/.test(item.textContent)));
  assert.ok(f.nodes.get('approval-log').children.some(item => /服务器已返回成功，但返回列表未核实/.test(item.textContent)));
  assert.equal(f.calls.filter(op => op === 'confirm').length, writesBefore);
  assert.equal(f.calls.filter(op => op === 'begin').length, beginsBefore);
  assert.equal(f.consoleCalls.length, 0);
});

test('recovery gate: unknown current still pending blocks rescan and preserves safe original cause', async () => {
  const f = contentFixture({ outcome: 'unknown' }); await f.mounted();
  await f.nodes.get('approval-scan').click(); await f.nodes.get('approval-start').click();
  f.review.blockedCount = 1;
  f.review.latestAttempt = { id: '64710', outcome: 'unknown', returnState: null, reason: 'SUBMISSION_TIMEOUT', at: 100000 };
  const begins = f.calls.filter(op => op === 'begin').length;
  await f.nodes.get('approval-scan').click();
  assert.equal(f.nodes.get('approval-start').disabled, true);
  assert.equal(f.nodes.get('approval-root').dataset.state, 'uncertain');
  const status = f.nodes.get('approval-status').textContent;
  assert.match(status, /1 条已尝试申请/);
  assert.match(status, /原始停止码：SERVER_UNKNOWN_MANUAL_REVIEW_REQUIRED/);
  assert.match(status, /回执原因SUBMISSION_TIMEOUT/);
  assert.match(status, /不是原始停止码/);
  assert.equal(f.calls.filter(op => op === 'begin').length, begins);
});

test('recovery gate: a vanished unknown stays a review warning but fresh unattempted queue can be explicitly started', async () => {
  const f = contentFixture(); await f.mounted();
  f.review.latestAttempt = { id: '64710', outcome: 'unknown', returnState: null, reason: 'SUBMISSION_TIMEOUT', at: 100000 };
  f.review.blockedCount = 0;
  await f.nodes.get('approval-scan').click();
  assert.equal(f.nodes.get('approval-root').dataset.state, 'idle');
  assert.equal(f.nodes.get('approval-start').disabled, false);
  const status = f.nodes.get('approval-status').textContent;
  assert.equal(status, '');
  assert.doesNotMatch(status, /申请结果不明|SUBMISSION_TIMEOUT/);
  assert.ok(f.nodes.get('approval-log').children.some(item => /历史记录（不阻止当前队列启动）/.test(item.textContent) && /SUBMISSION_TIMEOUT/.test(item.textContent)));
  assert.doesNotMatch(status, /原始停止码：/);
  assert.equal(f.calls.includes('begin'), false);
  assert.equal(f.calls.includes('confirm'), false);
});

test('recovery gate: detail, live lock or incomplete rescan never unlocks; no arbitrary error text is rendered', async t => {
  for (const mode of ['detail', 'live-lock', 'scan-failure', 'pageinfo-failure', 'unsafe-error']) await t.test(mode, async () => {
    const f = contentFixture({ neverRefresh: true }); await f.mounted();
    await f.nodes.get('approval-scan').click(); await f.nodes.get('approval-start').click();
    if (mode === 'detail') f.review.hasDetail = true;
    else {
      f.review.failReadOp = mode === 'pageinfo-failure' ? 'pageInfo' : mode === 'live-lock' ? 'filter' : 'scan';
      f.review.failReadReason = mode === 'live-lock' ? 'BATCH_LOCKED' : mode === 'unsafe-error' ? '学校姓名电话19900009999正文' : 'FRAME_LOST';
    }
    const begins = f.calls.filter(op => op === 'begin').length;
    await f.nodes.get('approval-scan').click();
    assert.equal(f.nodes.get('approval-start').disabled, true);
    assert.equal(f.nodes.get('approval-root').dataset.state, 'uncertain');
    assert.match(f.nodes.get('approval-status').textContent, /TIMEOUT_RESULT_UNKNOWN/);
    if (mode === 'detail') assert.match(f.nodes.get('approval-status').textContent, /仍有审批详情/);
    if (mode === 'live-lock') assert.match(f.nodes.get('approval-status').textContent, /BATCH_LOCKED/);
    assert.doesNotMatch(f.nodes.get('approval-status').textContent, /学校姓名电话19900009999正文/);
    assert.equal(f.calls.filter(op => op === 'begin').length, begins);
    assert.equal(f.calls.filter(op => op === 'confirm').length, 1);
  });
});

test('recovery gate: read-only review returns latest safe receipt and detail/count without changing attempts or throttle', async () => {
  const f = fixture(), tab = f.addTab(), c = f.client();
  const attempts = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`past-${i}`, { outcome: 'success', returnState: i === 9 ? 'unknown' : 'confirmed', reason: 'SERVER_CALLBACK', at: 50000 + i }]));
  const original = { lastAttemptAt: 99999, attempts: clone(attempts), lock: null };
  f.storage[STATE_KEY] = clone(original);
  const scan = await c.send('scan'); const pager = await c.send('pageInfo');
  assert.equal(scan.blockedCount, 0); assert.equal(scan.hasDetail, false);
  assert.deepEqual(clone(scan.latestAttempt), { id: 'past-9', outcome: 'success', returnState: 'unknown', reason: 'SERVER_CALLBACK', at: 50009 });
  assert.deepEqual(pager.latestAttempt, scan.latestAttempt);
  assert.equal(f.storageWrites.length, 0);
  assert.deepEqual(f.storage[STATE_KEY], original);
  assert.equal(f.requests.length, 0);
  assert.equal((await c.begin()).ok, true);
  assert.equal(f.storage[STATE_KEY].lastAttemptAt, original.lastAttemptAt);
  assert.deepEqual(f.storage[STATE_KEY].attempts, attempts);
  assert.equal(f.requests.length, 0);
  assert.deepEqual(f.storage[STATE_KEY].lock.snapshot.rows.map(row => row.id), ['fiction-A', 'fiction-B']);
  await c.send('end');
  f.addDetail(1, 'fiction-A');
  assert.equal((await c.send('scan')).hasDetail, true);
  assert.equal((await c.begin()).ok, false);
  assert.equal(f.requests.length, 0);
  assert.equal(tab.detail.id, 'fiction-A');
});

test('recovery gate: pending unknown/failed/success IDs are never skipped or retried and two windows stay mutually exclusive', async t => {
  for (const outcome of ['unknown', 'failed', 'success']) await t.test(outcome, async () => {
    const f = fixture(); f.addTab(1); f.addTab(2); const a = f.client(1), b = f.client(2);
    const record = { outcome, reason: outcome === 'unknown' ? 'SUBMISSION_TIMEOUT' : 'SERVER_CALLBACK', at: 80000 };
    f.storage[STATE_KEY] = { lastAttemptAt: 99000, attempts: { 'fiction-A': clone(record) }, lock: null };
    const scan = await a.send('scan');
    assert.equal(scan.blockedCount, 1);
    assert.equal(scan.latestAttempt.outcome, outcome);
    assert.equal((await a.begin()).ok, false);
    assert.deepEqual(f.storage[STATE_KEY].attempts['fiction-A'], record);
    assert.equal(f.storage[STATE_KEY].lastAttemptAt, 99000);
    // An independent fresh queue may hold the lock, but never authorizes the old ID.
    f.tabs.get(2).rows[0].id = 'fresh-C';
    f.tabs.get(2).rows[0].map['a, button, input[type="button"]'][0].attrs.onclick = "info('fresh-C')";
    assert.equal((await b.begin()).ok, true);
    assert.equal((await a.send('filter')).reason, 'BATCH_LOCKED');
    assert.equal((await a.send('scan')).reason, 'BATCH_LOCKED');
    assert.equal(f.requests.length, 0);
    assert.equal(f.storage[STATE_KEY].lastAttemptAt, 99000);
    assert.deepEqual(f.storage[STATE_KEY].attempts['fiction-A'], record);
  });
});

function lastFrameRace({ outcome = true, loseResult = false, loseIndex = false, changedFilter = false, changedDocument = false, reordered = false, ids = ['63091'], pageSize = ids.length, completedBefore = 0, pendingSuccess = false, responseOp = 'confirm' } = {}) {
  const f = fixture(), tab = f.addTab(1, { ids, pageSize }), c = f.client();
  f.options.postResult = outcome;
  f.options.loseResult = loseResult || pendingSuccess;
  if (completedBefore) tab.pagingInfo.textContent = `1 - 1　共 ${completedBefore + 1} 条`;
  let ui, lastPhase, lostResponse = false, receiptReads = 0, pendingReleased = false;
  const backend = async message => {
    if (message.op === 'begin') {
      const reply = await c.send('begin', { snapshot: message.snapshot, requestedRunId: message.requestedRunId });
      if (reply.ok) {
        c.runId = reply.runId;
        f.alive.set(1, ping => ui.alive(ping.runId));
        if (completedBefore) {
          const state = f.storage[STATE_KEY];
          const historical = Array.from({ length: completedBefore }, (_, i) => ({ id: `already-${i}`, pending: true, signature: 'a'.repeat(64) }));
          state.lock.completed = completedBefore; state.lock.segmentDone = completedBefore;
          state.lock.snapshot.rows.unshift(...historical);
          state.lock.admittedIds.unshift(...historical.map(row => row.id));
          for (const row of historical) state.attempts[row.id] = { outcome: 'success', returnState: 'confirmed', reason: 'SERVER_CALLBACK', at: 90000, token: `prior-${row.id}` };
        }
      }
      return reply;
    }
    if (message.op === 'prepare') {
      const reply = await c.send('prepare');
      tab.win.postMessage = async data => {
        const response = await c.send('bridge', { token: data.token, kind: data.kind, outcome: data.outcome, reason: data.reason });
        tab.detail?.win.postMessage({ channel: 'everyspeak-approval:reply', token: data.token, requestId: data.requestId, ...response });
      };
      return reply;
    }
    if (message.op === 'receipt') {
      receiptReads++;
      const value = await c.send('receipt');
      if (pendingSuccess && receiptReads === 1 && !pendingReleased) {
        pendingReleased = true;
        assert.equal(value.current.phase, 'dispatched');
        assert.equal(value.attempt.outcome, 'unknown');
        queueMicrotask(() => f.requests[0].args[2]({ isok: true }));
      }
      return value;
    }
    if (message.op === 'confirm' && !lostResponse) {
      const reply = await c.send('confirm');
      assert.equal(reply.ok, true);
      if (!loseResult && !pendingSuccess) {
        await waitForReceipt(f);
        await boundedFixtureWait(() => tab.callbacks === 1 && tab.detail === null, () => receiptDiagnostics(f));
      } else {
        await boundedFixtureWait(() => f.requests.length === 1, () => receiptDiagnostics(f));
        if (!pendingSuccess) tab.detail = null;
      }
      lastPhase = clone(f.storage[STATE_KEY]);
      if (loseIndex) f.tabs.delete(1);
      if (changedFilter) tab.select.value = '0';
      if (changedDocument) tab.doc.documentElement.isConnected = false;
      if (reordered) tab.grid.map['tr.jqgrow'].reverse();
      // Simulated late IPC/execution-response loss AFTER the actual MAIN hook
      // and school's callback have run. Never infer this event from an empty grid.
      lostResponse = true;
      return responseOp === 'confirm' ? { ok: false, reason: 'FRAME_LOST' } : reply;
    }
    if (message.op === 'state' && lostResponse && responseOp === 'state') {
      responseOp = 'done';
      return { ok: false, reason: 'FRAME_LOST' };
    }
    if (message.op === 'state') {
      const value = await c.send('state');
      // Model the caller's genuine inter-record wall-clock wait explicitly;
      // never advance to a receipt/bridge timeout or repeat any write.
      if (value.ok && value.waitMs > 0) { await f.advance(value.waitMs); return c.send('state'); }
      return value;
    }
    return c.send(message.op, message.op === 'end' ? { runId: message.runId } : {});
  };
  ui = contentFixture({ backend });
  return { f, tab, ui, evidence: () => lastPhase, receiptReads: () => receiptReads };
}

test('last-frame race: persisted server success plus strict empty Index completes despite lost confirm response', async () => {
  const race = lastFrameRace({ completedBefore: 9 }); await race.ui.mounted();
  await race.ui.nodes.get('approval-scan').click();
  await race.ui.nodes.get('approval-start').click();
  assert.equal(race.evidence().attempts['63091'].outcome, 'success');
  assert.equal(race.tab.callbacks, 1);
  assert.equal(race.tab.detail, null);
  assert.equal(race.tab.grid.map['tr.jqgrow'].length, 0);
  assert.equal(race.f.requests.length, 1);
  assert.equal(race.ui.nodes.get('approval-root').dataset.state, 'complete');
  assert.equal(race.ui.nodes.get('approval-progress-text').textContent, '10 / 10');
  assert.equal(race.f.storage[STATE_KEY].attempts['63091'].returnState, 'confirmed');
});

test('last-frame race: a nonfinal success with valid refill continues only unattempted IDs', async () => {
  const race = lastFrameRace({ ids: ['63091', '63092', '63093'], pageSize: 2 }); await race.ui.mounted();
  await race.ui.nodes.get('approval-scan').click(); await race.ui.nodes.get('approval-start').click();
  assert.equal(race.ui.nodes.get('approval-root').dataset.state, 'complete');
  assert.equal(race.ui.nodes.get('approval-progress-text').textContent, '3 / 3');
  assert.deepEqual(race.f.requests.map(request => request.id), ['63091', '63092', '63093']);
  assert.equal(race.f.storage[STATE_KEY].attempts['63091'].returnState, 'confirmed');
  assert.equal(race.tab.nextButton.clicks, 0);
});

test('last-frame race: missing or explicitly failed receipts never become completion and never resubmit', async t => {
  for (const variant of ['pending-no-callback', 'explicit-false', 'unknown-callback']) await t.test(variant, async () => {
    const race = lastFrameRace({ loseResult: variant === 'pending-no-callback', outcome: variant === 'explicit-false' ? false : 'not-a-boolean' });
    await race.ui.mounted(); await race.ui.nodes.get('approval-scan').click(); await race.ui.nodes.get('approval-start').click();
    assert.equal(race.ui.nodes.get('approval-root').dataset.state, 'uncertain');
    assert.equal(race.f.requests.length, 1);
    assert.equal(race.ui.calls.filter(op => op === 'confirm').length, 1);
    assert.equal(race.ui.calls.includes('returned'), false);
    assert.equal(race.f.storage[STATE_KEY].attempts['63091'].outcome, variant === 'explicit-false' ? 'failed' : 'unknown');
    assert.notEqual(race.f.storage[STATE_KEY].attempts['63091'].returnState, 'confirmed');
  });
});

test('last-frame race: even persistent success cannot bypass lost Index/document/filter or changed remaining order', async t => {
  for (const variant of ['index', 'document', 'filter', 'order']) await t.test(variant, async () => {
    const race = lastFrameRace({ loseIndex: variant === 'index', changedDocument: variant === 'document', changedFilter: variant === 'filter', reordered: variant === 'order', ids: variant === 'order' ? ['63091', '63092', '63093'] : ['63091'] });
    await race.ui.mounted(); await race.ui.nodes.get('approval-scan').click(); await race.ui.nodes.get('approval-start').click();
    assert.equal(race.evidence().attempts['63091'].outcome, 'success');
    assert.equal(race.ui.nodes.get('approval-root').dataset.state, 'uncertain');
    assert.equal(race.f.storage[STATE_KEY].attempts['63091'].outcome, 'success');
    assert.equal(race.f.storage[STATE_KEY].attempts['63091'].returnState, 'unknown');
    assert.equal(race.f.requests.length, 1);
    assert.equal(race.ui.calls.filter(op => op === 'confirm').length, 1);
  });
});

test('last-frame race: pending first then late server success is awaited read-only without another confirm', async () => {
  const race = lastFrameRace({ pendingSuccess: true }); await race.ui.mounted();
  await race.ui.nodes.get('approval-scan').click(); await race.ui.nodes.get('approval-start').click();
  assert.equal(race.evidence().attempts['63091'].outcome, 'unknown');
  assert.equal(race.evidence().lock.current.phase, 'dispatched');
  assert.ok(race.receiptReads() >= 2);
  assert.equal(race.ui.nodes.get('approval-root').dataset.state, 'complete');
  assert.equal(race.f.storage[STATE_KEY].attempts['63091'].outcome, 'success');
  assert.equal(race.f.storage[STATE_KEY].attempts['63091'].returnState, 'confirmed');
  assert.equal(race.f.requests.length, 1);
  assert.equal(race.ui.calls.filter(op => op === 'confirm').length, 1);
});

test('last-frame race: state-poll frame loss after persisted success still requires strict return verification', async () => {
  const race = lastFrameRace({ responseOp: 'state' }); await race.ui.mounted();
  await race.ui.nodes.get('approval-scan').click(); await race.ui.nodes.get('approval-start').click();
  assert.equal(race.ui.nodes.get('approval-root').dataset.state, 'complete');
  assert.equal(race.f.requests.length, 1);
  assert.equal(race.f.storage[STATE_KEY].attempts['63091'].returnState, 'confirmed');
});

function emptyScanFixture({ rawPage = '1', pages = '0', total = 0, detail = false, filter = true, failure = null, priorOutcome = null } = {}) {
  const f = fixture(), tab = f.addTab(1, { ids: [], pageSize: 3 }), c = f.client();
  tab.pageInput.value = rawPage;
  tab.pagesNode.textContent = pages;
  tab.pagingInfo.textContent = `0 - 0　共 ${total} 条`;
  if (!filter) { tab.select.value = '0'; tab.span.textContent = '全部'; }
  if (detail) f.addDetail(1, '64710');
  if (priorOutcome) f.storage[STATE_KEY] = {
    lastAttemptAt: 99000,
    attempts: { '64710': { outcome: priorOutcome, returnState: 'unknown', reason: priorOutcome === 'unknown' ? 'SUBMISSION_TIMEOUT' : 'SERVER_CALLBACK', at: 98000 } }, lock: null
  };
  const originalState = clone(f.storage);
  const ui = contentFixture({ backend: message => {
    if (failure) return { ok: false, reason: failure };
    // Wrong-filter fixture deliberately models the school refusing the requested
    // filter; do not silently correct it in the test harness.
    if (!filter && message.op === 'filter') return { ok: true };
    return c.send(message.op);
  } });
  return { f, tab, ui, originalState };
}

test('empty scan: initial genuine zero pending is complete, not idle or stopped', async () => {
  const { f, ui } = emptyScanFixture(); await ui.mounted();
  await ui.nodes.get('approval-scan').click();
  assert.equal(ui.nodes.get('approval-root').dataset.state, 'complete');
  assert.match(ui.nodes.get('approval-status').textContent, /^已完成：当前没有待审核项/);
  assert.equal(ui.nodes.get('approval-count').textContent, '0');
  assert.equal(ui.nodes.get('approval-current').textContent, '—');
  assert.equal(ui.nodes.get('approval-start').disabled, true);
  assert.equal(f.requests.length, 0);
  assert.equal(ui.calls.some(op => ['begin', 'open', 'prepare', 'confirm', 'bridge'].includes(op)), false);
});

test('empty scan: jqGrid zero-page/zero-pages and first-page zero-or-one pages are legal without pager writes', async t => {
  for (const [rawPage, pages] of [['0', '0'], ['0', '1'], ['1', '0'], ['1', '1']]) await t.test(`page=${rawPage},pages=${pages}`, async () => {
    const { f, tab, ui } = emptyScanFixture({ rawPage, pages }); await ui.mounted();
    await ui.nodes.get('approval-scan').click();
    assert.equal(ui.nodes.get('approval-root').dataset.state, 'complete');
    assert.equal(ui.nodes.get('approval-start').disabled, true);
    assert.equal(tab.pageInput.value, rawPage);
    assert.equal(tab.nextButton.clicks, 0);
    assert.deepEqual(ui.calls, ['filter', 'scan', 'scan', 'pageInfo']);
    assert.equal(f.requests.length, 0);
    assert.equal(f.storageWrites.length, 0);
  });
});

test('empty scan: prior unknown/failed receipts remain unchanged and warnings never imply server success', async t => {
  for (const priorOutcome of ['unknown', 'failed']) await t.test(priorOutcome, async () => {
    const { f, ui, originalState } = emptyScanFixture({ priorOutcome }); await ui.mounted();
    await ui.nodes.get('approval-scan').click();
    assert.equal(ui.nodes.get('approval-root').dataset.state, 'complete');
    const status = ui.nodes.get('approval-status').textContent;
    assert.match(status, /^已完成：当前没有待审核项/);
    assert.match(status, /64710/);
    assert.match(status, /人工/);
    assert.match(status, priorOutcome === 'unknown' ? /结果不明/ : /明确返回失败/);
    assert.doesNotMatch(status, /服务器已返回成功/);
    assert.deepEqual(f.storage, originalState);
    assert.equal(f.storageWrites.length, 0);
    assert.equal(f.requests.length, 0);
    assert.equal(ui.calls.some(op => ['begin', 'open', 'prepare', 'confirm', 'bridge'].includes(op)), false);
    assert.equal(ui.nodes.get('approval-progress-text').textContent, '当前无待审核项');
  });
});

test('empty scan: after a stopped batch a complete zero rescan clears stale current/progress without inventing totals', async () => {
  const ui = contentFixture({ neverRefresh: true }); await ui.mounted();
  await ui.nodes.get('approval-scan').click(); await ui.nodes.get('approval-start').click();
  assert.equal(ui.nodes.get('approval-root').dataset.state, 'uncertain');
  ui.nodes.get('approval-progress').value = 9;
  ui.nodes.get('approval-progress').max = 10;
  ui.nodes.get('approval-progress-text').textContent = '9 / 10';
  ui.nodes.get('approval-current').textContent = '63091';
  ui.review.snapshot = { docKey: 'fiction-doc', contextKey: 'fiction-account', filter: true, rows: [] };
  ui.review.pager = { page: 1, pages: 0, total: 0, filter: true, nextEnabled: false };
  ui.review.blockedCount = 0;
  ui.review.latestAttempt = { id: '63091', outcome: 'unknown', reason: 'SUBMISSION_TIMEOUT', at: 100000 };
  const before = ui.calls.filter(op => ['begin', 'open', 'prepare', 'confirm', 'bridge'].includes(op));
  await ui.nodes.get('approval-scan').click();
  assert.equal(ui.nodes.get('approval-root').dataset.state, 'complete');
  assert.match(ui.nodes.get('approval-status').textContent, /^已完成：当前没有待审核项/);
  assert.match(ui.nodes.get('approval-status').textContent, /结果不明/);
  assert.match(ui.nodes.get('approval-status').textContent, /TIMEOUT_RESULT_UNKNOWN/);
  assert.equal(ui.nodes.get('approval-current').textContent, '—');
  assert.equal(ui.nodes.get('approval-count').textContent, '0');
  assert.equal(ui.nodes.get('approval-progress-text').textContent, '当前无待审核项');
  assert.equal(ui.nodes.get('approval-progress').value, 0);
  assert.equal(ui.nodes.get('approval-start').disabled, true);
  assert.deepEqual(ui.calls.filter(op => ['begin', 'open', 'prepare', 'confirm', 'bridge'].includes(op)), before);
});

test('empty scan: inconsistent pager, detail, live lock, wrong filter, busy grid and read failure never mean complete', async t => {
  const cases = [
    ['total-positive', { total: 3, pages: '1' }],
    ['multiple-pages', { total: 0, pages: '2' }],
    ['page-two', { rawPage: '2', pages: '0' }],
    ['page-zero-positive-total', { rawPage: '0', total: 3, pages: '1' }],
    ['detail-open', { detail: true }],
    ['live-lock', { failure: 'BATCH_LOCKED' }],
    ['wrong-filter', { filter: false }],
    ['grid-busy', { failure: 'GRID_BUSY' }],
    ['read-failed', { failure: 'FRAME_LOST' }]
  ];
  for (const [name, args] of cases) await t.test(name, async () => {
    const { f, ui } = emptyScanFixture(args); await ui.mounted();
    await ui.nodes.get('approval-scan').click();
    assert.notEqual(ui.nodes.get('approval-root').dataset.state, 'complete');
    assert.equal(ui.nodes.get('approval-start').disabled, true);
    assert.doesNotMatch(ui.nodes.get('approval-status').textContent, /^已完成/);
    assert.equal(f.requests.length, 0);
    assert.equal(f.storageWrites.length, 0);
    assert.equal(ui.calls.some(op => ['begin', 'open', 'prepare', 'confirm', 'bridge'].includes(op)), false);
  });
});

test('empty scan: malformed no-total paging text is rejected rather than guessed as zero', async () => {
  const { f, tab, ui } = emptyScanFixture(); await ui.mounted();
  tab.pagingInfo.textContent = '尚未加载';
  await ui.nodes.get('approval-scan').click();
  assert.notEqual(ui.nodes.get('approval-root').dataset.state, 'complete');
  assert.equal(ui.nodes.get('approval-start').disabled, true);
  assert.equal(f.requests.length, 0);
  assert.equal(f.storageWrites.length, 0);
});

test('empty scan: actual live lock on another tab still blocks an otherwise empty queue', async () => {
  const { f, ui } = emptyScanFixture(); await ui.mounted();
  f.addTab(2);
  assert.equal((await f.client(2).begin()).ok, true);
  const saved = clone(f.storage);
  await ui.nodes.get('approval-scan').click();
  assert.equal(ui.nodes.get('approval-root').dataset.state, 'uncertain');
  assert.match(ui.nodes.get('approval-status').textContent, /BATCH_LOCKED/);
  assert.equal(ui.nodes.get('approval-start').disabled, true);
  assert.deepEqual(f.storage, saved);
  assert.equal(f.requests.length, 0);
  assert.equal(ui.calls.some(op => ['begin', 'open', 'prepare', 'confirm', 'bridge'].includes(op)), false);
});

test('MAIN transport: async pager exception retains its fixed reason and operation stage despite lost exception transport', async () => {
  const { f, tab, ui } = emptyScanFixture(); f.options.dropMainException = true;
  tab.pagingInfo.textContent = '无记录';
  const result = await f.client().send('pageInfo');
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'PAGER_NOT_LOADED');
  assert.equal(result.stage, 'PAGE_INFO');
  await ui.mounted(); await ui.nodes.get('approval-scan').click();
  assert.notEqual(ui.nodes.get('approval-root').dataset.state, 'complete');
  assert.match(ui.nodes.get('approval-status').textContent, /PAGER_NOT_LOADED/);
  assert.match(ui.nodes.get('approval-status').textContent, /PAGE_INFO/);
  assert.equal(f.requests.length, 0);
  assert.equal(f.storageWrites.length, 0);
});

test('MAIN transport: stage distinguishes filter/scan/pageInfo/probe failures without any page text', async t => {
  for (const stage of ['FILTER', 'SCAN', 'PAGE_INFO', 'PROBE']) await t.test(stage, async () => {
    const { f, tab, ui } = emptyScanFixture(); f.options.dropMainException = true;
    if (stage === 'FILTER') tab.wrapper.map['.boxwrap > a.select-tit'] = [];
    if (stage === 'SCAN') tab.doc.map['#gride1'] = [];
    if (stage === 'PAGE_INFO') tab.pagingInfo.textContent = '合成姓名电话19900009999无记录';
    if (stage === 'PROBE') {
      f.addDetail(1, 'fiction-child');
      Object.defineProperty(tab.detail.win, 'parent', { get() { throw new Error('合成姓名电话19900009999'); } });
    }
    const expected = { FILTER: 'FILTER_MISSING', SCAN: 'GRID_MISSING', PAGE_INFO: 'PAGER_NOT_LOADED', PROBE: 'MAIN_OPERATION_FAILED' };
    const reply = await f.client().send(stage === 'FILTER' ? 'filter' : stage === 'PAGE_INFO' ? 'pageInfo' : 'scan');
    assert.equal(reply.ok, false);
    assert.equal(reply.reason, expected[stage]);
    assert.equal(reply.stage, stage);
    assert.equal(JSON.stringify(reply).includes('19900009999'), false);
    await ui.mounted(); await ui.nodes.get('approval-scan').click();
    assert.notEqual(ui.nodes.get('approval-root').dataset.state, 'complete');
    assert.match(ui.nodes.get('approval-status').textContent, new RegExp(stage));
    assert.equal(f.requests.length, 0);
    assert.equal(f.storageWrites.length, 0);
  });
});

test('MAIN transport: probe null is a successful non-detail result; real missing frame stays stopped', async () => {
  const { f, ui } = emptyScanFixture(); f.options.dropMainException = true;
  assert.equal((await f.client().send('scan')).hasDetail, false);
  await ui.mounted(); await ui.nodes.get('approval-scan').click();
  assert.equal(ui.nodes.get('approval-root').dataset.state, 'complete');
  f.tabs.delete(1);
  await ui.nodes.get('approval-scan').click();
  assert.equal(ui.nodes.get('approval-root').dataset.state, 'uncertain');
  assert.match(ui.nodes.get('approval-status').textContent, /FRAME_LOST.*FILTER/);
  assert.equal(f.requests.length, 0);
});

test('empty metadata: blank pager requires consistent explicit zero jqGrid counters and settled loading', async () => {
  const { f, tab, ui } = emptyScanFixture({ rawPage: '0', pages: '0', priorOutcome: 'unknown' });
  tab.pagingInfo.textContent = '';
  tab.grid.p = { records: 0, reccount: 0, lastpage: 0, page: 0, loading: false };
  await ui.mounted(); await ui.nodes.get('approval-scan').click();
  assert.equal(ui.nodes.get('approval-root').dataset.state, 'complete');
  assert.match(ui.nodes.get('approval-status').textContent, /当前没有待审核项/);
  assert.match(ui.nodes.get('approval-status').textContent, /结果不明/);
  assert.equal(f.storage[STATE_KEY].attempts['64710'].outcome, 'unknown');
  assert.equal(f.storage[STATE_KEY].lastAttemptAt, 99000);
  assert.equal(f.requests.length, 0);
  assert.equal(f.storageWrites.length, 0);
});

test('empty metadata: actual jqGrid hDiv loading flag also proves settled empty without calling new APIs', async () => {
  const { f, tab, ui } = emptyScanFixture({ rawPage: '1', pages: '0' });
  tab.pagingInfo.textContent = '无记录';
  tab.grid.p = { records: '0', reccount: 0, lastpage: 0, page: '1' };
  tab.grid.grid = { hDiv: { loading: false } };
  await ui.mounted(); await ui.nodes.get('approval-scan').click();
  assert.equal(ui.nodes.get('approval-root').dataset.state, 'complete');
  assert.equal(f.requests.length, 0);
});

test('empty metadata: missing/loading/nonzero/inconsistent metadata or DOM cannot fabricate zero', async t => {
  const mutations = [
    ['no-p', tab => { delete tab.grid.p; }],
    ['no-loading', tab => { delete tab.grid.p.loading; }],
    ['loading-true', tab => { tab.grid.p.loading = true; }],
    ['loading-conflict', tab => { tab.grid.grid = { hDiv: { loading: true } }; }],
    ['records-positive', tab => { tab.grid.p.records = 1; }],
    ['record-count-positive', tab => { tab.grid.p.reccount = 1; }],
    ['last-page-positive', tab => { tab.grid.p.lastpage = 1; }],
    ['metadata-page-two', tab => { tab.grid.p.page = 2; }],
    ['pager-pages-two', tab => { tab.pagesNode.textContent = '2'; }],
    ['enabled-next', tab => { tab.nextButton.attrs.class = 'ui-pg-button'; }],
    ['actual-nonpending-row', tab => { const row = new Node(); row.id = 'fiction-other'; row.map.td = [new Node('已通过')]; tab.grid.map['tr.jqgrow'] = [row]; }],
    ['explicit-nonzero-total', tab => { tab.pagingInfo.textContent = '0 - 0 共 2 条'; }],
    ['metadata-changes-during-snapshot', tab => {
      const original = tab.grid.querySelectorAll.bind(tab.grid); let reads = 0;
      tab.grid.querySelectorAll = selector => { if (selector === 'tr.jqgrow' && ++reads % 4 === 0) tab.grid.p.records = 1; return original(selector); };
    }]
  ];
  for (const [name, mutate] of mutations) await t.test(name, async () => {
    const { f, tab, ui } = emptyScanFixture({ rawPage: '0', pages: '0' });
    tab.pagingInfo.textContent = '';
    tab.grid.p = { records: 0, reccount: 0, lastpage: 0, page: 0, loading: false };
    mutate(tab);
    await ui.mounted(); await ui.nodes.get('approval-scan').click();
    assert.notEqual(ui.nodes.get('approval-root').dataset.state, 'complete');
    assert.equal(ui.nodes.get('approval-start').disabled, true);
    assert.equal(f.requests.length, 0);
    assert.equal(f.storageWrites.length, 0);
  });
});

test('empty metadata: localized info text is irrelevant to structural zero proof, never returned or persisted', async t => {
  for (const info of ['没有记录可显示', '无记录可显示', 'localized fictional empty label', '示']) {
    for (const metadata of [true, false]) await t.test(`metadata=${metadata}`, async () => {
      const { f, tab, ui } = emptyScanFixture({ rawPage: '0', pages: '0' });
      tab.pagingInfo.textContent = info;
      if (metadata) tab.grid.p = { records: 0, reccount: 0, lastpage: 0, page: 0, loading: false };
      const reply = await f.client().send('pageInfo');
      assert.equal(reply.ok, metadata);
      assert.equal(JSON.stringify(reply).includes(info), false);
      await ui.mounted(); await ui.nodes.get('approval-scan').click();
      assert.equal(ui.nodes.get('approval-root').dataset.state === 'complete', metadata);
      assert.equal(f.requests.length, 0);
      assert.equal(f.storageWrites.length, 0);
    });
  }
});

async function releaseFixture(phase) {
  const f = fixture(), tab = f.addTab(), c = f.client();
  assert.equal((await c.begin()).ok, true);
  assert.equal((await c.send('open')).ok, true);
  if (phase !== 'opening') assert.equal((await c.send('findDetail')).ready, true);
  if (['prepared', 'confirming'].includes(phase)) assert.equal((await c.send('prepare')).ok, true);
  if (phase === 'confirming') {
    // Real confirm is armed but the school callback has not requested a grant.
    tab.detail.confirm.onClick = () => {};
    assert.equal((await c.send('confirm')).ok, true);
  }
  if (!['opening', 'detail', 'prepared', 'confirming'].includes(phase)) f.storage[STATE_KEY].lock.current.phase = phase;
  return { f, tab, c };
}

async function releaseLock(f, c, mode) {
  if (mode === 'end') return c.send('end');
  f.alive.delete(1);
  return f.client(1, 'explicit-new-client', 'new-document').send('scan');
}

test('release contract: each explicit pre-grant phase releases without creating attempts; only explicit fresh begin restarts', async t => {
  for (const mode of ['end', 'lost-owner']) for (const phase of ['opening', 'detail', 'prepared', 'confirming']) await t.test(`${mode}/${phase}`, async () => {
    const { f, tab, c } = await releaseFixture(phase);
    const history = { 'historical-unknown': { outcome: 'unknown', reason: 'SUBMISSION_TIMEOUT', at: 777, token: 'unchanged-historical' } };
    f.storage[STATE_KEY].attempts = clone(history);
    f.storage[STATE_KEY].lastAttemptAt = 99000;
    assert.equal((await releaseLock(f, c, mode)).ok, true);
    assert.equal(f.storage[STATE_KEY].lock, null);
    assert.deepEqual(f.storage[STATE_KEY].attempts, history);
    assert.equal(f.storage[STATE_KEY].lastAttemptAt, 99000);
    assert.equal(f.requests.length, 0);
    // A detail opened before stop must still be reviewed/closed by the user.
    const fresh = f.client(1, 'manual-restart-client', 'manual-restart-doc');
    assert.equal((await fresh.begin()).reason, 'DETAIL_ALREADY_OPEN');
    tab.detail = null;
    const reviewed = await fresh.send('scan');
    assert.equal(reviewed.blocked, false);
    assert.equal(f.storage[STATE_KEY].lock, null);
    assert.equal((await fresh.begin()).ok, true);
    assert.deepEqual(f.storage[STATE_KEY].attempts, history);
    assert.equal(f.storage[STATE_KEY].lastAttemptAt, 99000);
    assert.equal(f.requests.length, 0);
  });
});

test('release contract: every existing outcome preserves reason/at/token exactly, and confirmed success is never downgraded', async t => {
  const records = [
    { outcome: 'unknown', reason: 'SUBMISSION_TIMEOUT', at: 12345, token: 'original-token' },
    { outcome: 'unknown', reason: 'AWAITING_EXPLICIT_SERVER_RESULT', at: 23456, token: 'original-grant-token' },
    { outcome: 'failed', reason: 'SERVER_CALLBACK', at: 34567, token: 'original-failed-token' },
    { outcome: 'success', reason: 'SERVER_CALLBACK', at: 45678, token: 'original-success-token', returnState: 'confirmed' },
    { outcome: 'success', reason: 'SERVER_CALLBACK', at: 45679, token: 'original-success-token', returnState: 'unknown' },
    { outcome: 'success', reason: 'SERVER_CALLBACK', at: 45680, token: 'original-success-token', returnState: 'pending' }
  ];
  for (const mode of ['end', 'lost-owner']) for (const record of records) await t.test(`${mode}/${record.outcome}/${record.reason}/${record.returnState || 'none'}`, async () => {
    const { f, c } = await releaseFixture('dispatched');
    f.storage[STATE_KEY].attempts['fiction-A'] = clone(record);
    // A zero timestamp is not authority to erase or reinterpret any attempt.
    f.storage[STATE_KEY].lastAttemptAt = 0;
    assert.equal((await releaseLock(f, c, mode)).ok, true);
    const expected = clone(record);
    if (expected.outcome === 'success' && expected.returnState === 'pending') expected.returnState = 'unknown';
    assert.deepEqual(f.storage[STATE_KEY].attempts['fiction-A'], expected);
    assert.equal(f.storage[STATE_KEY].lastAttemptAt, 0);
    assert.equal(f.storage[STATE_KEY].lock, null);
    assert.equal((await f.client(1, 'fresh-manual', 'fresh-doc').send('scan')).blocked, true);
    assert.equal((await f.client(1, 'fresh-manual', 'fresh-doc').begin()).reason, 'PREVIOUS_ATTEMPT_REQUIRES_MANUAL_REVIEW');
    assert.equal(f.requests.length, 0);
  });
});

test('release contract: a preexisting historical unknown wins over every pre-grant phase even with a zero dispatch timestamp', async t => {
  for (const mode of ['end', 'lost-owner']) for (const phase of ['opening', 'detail', 'prepared', 'confirming']) await t.test(`${mode}/${phase}`, async () => {
    const { f, c } = await releaseFixture(phase);
    const historical = { outcome: 'unknown', at: 1796550637777, reason: 'BATCH_STOPPED', token: 'historical-token-retained' };
    f.storage[STATE_KEY].attempts['fiction-A'] = clone(historical);
    f.storage[STATE_KEY].lastAttemptAt = 0;
    assert.equal((await releaseLock(f, c, mode)).ok, true);
    assert.deepEqual(f.storage[STATE_KEY].attempts['fiction-A'], historical);
    assert.equal(f.storage[STATE_KEY].lastAttemptAt, 0);
    assert.equal((await f.client(1, 'human-recheck', 'new-doc').send('scan')).blocked, true);
    assert.equal((await f.client(1, 'human-recheck', 'new-doc').begin()).reason, 'PREVIOUS_ATTEMPT_REQUIRES_MANUAL_REVIEW');
    assert.equal(f.requests.length, 0);
  });
});

test('release contract: authorization set succeeds but readback fails, so the durable unknown and dispatch bound survive release', async t => {
  for (const mode of ['end', 'lost-owner']) await t.test(mode, async () => {
    const { f, c } = await releaseFixture('confirming');
    const token = f.storage[STATE_KEY].lock.current.token;
    f.options.failReadbackOnce = true;
    const authorized = await c.send('bridge', { kind: 'authorize', token });
    assert.equal(authorized.ok, false);
    assert.equal(authorized.reason, 'STORAGE_NOT_DURABLE');
    assert.equal(f.storage[STATE_KEY].lock.current.phase, 'dispatched');
    const durable = clone(f.storage[STATE_KEY].attempts['fiction-A']);
    const bound = f.storage[STATE_KEY].lastAttemptAt;
    assert.deepEqual(durable, { outcome: 'unknown', at: f.now(), token, reason: 'AWAITING_EXPLICIT_SERVER_RESULT' });
    assert.ok(bound > f.now());
    assert.equal((await releaseLock(f, c, mode)).ok, true);
    assert.equal(f.storage[STATE_KEY].lock, null);
    assert.deepEqual(f.storage[STATE_KEY].attempts['fiction-A'], durable);
    assert.equal(f.storage[STATE_KEY].lastAttemptAt, bound);
    assert.equal((await f.client(1, 'explicit-readback-recheck', 'new-doc').begin()).reason, 'PREVIOUS_ATTEMPT_REQUIRES_MANUAL_REVIEW');
    assert.equal(f.requests.length, 0);
  });
});

test('release contract: dispatched/result/missing or corrupt phase without durable attempt still quarantines, including legacy scrub', async t => {
  for (const mode of ['end', 'lost-owner']) for (const phase of ['dispatched', 'result', undefined, 'unexpected-future-phase', null]) await t.test(`${mode}/${String(phase)}`, async () => {
    const { f, c } = await releaseFixture(phase);
    const at = f.now();
    assert.equal((await releaseLock(f, c, mode)).ok, true);
    assert.deepEqual(f.storage[STATE_KEY].attempts['fiction-A'], { outcome: 'unknown', at, reason: mode === 'end' ? 'BATCH_STOPPED' : 'OWNER_DOCUMENT_LOST' });
    assert.equal(f.storage[STATE_KEY].lastAttemptAt, 0);
    assert.equal((await f.client(1, 'manual-other', 'manual-doc').begin()).reason, 'PREVIOUS_ATTEMPT_REQUIRES_MANUAL_REVIEW');
    assert.equal(f.requests.length, 0);
  });
  await t.test('legacy scrub remains conservative even if its old phase says opening', async () => {
    const { f } = await releaseFixture('opening');
    delete f.storage[STATE_KEY].lock.segmentDone;
    const scan = await f.client(1, 'new-reader', 'new-doc').send('scan');
    assert.equal(scan.blocked, true);
    assert.equal(f.storage[STATE_KEY].attempts['fiction-A'].reason, 'LEGACY_STATE_DISCARDED');
    assert.equal(f.storage[STATE_KEY].lock, null);
    assert.equal(f.requests.length, 0);
  });
});

test('release contract: serialized end versus real intercepted authorize protects a granted attempt or rejects a late grant without dispatch', async t => {
  for (const order of ['end-first', 'authorize-first']) await t.test(order, async () => {
    const f = fixture(), tab = f.addTab(), c = f.client(); f.options.loseResult = true;
    await c.begin(); const prepared = await c.setup();
    let authorizationReply, endReply, unknownReply;
    tab.win.postMessage = async data => {
      let reply;
      if (data.kind === 'authorize') {
        const payload = { token: data.token, kind: data.kind };
        const first = order === 'end-first' ? c.send('end') : c.send('bridge', payload);
        const second = order === 'end-first' ? c.send('bridge', payload) : c.send('end');
        const [a, b] = await Promise.all([first, second]);
        authorizationReply = order === 'end-first' ? b : a;
        endReply = order === 'end-first' ? a : b;
        reply = authorizationReply;
      } else {
        reply = await c.send('bridge', { token: data.token, kind: data.kind, outcome: data.outcome, reason: data.reason });
        unknownReply = reply;
      }
      tab.detail?.win.postMessage({ channel: 'everyspeak-approval:reply', token: data.token, requestId: data.requestId, ...reply });
    };
    assert.equal((await c.send('confirm')).ok, true);
    await boundedFixtureWait(() => authorizationReply && endReply && (order === 'end-first' ? unknownReply : f.requests.length === 1), () => ({ authorizationReply, endReply, unknownReply, requests: f.requests.length, state: receiptDiagnostics(f) }));
    assert.equal(endReply.ok, true);
    assert.equal(f.storage[STATE_KEY].lock, null);
    if (order === 'end-first') {
      assert.equal(authorizationReply.ok, false);
      assert.equal(authorizationReply.reason, 'LOCK_NOT_OWNED');
      assert.equal(Object.hasOwn(f.storage[STATE_KEY].attempts, 'fiction-A'), false);
      assert.equal(f.storage[STATE_KEY].lastAttemptAt, 0);
      assert.equal(f.requests.length, 0);
    } else {
      assert.equal(authorizationReply.ok, true);
      assert.equal(f.requests.length, 1);
      const attempt = f.storage[STATE_KEY].attempts['fiction-A'];
      assert.equal(attempt.outcome, 'unknown');
      assert.equal(attempt.reason, 'AWAITING_EXPLICIT_SERVER_RESULT');
      assert.equal(attempt.at, 100000);
      assert.equal(attempt.token, prepared.token);
      assert.equal(f.storage[STATE_KEY].lastAttemptAt, authorizationReply.dispatchBy);
      assert.equal((await f.client(1, 'new-after-grant', 'new-doc').begin()).reason, 'PREVIOUS_ATTEMPT_REQUIRES_MANUAL_REVIEW');
    }
  });
});

test('detail discovery: a missing probe entry waits without partial bind, then fresh guarded complete probe binds uniquely', async () => {
  const f = fixture(); f.addTab(); const c = f.client();
  await c.begin(); await c.send('open');
  let probes = 0;
  f.options.probeTransport = results => ++probes === 1 ? [...results, { frameId: 999 }] : results;
  const waiting = await c.send('findDetail');
  assert.equal(waiting.ok, true); assert.equal(waiting.waiting, true);
  assert.equal(waiting.stage, 'DETAIL_DISCOVERY');
  assert.equal(f.storage[STATE_KEY].lock.current.phase, 'opening');
  assert.equal(f.storage[STATE_KEY].lock.current.detailDocKey, undefined);
  assert.equal(f.storage[STATE_KEY].lock.current.detailFrameId, undefined);
  assert.equal((await c.send('prepare')).ok, false);
  assert.equal(f.requests.length, 0);
  assert.equal((await c.send('findDetail')).ready, true);
  assert.equal(probes, 2);
  assert.equal(f.storage[STATE_KEY].lock.current.phase, 'detail');
  assert.equal(f.requests.length, 0);
});

test('detail discovery: every retry reruns Index guard and never treats changed queue/filter as transient probe loading', async t => {
  for (const variant of ['filter', 'order']) await t.test(variant, async () => {
    const f = fixture(), tab = f.addTab(), c = f.client();
    await c.begin(); await c.send('open');
    let probes = 0;
    f.options.probeTransport = results => { probes++; return [...results, { frameId: 999 }]; };
    assert.equal((await c.send('findDetail')).waiting, true);
    if (variant === 'filter') tab.select.value = '0'; else tab.grid.map['tr.jqgrow'].reverse();
    const failed = await c.send('findDetail');
    assert.equal(failed.ok, false); assert.equal(probes, 1);
    assert.equal(f.storage[STATE_KEY].lock.current.phase, 'opening');
    assert.equal(f.requests.length, 0);
  });
});

test('detail discovery: transient transport waits, foreign frame errors are ignored, explicit failures still hard-stop', async t => {
  const cases = [
    ['reject', () => { throw new Error('synthetic rejected injection'); }, 'waiting'],
    ['no-entries', () => [], 'waiting'],
    ['foreign-error', results => [...results, { frameId: 999, error: 'SYNTHETIC_ERROR' }], 'ready'],
    ['foreign-error-with-envelope', results => [...results, { frameId: 999, error: 'SYNTHETIC_ERROR', result: { ok: true, value: null } }], 'ready'],
    ['foreign-error-alone', () => [{ frameId: 999, error: 'SYNTHETIC_ERROR' }], 'waiting'],
    ['index-frame-error', results => results.map(entry => entry.frameId === 11 ? { frameId: 11, error: 'SYNTHETIC_ERROR' } : entry), 'stop'],
    ['ok-false', results => [...results, { frameId: 999, result: { ok: false, reason: 'INDEX_LOST' } }], 'stop'],
    ['malformed', results => [...results, { frameId: 999, result: {} }], 'ready'],
    ['null', results => [...results, { frameId: 999, result: null }], 'ready'],
    ['missing-value', results => [...results, { frameId: 999, result: { ok: true } }], 'ready'],
    ['index-frame-null', results => results.map(entry => entry.frameId === 11 ? { frameId: 11, result: null } : entry), 'stop'],
    ['missing-before-failure', results => [...results, { frameId: 998 }, { frameId: 999, result: { ok: false, reason: 'INDEX_LOST' } }], 'stop']
  ];
  for (const [name, transform, expected] of cases) await t.test(name, async () => {
    const f = fixture(); f.addTab(); const c = f.client();
    await c.begin(); await c.send('open'); f.options.probeTransport = transform;
    const reply = await c.send('findDetail');
    assert.equal(f.storage[STATE_KEY].lock.current.phase, expected === 'ready' ? 'detail' : 'opening');
    assert.equal(f.requests.length, 0);
    if (expected === 'waiting') { assert.equal(reply.ok, true); assert.equal(reply.waiting, true); assert.equal(reply.stage, 'DETAIL_DISCOVERY'); }
    if (expected === 'ready') { assert.equal(reply.ok, true); assert.equal(reply.ready, true); }
    if (expected === 'stop') { assert.equal(reply.ok, false); assert.equal(reply.stage, 'PROBE'); assert.equal(reply.waiting, undefined); }
  });
});

test('detail discovery: a third unreadable frame waits instead of aborting, then the loaded detail binds on retry', async () => {
  const f = fixture(); f.addTab(); const c = f.client();
  await c.begin(); await c.send('open');
  const tab = f.tabs.get(1);
  let probes = 0;
  // Live shape: Hall top + Index answer null, the loading detail frame answers a
  // null envelope, so no detail is readable yet. This must wait, never stop.
  f.options.probeTransport = results => {
    probes++;
    const withoutDetail = results.filter(entry => entry.frameId !== 12);
    return probes === 1 ? [...withoutDetail, { frameId: 12, result: null }] : results;
  };
  const waiting = await c.send('findDetail');
  assert.equal(waiting.ok, true); assert.equal(waiting.waiting, true);
  assert.equal(f.storage[STATE_KEY].lock.current.phase, 'opening');
  assert.equal(f.requests.length, 0);
  const ready = await c.send('findDetail');
  assert.equal(ready.ready, true);
  assert.equal(f.storage[STATE_KEY].lock.current.phase, 'detail');
  assert.equal(f.storage[STATE_KEY].lock.current.detailFrameId, 12);
  assert.equal(tab.detail.id, 'fiction-A');
  assert.equal(f.requests.length, 0);
});

test('detail discovery: the bound detail frame failing to answer stays strict for every later read', async () => {
  const f = fixture(); f.addTab(); const c = f.client();
  await c.begin(); await c.send('open'); assert.equal((await c.send('findDetail')).ready, true);
  f.options.probeTransport = results => results.map(entry => entry.frameId === 12 ? { frameId: 12, error: 'SYNTHETIC_ERROR' } : entry);
  const failed = await c.send('prepare');
  assert.equal(failed.ok, false); assert.equal(failed.stage, 'PROBE');
  assert.equal(f.storage[STATE_KEY].lock.current.phase, 'detail');
  assert.equal(f.requests.length, 0);
});

test('detail discovery: all other details consumers and bound loss remain strict, never rebind or dispatch', async t => {
  for (const op of ['scan', 'state', 'prepare', 'findDetail']) await t.test(op, async () => {
    const f = fixture(); f.addTab(); const c = f.client();
    await c.begin(); await c.send('open'); await c.send('findDetail');
    const bound = clone(f.storage[STATE_KEY].lock.current);
    f.options.probeTransport = results => [...results, { frameId: 999 }];
    assert.equal((await c.send(op)).ok, false);
    assert.deepEqual(f.storage[STATE_KEY].lock.current, bound);
    assert.equal(f.requests.length, 0);
  });
  await t.test('real target removed', async () => {
    const f = fixture(), tab = f.addTab(), c = f.client();
    await c.begin(); await c.send('open'); await c.send('findDetail'); tab.detail = null;
    assert.equal((await c.send('state')).reason, 'DETAIL_DOCUMENT_LOST');
    assert.equal(f.requests.length, 0);
  });
});

test('detail discovery: persistent missing reply uses existing 20s/80 polls then stops with safe stage and no reopen/prepare', async () => {
  const ui = contentFixture(); await ui.mounted(); ui.review.discoveryWaiting = true;
  await ui.nodes.get('approval-scan').click(); await ui.nodes.get('approval-start').click();
  assert.equal(ui.calls.filter(op => op === 'findDetail').length, 80);
  assert.equal(ui.calls.filter(op => op === 'open').length, 1);
  assert.equal(ui.calls.some(op => ['prepare', 'confirm', 'bridge'].includes(op)), false);
  assert.equal(ui.nodes.get('approval-root').dataset.state, 'uncertain');
  assert.match(ui.nodes.get('approval-status').textContent, /TIMEOUT_RESULT_UNKNOWN.*DETAIL_DISCOVERY/);
  assert.match(ui.nodes.get('approval-status').textContent, /操作findDetail.*FRAME_LOST\/PROBE/);
  assert.match(ui.nodes.get('approval-log').children.at(-1).textContent, /DETAIL_DISCOVERY/);
  assert.equal(ui.calls.at(-1), 'end');
});

test('detail discovery: start catch preserves fixed PROBE stage and differentiates findDetail from state', async t => {
  await t.test('findDetail', async () => {
  const ui = contentFixture(); await ui.mounted();
  ui.review.discoveryError = { reason: 'FRAME_LOST', stage: 'PROBE' };
  await ui.nodes.get('approval-scan').click(); await ui.nodes.get('approval-start').click();
  assert.match(ui.nodes.get('approval-status').textContent, /FRAME_LOST.*PROBE/);
  assert.match(ui.nodes.get('approval-status').textContent, /操作findDetail/);
  assert.match(ui.nodes.get('approval-log').children.at(-1).textContent, /FRAME_LOST.*PROBE/);
  assert.equal(ui.calls.filter(op => op === 'findDetail').length, 1);
  assert.equal(ui.calls.some(op => ['prepare', 'confirm', 'bridge'].includes(op)), false);
  });
  await t.test('state', async () => {
    const ui = contentFixture(); await ui.mounted();
    ui.review.failReadOp = 'state'; ui.review.failReadReason = 'FRAME_LOST'; ui.review.failReadStage = 'PROBE';
    await ui.nodes.get('approval-scan').click(); await ui.nodes.get('approval-start').click();
    assert.match(ui.nodes.get('approval-status').textContent, /FRAME_LOST.*PROBE.*操作state/);
    assert.equal(ui.calls.some(op => ['prepare', 'confirm', 'bridge'].includes(op)), false);
  });
});
