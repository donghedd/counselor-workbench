/* DOM-only, isolated-world entry point. Keep every dependency inside this function:
 * chrome.scripting.executeScript serializes the function, not its outer scope.
 * No network, framework internals, challenge extraction, or automatic retries. */
globalThis.CareerSkyPageOperation = async function (op, args) {
  'use strict';
  // Only errors created by this invocation may supply a public code.
  const failures = new WeakSet();
  const fail = (code, detail) => {
    const error = { pageOperationCode: code };
    if (detail !== undefined) error.pageOperationDetail = String(detail).slice(0, 60);
    failures.add(error);
    throw error;
  };
  const norm = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  const list = (root, selector) => Array.from(root.querySelectorAll(selector));
  const visible = (element) => {
    if (!element || !element.isConnected || element.hidden || !element.getClientRects().length) return false;
    const style = globalThis.getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse';
  };
  const unique = (elements, code) => {
    if (elements.length !== 1) fail(code || 'DOM_AMBIGUOUS');
    return elements[0];
  };
  const one = (selector, root = document) => unique(list(root, selector).filter(visible));
  const usable = (element) => {
    if (!element.isConnected || element.disabled || element.getAttribute('aria-disabled') === 'true') fail('CONTROL_DISABLED');
    return element;
  };
  const textButton = (text) => usable(unique(list(document, 'button').filter((element) =>
    visible(element) && norm(element.textContent) === text), 'BUTTON_AMBIGUOUS'));
  const submitButton = () => usable(unique(list(document, 'button.ant-btn-primary.ant-btn-lg, button.ant-btn-primary-lg').filter((element) =>
    visible(element) && norm(element.textContent).replace(/\s/g, '') === '提交'), 'BUTTON_AMBIGUOUS'));
  const click = (element) => { usable(element); element.click(); };
  const event = (element, name) => element.dispatchEvent(new Event(name, { bubbles: true }));
  const input = (selector) => one(selector);
  const fieldNames = {
    register_Identity: 'studentId', register_RealName: 'name', register_Password: 'password',
    register_rePassword: 'confirmation', register_Gender: 'gender', register_Birthday: 'birthDate',
    register_EduLevelId: 'education', register_MajorTypeId: 'majorType', register_Grade: 'grade',
    register_DepartmentId: 'department', register_SpecialtyId: 'major', register_ClassId: 'classSelection'
  };
  const labelControl = (names) => {
    const labels = list(document, 'label[for]').filter((label) =>
      visible(label) && names.includes(norm(label.textContent).replace(/[：:]$/, '').trim()));
    const label = unique(labels, 'FIELD_AMBIGUOUS');
    const id = label.getAttribute('for');
    return unique(list(document, '[id]').filter((element) => element.id === id), 'FIELD_AMBIGUOUS');
  };
  const phoneControl = () => {
    const element = visibleInput('#register_Telphone');
    if (element.tagName !== 'INPUT' || !visible(element)) fail('FIELD_AMBIGUOUS');
    return element;
  };
  const selectionRoot = (control) => {
    const root = control.closest('.ant-select');
    if (!root || !visible(root)) fail('SELECT_NOT_INSPECTED');
    return root;
  };
  const selectionValue = (root) => {
    const items = list(root, '.ant-select-selection-item').filter(visible);
    if (items.length !== 1) return null;
    return norm(items[0].getAttribute('title') || items[0].textContent);
  };
  const phoneVerified = () => list(document, 'span, label, button, div, a').some((element) =>
    visible(element) && element.children.length === 0 && norm(element.textContent) === '手机已验证');
  const account = () => input('#register_Name');
  const student = () => {
    if (!args || typeof args.studentId !== 'string' || !/^\d+$/.test(args.studentId)) fail('INVALID_ARGUMENTS');
    return args.studentId;
  };
  const requireRegister = () => {
    requireRoute();
    if (routeOf(location.pathname) !== '/jixun/UserInfo/RegisterUser') fail('WRONG_PAGE');
    const element = account();
    if (!element.disabled) fail('ACCOUNT_NOT_LOCKED');
    if (element.value !== student()) fail('ACCOUNT_MISMATCH');
  };
  const requireLogin = () => {
    if (routeOf(location.pathname) !== '/jixun/Account/signIn') fail('WRONG_PAGE');
    requireRoute();
  };
  const loginAccount = () => input('input[placeholder="用户名/学号"]');
  const requireLoginAccount = () => {
    requireLogin();
    if (loginAccount().value !== student()) fail('ACCOUNT_MISMATCH');
  };
  const write = (element, value, guard) => {
    guard();
    usable(element);
    if (element.readOnly || typeof value !== 'string') fail('FIELD_NOT_EDITABLE');
    const proto = element.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    element.focus();
    guard();
    setter.call(element, value);
    event(element, 'input');
    guard();
    event(element, 'change');
    guard();
    element.blur();
    guard();
    if (element.value !== value) fail('READBACK_FAILED');
  };
  const requiredStrings = (names) => {
    for (const name of names) {
      if (!args || typeof args[name] !== 'string' || !args[name].trim()) fail('INVALID_ARGUMENTS');
    }
  };
  const genderRadio = () => {
    if (args.gender !== '男' && args.gender !== '女') fail('INVALID_ARGUMENTS');
    const label = unique(list(document, '.ant-radio-wrapper').filter((element) =>
      visible(element) && norm(element.textContent) === args.gender), 'GENDER_AMBIGUOUS');
    return { label, radio: unique(list(label, 'input[type="radio"]'), 'GENDER_AMBIGUOUS') };
  };
  // The register form can briefly contain two copies of the same control while
  // React re-renders; read the most recently mounted visible one instead of
  // failing with DOM_AMBIGUOUS.
  const visibleInput = (selector) => {
    const matches = list(document, selector).filter(visible);
    if (!matches.length) fail('DOM_AMBIGUOUS');
    return matches[matches.length - 1];
  };
  const basicControls = () => ({
    studentId: visibleInput('#register_Identity'), name: visibleInput('#register_RealName'),
    password: visibleInput('#register_Password'), confirmation: visibleInput('#register_rePassword'), phone: phoneControl()
  });
  // React often mounts the form in two passes right after navigation: a control
  // can be duplicated or not yet in the DOM for a moment. Wait briefly for a
  // unique, visible control instead of failing the whole batch.
  const waitControls = async (selectors, timeout = 6000) => {
    const deadline = Date.now() + timeout;
    for (;;) {
      const counts = selectors.map((selector) => list(document, selector).filter(visible).length);
      if (counts.every((count) => count >= 1)) return;
      if (Date.now() >= deadline) fail('FIELD_AMBIGUOUS');
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  };
  const baseSelectors = ['#register_Identity', '#register_RealName', '#register_Password',
    '#register_rePassword', '#register_Telphone'];

  const checkBasics = () => {
    requiredStrings(['name', 'password', 'confirmation', 'gender', 'phone']);
    if (args.password !== args.confirmation) fail('CONFIRMATION_MISMATCH');
    const controls = basicControls();
    for (const name of Object.keys(controls)) {
      if (controls[name].value !== args[name]) fail('READBACK_FAILED');
    }
    if (!genderRadio().radio.checked) fail('READBACK_FAILED');
  };
  const dateMatches = () => {
    // 出生日期在网页上不是必填；空值表示不校验该字段。
    if (typeof args.birthDate !== 'string' || !args.birthDate.trim()) return;
    requiredStrings(['birthDate']);
    if (input('#register_Birthday').value !== args.birthDate) fail('BIRTH_DATE_FAILED');
  };
  const setBirthDate = async () => {
    requiredStrings(['birthDate']);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(args.birthDate)) fail('INVALID_BIRTH_DATE');
    const [year, month, day] = args.birthDate.split('-').map(Number);
    const parsed = new Date(`${args.birthDate}T00:00:00`);
    const today = new Date();
    if (year < 1 || !Number.isFinite(parsed.getTime()) || parsed.getFullYear() !== year ||
      parsed.getMonth() + 1 !== month || parsed.getDate() !== day || parsed.getTime() > today.getTime()) fail('INVALID_BIRTH_DATE');
    requireRegister();
    const field = input('#register_Birthday');
    if (!field.readOnly) fail('DATE_PICKER_NOT_INSPECTED');
    if (field.value === args.birthDate) return;
    const preserveSafetyFailure = (error) => {
      if (error && failures.has(error) && ['ACCOUNT_MISMATCH', 'ACCOUNT_NOT_LOCKED', 'WRONG_PAGE',
        'TOP_LEVEL_REQUIRED', 'ORIGIN_NOT_ALLOWED', 'UNKNOWN_ROUTE'].includes(error.pageOperationCode)) throw error;
    };
    // The inspected picker accepts a real edit + Enter despite its readonly
    // input attribute. Never change that attribute or touch hidden controls.
    try {
      requireRegister();
      usable(field);
      field.focus();
      requireRegister();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, args.birthDate);
      event(field, 'input');
      requireRegister();
      for (const type of ['keydown', 'keypress', 'keyup']) {
        field.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        requireRegister();
      }
      field.blur();
      await wait();
      requireRegister();
      if (input('#register_Birthday').value === args.birthDate) return;
    } catch (error) { preserveSafetyFailure(error); }
    try {
    const deadline = Date.now() + 15000;
    const state = () => {
      const menus = list(document, '.ant-picker-dropdown').filter((element) =>
        visible(element) && !element.classList.contains('ant-picker-dropdown-hidden'));
      if (!menus.length) return null;
      const menu = unique(menus, 'DATE_PICKER_AMBIGUOUS');
      const yearText = norm(one('.ant-picker-year-btn', menu).textContent);
      const monthText = norm(one('.ant-picker-month-btn', menu).textContent);
      if (!/^\d{1,4}年$/.test(yearText) || !/^\d{1,2}月$/.test(monthText)) fail('DATE_PICKER_NOT_INSPECTED');
      const current = { menu, year: Number(yearText.slice(0, -1)), month: Number(monthText.slice(0, -1)) };
      if (current.year < 1 || current.month < 1 || current.month > 12) fail('DATE_PICKER_NOT_INSPECTED');
      return current;
    };
    const until = async (read) => {
      // Also bound polls, so even a nonadvancing clock cannot make this unbounded.
      for (let poll = 0; poll < 301; poll += 1) {
        requireRegister();
        if (Date.now() >= deadline) fail('DATE_PICKER_TIMEOUT');
        const result = read();
        if (result) return result;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      fail('DATE_PICKER_TIMEOUT');
    };
    click(field);
    let current = await until(state);
    if (Math.abs(current.year - year) > 120) fail('DATE_NAVIGATION_LIMIT');
    const step = async (selector, nextYear, nextMonth) => {
      requireRegister();
      if (Date.now() >= deadline) fail('DATE_PICKER_TIMEOUT');
      click(one(selector, current.menu));
      current = await until(() => {
        const next = state();
        return next && next.year === nextYear && next.month === nextMonth ? next : null;
      });
    };
    for (let jumps = 0; current.year !== year; jumps += 1) {
      if (jumps >= 120) fail('DATE_NAVIGATION_LIMIT');
      const direction = current.year > year ? -1 : 1;
      await step(direction < 0 ? '.ant-picker-header-super-prev-btn' : '.ant-picker-header-super-next-btn',
        current.year + direction, current.month);
    }
    for (let jumps = 0; current.month !== month; jumps += 1) {
      if (jumps >= 11) fail('DATE_NAVIGATION_LIMIT');
      const direction = current.month > month ? -1 : 1;
      await step(direction < 0 ? '.ant-picker-header-prev-btn' : '.ant-picker-header-next-btn', year, current.month + direction);
    }
    requireRegister();
    const cell = unique(list(current.menu, 'td.ant-picker-cell').filter((element) =>
      visible(element) && element.getAttribute('title') === args.birthDate &&
      element.classList.contains('ant-picker-cell-in-view')), 'DATE_CELL_AMBIGUOUS');
    if (cell.classList.contains('ant-picker-cell-disabled')) fail('DATE_DISABLED');
    usable(cell);
    click(one('.ant-picker-cell-inner', cell));
    await until(() => input('#register_Birthday').value === args.birthDate);
    requireRegister();
    dateMatches();
    } catch (error) {
      preserveSafetyFailure(error);
      fail('BIRTH_DATE_FAILED');
    }
  };
  const wait = () => new Promise((resolve) => setTimeout(resolve, 30));
  const popup = (root, cascader = false) => {
    const selector = cascader ? '.ant-cascader-dropdown' : '.ant-select-dropdown';
    const combos = list(root, '[role="combobox"]');
    const ids = [];
    for (const combo of combos) {
      const controls = combo.getAttribute('aria-controls');
      if (controls) ids.push(...controls.split(/\s+/));
    }
    const related = [];
    for (const element of list(document, '[id]')) {
      if (!ids.includes(element.id)) continue;
      const ancestor = element.closest(selector);
      if (ancestor && visible(ancestor) && !related.includes(ancestor)) related.push(ancestor);
    }
    if (related.length) return unique(related, 'POPUP_AMBIGUOUS');
    return unique(list(document, selector).filter(visible), 'POPUP_AMBIGUOUS');
  };
  // Ant keeps a closing popup mounted for one animation frame, so a strict
  // "exactly one visible" check can trip at the moment a select opens. Wait
  // briefly for exactly one popup that actually contains options.
  const popupReady = (menu, cascader) => cascader
    ? list(menu, '.ant-cascader-menu').length > 0
    : list(menu, '.ant-select-item-option').length > 0;
  const openSelect = async (root, cascader = false) => {
    requireRegister();
    // Ant Design opens on mousedown; a bare click() does not open the menu.
    const selectorElement = usable(one('.ant-select-selector', root));
    // The field can sit below the fold; a dropdown opened off-screen clips its
    // item rects and makes later clicks miss. Centre it first.
    if (typeof selectorElement.scrollIntoView === 'function') selectorElement.scrollIntoView({ block: 'center' });
    selectorElement.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    selectorElement.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    click(selectorElement);
    const selector = cascader ? '.ant-cascader-dropdown' : '.ant-select-dropdown';
    const started = Date.now();
    for (;;) {
      requireRegister();
      const combos = list(root, '[role="combobox"]');
      const ids = [];
      for (const combo of combos) {
        const controls = combo.getAttribute('aria-controls');
        if (controls) ids.push(...controls.split(/\s+/));
      }
      const related = [];
      for (const element of list(document, '[id]')) {
        if (!ids.includes(element.id)) continue;
        const ancestor = element.closest(selector);
        if (ancestor && visible(ancestor) && !related.includes(ancestor)) related.push(ancestor);
      }
      const pool = related.length ? related : list(document, selector).filter(visible);
      const ready = pool.filter((menu) => popupReady(menu, cascader));
      if (ready.length === 1) return ready[0];
      if (Date.now() - started > 2500) fail(ready.length ? 'POPUP_AMBIGUOUS' : 'POPUP_CLOSED');
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
  };
  const enabledOption = (element) => element.getAttribute('aria-disabled') !== 'true' &&
    !element.classList.contains('ant-select-item-option-disabled') &&
    !element.classList.contains('ant-cascader-menu-item-disabled');
  const selectOption = async (root, expected, uniqueOnly = false) => {
    const started = Date.now();
    const menu = await openSelect(root);
    const holders = list(menu, '.rc-virtual-list-holder').filter(visible);
    if (holders.length > 1) fail('POPUP_AMBIGUOUS');
    const holder = holders[0];
    if (holder && holder.scrollTop !== 0) {
      holder.scrollTop = 0;
      event(holder, 'scroll');
      await wait();
    }
    const choices = new Map();
    let target = null;
    for (let screen = 0; screen < 40; screen += 1) {
      requireRegister();
      if (Date.now() - started > 5000) fail('SELECT_TIMEOUT');
      if (!visible(menu)) fail('POPUP_CLOSED');
      const options = list(menu, '.ant-select-item-option').filter((element) => visible(element) && enabledOption(element));
      const matches = [];
      for (const option of options) {
        const title = option.getAttribute('title');
        if (uniqueOnly) {
          const key = option.getAttribute('data-value') || option.id || title || norm(option.textContent);
          if (!key) fail('CLASS_AMBIGUOUS');
          if (choices.has(key) && choices.get(key) !== option && options.filter((item) =>
            (item.getAttribute('data-value') || item.id || item.getAttribute('title') || norm(item.textContent)) === key).length > 1) fail('CLASS_AMBIGUOUS');
          choices.set(key, option);
          if (choices.size > 1) fail('CLASS_AMBIGUOUS');
          target = option;
        } else if (title === expected) matches.push(option);
      }
      if (!uniqueOnly && matches.length) {
        target = unique(matches, 'OPTION_AMBIGUOUS');
        break;
      }
      if (!holder || holder.scrollTop + holder.clientHeight >= holder.scrollHeight) break;
      const before = holder.scrollTop;
      holder.scrollTop += 250;
      event(holder, 'scroll');
      await wait();
      if (holder.scrollTop === before) fail('SELECT_SCROLL_STALLED');
      if (screen === 39) fail('SELECT_LIMIT');
    }
    if (!target) fail(uniqueOnly ? 'CLASS_AMBIGUOUS' : 'OPTION_NOT_FOUND');
    requireRegister();
    if (!visible(target)) fail('OPTION_NOT_FOUND');
    const result = uniqueOnly ? norm(target.getAttribute('title') || target.textContent) : expected;
    click(target);
    await wait();
    requireRegister();
    if (selectionValue(root) !== result) fail('READBACK_FAILED');
    return result;
  };
  const menuScroller = (menu) => list(menu, '.rc-virtual-list-holder').filter(visible)[0] || menu;
  // The cascader list is long and virtualised: scroll every plausible container
  // (holder / menu / dropdown) until the exact label is rendered, then click it.
  const cascadeTargets = (menu) => {
    const targets = [];
    const push = (element) => { if (element && !targets.includes(element)) targets.push(element); };
    for (const selector of ['.rc-virtual-list-holder', '.rc-virtual-list', '.ant-cascader-menu', '.ant-cascader-menus']) {
      for (const element of list(menu, selector)) push(element);
    }
    push(menu);
    return targets;
  };
  const cascadeScroll = async (menu, delta) => {
    let moved = false;
    for (const target of cascadeTargets(menu)) {
      const before = target.scrollTop || 0;
      const max = Math.max(0, (target.scrollHeight || 0) - (target.clientHeight || 0));
      if (max <= 0) continue;
      target.scrollTop = Math.min(max, Math.max(0, before + delta));
      event(target, 'scroll');
      if ((target.scrollTop || 0) !== before) moved = true;
    }
    if (!moved) {
      // Some virtual lists only follow real wheel input.
      const target = cascadeTargets(menu)[0] || menu;
      target.dispatchEvent(new WheelEvent('wheel', { deltaY: delta, bubbles: true, cancelable: true }));
    }
    await wait();
    return moved;
  };
  const cascadeMatches = (menu, label) => {
    const matches = [];
    for (const item of list(menu, '.ant-cascader-menu-item')) {
      if (!visible(item) || !enabledOption(item)) continue;
      const values = [item.getAttribute('title')];
      for (const content of list(item, '.ant-cascader-menu-item-content')) {
        values.push(content.getAttribute('title'), content.textContent);
      }
      if (values.map(norm).filter(Boolean).includes(label)) matches.push(item);
    }
    return matches;
  };
  const cascadeItem = async (menu, label, deadline) => {
    for (const target of cascadeTargets(menu)) {
      if (target.scrollTop) { target.scrollTop = 0; event(target, 'scroll'); }
    }
    await wait();
    for (let screen = 0; screen < 60; screen += 1) {
      requireRegister();
      if (Date.now() > deadline) fail('CASCADE_TIMEOUT', `item:${label.length}`);
      const matches = cascadeMatches(menu, label);
      if (matches.length > 1) fail('OPTION_AMBIGUOUS', `cascade:${label.length}:${matches.length}`);
      if (matches.length === 1) return matches[0];
      const moved = await cascadeScroll(menu, Math.max(80, Math.round((menu.clientHeight || 240) * 0.6)));
      const atBottom = cascadeTargets(menu).every((target) =>
        !target.scrollHeight || target.scrollTop + target.clientHeight >= target.scrollHeight - 1);
      if (!moved && atBottom) break;
    }
    fail('OPTION_NOT_FOUND', `cascade:${label.length}`);
  };
  const cascadeMenus = (menu) => list(menu, '.ant-cascader-menu').filter(visible);
  const waitCascadeMenus = async (menu, count, deadline) => {
    for (;;) {
      requireRegister();
      const menus = cascadeMenus(menu);
      if (menus.length === count) return menus;
      if (menus.length > count) fail('CASCADE_AMBIGUOUS', `menus:${menus.length}:${count}`);
      if (Date.now() > deadline) fail('CASCADE_TIMEOUT', `menus:${menus.length}:${count}`);
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
  };
  // rc-cascader expands a level on pointer activation; send the full mouse
  // sequence before the click so the React handler always runs.
  const cascadeClick = (item) => {
    const target = item.closest('.ant-cascader-menu-item') || item;
    for (const name of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      target.dispatchEvent(new MouseEvent(name, { bubbles: true, cancelable: true, view: globalThis }));
    }
    click(target);
  };
  const majorPath = async (root) => {
    const deadline = Date.now() + 10000;
    const menu = await openSelect(root, true);
    const path = ['工学', '计算机类'];
    for (let index = 0; index < path.length; index += 1) {
      requireRegister();
      const menus = await waitCascadeMenus(menu, index + 1, deadline);
      const item = await cascadeItem(menus[index], path[index], deadline);
      if (typeof item.scrollIntoView === 'function') item.scrollIntoView({ block: 'center' });
      cascadeClick(item);
      await new Promise((resolve) => setTimeout(resolve, 150));
      if (index < path.length - 1 && cascadeMenus(menu).length === index + 1) {
        // A virtualised row can be recycled between lookup and click: retry once.
        const again = await cascadeItem(menus[index], path[index], deadline);
        if (typeof again.scrollIntoView === 'function') again.scrollIntoView({ block: 'center' });
        cascadeClick(again);
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
    }
    requireRegister();
    if (norm(selectionValue(root)).split('/').map(norm).join(' / ') !== '工学 / 计算机类') fail('READBACK_FAILED', 'cascade-readback');
  };
  const selectionControls = () => {
    const grade = input('#register_Grade');
    if (!grade.readOnly && !grade.disabled) fail('GRADE_NOT_LOCKED');
    return {
      education: selectionRoot(input('#register_EduLevelId')),
      majorType: selectionRoot(input('#register_MajorTypeId')),
      department: selectionRoot(input('#register_DepartmentId')),
      major: selectionRoot(input('#register_SpecialtyId')),
      grade
    };
  };
  // 班级控件只有在选定专业后才渲染，必须延迟解析。
  const classControl = () => {
    const direct = list(document, '#register_Class').filter(visible);
    if (direct.length === 1) return selectionRoot(direct[0]);
    return selectionRoot(labelControl(['班级']));
  };
  const waitClassControl = async (timeout = 8000) => {
    const deadline = Date.now() + timeout;
    for (;;) {
      try { return classControl(); } catch (error) {
        if (!failures.has(error) || error.pageOperationCode !== 'FIELD_AMBIGUOUS') throw error;
      }
      if (Date.now() >= deadline) fail('FIELD_AMBIGUOUS');
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  };
  const allowedRoutes = [
    '/jixun/Account/signIn', '/jixun/UserInfo/RegisterUser', '/jixun/Interest/Interest',
    '/jixun/Account/Default', '/jixun/UserInfo/BindWx', '/jixun/UserInfo/EditUserInfo'
  ];
  // The school links use mixed case ("/jixun/Account/default"), so match routes
  // case-insensitively and always compare the canonical spelling.
  const routeOf = (value) => {
    const lower = String(value || '').toLowerCase();
    // The school page rewrites Array.prototype.find, so scan with a plain loop.
    for (const route of allowedRoutes) {
      if (route.toLowerCase() === lower) return route;
    }
    return null;
  };
  const requireRoute = () => {
    if (globalThis.top !== globalThis.self) fail('TOP_LEVEL_REQUIRED');
    if (location.origin !== 'https://swpu.careersky.cn') fail('ORIGIN_NOT_ALLOWED');
    if (!routeOf(location.pathname)) fail('UNKNOWN_ROUTE');
  };
  const requireResume = (step) => {
    requireRoute();
    if (routeOf(location.pathname) !== '/jixun/Interest/Interest') fail('WRONG_STEP');
    const hash = String(location.hash || '');
    if (step && !hash.startsWith(`#/resume${step}`)) fail('WRONG_STEP');
  };
  const compact = (value) => norm(value).replace(/\s/g, '');
  const controlButton = (text, root = document, selector = 'button') => usable(unique(
    list(root, selector).filter((element) => visible(element) && compact(element.textContent) === text), 'CONTROL_AMBIGUOUS'));
  // Resume actions stay disabled while the page parses or saves; poll instead of
  // failing on the first disabled read.
  const waitControlButton = async (text, timeout = 30000) => {
    const deadline = Date.now() + timeout;
    for (;;) {
      requireResume();
      const matches = list(document, 'button').filter((element) => visible(element) && compact(element.textContent) === text);
      if (matches.length > 1) fail('CONTROL_AMBIGUOUS');
      const element = matches[0];
      if (element && element.isConnected && !element.disabled && element.getAttribute('aria-disabled') !== 'true') return element;
      if (Date.now() > deadline) fail(element ? 'CONTROL_DISABLED' : 'CONTROL_AMBIGUOUS');
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  };
  const jobSelectors = [
    ['jobTitle', 'input[placeholder="请输入岗位名称"]'],
    ['duties', 'textarea[placeholder="请在此粘贴岗位职责"]'],
    ['requirements', 'textarea[placeholder="请在此粘贴岗位要求"]']
  ];
  // The relay sends the field name frozen in bg.js (responsibilities); the DOM
  // map above keeps its historical short key. Accept either spelling.
  const jobArgs = () => ({ jobTitle: args.jobTitle, duties: args.responsibilities, requirements: args.requirements });
  const visibleModals = () => list(document, '.ant-modal').filter(visible);
  const exportModals = () => visibleModals().filter((modal) =>
    list(modal, '.ant-modal-title').filter(visible).some((title) => norm(title.textContent) === '选择简历模板'));
  const homeLink = () => usable(unique(list(document, 'a').filter((element) => {
    const href = element.getAttribute('href');
    return visible(element) && norm(element.textContent) === '首页' &&
      (href === null || href === '' || href === '/jixun/Account/Default');
  }), 'CONTROL_AMBIGUOUS'));
  const pollResume = async (read, timeout, code) => {
    const deadline = Date.now() + timeout;
    for (let attempt = 0; attempt <= Math.ceil(timeout / 50); attempt += 1) {
      requireResume();
      const result = read();
      if (result) return result;
      if (Date.now() >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    fail(code);
  };
  const resumeStep = () => {
    const numbers = new Set();
    for (const element of list(document, '[class]').filter(visible)) {
      if (!/(?:^|[\s_-])(?:active|current)(?:$|[\s_-])/i.test(element.getAttribute('class') || '')) continue;
      const candidates = [element, ...list(element, '*').filter(visible)];
      for (const candidate of candidates) {
        const text = norm(candidate.textContent);
        if (/^[1-5]$/.test(text)) numbers.add(Number(text));
      }
    }
    return numbers.size === 1 ? Array.from(numbers)[0] : null;
  };
  try {
    if (globalThis.top !== globalThis.self) fail('TOP_LEVEL_REQUIRED');
    if (location.origin !== 'https://swpu.careersky.cn') fail('ORIGIN_NOT_ALLOWED');
    if (!document.body || !['interactive', 'complete'].includes(document.readyState)) fail('PAGE_NOT_READY');
    if (typeof op !== 'string') fail('UNSUPPORTED_OPERATION');
    // inspect deliberately supports an unknown page as a read-only classification.
    if (op !== 'inspect' && op !== 'loginPrefill') requireRoute();
    args = args || {};
    let value;
    switch (op) {
      case 'inspect': {
        const kind = routeOf(location.pathname) === '/jixun/Account/signIn' ? 'login' :
          routeOf(location.pathname) === '/jixun/UserInfo/RegisterUser' ? 'register' : 'unknown';
        const accounts = kind === 'login' ? list(document, 'input[placeholder="用户名/学号"]').filter(visible) :
          kind === 'register' ? list(document, '#register_Name').filter(visible) : [];
        let accountId = null;
        if (accounts.length === 1 && /^\d+$/.test(accounts[0].value)) {
          const number = Number(accounts[0].value);
          if (Number.isSafeInteger(number)) accountId = number;
        }
        const flags = list(document, '.ant-alert-message, .ant-form-item-explain-error').filter(visible).map((element) => norm(element.textContent));
        const loginError = kind !== 'login' ? null : flags.includes('验证码错误') ? 'captcha' :
          flags.includes('用户名或密码错误') ? 'credentials' : null;
        const registrationErrors = [];
        if (kind === 'register') {
          for (const id of Object.keys(fieldNames)) {
            const controls = list(document, '[id]').filter((element) => element.id === id);
            if (controls.length !== 1) continue;
            const field = controls[0];
            const item = field.closest('.ant-form-item');
            if (field.getAttribute('aria-invalid') === 'true' ||
              (item && item.classList.contains('ant-form-item-has-error'))) registrationErrors.push(fieldNames[id]);
          }
          // Only the inspected registration phone field, never modal/other inputs.
          try {
            const field = phoneControl();
            const item = field.closest('.ant-form-item');
            if (field.getAttribute('aria-invalid') === 'true' ||
              (item && item.classList.contains('ant-form-item-has-error'))) registrationErrors.push('phone');
          } catch (_) { /* Unknown phone markup is not a registration error inference. */ }
        }
        let classSelection = null;
        if (kind === 'register') {
          try { classSelection = selectionValue(selectionRoot(labelControl(['班级']))); } catch (_) { /* Unknown is null. */ }
        }
        value = { pageReady: true, kind, accountId, phoneVerified: kind === 'register' && phoneVerified(), classSelection, loginError, registrationErrors };
        break;
      }
      case 'loginPrefill': {
        requireLogin();
        student();
        const user = loginAccount();
        const password = input('input[placeholder="密码"]');
        const captcha = input('input[placeholder="验证码"]');
        for (const element of [user, password, captcha]) {
          usable(element);
          if (element.readOnly) fail('FIELD_NOT_EDITABLE');
        }
        for (const element of [user, password, captcha]) write(element, '', requireLogin);
        write(user, args.studentId, requireLogin);
        requireLoginAccount();
        write(password, 'SWPU123456', requireLoginAccount);
        value = { readback: true };
        break;
      }
      case 'loginSubmit': {
        requireLoginAccount();
        const password = input('input[placeholder="密码"]');
        const captcha = input('input[placeholder="验证码"]');
        if (!password.value || !captcha.value.trim()) fail('LOGIN_FIELDS_REQUIRED');
        // The real button reads "登 录" (space inside); compare with spaces removed
        // and never accept the "扫码登录" tab.
        const button = usable(unique(list(document, 'button').filter((element) =>
          visible(element) && compact(element.textContent) === '登录'), 'BUTTON_AMBIGUOUS'));
        requireLoginAccount();
        click(button);
        value = { dispatched: true };
        break;
      }
      case 'registerBasics': {
        requireRegister();
        await waitControls(baseSelectors);
        requiredStrings(['name', 'password', 'confirmation', 'gender', 'phone']);
        if (args.password !== args.confirmation) fail('CONFIRMATION_MISMATCH');
        const controls = basicControls();
        const gender = genderRadio();
        for (const element of Object.values(controls)) {
          usable(element);
          if (element.readOnly) fail('FIELD_NOT_EDITABLE');
        }
        usable(gender.radio);
        for (const name of Object.keys(controls)) write(controls[name], args[name], requireRegister);
        requireRegister();
        if (!gender.radio.checked) click(gender.label);
        requireRegister();
        checkBasics();
        value = { readback: true };
        break;
      }
      case 'registerSelections': {
        requireRegister();
        requiredStrings(['major']);
        const controls = selectionControls();
        const grade = controls.grade.value;
        await selectOption(controls.education, '本科');
        await majorPath(controls.majorType);
        await selectOption(controls.department, '计算机与软件学院');
        await selectOption(controls.major, args.major);
        const classRoot = await waitClassControl();
        const classSelection = await selectOption(classRoot, null, true);
        if (controls.grade.value !== grade) fail('GRADE_CHANGED');
        for (const [name, expected] of [['education', '本科'], ['majorType', '工学 / 计算机类'],
          ['department', '计算机与软件学院'], ['major', args.major], ['classSelection', classSelection]]) {
          const actual = selectionValue(name === 'classSelection' ? classRoot : controls[name]);
          if ((name === 'majorType' ? norm(actual).split('/').map(norm).join(' / ') : actual) !== expected) fail('READBACK_FAILED');
        }
        value = { readback: true, classSelection };
        break;
      }
      case 'setBirthDate': {
        requireRegister();
        await setBirthDate();
        value = { readback: true };
        break;
      }
      case 'phoneOpen': {
        requireRegister();
        requiredStrings(['phone']);
        if (phoneControl().value !== args.phone) fail('PHONE_MISMATCH');
        const button = usable(unique(list(document, 'a, button').filter((element) =>
          visible(element) && norm(element.textContent) === '验证手机号'), 'BUTTON_AMBIGUOUS'));
        requireRegister();
        if (phoneControl().value !== args.phone) fail('PHONE_MISMATCH');
        click(button);
        value = { dispatched: true };
        break;
      }
      case 'phoneSubmit': {
        requireRegister();
        requiredStrings(['phone', 'otp']);
        if (!/^\d{4,8}$/.test(String(args.otp))) fail('INVALID_ARGUMENTS');
        // Type the SMS code into the site's verify dialog and submit it; this is
        // what makes "reuse this code" actually skip the manual step.
        const modal = unique(visibleModals().filter((element) => norm(element.textContent).includes('验证码')),
          'PHONE_MODAL_NOT_INSPECTED');
        const inputs = list(modal, 'input').filter(visible);
        const field = inputs[inputs.length - 1];
        if (!field) fail('PHONE_MODAL_NOT_INSPECTED');
        write(field, String(args.otp), requireRegister);
        const buttons = list(modal, 'button.ant-btn-primary').filter(visible);
        const submit = buttons[buttons.length - 1];
        if (!submit) fail('PHONE_MODAL_NOT_INSPECTED');
        click(submit);
        value = { dispatched: true };
        break;
      }
      case 'registerSubmit': {
        requireRegister();
        await waitControls([...baseSelectors, '#register_Birthday']);
        const verify = () => {
          requireRegister();
          checkBasics();
          dateMatches();
          requiredStrings(['major']);
          const controls = selectionControls();
          for (const [name, expected] of [['education', '本科'], ['majorType', '工学 / 计算机类'],
            ['department', '计算机与软件学院'], ['major', args.major]]) {
            const actual = selectionValue(controls[name]);
            if ((name === 'majorType' ? norm(actual).split('/').map(norm).join(' / ') : actual) !== expected) fail('READBACK_FAILED');
          }
          const classRoot = classControl();
          if (!selectionValue(classRoot)) fail('READBACK_FAILED');
          // Require the class proof returned by registerSelections, not a guessed class.
          if (typeof args.classSelection !== 'string' || selectionValue(classRoot) !== args.classSelection) fail('READBACK_FAILED');
          if (!phoneVerified()) fail('PHONE_NOT_VERIFIED');
        };
        verify();
        const agreementContainer = unique(list(document, 'p.agreement').filter(visible), 'AGREEMENT_NOT_INSPECTED');
        const titles = list(agreementContainer, 'a').filter(visible).map((element) => norm(element.textContent));
        if (titles.length !== 2 || !titles.includes('《隐私政策》') || !titles.includes('《用户服务协议》') ||
          !norm(agreementContainer.textContent).startsWith('同意')) fail('AGREEMENT_NOT_INSPECTED');
        const agreement = usable(unique(list(agreementContainer, 'label.ant-checkbox-wrapper input[type="checkbox"]').filter(visible), 'AGREEMENT_NOT_INSPECTED'));
        const button = submitButton();
        if (!agreement.checked) {
          verify();
          click(agreement);
          if (!agreement.checked) fail('READBACK_FAILED');
        }
        verify();
        click(button);
        value = { dispatched: true };
        break;
      }
      case 'resumeOpen': {
        requireRoute();
        if (routeOf(location.pathname) === '/jixun/Interest/Interest' && String(location.hash || '').startsWith('#/resume')) {
          value = { ready: true };
          break;
        }
        // Fixed SPA route: no menu clicking, no waiting for the site to boot it.
        location.assign('/jixun/Interest/Interest#/resume1');
        value = { navigating: true };
        break;
      }
      case 'skipWechat': {
        requireRoute();
        if (routeOf(location.pathname) !== '/jixun/UserInfo/BindWx') fail('WRONG_STEP');
        const candidates = list(document, 'button, a, [role="button"]').filter((element) =>
          visible(element) && compact(element.textContent) === '跳过微信绑定');
        click(unique(candidates, 'CONTROL_AMBIGUOUS'));
        value = { dispatched: true };
        break;
      }
      case 'jobFill': {
        requireResume(1);
        requiredStrings(['jobTitle', 'responsibilities', 'requirements']);
        const values = jobArgs();
        const fields = jobSelectors.map(([name, selector]) => ({ name, element: unique(list(document, selector).filter(visible), 'CONTROL_AMBIGUOUS') }));
        const button = controlButton('下一步');
        for (const { element } of fields) {
          usable(element);
          if (element.readOnly) fail('FIELD_NOT_EDITABLE');
        }
        for (const { name, element } of fields) write(element, values[name], () => requireResume(1));
        requireResume(1);
        for (const [name, selector] of jobSelectors) {
          const current = unique(list(document, selector).filter(visible), 'CONTROL_AMBIGUOUS');
          if (current.value !== values[name]) fail('READBACK_FAILED');
        }
        const currentButton = controlButton('下一步');
        if (button !== currentButton) fail('CONTROL_AMBIGUOUS');
        click(currentButton);
        value = { dispatched: true };
        break;
      }
      case 'resumeState': {
        requireRoute();
        const files = list(document, '#file1');
        value = {
          route: routeOf(location.pathname) || location.pathname, hash: String(location.hash || ''), step: resumeStep(),
          uploadModal: files.some(visible) || visibleModals().some((modal) => norm(modal.textContent).includes('请先上传或完善简历')),
          fileInputPresent: files.length > 0,
          jobStepReady: routeOf(location.pathname) === '/jixun/Interest/Interest' && String(location.hash || '').startsWith('#/resume1') &&
            jobSelectors.every(([, selector]) => list(document, selector).filter(visible).length === 1),
          exportModal: exportModals().length > 0,
          loggedOut: routeOf(location.pathname) === '/jixun/Account/signIn',
          // Parsed resume renders the optimizer entry; the hash alone may not move.
          parsed: list(document, 'button, a, [role="button"]').some((element) =>
            visible(element) && /^ai简历优化$/i.test(norm(element.textContent).replace(/\s/g, '')))
        };
        break;
      }
      case 'attachResume': {
        requireResume();
        student();
        if (typeof args.resumeBase64 !== 'string' || !args.resumeBase64.length) fail('INVALID_ARGUMENTS');
        if (args.resumeBase64.length > 34 * 1024 * 1024) fail('RESUME_TOO_LARGE');
        if (args.resumeBase64.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(args.resumeBase64)) fail('INVALID_RESUME_BASE64');
        let decoded;
        try { decoded = atob(args.resumeBase64); } catch (_) { fail('INVALID_RESUME_BASE64'); }
        const bytes = new Uint8Array(decoded.length);
        for (let index = 0; index < decoded.length; index += 1) bytes[index] = decoded.charCodeAt(index);
        const file = new File([bytes], `${args.studentId}.docx`, { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
        // Any file input on the page counts; the site does not always keep the
        // documented #file1 id (modals and re-renders replace it).
        const fileInputs = () => list(document, 'input[type="file"]');
        const inputs = () => {
          const all = fileInputs();
          const docs = all.filter((node) => /\.docx?|\.pdf/i.test(node.getAttribute('accept') || ''));
          return docs.length ? docs : all;
        };
        // Duplicate inputs (hidden original + modal copy) must never turn into
        // CONTROL_AMBIGUOUS: prefer a visible one, then one inside a live modal.
        const pickInput = () => {
          const pool = inputs();
          if (!pool.length) return null;
          const visibleOnes = pool.filter(visible);
          const candidates = visibleOnes.length ? visibleOnes : pool;
          const inModal = candidates.filter((node) => {
            const modal = node.closest('.ant-modal, .layui-layer, [role="dialog"]');
            return modal && visible(modal);
          });
          const finalPool = inModal.length ? inModal : candidates;
          return finalPool[finalPool.length - 1];
        };
        const modalGone = () => !list(document, '*').some((element) =>
          visible(element) && norm(element.textContent).includes('请先上传或完善简历'));
        if (!inputs().length) {
          // The upload modal can mount a moment after "下一步"; wait before hunting.
          const waitUntil = Date.now() + 3000;
          while (Date.now() < waitUntil && !inputs().length) await new Promise((resolve) => setTimeout(resolve, 100));
        }
        let dropped = false;
        if (!inputs().length && typeof DragEvent === 'function') {
          // The page also accepts a dragged single file; a synthetic drop needs no
          // native file dialog and is the least invasive way to hand it the file.
          const zones = list(document, 'div, section, label').filter((element) => {
            if (!visible(element)) return false;
            const label = norm(element.textContent);
            return label.length > 0 && label.length <= 90 && /点击或拖拽/.test(label);
          }).sort((a, b) => norm(a.textContent).length - norm(b.textContent).length);
          if (zones.length) {
            const transfer = new DataTransfer();
            transfer.items.add(file);
            for (const type of ['dragenter', 'dragover', 'drop']) {
              zones[0].dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
            }
            const until = Date.now() + 2000;
            while (Date.now() < until && !inputs().length && !modalGone()) await new Promise((resolve) => setTimeout(resolve, 100));
            dropped = inputs().length > 0 || modalGone();
          }
        }
        if (!inputs().length && !dropped) {
          const triggers = list(document, 'button, a, [role="button"], span, div').filter((element) => {
            if (!visible(element)) return false;
            const label = norm(element.textContent);
            if (!label || label.length > 12) return false;
            if (!/上传|选择文件|未选择文件|简历文件|添加附件|导入/.test(label)) return false;
            return !list(element, '*').some((child) => visible(child) && norm(child.textContent) === label);
          });
          for (const trigger of triggers.slice(0, 5)) {
            requireResume();
            click(trigger.closest('button, a, [role="button"]') || trigger);
            const until = Date.now() + 800;
            while (Date.now() < until && !inputs().length) await new Promise((resolve) => setTimeout(resolve, 100));
            if (inputs().length) break;
          }
        }
        if (!inputs().length) {
          // A successful drop can consume the input entirely and just start parsing.
          if (dropped) { value = { attached: true, size: bytes.length }; break; }
          fail('UPLOAD_INPUT_NOT_FOUND');
        }
        const attachOnce = async () => {
          requireResume();
          const element = pickInput();
          if (!element) fail('UPLOAD_INPUT_NOT_FOUND');
          usable(element);
          if (element.tagName !== 'INPUT' || element.getAttribute('type') !== 'file') fail('UPLOAD_INPUT_INVALID');
          const transfer = new DataTransfer();
          transfer.items.add(file);
          element.files = transfer.files;
          event(element, 'input');
          requireResume();
          event(element, 'change');
          return element;
        };
        const held = (node) => Boolean(node && node.files && node.files.length === 1 &&
          node.files[0].name === file.name && node.files[0].size === bytes.length);
        const first = await attachOnce();
        // antd Upload can swap the input node while handling change; only a
        // replaced node needs a second write (a retained node is left alone).
        await new Promise((resolve) => setTimeout(resolve, 250));
        const now = pickInput();
        if (now && now !== first && !held(now)) {
          await attachOnce();
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        // Once the page starts uploading it may consume or clear the input; a
        // removed input, a retained File, or the file name in the UI all count.
        const attachedEvidence = () => {
          const all = inputs();
          if (!all.length) return true;
          if (all.some(held)) return true;
          return list(document, '*').some((candidate) => visible(candidate) &&
            candidate.children.length === 0 && norm(candidate.textContent).includes(file.name));
        };
        const deadline = Date.now() + 4000;
        while (!attachedEvidence() && Date.now() < deadline) {
          requireResume();
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        if (!attachedEvidence()) fail('ATTACH_READBACK_FAILED');
        value = { attached: true, size: bytes.length };
        break;
      }
      case 'aiOptimize':
        requireResume(3);
        click(await waitControlButton('ai简历优化', 20000));
        value = { dispatched: true };
        break;
      case 'resumeSave':
        requireResume();
        click(await waitControlButton('保存'));
        value = { dispatched: true };
        break;
      case 'exportOpen':
        requireResume();
        click(await waitControlButton('导出'));
        value = { dispatched: true };
        break;
      case 'exportChoose': {
        requireResume();
        const template = (typeof args === 'string' ? args : args.template) || '行政总裁';
        if (template !== '行政总裁') fail('UNSUPPORTED_TEMPLATE');
        const pickLast = (items) => items[items.length - 1];
        // Ant renders the dialog twice while animating and its inner nodes can
        // duplicate too; take the newest visible copy instead of failing.
        const modals = exportModals();
        if (!modals.length) fail('EXPORT_MODAL_NOT_OPEN');
        const modal = pickLast(modals);
        const bodies = list(modal, '.ant-modal-body').filter(visible);
        const body = bodies.length ? pickLast(bodies) : modal;
        const names = list(body, '*').filter((element) => visible(element) && norm(element.textContent) === template &&
          !list(element, '*').some((child) => visible(child) && norm(child.textContent) === template));
        if (!names.length) fail('CONTROL_AMBIGUOUS');
        const name = pickLast(names);
        const footers = list(modal, '.ant-modal-footer').filter(visible);
        const footer = footers.length ? pickLast(footers) : modal;
        const buttons = list(footer, 'button.ant-btn-primary').filter((element) =>
          visible(element) && compact(element.textContent) === '导出简历');
        if (!buttons.length) fail('CONTROL_AMBIGUOUS');
        const button = pickLast(buttons);
        // The card is the nearest ancestor with a selection marker; when the site
        // uses an icon we do not recognise, the name element itself still works.
        let card = null;
        let node = name;
        for (let depth = 0; depth < 6 && node && node !== body; depth += 1) {
          if (node.tagName === 'DIV' && (list(node, 'span').some((element) => norm(element.textContent) === '✓') ||
            list(node, 'svg, i.anticon').length > 0)) { card = node; break; }
          node = node.parentElement;
        }
        click(card || name.parentElement || name);
        requireResume();
        if (!visible(button)) fail('EXPORT_MODAL_NOT_OPEN');
        click(button);
        await pollResume(() => !visible(modal) && exportModals().length === 0, 5000, 'EXPORT_MODAL_NOT_CLOSED');
        value = { dispatched: true };
        break;
      }
      case 'goHome':
        requireRoute();
        // Fixed route: after a student is fully filled/exported, go straight back
        // to the account home instead of hunting for the site's home link.
        if (routeOf(location.pathname) !== '/jixun/Account/Default') location.assign('/jixun/Account/Default');
        value = { dispatched: true };
        break;
      case 'logout': {
        requireRoute();
        // The account menu opens on hover over "个人中心" (never a click); some
        // pages label the same entry "个人信息".
        const profileLabels = ['个人中心', '个人信息'];
        const profile = list(document, 'a, li, span, div').filter((element) => visible(element) &&
          profileLabels.includes(norm(element.textContent)) &&
          !list(element, '*').some((child) => visible(child) && profileLabels.includes(norm(child.textContent))));
        const hover = profile.length ? profile[profile.length - 1] : null;
        const target = hover ? (hover.closest('a, li, [role="menuitem"], button') || hover) : homeLink();
        target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        requireRoute();
        target.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
        requireRoute();
        // The exit item only exists once the menu renders, may be a hidden or
        // JS-bound anchor, and can appear more than once; wait for it and take
        // the newest visible copy instead of requiring exactly one.
        const exitItems = () => list(document, 'a, li, span, button').filter((element) => {
          if (norm(element.textContent) !== '退出') return false;
          if (list(element, '*').some((child) => norm(child.textContent) === '退出')) return false;
          if (element.tagName === 'A') return element.getAttribute('href') === null;
          return true;
        });
        const deadline = Date.now() + 3000;
        let pool = [];
        for (;;) {
          requireRoute();
          const matches = exitItems();
          const visibleOnes = matches.filter(visible);
          pool = visibleOnes.length ? visibleOnes : matches;
          if (pool.length) break;
          if (Date.now() > deadline) fail('CONTROL_AMBIGUOUS');
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
        const exit = usable(pool[pool.length - 1]);
        click(exit);
        value = { dispatched: true };
        break;
      }
      default: fail('UNSUPPORTED_OPERATION');
    }
    return { ok: true, value };
  } catch (error) {
    const payload = { ok: false, code: error && failures.has(error) ? error.pageOperationCode : 'DOM_OPERATION_FAILED', op: typeof op === 'string' ? op : 'unknown' };
    if (error && failures.has(error) && error.pageOperationDetail) payload.detail = error.pageOperationDetail;
    return payload;
  }
};
