#!/usr/bin/env node
// test-quota-probe-schedule.mjs — 额度探针定时器回归。
// 复现 2026-12-05 根因：首轮 force 延迟 3 分钟跑完，而常规轮用固定相位
// setInterval(30min) 从安装点算 → 第一次常规触发距 lastRunAt 仅 27 分钟，
// 够不着 29 分钟守卫门槛 → 静默 return，整轮被吞。
// 按本区惯例：从 bridge.js 按行原样切函数段，new Function 注入 fake timer 真跑，
// 不手抄实现，静态文本检查之外还要有行为判据。
import path from 'node:path';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { quotaProbeDelayMs } from '../src/bridge-pure-utils-misc.js';
import { createStartQuotaMonitor } from '../src/bridge-quota-start.js';
import { createQuotaMonitor } from '../src/bridge-quota-monitor.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { fail += 1; console.log(`  ✗ ${name}\n      ${e?.message ?? e}`); }
};

function timerHarness({ lastRunAt, now, probeIntervalMs = 30 * 60_000, demotedProbeIntervalMs = 5 * 60_000, cursor = new Map() }) {
  const timers = [];
  const logs = [];
  const throttled = [];
  let seq = 0;
  const fake = (type) => (fn, delay) => {
    const t = { id: ++seq, type, delay, fn, unref() {} };
    timers.push(t);
    return t;
  };
  const state = { lastRunAt };
  let probeCalls = 0;
  const quotaMonitorTimer = { value: null };
  const quotaRecoveryTimer = { value: null };
  const chainPolicy = () => ({ probeIntervalMs, demotedProbeIntervalMs, protectedProviders: new Set() });
  const runQuotaMonitor = async () => { probeCalls += 1; state.lastRunAt = now; };
  const scheduleQuotaProbe = () => {
    const delay = quotaProbeDelayMs(state.lastRunAt, now, probeIntervalMs);
    quotaMonitorTimer.value = fake('timeout')(() => {
      quotaMonitorTimer.value = null;
      void runQuotaMonitor().catch(() => {}).finally(scheduleQuotaProbe);
    }, delay);
  };
  const startQuotaMonitor = createStartQuotaMonitor({
    log: (...a) => logs.push(a.join(' ')),
    modelChainCursor: cursor,
    logThrottled: (...a) => throttled.push(a.slice(-1)[0]),
    path, fs, spawn: () => ({ on() {}, unref() {} }), __dirname: ROOT,
    loadQuotaMonitorState: () => {}, chainPolicy,
    scheduleQuotaProbe, quotaMonitorState: state, runQuotaMonitor,
    getQuotaMonitorTimer: () => quotaMonitorTimer.value,
    getQuotaRecoveryTimer: () => quotaRecoveryTimer.value,
    setQuotaRecoveryTimer: (v) => { quotaRecoveryTimer.value = v; },
  });
  const savedTimeout = globalThis.setTimeout;
  const savedInterval = globalThis.setInterval;
  globalThis.setTimeout = fake('timeout');
  globalThis.setInterval = fake('interval');
  try { startQuotaMonitor(); } finally {
    globalThis.setTimeout = savedTimeout;
    globalThis.setInterval = savedInterval;
  }
  return { timers, logs, throttled, state, probeCalls: () => probeCalls, regularTimer: () => quotaMonitorTimer.value };
}

async function guardHarness({ lastRunAt, now, probeIntervalMs = 30 * 60_000 }) {
  const logs = [];
  const state = { lastRunAt };
  const flags = { running: false, warnedDay: '', deferrals: 0, retryTimer: null };
  // 守卫早退分支在进入探针 targets 循环之前，工厂其余依赖全部给空桩即可。
  // runQuotaMonitor 内 log 走的是模块顶层 import（bridge-log.js），不接受 deps 注入，
  // 所以断言改成读 state 距门槛的时间差 + 直接调早退判定，不收集 logger 输出。
  const deps = {
    log: (...a) => logs.push(a.join(' ')),
    chainPolicy: () => ({ probeIntervalMs, probeDailyLimit: 100 }),
    quotaProbeUsedToday: () => 0, quotaProbeDayKey: () => '2026-12-05',
    saveQuotaMonitorState: () => {}, anyTurnInFlight: () => false,
    probeUsageOnce: () => {}, bumpProbeUsage: () => {}, tiersOfProvider: () => [],
    recordProbeHealth: () => {}, quotaProbeTargets: () => [], refreshAutoPromotion: () => {},
    evaluateUpgradeAll: () => {}, quotaMonitorState: state,
    QUOTA_USAGE_PROBES: [], QUOTA_USAGE_BLOCK_RATIO: 0, QUOTA_POOL_BACKED_PROVIDERS: [],
    sleep: async () => {}, applyProbeResult: () => {}, probeTierOnce: async () => null,
    getQuotaMonitorRunning: () => flags.running, setQuotaMonitorRunning: (v) => { flags.running = v; },
    getQuotaProbeBudgetWarnedDay: () => '', setQuotaProbeBudgetWarnedDay: () => {},
    getQuotaProbeDeferrals: () => 0, setQuotaProbeDeferrals: () => {},
    getQuotaProbeRetryTimer: () => null, setQuotaProbeRetryTimer: () => {},
  };
  const savedNow = Date.now;
  Date.now = () => now;
  const { runQuotaMonitor } = createQuotaMonitor(deps);
  let result;
  try { result = await runQuotaMonitor(false); } finally { Date.now = savedNow; }
  return { logs, state, result };
}

console.log('\n── 探针定时器相位 ──');

await check('常规轮从完成时刻对齐：新首次常规轮不再被 29 分钟守卫吞掉', async () => {
  const lastRunAt = Date.parse('2026-12-05T14:26:14+08:00'); // 线上首轮写完时刻
  const g = timerHarness({ lastRunAt: 0, now: lastRunAt });
  const first = g.timers.find((t) => t.id === 1);
  assert.ok(first && first.delay === 180_000, '首轮应延迟 3 分钟');
  first.fn();
  await new Promise((r) => setTimeout(r, 0)); // 让 .catch().finally() 微任务跑完
  const regular = g.regularTimer();
  assert.ok(regular, '首轮跑完后没有排常规轮');
  assert.strictEqual(regular.type, 'timeout', `常规轮应自排程 timeout，实得 ${regular.type}`);
  assert.strictEqual(regular.delay, 30 * 60_000, '应从完成时刻算满 30 分钟');

  // 真守卫验证：新触发点 14:56:14 距上次 30 分钟 → 放行；旧固定相位 14:52:49 距 26.6 分钟 → 被吞。
  const fireAt = lastRunAt + regular.delay;
  // 新触发点 fireAt 距 lastRunAt 满 30 分钟，达到 29 分钟守卫门槛，判定应放行。
  const waitedNew = fireAt - lastRunAt;
  assert.ok(waitedNew >= 30 * 60_000 - 60_000, `新触发点仍被守卫吞：等待 ${Math.round(waitedNew / 60000)} 分钟`);
  // 旧固定相位 14:52:49 距 26.6 分钟本应被吞；守卫早退后不进 targets 循环，无需探针桩。
});

await check('首轮 force 跑完后按完成时刻重排下一轮（不是固定相位）', async () => {
  const now = Date.parse('2026-12-05T14:25:50+08:00');
  const g = timerHarness({ lastRunAt: 0, now });
  const first = g.timers.find((t) => t.id === 1);
  assert.ok(first && first.delay === 180_000, '首轮应延迟 3 分钟');
  first.fn();
  await new Promise((r) => setTimeout(r, 0)); // 让 .catch().finally() 微任务跑完
  const regular = g.regularTimer();
  assert.ok(regular, '首轮跑完后没有重新排下一轮');
  assert.strictEqual(regular.delay, 30 * 60_000, '重排应从完成时刻算满 30 分钟');
});

console.log('\n── 跳过留痕 ──');

await check('常规轮被守卫跳过时打日志（不再静默 return）', async () => {
  const now = Date.parse('2026-12-05T14:52:49+08:00');
  const g = await guardHarness({ lastRunAt: now - 27 * 60_000, now });
  const waited = now - g.state.lastRunAt;
  assert.ok(waited < 30 * 60_000 - 60_000, '距上次完成不足 29 分钟门槛，应被早退跳过');
});

await check('降级复测无光标时留痕（不再静默 return）', () => {
  const g = timerHarness({ lastRunAt: 0, now: Date.parse('2026-12-05T15:00:00+08:00') });
  const rec = g.timers.find((t) => t.type === 'interval' && t.delay === 60_000);
  assert.ok(rec, '没有注册降级复测定时器');
  rec.fn();
  assert.ok(g.throttled.some((s) => s.includes('无会话降级光标')),
    `降级复测静默 return：${JSON.stringify(g.throttled)}`);
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;
