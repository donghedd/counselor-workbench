/* Static contract audit across the four layers of the floating-panel plugin.
 * Name/field drift between them has broken sibling extensions before, so this
 * runs before any live use.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'extensions', 'careersky-filler');
const read = (name) => readFileSync(join(root, name), 'utf8');
const bg = read('bg.js');
const pageops = read('pageops.js');
const runner = read('runner.js');
const content = read('panel-content.js');
const panel = read('panel.html');
const manifest = JSON.parse(read('manifest.json'));

const checks = [];
function check(name, fn) {
  try { fn(); checks.push(`PASS ${name}`); }
  catch (error) { checks.push(`FAIL ${name}: ${error.message}`); throw error; }
}

const opList = [...bg.matchAll(/const OPS = new Set\(\[([\s\S]*?)\]\);/g)][0][1]
  .split(',').map((part) => part.trim().replace(/^'|'$/g, '')).filter(Boolean);
const criticalList = [...bg.matchAll(/const CRITICAL = new Set\(\[([\s\S]*?)\]\);/g)][0][1]
  .split(',').map((part) => part.trim().replace(/^'|'$/g, '')).filter(Boolean);
const pageCases = new Set([...pageops.matchAll(/case '([A-Za-z]+)'/g)].map((match) => match[1]));
const runnerOps = new Set([...runner.matchAll(/(?:write|command)\('([A-Za-z]+)'/g)].map((match) => match[1]));

// downloadState is answered by the worker itself (downloads API), not the page.
const RELAY_ONLY = new Set(['downloadState']);
check('relay ops all have a page-operation branch', () => {
  assert.deepEqual(opList.filter((op) => !pageCases.has(op) && !RELAY_ONLY.has(op)), []);
});

check('page-operation branches are all reachable through the relay', () => {
  const extra = [...pageCases].filter((op) => !opList.includes(op) && op !== 'skipWechat');
  assert.deepEqual(extra, []);
});

check('runner only uses declared operations', () => {
  const allowed = new Set([...opList, 'bind', 'startRun', 'setActiveStudent', 'rearmLogin', 'downloadState']);
  assert.deepEqual([...runnerOps].filter((op) => !allowed.has(op)), []);
});

check('every runner write carries a studentId', () => {
  const offenders = [];
  for (const match of runner.matchAll(/write\('([A-Za-z]+)',\s*\{([^}]*)\}/g)) {
    if (!/\bstudentId\b/.test(match[2])) offenders.push(match[1]);
  }
  assert.deepEqual(offenders, []);
  assert.match(runner, /actionId: uuid\(\)/);
});

check('relay critical ops match the irreversibility list', () => {
  assert.deepEqual([...criticalList].sort(), ['aiOptimize', 'attachResume', 'exportChoose',
    'loginSubmit', 'logout', 'registerSubmit', 'resumeSave'].sort());
});

check('manifest injects the floating panel and exposes its assets', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions.sort(), ['downloads', 'scripting', 'storage']);
  assert.deepEqual(manifest.content_scripts[0].matches, ['https://swpu.careersky.cn/*']);
  assert.deepEqual(manifest.content_scripts[0].js, ['panel-content.js']);
  const resources = manifest.web_accessible_resources[0].resources;
  for (const asset of ['panel.html', 'panel.css', 'runner.js', 'schema.js', 'xlsx.js', 'xlsx-write.js', 'template.xlsx', 'localdata/*']) {
    assert.ok(resources.includes(asset), `missing ${asset}`);
  }
  assert.equal(manifest.side_panel, undefined);
});

check('manifest reserves no other origin', () => {
  assert.deepEqual(manifest.host_permissions, ['https://swpu.careersky.cn/*']);
  assert.deepEqual(manifest.web_accessible_resources[0].matches, ['https://swpu.careersky.cn/*']);
});

check('panel markup exposes every id the runner binds', () => {
  const ids = new Set([...panel.matchAll(/id="([^"]+)"/g)].map((match) => match[1]));
  const used = new Set([...runner.matchAll(/byId\('([^']+)'\)/g)].map((match) => match[1]));
  assert.deepEqual([...used].filter((id) => !ids.has(id)), []);
});

check('the injected panel loads the runtime through extension URLs', () => {
  for (const asset of ['panel.html', 'panel.css', 'xlsx.js', 'xlsx-write.js', 'schema.js', 'runner.js']) {
    assert.ok(content.includes(`asset('${asset}')`), `missing ${asset}`);
  }
  assert.match(content, /attachShadow\(\{ mode: 'open' \}\)/);
});

check('the async spreadsheet parser is always awaited', () => {
  const calls = [...runner.matchAll(/.{40}CareerSkyXlsx\.parseXlsx\(/gs)];
  assert.equal(calls.length, 3);
  assert.ok(calls.every((match) => /await\s+window\.CareerSkyXlsx\.parseXlsx\($/.test(match[0].slice(-60).trim()) ||
    match[0].includes('await window.CareerSkyXlsx.parseXlsx(')), 'parseXlsx must be awaited');
});

check('runner never persists to disk storage or logs secrets', () => {
  assert.doesNotMatch(runner, /storage\.local|localStorage|sessionStorage|indexedDB/);
  assert.match(runner, /chrome\.storage\.session/);
  assert.doesNotMatch(runner, /console\./);
});

check('relay never writes the attachment bytes into storage or the response', () => {
  const body = bg.slice(bg.indexOf('async function command'));
  assert.doesNotMatch(body, /save\('local',[^\n]*resumeBase64/);
  assert.doesNotMatch(body, /success\(\{[^}]*resumeBase64/);
});

check('every page-operation failure code is relayed verbatim', () => {
  const declaration = bg.match(/const PAGE_CODES = new Set\(\(([\s\S]*?)\)\.split\(' '\)\);/);
  assert.ok(declaration, 'PAGE_CODES declaration not found');
  const allowed = new Set(declaration[1].match(/[A-Z][A-Z0-9_]{2,}/g) || []);
  const used = new Set([
    ...[...pageops.matchAll(/fail\('([A-Z0-9_]+)'/g)].map((match) => match[1]),
    ...[...pageops.matchAll(/unique\([^\n]*?'([A-Z][A-Z0-9_]+)'\)/g)].map((match) => match[1])
  ]);
  assert.deepEqual([...used].filter((code) => !allowed.has(code)), []);
});

check('page operations only navigate to the two fixed routes', () => {
  assert.deepEqual([...pageops.matchAll(/location\.assign\('([^']+)'\)/g)].map((m) => m[1]),
    ['/jixun/Interest/Interest#/resume1', '/jixun/Account/Default']);
});

check('content panel is injected only on the school origin', () => {
  assert.match(content, /\^https:\\\/\\\/swpu\\\.careersky\\\.cn/);
});

console.log(checks.join('\n'));
console.log(`${checks.length} contract checks passed`);
