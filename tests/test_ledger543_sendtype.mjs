// Dependency-free focused DOM fixture, NOT an actual-browser integration test.
// Execute the shipped pageOperation via LedgerOps, without extracting/replacing helpers.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../extensions/ledger543-filler/pageops.js', import.meta.url), 'utf8');
const names = ['电话', '邮件', '面谈', '短信联系'];

class Element {
  constructor(tag, attrs = {}, label = '') {
    this.tagName = tag.toUpperCase();
    this.attrs = attrs;
    this.id = attrs.id || '';
    this.children = [];
    this.parentElement = null;
    this.dataset = {};
    this.style = { display: '', visibility: 'visible' };
    this.disabled = false;
    this.label = label;
    this._value = '';
    this.selectedIndex = 0;
    this.clicks = 0;
    this.events = [];
  }
  add(...children) {
    for (const child of children) { child.parentElement = this; this.children.push(child); }
    return this;
  }
  get textContent() { return this.label + this.children.map(node => node.textContent).join(''); }
  set textContent(value) { this.label = value; this.children = []; }
  get text() { return this.textContent; }
  get options() { return this.children.filter(node => node.tagName === 'OPTION'); }
  get value() { return this.tagName === 'SELECT' ? this.options[this.selectedIndex]?._value || '' : this._value; }
  set value(value) {
    if (this.tagName === 'SELECT') this.selectedIndex = this.options.findIndex(option => option.value === value);
    else this._value = value;
  }
  get isConnected() { return this.tagName === 'HTML' || Boolean(this.parentElement?.isConnected); }
  getClientRects() {
    for (let node = this; node; node = node.parentElement) {
      if (node.style.display === 'none') return [];
    }
    return this.isConnected ? [{}] : [];
  }
  get offsetWidth() { return this.getClientRects().length ? 120 : 0; }
  get offsetHeight() { return this.getClientRects().length ? 24 : 0; }
  getAttribute(name) { return this.attrs[name] ?? null; }
  dispatchEvent(event) { this.events.push(event.type); return true; }
  click() { this.clicks++; if (this.onclick) this.onclick(); }
  blur() { this.events.push('blur'); }
  matches(selector) {
    return selector.split(',').some(part => {
      const value = part.trim();
      if (value === ':disabled') return this.disabled;
      const tag = /^[A-Za-z][\w-]*/.exec(value)?.[0];
      if (tag && tag.toUpperCase() !== this.tagName) return false;
      const id = /#([\w-]+)/.exec(value)?.[1];
      if (id && id !== this.id) return false;
      const classes = (this.attrs.class || '').split(/\s+/);
      if ([...value.matchAll(/\.([\w-]+)/g)].some(match => !classes.includes(match[1]))) return false;
      for (const match of value.matchAll(/\[([\w-]+)(?:=['"]?([^'"\]]+)['"]?)?\]/g)) {
        if (!(match[1] in this.attrs) || (match[2] !== undefined && this.attrs[match[1]] !== match[2])) return false;
      }
      return true;
    });
  }
  querySelectorAll(selector) {
    const descendants = [];
    const visit = node => { for (const child of node.children) { descendants.push(child); visit(child); } };
    visit(this);
    return descendants.filter(node => selector.split(',').some(group => {
      const parts = group.trim().split(/\s+/);
      if (!node.matches(parts.pop())) return false;
      let parent = node.parentElement;
      while (parts.length) {
        const wanted = parts.pop();
        while (parent && !parent.matches(wanted)) parent = parent.parentElement;
        if (!parent) return false;
        parent = parent.parentElement;
      }
      return true;
    }));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node;
    return null;
  }
}

function component({ id = 'SendType', initial = 0, displayUpdates = true, valueUpdates = true, opens = true, opened = false, delayed = false } = {}) {
  // Exact verified structure: .single-select > .boxwrap > a.select-tit > span/i;
  // .boxwrap > .select-items > ul > li; hidden select is a sibling of .boxwrap.
  const item = new Element('div', { class: 'form-group form-group1' });
  const label = new Element('label', { class: 'type' }, '*联系方式');
  const wrapper = new Element('div', { class: 'rule-single-select single-select' });
  const box = new Element('div', { class: 'boxwrap' });
  const title = new Element('a', { class: 'form-control select-tit enabled' });
  const span = new Element('span', {}, names[initial]);
  title.add(span, new Element('i', { class: 'fa fa-angle-down' }));
  const menu = new Element('div', { class: 'select-items' });
  menu.style.display = opened ? 'block' : 'none';
  const ul = new Element('ul');
  menu.add(ul);
  const select = new Element('select', { id, name: id });
  select.style.display = 'none';
  const lis = [];
  names.forEach((name, index) => {
    const option = new Element('option', {}, name);
    option.value = `value${index + 1}`;
    select.add(option);
    const li = new Element('li', { class: index === initial ? 'selected' : '' }, name);
    li.onclick = () => {
      const update = () => {
        if (displayUpdates) span.textContent = name;
        if (valueUpdates) select.value = option.value;
        menu.style.display = 'none';
      };
      if (delayed) setTimeout(update, 30); else update();
    };
    lis.push(li);
    ul.add(li);
  });
  select.selectedIndex = initial;
  title.onclick = () => { if (opens) menu.style.display = menu.style.display === 'none' ? 'block' : 'none'; };
  box.add(title, menu, new Element('i', { class: 'arrow' }));
  wrapper.add(box, select);
  item.add(label, wrapper);
  return { item, wrapper, title, menu, span, select, lis };
}

function fixture(settings = {}) {
  const root = new Element('html');
  root.dataset.ledger543DocKey = 'doc-fixture';
  const body = new Element('body');
  root.add(body);
  const control = component(settings);
  if (!settings.absent) body.add(control.item);
  if (settings.duplicate) body.add(component().item);
  let other = null;
  if (settings.other) { other = component({ id: 'OtherType' }); body.add(other.item); }
  const document = {
    documentElement: root, body,
    querySelectorAll: selector => root.querySelectorAll(selector),
    getElementById: id => root.querySelectorAll('*').find(node => node.id === id) || null
  };
  const location = { pathname: '/studentwork/InstructorWorkApply/FamilyAdd',
    get href() { return `https://me.swpu.edu.cn${this.pathname}`; } };
  const window = { getComputedStyle: node => node.style, document, location, innerWidth: 1280, innerHeight: 800 };
  window.top = window;
  const context = vm.createContext({ window, document,
    location,
    setTimeout, clearTimeout, Event, AbortController, URL, URLSearchParams, atob,
    File: class { constructor(parts, name) { this.name = name; this.size = parts.reduce((sum, bytes) => sum + bytes.length, 0); } },
    DataTransfer: class {
      constructor() { this.files = []; this.items = { add: file => this.files.push(file) }; }
    }
  });
  vm.runInContext(source, context, { filename: 'pageops.js' });
  const invoke = async (op, input) => {
    const descriptor = window.LedgerOps[op](input);
    return JSON.parse(JSON.stringify(await descriptor.func(...descriptor.args)));
  };
  return { ...control, root, body, document, window, context, invoke, other };
}
const choose = (f, value = '短信联系', docKey = 'doc-fixture') => f.invoke('setSendType', { value, docKey });

for (const [index, name] of names.entries()) {
  test(`verified component selects ${name} with three-way agreement`, async () => {
    const f = fixture({ initial: (index + 1) % 4 });
    const result = await choose(f, name);
    assert.equal(result.ok, true);
    assert.equal(result.applied, name);
    assert.equal(result.value, `value${index + 1}`);
    assert.equal(f.span.textContent, name);
    assert.equal(f.select.options[f.select.selectedIndex].text, name);
    assert.equal(f.title.clicks, 1);
    assert.equal(f.lis[index].clicks, 1);
    assert.equal(f.select.events.length, 0, 'helper must not force hidden select events');
  });
}
test('电话 -> 短信联系 opens closed menu, clicks only its own wrapper', async () => {
  const f = fixture({ other: true });
  assert.equal((await choose(f)).ok, true);
  assert.equal(f.other.title.clicks, 0);
  assert.equal(f.other.lis.reduce((sum, node) => sum + node.clicks, 0), 0);
  assert.equal(f.other.select.value, 'value1');
});
test('hostile Array.prototype.find returning an array does not break selection', async () => {
  const f = fixture({ other: true });
  vm.runInContext('Array.prototype.find = function () { return Array.from(this); };', f.context);
  const result = await choose(f);
  assert.equal(result.ok, true);
  assert.equal(result.applied, '短信联系');
  assert.equal(result.value, 'value4');
  assert.equal(f.span.textContent, '短信联系');
  assert.equal(f.select.options[f.select.selectedIndex].text, '短信联系');
  assert.equal(f.select.value, 'value4');
  assert.equal(f.title.clicks, 1);
  assert.equal(f.lis[3].clicks, 1);
  assert.equal(f.lis.reduce((sum, node) => sum + node.clicks, 0), 1);
  assert.equal(f.other.title.clicks, 0);
  assert.equal(f.other.lis.reduce((sum, node) => sum + node.clicks, 0), 0);
});
test('already at target performs no clicks', async () => {
  const f = fixture({ initial: 3 });
  assert.equal((await choose(f)).ok, true);
  assert.equal(f.title.clicks + f.lis.reduce((sum, node) => sum + node.clicks, 0), 0);
});
test('already-open dropdown is not toggled closed', async () => {
  const f = fixture({ opened: true });
  assert.equal((await choose(f)).ok, true);
  assert.equal(f.title.clicks, 0);
  assert.equal(f.lis[3].clicks, 1);
});
for (const settings of [{ absent: true }, { duplicate: true }]) {
  test(`missing/duplicate SendType fails without clicks: ${JSON.stringify(settings)}`, async () => {
    const f = fixture(settings);
    assert.equal((await choose(f)).reason, 'SEND_TYPE_INVALID');
    assert.equal(f.title.clicks, 0);
  });
}
for (const settings of [{ displayUpdates: false }, { valueUpdates: false }, { opens: false }]) {
  test(`partial agreement/open failure is rejected: ${JSON.stringify(settings)}`, async () => {
    const f = fixture(settings);
    const result = await choose(f);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'SEND_TYPE_INVALID');
    assert.deepEqual(result.available, names);
    assert.ok(f.lis[3].clicks <= 1, 'no selection replay');
  });
}
test('waits for component event completion', async () => {
  assert.equal((await choose(fixture({ delayed: true }))).ok, true);
});
test('stale or missing docKey, wrong page and invalid enum never click', async () => {
  for (const [name, key] of [['短信联系', 'stale'], ['短信联系', undefined], ['短信', 'doc-fixture']]) {
    const f = fixture();
    const result = await f.invoke('setSendType', { value: name, docKey: key });
    assert.equal(result.ok, false);
    assert.equal(f.title.clicks, 0);
  }
  const f = fixture();
  f.context.location.pathname = '/studentwork/InstructorWorkApply/HeartAdd';
  assert.equal((await choose(f)).reason, 'NOT_FORM');
});
test('invalid option value map cannot be clicked', async () => {
  const f = fixture();
  f.select.options[3].value = f.select.options[0].value;
  assert.equal((await choose(f)).ok, false);
  assert.equal(f.title.clicks, 0);
});

function prepareFamily(f) {
  for (const [tag, id] of [['input', 'SendTime'], ['textarea', 'SendContent'], ['textarea', 'FamilyContent'], ['input', 'upload']]) f.body.add(new Element(tag, { id }));
  let selected = [];
  let submits = 0;
  let serialized = 0;
  f.window.GetStudentAllArrayTwo = () => selected;
  f.window.AddTableStudentTwoParent = raw => { selected = [raw]; };
  f.window.btnSubmit = () => { submits++; };
  f.window.ProgessFromData = () => { serialized++; return { SendType: f.select.value }; };
  f.window.fetch = async () => ({ ok: true, text: async () => JSON.stringify({ data: [{ studentid: 'S001', name: 'Fixture Student', userid: 'u1' }] }) });
  return { students: [{ id: 'S001', name: 'Fixture Student' }], date: '2026-11-04', time: '18:54',
    sendType: '短信联系', content: 'fixture content', feedback: 'fixture feedback',
    image: { name: 'fixture.png', mime: 'image/png', base64: 'AQID' }, docKey: 'doc-fixture',
    stats: () => ({ submits, serialized }) };
}
test('production fillFamily uses the same helper LAST and blocks on SendType failure', async () => {
  const f = fixture({ displayUpdates: false });
  const input = prepareFamily(f);
  const result = await f.invoke('fillFamily', input);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'SEND_TYPE_INVALID');
  assert.equal(result.detail.wanted, '短信联系');
  assert.equal(result.detail.applied, '电话');
  assert.equal(f.document.getElementById('SendContent').value, input.content);
  assert.equal(f.document.getElementById('FamilyContent').value, input.feedback);
  assert.equal(f.document.getElementById('upload').files[0].size, 3);
  assert.deepEqual(input.stats(), { submits: 0, serialized: 0 });
});
test('production success includes truthful SendType warning and serialization', async () => {
  const f = fixture();
  const input = prepareFamily(f);
  const result = await f.invoke('fillFamily', input);
  assert.equal(result.ok, true);
  assert.ok(result.warnings.includes('sendType:短信联系'));
  assert.deepEqual(input.stats(), { submits: 0, serialized: 1 });
});
