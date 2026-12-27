/**
 * 环境唤醒冷却离线测试（固定时间戳）。
 *
 * 覆盖：基础冷却、连续沉默放大、上限封顶、0 值关闭、直接触发不受影响。
 */
import { ambientCooldownMs, shouldSkipAmbientWake, isAmbientWakeReason } from '../src/wake/wake-cooldown.js';

const NOW = 1792960000000;
const SEC = 1000;

let pass = 0;
let fail = 0;
const out = [];
function check(name, actual, expected) {
  const ok = actual === expected;
  if (ok) pass++; else fail++;
  out.push(`${ok ? '✓' : '✗'} ${name}${ok ? '' : `（期望 ${expected}，实际 ${actual}）`}`);
}

// ── 1. 冷却时长计算 ──────────────────────────────────────
check('基础冷却（无沉默）', ambientCooldownMs({ baseMs: 180000, maxMs: 900000, silentStreak: 0 }), 180000);
check('沉默 1 次 → 2 倍', ambientCooldownMs({ baseMs: 180000, maxMs: 900000, silentStreak: 1 }), 360000);
check('沉默 2 次 → 3 倍', ambientCooldownMs({ baseMs: 180000, maxMs: 900000, silentStreak: 2 }), 540000);
check('沉默 3 次 → 4 倍', ambientCooldownMs({ baseMs: 180000, maxMs: 900000, silentStreak: 3 }), 720000);
check('沉默 10 次 → 封顶 4 倍（不超过 maxMs）', ambientCooldownMs({ baseMs: 180000, maxMs: 900000, silentStreak: 10 }), 720000);
check('封顶受 maxMs 限制', ambientCooldownMs({ baseMs: 400000, maxMs: 900000, silentStreak: 3 }), 900000);
check('baseMs=0 → 关闭冷却', ambientCooldownMs({ baseMs: 0, maxMs: 900000, silentStreak: 5 }), 0);
check('maxMs=0 → 不设上限', ambientCooldownMs({ baseMs: 180000, maxMs: 0, silentStreak: 3 }), 720000);
check('脏数据不炸', ambientCooldownMs({ baseMs: 'abc', maxMs: null, silentStreak: 'x' }), 0);

// ── 2. 是否压掉本次唤醒 ──────────────────────────────────
check('从未环境唤醒过 → 放行', shouldSkipAmbientWake({ now: NOW, lastAmbientWakeAt: 0, cooldownMs: 180000 }), false);
check('冷却内 → 压掉', shouldSkipAmbientWake({ now: NOW, lastAmbientWakeAt: NOW - 60 * SEC, cooldownMs: 180000 }), true);
check('刚好到期 → 放行', shouldSkipAmbientWake({ now: NOW, lastAmbientWakeAt: NOW - 180 * SEC, cooldownMs: 180000 }), false);
check('冷却为 0 → 永不压', shouldSkipAmbientWake({ now: NOW, lastAmbientWakeAt: NOW - 1 * SEC, cooldownMs: 0 }), false);

// ── 3. 触发分级：谁能被降频 ──────────────────────────────
check('keyword 属于环境提及', isAmbientWakeReason('keyword:大肥鱼'), true);
check('nameMention 属于环境提及', isAmbientWakeReason('nameMention'), true);
check('probability 属于环境提及', isAmbientWakeReason('probability'), true);
check('anyMessage 属于环境提及', isAmbientWakeReason('anyMessage'), true);
check('atMention 是直接找它 → 不降频', isAmbientWakeReason('atMention'), false);
check('question 是直接找它 → 不降频', isAmbientWakeReason('question'), false);
check('poke 是直接找它 → 不降频', isAmbientWakeReason('poke'), false);
check('speaker 指定成员 → 不降频', isAmbientWakeReason('speaker:张三'), false);
check('private → 不降频', isAmbientWakeReason('private'), false);
check('空原因 → 不降频', isAmbientWakeReason(''), false);

// ── 4. 组合场景：连续沉默把噪音唤醒从 3 分钟拉到 12 分钟 ──
const noisy = 180000;
const escalated = ambientCooldownMs({ baseMs: noisy, maxMs: 900000, silentStreak: 8 });
check('连续沉默后冷却 = 12 分钟', escalated, 720000);
check('放大后 5 分钟前的唤醒被压掉', shouldSkipAmbientWake({ now: NOW, lastAmbientWakeAt: NOW - 5 * 60000, cooldownMs: escalated }), true);

console.log(out.join('\n'));
console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
