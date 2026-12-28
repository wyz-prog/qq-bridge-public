/**
 * 群聊日预算的离线回归测试。
 *
 * 全部用构造数据 + 固定时间戳，不读真实账本、不联网、不改 state —— 这样才能断言到具体金额。
 * 重点是四个容易写错的地方：
 *   1. 把 `base`（累计快照）也累加 → 花费虚高（实测会高 8 倍）
 *   2. 把私聊算进群聊预算 → 操作者自己聊天被限
 *   3. 跨自然日不切分 → 昨天的花费拖到今天
 *   4. 峰谷不分时 → 工作日白天少算一半
 */

import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  computeGroupSpend,
  budgetState,
  budgetTier,
  beijingDayStartMs,
  beijingDayKey,
  createGroupBudgetReader,
  describeGroupBudget,
  BUDGET_TIERS,
  WAKE_THROTTLE,
  wakeThrottle
} from '../src/group-budget.js';
import { createGroupBudgetSendError } from '../src/bridge-group-budget-send-error.js';

let pass = 0;
let fail = 0;
function check(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass += 1; }
  catch (error) { console.log(`  ❌ ${name}\n     ${error?.message ?? error}`); fail += 1; }
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-'));
function writeLedger(rows) {
  const file = path.join(tmpDir, `ledger-${Math.random().toString(36).slice(2)}.jsonl`);
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  return file;
}

/** 北京时间某天某点为 UTC 毫秒。 */
function bj(y, mo, d, h = 0, mi = 0) {
  return Date.UTC(y, mo - 1, d, h - 8, mi, 0);
}

// ── 1. 自然日边界 ──────────────────────────────────────────────────────────
console.log('\n【自然日切分】');
check('北京时间 2026-10-25 00:00 的日界', () => {
  assert.strictEqual(beijingDayStartMs(bj(2026, 10, 25, 12)), bj(2026, 10, 25, 0));
});
check('23:59 属于当天、次日 00:01 属于次日', () => {
  assert.strictEqual(beijingDayKey(bj(2026, 10, 25, 23, 59)), '2026-10-25');
  assert.strictEqual(beijingDayKey(bj(2026, 10, 26, 0, 1)), '2026-10-26');
});
check('UTC 16:00 是北京时间次日 00:00', () => {
  const utc16 = Date.UTC(2026, 9, 25, 16, 0, 0);
  assert.strictEqual(beijingDayKey(utc16), '2026-10-26');
  assert.strictEqual(beijingDayStartMs(utc16), utc16);
});

// ── 2. 只算 turn、只算群聊 ────────────────────────────────────────────────
console.log('\n【统计口径】');
check('base（累计快照）不计入，只算 turn', () => {
  const now = bj(2026, 10, 25, 20);
  const file = writeLedger([
    { k: 'base', t: bj(2026, 10, 25, 9), key: 'group:111', sid: 's1', b: { cacheMiss: 5000000, output: 999999 } },
    { k: 'turn', t: bj(2026, 10, 25, 10), key: 'group:111', sid: 's1', turn: 1, b: { cacheMiss: 1000000 } }
  ]);
  const r = computeGroupSpend({ file, now });
  assert.strictEqual(r.turns, 1, 'turn 计数应为 1');
  assert.strictEqual(r.spentYuan, 1, '1M cacheMiss = ¥1（base 不能算进去）');
});

check('私聊不计入群聊预算', () => {
  const now = bj(2026, 10, 25, 20);
  const file = writeLedger([
    { k: 'turn', t: bj(2026, 10, 25, 10), key: 'private:<qq-id>', b: { cacheMiss: 3000000 } },
    { k: 'turn', t: bj(2026, 10, 25, 11), key: 'group:111', b: { cacheMiss: 1000000 } }
  ]);
  const r = computeGroupSpend({ file, now });
  assert.strictEqual(r.turns, 1);
  assert.strictEqual(r.spentYuan, 1);
});

check('昨天的记录不计入今天', () => {
  const now = bj(2026, 10, 25, 20);
  const file = writeLedger([
    { k: 'turn', t: bj(2026, 10, 24, 23, 59), key: 'group:111', b: { cacheMiss: 9000000 } },
    { k: 'turn', t: bj(2026, 10, 25, 0, 1), key: 'group:111', b: { cacheMiss: 1000000 } }
  ]);
  const r = computeGroupSpend({ file, now });
  assert.strictEqual(r.turns, 1, '只应算今天那一条');
  assert.strictEqual(r.spentYuan, 1);
});

check('多个群合并统计', () => {
  const now = bj(2026, 10, 25, 20);
  const file = writeLedger([
    { k: 'turn', t: bj(2026, 10, 25, 10), key: 'group:111', b: { cacheMiss: 500000 } },
    { k: 'turn', t: bj(2026, 10, 25, 11), key: 'group:222', b: { cacheMiss: 500000 } }
  ]);
  const r = computeGroupSpend({ file, now });
  assert.strictEqual(r.turns, 2);
  assert.strictEqual(r.spentYuan, 1);
});

check('输出 token 按 4 元/M 计价', () => {
  const now = bj(2026, 10, 25, 20);
  const file = writeLedger([
    { k: 'turn', t: bj(2026, 10, 25, 10), key: 'group:111', b: { output: 250000 } }
  ]);
  assert.strictEqual(computeGroupSpend({ file, now }).spentYuan, 1);
});

// ── 3. 峰谷分时 ───────────────────────────────────────────────────────────
console.log('\n【峰谷分时】');
check('工作日 10:00 是高峰，单价 2 倍', () => {
  const now = bj(2026, 10, 28, 20); // 周三晚
  const file = writeLedger([
    { k: 'turn', t: bj(2026, 10, 28, 10), key: 'group:111', b: { cacheMiss: 1000000 } }
  ]);
  const r = computeGroupSpend({ file, now });
  assert.strictEqual(r.spentYuan, 2, '高峰 1M cacheMiss 应为 ¥2');
});

check('工作日同一账单里的非高峰时段按原价', () => {
  const now = bj(2026, 10, 28, 23);
  const file = writeLedger([
    { k: 'turn', t: bj(2026, 10, 28, 20), key: 'group:111', b: { cacheMiss: 1000000 } }
  ]);
  assert.strictEqual(computeGroupSpend({ file, now }).spentYuan, 1, '20:00 已过高峰窗口');
});

check('周末全天原价', () => {
  const now = bj(2026, 10, 25, 23); // 周日
  const file = writeLedger([
    { k: 'turn', t: bj(2026, 10, 25, 10), key: 'group:111', b: { cacheMiss: 1000000 } }
  ]);
  assert.strictEqual(computeGroupSpend({ file, now }).spentYuan, 1);
});

// ── 4. 五档阈值 ───────────────────────────────────────────────────────────
console.log('\n【档位阈值】');
check('阈值表从高到低递减', () => {
  const ats = BUDGET_TIERS.map((t) => t.at);
  assert.deepStrictEqual(ats, [...ats].sort((a, b) => b - a), '必须降序，否则会被低阈值先命中');
});
for (const [ratio, want] of [
  [0, 'normal'], [0.69, 'normal'], [0.7, 'watch'], [0.84, 'watch'],
  [0.85, 'save'], [0.94, 'save'], [0.95, 'critical'], [0.99, 'critical'],
  [1, 'stop'], [1.5, 'stop']
]) {
  check(`消耗 ${(ratio * 100).toFixed(0)}% → ${want}`, () => {
    assert.strictEqual(budgetTier(ratio), want);
  });
}
check('3 元预算下 ¥1.50 = 50% = normal（不再过早禁言）', () => {
  const s = budgetState({ spentYuan: 1.5, dailyYuan: 3 });
  assert.strictEqual(s.tier, 'normal');
  assert.strictEqual(s.percent, 50);
  assert.strictEqual(s.remainingYuan, 1.5);
});
check('超支后剩余不为负', () => {
  const s = budgetState({ spentYuan: 5, dailyYuan: 3 });
  assert.strictEqual(s.remainingYuan, 0);
  assert.strictEqual(s.tier, 'stop');
});
check('dailyYuan 传 0 时回落到 3 元（避免除零）', () => {
  const s = budgetState({ spentYuan: 1, dailyYuan: 0 });
  assert.strictEqual(s.dailyYuan, 3);
});
check('非法 ratio 不误判为 stop', () => {
  assert.strictEqual(budgetTier(NaN), 'normal');
  assert.strictEqual(budgetTier(undefined), 'normal');
});

// ── 5. 降级与容错 ─────────────────────────────────────────────────────────
console.log('\n【容错】');
check('账本文件不存在时返回 0 而不是抛错', () => {
  const r = computeGroupSpend({ file: path.join(tmpDir, 'nope.jsonl'), now: Date.now() });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.spentYuan, 0);
});
check('坏行不影响整体统计', () => {
  const now = bj(2026, 10, 25, 20);
  const file = path.join(tmpDir, 'broken.jsonl');
  fs.writeFileSync(file, `{"k":"turn","t":${bj(2026, 10, 25, 10)},"key":"group:111","b":{"cacheMiss":1000000}}\nnot-json\n{"k":"turn","t":${bj(2026, 10, 25, 11)},"key":"group:111","b":{"cacheMiss":1000000}}\n`, 'utf8');
  assert.strictEqual(computeGroupSpend({ file, now }).turns, 2);
});

// ── 6. 缓存 ───────────────────────────────────────────────────────────────
console.log('\n【缓存】');
check('30 秒内第二次读命中缓存', () => {
  const now = bj(2026, 10, 25, 20);
  const file = writeLedger([
    { k: 'turn', t: bj(2026, 10, 25, 10), key: 'group:111', b: { cacheMiss: 1000000 } }
  ]);
  let clock = now;
  const read = createGroupBudgetReader({ file, now: () => clock, cacheMs: 30000 });
  const first = read({ dailyYuan: 3 });
  assert.strictEqual(first.cached, false);
  clock = now + 10000;
  assert.strictEqual(read({ dailyYuan: 3 }).cached, true, '10 秒内应命中缓存');
  clock = now + 31000;
  assert.strictEqual(read({ dailyYuan: 3 }).cached, false, '超过 TTL 应重算');
});
check('换模型不吃旧缓存（flash→pro 单价差 4.5 倍）', () => {
  const now = bj(2026, 10, 25, 20);
  const file = writeLedger([
    { k: 'turn', t: bj(2026, 10, 25, 10), key: 'group:111', b: { cacheMiss: 1000000 } }
  ]);
  const read = createGroupBudgetReader({ file, now: () => now, cacheMs: 30000, model: 'deepseek-flash' });
  const flash = read({ dailyYuan: 3 });
  const pro = read({ dailyYuan: 3, model: 'deepseek-v4-pro' });
  assert.strictEqual(flash.cached, false);
  assert.strictEqual(pro.cached, false, '模型变了必须重算');
  assert.ok(pro.spentYuan > flash.spentYuan, `pro 应更贵（${pro.spentYuan} vs ${flash.spentYuan}）`);
});

// ── 7. 提示词文案 ─────────────────────────────────────────────────────────
console.log('\n【提示词文案】');
check('包含金额、比例、档位、且给的是可执行动作', () => {
  const text = describeGroupBudget(budgetState({ spentYuan: 2.58, dailyYuan: 3 }));
  assert.ok(text.includes('¥2.58'), '应含已花金额');
  assert.ok(text.includes('¥3.00'), '应含预算');
  assert.ok(text.includes('86%'), '应含比例');
  assert.ok(text.includes('save'), '应含档位名');
  assert.ok(text.includes('只回'), '应给出具体行为');
});
check('stop 档明确告知发送会被拒', () => {
  const text = describeGroupBudget(budgetState({ spentYuan: 3, dailyYuan: 3 }));
  assert.ok(text.includes('会被拒绝'), '要告诉模型别重试');
});
check('各档位都有文案，没有遗漏档位', () => {
  for (const { tier, at } of BUDGET_TIERS) {
    // 阈值 +0.001 取样：直接用 at 会踩浮点边界（3×0.95/3 = 0.9499999… 落到下一档）。
    const text = describeGroupBudget(budgetState({ spentYuan: 3 * Math.min(1, at + (at < 1 ? 0.001 : 0)), dailyYuan: 3 }));
    assert.ok(text.includes(tier), `档位 ${tier} 缺文案`);
  }
});

// ── 7b. 发送额度闸拒绝文案：隔离本条被拦与上一条已发 ──────────────────────
console.log('\n【发送额度闸文案】');
const makeBudgetErr = (budgetOf) => createGroupBudgetSendError({
  begLicenseActive: () => false,
  log: () => {},
  groupBudgetOf: budgetOf,
  saveSocialV2State: () => {},
  socialV2: { conversations: new Map() }
});
check('日额度耗尽：被拦的是本条，且明确上一条不算失败、别重说', () => {
  const err = makeBudgetErr(() => ({ tier: 'stop', stopReason: 'daily', spentYuan: 3, dailyYuan: 3, balanceYuan: 0.2, balanceThresholdYuan: 0.5 }))('group:111');
  assert.ok(err.includes('被按住的是紧接着要发的这一条'), '要说清被拦的是本条');
  assert.ok(err.includes('刚才已经发出去的那句不算失败'), '要隔离上一条已发');
  assert.ok(err.includes('别把它再重说一遍'), '要明确别重说');
  assert.ok(!err.includes('这条发不出去'), '旧笼统措辞不得回潮');
});
check('余额不足：无发不出去措辞，不误导上一条', () => {
  const err = makeBudgetErr(() => ({ tier: 'stop', stopReason: 'balance', spentYuan: 3, dailyYuan: 3, balanceYuan: 0.2, balanceThresholdYuan: 0.5 }))('group:111');
  assert.ok(!err.includes('没发出去') && !err.includes('发不出去'), '余额条不该用发送失败措辞');
});

// ── 8. 唤醒频率打折（按剩余额度决定说话频率的硬实现）─────────────────────
console.log('\n【唤醒频率打折】');
check('normal 档一个都不打折', () => {
  const t = wakeThrottle('normal');
  assert.strictEqual(t.probabilityFactor, 1);
  assert.strictEqual(t.anyMessageFactor, 1);
  assert.strictEqual(t.proactiveFactor, 1);
});
check('系数随档位单调不增（花得越多叫得越少）', () => {
  const order = ['normal', 'watch', 'save', 'critical', 'stop'];
  for (const k of ['probabilityFactor', 'anyMessageFactor', 'proactiveFactor']) {
    for (let i = 1; i < order.length; i += 1) {
      const prev = WAKE_THROTTLE[order[i - 1]][k];
      const cur = WAKE_THROTTLE[order[i]][k];
      assert.ok(cur <= prev, `${k} 在 ${order[i]} 档(${cur}) 不该大于 ${order[i - 1]} 档(${prev})`);
    }
  }
});
check('stop 档三个系数全为 0（彻底不再被叫醒）', () => {
  const t = wakeThrottle('stop');
  assert.strictEqual(t.probabilityFactor, 0);
  assert.strictEqual(t.anyMessageFactor, 0);
  assert.strictEqual(t.proactiveFactor, 0);
});
check('表里只有三个「偶发」系数，不含 @/点名/提问（硬触发不允许被打折）', () => {
  for (const [tier, row] of Object.entries(WAKE_THROTTLE)) {
    assert.deepStrictEqual(Object.keys(row).sort(), ['anyMessageFactor', 'proactiveFactor', 'probabilityFactor'], `${tier} 档多了不该有的系数`);
  }
});
check('未知档位回落到 normal（档位名拼错不该把群聊搞哑）', () => {
  assert.strictEqual(wakeThrottle('typo-tier').probabilityFactor, 1);
  assert.strictEqual(wakeThrottle(undefined).proactiveFactor, 1);
});
check('实际打折：2% 随机触发在 save 档降到 0.5%', () => {
  const eff = 0.02 * wakeThrottle('save').probabilityFactor;
  assert.ok(Math.abs(eff - 0.005) < 1e-9, `期望 0.005，实际 ${eff}`);
});
check('save 档把限流写进提示词，normal 不写（不白烧上下文）', () => {
  const save = describeGroupBudget(budgetState({ spentYuan: 1.5, dailyYuan: 2 }));
  assert.ok(save.includes('唤醒频率已按档位下调'), 'save 档应告知被限流');
  assert.ok(save.includes('被 @/点名/提问不受影响'), '要说清硬触发没被打折，否则它会以为自己被静音');
  const normal = describeGroupBudget(budgetState({ spentYuan: 0.1, dailyYuan: 2 }));
  assert.ok(!normal.includes('唤醒频率已按档位下调'), 'normal 档不该多这几十字');
});

fs.rmSync(tmpDir, { recursive: true, force: true });
console.log(`\n结果：${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
