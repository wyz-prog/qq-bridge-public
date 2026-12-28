// 自省提示（learn nudge）测试
//
// 测三件事：
//   1. 配置真的能传进去（防止重演"config 写了但解析层没这条 → 静默用默认值"的坑）
//   2. 双闸门行为正确（概率 0 = 关掉；冷却期内不重复；冷却有 60s 下限）
//   3. 可观测链路通（nudge 字段写进 inject-stats 并能被 readInjectStats 数出来）
//   4. bridge.js 里这段确实接在提示词上，且首轮（bootstrap）不出现

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

import {
  EXPERIENCE_DEFAULTS,
  resolveExperienceConfig,
  recordInjectStat,
  readInjectStats
} from '../src/experience/experience-lib.js';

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
// 提示词这条线在 2026-12 被拆成三层：装配层 bridge.js / 提示词主体 bridge-wake-prompt.js /
// 学习经验层 wake-learning.js。文本断言要把三处拼起来看，否则拆一刀这里就假红一次。
const SRC_FILES = ['bridge.js', 'bridge-wake-prompt.js', 'wake/wake-learning.js', 'bridge-experience-inject.js'].map((f) => path.join(ROOT, 'src', f));
const bridgeSrc = SRC_FILES.map((f) => fs.readFileSync(f, 'utf8')).join('\n');

// ── 复现闸门逻辑（与 bridge.js 保持一致），便于在不启进程的情况下测行为 ──
function makeGate({ prob, gapMs, rand }) {
  const last = new Map();
  return function gate(key, now) {
    const p = Number.isFinite(Number(prob)) ? Math.min(1, Math.max(0, Number(prob))) : EXPERIENCE_DEFAULTS.selfReflectProbability;
    if (p <= 0) return false;
    const gap = Math.max(60000, Number(gapMs) || EXPERIENCE_DEFAULTS.selfReflectMinGapMs);
    if (now - (last.get(key) || 0) < gap) return false;
    if (rand() >= p) return false;
    last.set(key, now);
    return true;
  };
}

// ── 1. 配置解析 ──
console.log('\n[1] 配置解析');
check('默认值：概率 0.25 / 冷却 20 分钟', () => {
  const r = resolveExperienceConfig({});
  assert.strictEqual(r.selfReflectProbability, 0.25);
  assert.strictEqual(r.selfReflectMinGapMs, 1200000);
});
check('config 里写了能读出来（不是只有默认值）', () => {
  const r = resolveExperienceConfig({ experience: { selfReflectProbability: 0.6, selfReflectMinGapMs: 300000 } });
  assert.strictEqual(r.selfReflectProbability, 0.6);
  assert.strictEqual(r.selfReflectMinGapMs, 300000);
});
check('概率 0 能传出来（= 关掉）', () => {
  const r = resolveExperienceConfig({ experience: { selfReflectProbability: 0 } });
  assert.strictEqual(r.selfReflectProbability, 0);
});
check('垃圾值回落到默认值，不会 NaN', () => {
  const r = resolveExperienceConfig({ experience: { selfReflectProbability: 'abc', selfReflectMinGapMs: null } });
  assert.strictEqual(r.selfReflectProbability, 0.25);
  assert.strictEqual(r.selfReflectMinGapMs, 1200000);
});

// ── 2. 双闸门行为 ──
console.log('\n[2] 双闸门行为');
check('概率 0 → 永不出现', () => {
  const gate = makeGate({ prob: 0, gapMs: 0, rand: () => 0 });
  for (let i = 0; i < 100; i++) assert.strictEqual(gate('k', i * 1e7), false);
});
check('概率 1 + 冷却满足 → 第一次就出现', () => {
  const gate = makeGate({ prob: 1, gapMs: 60000, rand: () => 0 });
  assert.strictEqual(gate('k', 10_000_000), true);
});
check('冷却期内第二次不出现（防止连轮轰炸）', () => {
  const gate = makeGate({ prob: 1, gapMs: 60000, rand: () => 0 });
  assert.strictEqual(gate('k', 10_000_000), true);
  assert.strictEqual(gate('k', 10_030_000), false, '30 秒后不该再出现');
});
check('冷却过后可以再出现', () => {
  const gate = makeGate({ prob: 1, gapMs: 60000, rand: () => 0 });
  assert.strictEqual(gate('k', 10_000_000), true);
  assert.strictEqual(gate('k', 10_100_000), true, '100 秒后应该允许');
});
check('冷却下限 60 秒生效（配 1 秒也不算数）', () => {
  const gate = makeGate({ prob: 1, gapMs: 1000, rand: () => 0 });
  assert.strictEqual(gate('k', 10_000_000), true);
  assert.strictEqual(gate('k', 10_005_000), false, '5 秒不该出（下限 60s）');
  assert.strictEqual(gate('k', 10_061_000), true);
});
check('会话之间互不影响（各算各的冷却）', () => {
  const gate = makeGate({ prob: 1, gapMs: 60000, rand: () => 0 });
  assert.strictEqual(gate('a', 10_000_000), true);
  assert.strictEqual(gate('b', 10_000_001), true, 'b 是另一路会话，应当独立');
});
check('概率 0.25 大约四分之一命中', () => {
  let hit = 0;
  let seed = 42;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const gate = makeGate({ prob: 0.25, gapMs: 60000, rand });
  for (let i = 0; i < 4000; i++) if (gate('k', i * 60000)) hit++;
  const rate = hit / 4000;
  assert.ok(rate > 0.18 && rate < 0.32, `命中率 ${rate.toFixed(3)} 偏离 0.25 太多`);
});

// ── 3. 可观测链路 ──
console.log('\n[3] 可观测链路');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-'));
check('nudge 字段落盘并能被数出来', () => {
  recordInjectStat(tmp, { at: 1, key: 'k', totalChars: 300, nudge: true }, { keep: 50 });
  recordInjectStat(tmp, { at: 2, key: 'k', totalChars: 300, nudge: false }, { keep: 50 });
  const s = readInjectStats(tmp, { limit: 10 });
  assert.strictEqual(s.count, 2);
  assert.strictEqual(s.nudge, 1);
});
check('老记录（没有 nudge 字段）不会算成出现', () => {
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge2-'));
  recordInjectStat(tmp2, { at: 1, key: 'k', totalChars: 300 }, { keep: 50 });
  const s = readInjectStats(tmp2, { limit: 10 });
  assert.strictEqual(s.nudge, 0);
});
check('空目录读数不崩、nudge 为 0', () => {
  const s = readInjectStats(path.join(tmp, 'nope'), { limit: 10 });
  assert.strictEqual(s.nudge, 0);
  assert.strictEqual(s.count, 0);
});
fs.rmSync(tmp, { recursive: true, force: true });

// ── 4. bridge.js 接线 ──
console.log('\n[4] 提示词接线');
check('learnNudgeLine 已定义并并入 base', () => {
  assert.ok(/const learnNudgeLine = \(\(\) => \{/.test(bridgeSrc), '找不到 learnNudgeLine 定义');
  // base 行拼法随 composition 重构会变（中间可能插入 carryOverLine 等），不再写死精确顺序；
  // 只要 base 同时拼入 personaLine/experienceLine/learnNudgeLine/ruleBlock 即视为接线正确。
  const baseLine = bridgeSrc.split('\n').find((l) => /^\s*const\s+base\s*=/.test(l) && l.includes('learnNudgeLine'));
  assert.ok(baseLine, 'learnNudgeLine 没接进 base');
  assert.ok(
    ['personaLine', 'experienceLine', 'ruleBlock'].every((id) => baseLine.includes(id)),
    'base 应同时拼入 personaLine/experienceLine/ruleBlock'
  );
});
check('首轮（bootstrap）不出现', () => {
  const i = bridgeSrc.indexOf('const learnNudgeLine');
  assert.ok(i > 0);
  const head = bridgeSrc.slice(i, i + 200);
  assert.ok(/reason === 'bootstrap'\) return ''/.test(head), '缺少 bootstrap 排除');
});
check('冷却表在模块级（不是每次调用重置）', () => {
  assert.ok(/const learnNudgeAt = new Map\(\)/.test(bridgeSrc), '缺少 learnNudgeAt');
  const i = bridgeSrc.indexOf('const learnNudgeAt');
  const before = bridgeSrc.slice(Math.max(0, i - 200), i);
  assert.ok(!/^\s{2,}/m.test(before.split('\n').filter(Boolean).pop() || ''), 'learnNudgeAt 不应缩进在函数内');
});
check('统计里记下了本轮提没提', () => {
  assert.ok(/nudge: learnNudgeLine\.length > 0/.test(bridgeSrc), 'recordInjectStat 没带 nudge');
});
check('提示语是"可选"语气，不是命令', () => {
  const i = bridgeSrc.indexOf('顺嘴提一句');
  assert.ok(i > 0, '找不到提示文案');
  const txt = bridgeSrc.slice(i, i + 120);
  assert.ok(/跳过/.test(txt), '应该给出"可以不做"的出口');
  assert.ok(!/必须|立刻|马上/.test(txt), '不该用强制语气');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
