'use strict';

// pageops.js exports onto window; alias the worker global without changing it.
globalThis.window = globalThis;
importScripts('pageops.js');

const OPERATIONS = new Set(['detect', 'clickAdd', 'preflightStudent', 'fill', 'fillDorm', 'fillFamily', 'submit', 'cancelForm', 'readResult', 'diagnose', 'structure', 'switchLedger', 'optionsOf', 'dormSample', 'dormState', 'setSendType', 'sendTypeRect', 'debugSelects']);
const isSchoolURL = value => {
  try { return new URL(value).origin === 'https://me.swpu.edu.cn'; }
  catch (_) { return false; }
};
// 所有附件都走「另存为」，由用户自己选保存地址。
const downloadDataUrl = (filename, url) => chrome.downloads.download({
  url, filename, saveAs: true, conflictAction: 'overwrite'
});

// No business state lives here: forward only to the tab that owns the panel.
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (message?.type === 'l543:ping') {
    respond(isSchoolURL(sender.url) ? { ok: true } : { ok: false, reason: 'INVALID_REQUEST' });
    return false;
  }
  // 模板下载：走下载 API 的 saveAs，让用户在「另存为」里自己选保存地址。
  // 内容脚本拿不到 chrome.downloads，所以由后台代劳；包内资源先转成 data URL。
  if (message?.type === 'l543:save-template') {
    if (sender.id !== chrome.runtime.id || !isSchoolURL(sender.url)) {
      respond({ ok: false, reason: 'INVALID_REQUEST' });
      return true;
    }
    (async () => {
      try {
        const file = String(message.file || '');
        if (!/^template(-dorm|-family)?\.xlsx$/.test(file)) throw new Error('BAD_FILE');
        const bytes = new Uint8Array(await (await fetch(chrome.runtime.getURL(file))).arrayBuffer());
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
          bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        }
        const url = 'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,' + btoa(bin);
        await downloadDataUrl(String(message.filename || '543台账模板.xlsx'), url);
        respond({ ok: true });
      } catch (error) {
        const text = String(error?.message || error);
        respond({ ok: false, cancelled: /cancel/i.test(text), error: text });
      }
    })();
    return true;
  }
  // 预检错误清单：内容脚本生成 xlsx 字节，后台校验后弹「另存为」。
  if (message?.type === 'l543:save-errors') {
    if (sender.id !== chrome.runtime.id || !isSchoolURL(sender.url)) {
      respond({ ok: false, reason: 'INVALID_REQUEST' });
      return false;
    }
    (async () => {
      try {
        const filename = String(message.filename || '');
        if (!/^543台账-[^\\/:*?"<>|\r\n]{1,24}-预检错误\.xlsx$/.test(filename)) throw new Error('BAD_FILENAME');
        const value = String(message.base64 || '');
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length > 2 * 1024 * 1024) throw new Error('BAD_DATA');
        const binary = atob(value);
        if (binary.length < 100 || binary.length > 1024 * 1024 || binary.slice(0, 2) !== 'PK') throw new Error('BAD_DATA');
        await downloadDataUrl(filename, 'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,' + value);
        respond({ ok: true });
      } catch (error) {
        const text = String(error?.message || error);
        respond({ ok: false, cancelled: /cancel/i.test(text), error: text });
      }
    })();
    return true;
  }
  if (message?.type !== 'l543:exec') return false;
  if (!Number.isInteger(sender.tab?.id) || sender.frameId !== 0 || !isSchoolURL(sender.url) || !OPERATIONS.has(message.op)) {
    respond({ ok: false, reason: 'INVALID_REQUEST' });
    return false;
  }
  const tabId = sender.tab.id;
  const allFrames = message.op === 'detect' || message.op === 'clickAdd' || message.op === 'structure';
  if (!allFrames && (!Number.isInteger(message.frameId) || message.frameId < 0)) {
    respond({ ok: false, reason: 'FRAME_LOST' });
    return false;
  }
  const descriptor = globalThis.LedgerOps[message.op](message.args);
  chrome.scripting.executeScript({
    target: allFrames ? { tabId, allFrames: true } : { tabId, frameIds: [message.frameId] },
    world: 'MAIN',
    func: descriptor.func,
    args: descriptor.args || []
  }).then(results => respond({ ok: true, tabId, results }), error => {
    const frameLost = /no frame|frame.*(?:removed|not found|does not exist)|frame with id/i.test(String(error?.message || ''));
    respond({ ok: false, reason: frameLost ? 'FRAME_LOST' : 'EXEC_FAILED' });
  });
  return true;
});

chrome.action.onClicked.addListener(async tab => {
  if (!Number.isInteger(tab.id)) return;
  try {
    if (!isSchoolURL(tab.url)) {
      await chrome.action.setTitle({ tabId: tab.id, title: '请先打开学校543页面' });
      return;
    }
    await chrome.action.setTitle({ tabId: tab.id, title: '543台账填报' });
    await chrome.tabs.sendMessage(tab.id, { type: 'l543:toggle' }, { frameId: 0 });
  } catch (_) {
    await chrome.action.setTitle({ tabId: tab.id, title: '请刷新学校543页面后重试' }).catch(() => {});
  }
});

chrome.runtime.onInstalled.addListener(async details => {
  if (details.reason !== 'update' && details.reason !== 'install') return;
  try {
    const tabs = await chrome.tabs.query({ url: 'https://me.swpu.edu.cn/*' });
    await Promise.all(tabs.filter(tab => Number.isInteger(tab.id)).map(async tab => {
      try { await chrome.tabs.reload(tab.id); } catch (_) { /* The tab may have closed. */ }
    }));
  } catch (_) { /* Installation refresh must not affect other background logic. */ }
});

chrome.runtime.onStartup.addListener(() => {});
