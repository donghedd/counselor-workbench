// Offline DOM/vm fixtures only: no browser download, school requests or submission.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../extensions/ledger543-filler/panel.js', import.meta.url), 'utf8');
const opsSource = await readFile(new URL('../extensions/ledger543-filler/pageops.js', import.meta.url), 'utf8');
const markup = await readFile(new URL('../extensions/ledger543-filler/panel.html', import.meta.url), 'utf8');
const school = 'https://me.swpu.edu.cn';
const route = name => `${school}/studentwork/InstructorWorkApply/${name}`;

class Node {
  constructor(tag = 'div', id = '') {
    this.tagName = tag.toUpperCase(); this.id = id; this.children = []; this.parentElement = null;
    this.dataset = {}; this.listeners = {}; this.hidden = false; this.checked = false; this.value = '';
    this.textContent = ''; this.disabled = false;
    this.style = { display: '', visibility: 'visible', opacity: '1',
      setProperty(key, value) { this[key] = value; }, removeProperty(key) { delete this[key]; } };
    const classes = new Set();
    this.classList = { contains: key => classes.has(key), toggle(key, force = !classes.has(key)) {
      if (force) classes.add(key); else classes.delete(key); return force;
    } };
  }
  get isConnected() { return this.tagName === 'HTML' || Boolean(this.parentElement?.isConnected); }
  appendChild(child) { child.remove(); child.parentElement = this; this.children.push(child); return child; }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(item => item !== this); this.parentElement = null; }
  replaceChildren(...children) { for (const child of [...this.children]) child.remove(); for (const child of children) this.appendChild(child); }
  contains(child) { return child === this || this.children.some(node => node.contains(child)); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener() {}
  fire(type, event = {}) { for (const fn of this.listeners[type] || []) fn(event); }
  setAttribute() {}
  getBoundingClientRect() { return this.rect || { left: 20, top: 20, width: 400, height: 300, right: 420, bottom: 320 }; }
  querySelectorAll(selector) {
    const all = this.children.flatMap(child => [child, ...child.querySelectorAll('*')]);
    return selector === '*' ? all : selector === 'iframe,frame' ? all.filter(child => ['IFRAME', 'FRAME'].includes(child.tagName)) : [];
  }
  querySelector() { return null; }
  attachShadow() {
    const shadow = new Node('shadow');
    shadow.getElementById = id => shadow.querySelectorAll('*').find(node => node.id === id) || null;
    return shadow;
  }
}

function page(url) {
  const documentElement = new Node('html'), body = new Node('body'); documentElement.appendChild(body);
  const document = { documentElement, body, visibilityState: 'visible', listeners: {},
    querySelectorAll: selector => documentElement.querySelectorAll(selector), createElement: tag => new Node(tag),
    importNode: node => node, addEventListener: Node.prototype.addEventListener };
  const window = { document, location: new URL(url), innerWidth: 1280, innerHeight: 900,
    getComputedStyle: node => node.style, listeners: {}, addEventListener: Node.prototype.addEventListener,
    removeEventListener() {} };
  window.top = window; window.parent = window;
  return window;
}

function frame(parent, url, wrapper = parent.document.body) {
  const element = new Node('iframe'); wrapper.appendChild(element);
  const child = page(url); child.parent = parent; child.top = parent.top; child.frameElement = element;
  element.contentWindow = child;
  // Deliberately stale src: matching must use the loaded document, not this.
  element.src = route('HeartList');
  return { element, child };
}

async function fixture(url = `${school}/Hall/Index`, stored = {}) {
  const window = page(url), observers = [], intervals = [], writes = [], messages = [], listeners = [];
  class Observer {
    constructor(fn) { this.fn = fn; observers.push(this); }
    observe(target) { this.target = target; this.connected = true; }
    disconnect() { this.connected = false; }
  }
  const storage = { ...stored };
  const context = vm.createContext({ window, document: window.document, location: window.location, URL, console,
    Element: Node, MutationObserver: Observer,
    setInterval(fn, ms) { const entry = { fn, ms }; intervals.push(entry); return entry; },
    setTimeout, clearTimeout,
    fetch: async () => ({ ok: true, text: async () => '' }),
    DOMParser: class { parseFromString() { return { body: { childNodes: [...markup.matchAll(/\bid="([^"]+)"/g)].map(match => new Node('div', match[1])) } }; } },
    chrome: { runtime: { id: 'fixture', getURL: value => value,
      onMessage: { addListener: fn => listeners.push(fn) },
      async sendMessage(message) { messages.push(message); return { ok: true }; } },
    storage: { local: { async get() { return { ...storage }; }, async set(value) { writes.push(value); Object.assign(storage, value); } } } }
  });
  const expose = `
    window.test = { syncLedgerContext, setPanelOpen, inject,
      get host() { return host; }, get shadow() { return shadow; },
      get visible() { return ledgerContextVisible; }, get open() { return isOpen; },
      get stopped() { return stopRequested; }, get running() { return running; },
      seed() { records = [{ id: '001' }]; photoGroups.set('A', { name: '001.png' }); draggedPosition = { left: 100, top: 80 }; },
      get records() { return records; }, get photos() { return photoGroups; }, get position() { return draggedPosition; },
      run() { runningFrameWindow = [...visibleLedgerDocuments().ledgerWindows][0] || null; running = true; stopRequested = false; contextStopped = false; }
    };
  `;
  vm.runInContext(source.replace(/\}\)\(\);\s*$/, `${expose}})();`), context);
  const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  await settle();
  return { window, context, api: window.test, observers, intervals, writes, messages, settle,
    tick: () => intervals.find(entry => entry.ms === 500).fn(),
    mutate: () => { for (const observer of [...observers]) if (observer.connected) observer.fn([{ target: observer.target }]); },
    toggle: () => { let response; listeners[0]({ type: 'l543:toggle' }, { id: 'fixture' }, value => { response = value; }); return response; }
  };
}

test('Hall and activity Index never mount; toolbar cannot override route gating', async () => {
  for (const url of [`${school}/Hall/Index`, route('Index'), route('ApplyNext'), route('ContactList'), `${school}/else/HeartList`]) {
    const f = await fixture(url);
    assert.equal(f.api.visible, false); assert.equal(f.api.host, null);
    assert.equal(f.toggle().ok, false); assert.equal(f.api.host, null); assert.equal(f.writes.length, 0);
    assert.equal(f.messages.length, 0);
  }
});

for (const name of ['HeartList', 'HeartAdd', 'DormitoryList', 'DormitoryAdd', 'FamilyList', 'FamilyAdd']) {
  test(`visible fixed route ${name} mounts only the top host`, async () => {
    const f = await fixture();
    const inner = frame(f.window, `${route(name)}?id=fixture`);
    f.mutate(); await f.settle();
    assert.equal(f.api.visible, true); assert(f.api.host.isConnected);
    assert.notEqual(f.api.host.style.display, 'none');
    assert.equal(inner.child.document.documentElement.querySelectorAll('*').filter(node => node.id === 'l543-host').length, 0);
    assert.equal(f.messages.filter(message => message.type === 'l543:exec').length, 0);
    const direct = await fixture(route(name)); assert(direct.api.host?.isConnected);
  });
}

test('actual loaded URL, origin, ancestor visibility and geometry exclude stale cached frames', async () => {
  const f = await fixture();
  const wrapper = new Node(); f.window.document.body.appendChild(wrapper);
  const inner = frame(f.window, route('Index'), wrapper);
  f.mutate(); assert.equal(f.api.visible, false); // src still says HeartList
  inner.child.location = new URL(route('HeartList'));
  for (const [key, value] of [['display', 'none'], ['visibility', 'hidden'], ['opacity', '0'], ['contentVisibility', 'hidden']]) {
    wrapper.style[key] = value; f.mutate(); assert.equal(f.api.visible, false, key); delete wrapper.style[key];
  }
  wrapper.hidden = true; f.mutate(); assert.equal(f.api.visible, false); wrapper.hidden = false;
  inner.element.rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  f.tick(); assert.equal(f.api.visible, false); delete inner.element.rect;
  inner.child.location = new URL(`https://foreign.invalid/studentwork/InstructorWorkApply/HeartList`);
  f.tick(); assert.equal(f.api.visible, false);
  Object.defineProperty(inner.element, 'contentWindow', { configurable: true, get() { throw Error('cross origin'); } });
  f.tick(); assert.equal(f.api.visible, false);
});

test('late/nested frames, history navigation, removal and replacement retain imports and geometry', async () => {
  const f = await fixture();
  for (let i = 0; i < 100; i++) f.tick(); // no 30-second expiration
  const outer = frame(f.window, `${school}/Hall/Embedded`);
  const inner = frame(outer.child, route('HeartList'));
  f.mutate(); await f.settle(); f.api.seed();
  const host = f.api.host, records = f.api.records, photos = f.api.photos, position = f.api.position;
  inner.child.location = new URL(route('Index')); f.tick();
  assert.equal(host.style.display, 'none');
  inner.child.location = new URL(route('HeartList')); f.tick();
  assert.notEqual(host.style.display, 'none');
  outer.element.remove(); f.mutate(); assert.equal(host.style.display, 'none');
  frame(f.window, route('HeartList')); f.mutate(); await f.settle();
  assert.equal(f.api.host, host); assert.notEqual(host.style.display, 'none');
  assert.equal(f.api.records, records); assert.equal(f.api.photos, photos); assert.equal(f.api.position, position);
  assert(f.observers.some(observer => observer.target === inner.child.document.documentElement && !observer.connected));
  assert.equal(f.writes.length, 0); assert.equal(f.messages.filter(message => message.type === 'l543:exec').length, 0);
});

test('close and collapse are not reset by route polling or round trips', async () => {
  const f = await fixture(route('HeartList'));
  const host = f.api.host;
  f.api.shadow.getElementById('panel-collapse').fire('click');
  assert(host.classList.contains('is-collapsed'));
  f.window.location = new URL(route('Index')); f.tick();
  f.window.location = new URL(route('HeartList')); f.tick();
  assert(host.classList.contains('is-collapsed'));
  f.api.shadow.getElementById('panel-close').fire('click'); await f.settle();
  assert.equal(f.api.open, false); assert.equal(host.isConnected, false);
  f.window.location = new URL(route('Index')); f.tick();
  f.window.location = new URL(route('HeartList')); for (let i = 0; i < 5; i++) f.tick();
  assert.equal(host.isConnected, false); assert.equal(f.writes.length, 1);
  await f.api.setPanelOpen(true); assert.equal(f.api.host, host); assert(host.classList.contains('is-collapsed'));
  const closed = await fixture(route('HeartList'), { 'l543.panelOpen': false });
  closed.tick(); assert.equal(closed.api.host, null); assert.equal(closed.api.open, false);
});

test('host style mutations are ignored and hidden-frame document observers are disconnected', async () => {
  const f = await fixture(); const inner = frame(f.window, route('HeartList'));
  f.mutate(); await f.settle();
  const host = f.api.host;
  // If the callback scans again it would see this route change; host-only
  // mutations must not invoke it (nor create a display/style feedback loop).
  inner.child.location = new URL(route('Index'));
  for (const observer of f.observers) if (observer.connected) observer.fn([{ target: host }]);
  assert(f.api.visible);
  inner.child.location = new URL(route('HeartList'));
  inner.element.hidden = true; f.mutate();
  assert.equal(f.api.visible, false);
  assert(f.observers.filter(observer => observer.target === inner.child.document.documentElement).every(observer => !observer.connected));
  assert.equal(host.style.display, 'none');
});

test('background visibility conservatively latches batch stop without changing open preference', async () => {
  const f = await fixture(route('HeartAdd')); f.api.run();
  f.window.document.visibilityState = 'hidden';
  // 防抖：iframe 换页会短暂既不可见也不在台账列表里，需连续多次才算真的离开
  for (let index = 0; index < 4; index += 1) f.tick();
  assert(f.api.stopped); assert(f.api.open); assert.equal(f.api.host.style.display, 'none');
  f.window.document.visibilityState = 'visible'; f.tick();
  assert(f.api.stopped); assert.notEqual(f.api.host.style.display, 'none'); assert.equal(f.writes.length, 0);
});

test('a visibility flicker shorter than the debounce does not stop the batch', async () => {
  const f = await fixture(); const inner = frame(f.window, route('HeartAdd'));
  f.mutate(); await f.settle(); f.api.run();
  inner.element.hidden = true;
  for (let index = 0; index < 3; index += 1) f.tick();
  assert.equal(f.api.stopped, false);
  inner.element.hidden = false; f.tick();
  assert.equal(f.api.stopped, false); assert(f.api.running); assert(f.api.visible);
});

test('leaving during a batch latches stop; returning cannot restart or dispatch writes', async () => {
  const f = await fixture(); const inner = frame(f.window, route('HeartAdd'));
  f.mutate(); await f.settle(); f.api.run();
  inner.element.hidden = true;
  for (let index = 0; index < 4; index += 1) f.tick();
  assert(f.api.stopped); assert.equal(f.api.host.style.display, 'none');
  inner.element.hidden = false; f.mutate();
  assert(f.api.stopped); assert(f.api.running);
  await assert.rejects(f.api.inject(1, 'submit'), /已离开台账/);
  assert.equal(f.messages.filter(message => message.type === 'l543:exec').length, 0);
});

test('page operations reject hidden targets even when another ledger remains visible', async () => {
  const top = page(`${school}/Hall/Index`), { element, child } = frame(top, route('HeartAdd'));
  element.hidden = true;
  const context = vm.createContext({ window: child, document: child.document, location: child.location, URL });
  vm.runInContext(opsSource, context);
  for (const name of ['clickAdd', 'fill', 'fillDorm', 'fillFamily', 'setSendType', 'submit']) {
    const descriptor = child.LedgerOps[name]({}); const result = await descriptor.func(...descriptor.args);
    assert.equal(result.ok, false); assert.equal(result.reason, 'PAGE_HIDDEN');
    if (name === 'submit') assert.equal(result.kind, 'unknown');
  }
  const detect = child.LedgerOps.detect(); assert.equal((await detect.func(...detect.args)).pageType, 'other');
});

test('hiding the running frame stops the batch even if a second concrete ledger is visible', async () => {
  const f = await fixture(); const original = frame(f.window, route('HeartAdd'));
  f.mutate(); await f.settle(); f.api.run();
  frame(f.window, route('DormitoryList')); original.element.hidden = true;
  for (let index = 0; index < 4; index += 1) f.tick();
  assert(f.api.visible); assert(f.api.stopped);
  await assert.rejects(f.api.inject(1, 'submit'), /已离开台账/);
  assert.equal(f.messages.filter(message => message.type === 'l543:exec').length, 0);
});

test('in-flight submit observation stops before clicking a hidden confirmation; result remains unknown', async () => {
  const top = page(`${school}/Hall/Index`), { element, child } = frame(top, route('HeartAdd'));
  const timers = new Map(); let next = 0, calls = 0;
  Object.assign(child, { AddTableStudentTwoParent() {}, GetStudentAllArrayTwo() {},
    ApartmentXmSel: { getValue() {} }, customguid: 'fixture', activityID: 'fixture',
    btnSubmit() { calls++; element.hidden = true; } });
  child.document.getElementById = () => new Node();
  const context = vm.createContext({ window: child, document: child.document, location: child.location, URL,
    setInterval: fn => { timers.set(++next, fn); return next; }, setTimeout: fn => { timers.set(++next, fn); return next; },
    clearInterval: id => timers.delete(id), clearTimeout: id => timers.delete(id) });
  vm.runInContext(opsSource, context);
  const descriptor = child.LedgerOps.submit(); const result = await descriptor.func(...descriptor.args);
  assert.equal(calls, 1); assert.equal(result.kind, 'unknown'); assert.equal(result.reason, 'PAGE_HIDDEN');
  element.hidden = false; for (const fn of timers.values()) fn();
  assert.equal(calls, 1); assert.equal(timers.size, 0);
});
