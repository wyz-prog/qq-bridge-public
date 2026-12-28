// smartRegulate 工厂化（第 62 刀，2026-12-15）后的装配契约。
// 这刀同时踩到两个已知坑：
//  ① modelSelectionEpoch 是 `+= 1` 就地改写 → 必须 get/set 一对
//  ② saveModelChainState 是 const 解构出的，装配点比它早 → 必须延迟委托
import assert from 'node:assert/strict';
import { createSmartRegulate } from '../src/bridge-smart-regulate.js';

let epoch = 0;

const deps = {
  smartRegulateCfg: () => ({ enabled: false }),
  adaptiveRegulateCfg: () => ({}),
  resolveModelChain: () => ['a', 'b'],
  modelChainIndexOf: () => 0,
  chainPolicy: () => ({ protectedProviders: [] }),
  currentContextTokens: () => 1000,
  effectivePromotion: () => null,
  quotaRatioOf: () => 1,
  recentBadCount: () => 0,
  isTierBlocked: () => false,
  modelWindowOf: () => 128000,
  tierQuality: new Map(),
  ROUTE_DECISIONS_FILE: 'D:/agent-data/tmp-route-decisions.jsonl',
  getModelSelectionEpoch: () => epoch,
  setModelSelectionEpoch: (v) => { epoch = v; },
  saveModelChainState: () => {}
};

const f = createSmartRegulate(deps);
assert.equal(typeof f.smartRegulate, 'function', '必须导出 smartRegulate');

// 缺依赖必须早失败，不许静默 undefined
assert.throws(() => createSmartRegulate({}), /缺失：工厂化模块依赖必须全部注入/, '缺依赖必须抛');

// 本刀的坑之一：modelSelectionEpoch 必须走 get/set，单值键不算数
// 注意要用 delete 而不是置 undefined —— 工厂用的是 `key in deps`，键存在即视为已注入
{
  const noGetter = { ...deps };
  delete noGetter.getModelSelectionEpoch;
  assert.throws(
    () => createSmartRegulate(noGetter),
    /getModelSelectionEpoch/,
    'modelSelectionEpoch 必须走 get/set 注入'
  );
}

console.log('✓ test-smart-regulate-factory：3 条断言通过');