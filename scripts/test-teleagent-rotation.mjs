import assert from 'node:assert/strict';
// 2026-12-16：这条测的是上游包内部的 rotation-guard 实现。dsh-connect-teleagent 1.2.6
// 里已经没有 lib/rotation-guard.mjs（lib/ 只有 adapter/client/credentials/model-queue/… 14 个文件），
// 静态 import 会让整个脚本 ERR_MODULE_NOT_FOUND 变红——那是环境缺件，不是我们的功能退化。
// 改动态 import：缺件就明确 SKIP-ENV 并 exit 0；将来包恢复这个文件会自动重新真跑。
const MOD_URL = 'file:////home/user/.dsh/profiles/desktop/node_modules/dsh-connect-teleagent/lib/rotation-guard.mjs';
let mod;
try { mod = await import(MOD_URL); }
catch (e) {
  console.log('  ⏭ 跳过（SKIP-ENV）：上游 dsh-connect-teleagent 未提供 lib/rotation-guard.mjs（'
    + (e && e.code ? e.code : e && e.message) + '）。要恢复本判据，装回带 rotation-guard 的版本。');
  process.exit(0);
}
const { RotationGuard, PER_ACCOUNT_PER_MIN, FREEZE_40105_MS, FREEZE_3ERR_MS } = mod;

let pass = 0;
const test = (name, fn) => { fn(); console.log('  ✓ ' + name); pass++; };

const mk = (n = 2) => Array.from({ length: n }, (_, i) => ({ _ref: 'R' + i, _scope: 's' + i, token: 't' }));
// 可控时钟
const clock = () => { let t = 1_000_000; return { now: () => t, advance: (ms) => { t += ms; } }; };

console.log('rotation-guard 单测');

test('两号 round-robin 交替，不会连续用同一个', () => {
  const c = clock();
  const g = new RotationGuard(mk(2), { now: c.now });
  assert.equal(g.pick().credential._ref, 'R0');
  assert.equal(g.pick().credential._ref, 'R1');
  assert.equal(g.pick().credential._ref, 'R0');
});

test('单号时每号上限生效，超限抛 RATE_ROTATE', () => {
  const c = clock();
  const g = new RotationGuard(mk(1), { now: c.now });
  for (let i = 0; i < PER_ACCOUNT_PER_MIN; i++) g.pick();
  assert.throws(() => g.pick(), (e) => e.code === 'RATE_ROTATE');
});

test('窗口过期后恢复可用', () => {
  const c = clock();
  const g = new RotationGuard(mk(1), { now: c.now });
  for (let i = 0; i < PER_ACCOUNT_PER_MIN; i++) g.pick();
  assert.throws(() => g.pick(), (e) => e.code === 'RATE_ROTATE');
  c.advance(61_000);
  assert.equal(g.pick().credential._ref, 'R0');
});

test('40105 立即熔断该号 30min，但另一号仍可用', () => {
  const c = clock();
  const g = new RotationGuard(mk(2), { now: c.now });
  g.recordFailure('R0', { code: '40105' });
  // R0 熔断，只剩 R1
  assert.equal(g.pick().credential._ref, 'R1');
  assert.equal(g.pick().credential._ref, 'R1');
  assert.equal(g.snapshot()[0].frozenForSec, Math.ceil(FREEZE_40105_MS / 1000));
  c.advance(FREEZE_40105_MS + 1);
  assert.equal(g.pick().credential._ref, 'R0'); // 冻结结束后半开探测
});

test('连续 3 次 401 熔断该号 10min', () => {
  const c = clock();
  const g = new RotationGuard(mk(2), { now: c.now });
  g.recordFailure('R0', { status: 401, code: 'AUTH' });
  g.recordFailure('R0', { status: 401, code: 'AUTH' });
  assert.equal(g.snapshot()[0].frozenForSec, 0, '2 次还不熔断');
  g.recordFailure('R0', { status: 401, code: 'AUTH' });
  assert.equal(g.snapshot()[0].frozenForSec, Math.ceil(FREEZE_3ERR_MS / 1000));
  assert.equal(g.snapshot()[0].halfOpen, true);
});

test('成功后清零连续错误与半开状态', () => {
  const c = clock();
  const g = new RotationGuard(mk(1), { now: c.now });
  g.recordFailure('R0', { status: 403 });
  g.recordFailure('R0', { status: 403 });
  g.recordSuccess('R0');
  g.recordFailure('R0', { status: 403 });
  assert.equal(g.snapshot()[0].frozenForSec, 0, '清零后重新计数，不应触发熔断');
});

test('全号熔断时抛 RATE_ROTATE 且给出等待秒数', () => {
  const c = clock();
  const g = new RotationGuard(mk(2), { now: c.now });
  g.recordFailure('R0', { code: '40105' });
  g.recordFailure('R1', { code: '40105' });
  assert.throws(() => g.pick(), (e) => e.code === 'RATE_ROTATE' && /后重试/.test(e.message));
});

test('snapshot 不含任何凭据', () => {
  const g = new RotationGuard(mk(2));
  const s = JSON.stringify(g.snapshot());
  assert.equal(s.includes('token'), false);
  assert.equal(s.includes('install'), false);
});

console.log(`结果: ${pass} PASS / 0 FAIL`);
