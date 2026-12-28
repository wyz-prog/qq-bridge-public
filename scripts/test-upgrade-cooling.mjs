#!/usr/bin/env node
// 升档冷却闸自检（2026-12-20 补）：301a065 给 createEvaluateUpgradeAll 加了
// 「升档前过一遍 isTierCoolingDown」——现场 13:52 刚判某档连续失败 6 次降级 20 分钟，
// 13:54 主动升档又把她升回那个坏档 → selectModel 失败 → 她不出话。
// 之前没有断言走到第 37~41 行，CI 覆盖率棘轮报该文件 100%→94.74%。
import assert from 'node:assert/strict';
import { createEvaluateUpgradeAll } from '../src/bridge-evaluate-upgrade-all.js';
import { markTierBlocked } from '../src/bridge-islands-peel-1.js';

const CHAIN = [
  { provider: 'p', model: 'best' },
  { provider: 'p', model: 'cur' },
  { provider: 'p', model: 'target' }
];

function makeDeps({
  cursorValue = 1,
  target = 2,
  chain = CHAIN,
  smartRegulate,
  resolveModelChain,
  pickUpgradeTarget,
} = {}) {
  const state = { saved: 0, bumped: 0, logs: [] };
  const modelChainCursor = new Map([['group:probe', cursorValue]]);
  const modelChainDemotedAt = new Map();
  const deps = {
    modelChainCursor,
    modelChainDemotedAt,
    log: (m) => state.logs.push(String(m)),
    adaptiveRegulateCfg: undefined,             // 不注入 → maxPerRound 为 Infinity
    resolveModelChain: resolveModelChain || (() => chain),
    modelChainIndexOf: () => cursorValue,
    pickUpgradeTarget: pickUpgradeTarget || (() => target),
    smartRegulate: smartRegulate || (() => false),
    saveModelChainState: () => { state.saved++; },
    bumpModelSelectionEpoch: () => { state.bumped++; }
  };
  return { deps, state, modelChainCursor, modelChainDemotedAt };
}

// 1. 目标档在冷却 → 跳过，不放回坏档
{
  markTierBlocked('p/target', 10 * 60_000, '连续失败 6 次');
  const { deps, state, modelChainCursor } = makeDeps();
  const n = createEvaluateUpgradeAll(deps)();
  assert.equal(n, 0, '目标档冷却时不升');
  assert.equal(modelChainCursor.get('group:probe'), 1, '光标不许动');
  assert.equal(state.saved, 0, '没升就不该落盘');
  assert.equal(state.bumped, 0, '没升就不该 bump epoch');
  assert.ok(state.logs.some((l) => /升档跳过 group:probe：目标档 p\/target 在冷却期/.test(l)),
    `日志要说清跳过原因：${JSON.stringify(state.logs)}`);
}

// 2. 目标档没冷却 → 正常升，并落盘 + bump（用另一套档名，避开用例 1 按住的 p/target）
{
  const CHAIN2 = [
    { provider: 'q', model: 'best' },
    { provider: 'q', model: 'cur' },
    { provider: 'q', model: 'target' }
  ];
  const { deps, state, modelChainCursor, modelChainDemotedAt } = makeDeps({ chain: CHAIN2 });
  const n = createEvaluateUpgradeAll(deps)();
  assert.equal(n, 1, '一档可升 → 升 1 个');
  assert.equal(modelChainCursor.get('group:probe'), 2, '光标升到 target');
  assert.ok(modelChainDemotedAt.get('group:probe') > 0, '要记降级时刻');
  assert.equal(state.saved, 1, '升了要落盘');
  assert.equal(state.bumped, 1, '升了要 bump epoch');
}

// 3. 光标已在链头（cur <= 0）→ 不评估
{
  markTierBlocked('p/best', 10 * 60_000);
  const { deps } = makeDeps({ cursorValue: 0, target: 0 });
  assert.equal(createEvaluateUpgradeAll(deps)(), 0, '链头不动');
}

// 4. 一轮上限：upgradeMaxPerRound=0 → 一个都不升（防一次把 3 个会话同时升到 2 并发档）
{
  const { deps, modelChainCursor } = makeDeps();
  deps.adaptiveRegulateCfg = () => ({ upgradeMaxPerRound: 0 });
  assert.equal(createEvaluateUpgradeAll(deps)(), 0);
  assert.equal(modelChainCursor.get('group:probe'), 1, '上限 0 时光标不动');
}

// 5. 单个 key 解析/探测抛错 → catch 吞掉，不波及其它会话；不升、不落盘、不 bump
{
  const { deps, state, modelChainCursor } = makeDeps({
    resolveModelChain: () => { throw new Error('链解析炸了'); }
  });
  const n = createEvaluateUpgradeAll(deps)();
  assert.equal(n, 0, '抛错的会话不升');
  assert.equal(modelChainCursor.get('group:probe'), 1, '光标不动');
  assert.equal(state.saved, 0, '没升就不该落盘');
  assert.equal(state.bumped, 0, '没升就不该 bump epoch');
}

// 6. smartRegulate 判定本轮跳过 → continue，不再走链解析
{
  let resolved = false;
  const { deps, modelChainCursor } = makeDeps({
    smartRegulate: () => true,
    resolveModelChain: () => { resolved = true; return CHAIN; }
  });
  assert.equal(createEvaluateUpgradeAll(deps)(), 0, '被实时健康层拦下的不升');
  assert.equal(resolved, false, '被 smartRegulate 拦下后不该再解析链');
  assert.equal(modelChainCursor.get('group:probe'), 1, '光标不动');
}

// 7. pickUpgradeTarget 返回 -1 → 没有可升档，continue
{
  const { deps, state, modelChainCursor } = makeDeps({ target: -1 });
  assert.equal(createEvaluateUpgradeAll(deps)(), 0, '无可升档不升');
  assert.equal(modelChainCursor.get('group:probe'), 1, '无可升档时光标不动');
  assert.equal(state.saved, 0, '没升就不该落盘');
  assert.equal(state.bumped, 0, '没升就不该 bump epoch');
}

console.log('✓ test-upgrade-cooling：7 组断言通过');