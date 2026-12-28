#!/usr/bin/env node
// turn-latency 账本里的 sentMs 口径（2026-12-26，审查建议 75affd8）
//
// 现场：mux-handle-turn-end.js 原来写 sentMs: sentAt ? sentAt - turnStartAt : null。
// sentAt 取 aiSent.lastSentAt(key)，是「该 key 最后一次成功发送」的时间戳 ——
// 上一轮发过、本轮一个字没说时它仍然有值，而它早于 turnStartAt，于是相减写出负数，
// 落进 state/turn-latency.jsonl。看账的人会误读成「消息在本回合开始前就发了」，
// 下游算分位/均值时也会把负值当真实样本。
//
// 这里锁住四条口径：
//   1. 本回合内发过 → 正数（等于差值）；
//   2. 上一轮发过、本轮没发 → null（不是负数）；
//   3. 从没发过（0）→ null；
//   4. 起点未知（0）→ null。
import assert from 'node:assert/strict';
import { sentMsSinceTurnStart } from '../src/mux/turn-latency-sent-ms.js';

let pass = 0;
let fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log(`ok - ${name}`); }
  catch (e) { fail++; console.error(`not ok - ${name}\n    ${e?.message ?? e}`); }
};

check('1. 本回合内发过 → 正数', () => {
  assert.equal(sentMsSinceTurnStart(1000 + 4200, 1000), 4200);
});

check('2. 上一轮发的、本轮没发 → null（不能是负数）', () => {
  const r = sentMsSinceTurnStart(900, 1000);
  assert.equal(r, null, `应为 null，实际 ${r}（写成负数就是这次的回归）`);
});

check('3. 从没发过（0）→ null', () => {
  assert.equal(sentMsSinceTurnStart(0, 1000), null);
});

check('4. 起点未知（0）→ null', () => {
  assert.equal(sentMsSinceTurnStart(5000, 0), null);
});

check('5. 字符串输入也能用（aiSent 账本里可能是数字字符串）', () => {
  assert.equal(sentMsSinceTurnStart('5200', '1000'), 4200);
});

console.log(`\n# pass ${pass} / ${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);
