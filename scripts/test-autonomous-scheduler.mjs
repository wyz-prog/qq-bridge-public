// 自主调度器判据：社区机制借鉴的四个防呆必须真生效。
//   TTL 跳数熔断(Agent Autoloop) / 原子领取+过期接管(LIVE WATCH) / 挂起零消耗(不空转) / 单实例不重入。
// 先红：模块不存在。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log(`  ok ${name}`); }
  catch (e) { fail++; console.log(`  not ok ${name}\n    ${String(e.message).slice(0, 200)}`); }
}

const mod = await import('../src/autonomous/autonomous-scheduler-lib.js').catch(() => null);

await test('S1① 模块导出核心 API', () => {
  assert.ok(mod, '模块存在');
  for (const k of ['resolveSchedulerConfig', 'decideTick', 'tryClaim', 'reclaimExpired']) {
    assert.equal(typeof mod[k], 'function', `导出 ${k}`);
  }
  assert.equal(typeof mod.SCHEDULER_DEFAULTS, 'object', '导出 SCHEDULER_DEFAULTS');
});

await test('S2① 默认配置：TTL 熔断 8 跳、领取 10min 过期、心跳 30min', () => {
  const d = mod.SCHEDULER_DEFAULTS;
  assert.equal(d.maxHops, 8);
  assert.equal(d.claimTtlMs, 10 * 60_000);
  assert.equal(d.heartbeatMs, 30 * 60_000);
});

await test('S3① TTL 跳数熔断：达到 maxHops 后只记录不派活', () => {
  const cfg = { ...mod.SCHEDULER_DEFAULTS, maxHops: 3 };
  const r = mod.decideTick({ hops: 3, cfg, enabled: true, at: 1000 });
  assert.equal(r.tick, false);
  assert.match(r.reason, /熔断|TTL|跳数/);
});

await test('S3② 跳数未到阈值正常派活', () => {
  const cfg = { ...mod.SCHEDULER_DEFAULTS, maxHops: 3 };
  const r = mod.decideTick({ hops: 2, cfg, enabled: true, at: 1000 });
  assert.equal(r.tick, true);
});

await test('S3③ 总闸关/在场态不派活', () => {
  const cfg = { ...mod.SCHEDULER_DEFAULTS };
  assert.equal(mod.decideTick({ hops: 0, cfg, enabled: false, at: 1000 }).tick, false);
  assert.equal(mod.decideTick({ hops: 0, cfg, presence: 'PRESENT', at: 1000 }).tick, false);
});

await test('S4① 原子领取：同一 task 第二个领取者被拒（409）', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'claim-'));
  const file = path.join(d, 'claims.json');
  const a = mod.tryClaim({ file, task: 'write_playground', owner: 'agent-A', at: 1000, ttlMs: 60000 });
  assert.equal(a.ok, true, '首次领取成功');
  const b = mod.tryClaim({ file, task: 'write_playground', owner: 'agent-B', at: 1001, ttlMs: 60000 });
  assert.equal(b.ok, false, '重复领取被拒');
  assert.match(b.reason, /409|占用|领取/);
});

await test('S4② 同 owner 重入视为幂等，不重复执行', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'claim-'));
  const file = path.join(d, 'claims.json');
  mod.tryClaim({ file, task: 't', owner: 'agent-A', at: 1000, ttlMs: 60000 });
  const b = mod.tryClaim({ file, task: 't', owner: 'agent-A', at: 1001, ttlMs: 60000 });
  assert.equal(b.ok, false);
  assert.match(b.reason, /幂等|已持有|重入/);
});

await test('S4③ 过期领取自动接管（进程猝死不卡死）', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'claim-'));
  const file = path.join(d, 'claims.json');
  mod.tryClaim({ file, task: 't', owner: 'dead-agent', at: 1000, ttlMs: 1000 });
  // 手动推进时间到 TTL 之后
  const b = mod.tryClaim({ file, task: 't', owner: 'live-agent', at: 1000 + 1001, ttlMs: 1000 });
  assert.equal(b.ok, true, '过期后新 owner 接管');
});

await test('S4④ reclaimExpired 清理过期领取', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'claim-'));
  const file = path.join(d, 'claims.json');
  mod.tryClaim({ file, task: 'a', owner: 'dead', at: 1000, ttlMs: 1000 });
  mod.tryClaim({ file, task: 'b', owner: 'live', at: 5000, ttlMs: 60000 });
  const r = mod.reclaimExpired({ file, at: 5000 });
  assert.equal(r.removed, 1, '只清过期的 a');
  assert.equal(r.kept, 1, '保留未过期的 b');
});

await test('S5① CLI 存在且默认 dry-run', () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts/autonomous-scheduler.mjs')), 'CLI 文件存在');
  const src = fs.readFileSync(path.join(ROOT, 'scripts/autonomous-scheduler.mjs'), 'utf8');
  assert.match(src, /--dry|dryRun/, '支持 dry-run');
});

await test('S5② 注意力第 1 处已接：A2 动作前写 focus、做完清掉', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'autonomous-scheduler.mjs'), 'utf8');
  assert.match(src, /beginFocus\(/, '开始做事要写 focus');
  assert.match(src, /endFocus\(/, '做完要清 focus');
  assert.ok(src.indexOf('beginFocus(') < src.indexOf('runner.runOnce('), 'focus 必须在执行前写');
  assert.ok(src.indexOf('runner.runOnce(') < src.indexOf('endFocus('), 'execution 之后才清');
});

console.log(`\n结果：${pass}/${pass + fail} PASS / ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
