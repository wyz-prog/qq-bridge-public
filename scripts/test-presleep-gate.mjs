/**
 * 沉睡前观察闸门离线测试（固定时间戳，不依赖真实时钟）。
 *
 * 重点覆盖 2026-10-26 的修正：观察之后「旁听新消息」不再拦截潜水，
 * 只有「观察之后又发言」才需要重新观察。
 */
import { isPreSleepWaitBlocked, preSleepBlockReason } from '../src/presleep-gate.js';

const NOW = 1792950000000;
const MIN = 60000;
const WIN = 180000;

let pass = 0;
let fail = 0;
const results = [];

function check(name, actual, expected) {
  const ok = actual === expected;
  if (ok) pass++; else fail++;
  results.push(`${ok ? '✓' : '✗'} ${name}${ok ? '' : `（期望 ${expected}，实际 ${actual}）`}`);
}

// ── 1. 总开关 / 显式结束条件 ────────────────────────────────
check('enabled=false 永不拦截', isPreSleepWaitBlocked({ enabled: false, now: NOW, lastIncomingAt: NOW - 1000 }), false);
check('显式结束条件放行', isPreSleepWaitBlocked({ hasExplicitEnd: true, now: NOW, lastIncomingAt: NOW - 1000 }), false);

// ── 2. 自然安静满窗口 ─────────────────────────────────────
check('安静满 180s 放行', isPreSleepWaitBlocked({ now: NOW, lastIncomingAt: NOW - WIN, waitMs: WIN }), false);
check('安静 179s 仍拦截', isPreSleepWaitBlocked({ now: NOW, lastIncomingAt: NOW - 179000, waitMs: WIN }), true);
check('无任何消息记录 + 无观察 → 拦截', isPreSleepWaitBlocked({ now: NOW, waitMs: WIN }), true);

// ── 3. satisfied 路径（完整等满且之后无新消息）──────────────
check('satisfied 且无新消息 → 放行', isPreSleepWaitBlocked({
  now: NOW, lastIncomingAt: NOW - 5 * MIN, preSleepWaitSatisfiedAt: NOW - 4 * MIN, waitMs: WIN
}), false);
check('satisfied 但之后来了新消息 → 拦截', isPreSleepWaitBlocked({
  now: NOW, lastIncomingAt: NOW - 1 * MIN, preSleepWaitSatisfiedAt: NOW - 4 * MIN, waitMs: WIN
}), true);

// ── 4. observed 路径：本次修正的核心 ──────────────────────
// 观察完成（2 分钟前），期间/之后群里一直有人聊（10 秒前还有新消息），AI 没插嘴 → 放行。
check('观察完成 + 之后有新消息 + 未发言 → 放行（修正点）', isPreSleepWaitBlocked({
  now: NOW,
  lastIncomingAt: NOW - 10000,
  preSleepWaitObservedAt: NOW - 2 * MIN,
  lastSentAt: NOW - 5 * MIN,
  waitMs: WIN
}), false);

// 观察完成后 AI 又说话了 → 必须重新观察。
check('观察后发过言 → 拦截', isPreSleepWaitBlocked({
  now: NOW,
  lastIncomingAt: NOW - 10000,
  preSleepWaitObservedAt: NOW - 2 * MIN,
  lastSentAt: NOW - 30 * 1000,
  waitMs: WIN
}), true);

// 发言发生在观察之前 → 不算「观察后参与」，放行。
check('发言早于观察 → 放行', isPreSleepWaitBlocked({
  now: NOW,
  lastIncomingAt: NOW - 10000,
  preSleepWaitObservedAt: NOW - 2 * MIN,
  lastSentAt: NOW - 3 * MIN,
  waitMs: WIN
}), false);

// 从未观察过、也没发言 → 不能直接睡（刚被叫醒就想溜）。
check('从未观察 → 拦截', isPreSleepWaitBlocked({
  now: NOW, lastIncomingAt: NOW - 10000, lastSentAt: 0, waitMs: WIN
}), true);

// ── 5. 边界与容错 ─────────────────────────────────────────
check('lastIncomingAt=0 且已观察 → 放行', isPreSleepWaitBlocked({
  now: NOW, lastIncomingAt: 0, preSleepWaitObservedAt: NOW - MIN, lastSentAt: 0, waitMs: WIN
}), false);
check('waitMs=0 视为无窗口 → 放行', isPreSleepWaitBlocked({ now: NOW, lastIncomingAt: NOW - 1, waitMs: 0 }), false);
check('脏数据（字符串）不炸且按拦截处理', isPreSleepWaitBlocked({
  now: NOW, lastIncomingAt: 'abc', preSleepWaitObservedAt: null, lastSentAt: undefined, waitMs: WIN
}), true);

// 观察有效期：半小时前的观察不该给现在的潜水背书。
check('观察已过期（40 分钟前）→ 拦截', isPreSleepWaitBlocked({
  now: NOW,
  lastIncomingAt: NOW - 10000,
  preSleepWaitObservedAt: NOW - 40 * MIN,
  lastSentAt: 0,
  waitMs: WIN
}), true);
check('观察在有效期内（20 分钟前）→ 放行', isPreSleepWaitBlocked({
  now: NOW,
  lastIncomingAt: NOW - 10000,
  preSleepWaitObservedAt: NOW - 20 * MIN,
  lastSentAt: 0,
  waitMs: WIN
}), false);
check('TTL=0 表示永不过期 → 放行', isPreSleepWaitBlocked({
  now: NOW,
  lastIncomingAt: NOW - 10000,
  preSleepWaitObservedAt: NOW - 10 * 60 * MIN,
  lastSentAt: 0,
  waitMs: WIN,
  observationTtlMs: 0
}), false);

// ── 6. 诊断原因 ───────────────────────────────────────────
check('原因：观察后发言', preSleepBlockReason({
  now: NOW, lastIncomingAt: NOW - 1000, preSleepWaitObservedAt: NOW - MIN, lastSentAt: NOW - 1000, waitMs: WIN
}), 'spoke_after_observation');
check('原因：从未观察', preSleepBlockReason({ now: NOW, lastIncomingAt: NOW - 1000, waitMs: WIN }), 'never_observed');
check('原因：已放行', preSleepBlockReason({
  now: NOW, lastIncomingAt: NOW - 1000, preSleepWaitObservedAt: NOW - MIN, lastSentAt: 0, waitMs: WIN
}), 'allowed');

console.log(results.join('\n'));
console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
