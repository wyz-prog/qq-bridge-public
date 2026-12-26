// staleUnread 参与「排队超时让位」的判据测试（2026-12-26）
// 为什么单独一条：群里 16 条未读一直只打「只记一笔（staleUnread）」不回，根因就是
// oldestPendingWakeAtV2 把 staleUnread 当 timer 类跳过 → 排水定时器永不武装。
// 这条测试锁住「staleUnread 必须给出 oldest、其它 timer 类仍不给」这个分界。
import { createOldestPendingWakeAtV2 } from '../src/bridge-oldest-pending-wake-at-v2.js';
import { TIMER_WAKE_REASONS } from '../src/bridge-state.js';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
}

const isTimerWakeReason = (reason) => TIMER_WAKE_REASONS.has(String(reason ?? '').split(':')[0]);
const oldest = createOldestPendingWakeAtV2({ isTimerWakeReason });

// 前置：确认前提没变——staleUnread 确实仍在 timer 集合里，且 timeout 也在
check('前置：staleUnread 仍在 TIMER_WAKE_REASONS 里', isTimerWakeReason('staleUnread'));
check('前置：timeout 仍在 TIMER_WAKE_REASONS 里', isTimerWakeReason('timeout'));

const T1 = 1_700_000_000_000;

// 1. 只有 staleUnread → 必须给出 oldest（本笔修的就是这条）
check(
  '只有 staleUnread 时给出 oldest',
  oldest({ pendingWakeReasons: [{ reason: 'staleUnread', seq: 1, at: T1, firstAt: T1 }] }) === T1,
  `got ${oldest({ pendingWakeReasons: [{ reason: 'staleUnread', seq: 1, at: T1, firstAt: T1 }] })}`,
);

// 2. 只有 timeout（纯定时器）→ 仍按老行为跳过，不许因为本笔把定时器也算进排队
check(
  '只有 timeout 时仍返回 0',
  oldest({ pendingWakeReasons: [{ reason: 'timeout', seq: 2, at: T1, firstAt: T1 }] }) === 0,
);

// 3. 两者并存 → 取 staleUnread 的时间，不是 0
check(
  'staleUnread + timeout 并存时取 staleUnread 的时间',
  oldest({
    pendingWakeReasons: [
      { reason: 'timeout', seq: 2, at: T1 + 5000, firstAt: T1 + 5000 },
      { reason: 'staleUnread', seq: 3, at: T1, firstAt: T1 },
    ],
  }) === T1,
);

// 4. 合并条：reason 只留优先级最高的那个，staleUnread 藏在 reasons[] 里，也必须认。
//    这里 reason 故意用 timer 类的 'timeout'——若换成非 timer 的 'private'，isTimerWakeReason
//    本来就不会跳过，用例就绕过了本次修的例外分支，等于没测到。
check(
  '合并条 reason 是 timer 类但 reasons[] 含 staleUnread 时认',
  oldest({
    pendingWakeReasons: [
      { merged: true, reason: 'timeout', reasons: ['timeout', 'staleUnread'], seq: 9, at: T1, firstAt: T1 },
    ],
  }) === T1,
);

// 5. 合并条里没有 staleUnread、全是 timer 类 → 0
check(
  '合并条全是 timer 类时返回 0',
  oldest({ pendingWakeReasons: [{ merged: true, reason: 'timeout', reasons: ['timeout'], seq: 4, at: T1, firstAt: T1 }] }) === 0,
);

// 6. 空队列 / 脏数据 → 0，不抛
check('空队列返回 0', oldest({ pendingWakeReasons: [] }) === 0);
check('没有 pendingWakeReasons 字段返回 0', oldest({}) === 0);
check('数组里混入 null 不抛且返回 0', oldest({ pendingWakeReasons: [null, undefined, 3, 'x'] }) === 0);

// 7. firstAt 优先于 at（用户持续发消息时 at 会被刷新，firstAt 不准刷新）
check(
  'firstAt 优先于 at',
  oldest({ pendingWakeReasons: [{ reason: 'staleUnread', seq: 5, at: T1 + 60_000, firstAt: T1 }] }) === T1,
);

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
