// advanceModelChain 工厂化（第 60 刀，2026-12-15）后的装配契约。
// 这刀踩的坑：modelSelectionEpoch 在函数里是 `+= 1` 就地改写，
// 生成器按"值"注入 → 复制成 const 后既写不进去也不再被读，eslint 报 unused。
// 改成 get/set 一对。
import assert from 'node:assert/strict';
import { createChainAdvance } from '../src/bridge-chain-advance.js';
import { isTierCoolingDown } from '../src/bridge-islands-peel-1.js';

let epoch = 0;
const calls = [];

const f = createChainAdvance({
  resolveModelChain: (key) => [`a:${key}`, `b:${key}`, `c:${key}`],
  currentContextTokens: () => 1000,
  pickDowngradeTier: () => null,
  kindCeilingOf: () => 99,
  chainPolicy: () => ({ protectedProviders: [] }),
  rotateForWindowShrink: () => false,
  TAIL_REWIND_GAP_MS: 60000,
  STATE_DIR: 'D:/agent-data/tmp-state-nonexistent',
  getModelSelectionEpoch: () => epoch,
  setModelSelectionEpoch: (v) => { epoch = v; },
  saveModelChainState: () => { calls.push('save'); },
  // 2026-12-20：网关别名档（gwchat/*）不能按单档拉黑，行为由调用方注入；这个键已在 REQUIRED_DEPS 里
  isGatewayChainTier: () => false
});

assert.equal(typeof f.advanceModelChain, 'function', '必须导出 advanceModelChain');

// 有链时推进一格不能抛（真实推进条件依赖档位策略，这里只守"不炸"）
assert.doesNotThrow(() => f.advanceModelChain('group:test', 'unit-test'), '有链推进不能抛');

// 本刀的坑：modelSelectionEpoch 必须按 get/set 两个键注入，
// 只给旧的单值键 modelSelectionEpoch 必须报缺失，否则会静默写成 const 再也改不动
assert.throws(
  () => createChainAdvance({
    resolveModelChain: () => [],
    currentContextTokens: () => 0,
    pickDowngradeTier: () => null,
    kindCeilingOf: () => 0,
    chainPolicy: () => ({ protectedProviders: [] }),
    rotateForWindowShrink: () => false,
    TAIL_REWIND_GAP_MS: 60000,
    STATE_DIR: 'D:/agent-data/tmp-state-nonexistent',
    modelSelectionEpoch: 0,
    saveModelChainState: () => {},
    isGatewayChainTier: () => false
  }),
  /getModelSelectionEpoch/,
  '只给单值键必须报缺失（这是本刀修的 TDZ/无效写入）'
);

// 缺依赖必须早失败，不能静默 undefined
assert.throws(() => createChainAdvance({}), /缺失：工厂化模块依赖必须全部注入/, '缺依赖必须抛');

// 2026-12-20 补：301a065 新加的「零发送降级要按住这档 20 分钟」分支
// （现场：13:46 降到会调工具的档 → 13:54 升档又请回只会回正文的档 → 她不出话）。
// 之前没有任何断言走到第 118~122 行，CI 覆盖率棘轮报该文件 95.2%→92.54%。
{
  const seen = [];
  const mkChain = (key) => [
    { provider: 'a', model: key }, { provider: 'b', model: key }, { provider: 'c', model: key }
  ];
  const fz = createChainAdvance({
    resolveModelChain: mkChain,
    currentContextTokens: () => 1000,
    pickDowngradeTier: () => ({ index: 1, win: 0, tier: 'b:zero' }),
    kindCeilingOf: () => 99,
    chainPolicy: () => ({ protectedProviders: [] }),
    rotateForWindowShrink: () => false,
    TAIL_REWIND_GAP_MS: 60000,
    STATE_DIR: 'D:/agent-data/tmp-state-nonexistent',
    getModelSelectionEpoch: () => epoch,
    setModelSelectionEpoch: (v) => { epoch = v; },
    saveModelChainState: () => { seen.push('save'); },
    isGatewayChainTier: () => false
  });
  const back = fz.advanceModelChain('group:zero', '零发送（带了工具却只回正文）');
  assert.deepEqual(back, { provider: 'b', model: 'group:zero' }, '返回降级到的档');
  const held = ['a/group:zero', 'b/group:zero', 'c/group:zero'].filter((t) => isTierCoolingDown(t));
  assert.equal(held.length, 1, '零发送：被降掉的那一档要按住（不多不少一个）');
  assert.equal(held[0], 'a/group:zero', '按住的是降级前那一档，不是刚降到的档');

  // 对照组：理由里没有「零发送/不会调工具」时不许乱按住
  const back2 = fz.advanceModelChain('group:rate', '限流 429');
  assert.deepEqual(back2, { provider: 'b', model: 'group:rate' });
  const held2 = ['a/group:rate', 'b/group:rate', 'c/group:rate'].filter((t) => isTierCoolingDown(t));
  assert.equal(held2.length, 0, '限流降级不该按住档位（那是限流闸的事）');
}

// 2026-12-20 补：网关别名档（gwchat/*）在「零发送」时只换位、不按单档拉黑 20 分钟。
// 现场：别名内部自己换档自己重试，把它写进冷却黑名单会把唯一稳定入口除名 → 整链无档。
{
  const mkChain = (key) => [
    { provider: 'gw1', model: key }, { provider: 'gw2', model: key }, { provider: 'gw3', model: key }
  ];
  const mkGw = (isGw) => createChainAdvance({
    resolveModelChain: mkChain,
    currentContextTokens: () => 1000,
    pickDowngradeTier: () => ({ index: 1, win: 0, tier: 'gw2/x' }),
    kindCeilingOf: () => 99,
    chainPolicy: () => ({ protectedProviders: [] }),
    rotateForWindowShrink: () => false,
    TAIL_REWIND_GAP_MS: 60000,
    STATE_DIR: 'D:/agent-data/tmp-state-nonexistent',
    getModelSelectionEpoch: () => epoch,
    setModelSelectionEpoch: (v) => { epoch = v; },
    saveModelChainState: () => {},
    isGatewayChainTier: isGw
  });

  // 对照组：判据说「不是网关档」→ 照旧按住 20 分钟（和上面 group:zero 那条同口径，这里只守返回值）
  const plainBack = mkGw(() => false).advanceModelChain('group:gwctl', '零发送（只回正文）');
  assert.deepEqual(plainBack, { provider: 'gw2', model: 'group:gwctl' });

  // 接线漏了值（键在但值是 undefined）也不许炸：退化成「不是网关档」，照旧按住这一档。
  // 这条同时把源码里那个恒 false 兜底函数走到——它在 REQUIRED_DEPS 校验之后，只有这种漏值才落进去。
  const sloppy = createChainAdvance({
    resolveModelChain: (key) => [{ provider: 'sl1', model: key }, { provider: 'sl2', model: key }],
    currentContextTokens: () => 1000,
    pickDowngradeTier: () => ({ index: 1, win: 0, tier: 'sl2/x' }),
    kindCeilingOf: () => 99,
    chainPolicy: () => ({ protectedProviders: [] }),
    rotateForWindowShrink: () => false,
    TAIL_REWIND_GAP_MS: 60000,
    STATE_DIR: 'D:/agent-data/tmp-state-nonexistent',
    getModelSelectionEpoch: () => epoch,
    setModelSelectionEpoch: (v) => { epoch = v; },
    saveModelChainState: () => {},
    isGatewayChainTier: undefined
  });
  assert.deepEqual(sloppy.advanceModelChain('group:sl', '零发送（只回正文）'), { provider: 'sl2', model: 'group:sl' },
    '注入值漏了也要能推进（兜底成非网关档）');
  assert.equal(isTierCoolingDown('sl1/group:sl'), true, '兜底成非网关档 → 照旧按住降级前那一档');

  // 网关别名档：只换位，不进冷却黑名单
  const gwBack = mkGw((t) => String(t).startsWith('gw1/')).advanceModelChain('group:gw', '零发送（只回正文）');
  assert.deepEqual(gwBack, { provider: 'gw2', model: 'group:gw' }, '网关档也要沿链换位');
  const gwHeld = ['gw1/group:gw', 'gw2/group:gw', 'gw3/group:gw'].filter((t) => isTierCoolingDown(t));
  assert.equal(gwHeld.length, 0, '网关别名档不许按单档拉黑（内部换档，拉黑=把唯一入口除名）');
}

console.log('✓ test-chain-advance：12 条断言通过');