'use strict';

// pageops.js exports onto window; alias the worker global without changing it.
globalThis.window = globalThis;
importScripts('pageops.js');

const OPERATIONS = new Set(['detect', 'clickAdd', 'preflightStudent', 'fill', 'fillDorm', 'fillFamily', 'submit', 'readResult', 'diagnose', 'structure', 'switchLedger', 'optionsOf', 'dormSample', 'dormState', 'setSendType', 'sendTypeRect', 'debugSelects']);
const isSchoolURL = value => {
  try { return new URL(value).origin === 'https://me.swpu.edu.cn'; }
  catch (_) { return false; }
};

// No business state lives here: forward only to the tab that owns the panel.
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (message?.type === 'l543:ping') {
    respond(isSchoolURL(sender.url) ? { ok: true } : { ok: false, reason: 'INVALID_REQUEST' });
    return false;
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
    // Ask the content script whether the current page really is a 543 ledger
    // page (direct URL or a hall page embedding the ledger iframe). Only then
    // toggle the panel; on any other school page just point the user to 543.
    const probe = isSchoolURL(tab.url)
      ? await chrome.tabs.sendMessage(tab.id, { type: 'l543:probe' }, { frameId: 0 }).catch(() => null)
      : null;
    if (!probe?.ok || !probe.is543) {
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
