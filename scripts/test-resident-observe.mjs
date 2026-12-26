// 驻留回合 / 沉睡前观察 测试
//
// 口径（2026-10-30 老大定）：观察唤醒机制改成「沉睡前观察」——
//   · 群里有人说话就一直待着接着回，**没有条数上限、没有时长上限**；
//   · 只有安静满观察窗口（preSleepWaitMs，默认 90 秒）才准收尾沉睡；
//   · 观察期间来新消息 → 安静时间归零 → 回来继续聊；
//   · hardMaxMs（默认 40 分钟）只作兜底，防孤儿回合。
//
// 这个测试直接**从 bridge.js 抽出真实函数**来跑，不是复写一份逻辑，
// 所以改了源码没改测试会立刻红。
//
// 2026-10-31 二改（老大：「软结束那套不要用了」）：收尾从「安静满沉睡前观察窗口」
// 改成硬性沉默秒数（idleMs）。[2] 段断言随之翻转——60 秒现在就该收尾。

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { computeResidentBudget } from '../src/social/social-wake-rules.js';
import { buildResidentLine } from '../src/social/social-resident-prompt.js';

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    fail++;
    console.log(`  ✗ ${name}\n      ${e.message}`);
  }
}

const ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const stage07 = fs.readFileSync(path.join(ROOT, 'src', 'bridge-stage-07.js'), 'utf8');
// 2026-12-13：computeResidentBudget 已从 bridge.js 搬进 social-wake-rules.js（第七刀），
// 供本测试直接 import 真实现；bridge.js 里只留薄封装。代码 grep 类断言改看新模块。
const rulesSrc = fs.readFileSync(path.join(ROOT, 'src', 'social/social-wake-rules.js'), 'utf8');

// 原先是把 bridge.js 里的函数抠出来 `new Function`，现在直接 import 生产实现，
// 保持「budgetOf()(st)」这一调用签名不变，断言一字不改。
const makeBudget = (cfg) => (st, key = '') => computeResidentBudget(st, key, cfg?.socialV2?.wake ?? {});

// buildResidentLine 现在在 social-resident-prompt.js，直接喂一个预算对象给它
const BASE_LINE_BUDGET = {
  enabled: true, maxSent: 30, maxIncoming: 300, maxMs: 1500000, hardMaxMs: 2400000, idleMs: 45000,
  incoming: 0, sent: 0, quotaHit: false, timeHit: false, hardHit: false, sentHit: false, canClose: false
};

const BASE_WAKE = {
  preSleepWaitMs: 90000,
  resident: { enabled: true, maxIncoming: 0, maxMs: 0, hardMaxMs: 2400000, idleMs: 45000 }
};
const budgetOf = (wake = BASE_WAKE) => makeBudget({ socialV2: { wake } });

// st 构造器：turn.at 决定「这轮已待多久」，lastIncomingAt 决定「安静了多久」
function stateOf({ elapsedMs = 0, quietMs = 0, incoming = 0 } = {}) {
  const now = Date.now();
  return {
    wakeTurn: { at: now - elapsedMs, incoming },
    lastIncomingAt: now - quietMs
  };
}

console.log('\n[1] 0 = 不限（别再被 `|| 默认值` 吞掉）');
check('maxIncoming: 0 → Infinity', () => {
  const b = budgetOf()(stateOf());
  assert.strictEqual(b.maxIncoming, Infinity);
  assert.ok(b.unlimited, '应标记为不限');
});
check('maxMs: 0 → Infinity', () => {
  const b = budgetOf()(stateOf());
  assert.strictEqual(b.maxMs, Infinity);
});
check('源码里不再有 `Number(r.maxIncoming) || 40` 这种把 0 吞掉的写法', () => {
  assert.ok(!/Number\(r\.maxIncoming\)\s*\|\|\s*40/.test(rulesSrc), '还有 `|| 40`');
  assert.ok(!/Number\(r\.maxMs\)\s*\|\|\s*300000/.test(rulesSrc), '还有 `|| 300000`');
});
check('配成有限值仍然生效（向后兼容）', () => {
  const b = budgetOf({ ...BASE_WAKE, resident: { ...BASE_WAKE.resident, maxIncoming: 40, maxMs: 300000 } })(stateOf({ incoming: 39 }));
  assert.strictEqual(b.maxIncoming, 40);
  assert.strictEqual(b.maxMs, 300000);
  assert.ok(!b.unlimited);
});

console.log('\n[2] 硬结束口径：沉默满 idleMs 就收尾（2026-10-31 二改，软观察已停用）');
// 口径变更：原先 canClose 挂的是 observeHit（安静满**沉睡前观察窗口** 90 秒），
// 那是软的——要她先 wait 等满一个窗口来确认没人说话，热群里永远凑不满 → 回合吊着 → 堆积。
// 现在沉默条件就是硬性的 idleMs（默认 45 秒），到点直接收。
check('安静 60 秒 → 可以收尾（沉默已满 idleMs 45 秒）', () => {
  const b = budgetOf()(stateOf({ quietMs: 60000 }));
  assert.ok(b.idleHit, 'idleHit 应为真');
  assert.strictEqual(b.canClose, true, '硬结束：沉默满 idleMs 就收尾，不用再等观察窗口');
});
check('安静 44 秒 → 连 idleMs 都没到，不能收尾', () => {
  const b = budgetOf()(stateOf({ quietMs: 44000 }));
  assert.ok(!b.idleHit, 'idleMs 是 45 秒，44 秒不该算没人说话');
  assert.strictEqual(b.canClose, false);
});
check('安静 89 秒 → 可以收尾（不再要求等满 90 秒观察窗口）', () => {
  assert.strictEqual(budgetOf()(stateOf({ quietMs: 89000 })).canClose, true);
});
check('安静 91 秒 → 可以收尾', () => {
  const b = budgetOf()(stateOf({ quietMs: 91000 }));
  assert.ok(b.observeHit, 'observeMs 字段仍保留（仅用于展示/兼容），但已退出收尾判定');
  assert.strictEqual(b.canClose, true);
});
check('源码里 canClose 不再拿 observeHit 当条件', () => {
  assert.ok(!/canClose:[^\n]*observeHit/.test(rulesSrc), 'canClose 里不应再有 observeHit');
  assert.ok(/canClose:[^\n]*idleHit/.test(rulesSrc), 'canClose 应挂 idleHit（硬性沉默秒数）');
});
check('观察窗口不短于 idleMs（配错了自动抬到 idleMs）', () => {
  const b = budgetOf({ ...BASE_WAKE, preSleepWaitMs: 10000 })(stateOf({ quietMs: 46000 }));
  assert.ok(b.observeMs >= b.idleMs, 'observeMs 应被抬到 idleMs 以上');
});

console.log('\n[3] 不上限：聊再久、收再多也不许被赶走');
check('已待 20 分钟 + 刚有人说话 → 不能收尾', () => {
  const b = budgetOf()(stateOf({ elapsedMs: 20 * 60 * 1000, quietMs: 3000, incoming: 200 }));
  assert.strictEqual(b.canClose, false, '没有时长/条数上限，只有安静才管用');
});
check('收满 200 条也不触发收尾', () => {
  const b = budgetOf()(stateOf({ quietMs: 5000, incoming: 200 }));
  assert.strictEqual(b.quotaHit, false, '不限时 quotaHit 必须为假');
  assert.strictEqual(b.canClose, false);
});
check('观察期内来了新消息（安静归零）→ 继续聊', () => {
  const before = budgetOf()(stateOf({ quietMs: 91000 }));
  const after = budgetOf()(stateOf({ quietMs: 1000 }));
  assert.strictEqual(before.canClose, true);
  assert.strictEqual(after.canClose, false, '新消息到了就该继续回');
});

console.log('\n[4] 兜底：hardMaxMs 防孤儿回合');
check('待满 41 分钟 → 兜底收尾', () => {
  const b = budgetOf()(stateOf({ elapsedMs: 41 * 60 * 1000, quietMs: 1000 }));
  assert.ok(b.hardHit, 'hardHit 应为真');
  assert.strictEqual(b.canClose, true);
});
check('hardMaxMs 配 0 → 兜底关闭', () => {
  const b = budgetOf({ ...BASE_WAKE, resident: { ...BASE_WAKE.resident, hardMaxMs: 0 } })(stateOf({ elapsedMs: 5 * 60 * 60 * 1000 }));
  assert.strictEqual(b.hardMaxMs, Infinity);
  assert.strictEqual(b.canClose, false);
});
check('关掉 resident 后一切放行（保持旧开关语义）', () => {
  const b = budgetOf({ ...BASE_WAKE, resident: { ...BASE_WAKE.resident, enabled: false } })(stateOf({ quietMs: 1000 }));
  assert.strictEqual(b.canClose, true);
});

console.log('\n[5] 回合硬上限必须跟着上调，否则长驻留会被硬拆');
check('turnHardLimitMs 可配且默认 60 分钟', () => {
  assert.ok(/turnHardLimitMs/.test(stage07), '源码里应有 turnHardLimitMs 配置项');
  assert.ok(/60 \* 60 \* 1000/.test(stage07), '默认值应是 60 分钟');
  assert.ok(!/const TURN_HARD_LIMIT_MS = 8 \* 60 \* 1000;/.test(stage07), '旧的硬编码 8 分钟应已移除');
});
check('默认兜底 hardMaxMs(40min) 小于 turnHardLimit(60min)', () => {
  const b = budgetOf()(stateOf());
  assert.ok(b.hardMaxMs < 60 * 60 * 1000, `兜底 ${b.hardMaxMs}ms 必须小于回合硬上限`);
});

console.log('\n[6] 提示词说人话（别让她按旧习惯提前下班）');
check('buildResidentLine 写的是硬阈值，不再提沉睡前观察', () => {
  const line = buildResidentLine(BASE_LINE_BUDGET, { closingTools: (s) => `CLOSE(${s ?? 'short'})` });
  assert.ok(/沉默满 45 秒/.test(line), '缺少硬性沉默秒数');
  assert.ok(!/沉睡前观察/.test(line), '软结束停用后不该再提「沉睡前观察」');
  assert.ok(!/observeMs/.test(line), '收尾条件不应再基于观察窗口');
  assert.ok(/不用再等谁确认/.test(line), '应明确告诉她不用再等确认');
});
check('提示里不会出现「收满 Infinity 条」这种鬼话', () => {
  const cap = buildResidentLine(BASE_LINE_BUDGET, { closingTools: () => 'X' });
  assert.ok(/本轮回满 30 条/.test(cap), '有限值才展示条数条件');
  const unlimited = buildResidentLine({ ...BASE_LINE_BUDGET, maxSent: Infinity }, { closingTools: () => 'X' });
  assert.ok(!/Infinity/.test(unlimited), '不限时不能把 Infinity 写给她看');
  assert.ok(!/本轮回满/.test(unlimited), '不限时不该出现「回满 N 条」');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
