#!/usr/bin/env node
// chaos-failover-drill.mjs — 模型链降级演练（2026-12-05 P1）。
//
// 社区评估要求：降级链必须 chaos-test，"第一次生产降级就是第一次评测"是典型翻车点。
// 本机此前只有 test-fallback-forward-contract 的静态契约测试，没有真的把一档打挂看它怎么降级。
//
// 本脚本纯本地、零副作用：从 src/bridge.js 按行原样切出 decideSmartSwitch 纯函数段，
// 注入一个"故障集合"，验证：
//   ① 健康时：光标稳在链首，不换档；
//   ② 链首被 block + 健康分打低：决策降级到下一档健康档；
//   ③ 故障解除：决策回到链首（恢复）；
//   ④ 整条链全挂：决策返回 null（不硬跳到不存在/付费档）；
//   ⑤ 付费档在 neverPaid 下永远不被选中（促销豁免除外）。
//
// 不发消息、不连桥、不写 state。用法: node scripts/chaos-failover-drill.mjs

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, 'src', 'bridge.js'), 'utf8');
const LINES = SRC.split(/\r?\n/);

// 与 test-smart-regulate.mjs 完全相同的切段边界 —— 跑的是线上同一份实现。
const START = '  const SMART_REGULATE_DEFAULTS = Object.freeze({';
const END = '  const smartLastSwitchAt = new Map();';
const a = LINES.findIndex((l) => l === START);
const b = LINES.findIndex((l) => l === END);
assert.ok(a >= 0 && b > a, '找不到健康层切段边界：bridge.js 结构变了要同步改演练脚本');
const SEG = LINES.slice(a, b).join('\n');

const cfg = {
  dsh: {
    smartRegulate: {
      enabled: true, mode: 'apply', minDwellMs: 90000, hysteresis: 12,
      avoidBelow: 66, recoverAbove: 68, neverPaid: true, respectProtected: true,
      windowMs: 3600000, logWindowMs: 600000, exploreScore: 76,
      quotaGuardRatio: 0.9, quotaPenalty: 24, quotaBonus: 5
    }
  }
};
const factory = new Function('cfg', `${SEG}\nreturn { smartRegulateCfg, decideSmartSwitch };`);
const { smartRegulateCfg, decideSmartSwitch } = factory(cfg);
const sc = smartRegulateCfg();

// 演练链：链首免费、第二档免费、第三档付费（永不被选）。
const CHAIN = [
  { provider: 'zhipu', model: 'glm-4.7-flash' },
  { provider: 'modelscope', model: 'ZhipuAI/GLM-5.2' },
  { provider: 'bailian', model: 'deepseek-v4.1-flash' }
];
const tierOf = (t) => `${t.provider}/${t.model}`;
// decideSmartSwitch 的 scoreOf 约定：参数是**链索引**（不是 tier 对象）。
const scores = [80, 82, 90];
const scoreOf = (i) => scores[i] ?? 70;

let pass = 0, fail = 0;
const check = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { fail += 1; console.log(`  ✗ ${name}\n      ${e?.message ?? e}`); }
};

console.log('── 模型链降级演练（chaos drill）──');

// 故障注入集合：本演练里被 block 的档（模拟"这一档挂了"）。
let faultSet = new Set();
const isBlocked = (tier) => faultSet.has(tier);
const decide = (cur) => decideSmartSwitch({
  chain: CHAIN, cur, cfg: sc, scoreOf, isBlocked,
  paidTiers: [tierOf(CHAIN[2])], protectedProviders: [],
  seenOf: () => true, quotaOf: () => null
});

check('① 健康态：链首分数 80 ≥ avoidBelow 66 → 不换档', () => {
  faultSet = new Set();
  const dec = decide(0);
  assert.strictEqual(dec, null, '链首健康时不应降级');
});

check('② 注入故障：链首 block + 分数打低 → 降级到下一档健康免费档', () => {
  faultSet = new Set([tierOf(CHAIN[0])]);
  scores[0] = 40; // 当前档健康分打低（触发找更健康档）
  const dec = decide(0);
  assert.ok(dec, '故障后应产生降级决策');
  assert.strictEqual(dec.tier, tierOf(CHAIN[1]), `应降到 modelscope，实得 ${dec?.tier}`);
  assert.ok(dec.reason.includes('健康分') || dec.reason.includes('探索'), '决策要带可读理由');
});

check('③ 故障解除：链首恢复 → 决策不再指向故障档', () => {
  faultSet = new Set([tierOf(CHAIN[0])]);
  scores[0] = 40;
  const during = decide(0);
  assert.strictEqual(during?.tier, tierOf(CHAIN[1]));
  faultSet = new Set(); // 解除
  scores[0] = 80;
  const after = decide(0);
  assert.strictEqual(after, null, '链首恢复健康后不应再降级');
});

check('④ 整条链全挂：全部 block → 返回 null，不硬跳到付费档', () => {
  faultSet = new Set(CHAIN.map(tierOf));
  scores[0] = 40;
  const dec = decide(0);
  assert.strictEqual(dec, null, '全挂时不应产生任何降级（尤其不能跳付费档）');
});

check('⑤ neverPaid 护栏：即使付费档分数最高，也永不被选中', () => {
  faultSet = new Set([tierOf(CHAIN[0]), tierOf(CHAIN[1])]);
  scores[0] = 40;
  scores[1] = 40;
  scores[2] = 99; // 付费档最高分
  const dec = decide(0);
  assert.strictEqual(dec, null, `付费档不得被选中（实得 ${dec?.tier}）`);
});

check('⑥ 促销豁免：付费档在 promotedTiers 里时允许被选中销分', () => {
  faultSet = new Set([tierOf(CHAIN[0]), tierOf(CHAIN[1])]);
  const dec = decideSmartSwitch({
    chain: CHAIN, cur: 0, cfg: sc, scoreOf, isBlocked,
    paidTiers: [tierOf(CHAIN[2])], promotedTiers: [tierOf(CHAIN[2])],
    protectedProviders: [], seenOf: () => true, quotaOf: () => null
  });
  assert.strictEqual(dec?.tier, tierOf(CHAIN[2]), '促销档应豁免 neverPaid 被选中');
});

console.log(`\n降级演练：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
