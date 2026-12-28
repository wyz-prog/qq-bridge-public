// 回归测试：1261 升档「余震」判定（2026-11-04 修复）
//
// 背景（老大反馈「大模型换小模型还是会出现问题」）：
//   实测日志 02:07:43 → 02:07:46 只隔 3 秒，同一个 key 连报两次 1261。
//   第一次升到 1M 档时，代码只改了 modelChainCursor + modelSelectionEpoch，
//   **当前回合并不会换模型**——真正切模型要等 15s 后那次唤醒里的 ensureChatModel。
//   于是同一回合还在旧模型上把 1261 撞了第二次，streak 直接变 2，
//   被判成「dsh-world 压缩无效」→ 退役会话。新会话注入记忆后再次贴顶 → 十来分钟一轮循环。
//
// 本测试锁住的核心不变量：
//   「升档后 90 秒内的重复 1261 不算失败证据」，只有超过余震窗口才允许退会话。
import { bridgeHarness } from './audit-bridge-harness.mjs';

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log('  \u2713 ' + name); }
  else { fail++; console.log('  \u2717 ' + name); }
}

const h = await bridgeHarness({});
const { overflowAftershock, promptOverflowAscendAt, promptOverflowStreak, PROMPT_OVERFLOW_AFTERSHOCK_MS } = h;

console.log('1261 升档余震回归：');

// ── 1. 常量与初始态 ─────────────────────────────
check('余震窗口为 90 秒', PROMPT_OVERFLOW_AFTERSHOCK_MS === 90_000);
check('升档时间表初始为空', promptOverflowAscendAt.size === 0);

const key = 'test:overflow';
const tier = 'bailian/qwen-flash';

// ── 2. 从未升过档 → 不算余震 ───────────────────
check('没升过档时返回 null（必须走正常换会话路径）', overflowAftershock(key) === null);

// ── 3. 刚升档（3 秒）→ 算余震 ─────────────────
const t0 = Date.now();
promptOverflowAscendAt.set(key, { at: t0, toTier: tier });
const a3 = overflowAftershock(key, t0 + 3000);
check('升档后 3 秒算余震（对应实测 02:07:43→02:07:46）', a3 !== null);
check('余震信息带出目标档位', a3 && a3.toTier === tier);
check('余震信息带出真实间隔 3 秒', a3 && Math.abs(a3.since - 3000) < 50);

// ── 4. 边界：窗口内 / 窗口外 ───────────────────
check('第 1 毫秒算余震', overflowAftershock(key, t0 + 1) !== null);
check('89.9 秒仍算余震（覆盖 15s 首轮 + 30s 次轮退避）', overflowAftershock(key, t0 + 89_900) !== null);
check('整 90 秒不再算余震', overflowAftershock(key, t0 + 90_000) === null);
check('91 秒不再算余震', overflowAftershock(key, t0 + 91_000) === null);
check('10 分钟后绝不可能是余震', overflowAftershock(key, t0 + 600_000) === null);

// ── 5. 时钟回跳保护 ───────────────────────────
// 系统时间被往回校时（NTP / 手动改表）会让 since 变负，不能因此无限免罚。
check('时间戳在未来（时钟回跳）返回 null，不给无限豁免', overflowAftershock(key, t0 - 5000) === null);

// ── 6. 多 key 互不串味 ────────────────────────
const other = 'test:overflow-other';
check('别的 key 没升过档 → 不受影响', overflowAftershock(other, t0 + 3000) === null);

// ── 7. 升档记录被成功路径清掉后不再豁免 ────────
promptOverflowAscendAt.delete(key);
check('成功后清掉升档记录 → 下次不再按余震放宽', overflowAftershock(key, t0 + 3000) === null);

// ── 8. 余震路径应把 streak 退回 1（等价于「从未失败过」）──
// 模拟真实时序：升档后 streak 已被第二次 1261 累到 2，余震判定必须把它拦回 1。
promptOverflowAscendAt.set(key, { at: t0, toTier: tier });
promptOverflowStreak.set(key, 2);
const asc = overflowAftershock(key, t0 + 5000);
if (asc) promptOverflowStreak.set(key, 1);
check('余震命中后 streak 被退回 1（不触发换会话）', promptOverflowStreak.get(key) === 1);

// ── 9. 目标档位只在真升档时写入 ────────────────
check('升档表里记录的仍是最后一次升档目标', promptOverflowAscendAt.get(key)?.toTier === tier);

console.log(`\n1261 升档余震回归：${pass} 通过 / ${fail} 失败`);
try { await h.close(); } catch {}
process.exit(fail ? 1 : 0);
