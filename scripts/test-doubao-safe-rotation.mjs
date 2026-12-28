#!/usr/bin/env node
// test-doubao-safe-rotation.mjs — 豆包签到「安全轮换」判据。
// 目标：轮换过程尽量不犯错——
//   ① 账号级错误优先于网络瞬错（不能漏掉真正需要换号的信号）；
//   ② 轮换决策显式化：风控/验证停池、账号级换号、瞬错只重试不换号；
//   ③ guard / 结果文件原子写（写坏不会丢幂等与熔断状态 → 不会重复点击）；
//   ④ 跨进程锁（自动链与手动补签不能同时点同一批号）。
// 按本区惯例：从真实模块/脚本原样切段真跑，不手抄实现。
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MOD = await import(pathToFileURL(path.join(ROOT, 'src', 'doubao-checkin-schedule.mjs')).href);
const SRC = fs.readFileSync(path.join(ROOT, 'scripts', 'doubao-web-checkin.mjs'), 'utf8');
const LINES = SRC.split(/\r?\n/);
let pass = 0, fail = 0;
const check = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { fail += 1; console.log(`  ✗ ${name}\n      ${e?.message ?? e}`); }
};
function slice(startPred, endPred) {
  const a = LINES.findIndex(startPred);
  const b = LINES.findIndex(endPred, a + 1);
  assert.ok(a >= 0 && b > a, '找不到切段边界：脚本结构变了要同步改用例');
  return LINES.slice(a, b).join('\n');
}

// ── ① 账号级错误优先 ──────────────────────────────────────────────
console.log('\n── 错误分类：账号级优先 ──');

check('网络瞬错 + 账号级限流同轮 → 判为账号级（不能漏掉换号信号）', () => {
  const r = MOD.classifyFailure([
    { label: '账号1', status: 'error', reason: 'CDP ECONNRESET' },
    { label: '账号2', status: 'error', reason: '账号级限流 429' },
  ]);
  assert.strictEqual(r.kind, 'throttle', `实得 ${r.kind}`);
  assert.strictEqual(r.switchAccount, true);
});

check('风控 + 瞬错同轮 → 判为风控（最高优先级熔断）', () => {
  const r = MOD.classifyFailure([
    { label: '账号1', status: 'error', reason: 'ECONNRESET' },
    { label: '账号2', status: 'frozen', reason: '风控码 <qq-id>' },
  ]);
  assert.strictEqual(r.kind, 'risk');
  assert.strictEqual(r.switchAccount, true);
});

// ── ② 显式轮换决策 ────────────────────────────────────────────────
console.log('\n── 轮换决策（stop / next / retry）──');
const R = (r) => (typeof MOD.decideRotation === 'function'
  ? MOD.decideRotation(r) : { action: 'MISSING', cooldownMs: 0 });

check('风控 / 人工验证 → stop（停整池，避免连锁风控）', () => {
  const a = R({ status: 'frozen', reason: '风控码 710010702' });
  const b = R({ status: 'frozen', reason: '页面要求人机验证' });
  assert.strictEqual(a.action, 'stop', `风控实得 ${a.action}`);
  assert.strictEqual(b.action, 'stop', `验证实得 ${b.action}`);
  assert.strictEqual(a.cooldownMs, 24 * 3600_000);
  assert.strictEqual(b.cooldownMs, 30 * 60_000);
});

check('登录失效 / 限流 / 额度不足 → next（换下一个号）', () => {
  for (const r of [
    { status: 'error', reason: '登录失效 need-login' },
    { status: 'error', reason: '账号级限流 429' },
    { status: 'error', reason: '额度不足' },
  ]) {
    const d = R(r);
    assert.strictEqual(d.action, 'next', `${r.reason} 实得 ${d.action}`);
  }
  assert.strictEqual(R({ status: 'error', reason: '登录失效' }).cooldownMs, 12 * 3600_000);
  assert.strictEqual(R({ status: 'error', reason: '额度不足' }).cooldownMs, 3 * 60_000);
});

check('网络错 / 未找到按钮 → retry（只重试当前号，不换号）', () => {
  for (const r of [
    { status: 'error', reason: 'CDP 操作失败 ECONNRESET' },
    { status: 'inactive', reason: '未找到签到按钮' },
  ]) {
    const d = R(r);
    assert.strictEqual(d.action, 'retry', `${r.reason} 实得 ${d.action}`);
    assert.strictEqual(d.cooldownMs, 60_000);
  }
});

check('成功 / 已签 → next（继续下一个号，不冷却）', () => {
  for (const status of ['success', 'already']) {
    const d = R({ status, reason: 'ok' });
    assert.strictEqual(d.action, 'next');
    assert.strictEqual(d.cooldownMs, 0);
  }
});

// ── ③ 原子写 + ④ 进程锁：切脚本真函数段 ───────────────────────────
console.log('\n── 原子写与进程锁（切脚本真函数段）──');

const SEG_IO = slice(
  (l) => l.startsWith('function atomicWrite('),
  (l) => l.startsWith('// 调用 Python 导出 Cookie')
);
const SEG_RESULT = slice(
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
    renameSync(a, b) {
      calls.push(['rename', a, b]);
      if (store.has('__renameFail__')) { const e = new Error('EPERM'); e.code = 'EPERM'; throw e; }
      store.set(String(b), store.get(String(a))); store.delete(String(a));
    },
    openSync(p, flag) {
      calls.push(['open', p, flag]);
      if (flag === 'wx' && store.has(String(p))) { const e = new Error('EEXIST'); e.code = 'EEXIST'; throw e; }
      store.set(String(p), ''); return 42;
    },
    closeSync() {},
    readFileSync(p) { const v = store.get(String(p)); if (v == null) throw new Error('ENOENT'); return v; },
    unlinkSync(p) { calls.push(['unlink', p]); store.delete(String(p)); },
    statSync(p) { return { mtimeMs: store.get('__mtime__' + p) ?? Date.now() }; },
  };
}

const IO = new Function('fs', 'path', 'ROOT', 'GUARD_FILE', 'RESULT_FILE', 'log', 'bjDate',
  `${SEG_IO}\n${SEG_RESULT}\nreturn { saveGuard, acquireLock, releaseLock, writeCheckinResult, buildCheckinResultFile };`
);
const G = '/s/state/doubao-checkin-guard.json';
const L = '/s/state/doubao-checkin.lock';
const RF = '/s/state/doubao-checkin.json';
const mkIO = (f) => IO(f, path, '/s', G, RF, () => {},
  (at = Date.now()) => new Date(at + 8 * 3600_000).toISOString().slice(0, 10));

check('saveGuard 走临时文件 + rename（不是直接覆盖）', () => {
  const f = fakeFs();
  mkIO(f).saveGuard({ a: 1 });
  assert.ok(f.calls.some((c) => c[0] === 'rename'), '没有 rename，属于非原子写');
  const w = f.calls.find((c) => c[0] === 'write');
  assert.ok(String(w[1]).includes('.tmp'), `临时文件名不对：${w[1]}`);
  assert.deepStrictEqual(JSON.parse(f.store.get(G)), { a: 1 });
});

check('rename 失败时旧 guard 不被破坏（幂等/熔断状态不丢）', () => {
  const f = fakeFs({ [G]: JSON.stringify({ keep: 'OLD' }), __renameFail__: 1 });
  try { mkIO(f).saveGuard({ a: 1 }); } catch {}
  assert.deepStrictEqual(JSON.parse(f.store.get(G)), { keep: 'OLD' }, '旧文件被破坏');
});

check('进程锁：首次拿到，第二进程拿不到（不重复点击）', () => {
  const f = fakeFs();
  const io = mkIO(f);
  assert.strictEqual(io.acquireLock(1000), true);
  assert.strictEqual(io.acquireLock(1000), false, '并发进程拿到了锁');
  io.releaseLock();
  assert.strictEqual(io.acquireLock(1000), true, '释放后仍拿不到锁');
});

check('陈旧锁（超过 30min）可被抢占，进程崩溃不留死锁', () => {
  const f = fakeFs({ [L]: JSON.stringify({ pid: 999, at: 1000 }) });
  f.store.set('__mtime__' + L, 1000);
  const io = mkIO(f);
  assert.strictEqual(io.acquireLock(1000 + 31 * 60_000), true, '陈旧锁没被抢占');
});

check('结果文件同样原子写，且零凭证', () => {
  const f = fakeFs();
  const io = mkIO(f);
  io.writeCheckinResult([{ profile: 'p1', status: 'success', sessionid: 'SECRET' }], { accounts: [] }, 1000);
  assert.ok(f.calls.some((c) => c[0] === 'rename'), '结果文件非原子写');
  assert.ok(!JSON.stringify([...f.store.values()]).includes('SECRET'), '结果文件泄露凭证');
});

console.log('\n── 调用点（防接线被删还绿）──');
check('主流程接入锁与轮换决策', () => {
  assert.ok(SRC.includes('acquireLock('), '主流程没拿进程锁');
  assert.ok(SRC.includes('decideRotation('), '主循环没用轮换决策');
  assert.ok(SRC.includes('releaseLock('), '没释放进程锁');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;
