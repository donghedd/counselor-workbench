// Synthetic DOM only: never launches a browser or contacts the school.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../extensions/careersky-filler/pageops.js', import.meta.url), 'utf8');
const initialPassword = source.match(/write\(password, '([^']+)'/)[1];
const sample = () => ({ studentId: '00123456', name: '合成学生', password: 'Synthetic7!',
  confirmation: 'Synthetic7!', gender: '女', phone: '13900000001', birthDate: '2000-02-29', major: '合成专业' });

function matches(element, selector) {
  return selector.split(',').some((part) => {
    const tokens = part.trim().split(/\s+(?![^\[]*\])/);
    const matchSimple = (node, token) => {
      if (!node || !node.tagName) return false;
      let good = true;
      token = token.replace(/\[([\w-]+)(?:="([^"]*)")?\]/g, (_, key, value) => {
        const actual = node.getAttribute(key);
        if (actual === null || (value !== undefined && actual !== value)) good = false;
        return '';
      });
      const tag = token.match(/^[\w-]+/);
      if (tag && node.tagName !== tag[0].toUpperCase()) return false;
      for (const hit of token.matchAll(/#([\w-]+)/g)) if (node.id !== hit[1]) return false;
      for (const hit of token.matchAll(/\.([\w-]+)/g)) if (!node.classList.contains(hit[1])) return false;
      return good;
    };
    if (!matchSimple(element, tokens.pop())) return false;
    let ancestor = element.parentElement;
    while (tokens.length) {
      const token = tokens.pop();
      while (ancestor && !matchSimple(ancestor, token)) ancestor = ancestor.parentElement;
      if (!ancestor) return false;
      ancestor = ancestor.parentElement;
    }
    return true;
  });
}

class Element {
  constructor(tag, attrs = {}, text = '') {
    this.tagName = tag.toUpperCase(); this.attrs = { ...attrs }; this.ownText = text;
    this.children = []; this.parentElement = null; this.disabled = false; this.readOnly = false;
    this.hidden = false; this.checked = false; this.events = []; this.clicks = 0;
    this.scrollTop = 0; this.clientHeight = 250; this.scrollHeight = 250;
    this.classList = { contains: (name) => (this.attrs.class || '').split(' ').includes(name) };
  }
  get id() { return this.attrs.id || ''; }
  get textContent() { return this.ownText + this.children.map((child) => child.textContent).join(''); }
  get isConnected() {
    let node = this;
    while (node.parentElement) node = node.parentElement;
    return node.tagName === 'DOCUMENT';
  }
  getAttribute(name) { return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null; }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  append(...children) {
    for (const child of children) { child.parentElement = this; this.children.push(child); }
    return children[0];
  }
  querySelectorAll(selector) {
    const result = [];
    const walk = (node) => {
      for (const child of node.children) { if (matches(child, selector)) result.push(child); walk(child); }
    };
    walk(this); return result;
  }
  closest(selector) {
    let node = this;
    while (node) { if (matches(node, selector)) return node; node = node.parentElement; }
    return null;
  }
  getClientRects() {
    let node = this;
    while (node) { if (node.hidden) return []; node = node.parentElement; }
    return this.isConnected ? [{}] : [];
  }
  focus() { this.events.push('focus'); }
  blur() { this.events.push('blur'); }
  dispatchEvent(event) {
    this.events.push(event.type);
    if (event.type === 'input' && this.value !== this.tracked) {
      this.reactValue = this.value; this.tracked = this.value;
    }
    if (this.onEvent) this.onEvent(event);
    return true;
  }
  click() {
    this.clicks += 1;
    if (this.tagName === 'INPUT' && this.getAttribute('type') === 'checkbox') this.checked = !this.checked;
    if (this.onClick) this.onClick();
  }
}
class Input extends Element {
  constructor(attrs = {}, value = '') {
    super('input', attrs); this.nativeValue = value; this.tracked = value; this.reactValue = value;
    // React-style own property: direct assignment updates its tracker and is not
    // recognized as a genuine changed value by the synthetic input listener.
    Object.defineProperty(this, 'value', {
      get() { return this.nativeValue; },
      set(value) { this.nativeValue = String(value); this.tracked = String(value); }
    });
  }
  get value() { return this.nativeValue; }
  set value(value) { this.nativeValue = String(value); }
}

function fixture(kind = 'login', options = {}) {
  let clock = new Date('2026-12-09T12:00:00').getTime();
  const pending = [];
  class ClockDate extends Date {
    constructor(...args) { if (args.length) super(...args); else super(clock); }
    static now() { return clock; }
  }
  const document = new Element('document');
  document.readyState = 'complete'; document.body = document.append(new Element('body'));
  const body = document.body;
  const nodes = {};
  const assignments = [];
  const addInput = (key, attrs, value = '') => (nodes[key] = body.append(new Input(attrs, value)));
  const addButton = (key, text) => (nodes[key] = body.append(new Element('button', {}, text)));
  const addSelect = (key, id, values) => {
    const root = body.append(new Element('div', { class: 'ant-select' }));
    const trigger = root.append(new Element('div', { class: 'ant-select-selector' }));
    const control = trigger.append(new Input({ id, role: 'combobox', 'aria-controls': `${id}_list` }));
    control.readOnly = true;
    const selected = trigger.append(new Element('span', { class: 'ant-select-selection-item' }));
    const menu = body.append(new Element('div', { class: 'ant-select-dropdown' })); menu.hidden = true;
    const holder = menu.append(new Element('div', { id: `${id}_list`, class: 'rc-virtual-list-holder' }));
    const state = { root, trigger, control, selected, menu, holder, options: [] };
    const replace = (nextValues) => {
      for (const child of holder.children) child.parentElement = null;
      holder.children = []; state.options = [];
      for (const value of nextValues) {
        const option = holder.append(new Element('div', { class: 'ant-select-item-option', title: value }, value));
        option.onClick = () => {
          selected.ownText = value; selected.setAttribute('title', value); menu.hidden = true;
          if (state.onSelect) state.onSelect(value);
        };
        state.options.push(option);
      }
    };
    replace(values);
    trigger.onClick = () => { menu.hidden = false; };
    state.replace = replace;
    state.set = (value) => { selected.ownText = value; selected.setAttribute('title', value); };
    nodes[key] = state; return state;
  };
  if (kind === 'login') {
    addInput('user', { placeholder: '用户名/学号' }, options.account || '');
    addInput('password', { placeholder: '密码', type: 'password' });
    addInput('captcha', { placeholder: '验证码' }, 'human-entry');
    addButton('login', '  登录  ');
  }
  if (kind === 'register') {
    addInput('account', { id: 'register_Name' }, sample().studentId).disabled = true;
    for (const [key, id] of [['studentId', 'Identity'], ['name', 'RealName'], ['password', 'Password'], ['confirmation', 'rePassword']]) {
      addInput(key, { id: `register_${id}` });
    }
    addInput('phone', { id: 'register_Telphone' });
    for (const gender of ['男', '女']) {
      const label = body.append(new Element('label', { class: 'ant-radio-wrapper' }, gender));
      const radio = label.append(new Input({ type: 'radio' }));
      label.onClick = () => { for (const item of nodes.radios) item.checked = false; radio.checked = true; };
      if (!nodes.radios) nodes.radios = [];
      nodes.radios.push(radio);
    }
    addInput('date', { id: 'register_Birthday' }, sample().birthDate).readOnly = true;
    // A readonly picker can reject input until Enter or until an actual cell
    // click. Default fixtures reject direct input to exercise picker fallback.
    let pendingDate = null;
    nodes.date.onEvent = (event) => {
      if (event.type === 'input') {
        pendingDate = nodes.date.value;
        nodes.date.nativeValue = nodes.date.committedDate || '';
      }
      if (options.directDate && event.type === 'keydown' && event.key === 'Enter') {
        nodes.date.nativeValue = pendingDate; nodes.date.committedDate = pendingDate;
      }
    };
    addInput('grade', { id: 'register_Grade' }, '2026').readOnly = true;
    addSelect('education', 'register_EduLevelId', ['专科', '本科', '研究生（包括博士生）']);
    const cascade = addSelect('majorType', 'register_MajorTypeId', []);
    cascade.menu.attrs.class = 'ant-cascader-dropdown';
    const first = cascade.holder.append(new Element('ul', { class: 'ant-cascader-menu' }));
    const second = cascade.holder.append(new Element('ul', { class: 'ant-cascader-menu' })); second.hidden = true;
    const engineering = first.append(new Element('li', { class: 'ant-cascader-menu-item', title: '工学' }));
    engineering.append(new Element('span', { class: 'ant-cascader-menu-item-content' }, '工学'));
    engineering.onClick = () => { second.hidden = false; };
    const computing = second.append(new Element('li', { class: 'ant-cascader-menu-item', title: '计算机类' }));
    computing.onClick = () => { cascade.set('工学 / 计算机类'); cascade.menu.hidden = true; };
    addSelect('department', 'register_DepartmentId', ['计算机与软件学院']);
    addSelect('major', 'register_SpecialtyId', ['合成专业']);
    body.append(new Element('label', { for: 'synthetic_class' }, '班级'));
    addSelect('classSelection', 'synthetic_class', options.classes || ['合成班']);
    // Coupled controls emulate React resetting downstream choices on parent change.
    nodes.education.onSelect = () => { cascade.set(''); nodes.department.set(''); nodes.major.set(''); nodes.classSelection.set(''); };
    nodes.department.onSelect = () => { nodes.major.set(''); nodes.classSelection.set(''); };
    nodes.major.onSelect = () => nodes.classSelection.set('');
    nodes.phoneOpen = body.append(new Element('a', {}, '验证手机号')); addButton('sendCode', '获取验证码');
    nodes.agreementContainer = body.append(new Element('p', { class: 'agreement' }));
    const agreementLabel = nodes.agreementContainer.append(new Element('label', { class: 'ant-checkbox-wrapper' }));
    const checkboxSpan = agreementLabel.append(new Element('span', { class: 'ant-checkbox' }));
    nodes.agreement = checkboxSpan.append(new Input({ type: 'checkbox', class: 'ant-checkbox-input', value: '' }));
    checkboxSpan.append(new Element('span', { class: 'ant-checkbox-inner' }));
    const agreementText = nodes.agreementContainer.append(new Element('span', {}, '同意'));
    agreementText.append(new Element('a', {}, '《隐私政策》'), new Element('span', {}, '和'), new Element('a', {}, '《用户服务协议》'));
    addButton('submit', '提 交').setAttribute('class', 'ant-btn ant-btn-primary ant-btn-lg');
  }
  if (kind === 'resume') {
    addInput('jobTitle', { placeholder: '请输入岗位名称' });
    nodes.duties = body.append(new Input({ placeholder: '请在此粘贴岗位职责' })); nodes.duties.tagName = 'TEXTAREA';
    nodes.responsibilities = nodes.duties;
    nodes.requirements = body.append(new Input({ placeholder: '请在此粘贴岗位要求' })); nodes.requirements.tagName = 'TEXTAREA';
    for (const [name, text] of [['next', '下一步'], ['ai', 'ai简历优化'], ['save', '保 存'], ['export', '导 出'], ['upload', '上传简历']]) addButton(name, text);
    nodes.home = body.append(new Element('a', { href: '/jixun/Account/Default' }, '首页'));
    nodes.exit = body.append(new Element('a', {}, '退出')); nodes.exit.hidden = true;
  }
  class SyntheticFile {
    constructor(parts, name, properties) {
      this.name = name; this.type = properties.type; this.size = parts.reduce((size, part) => size + part.byteLength, 0);
    }
  }
  class SyntheticTransfer {
    constructor() { this.files = []; this.items = { add: (file) => this.files.push(file) }; }
  }
  const no = () => { throw new Error('Forbidden capability'); };
  const context = vm.createContext({ document, location: { origin: 'https://swpu.careersky.cn',
    pathname: kind === 'login' ? '/jixun/Account/signIn' : kind === 'register' ? '/jixun/UserInfo/RegisterUser' : kind === 'resume' ? '/jixun/Interest/Interest' : '/unknown',
    hash: kind === 'resume' ? '#/resume1' : '', assign: (path) => assignments.push(path) },
    Event: class { constructor(type, properties) { this.type = type; Object.assign(this, properties); } },
    KeyboardEvent: class { constructor(type, properties) { this.type = type; Object.assign(this, properties); } },
    MouseEvent: class { constructor(type, properties) { this.type = type; Object.assign(this, properties); } },
    File: SyntheticFile, DataTransfer: SyntheticTransfer, atob: (value) => Buffer.from(value, 'base64').toString('binary'),
    HTMLInputElement: Input, HTMLTextAreaElement: Input,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    Date: ClockDate,
    setTimeout: (run, delay = 0) => {
      clock += delay;
      for (const task of [...pending]) {
        if (task.at <= clock) { pending.splice(pending.indexOf(task), 1); task.run(); }
      }
      run(); return 1;
    },
    fetch: no, XMLHttpRequest: no, console: { log: no, warn: no, error: no } });
  vm.runInContext('globalThis.self = globalThis; globalThis.top = globalThis;', context);
  vm.runInContext(source, context);
  // Reconstruct from its serialized source in a separate realm; no module closure.
  const serialized = context.CareerSkyPageOperation.toString();
  vm.runInContext(`globalThis.CareerSkyPageOperation = (${serialized}); Array.prototype.find = () => { throw Error('hostile find'); };`, context);
  const run = async (op, args = {}) => JSON.parse(JSON.stringify(await context.CareerSkyPageOperation(op, args)));
  return { context, document, body, nodes, run, assignments, later: (run, delay = 50) => pending.push({ at: clock + delay, run }), clock: () => clock };
}

function datePicker(fixture, options = {}) {
  const { body, nodes } = fixture;
  const menu = body.append(new Element('div', { class: 'ant-picker-dropdown' })); menu.hidden = true;
  const yearHeader = menu.append(new Element('button', { class: 'ant-picker-year-btn' }));
  const monthHeader = menu.append(new Element('button', { class: 'ant-picker-month-btn' }));
  const table = menu.append(new Element('table'));
  const state = { menu, yearHeader, monthHeader, year: options.year || 2026, month: options.month || 12,
    navigation: [], selected: null, dayButtons: new Map() };
  const render = () => {
    yearHeader.ownText = `${state.year}年`; monthHeader.ownText = `${state.month}月`;
    for (const child of table.children) child.parentElement = null;
    table.children = []; state.dayButtons.clear();
    for (let day = 1; day <= new Date(state.year, state.month, 0).getDate(); day += 1) {
      const title = `${String(state.year).padStart(4, '0')}-${String(state.month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const cell = table.append(new Element('td', { class: 'ant-picker-cell ant-picker-cell-in-view', title }));
      if (options.disabled === title) cell.attrs.class += ' ant-picker-cell-disabled';
      const inner = cell.append(new Element('div', { class: 'ant-picker-cell-inner' }, String(day)));
      inner.onClick = () => {
        state.selected = title;
        if (!options.noCommit) {
          // This is the synthetic application's onSelect render, not an input event.
          nodes.date.nativeValue = title; nodes.date.reactValue = title; nodes.date.tracked = title;
        }
        menu.hidden = true;
      };
      state.dayButtons.set(title, inner);
    }
    // A duplicate date outside the current-month cells must never be selected.
    const outside = table.append(new Element('td', { class: 'ant-picker-cell', title: sample().birthDate }));
    state.outside = outside.append(new Element('div', { class: 'ant-picker-cell-inner' }));
  };
  for (const [key, className, yearDelta, monthDelta] of [
    ['previousYear', 'ant-picker-header-super-prev-btn', -1, 0],
    ['nextYear', 'ant-picker-header-super-next-btn', 1, 0],
    ['previousMonth', 'ant-picker-header-prev-btn', 0, -1],
    ['nextMonth', 'ant-picker-header-next-btn', 0, 1]
  ]) {
    state[key] = menu.append(new Element('button', { class: className }));
    state[key].onClick = () => {
      state.navigation.push(key);
      if (options.stall) return;
      const update = () => { state.year += yearDelta; state.month += monthDelta; render(); if (state.onNavigate) state.onNavigate(); };
      if (options.delayed) fixture.later(update); else update();
    };
  }
  nodes.date.onClick = () => { menu.hidden = false; };
  render(); return state;
}

let passed = 0;
const check = async (label, run) => { await run(); passed += 1; console.log('PASS', label); };
const fails = async (fixture, op, args, code) => assert.deepEqual(await fixture.run(op, args), { ok: false, code, op });
const totalClicks = (fixture) => fixture.document.querySelectorAll('button, input, label, .ant-select-selector, .ant-select-item-option').reduce((sum, node) => sum + node.clicks, 0);

await check('serialized self-contained entry point rejects unknown operations and site/frame/readiness violations', async () => {
  const f = fixture();
  await fails(f, 'resumeFill', {}, 'UNSUPPORTED_OPERATION');
  f.context.location.origin = 'https://other.invalid';
  await fails(f, 'inspect', {}, 'ORIGIN_NOT_ALLOWED');
  f.context.location.origin = 'https://swpu.careersky.cn'; f.context.top = {};
  await fails(f, 'loginPrefill', sample(), 'TOP_LEVEL_REQUIRED');
  vm.runInContext('globalThis.top = globalThis;', f.context);
  f.document.readyState = 'loading';
  await fails(f, 'inspect', {}, 'PAGE_NOT_READY');
  assert.equal(totalClicks(f), 0);
});

await check('inspect returns only fixed flags and no credential/challenge contents', async () => {
  const f = fixture('login', { account: sample().studentId });
  f.body.append(new Element('div', { class: 'ant-alert-message' }, '验证码错误'));
  const result = await f.run('inspect');
  assert.deepEqual(result, { ok: true, value: { pageReady: true, kind: 'login', accountId: 123456,
    phoneVerified: false, classSelection: null, loginError: 'captcha', registrationErrors: [] } });
  assert.equal(JSON.stringify(result).includes('human-entry'), false);
  assert.equal((await fixture('unknown').run('inspect')).value.kind, 'unknown');
  f.body.children.at(-1).ownText = '未经确认的错误：合成消息';
  assert.equal((await f.run('inspect')).value.loginError, null);
});

await check('prefill uses native setters with React-like input/change and clears manual challenge without submit', async () => {
  const f = fixture();
  assert.deepEqual(await f.run('loginPrefill', sample()), { ok: true, value: { readback: true } });
  assert.equal(f.nodes.user.reactValue === sample().studentId, true);
  assert.equal(f.nodes.password.reactValue === initialPassword, true);
  assert.equal(f.nodes.captcha.value, '');
  assert.deepEqual(f.nodes.password.events, ['focus', 'input', 'change', 'blur', 'focus', 'input', 'change', 'blur']);
  assert.equal(f.nodes.login.clicks, 0);
  await fails(f, 'loginSubmit', sample(), 'LOGIN_FIELDS_REQUIRED');
  f.nodes.captcha.value = 'human-entered';
  assert.deepEqual(await f.run('loginSubmit', sample()), { ok: true, value: { dispatched: true } });
  assert.equal(f.nodes.login.clicks, 1);
});

await check('login page residual accounts are replaced, but mismatched submit and wrong routes remain blocked', async () => {
  const mismatch = fixture('login', { account: '99999999' });
  assert.deepEqual(await mismatch.run('loginPrefill', sample()), { ok: true, value: { readback: true } });
  assert.equal(mismatch.nodes.user.value, sample().studentId);
  assert.equal(mismatch.nodes.captcha.value, '');
  mismatch.nodes.user.value = '99999999';
  await fails(mismatch, 'loginSubmit', sample(), 'ACCOUNT_MISMATCH');
  assert.equal(totalClicks(mismatch), 0);
  const f = fixture(); f.body.append(new Input({ placeholder: '密码' }));
  await fails(f, 'loginPrefill', sample(), 'DOM_AMBIGUOUS');
  assert.equal(f.nodes.user.value, '');
  const duplicate = fixture('login', { account: sample().studentId });
  duplicate.nodes.password.value = 'synthetic'; duplicate.body.append(new Element('button', {}, '登录'));
  await fails(duplicate, 'loginSubmit', sample(), 'BUTTON_AMBIGUOUS');
  assert.equal(totalClicks(duplicate), 0);
  const register = fixture('register');
  await fails(register, 'loginPrefill', sample(), 'WRONG_PAGE');
  const unknown = fixture('unknown');
  await fails(unknown, 'loginPrefill', sample(), 'WRONG_PAGE');
});

await check('login rechecks account after synthetic handlers and aborts remaining writes', async () => {
  const f = fixture();
  f.nodes.user.onEvent = (event) => { if (event.type === 'input') f.nodes.user.value = '99999999'; };
  await fails(f, 'loginPrefill', sample(), 'READBACK_FAILED');
  assert.equal(f.nodes.password.value, '');
  assert.equal(f.nodes.captcha.value, 'human-entry');
  assert.equal(totalClicks(f), 0);
  const focused = fixture('login', { account: sample().studentId });
  focused.nodes.password.focus = () => { focused.context.location.pathname = '/jixun/UserInfo/RegisterUser'; };
  await fails(focused, 'loginPrefill', sample(), 'WRONG_PAGE');
  assert.equal(focused.nodes.password.value, '');
});

await check('registration basics verify locked account and read back React fields and gender', async () => {
  const f = fixture('register');
  f.body.append(new Element('label', { for: 'unrelated_phone' }, '移动电话'));
  const decoyPhone = f.body.append(new Input({ id: 'unrelated_phone' }, 'untouched'));
  assert.deepEqual(await f.run('registerBasics', sample()), { ok: true, value: { readback: true } });
  for (const key of ['studentId', 'name', 'password', 'confirmation', 'phone']) {
    assert.equal(f.nodes[key].reactValue === sample()[key], true);
  }
  assert.equal(f.nodes.radios[1].checked, true);
  assert.equal(decoyPhone.value, 'untouched'); assert.deepEqual(decoyPhone.events, []);
  assert.equal(f.nodes.submit.clicks + f.nodes.phoneOpen.clicks + f.nodes.sendCode.clicks, 0);
  const wrong = fixture('register'); wrong.nodes.account.value = '99999999';
  await fails(wrong, 'registerBasics', sample(), 'ACCOUNT_MISMATCH');
  assert.equal(wrong.nodes.name.value, ''); assert.equal(totalClicks(wrong), 0);
  wrong.nodes.account.value = sample().studentId; wrong.nodes.account.disabled = false;
  await fails(wrong, 'registerBasics', sample(), 'ACCOUNT_NOT_LOCKED');
});

await check('registration preflights controls and rechecks account after every change', async () => {
  const invalid = fixture('register');
  await fails(invalid, 'registerBasics', { ...sample(), confirmation: 'different' }, 'CONFIRMATION_MISMATCH');
  assert.equal(totalClicks(invalid), 0); assert.equal(invalid.nodes.name.value, '');
  const f = fixture('register');
  f.nodes.studentId.onEvent = (event) => { if (event.type === 'change') f.nodes.account.value = '99999999'; };
  await fails(f, 'registerBasics', sample(), 'ACCOUNT_MISMATCH');
  assert.equal(f.nodes.name.value, ''); assert.equal(totalClicks(f), 0);
});

await check('custom selects use visible clicks in fixed order, preserve grade and resolve sole class', async () => {
  const f = fixture('register');
  const result = await f.run('registerSelections', sample());
  assert.deepEqual(result, { ok: true, value: { readback: true, classSelection: '合成班' } });
  for (const [key, value] of [['education', '本科'], ['majorType', '工学 / 计算机类'],
    ['department', '计算机与软件学院'], ['major', '合成专业'], ['classSelection', '合成班']]) {
    assert.equal(f.nodes[key].selected.textContent, value);
    assert.equal(f.nodes[key].control.value, '');
  }
  assert.equal(f.nodes.grade.value, '2026');
  assert.equal(f.nodes.grade.events.length, 0);
  assert.equal(f.nodes.submit.clicks, 0);
});

await check('virtualized options scroll natively and never force hidden combobox values', async () => {
  const f = fixture('register');
  const major = f.nodes.major;
  major.replace(['未匹配专业']); major.holder.scrollHeight = 1000;
  major.holder.onEvent = (event) => {
    if (event.type === 'scroll' && major.holder.scrollTop >= 500) major.replace(['合成专业']);
  };
  assert.equal((await f.run('registerSelections', sample())).ok, true);
  assert.equal(major.holder.scrollTop >= 500, true);
  assert.equal(major.control.events.length, 0);
});

await check('multiple classes and mismatched selection readback fail without class/submit clicks', async () => {
  const f = fixture('register', { classes: ['合成一班', '合成二班'] });
  await fails(f, 'registerSelections', sample(), 'CLASS_AMBIGUOUS');
  assert.equal(f.nodes.classSelection.options.reduce((sum, item) => sum + item.clicks, 0), 0);
  assert.equal(f.nodes.submit.clicks, 0);
  const broken = fixture('register');
  broken.nodes.education.options[1].onClick = () => { broken.nodes.education.menu.hidden = true; };
  await fails(broken, 'registerSelections', sample(), 'READBACK_FAILED');
  assert.equal(broken.nodes.department.trigger.clicks, 0);
  const changed = fixture('register');
  changed.nodes.education.onSelect = () => { changed.nodes.account.value = '99999999'; };
  await fails(changed, 'registerSelections', sample(), 'ACCOUNT_MISMATCH');
  assert.equal(changed.nodes.majorType.trigger.clicks, 0);
});

await check('virtualized class ambiguity, duplicate targets and scroll limits fail closed', async () => {
  const classes = fixture('register');
  classes.nodes.classSelection.holder.scrollHeight = 750;
  classes.nodes.classSelection.holder.onEvent = (event) => {
    if (event.type === 'scroll') classes.nodes.classSelection.replace(['合成另一班']);
  };
  await fails(classes, 'registerSelections', sample(), 'CLASS_AMBIGUOUS');
  assert.equal(classes.nodes.classSelection.options[0].clicks, 0);
  const duplicate = fixture('register');
  duplicate.nodes.major.replace(['合成专业', '合成专业']);
  await fails(duplicate, 'registerSelections', sample(), 'OPTION_AMBIGUOUS');
  assert.equal(duplicate.nodes.major.options[0].clicks + duplicate.nodes.major.options[1].clicks, 0);
  const bounded = fixture('register');
  bounded.nodes.major.replace(['不匹配']); bounded.nodes.major.holder.scrollHeight = 100000;
  await fails(bounded, 'registerSelections', sample(), 'SELECT_LIMIT');
  assert.equal(bounded.nodes.major.holder.events.length <= 40, true);
});

await check('ARIA-associated popup is preferred and unassociated visible popup ambiguity stops selection', async () => {
  const preferred = fixture('register');
  preferred.body.append(new Element('div', { class: 'ant-select-dropdown' }));
  assert.equal((await preferred.run('registerSelections', sample())).ok, true);
  // A stray, option-less popup is ignored even when aria-controls is broken.
  const stray = fixture('register');
  stray.nodes.education.control.attrs['aria-controls'] = 'missing';
  stray.body.append(new Element('div', { class: 'ant-select-dropdown' }));
  assert.equal((await stray.run('registerSelections', sample())).ok, true);
  // Two popups that both carry options stay ambiguous.
  const ambiguous = fixture('register');
  ambiguous.nodes.education.control.attrs['aria-controls'] = 'missing';
  const clone = new Element('div', { class: 'ant-select-dropdown' });
  clone.append(new Element('div', { class: 'ant-select-item-option' }, '另一个本科'));
  ambiguous.body.append(clone);
  await fails(ambiguous, 'registerSelections', sample(), 'POPUP_AMBIGUOUS');
  assert.equal(ambiguous.nodes.education.options[1].clicks, 0);
});

await check('readonly birthday picker performs exact year/month clicks and app selection commit', async () => {
  const f = fixture('register'); f.nodes.date.value = '';
  const picker = datePicker(f, { delayed: true });
  const hidden = f.body.append(new Element('div', { class: 'ant-picker-dropdown ant-picker-dropdown-hidden' }));
  // This hidden-class popup is intentionally still layout-visible in the mock.
  assert.equal(hidden.getClientRects().length, 1);
  assert.deepEqual(await f.run('setBirthDate', sample()), { ok: true, value: { readback: true } });
  assert.deepEqual(picker.navigation, [...Array(26).fill('previousYear'), ...Array(10).fill('previousMonth')]);
  assert.equal(picker.year, 2000); assert.equal(picker.month, 2);
  assert.equal(picker.selected, sample().birthDate);
  assert.equal(picker.dayButtons.get(sample().birthDate).clicks, 1);
  assert.equal(picker.outside.clicks, 0);
  assert.equal(f.nodes.date.value, sample().birthDate);
  assert.equal(f.nodes.date.readOnly, true); assert.deepEqual(f.nodes.date.events, ['focus', 'input', 'keydown', 'keypress', 'keyup', 'blur']);
  assert.equal(f.nodes.date.clicks, 1); assert.equal(f.nodes.submit.clicks, 0);
  assert.equal((await f.run('setBirthDate', sample())).ok, true);
  assert.equal(f.nodes.date.clicks, 1);
});

await check('birthday picker supports next year/month directions and rejects invalid or future dates before clicking', async () => {
  const f = fixture('register'); f.nodes.date.value = '';
  const picker = datePicker(f, { year: 1998, month: 1 });
  assert.equal((await f.run('setBirthDate', sample())).ok, true);
  assert.deepEqual(picker.navigation, ['nextYear', 'nextYear', 'nextMonth']);
  for (const birthDate of ['2001-02-29', '2000-04-31', '2000-2-01', '0000-01-01', '2026-12-10', '2030-01-01']) {
    const invalid = fixture('register');
    await fails(invalid, 'setBirthDate', { ...sample(), birthDate }, 'INVALID_BIRTH_DATE');
    assert.equal(totalClicks(invalid), 0);
  }
});

await check('birthday picker rejects disabled cells, ambiguity, account switches and missing commits', async () => {
  const disabled = fixture('register'); disabled.nodes.date.value = '';
  const blocked = datePicker(disabled, { year: 2000, month: 2, disabled: sample().birthDate });
  await fails(disabled, 'setBirthDate', sample(), 'BIRTH_DATE_FAILED');
  assert.equal(blocked.dayButtons.get(sample().birthDate).clicks, 0); assert.equal(disabled.nodes.date.value, '');
  const ambiguous = fixture('register'); ambiguous.nodes.date.value = '';
  datePicker(ambiguous); ambiguous.body.append(new Element('div', { class: 'ant-picker-dropdown' }));
  await fails(ambiguous, 'setBirthDate', sample(), 'BIRTH_DATE_FAILED');
  assert.equal(ambiguous.nodes.date.value, '');
  const switched = fixture('register'); switched.nodes.date.value = '';
  const switchPicker = datePicker(switched);
  switchPicker.onNavigate = () => { switched.nodes.account.value = '99999999'; };
  await fails(switched, 'setBirthDate', sample(), 'ACCOUNT_MISMATCH');
  assert.deepEqual(switchPicker.navigation, ['previousYear']); assert.equal(switchPicker.selected, null);
  const noCommit = fixture('register'); noCommit.nodes.date.value = '';
  const uncommitted = datePicker(noCommit, { year: 2000, month: 2, noCommit: true });
  await fails(noCommit, 'setBirthDate', sample(), 'BIRTH_DATE_FAILED');
  assert.equal(uncommitted.dayButtons.get(sample().birthDate).clicks, 1);
  assert.equal(noCommit.nodes.date.value, ''); assert.equal(noCommit.nodes.date.readOnly, true);
});

await check('birthday picker bounds navigation and waits for header change instead of claiming success', async () => {
  const stalled = fixture('register'); stalled.nodes.date.value = '';
  const stalledPicker = datePicker(stalled, { stall: true });
  const start = stalled.clock();
  await fails(stalled, 'setBirthDate', sample(), 'BIRTH_DATE_FAILED');
  assert.deepEqual(stalledPicker.navigation, ['previousYear']);
  assert.equal(stalled.clock() - start <= 15030, true);
  assert.equal(stalledPicker.selected, null);
  const tooFar = fixture('register'); tooFar.nodes.date.value = '';
  const farPicker = datePicker(tooFar, { year: 2200 });
  await fails(tooFar, 'setBirthDate', sample(), 'BIRTH_DATE_FAILED');
  assert.deepEqual(farPicker.navigation, []);
});

await check('phone opening checks matching account and phone; send-code and unknown modal remain untouched', async () => {
  const f = fixture('register');
  await fails(f, 'phoneOpen', sample(), 'PHONE_MISMATCH');
  assert.equal(f.nodes.phoneOpen.clicks, 0);
  await f.run('registerBasics', sample());
  assert.deepEqual(await f.run('phoneOpen', sample()), { ok: true, value: { dispatched: true } });
  await fails(f, 'phoneSubmit', { ...sample(), otp: '123456' }, 'PHONE_MODAL_NOT_INSPECTED');
  assert.equal(f.nodes.phoneOpen.clicks, 1); assert.equal(f.nodes.sendCode.clicks, 0);
  await fails(f, 'phoneSend', sample(), 'UNSUPPORTED_OPERATION');
});

await check('registration submit requires complete current readback, class proof and visible verified phone', async () => {
  const f = fixture('register');
  assert.equal(f.nodes.agreement.closest('label').textContent, '');
  assert.equal(f.nodes.submit.textContent, '提 交');
  await f.run('registerBasics', sample()); await f.run('registerSelections', sample());
  const args = { ...sample(), classSelection: '合成班' };
  await fails(f, 'registerSubmit', args, 'PHONE_NOT_VERIFIED');
  assert.equal(f.nodes.agreement.checked, false); assert.equal(f.nodes.submit.clicks, 0);
  f.body.append(new Element('a', {}, '手机已验证'));
  await fails(f, 'registerSubmit', { ...args, password: 'wrong', confirmation: 'wrong' }, 'READBACK_FAILED');
  assert.equal(f.nodes.agreement.checked, false);
  assert.deepEqual(await f.run('registerSubmit', args), { ok: true, value: { dispatched: true } });
  assert.equal(f.nodes.agreement.checked, true); assert.equal(f.nodes.agreement.clicks, 1);
  assert.equal(f.nodes.submit.clicks, 1); assert.equal(f.nodes.sendCode.clicks, 0);
});

await check('submit rechecks student and fields after agreement callbacks before dispatch', async () => {
  const f = fixture('register');
  await f.run('registerBasics', sample()); await f.run('registerSelections', sample());
  f.body.append(new Element('span', {}, '手机已验证'));
  f.nodes.agreement.onClick = () => { f.nodes.account.value = '99999999'; };
  await fails(f, 'registerSubmit', { ...sample(), classSelection: '合成班' }, 'ACCOUNT_MISMATCH');
  assert.equal(f.nodes.submit.clicks, 0);
});

await check('an arbitrary checkbox is not mistaken for agreement and disabled controls cannot dispatch', async () => {
  const f = fixture('register');
  await f.run('registerBasics', sample()); await f.run('registerSelections', sample());
  f.body.append(new Element('span', {}, '手机已验证'));
  f.nodes.agreementContainer.querySelectorAll('a')[0].ownText = '未经确认的条款';
  await fails(f, 'registerSubmit', { ...sample(), classSelection: '合成班' }, 'AGREEMENT_NOT_INSPECTED');
  assert.equal(f.nodes.agreement.checked, false); assert.equal(f.nodes.submit.clicks, 0);
  const login = fixture('login', { account: sample().studentId });
  login.nodes.password.value = 'synthetic'; login.nodes.login.disabled = true;
  await fails(login, 'loginSubmit', sample(), 'CONTROL_DISABLED');
  assert.equal(login.nodes.login.clicks, 0);
  const duplicate = fixture('register');
  await duplicate.run('registerBasics', sample()); await duplicate.run('registerSelections', sample());
  duplicate.body.append(new Element('span', {}, '手机已验证'), new Element('p', { class: 'agreement' }));
  await fails(duplicate, 'registerSubmit', { ...sample(), classSelection: '合成班' }, 'AGREEMENT_NOT_INSPECTED');
  assert.equal(duplicate.nodes.agreement.checked, false); assert.equal(duplicate.nodes.submit.clicks, 0);
});

await check('inspection errors use fixed field names and arbitrary DOM exceptions are sanitized', async () => {
  const f = fixture('register');
  f.nodes.password.setAttribute('aria-invalid', 'true'); f.nodes.phone.setAttribute('aria-invalid', 'true');
  assert.deepEqual((await f.run('inspect')).value.registrationErrors, ['password', 'phone']);
  f.nodes.name.focus = () => { throw Error('synthetic-sensitive-error'); };
  const result = await f.run('registerBasics', sample());
  assert.deepEqual(result, { ok: false, code: 'DOM_OPERATION_FAILED', op: 'registerBasics' });
  for (const secret of [sample().name, sample().password, sample().phone, 'synthetic-sensitive-error']) {
    assert.equal(JSON.stringify(result).includes(secret), false);
  }
  f.nodes.name.focus = () => { throw { pageOperationCode: 'UNTRUSTED_ERROR_PAYLOAD' }; };
  await fails(f, 'registerBasics', sample(), 'DOM_OPERATION_FAILED');
});

await check('birthday direct Enter path commits without readonly changes or opening the picker', async () => {
  const f = fixture('register', { directDate: true }); f.nodes.date.value = '';
  const events = [];
  const original = f.nodes.date.onEvent;
  f.nodes.date.onEvent = (event) => { events.push({ type: event.type, key: event.key, bubbles: event.bubbles }); original(event); };
  assert.deepEqual(await f.run('setBirthDate', sample()), { ok: true, value: { readback: true } });
  assert.equal(f.nodes.date.value, sample().birthDate);
  assert.equal(f.nodes.date.readOnly, true); assert.equal(f.nodes.date.clicks, 0);
  assert.deepEqual(events, [{ type: 'input', key: undefined, bubbles: true },
    ...['keydown', 'keypress', 'keyup'].map((type) => ({ type, key: 'Enter', bubbles: true }))]);
  const rejected = fixture('register'); rejected.nodes.date.value = '';
  await fails(rejected, 'setBirthDate', sample(), 'BIRTH_DATE_FAILED');
  assert.equal(rejected.nodes.date.value, '');
});

function uploadInput(f) {
  const element = f.body.append(new Input({ id: 'file1', type: 'file' }));
  element.hidden = true; element.files = [];
  return element;
}
function exportModal(f, options = {}) {
  const modal = f.body.append(new Element('div', { class: 'ant-modal' }));
  modal.append(new Element('div', { class: 'ant-modal-title' }, '选择简历模板'));
  const body = modal.append(new Element('div', { class: 'ant-modal-body' }));
  const tile = body.append(new Element('div', { style: 'border: 3px solid blue' }));
  tile.append(new Element('span', {}, '✓'), new Element('span', {}, '行政总裁'));
  const footer = modal.append(new Element('div', { class: 'ant-modal-footer' }));
  const button = footer.append(new Element('button', { class: 'ant-btn ant-btn-primary' }, '导出简历'));
  const sequence = [];
  tile.onClick = () => sequence.push('template');
  button.onClick = () => { sequence.push('export'); if (!options.staysOpen) f.later(() => { modal.hidden = true; }); };
  return { modal, body, tile, footer, button, sequence };
}

await check('resumeOpen navigates only to the fixed same-origin route from a whitelisted page', async () => {
  const f = fixture('register');
  assert.deepEqual(await f.run('resumeOpen'), { ok: true, value: { navigating: true } });
  assert.deepEqual(f.assignments, ['/jixun/Interest/Interest#/resume1']);
  const ready = fixture('resume');
  assert.deepEqual(await ready.run('resumeOpen'), { ok: true, value: { ready: true } });
  assert.deepEqual(ready.assignments, []);
  const wrong = fixture('unknown');
  await fails(wrong, 'resumeOpen', {}, 'UNKNOWN_ROUTE');
  await fails(wrong, 'startStep', {}, 'UNKNOWN_ROUTE');
  assert.deepEqual(wrong.assignments, []);
  for (const path of ['/jixun/Account/Default', '/jixun/UserInfo/BindWx', '/jixun/UserInfo/EditUserInfo']) {
    const home = fixture('resume'); home.context.location.pathname = path;
    assert.equal((await home.run('resumeOpen')).value.navigating, true);
  }
});

await check('all resume operations enforce origin, top-level, route and step guards without mutation', async () => {
  const ops = ['resumeOpen', 'jobFill', 'resumeState', 'attachResume', 'aiOptimize', 'resumeSave', 'exportOpen', 'exportChoose', 'goHome', 'logout'];
  for (const op of ops) {
    const f = fixture('resume');
    f.context.location.origin = 'https://other.invalid';
    await fails(f, op, {}, 'ORIGIN_NOT_ALLOWED');
    f.context.location.origin = 'https://swpu.careersky.cn'; f.context.top = {};
    await fails(f, op, {}, 'TOP_LEVEL_REQUIRED');
    vm.runInContext('globalThis.top = globalThis;', f.context); f.context.location.pathname = '/jixun/uninspected';
    await fails(f, op, {}, 'UNKNOWN_ROUTE');
    assert.equal(totalClicks(f), 0); assert.deepEqual(f.assignments, []);
  }
  const wrong = fixture('register');
  for (const op of ['jobFill', 'attachResume', 'aiOptimize', 'resumeSave', 'exportOpen', 'exportChoose']) await fails(wrong, op, {}, 'WRONG_STEP');
  const step = fixture('resume'); step.context.location.hash = '#/resume2';
  await fails(step, 'jobFill', {}, 'WRONG_STEP'); await fails(step, 'aiOptimize', {}, 'WRONG_STEP');
  assert.equal(totalClicks(step), 0);
});

await check('jobFill preserves original multiline text through native input/change before one next click', async () => {
  const f = fixture('resume');
  const args = { jobTitle: '  合成岗位  ', responsibilities: '合成职责\n第二行  ', requirements: '合成要求\n第二行' };
  f.nodes.next.onClick = () => {
    for (const key of Object.keys(args)) assert.equal(f.nodes[key].reactValue, args[key]);
  };
  assert.deepEqual(await f.run('jobFill', args), { ok: true, value: { dispatched: true } });
  for (const key of Object.keys(args)) {
    assert.equal(f.nodes[key].value, args[key]);
    assert.deepEqual(f.nodes[key].events, ['focus', 'input', 'change', 'blur']);
  }
  assert.equal(f.nodes.next.clicks, 1);
  const duplicate = fixture('resume'); duplicate.body.append(new Element('button', {}, '下一步'));
  await fails(duplicate, 'jobFill', args, 'CONTROL_AMBIGUOUS');
  assert.equal(duplicate.nodes.jobTitle.value, ''); assert.equal(duplicate.nodes.next.clicks, 0);
  const reset = fixture('resume');
  reset.nodes.requirements.onEvent = (event) => { if (event.type === 'change') reset.nodes.duties.value = ''; };
  await fails(reset, 'jobFill', args, 'READBACK_FAILED'); assert.equal(reset.nodes.next.clicks, 0);
  const switched = fixture('resume');
  switched.nodes.duties.onEvent = () => { switched.context.location.hash = '#/resume2'; };
  await fails(switched, 'jobFill', args, 'WRONG_STEP'); assert.equal(switched.nodes.next.clicks, 0);
  const rerender = fixture('resume');
  rerender.nodes.requirements.onEvent = (event) => {
    if (event.type !== 'change') return;
    const old = rerender.nodes.duties;
    rerender.body.children.splice(rerender.body.children.indexOf(old), 1); old.parentElement = null;
    const replacement = rerender.body.append(new Input({ placeholder: '请在此粘贴岗位职责' })); replacement.tagName = 'TEXTAREA';
  };
  await fails(rerender, 'jobFill', args, 'READBACK_FAILED'); assert.equal(rerender.nodes.next.clicks, 0);
});

await check('resumeState is fixed-key read-only state and parses active/current steps without inferring from hash', async () => {
  const f = fixture('resume');
  const steps = f.body.append(new Element('div', { class: 'steps' }));
  for (let index = 1; index <= 5; index += 1) {
    const item = steps.append(new Element('div', { class: index === 3 ? 'step-item active' : 'step-item' }));
    item.append(new Element('span', {}, String(index)), new Element('span', {}, '步骤'));
  }
  const file = uploadInput(f);
  const warning = f.body.append(new Element('div', { class: 'ant-modal' }, '请先上传或完善简历'));
  const modal = exportModal(f);
  assert.deepEqual(await f.run('resumeState'), { ok: true, value: {
    route: '/jixun/Interest/Interest', hash: '#/resume1', step: 3, uploadModal: true,
    fileInputPresent: true, jobStepReady: true, exportModal: true, loggedOut: false, parsed: true
  } });
  assert.equal(totalClicks(f), 0); assert.deepEqual(f.nodes.jobTitle.events, []);
  warning.hidden = true; modal.modal.hidden = true;
  assert.equal((await f.run('resumeState')).value.uploadModal, false);
  file.hidden = false; assert.equal((await f.run('resumeState')).value.uploadModal, true);
  steps.children[2].attrs.class = 'step-item'; steps.children[4].attrs.class = 'step-current';
  assert.equal((await f.run('resumeState')).value.step, 5);
  steps.children[1].attrs.class = 'step-active';
  assert.equal((await f.run('resumeState')).value.step, null);
  const login = fixture();
  assert.equal((await login.run('resumeState')).value.loggedOut, true);
  assert.equal((await login.run('resumeState')).value.step, null);
});

await check('attachResume assigns a synthetic docx File and bubbles input/change with exact size readback', async () => {
  const f = fixture('resume'); const input = uploadInput(f);
  const bubbleEvents = [];
  input.onEvent = (event) => bubbleEvents.push([event.type, event.bubbles]);
  const binary = Buffer.from([80, 75, 3, 4, 0, 255]);
  const args = { studentId: sample().studentId, resumeBase64: binary.toString('base64') };
  const result = await f.run('attachResume', args);
  assert.deepEqual(result, { ok: true, value: { attached: true, size: binary.length } });
  assert.equal(input.files.length, 1); assert.equal(input.files[0].name === `${args.studentId}.docx`, true);
  assert.equal(input.files[0].type, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  assert.deepEqual(input.events, ['input', 'change']); assert.equal(f.nodes.upload.clicks, 0);
  assert.deepEqual(bubbleEvents, [['input', true], ['change', true]]);
  assert.equal(JSON.stringify(result).includes(args.resumeBase64), false);
  const lazy = fixture('resume'); lazy.nodes.upload.onClick = () => lazy.later(() => uploadInput(lazy), 100);
  assert.deepEqual(await lazy.run('attachResume', args), { ok: true, value: { attached: true, size: binary.length } });
  assert.equal(lazy.nodes.upload.clicks, 1);
});

await check('attachResume rejects excess/invalid data, absent input, duplicate upload and mismatched readback without retry', async () => {
  const args = { studentId: sample().studentId, resumeBase64: 'UEsDBA==' };
  const big = fixture('resume');
  await fails(big, 'attachResume', { ...args, resumeBase64: 'A'.repeat(34 * 1024 * 1024 + 1) }, 'RESUME_TOO_LARGE');
  assert.equal(big.nodes.upload.clicks, 0);
  for (const base64 of ['???=', 'a', '', 'UEs=bad=']) {
    const invalid = fixture('resume');
    const result = await invalid.run('attachResume', { ...args, resumeBase64: base64 });
    assert.equal(result.ok, false); assert.equal(['INVALID_ARGUMENTS', 'INVALID_RESUME_BASE64'].includes(result.code), true);
    assert.equal(invalid.nodes.upload.clicks, 0);
  }
  const missing = fixture('resume');
  await fails(missing, 'attachResume', args, 'UPLOAD_INPUT_NOT_FOUND'); assert.equal(missing.nodes.upload.clicks, 1);
  const duplicate = fixture('resume'); duplicate.body.append(new Element('button', {}, '上传简历'));
  duplicate.nodes.upload.onClick = () => duplicate.later(() => uploadInput(duplicate), 100);
  assert.deepEqual(await duplicate.run('attachResume', args), { ok: true, value: { attached: true, size: 4 } });
  assert.equal(duplicate.nodes.upload.clicks, 1);
  const twin = fixture('resume'); uploadInput(twin); const visibleTwin = uploadInput(twin); visibleTwin.hidden = false;
  assert.deepEqual(await twin.run('attachResume', args), { ok: true, value: { attached: true, size: 4 } });
  assert.equal(visibleTwin.files.length, 1);
  const reset = fixture('resume'); const resetInput = uploadInput(reset);
  resetInput.onEvent = (event) => { if (event.type === 'change') resetInput.files = []; };
  await fails(reset, 'attachResume', args, 'ATTACH_READBACK_FAILED');
  assert.deepEqual(resetInput.events, ['input', 'change']); assert.equal(reset.nodes.upload.clicks, 0);
  const changedName = fixture('resume'); const named = uploadInput(changedName);
  named.onEvent = () => { named.files = [{ name: 'wrong.docx', size: 4 }]; };
  await fails(changedName, 'attachResume', args, 'ATTACH_READBACK_FAILED');
});

await check('AI, save and export buttons dispatch once, normalize spaced Chinese and reject duplicates', async () => {
  for (const [op, key, text] of [['aiOptimize', 'ai', 'ai简历优化'], ['resumeSave', 'save', '保 存'], ['exportOpen', 'export', '导 出']]) {
    const f = fixture('resume'); f.context.location.hash = '#/resume3';
    assert.deepEqual(await f.run(op), { ok: true, value: { dispatched: true } });
    assert.equal(f.nodes[key].clicks, 1);
    const duplicate = fixture('resume'); duplicate.context.location.hash = '#/resume3';
    duplicate.body.append(new Element('button', {}, text));
    await fails(duplicate, op, {}, 'CONTROL_AMBIGUOUS'); assert.equal(duplicate.nodes[key].clicks, 0);
  }
});

await check('exportChoose clicks exact template before primary footer and proves modal closure only', async () => {
  const f = fixture('resume'); const modal = exportModal(f);
  assert.deepEqual(await f.run('exportChoose', '行政总裁'), { ok: true, value: { dispatched: true } });
  assert.deepEqual(modal.sequence, ['template', 'export']);
  assert.equal(modal.tile.clicks, 1); assert.equal(modal.button.clicks, 1); assert.equal(modal.modal.hidden, true);
  const object = fixture('resume'); exportModal(object);
  assert.equal((await object.run('exportChoose', { template: '行政总裁' })).ok, true);
  const missing = fixture('resume');
  await fails(missing, 'exportChoose', '行政总裁', 'EXPORT_MODAL_NOT_OPEN');
  const unopened = fixture('resume');
  assert.equal((await unopened.run('exportOpen')).ok, true);
  await fails(unopened, 'exportChoose', '行政总裁', 'EXPORT_MODAL_NOT_OPEN');
  assert.equal(unopened.nodes.export.clicks, 1);
  const stalled = fixture('resume'); const stays = exportModal(stalled, { staysOpen: true });
  await fails(stalled, 'exportChoose', '行政总裁', 'EXPORT_MODAL_NOT_CLOSED');
  assert.equal(stays.tile.clicks, 1); assert.equal(stays.button.clicks, 1);
  const wrong = fixture('resume'); const wrongModal = exportModal(wrong);
  await fails(wrong, 'exportChoose', '未知模板', 'UNSUPPORTED_TEMPLATE'); assert.deepEqual(wrongModal.sequence, []);
  const duplicate = fixture('resume'); const first = exportModal(duplicate); exportModal(duplicate);
  // The newest copy is used; the stale one keeps the dialog open, so closure check fails.
  await fails(duplicate, 'exportChoose', '行政总裁', 'EXPORT_MODAL_NOT_CLOSED'); assert.deepEqual(first.sequence, []);
});

await check('goHome navigates to the fixed account home and logout hovers in order before hidden JS-bound exit click', async () => {
  const f = fixture('resume');
  f.body.append(new Element('a', { href: 'https://other.invalid/' }, '首页'));
  assert.deepEqual(await f.run('goHome'), { ok: true, value: { dispatched: true } });
  assert.deepEqual(f.assignments, ['/jixun/Account/Default']);
  assert.equal(f.nodes.home.clicks, 0);
  const sequence = [];
  f.nodes.home.onEvent = (event) => sequence.push([event.type, event.bubbles]);
  f.nodes.exit.onClick = () => { sequence.push(['exit']); f.context.location.pathname = '/jixun/Account/signIn'; };
  assert.deepEqual(await f.run('logout'), { ok: true, value: { dispatched: true } });
  assert.deepEqual(sequence, [['mouseover', true], ['mouseenter', false], ['exit']]);
  assert.equal(f.nodes.exit.clicks, 1); assert.equal(f.nodes.exit.hidden, true);
  assert.equal((await f.run('resumeState')).value.loggedOut, true);
  const duplicate = fixture('resume'); duplicate.body.append(new Element('a', {}, '首页'));
  assert.deepEqual(await duplicate.run('goHome'), { ok: true, value: { dispatched: true } });
  assert.deepEqual(duplicate.assignments, ['/jixun/Account/Default']);
  assert.equal(duplicate.nodes.home.clicks, 0);
  const duplicateExit = fixture('resume'); const extraExit = duplicateExit.body.append(new Element('a', {}, '退出'));
  assert.deepEqual(await duplicateExit.run('logout'), { ok: true, value: { dispatched: true } });
  assert.equal(extraExit.clicks, 1);
});

console.log(`${passed} page-operation synthetic checks passed`);
