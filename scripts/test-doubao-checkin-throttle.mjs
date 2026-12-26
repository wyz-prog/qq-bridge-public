#!/usr/bin/env node
// test-doubao-checkin-throttle.mjs — 豆包签到「控频 + 控并发」判据。
// 老大：控制住频率和并发，别把号搞疯。
//  ① 全局最小运行间隔（15min）：刚跑完再点按钮/自动链再触发都拦下，不开浏览器、不访问活动页；
//  ② 跨天放行：新的一天必须能补签，不能被昨天的间隔卡住；
//  ③ 全号已签/熔断 → 直接短路，连 Edge 都不启动（零网络访问）；
//  ④ 桥接手动补签端点必须把 LOCKED / TOO_SOON / BROWSER 判为失败，不能误报成功。
// 从真实脚本/bridge.js 原样切段真跑，不手抄实现。
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { listSourceFiles } from './lib/bridge-source.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = fs.readFileSync(path.join(ROOT, 'scripts', 'doubao-web-checkin.mjs'), 'utf8');
// 2026-12-13：端点开始成批搬进 src/console-routes-*.js，这里按 marker 切段的口径必须跟着搬。
// checkin 端点（target.startsWith('doubao') … 'workbuddy'）已经搬去 console-routes-accounts-claim.js，
// 只读 bridge.js 就变成「找不到切段边界」的假红。聚合口径与 test-proactive-send 的处理一致：
// 测的是「这段逻辑还在、还这么写」，不是「它住在哪个文件」。
const BRIDGE = [
  fs.readFileSync(path.join(ROOT, 'src', 'bridge.js'), 'utf8'),
  ...listSourceFiles()
    .filter((p) => /^console-routes-.*\.m?js$/.test(path.basename(p)))
    .sort()
    .map((p) => fs.readFileSync(p, 'utf8')),
].join('\n');
const WEB_LINES = WEB.split(/\r?\n/);
let pass = 0, fail = 0;
const check = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { fail += 1; console.log(`  ✗ ${name}\n      ${e?.message ?? e}`); }
};
function slice(lines, startPred, endPred) {
  const a = lines.findIndex(startPred);
  const b = lines.findIndex(endPred, a + 1);
  assert.ok(a >= 0 && b > a, '找不到切段边界：脚本结构变了要同步改用例');
  return lines.slice(a, b).join('\n');
}

// 频率闸门段：readJson → tooSoon/markRun/allAccountsDone → atomicWrite/saveGuard/锁 → 结果文件构造
const SEG = slice(WEB_LINES,
  (l) => l.startsWith('function readJson('),
  (l) => l.startsWith('// 调用 Python 导出 Cookie')
);
const SEG_RESULT = slice(WEB_LINES,
  (l) => l.startsWith('function buildCheckinResultFile('),
  (l) => l.startsWith('async function signOne(')
);

function fakeFs(initial = {}) {
  const store = new Map(Object.entries(initial));
  const calls = [];
  return {
    store, calls,
    mkdirSync() {},
    writeFileSync(p, d) { calls.push(['write', p, d]); store.set(String(p), d); },
    renameSync(a, b) { calls.push(['rename', a, b]); store.set(String(b), store.get(String(a))); store.delete(String(a)); },
    openSync(p, flag) {
      calls.push(['open', p, flag]);
      if (flag === 'wx' && store.has(String(p))) { const e = new Error('EEXIST'); e.code = 'EEXIST'; throw e; }
      store.set(String(p), ''); return 42;
    },
    closeSync() {},
    readFileSync(p) { const v = store.get(String(p)); if (v == null) throw new Error('ENOENT'); return v; },
    unlinkSync(p) { calls.push(['unlink', p]); store.delete(String(p)); },
  };
}

const G = '/s/state/doubao-checkin-guard.json';
const R = '/s/state/doubao-checkin-run.json';
const RF = '/s/state/doubao-checkin.json';
const MIN = 15 * 60_000;
const bjDate = (at = Date.now()) => new Date(at + 8 * 3600_000).toISOString().slice(0, 10);
const H = new Function('fs', 'path', 'ROOT', 'GUARD_FILE', 'RUN_STAMP_FILE', 'RESULT_FILE',
  'MIN_RUN_INTERVAL_MS', 'bjDate', 'log',
  `${SEG}\n${SEG_RESULT}\nreturn { readJson, tooSoon, markRun, allAccountsDone, atomicWrite, saveGuard, acquireLock, releaseLock };`
);
const mk = (f) => H(f, path, '/s', G, R, RF, MIN, bjDate, () => {});

console.log('\n── 频率闸门 ──');

const NOW = Date.parse('2026-12-05T17:30:00+08:00');

check('没有运行记录 → 放行', () => {
  assert.strictEqual(mk(fakeFs()).tooSoon(0, NOW), false);
});

check('距上次运行 <15min → 拦下（不开浏览器）', () => {
  const h = mk(fakeFs());
  assert.strictEqual(h.tooSoon(NOW - 14 * 60_000, NOW), true, '14min 该拦');
  assert.strictEqual(h.tooSoon(NOW - 15 * 60_000, NOW), false, '15min 该放行');
});

check('跨天放行：昨天 23:58 跑过，今天 00:02 能补签', () => {
  const yesterday = Date.parse('2026-12-04T23:58:00+08:00');
  const today = Date.parse('2026-12-05T00:02:00+08:00');
  assert.strictEqual(bjDate(yesterday) === bjDate(today), false);
  assert.strictEqual(mk(fakeFs()).tooSoon(yesterday, today), false, '跨天被昨天的间隔卡住了');
});

check('markRun 原子写运行戳（崩溃不留半截时间）', () => {
  const f = fakeFs();
  mk(f).markRun(NOW);
  assert.ok(f.calls.some((c) => c[0] === 'rename'), '运行戳非原子写');
  assert.deepStrictEqual(JSON.parse(f.store.get(R)), { lastRunAt: NOW });
});

console.log('\n── 全号已签 / 熔断短路 ──');

const ACC = [{ profile: 'p1' }, { profile: 'p2' }];
const DONE = { p1: { submitted: { date: '2026-12-05', status: 'success' } },
               p2: { submitted: { date: '2026-12-05', status: 'already' } } };

check('全号已签 → 短路（不启动 Edge）', () => {
  assert.strictEqual(mk(fakeFs()).allAccountsDone(ACC, DONE, '2026-12-05'), true);
});

check('有一个未签 → 不短路', () => {
  assert.strictEqual(mk(fakeFs()).allAccountsDone(ACC, { p1: DONE.p1 }, '2026-12-05'), false);
});

check('未确认(submitted) 或只熔断 → 不算已签，要回去处理', () => {
  assert.strictEqual(mk(fakeFs()).allAccountsDone([{ profile: 'p1' }],
    { p1: { submitted: { date: '2026-12-05', status: 'submitted' } } }, '2026-12-05'), false);
  assert.strictEqual(mk(fakeFs()).allAccountsDone([{ profile: 'p1' }],
    { p1: { until: NOW + 3600_000, code: '710010702' } }, '2026-12-05'), false);
});

console.log('\n── 调用点与端点判定（防接线被删还绿）──');

check('主流程：频率闸门在启动浏览器之前、markRun 在拿锁之后', () => {
  // 用 lastIndexOf 取调用点（indexOf 会命中函数定义）
  const too = WEB.lastIndexOf('tooSoon(');
  const mark = WEB.lastIndexOf('markRun(');
  const launch = WEB.indexOf('chromium.launch(');
  const lockCall = WEB.lastIndexOf('acquireLock()');
  assert.ok(WEB.includes('if (tooSoon('), '频率闸门被短路或删掉了（只剩函数定义不算）');
  assert.ok(too > 0 && too < launch, `频率闸门(${too}) 必须在浏览器启动(${launch}) 前`);
  assert.ok(mark > lockCall, `markRun(${mark}) 必须在拿锁(${lockCall}) 后`);
  assert.ok(WEB.includes('allAccountsDone('), '缺全号已签短路');
});

check('桥接手动补签端点把 LOCKED / TOO_SOON / BROWSER 判为失败', () => {
  const seg = slice(BRIDGE.split(/\r?\n/),
    (l) => l.includes("target.startsWith('doubao')"),
    (l) => l.includes("target.startsWith('workbuddy')")
  );
  assert.ok(seg.includes('LOCKED'), '端点没识别 LOCKED');
  assert.ok(seg.includes('TOO_SOON'), '端点没识别 TOO_SOON');
  assert.ok(seg.includes('BROWSER'), '端点没识别 BROWSER');
  assert.ok(seg.includes('!blocked'), 'ok 判定没排除被拦截的结果（会误报成功）');
  assert.ok(!seg.includes('false &&'), '端点闸门被短路');
  assert.ok(seg.includes('sendJson('), '端点没回 JSON');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;
