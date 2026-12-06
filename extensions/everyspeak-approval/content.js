(() => {
  'use strict';
  if (location.origin !== 'https://me.swpu.edu.cn' || location.pathname !== '/studentwork/EveryspeakCheck/Index' || window === window.top) return;
  const clientId = crypto.randomUUID();
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  let host, root, snapshot, pageInfo, runId, startingRunId, currentId, token;
  let running = false, stopRequested = false, busy = false, disconnected = false, uncertain = false;
  let lastStopReason = null;
  let lastBuild = null;
  const STOP_CODES = new Set(['TIMEOUT_RESULT_UNKNOWN', 'BACKGROUND_LOST', 'DOCUMENT_DISCONNECTED', 'BATCH_LOCKED', 'FRAME_LOST', 'LIST_NOT_SETTLED', 'PAGE_OR_FILTER_CHANGED', 'START_FROM_FILTERED_FIRST_PAGE', 'QUEUE_CHANGED', 'QUEUE_NOT_READY', 'INDEX_CHANGED', 'INDEX_CHANGED_DURING_HASH', 'INDEX_LOST', 'INDEX_CONTEXT_LOST', 'HALL_CONTEXT_LOST', 'GRID_BUSY', 'PAGER_NOT_LOADED', 'PAGER_AMBIGUOUS', 'PAGER_STRUCTURE_CHANGED', 'PAGER_TOTAL_AMBIGUOUS', 'INVALID_PAGER', 'DETAIL_ALREADY_OPEN', 'DETAIL_LOST', 'DETAIL_DOCUMENT_LOST', 'DETAIL_ID_MISMATCH', 'DETAIL_CONTROLS_MISSING', 'DETAIL_INPUT_CHANGED', 'CONFIRM_DIALOG_AMBIGUOUS', 'CONFIRM_BUTTON_AMBIGUOUS', 'POST_HOOK_UNAVAILABLE', 'PASS_HANDLER_CHANGED', 'ALREADY_ARMED', 'LIST_REORDERED_OR_QUEUE_CHANGED', 'COMPLETED_OR_ORIGINAL_ID_REAPPEARED', 'PREVIOUS_ATTEMPT_REQUIRES_MANUAL_REVIEW', 'PREVIOUS_ATTEMPT_REAPPEARED', 'INVALID_REFRESH_ROWS', 'EMPTY_LIST_WITH_MULTIPLE_PAGES', 'STORAGE_CORRUPT', 'STORAGE_NOT_DURABLE', 'STORAGE_TOO_SLOW', 'UNSAFE_STORAGE_SNAPSHOT', 'RATE_LIMIT', 'LOCK_NOT_OWNED', 'SERVER_FAILED_MANUAL_REVIEW_REQUIRED', 'SERVER_UNKNOWN_MANUAL_REVIEW_REQUIRED']);
  const stopCode = error => STOP_CODES.has(error?.message) ? error.message : null;
  for (const code of ['FILTER_MISSING', 'FILTER_OPTION_AMBIGUOUS', 'FILTER_NOT_APPLIED', 'REFRESH_MISSING', 'GRID_MISSING', 'AMBIGUOUS_ROW', 'ROW_ID_MISMATCH', 'DUPLICATE_ROW_ID', 'MAIN_OPERATION_FAILED']) STOP_CODES.add(code);
  const stageHint = error => ['FILTER', 'SCAN', 'PAGE_INFO', 'PROBE', 'DETAIL', 'DETAIL_DISCOVERY'].includes(error?.stage) ? `（阶段${error.stage}）` : '';
  const safeOps = new Set(['filter', 'scan', 'pageInfo', 'begin', 'nextWork', 'open', 'findDetail', 'state', 'prepare', 'confirm', 'returned', 'receipt', 'end', 'bridge']);
  const operationHint = error => safeOps.has(error?.op) ? `（操作${error.op}）` : '';
  const lastReadHint = error => error?.op === 'findDetail' && error?.lastReadError === 'FRAME_LOST' ? '（最后读取FRAME_LOST/PROBE；opening详情发现未完成）' : '';
  const probeHint = error => error?.probe ? `（帧${error.probe.frames}/异常${error.probe.frameErrors}/缺失${error.probe.missing}/不可读${error.probe.unreadable}/详情${error.probe.details}）` : '';
  const priorStop = () => lastStopReason ? ` 原始停止码：${lastStopReason}。` : '';
  const receiptHint = attempt => {
    if (!attempt || !['success', 'failed', 'unknown'].includes(attempt.outcome)) return '';
    // A confirmed success is routine bookkeeping, not a warning: show nothing.
    if (attempt.outcome === 'success' && attempt.returnState === 'confirmed') return '';
    // Only a bounded numeric application ID is rendered; never arbitrary page
    // text. Fixed state language distinguishes a receipt from a stop cause.
    const label = typeof attempt.id === 'string' && /^\d{1,32}$/.test(attempt.id) ? ` 上次申请${attempt.id}：` : ' 最近回执：';
    if (attempt.outcome === 'success') return label + '服务器已返回成功，但返回列表未核实，请人工确认。';
    if (attempt.outcome === 'failed') return label + '服务器明确返回失败，请人工核对，不会重试该申请。';
    const reason = ['SUBMISSION_TIMEOUT', 'NETWORK_FAILURE', 'DUPLICATE_POST_BLOCKED', 'BRIDGE_TIMEOUT', 'POST_PAYLOAD_CHANGED'].includes(attempt.reason) ? `，回执原因${attempt.reason}` : '';
    return `${label}申请结果不明${reason}，请人工确认；这不是原始停止码。`;
  };
  const el = name => root?.getElementById(`approval-${name}`);
  const set = (name, value) => { const node = el(name); if (node) node.textContent = String(value); };
  const panelState = value => { const node = el('root'); if (node) node.dataset.state = value; };
  const log = message => {
    const node = el('log');
    if (!node) return;
    const empty = node.querySelector('.approval-log-empty');
    if (empty) empty.remove();
    const item = document.createElement('li');
    item.textContent = `${new Date().toLocaleTimeString()} ${message}`;
    node.append(item);
    while (node.children.length > 100) node.firstElementChild.remove();
  };
  const controls = () => {
    if (el('start')) el('start').disabled = uncertain || busy || running || !snapshot?.rows.length;
    if (el('scan')) el('scan').disabled = busy || running;
    if (el('stop')) el('stop').disabled = !running || stopRequested;
  };
  async function command(op, args = {}) {
    if (disconnected || !host?.isConnected || !document.documentElement.isConnected) throw new Error('DOCUMENT_DISCONNECTED');
    const send = (name, extra = {}) => chrome.runtime.sendMessage({ type: 'everyspeak-approval:command', op: name, clientId, runId, ...extra });
    let result = await send(op, args);
    if (!result?.ok && result?.reason === 'FRAME_LOST' && running && currentId && token && ['confirm', 'state'].includes(op)) {
      // No write is repeated. A lost execution reply is not evidence of either
      // outcome: await only this exact attempt's persisted callback receipt.
      const receipt = await until(async () => {
        const value = await send('receipt');
        if (!value?.ok || value.current?.id !== currentId || value.current?.token !== token || (value.attempt && value.attempt.token !== token)) throw new Error('FRAME_LOST');
        return value;
      }, value => value.current.phase === 'result' && Boolean(value.attempt), 25000);
      if (receipt.attempt.outcome !== 'success') throw new Error(receipt.attempt.outcome === 'failed' ? 'SERVER_FAILED_MANUAL_REVIEW_REQUIRED' : 'SERVER_UNKNOWN_MANUAL_REVIEW_REQUIRED');
      log('详情执行回包丢失；已核对明确成功回执，继续只读校验原列表。');
      result = receipt;
    }
    if (!result?.ok) {
      const error = new Error(result?.reason || 'BACKGROUND_LOST');
      if (['FILTER', 'SCAN', 'PAGE_INFO', 'PROBE', 'DETAIL'].includes(result?.stage)) error.stage = result.stage;
      if (safeOps.has(op)) error.op = op;
      if (result?.probe && typeof result.probe === 'object') {
        const count = name => Number.isInteger(result.probe[name]) && result.probe[name] >= 0 ? result.probe[name] : 0;
        error.probe = { frames: count('frames'), frameErrors: count('frameErrors'), missing: count('missing'), unreadable: count('unreadable'), details: count('details') };
      }
      throw error;
    }
    if (typeof result.build === 'string') lastBuild = result.build;
    return result;
  }
  async function until(operation, predicate, timeout = 20000) {
    const deadline = performance.now() + timeout;
    let waitingStage;
    while (performance.now() < deadline) {
      const result = await operation();
      if (predicate(result)) return result;
      if (result?.waiting && result.stage === 'DETAIL_DISCOVERY' && result.operation === 'findDetail' && result.lastReadError === 'FRAME_LOST') waitingStage = result.stage;
      await sleep(250);
    }
    const error = new Error('TIMEOUT_RESULT_UNKNOWN');
    if (waitingStage) { error.stage = waitingStage; error.op = 'findDetail'; error.lastReadError = 'FRAME_LOST'; }
    throw error;
  }
  async function scan() {
    if (busy || running) return;
    busy = true; snapshot = null; controls();
    try {
      await command('filter');
      // A school filter may reload jqGrid asynchronously. Require two identical
      // settled reads, then validate again at the explicit start confirmation.
      await sleep(1000);
      const first = (await command('scan')).value;
      await sleep(500);
      const scanned = await command('scan');
      const second = scanned.value;
      const pageReview = await command('pageInfo');
      const pager = pageReview.value;
      if (!second.filter || JSON.stringify(first) !== JSON.stringify(second)) throw new Error('LIST_NOT_SETTLED');
      const emptyQueue = second.rows.length === 0 && pager.total === 0 && Number.isInteger(pager.pages) && pager.pages >= 0 && pager.pages <= 1;
      if (!pager.filter || (pager.page !== 1 && !(emptyQueue && pager.page === 0))) throw new Error('START_FROM_FILTERED_FIRST_PAGE');
      if (second.rows.length === 0 && pager.pages > 1) throw new Error('EMPTY_LIST_WITH_MULTIPLE_PAGES');
      if ((second.rows.length === 0 && !emptyQueue) || (second.rows.length > 0 && pager.total === 0)) throw new Error('LIST_NOT_SETTLED');
      snapshot = second;
      pageInfo = pager;
      if (typeof scanned.hasDetail !== 'boolean' || typeof pageReview.hasDetail !== 'boolean' || !Number.isInteger(scanned.blockedCount) || !Number.isInteger(pageReview.blockedCount)) throw new Error('BACKGROUND_LOST');
      const blockedCount = Math.max(scanned.blockedCount, pageReview.blockedCount);
      const hasDetail = scanned.hasDetail || pageReview.hasDetail;
      uncertain = blockedCount > 0 || hasDetail;
      set('count', pager.total);
      set('filter', `待辅导员审核 · 固定第1页 · 剩余 ${pager.total} 条（自动补位，不翻页）`);
      const latestHint = receiptHint(pageReview.latestAttempt || scanned.latestAttempt);
      if (emptyQueue && !uncertain) {
        panelState('complete');
        set('current', '—');
        const progress = el('progress');
        if (progress && 'value' in progress) { progress.max = 1; progress.value = 0; }
        set('progress-text', '当前无待审核项');
        set('status', '已完成：当前没有待审核项。' + latestHint + priorStop());
        log('只读检测完成：当前待审核队列为空；未启动审批，既往回执保持原样。');
        return;
      }
      panelState(uncertain ? 'uncertain' : 'idle');
      const gateHint = blockedCount > 0 ? `当前队列有 ${blockedCount} 条已尝试申请，禁止启动；不会跳过或重试，请人工核对。` : hasDetail ? '当前仍有审批详情，禁止启动；请先人工关闭并核对。' : '';
      set('status', uncertain ? gateHint + priorStop() + latestHint : gateHint);
      if (!uncertain && (latestHint || lastStopReason)) log('历史记录（不阻止当前队列启动）：' + latestHint + priorStop());
      log(`筛选共 ${pager.total} 条，当前已加载 ${snapshot.rows.length} 条；固定第1页；后台构建${lastBuild || '未知（未重新加载扩展）'}`);
    } catch (error) {
      uncertain = true;
      snapshot = null;
      panelState('uncertain');
      const code = stopCode(error);
      set('status', `读取停止：${code || '未取得安全错误码'}${stageHint(error)}；未解除启动保护。` + priorStop());
    }
    finally { busy = false; controls(); }
  }
  async function start() {
    if (uncertain || running || busy || !snapshot?.rows.length) return;
    if (!window.confirm('确认开始逐条审批？')) return;
    busy = true; controls();
    let completed = 0;
    try {
      startingRunId = crypto.randomUUID();
      const started = await command('begin', { snapshot, requestedRunId: startingRunId });
      runId = started.runId;
      log(`批次开始；后台构建${lastBuild || '未知（未重新加载扩展）'}`);
      startingRunId = null;
      running = true; stopRequested = false; busy = false; controls();
      panelState('running');
      while (!stopRequested) {
        const work = await until(() => command('nextWork'), value => !value.waiting);
        if (work.complete) break;
        if (!work.ready) throw new Error('QUEUE_NOT_READY');
        const opened = await command('open');
        currentId = opened.id;
        token = null;
        set('current', currentId);
        set('status', '核对详情及审核意见…');
        await until(() => command('findDetail'), result => result.ready);
        await until(async () => {
          const state = await command('state');
          set('status', state.waitMs ? `提交间隔保护：等待 ${Math.ceil(state.waitMs / 1000)} 秒` : '核对页面控件…');
          return state;
        }, result => result.waitMs === 0, 30000);
        const prepared = await command('prepare');
        token = prepared.token;
        await command('confirm');
        const result = await until(() => command('state'), state => state.attempt && state.current.phase === 'result', 25000);
        if (result.attempt.outcome !== 'success') throw new Error(`SERVER_${result.attempt.outcome.toUpperCase()}_MANUAL_REVIEW_REQUIRED`);
        log(`${currentId}：学校回调明确 isok=true，等待详情关闭及列表更新`);
        set('status', '已收到明确成功；等待返回列表并校验剩余队列…');
        const returned = await until(() => command('returned'), value => value.returned);
        completed = returned.completed;
        const progress = el('progress');
        if (progress && 'value' in progress) { progress.max = started.total; progress.value = completed; }
        set('progress-text', `${completed} / ${started.total}`);
        set('filter', `待辅导员审核 · 固定第1页 · 已完成 ${completed} / 启动时 ${started.total} 条（不翻页）`);
        currentId = null; token = null;
      }
      set('status', stopRequested ? '已完成：已按请求停止，本轮结束。' : '待辅导员审核筛选列表已清空，队列完成；未执行翻页。');
      panelState('complete');
    } catch (error) {
      lastStopReason = stopCode(error) || lastStopReason;
      if (stopRequested) {
        // A user-initiated stop is a deliberate end of this round, not an
        // uncertain school outcome. Show the same completed state as a normal
        // finish; genuine failures still keep the review gate below.
        panelState('complete');
        set('status', '已完成：已按请求停止，本轮结束。');
        log(`已按请求停止，本轮结束；未继续处理后续记录。${lastStopReason || ''}`);
      } else if (currentId === null && completed > 0) {
        // The last record already got an explicit success receipt and cleared
        // currentId; the error came only from the post-return list/final check
        // (e.g. FRAME_LOST when the detail window closed), so the queue is in
        // fact empty. No submission is left unconfirmed: report the round as
        // finished, but keep the stop code visible for manual review.
        const tail = lastStopReason ? `（收尾校验提示 ${lastStopReason}，可到学校核对）` : '';
        panelState('complete');
        set('status', '已完成：本轮审批队列已处理完毕' + tail + '。');
        log(`本轮已处理完毕；收尾校验未通过但无未确认申请，保留停止码供人工核对：${lastStopReason || '无'}`);
      } else {
        uncertain = uncertain || running || Boolean(currentId);
        panelState(uncertain ? 'uncertain' : 'stopped');
        set('status', `整批已停止：${lastStopReason || '未取得安全错误码'}${stageHint(error)}${operationHint(error)}${lastReadHint(error)}${probeHint(error)}。请人工核对，切勿自动重试。`);
        log(`批次停止；回执与列表返回未完成全链路核对，需人工确认，禁止自动重试。${lastStopReason || '未取得安全错误码'}${stageHint(error)}${operationHint(error)}${lastReadHint(error)}${probeHint(error)}`);
      }
    } finally {
      const ownedRunId = runId || startingRunId;
      if (ownedRunId) {
        try { await command('end', { runId: ownedRunId }); } catch (_) { log('锁/回执未能释放；重新加载后仍需人工核对未知记录。'); }
      }
      running = false; busy = false; runId = null; startingRunId = null; currentId = null; token = null; snapshot = null; controls();
    }
  }
  window.addEventListener('message', async event => {
    const data = event.data;
    if (event.origin !== location.origin || data?.channel !== 'everyspeak-approval:page' || !running || data.token !== token || !['authorize', 'result'].includes(data.kind)) return;
    try {
      // Only the currently selected, same-origin StudentInfo child may bridge.
      const url = new URL(event.source.location.href);
      if (url.origin !== location.origin || url.pathname !== '/studentwork/EveryspeakCheck/StudentInfo' || url.searchParams.get('ApplyId') !== currentId) return;
      let win = event.source;
      while (win !== win.parent && win.parent !== window) win = win.parent;
      if (win.parent !== window) return;
      const result = await command('bridge', { token, kind: data.kind, outcome: data.outcome, reason: data.reason });
      event.source.postMessage({ channel: 'everyspeak-approval:reply', token, requestId: data.requestId, ...result }, location.origin);
    } catch (error) {
      try { event.source.postMessage({ channel: 'everyspeak-approval:reply', token: data.token, requestId: data.requestId, ok: false, reason: error.message }, location.origin); } catch (_) { /* document lost => timeout, never retry */ }
    }
  });
  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message?.type === 'everyspeak-approval:alive') reply({ clientId, running: !disconnected && typeof message.runId === 'string' && ((running && message.runId === runId) || (startingRunId !== null && startingRunId !== undefined && message.runId === startingRunId)) });
  });
  window.addEventListener('pagehide', () => {
    const ownedRunId = runId || startingRunId;
    if (ownedRunId) chrome.runtime.sendMessage({ type: 'everyspeak-approval:command', op: 'end', clientId, runId: ownedRunId }).catch(() => {});
    disconnected = true;
  });
  async function mount() {
    host = document.createElement('div');
    host.setAttribute('data-everyspeak-approval-host', '');
    root = host.attachShadow({ mode: 'closed' });
    const [html, css] = await Promise.all(['panel.html', 'panel.css'].map(async file => {
      const response = await fetch(chrome.runtime.getURL(file));
      if (!response.ok) throw new Error('PANEL_RESOURCE_MISSING');
      return response.text();
    }));
    const style = document.createElement('style');
    style.textContent = css;
    root.append(style);
    const container = document.createElement('div');
    container.innerHTML = html;
    root.append(container);
    document.documentElement.append(host);
    for (const name of ['start', 'stop', 'scan']) if (!el(name)) throw new Error(`PANEL_CONTROL_MISSING_${name}`);
    el('scan').addEventListener('click', scan);
    el('start').addEventListener('click', start);
    el('stop').addEventListener('click', () => {
      stopRequested = true;
      set('status', '已请求停止：当前记录核对完回执/返回列表后停止，不会开始下一条。');
      controls();
    });
    set('status', '');
    controls();
  }
  mount().catch(error => {
    host?.remove();
    console.warn('[everyspeak-approval] 面板加载失败；未执行任何审批。', error.message);
  });
})();
