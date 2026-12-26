/**
 * token-scope 回归测试（离线、零网络、零真实账本）。
 *
 * 覆盖的坑（每一条都是真会出问题的）：
 *   1. key 前缀分类：group:/private:/bili:/internal:/未归属
 *   2. base 行绝不能计入（累计快照，混入会高估约 8 倍）
 *   3. 跨自然日不串账（北京时间 0 点切分）
 *   4. total = qq + bili + other，且 qq = 群 + 私聊
 *   5. 未设上限的 scope 不判定超支（只卡总额的口径）
 *   6. 账本不存在时返回 empty 而不是抛错
 *
 * 运行：node scripts/test-token-scope.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  detailScopeOfKey,
  scopeOfKey,
  summarizeByScope,
  evaluateScopes,
  describeScopes,
  blockedByBudget
} from '../src/token/token-scope.js';
import { beijingDayStartMs } from '../src/group-budget.js';
import { priceUsage } from '../src/model-prices.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'token-scope-'));
const ledger = path.join(tmpDir, 'token-usage.jsonl');
let passed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${error?.message ?? error}`);
    process.exitCode = 1;
  }
}

const now = Date.now();
const dayStart = beijingDayStartMs(now);
const turns = [
  // 昨天：群聊（必须被排除；刻意放最前面，模拟正常递增账本）
  { k: 'turn', t: dayStart - 60000, key: 'group:1001', model: 'deepseek-flash', b: { cacheMiss: 50000, output: 5000 } },
  // 今天：群聊
  { k: 'turn', t: Math.max(dayStart + 1000, now - 4000), key: 'group:1001', model: 'deepseek-flash', b: { cacheMiss: 2000, output: 500 } },
  { k: 'turn', t: Math.max(dayStart + 2000, now - 3000), key: 'group:1001', model: 'deepseek-flash', b: { cacheMiss: 1000, output: 200 } },
  // 今天：私聊
  { k: 'turn', t: Math.max(dayStart + 3000, now - 2000), key: 'private:2002', model: 'deepseek-flash', b: { cacheMiss: 800, output: 300 } },
  // 今天：B站
  { k: 'turn', t: Math.max(dayStart + 4000, now - 1000), key: 'bili:watch-1', model: 'deepseek-flash', b: { cacheMiss: 1500, output: 400 } },
  // 今天：内部学习会话
  { k: 'turn', t: Math.max(dayStart + 5000, now - 500), key: 'internal:黑话学习', model: 'deepseek-flash', b: { cacheMiss: 300, output: 100 } },
  // 今天：累计快照行（必须被忽略）
  { k: 'base', t: Math.max(dayStart + 6000, now - 400), key: 'group:1001', model: 'deepseek-flash', b: { cacheMiss: 999999, output: 99999 } }
];
fs.writeFileSync(ledger, turns.map((r) => JSON.stringify(r)).join('\n') + '\n');

console.log('token-scope 回归测试');

// ── 1. key 分类 ────────────────────────────────────────────────────────────
check('group: → qq-group → qq', () => {
  assert.equal(detailScopeOfKey('group:1001'), 'qq-group');
  assert.equal(scopeOfKey('group:1001'), 'qq');
});
check('private: → qq-private → qq', () => {
  assert.equal(detailScopeOfKey('private:2002'), 'qq-private');
  assert.equal(scopeOfKey('private:2002'), 'qq');
});
check('bili: → bili', () => {
  assert.equal(detailScopeOfKey('bili:watch-1'), 'bili');
  assert.equal(scopeOfKey('bili:watch-1'), 'bili');
});
check('internal:/未知 → other', () => {
  assert.equal(detailScopeOfKey('internal:黑话学习'), 'other');
  assert.equal(detailScopeOfKey(''), 'other');
  assert.equal(detailScopeOfKey(undefined), 'other');
  assert.equal(scopeOfKey('随便什么'), 'other');
});

// ── 2. 汇总 ───────────────────────────────────────────────────────────────
const summary = summarizeByScope({ file: ledger, now });
check('汇总 ok 且非空', () => {
  assert.equal(summary.ok, true);
  assert.equal(summary.empty, undefined);
});
check('只统计 5 条 turn（base 行与昨日行都被排除）', () => {
  assert.equal(summary.turns, 5);
});
check('群聊 2 轮、私聊 1 轮、B站 1 轮、其他 1 轮', () => {
  assert.equal(summary.details['qq-group'].turns, 2);
  assert.equal(summary.details['qq-private'].turns, 1);
  assert.equal(summary.details.bili.turns, 1);
  assert.equal(summary.details.other.turns, 1);
});
check('qq = 群 + 私聊（轮次）', () => {
  assert.equal(summary.scopes.qq.turns, 3);
});
check('total = qq + bili + other（轮次）', () => {
  assert.equal(summary.scopes.total.turns, 5);
});
check('total 金额 = 三个 scope 之和（浮点容差）', () => {
  const sum = summary.scopes.qq.yuan + summary.scopes.bili.yuan + summary.scopes.other.yuan;
  assert.ok(Math.abs(sum - summary.totalYuan) < 1e-6, `${sum} vs ${summary.totalYuan}`);
});
check('金额未被 base 行污染（total 远小于快照量级）', () => {
  // base 行是 999999 cacheMiss + 99999 output，若被计入总额会到几十元
  assert.ok(summary.totalYuan < 1, `totalYuan=${summary.totalYuan} 疑似把 base 行算进来了`);
});
check('各 scope 金额为正', () => {
  assert.ok(summary.scopes.qq.yuan > 0);
  assert.ok(summary.scopes.bili.yuan > 0);
  assert.ok(summary.scopes.other.yuan > 0);
});
check('day 字段是北京时间日期键', () => {
  assert.match(summary.day, /^\d{4}-\d{2}-\d{2}$/);
});

// ── 3. 上限判定 ───────────────────────────────────────────────────────────
check('只卡总额时，未设上限的分项不判超支', () => {
  const ev = evaluateScopes({ summary, limits: { total: 100 } });
  assert.equal(ev.ok, true);
  assert.equal(ev.exceeded.length, 0);
  assert.equal(ev.rows.find((r) => r.scope === 'bili').ratio, null);
});
check('总额上限极小时判超支', () => {
  const ev = evaluateScopes({ summary, limits: { total: 0.0001 } });
  assert.equal(ev.exceeded.length, 1);
  assert.equal(ev.exceeded[0].scope, 'total');
});
check('单独卡 B站 上限时只命中 bili', () => {
  const ev = evaluateScopes({ summary, limits: { bili: 0.0001, total: 100 } });
  assert.deepEqual(ev.exceeded.map((r) => r.scope), ['bili']);
});
check('blockedByBudget 只按指定 scope 判定', () => {
  const ev = evaluateScopes({ summary, limits: { bili: 0.0001, total: 100 } });
  assert.equal(blockedByBudget(ev, { scope: 'total' }), null);
  const hit = blockedByBudget(ev, { scope: 'bili' });
  assert.equal(hit.scope, 'bili');
  assert.ok(hit.usedYuan > 0);
});
check('0 / 负数 / NaN 上限视为未设限', () => {
  const ev = evaluateScopes({ summary, limits: { qq: 0, bili: -1, other: Number.NaN } });
  assert.ok(ev.rows.every((r) => r.ratio === null));
  assert.equal(ev.exceeded.length, 0);
});
check('describeScopes 输出含各分项标签', () => {
  const text = describeScopes(evaluateScopes({ summary, limits: { total: 8 } }));
  assert.ok(text.includes('QQ'));
  assert.ok(text.includes('B站'));
  assert.ok(text.includes('总额'));
});

// ── 4. 边界 ───────────────────────────────────────────────────────────────
check('账本不存在 → empty，不抛错', () => {
  const r = summarizeByScope({ file: path.join(tmpDir, 'nope.jsonl'), now });
  assert.equal(r.ok, true);
  assert.equal(r.empty, true);
  assert.equal(r.totalYuan, 0);
  assert.equal(r.turns, 0);
});
check('空文件 → empty', () => {
  const f = path.join(tmpDir, 'empty.jsonl');
  fs.writeFileSync(f, '');
  const r = summarizeByScope({ file: f, now });
  assert.equal(r.ok, true);
  assert.equal(r.turns, 0);
});
check('全脏行不崩', () => {
  const f = path.join(tmpDir, 'dirty.jsonl');
  fs.writeFileSync(f, ['not json', '{"k":"turn"}', '{"k":"turn","t":"x"}', '[1,2,3]', ''].join('\n'));
  const r = summarizeByScope({ file: f, now });
  assert.equal(r.ok, true);
  assert.equal(r.turns, 0);
});
check('账本乱序（旧行夹在今日行之间）也不漏账', () => {
  const f = path.join(tmpDir, 'unordered.jsonl');
  const rows = [
    { k: 'turn', t: Math.max(dayStart + 1000, now - 3000), key: 'group:1', model: 'deepseek-flash', b: { cacheMiss: 900, output: 200 } },
    { k: 'turn', t: dayStart - 60000, key: 'group:1', model: 'deepseek-flash', b: { cacheMiss: 7777, output: 777 } },
    { k: 'turn', t: Math.max(dayStart + 2000, now - 1000), key: 'bili:x', model: 'deepseek-flash', b: { cacheMiss: 900, output: 200 } }
  ];
  fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n'));
  const r = summarizeByScope({ file: f, now });
  assert.equal(r.turns, 2, '旧行夹在中间时，它后面的今日行不能丢');
  assert.equal(r.scopes.bili.turns, 1);
});
check('summary.ok=false 时 evaluateScopes 不炸', () => {
  const ev = evaluateScopes({ summary: { ok: false }, limits: { total: 1 } });
  assert.equal(ev.ok, false);
  assert.equal(ev.exceeded.length, 0);
  assert.equal(describeScopes(ev), '用量统计不可用');
});

// ── 5. 智谱免费模型的计价（2026-10-28 修的真实事故）───────────────────────
//
// 事故背景：群聊切到 glm-4.5-flash（智谱免费）后，价目表没有这个条目，
// 兜底按 DeepSeek 价计费，于是 532 行免费调用被估成 ¥2.64，触发了 ¥3 的群聊日预算闸门。
// 这两条用例锁住"免费模型必须为 0"和"兜底逻辑不能被破坏"。
check('glm-4.5-flash 计价为 0 且不标 estimated', () => {
  const p = priceUsage({ cacheMiss: 100000, cacheHit: 50000, output: 50000 }, { model: 'glm-4.5-flash', at: now });
  assert.equal(p.cost.total, 0, `免费模型被计费了：${p.cost.total}`);
  assert.equal(p.rates.estimated, false, '免费模型不该走兜底估价');
});
check('glm-4v-flash / glm-4.7-flash 同样为 0', () => {
  for (const m of ['glm-4v-flash', 'glm-4.7-flash']) {
    const p = priceUsage({ cacheMiss: 200000, output: 100000 }, { model: m, at: now });
    assert.equal(p.cost.total, 0, `${m} 被计费了`);
    assert.equal(p.rates.estimated, false);
  }
});
check('未知模型仍走兜底并标 estimated（免费条目没破坏兜底）', () => {
  const p = priceUsage({ cacheMiss: 1000000, output: 0 }, { model: 'totally-unknown-model', at: now });
  assert.ok(p.cost.total > 0, '未知模型应当有兜底价');
  assert.equal(p.rates.estimated, true, '未知模型必须标 estimated，否则控制台不会提示');
});
check('deepseek-v4.1-flash 点号写法不再被标 estimated', () => {
  const p = priceUsage({ cacheMiss: 1000000 }, { model: 'deepseek-v4.1-flash', at: now });
  assert.equal(p.rates.estimated, false);
  assert.ok(p.cost.total > 0, '它是收费模型，金额不应为 0');
});
check('免费模型与收费模型混在账本里时 total 只算收费那部分', () => {
  const f = path.join(tmpDir, 'mixed.jsonl');
  fs.writeFileSync(f, [
    JSON.stringify({ k: 'turn', t: now - 2000, key: 'group:1', model: 'glm-4.5-flash', b: { cacheMiss: 50000, output: 20000 } }),
    JSON.stringify({ k: 'turn', t: now - 1000, key: 'group:1', model: 'deepseek-flash', b: { cacheMiss: 50000, output: 20000 } })
  ].join('\n'));
  const r = summarizeByScope({ file: f, now });
  assert.equal(r.turns, 2);
  const onlyPaid = summarizeByScope({
    file: (() => {
      const g = path.join(tmpDir, 'paid.jsonl');
      fs.writeFileSync(g, JSON.stringify({ k: 'turn', t: now - 1000, key: 'group:1', model: 'deepseek-flash', b: { cacheMiss: 50000, output: 20000 } }));
      return g;
    })(),
    now
  });
  assert.ok(Math.abs(r.totalYuan - onlyPaid.totalYuan) < 1e-9, '免费那一轮不该进总额');
  assert.equal(r.estimated, false);
});

// 清理
try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* 忽略 */ }

console.log(`\n${process.exitCode ? '存在失败用例' : `全部通过（${passed} 项）`}`);
