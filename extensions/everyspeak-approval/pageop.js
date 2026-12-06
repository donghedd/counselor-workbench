'use strict';

// Serialized by scripting.executeScript: every helper must remain inside this function.
globalThis.EveryspeakPageOperation = async function everyspeakPageOperation(op, args = {}) {
  // InjectionResult does not reliably transport thrown MAIN exceptions. Return
  // only fixed codes in a serializable envelope; every helper stays self-contained.
  const safeCodes = new Set(['HALL_CONTEXT_LOST', 'INDEX_LOST', 'GRID_MISSING', 'GRID_BUSY', 'AMBIGUOUS_ROW', 'ROW_ID_MISMATCH', 'DUPLICATE_ROW_ID', 'INDEX_CHANGED_DURING_HASH', 'INDEX_CHANGED', 'PAGE_OR_FILTER_CHANGED', 'PAGER_AMBIGUOUS', 'PAGER_STRUCTURE_CHANGED', 'PAGER_TOTAL_AMBIGUOUS', 'PAGER_NOT_LOADED', 'INVALID_PAGER', 'DETAIL_ID_MISMATCH', 'DETAIL_DOCUMENT_LOST', 'DETAIL_CONTROLS_MISSING', 'PASS_HANDLER_CHANGED', 'DETAIL_INPUT_CHANGED', 'CONFIRM_DIALOG_AMBIGUOUS', 'CONFIRM_BUTTON_AMBIGUOUS', 'FILTER_MISSING', 'FILTER_OPTION_AMBIGUOUS', 'FILTER_NOT_APPLIED', 'REFRESH_MISSING', 'ROW_LOST', 'ROW_BUTTON_LOST', 'ALREADY_ARMED', 'POST_HOOK_UNAVAILABLE', 'UNKNOWN_OPERATION']);
  try {
    const value = await (async () => {
  const ORIGIN = 'https://me.swpu.edu.cn';
  const INDEX = '/studentwork/EveryspeakCheck/Index';
  const DETAIL = '/studentwork/EveryspeakCheck/StudentInfo';
  const PENDING = '待辅导员审核';
  const QUESTION = '是否“通过”该学生的申请？通过后，学生申请将进入下一节点审批！';
  const text = node => String(node?.textContent || '').trim();
  const fail = reason => { throw new Error(reason); };
  const need = (condition, reason) => { if (!condition) fail(reason); };
  const visible = node => Boolean(node?.isConnected && node.getClientRects().length && !node.disabled);
  const key = doc => {
    if (!doc.__everyspeakApprovalDocument) Object.defineProperty(doc, '__everyspeakApprovalDocument', { value: crypto.randomUUID() });
    return doc.__everyspeakApprovalDocument;
  };
  const route = win => new URL(win.location.href);
  const sameRows = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((row, index) => row.id === b[index]?.id && row.pending === b[index]?.pending && row.signature === b[index]?.signature);
  const isIndex = win => route(win).origin === ORIGIN && route(win).pathname === INDEX;
  const isDetail = win => route(win).origin === ORIGIN && route(win).pathname === DETAIL;
  const indexWindow = () => {
    let win = window;
    while (true) {
      if (isIndex(win)) return win;
      if (win === win.parent) return null;
      win = win.parent;
    }
  };
  const context = win => {
    const top = win.top;
    need(route(top).origin === ORIGIN && route(top).pathname.toLowerCase() === '/hall/newindex', 'HALL_CONTEXT_LOST');
    // Opaque document identity + fixed routes only. Never read or persist Hall
    // body/header text, account names, or unbounded query parameters.
    return JSON.stringify([key(top.document), '/Hall/NewIndex', INDEX]);
  };
  const snapshot = async win => {
    need(isIndex(win) && win.document.documentElement.isConnected, 'INDEX_LOST');
    const doc = win.document;
    const select = doc.querySelector('#ApplyState');
    const wrapper = select?.closest('.rule-single-select.single-select');
    const title = wrapper?.querySelector('.boxwrap > a.select-tit > span');
    const filter = select?.value === '2' && text(title) === PENDING;
    const grid = doc.querySelector('#gride1');
    need(grid, 'GRID_MISSING');
    need(![...doc.querySelectorAll('#load_gride1, #lui_gride1')].some(visible), 'GRID_BUSY');
    const readRows = () => [...grid.querySelectorAll('tr.jqgrow')].map(row => {
      const cells = [...row.querySelectorAll('td')];
      const pending = cells.some(cell => text(cell) === PENDING);
      const buttons = [...row.querySelectorAll('a, button, input[type="button"]')].filter(node => (text(node) || node.value) === '审批');
      if (pending) {
        need(row.id && buttons.length === 1 && visible(buttons[0]), 'AMBIGUOUS_ROW');
        const match = /^\s*info\(\s*(['"])([^'"]+)\1\s*\)\s*;?\s*$/.exec(buttons[0].getAttribute('onclick') || '');
        need(match && match[2] === row.id, 'ROW_ID_MISMATCH');
      }
      return { id: row.id, pending, cells: cells.map(text) };
    });
    const rawRows = readRows();
    need(new Set(rawRows.map(row => row.id)).size === rawRows.length, 'DUPLICATE_ROW_ID');
    const contextKey = context(win);
    const rows = await Promise.all(rawRows.filter(row => row.pending).map(async row => {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(row.cells)));
      const signature = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
      return { id: row.id, pending: row.pending, signature };
    }));
    // Hashing yields to the event loop. Do not authorize using an earlier view if
    // the DOM/filter/document changed while WebCrypto was calculating a digest.
    need(doc.documentElement.isConnected && JSON.stringify(rawRows) === JSON.stringify(readRows()) && contextKey === context(win) && filter === (select?.value === '2' && text(title) === PENDING), 'INDEX_CHANGED_DURING_HASH');
    return { docKey: key(doc), contextKey, filter, rows };
  };
  const sameIndex = async expected => {
    const win = indexWindow();
    need(win, 'INDEX_LOST');
    const now = await snapshot(win);
    need(now.filter && now.docKey === expected.docKey && now.contextKey === expected.contextKey && sameRows(now.rows, expected.rows), 'INDEX_CHANGED');
    const pageInputs = [...win.document.querySelectorAll('#input_grid_pager_gride1 input.ui-pg-input')];
    need(pageInputs.length === 1 && /^(?:0|1)$/.test(String(pageInputs[0].value).trim()), 'PAGE_OR_FILTER_CHANGED');
    return win;
  };
  const pageInfo = async () => {
    const emptyMetadata = () => {
      const grid = document.querySelector('#gride1'), p = grid?.p;
      if (!p || grid.querySelectorAll('tr.jqgrow').length !== 0) return null;
      const zero = value => value === 0 || value === '0';
      const page = p.page === 0 || p.page === '0' ? 0 : p.page === 1 || p.page === '1' ? 1 : null;
      const loading = [p.loading, grid.grid?.hDiv?.loading].filter(value => value !== undefined);
      if (!zero(p.records) || !zero(p.reccount) || !zero(p.lastpage) || page === null || !loading.length || !loading.every(value => value === false)) return null;
      return JSON.stringify([p.records, p.reccount, p.lastpage, p.page, loading]);
    };
    const emptyBefore = emptyMetadata();
    const view = await snapshot(window);
    const unique = selector => { const nodes = [...document.querySelectorAll(selector)]; need(nodes.length === 1, 'PAGER_AMBIGUOUS'); return nodes[0]; };
    const pager = unique('#pg_grid_pager_gride1');
    const input = unique('#input_grid_pager_gride1 input.ui-pg-input');
    const pagesNode = unique('#sp_1_grid_pager_gride1');
    const next = unique('#next_grid_pager_gride1');
    need(pager.contains(input) && pager.contains(pagesNode) && pager.contains(next), 'PAGER_STRUCTURE_CHANGED');
    const infos = [...pager.querySelectorAll('.ui-paging-info')];
    need(infos.length === 1, 'PAGER_TOTAL_AMBIGUOUS');
    const totalMatch = /共\s*([\d,]+)\s*条/.exec(text(infos[0]));
    need(/^\d+$/.test(String(input.value).trim()) && /^\d+$/.test(text(pagesNode)), 'PAGER_NOT_LOADED');
    const rawPage = Number(input.value), pages = Number(text(pagesNode));
    const nextEnabled = visible(next) && !/(?:^|\s)(?:ui-disabled|ui-state-disabled)(?:\s|$)/.test(next.getAttribute('class') || '');
    // jqGrid can leave the paging-info blank at zero. Blank text alone is never
    // evidence: require explicit stable counters, no real rows and settled load.
    const provenEmpty = !totalMatch && view.filter && view.rows.length === 0 && emptyBefore !== null && emptyBefore === emptyMetadata() && (rawPage === 0 || rawPage === 1) && pages <= 1 && !nextEnabled;
    need(totalMatch || provenEmpty, 'PAGER_NOT_LOADED');
    const total = totalMatch ? Number(totalMatch[1].replace(/,/g, '')) : 0;
    need(Number.isSafeInteger(total) && total >= 0 && Number.isSafeInteger(pages) && pages >= 0 && Number.isSafeInteger(rawPage), 'INVALID_PAGER');
    need(rawPage !== 0 || view.rows.length > 0 || total === 0, 'PAGER_NOT_LOADED');
    const page = rawPage || 1;
    need(!total || (pages >= 1 && page <= pages), 'INVALID_PAGER');
    return { page, pages, total, nextEnabled, filter: view.filter };
  };
  const detail = () => {
    need(isDetail(window) && route(window).searchParams.get('ApplyId') === args.id, 'DETAIL_ID_MISMATCH');
    need(key(document) === args.detailDocKey && document.documentElement.isConnected, 'DETAIL_DOCUMENT_LOST');
    const checkbox = document.querySelector('#hasCheckRadio_0545');
    const opinion = document.querySelector('#checkText');
    const pass = document.querySelector('#btnPass');
    need(visible(checkbox) && visible(opinion) && visible(pass), 'DETAIL_CONTROLS_MISSING');
    need(/^\s*btnTwoClickPass\(\s*1\s*\)\s*;?\s*$/.test(pass.getAttribute('onclick') || ''), 'PASS_HANDLER_CHANGED');
    return { checkbox, opinion, pass };
  };
  const ready = async () => {
    await sameIndex(args.expected);
    const controls = detail();
    need(controls.checkbox.checked && controls.opinion.value === '通过', 'DETAIL_INPUT_CHANGED');
    return controls;
  };
  const confirmation = () => {
    const roots = [...document.querySelectorAll('.layui-layer')].filter(visible);
    const matching = roots.filter(root => [...root.querySelectorAll('.layui-layer-content')].some(node => text(node) === QUESTION));
    need(matching.length === 1 && roots.length === 1, 'CONFIRM_DIALOG_AMBIGUOUS');
    const buttons = [...matching[0].querySelectorAll('.layui-layer-btn a, .layui-layer-btn button')].filter(node => visible(node) && text(node) === '确认');
    need(buttons.length === 1, 'CONFIRM_BUTTON_AMBIGUOUS');
    return buttons[0];
  };

  if (op === 'probe') {
    if (!isDetail(window)) return null;
    const parent = indexWindow();
    return { id: route(window).searchParams.get('ApplyId'), docKey: key(document), indexDocKey: parent ? key(parent.document) : null };
  }
  if (op === 'scan') return snapshot(window);
  if (op === 'pageInfo') return pageInfo();
  if (op === 'filter') {
    const select = document.querySelector('#ApplyState');
    const wrapper = select?.closest('.rule-single-select.single-select');
    const titles = [...(wrapper?.querySelectorAll('.boxwrap > a.select-tit') || [])];
    need(isIndex(window) && titles.length === 1 && visible(titles[0]), 'FILTER_MISSING');
    if (select.value !== '2' || text(titles[0].querySelector('span')) !== PENDING) {
      titles[0].click();
      const items = [...wrapper.querySelectorAll('.select-items li')].filter(node => visible(node) && text(node) === PENDING);
      need(items.length === 1, 'FILTER_OPTION_AMBIGUOUS');
      items[0].click();
    }
    need(select.value === '2' && text(titles[0].querySelector('span')) === PENDING, 'FILTER_NOT_APPLIED');
    // 重新检测 must also reload the school grid: the visible list can be stale
    // even when the filter already reads 待辅导员审核. Prefer the page's own
    // fixed refresh control and never synthesize a request.
    const refresh = document.querySelector('#tool-refresh') || [...document.querySelectorAll('a, button, input[type="button"]')].find(node => /刷新/.test(text(node) || node.value || ''));
    need(refresh && visible(refresh), 'REFRESH_MISSING');
    refresh.click();
    return { ok: true };
  }
  if (op === 'open') {
    await sameIndex(args.expected);
    const rows = [...document.querySelectorAll('#gride1 tr.jqgrow')].filter(row => row.id === args.id);
    need(rows.length === 1, 'ROW_LOST');
    const button = [...rows[0].querySelectorAll('a, button, input[type="button"]')].filter(node => (text(node) || node.value) === '审批');
    need(button.length === 1 && visible(button[0]), 'ROW_BUTTON_LOST');
    button[0].click();
    return { ok: true };
  }
  if (op === 'prepare') {
    await sameIndex(args.expected);
    const controls = detail();
    if (!controls.checkbox.checked) controls.checkbox.click();
    controls.opinion.value = '通过';
    controls.opinion.dispatchEvent(new Event('input', { bubbles: true }));
    controls.opinion.dispatchEvent(new Event('change', { bubbles: true }));
    await ready();
    controls.pass.click();
    return { ok: true };
  }
  if (op === 'inspect') { await ready(); return { ok: true }; }
  if (op === 'confirm') {
    await ready();
    const button = confirmation();
    need(!window.__everyspeakApprovalAttempt, 'ALREADY_ARMED');
    need(typeof window.jQuery?.post === 'function' && window.$ === window.jQuery, 'POST_HOOK_UNAVAILABLE');
    window.__everyspeakApprovalAttempt = args.token;
    const jq = window.jQuery;
    const original = jq.post;
    const destination = indexWindow();
    let intercepted = false;
    let finished = false;
    let hooked;
    const requests = new Map();
    const notify = (kind, payload = {}) => new Promise((resolve, reject) => {
      const requestId = crypto.randomUUID();
      const timeout = setTimeout(() => { requests.delete(requestId); reject(new Error('BRIDGE_TIMEOUT')); }, 10000);
      requests.set(requestId, { resolve, reject, timeout });
      destination.postMessage({ channel: 'everyspeak-approval:page', token: args.token, requestId, kind, ...payload }, ORIGIN);
    });
    const receive = event => {
      const message = event.data;
      if (event.source !== destination || event.origin !== ORIGIN || message?.channel !== 'everyspeak-approval:reply' || message.token !== args.token) return;
      const request = requests.get(message.requestId);
      if (!request) return;
      clearTimeout(request.timeout);
      requests.delete(message.requestId);
      if (message.ok) request.resolve(message); else request.reject(new Error(message.reason || 'PERMISSION_DENIED'));
    };
    window.addEventListener('message', receive);
    const restore = () => { if (jq.post === hooked) jq.post = original; };
    const cleanup = () => {
      restore();
      window.removeEventListener('message', receive);
      for (const request of requests.values()) { clearTimeout(request.timeout); request.reject(new Error('ATTEMPT_FINISHED')); }
      requests.clear();
    };
    const reportUnknown = reason => {
      if (finished) return;
      finished = true;
      restore();
      clearTimeout(timer);
      notify('result', { outcome: 'unknown', reason }).then(cleanup, cleanup);
    };
    const timer = setTimeout(() => reportUnknown('SUBMISSION_TIMEOUT'), 20000);
    // Temporary, one-shot hook: unrelated $.post calls retain their original
    // behavior. Only this exact school's InfoSubmit call is gated; no HTTP write
    // is synthesized, and no extension retry occurs.
    jq.post = function (...callArgs) {
      if (finished) return original.apply(this, callArgs);
      let url;
      try { url = new URL(callArgs[0], location.href); } catch (_) { return original.apply(this, callArgs); }
      if (url.origin !== ORIGIN || url.pathname !== '/studentwork/EveryspeakCheck/InfoSubmit') return original.apply(this, callArgs);
      if (intercepted) { reportUnknown('DUPLICATE_POST_BLOCKED'); return undefined; }
      intercepted = true;
      const payload = callArgs[1];
      const callback = callArgs[2];
      try {
        need(payload && String(payload.applyID) === args.id && payload.aresult === 1 && payload.checkText === '通过' && typeof callback === 'function', 'POST_PAYLOAD_CHANGED');
      } catch (error) { reportUnknown(error.message); return undefined; }
      Promise.resolve().then(async () => {
        await ready();
        need(!finished, 'ATTEMPT_FINISHED');
        return notify('authorize');
      }).then(async grant => {
        await ready();
        need(Date.now() >= grant.dispatchFrom && Date.now() <= grant.dispatchBy && !finished, 'DISPATCH_GRANT_EXPIRED');
        let callbackCalled = false;
        callArgs[2] = function (data, ...rest) {
          const self = this;
          const invokeSchool = () => { if (!callbackCalled) { callbackCalled = true; callback.call(self, data, ...rest); } };
          // A timeout/unknown outcome is final for the extension, but must not
          // swallow a late school callback or prevent its ordinary close/alert.
          if (finished) { invokeSchool(); return; }
          finished = true;
          restore();
          clearTimeout(timer);
          const outcome = data?.isok === true ? 'success' : data?.isok === false ? 'failed' : 'unknown';
          // Persist the explicit server result BEFORE the school callback can close
          // this iframe. A lost receipt remains unknown and blocks this record.
          notify('result', { outcome }).then(() => { cleanup(); invokeSchool(); }, () => { cleanup(); invokeSchool(); });
        };
        need(String(payload.applyID) === args.id && payload.aresult === 1 && payload.checkText === '通过', 'POST_PAYLOAD_CHANGED');
        need(Date.now() >= grant.dispatchFrom && Date.now() <= grant.dispatchBy, 'DISPATCH_GRANT_EXPIRED');
        const request = original.apply(jq, callArgs);
        if (typeof request?.fail === 'function') request.fail(() => reportUnknown('NETWORK_FAILURE'));
      }).catch(error => reportUnknown(error.message));
      return undefined;
    };
    hooked = jq.post;
    try { button.click(); } catch (error) { reportUnknown(error.message); }
    return { ok: true, armed: true };
  }
  fail('UNKNOWN_OPERATION');
    })();
    return { ok: true, value };
  } catch (error) {
    return { ok: false, reason: safeCodes.has(error?.message) ? error.message : 'MAIN_OPERATION_FAILED' };
  }
};
