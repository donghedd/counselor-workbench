// Offline MV3 mocks only: no real browser, school requests, or downloads.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { webcrypto, randomUUID } from 'node:crypto';

const source = fs.readFileSync(new URL('../extensions/careersky-filler/bg.js', import.meta.url), 'utf8');
const manifest = JSON.parse(fs.readFileSync(new URL('../extensions/careersky-filler/manifest.json', import.meta.url), 'utf8'));
const panel = 'chrome-extension://synthetic-extension/panel.html';
const sender = { id: 'synthetic-extension', url: panel, origin: 'chrome-extension://synthetic-extension' };
const base = 'https://swpu.careersky.cn';
const tab = (id, path = '/jixun/Account/signIn') => ({ id, url: `${base}${path}?token=NEVER_RETURN_TOKEN` });
const copy = (value) => JSON.parse(JSON.stringify(value));
const error = (response, code) => assert.deepEqual(response, { ok: false, error: { code } });
const inspectValue = () => ({ pageReady: true, kind: 'login', accountId: null,
  phoneVerified: false, classSelection: null, loginError: null, registrationErrors: [] });
const resumeValue = () => ({ route: '/jixun/Interest/Interest', hash: '#/resume3/123456', step: 3,
  uploadModal: false, fileInputPresent: true, jobStepReady: false, exportModal: false, loggedOut: false, parsed: false });

function harness(options = {}) {
  let listener, installed, downloadListener;
  const events = [], executions = [], local = options.local || {}, session = options.session || {};
  const tabs = new Map([[1, tab(1)], [2, tab(2)]]);
  let active = [1], all = [1];
  let page = (op) => ({ ok: true, value: op === 'inspect' ? inspectValue() : op === 'resumeState' ? resumeValue() :
    op === 'resumeOpen' ? { navigating: true } : op === 'attachResume' ? { attached: true, size: 3 } :
    ['loginPrefill', 'registerBasics', 'setBirthDate'].includes(op) ? { readback: true } : { dispatched: true } });
  const area = (name, values) => ({
    async get(keys) {
      events.push(`${name}:get`);
      if (options.getError === name) throw new Error('SECRET_STORAGE_ERROR');
      const selected = typeof keys === 'string' ? [keys] : keys;
      const result = {};
      for (const key of selected) if (Object.hasOwn(values, key)) {
        // Deliberately reverse property order: write verification is semantic.
        const value = values[key];
        result[key] = value && typeof value === 'object' ? Object.fromEntries(Object.entries(copy(value)).reverse()) : value;
      }
      if (options.corruptRead && name === 'local') {
        for (const value of Object.values(result)) value.stage = 'corrupted';
      }
      return result;
    },
    async set(data) {
      events.push(`${name}:set:start`);
      if (options.beforeSet) await options.beforeSet(name, data);
      if (options.setError === name) throw new Error('SECRET_STORAGE_ERROR');
      Object.assign(values, copy(data));
      events.push(`${name}:set:done`);
    }
  });
  const chrome = {
    runtime: { id: sender.id, getURL: (path) => `chrome-extension://${sender.id}/${path}`,
      onMessage: { addListener: (fn) => { listener = fn; } },
      onInstalled: { addListener: (fn) => { installed = fn; } } },
    tabs: {
      async query(query) {
        assert.equal(query.url, `${base}/*`);
        if (query.active) assert.equal(query.currentWindow, true);
        return (query.active ? active : all).map((id) => copy(tabs.get(id)));
      },
      async get(id) { events.push('tab:get'); if (!tabs.has(id)) throw new Error('SECRET_URL'); return copy(tabs.get(id)); }
    },
    storage: { local: area('local', local), session: area('session', session) },
    scripting: { async executeScript(spec) {
      events.push('execute'); executions.push(spec);
      assert.deepEqual(copy(spec.target), { tabId: spec.target.tabId, frameIds: [0] });
      assert.equal(spec.world, 'ISOLATED');
      assert.equal(typeof spec.func, 'function');
      assert.equal(spec.files, undefined);
      if (options.execute) return options.execute(spec);
      return [{ frameId: 0, result: await page(...spec.args) }];
    } },
    sidePanel: { async setPanelBehavior(value) { events.push(['panelBehavior', copy(value)]); } },
    downloads: options.noDownloads ? undefined : { onDeterminingFilename: { addListener(fn) {
      if (options.downloadRegistrationError) throw new Error('DENIED_DOWNLOADS');
      downloadListener = fn;
    } } }
  };
  const context = vm.createContext({ chrome, URL, TextEncoder, crypto: webcrypto,
    importScripts(path) { assert.equal(path, 'pageops.js'); context.CareerSkyPageOperation = async function (op, args) { return { op, args }; }; }
  });
  vm.runInContext(source, context, { filename: 'bg.js' });
  function send(message, from = sender) {
    return new Promise((resolve) => listener(copy(message), from, (response) => resolve(copy(response))));
  }
  const command = (op, args = {}, extra = {}) => send({ type: 'careersky:command', op, args, ...extra });
  return { send, command, local, session, events, executions, tabs,
    setPage(fn) { page = fn; }, setTabs(a, b) { active = a; all = b; }, installed,
    download(item, suggest) { return downloadListener(item, suggest); } };
}

async function start(h, runId = randomUUID()) {
  const response = await h.command('startRun', {}, { tabId: 1, runId });
  assert.deepEqual(response, { ok: true, data: { tabId: 1, path: '/jixun/Account/signIn' } });
  return runId;
}
const submit = (h, runId, extra = {}) => h.command('loginSubmit', { studentId: '00123456' },
  { tabId: 1, runId, actionId: randomUUID(), ...extra });

assert.equal(manifest.manifest_version, 3);
assert.deepEqual(manifest.permissions, ['scripting', 'storage', 'downloads']);
assert.deepEqual(manifest.host_permissions, [`${base}/*`]);
assert.equal(manifest.side_panel, undefined);
assert.equal(manifest.content_scripts[0].matches[0], 'https://swpu.careersky.cn/*');
assert.deepEqual(manifest.background, { service_worker: 'bg.js' });
assert.equal(manifest.minimum_chrome_version, '114');
assert.equal(manifest.action, undefined);
assert.deepEqual(manifest.content_scripts[0].js, ['panel-content.js']);
assert.equal(manifest.externally_connectable, undefined);

// Only our own top-frame school content script (or the legacy panel) may call.
const schoolSender = { id: 'synthetic-extension', tab: { id: 1 }, frameId: 0, url: `${base}/jixun/Account/signIn` };
{
  const h = harness();
  for (const from of [{}, { ...schoolSender, id: 'other' },
    { ...schoolSender, url: 'https://swpu.careersky.cn.evil.test/jixun/Account/signIn' },
    { ...schoolSender, url: 'http://swpu.careersky.cn/jixun/Account/signIn' },
    { ...schoolSender, frameId: 3 }, { ...schoolSender, tab: undefined },
    { ...sender, id: 'other' }, { ...sender, url: `${base}/panel.html` },
    { ...sender, url: `${panel}?token=x` }, { ...sender, url: `${panel}#x` },
    { ...sender, url: panel.replace('panel.html', 'other.html') }, { ...sender, origin: base }]) {
    error(await h.send({ type: 'careersky:command', op: 'bind' }, from), 'SENDER_NOT_ALLOWED');
  }
  assert.equal(Object.keys(h.local).length, 0);
  assert.equal(h.executions.length, 0);
  const ok = await h.send({ type: 'careersky:command', op: 'bind' }, schoolSender);
  assert.equal(ok.ok, true);
  assert.equal(ok.data.tabId, 1);
  await h.installed();
  assert.deepEqual(h.events.at(-1), ['panelBehavior', { openPanelOnActionClick: true }]);
}
// Binding favors the unique active school tab, then unique school tab; never guesses.
{
  const h = harness();
  h.setTabs([2], [1, 2]);
  assert.equal((await h.command('bind')).data.tabId, 2);
  h.setTabs([], [1]);
  assert.equal((await h.command('bind')).data.tabId, 1);
  h.setTabs([], [1, 2]); error(await h.command('bind'), 'TAB_AMBIGUOUS');
  h.setTabs([1, 2], [1, 2]); error(await h.command('bind'), 'TAB_AMBIGUOUS');
  h.setTabs([], []); error(await h.command('bind'), 'TAB_NOT_FOUND');
  assert.equal(h.executions.length, 0);
}
// Arbitrary URL/protocol/route, pending navigation, and nonexistent tabs never execute.
{
  const h = harness();
  for (const [url, code] of [['https://other.careersky.cn/jixun/Account/signIn', 'TAB_NOT_ALLOWED'],
    ['http://swpu.careersky.cn/jixun/Account/signIn', 'TAB_NOT_ALLOWED'],
    ['file:///jixun/Account/signIn', 'TAB_NOT_ALLOWED'],
    ['https://swpu.careersky.cn.evil.test/jixun/Account/signIn', 'TAB_NOT_ALLOWED'],
    [`${base}/unknown?secret=x`, 'UNKNOWN_ROUTE']]) {
    h.tabs.set(1, { id: 1, url }); error(await h.command('inspect', {}, { tabId: 1 }), code);
  }
  h.tabs.set(1, { ...tab(1), pendingUrl: 'https://evil.test/' });
  error(await h.command('inspect', {}, { tabId: 1 }), 'TAB_NAVIGATING');
  error(await h.command('inspect', {}, { tabId: 999 }), 'TAB_NOT_FOUND');
  assert.equal(h.executions.length, 0);
}
// Run binding survives worker restart; student+stage journal is shared across runs.
{
  const h = harness(), runId = await start(h);
  h.session['careersky:batch'] = { active: true };
  error(await h.command('startRun', {}, { runId, tabId: 2 }), 'RUN_TAB_MISMATCH');
  delete h.session['careersky:batch'];
  error(await submit(h, runId, { tabId: 2 }), 'RUN_TAB_MISMATCH');
  error(await submit(h, randomUUID()), 'RUN_MISMATCH');
  error(await h.command('loginSubmit', { studentId: '00123456' }, { runId, tabId: 1 }), 'ACTION_ID_REQUIRED');
  assert.equal(h.executions.length, 0);
  const actionId = randomUUID();
  assert.deepEqual(await submit(h, runId, { actionId }), { ok: true, data: { dispatched: true } });
  const writes = h.events.filter((event) => event === 'local:set:start').length;
  error(await submit(h, runId, { actionId }), 'REPLAY_BLOCKED');
  error(await submit(h, runId), 'REPLAY_BLOCKED');
  assert.equal(h.events.filter((event) => event === 'local:set:start').length, writes);
  const restarted = harness({ local: h.local, session: h.session });
  const nextRun = await start(restarted);
  error(await submit(restarted, nextRun), 'REPLAY_BLOCKED');
  error(await restarted.command('loginSubmit', { studentId: '00987654' },
    { tabId: 1, runId: nextRun, actionId }), 'REPLAY_BLOCKED');
  assert.equal(restarted.executions.length, 0);
  assert.equal(h.executions.length, 1);
  for (const value of Object.values(h.local)) {
    assert.deepEqual(Object.keys(value).sort(), ['actionId', 'result', 'runId', 'stage', 'started', 'studentHash'].sort());
    assert.match(value.studentHash, /^[0-9a-f]{64}$/);
  }
  assert.ok(!JSON.stringify([h.local, h.session]).includes('00123456'));
  assert.ok(!JSON.stringify([h.local, h.session]).includes('NEVER_RETURN_TOKEN'));
}
// A/B account proof is forwarded unchanged, and a DOM mismatch is not treated as success.
{
  const h = harness(), runId = await start(h);
  h.setPage((op, args) => args.studentId === '00987654' ? { ok: false, code: 'ACCOUNT_MISMATCH', op } : { ok: true, value: { readback: true } });
  error(await h.command('registerBasics', { studentId: '00987654', name: 'PRIVATE_NAME',
    password: 'PRIVATE_PASSWORD', confirmation: 'PRIVATE_PASSWORD', phone: 'PRIVATE_PHONE' },
  { tabId: 1, runId }), 'ACCOUNT_MISMATCH');
  assert.equal(h.executions[0].args[1].studentId, '00987654');
  assert.ok(!JSON.stringify([h.local, h.session]).includes('PRIVATE_'));
}
// Await durable started + readback BEFORE dispatch; whole relay stays serial.
{
  let release, reached;
  const gate = new Promise((resolve) => { release = resolve; });
  const ready = new Promise((resolve) => { reached = resolve; });
  const h = harness({ beforeSet: async (name) => { if (name === 'local') { reached(); await gate; } } });
  const runId = await start(h), actionId = randomUUID();
  const first = submit(h, runId, { actionId });
  const duplicate = submit(h, runId, { actionId });
  await ready;
  assert.equal(h.executions.length, 0);
  release();
  assert.equal((await first).ok, true);
  error(await duplicate, 'REPLAY_BLOCKED');
  assert.equal(h.executions.length, 1);
  const executeAt = h.events.indexOf('execute');
  assert.ok(h.events.slice(0, executeAt).includes('local:set:done'));
  assert.equal(h.events.slice(0, executeAt).at(-2), 'local:get');
}
// Corrupt/failed persistence, no execution. No automatic replay after unknown click.
for (const options of [{ corruptRead: true }, { setError: 'local' }, { getError: 'local' }]) {
  const h = harness(options), runId = await start(h);
  error(await submit(h, runId), options.corruptRead ? 'STORAGE_VERIFY_FAILED' : 'STORAGE_UNAVAILABLE');
  assert.equal(h.executions.length, 0);
}
{
  const h = harness({ execute() { throw new Error('PRIVATE_PASSWORD https://secret.test/?token=OTP'); } });
  const runId = await start(h);
  error(await submit(h, runId), 'EXECUTION_UNKNOWN');
  assert.ok(Object.values(h.local).every((value) => value.result === 'unknown'));
  error(await submit(h, runId), 'REPLAY_BLOCKED');
  assert.equal(h.executions.length, 1);
  assert.ok(!JSON.stringify(h.local).includes('PRIVATE_PASSWORD'));
}
{
  const h = harness({ execute: () => [{ frameId: 0, result: { ok: true, value: { dispatched: true, raw: 'PRIVATE_OTP' } } }] });
  const runId = await start(h);
  error(await submit(h, runId), 'INVALID_PAGE_RESPONSE');
  assert.ok(Object.values(h.local).every((value) => value.result === 'unknown'));
  error(await submit(h, runId), 'REPLAY_BLOCKED');
  assert.equal(h.executions.length, 1);
  assert.ok(!JSON.stringify(h.local).includes('PRIVATE_OTP'));
}
// Strict response contracts, no raw errors, DOM text, extra frames, or extra fields.
for (const result of [[], [{ frameId: 1, result: { ok: true, value: inspectValue() } }],
  [{ frameId: 0, result: { ok: true, value: inspectValue() } }, { frameId: 1 }],
  [{ frameId: 0, result: { ok: true, value: { ...inspectValue(), password: 'SECRET' } } }],
  [{ frameId: 0, result: { ok: true, value: { ...inspectValue(), accountId: 'SECRET' } } }],
  [{ frameId: 0, result: { ok: true, value: { ...inspectValue(), registrationErrors: ['SECRET'] } } }],
  [{ frameId: 0, result: { ok: false, code: 'SECRET_RAW_ERROR', op: 'inspect' } }],
  [{ frameId: 0, result: { ok: false, code: 'WRONG_PAGE', op: 'logout' } }],
  [{ frameId: 0, result: { ok: false, code: 'WRONG_PAGE', op: 'inspect', message: 'SECRET' } }],
  [{ frameId: 0, error: 'SECRET', result: { ok: true, value: inspectValue() } }]]) {
  const h = harness({ execute: () => result });
  error(await h.command('inspect', {}, { tabId: 1 }), 'INVALID_PAGE_RESPONSE');
}
{
  const h = harness();
  assert.deepEqual(await h.command('inspect', {}, { tabId: 1 }), { ok: true, data: inspectValue() });
  h.setPage((op) => ({ ok: false, code: 'UNSUPPORTED_OPERATION', op }));
  const runId = await start(h);
  error(await h.command('openResume', { studentId: '00123456' }, { tabId: 1, runId }), 'UNSUPPORTED_OPERATION');
}
// Invalid ops/arguments/file shapes are refused before execute, including upload.
{
  const h = harness(), runId = await start(h);
  error(await h.command('eval', { code: 'alert(1)' }), 'UNSUPPORTED_OPERATION');
  error(await h.command('resolveLoginRejected'), 'UNSUPPORTED_OPERATION');
  error(await h.command('clear'), 'UNSUPPORTED_OPERATION');
  error(await h.command('uploadResume', { studentId: '00123456', file: { name: 'bad.exe', base64: 'AAAA' } },
    { tabId: 1, runId, actionId: randomUUID() }), 'UNSUPPORTED_OPERATION');
  for (const args of [{ studentId: '00123456', file: {} }, { studentId: '00123456', password: {} },
    { studentId: 'not-a-student' }, { studentId: '00123456', base64: 'AAAA' }]) {
    error(await h.command('registerBasics', args, { tabId: 1, runId }), 'INVALID_ARGUMENTS');
  }
  error(await h.command('registerBasics', { studentId: '00123456', name: '中'.repeat(24000) },
    { tabId: 1, runId }), 'PAYLOAD_TOO_LARGE');
  assert.equal(h.executions.length, 0);
  assert.deepEqual(h.local, {});
}

// Exact route allowlist: hashes/query never widen the allowed pathname.
{
  const h = harness();
  for (const path of ['/jixun/Account/signIn', '/jixun/Account/Default', '/jixun/UserInfo/RegisterUser',
    '/jixun/UserInfo/BindWx', '/jixun/Interest/Interest']) {
    for (const suffix of ['', '?token=SECRET#/resume1', '#/resume3/123456']) {
      h.tabs.set(1, { id: 1, url: `${base}${path}${suffix}` });
      assert.deepEqual(await h.command('bind'), { ok: true, data: { tabId: 1, path } });
      assert.equal((await h.command('inspect', {}, { tabId: 1 })).ok, true);
    }
  }
  const count = h.executions.length;
  for (const path of ['/jixun/Interest/Interest2', '/jixun/Interest/Interest/', '/jixun/Account/Default2',
    '/jixun/UserInfo/BindWx/extra', '/unknown#/jixun/Interest/Interest']) {
    h.tabs.set(1, { id: 1, url: `${base}${path}` });
    error(await h.command('resumeState', {}, { tabId: 1 }), 'UNKNOWN_ROUTE');
  }
  h.tabs.set(1, { id: 1, url: 'https://other.careersky.cn/jixun/Interest/Interest#/resume1' });
  error(await h.command('resumeState', {}, { tabId: 1 }), 'TAB_NOT_ALLOWED');
  assert.equal(h.executions.length, count);
}
// Frozen op names, precise new success envelopes, and critical-only action IDs.
{
  const h = harness(), runId = await start(h);
  for (const op of ['openResume', 'uploadResume', 'exportSubmit', 'aiOptimizeClick', 'saveClick']) {
    error(await h.command(op, { studentId: '00123456' }, { tabId: 1, runId, actionId: randomUUID() }), 'UNSUPPORTED_OPERATION');
  }
  for (const op of ['loginSubmit', 'registerSubmit', 'attachResume', 'aiOptimize', 'resumeSave', 'exportChoose', 'logout']) {
    error(await h.command(op, { studentId: '00123456' },
      { tabId: 1, runId, ...(op === 'attachResume' ? { resumeBase64: 'QUJD' } : {}) }), 'ACTION_ID_REQUIRED');
  }
  const readonly = await h.command('resumeState', {}, { tabId: 1 });
  assert.deepEqual(readonly, { ok: true, data: resumeValue() });
  for (const op of ['skipWechat', 'resumeOpen', 'jobFill', 'phoneSubmit', 'exportOpen', 'goHome']) {
    error(await h.command(op, { studentId: '00123456' }, { tabId: 1 }), 'RUN_REQUIRED');
    error(await h.command(op, {}, { tabId: 1, runId }), 'INVALID_ARGUMENTS');
    assert.equal((await h.command(op, { studentId: '00123456' }, { tabId: 1, runId })).ok, true);
  }
  h.setPage(() => ({ ok: true, value: { ready: true } }));
  assert.deepEqual(await h.command('resumeOpen', { studentId: '00123456' }, { tabId: 1, runId }),
    { ok: true, data: { ready: true } });
  h.setPage(() => ({ ok: true, value: { dispatched: true } }));
  for (const op of ['aiOptimize', 'resumeSave', 'exportChoose', 'logout']) {
    const extra = { tabId: 1, runId, actionId: randomUUID() };
    assert.equal((await h.command(op, { studentId: '00123456' }, extra)).ok, true);
    // Repeatable resume actions may retry with a fresh action id...
    assert.equal((await h.command(op, { studentId: '00123456' }, { ...extra, actionId: randomUUID() })).ok, true);
    // ...but the exact action id stays single-use.
    error(await h.command(op, { studentId: '00123456' }, extra), 'REPLAY_BLOCKED');
  }
}
// A finished batch may move its binding to another tab; a live one must not.
{
  const h = harness(), runId = await start(h);
  h.session['careersky:batch'] = { active: true };
  error(await h.command('startRun', {}, { runId, tabId: 2 }), 'RUN_TAB_MISMATCH');
  h.session['careersky:batch'] = { active: false };
  assert.equal((await h.command('startRun', {}, { runId: randomUUID(), tabId: 2 })).ok, true);
  assert.equal(h.session['careersky:run'].tabId, 2);
}
// Resume state is read-only and rejects unsafe hash/route/text/extra properties.
for (const change of [{ hash: '#/resume3/abc' }, { hash: '#/resume3/123?token=SECRET' },
  { hash: '#/resume3/123<script>' }, { hash: '#/resume3/123%2f456' }, { hash: '#/resume6' },
  { hash: '#/resume3/' + '1'.repeat(201) }, { route: '/jixun/Interest/Interest2' },
  { step: 0 }, { step: 6 }, { uploadModal: 'false' }, { raw: 'SECRET' }]) {
  const h = harness();
  h.setPage(() => ({ ok: true, value: { ...resumeValue(), ...change } }));
  error(await h.command('resumeState', {}, { tabId: 1 }), 'INVALID_PAGE_RESPONSE');
  assert.deepEqual(h.local, {});
}
{
  const h = harness();
  for (const hash of ['', '#/resume1', '#/resume5/000123']) {
    h.setPage(() => ({ ok: true, value: { ...resumeValue(), hash, step: null } }));
    assert.equal((await h.command('resumeState', {}, { tabId: 1 })).ok, true);
  }
}
// Large attachment is the sole >64KiB RPC exception; never storage/result bytes.
{
  const h = harness(), runId = await start(h), actionId = randomUUID();
  const resumeBase64 = 'QUJD'.repeat(20000);
  const response = await h.command('attachResume', { studentId: '00123456' }, { tabId: 1, runId, actionId, resumeBase64 });
  assert.deepEqual(response, { ok: true, data: { attached: true, size: 3 } });
  assert.deepEqual(copy(h.executions[0].args), ['attachResume', { studentId: '00123456', resumeBase64 }]);
  assert.ok(!JSON.stringify([h.local, h.session, response]).includes(resumeBase64));
  for (const entry of Object.values(h.local)) {
    assert.deepEqual(Object.keys(entry).sort(), ['actionId', 'result', 'runId', 'stage', 'started', 'studentHash'].sort());
  }
  // Re-uploading the same stored file is idempotent: a fresh action id may retry,
  // while the original action id stays single-use.
  assert.equal((await h.command('attachResume', { studentId: '00123456' },
    { tabId: 1, runId, actionId: randomUUID(), resumeBase64 })).ok, true);
  error(await h.command('attachResume', { studentId: '00123456' },
    { tabId: 1, runId, actionId, resumeBase64 }), 'REPLAY_BLOCKED');
  error(await h.command('jobFill', { studentId: '00123456' }, { tabId: 1, runId, resumeBase64 }), 'INVALID_ARGUMENTS');
}
{
  const h = harness(), runId = await start(h);
  const before = copy([h.local, h.session]);
  const writes = h.events.filter((event) => String(event).includes('set:start')).length;
  for (const resumeBase64 of [undefined, null, 123, '']) {
    error(await h.command('attachResume', { studentId: '00123456' },
      { tabId: 1, runId, actionId: randomUUID(), resumeBase64 }), 'INVALID_ARGUMENTS');
  }
  error(await h.command('attachResume', { studentId: '00123456' },
    { tabId: 1, runId, actionId: randomUUID(), resumeBase64: 'A'.repeat(34 * 1024 * 1024 + 1) }), 'RESUME_TOO_LARGE');
  assert.equal(h.executions.length, 0);
  assert.equal(h.events.filter((event) => String(event).includes('set:start')).length, writes);
  assert.deepEqual([h.local, h.session], before);
}
for (const value of [{ attached: true, size: 0 }, { attached: true, size: -1 }, { attached: true, size: 1.5 },
  { attached: true, size: 3, resumeBase64: 'QUJD' }, { attached: true, size: 3, bytes: [1, 2, 3] }]) {
  const h = harness(), runId = await start(h);
  h.setPage(() => ({ ok: true, value }));
  error(await h.command('attachResume', { studentId: '00123456' },
    { tabId: 1, runId, actionId: randomUUID(), resumeBase64: 'QUJD' }), 'INVALID_PAGE_RESPONSE');
  assert.ok(!JSON.stringify(h.local).includes('QUJD'));
}
{
  let injectedLength = 0;
  const h = harness({ execute(spec) {
    injectedLength = spec.args[1].resumeBase64.length;
    // Do not retain the boundary fixture in the mock's execution history.
    spec.args[1].resumeBase64 = '[discarded test fixture]';
    return [{ frameId: 0, result: { ok: true, value: { attached: true, size: 26738688 } } }];
  } });
  const runId = await start(h);
  assert.equal((await h.command('attachResume', { studentId: '00123456' },
    { tabId: 1, runId, actionId: randomUUID(), resumeBase64: 'A'.repeat(34 * 1024 * 1024) })).ok, true);
  assert.equal(injectedLength, 34 * 1024 * 1024);
  assert.ok(JSON.stringify([h.local, h.session]).length < 4096);
}
// setActiveStudent: panel-only control RPC, no DOM write, same run and tab only.
{
  const h = harness(), runId = await start(h);
  const set = (studentId, extra = {}) => h.command('setActiveStudent', { studentId }, { tabId: 1, runId, ...extra });
  error(await set('00123456', { runId: randomUUID() }), 'RUN_MISMATCH');
  error(await set('00123456', { tabId: 2 }), 'RUN_TAB_MISMATCH');
  error(await set('../123'), 'INVALID_ARGUMENTS');
  error(await h.send({ type: 'careersky:command', op: 'setActiveStudent', args: { studentId: '00123456' },
    tabId: 1, runId }, { ...sender, url: `${base}/panel.html` }), 'SENDER_NOT_ALLOWED');
  assert.deepEqual(await set('00123456'), { ok: true, data: { activeStudentId: '00123456' } });
  assert.deepEqual(await set('00987654'), { ok: true, data: { activeStudentId: '00987654' } });
  assert.deepEqual(h.session['careersky:run'], { runId, tabId: 1, activeStudentId: '00987654' });
  assert.equal(h.executions.length, 0);
  assert.deepEqual(h.local, {});
}
// Download suggestions only for matching school source + extension + active student.
{
  const h = harness(), runId = await start(h);
  const suggestions = [];
  const suggest = (value) => suggestions.push(copy(value));
  const item = { url: `${base}/download?id=SECRET`, filename: 'resume.docx' };
  assert.equal(h.download(item, suggest), false);
  assert.deepEqual(suggestions, []);
  await h.command('setActiveStudent', { studentId: '00123456' }, { tabId: 1, runId });
  for (const field of ['url', 'finalUrl', 'referrer']) {
    assert.equal(h.download({ url: 'https://cdn.example.test/file', [field]: `${base}/file?token=SECRET`, filename: 'resume.PDF' }, suggest), false);
  }
  assert.deepEqual(suggestions, Array.from({ length: 3 }, () => ({ filename: '简历导出/00123456_行政总裁.docx', conflictAction: 'uniquify' })));
  const count = suggestions.length;
  for (const other of [{ url: 'https://evil.test/file', filename: 'resume.docx' },
    { url: 'https://swpu.careersky.cn.evil.test/file', filename: 'resume.pdf' },
    { url: 'http://swpu.careersky.cn/file', filename: 'resume.docx' },
    { url: 'file:///resume.docx', filename: 'resume.docx' },
    { url: `${base}/file`, filename: 'resume.doc' }, { url: `${base}/file`, filename: 'resume.docx.exe' },
    { url: `${base}/file`, filename: 'resume.pdf?token=x' }, { url: `${base}/file` }, null]) {
    assert.equal(h.download(other, suggest), false);
  }
  assert.equal(suggestions.length, count);
  assert.doesNotThrow(() => h.download(item, () => { throw new Error('DOWNLOAD_SUGGEST_FAILED'); }));
  await h.command('setActiveStudent', { studentId: '00987654' }, { tabId: 1, runId });
  h.download(item, suggest);
  assert.equal(suggestions.at(-1).filename, '简历导出/00987654_行政总裁.docx');
  const restarted = harness({ session: h.session });
  await restarted.command('inspect', {}, { tabId: 1 }); // wait for session hydration
  restarted.download(item, suggest);
  assert.equal(suggestions.at(-1).filename, '简历导出/00987654_行政总裁.docx');
  await start(h); // new run must not inherit the previous student's download name
  const previous = suggestions.length;
  h.download(item, suggest);
  assert.equal(suggestions.length, previous);
}
for (const options of [{ noDownloads: true }, { downloadRegistrationError: true }]) {
  const h = harness(options), runId = await start(h);
  assert.equal((await h.command('setActiveStudent', { studentId: '00123456' }, { tabId: 1, runId })).ok, true);
}
// rearmLogin is not a general unlock: fresh, exact login/captcha rejection only.
{
  const h = harness(), runId = await start(h), initialActionId = randomUUID(), rearmId = randomUUID();
  await submit(h, runId, { actionId: initialActionId });
  const old = copy(h.local[`careersky:action:${initialActionId}`]);
  error(await h.command('rearmLogin', { studentId: '00123456' },
    { tabId: 2, runId, actionId: randomUUID() }), 'RUN_TAB_MISMATCH');
  // A dispatched attempt from another batch is still not rearmable.
  error(await h.command('rearmLogin', { studentId: '00123456' },
    { tabId: 1, runId: randomUUID(), actionId: randomUUID() }), 'REARM_NOT_ALLOWED');
  error(await h.command('rearmLogin', { studentId: '00123456' }, { tabId: 1, runId }), 'ACTION_ID_REQUIRED');
  h.setPage((op) => ({ ok: true, value: { ...inspectValue(), loginError: 'captcha' } }));
  const prior = h.executions.length;
  assert.deepEqual(await h.command('rearmLogin', { studentId: '00123456' }, { tabId: 1, runId, actionId: rearmId }),
    { ok: true, data: { rearmed: true } });
  assert.equal(h.executions.length, prior + 1);
  assert.equal(h.executions.at(-1).args[0], 'inspect');
  const stageKey = Object.keys(h.local).find((key) => key.startsWith('careersky:journal:'));
  const history = h.local[`careersky:action:${initialActionId}`];
  assert.deepEqual(history, old);
  assert.deepEqual(h.local[stageKey], { ...old, result: 'rejected_rearmed', rearmedAt: h.local[stageKey].rearmedAt });
  assert.ok(Number.isInteger(h.local[stageKey].rearmedAt));
  assert.equal(h.local[`careersky:action:${rearmId}`], undefined);
  assert.equal(Object.keys(h.local).length, 2);
  const rearmedSnapshot = copy(h.local);
  const writes = h.events.filter((event) => event === 'local:set:start').length;
  // A repeated rearm RPC is idempotent, but still performs a fresh inspection.
  assert.deepEqual(await h.command('rearmLogin', { studentId: '00123456' }, { tabId: 1, runId, actionId: rearmId }),
    { ok: true, data: { rearmed: true } });
  assert.equal(h.executions.length, prior + 2);
  assert.deepEqual(h.local, rearmedSnapshot);
  assert.equal(h.events.filter((event) => event === 'local:set:start').length, writes);
  error(await submit(h, runId, { actionId: initialActionId }), 'REPLAY_BLOCKED');
  const secondActionId = randomUUID();
  h.setPage(() => ({ ok: true, value: { dispatched: true } }));
  assert.equal((await submit(h, runId, { actionId: secondActionId })).ok, true);
  // A second captcha rejection can rearm the same student's new submission.
  h.setPage(() => ({ ok: true, value: { ...inspectValue(), loginError: 'captcha' } }));
  assert.deepEqual(await h.command('rearmLogin', { studentId: '00123456' }, { tabId: 1, runId, actionId: rearmId }),
    { ok: true, data: { rearmed: true } });
  assert.equal(Object.keys(h.local).length, 3);
  assert.equal(h.local[`careersky:action:${rearmId}`], undefined);
  assert.ok(Object.values(h.local).every((entry) => entry.stage === 'loginSubmit'));
  assert.deepEqual(h.local[`careersky:action:${initialActionId}`], old);
  assert.equal(h.local[`careersky:action:${secondActionId}`].result, 'dispatched');
  error(await h.command('loginSubmit', { studentId: '00123456' }, { tabId: 1, runId }), 'ACTION_ID_REQUIRED');
  error(await submit(h, runId, { actionId: initialActionId }), 'REPLAY_BLOCKED');
  error(await submit(h, runId, { actionId: secondActionId }), 'REPLAY_BLOCKED');
  h.setPage(() => ({ ok: true, value: { dispatched: true } }));
  assert.equal((await submit(h, runId, { actionId: randomUUID() })).ok, true);
  error(await submit(h, runId), 'REPLAY_BLOCKED');
}
for (const condition of ['unknown', 'started', 'no-journal', 'register', 'home', 'credentials', 'success', 'bad-response', 'inspect-throws']) {
  const h = harness(), runId = await start(h);
  if (condition !== 'no-journal') await submit(h, runId);
  if (['unknown', 'started'].includes(condition)) {
    for (const value of Object.values(h.local)) value.result = condition;
  }
  h.setPage(() => {
    if (condition === 'inspect-throws') throw new Error('PRIVATE_ERROR');
    return { ok: true, value: condition === 'bad-response' ? { raw: 'SECRET' } :
      { ...inspectValue(), kind: condition === 'register' ? 'register' : 'login',
        loginError: condition === 'success' ? null : condition === 'credentials' ? 'credentials' : 'captcha' } };
  });
  if (condition === 'register') h.tabs.set(1, tab(1, '/jixun/UserInfo/RegisterUser'));
  if (condition === 'home') h.tabs.set(1, tab(1, '/jixun/Account/Default'));
  const before = copy(h.local), writes = h.events.filter((event) => event === 'local:set:start').length;
  error(await h.command('rearmLogin', { studentId: '00123456' }, { tabId: 1, runId, actionId: randomUUID() }), 'REARM_NOT_ALLOWED');
  assert.deepEqual(h.local, before);
  assert.equal(h.events.filter((event) => event === 'local:set:start').length, writes);
  if (condition !== 'no-journal') error(await submit(h, runId), 'REPLAY_BLOCKED');
}

// A page-level rejection never reached the site, so it may be rearmed even from
// an earlier batch; a dispatched stage still needs the current run and captcha.
{
  const h = harness(), runId = await start(h);
  await submit(h, runId);
  for (const value of Object.values(h.local)) value.result = 'rejected';
  h.setPage(() => ({ ok: true, value: { ...inspectValue(), kind: 'login', loginError: null } }));
  const otherRun = randomUUID();
  assert.equal((await h.command('rearmLogin', { studentId: '00123456' },
    { tabId: 1, runId: otherRun, actionId: randomUUID() })).ok, true);
  assert.equal(Object.values(h.local).find((value) => value.stage === 'loginSubmit').result, 'rejected_rearmed');
}

console.log('CareerSky background: offline sender/tab/run/journal/attachment/rearm/download/response checks passed');
