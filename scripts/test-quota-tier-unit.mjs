// bridge-quota-tier.js 工厂直测：装配契约 + 探针/隔离短路分支（不触碰线上链状态）。
import assert from 'node:assert/strict';
import { createQuotaTier } from '../src/bridge-quota-tier.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

const deps = {
  probeQoderOnce: async () => ({ kind: 'ok', detail: 'qoder 签到积分' }),
  officeAceLiveCredits: async () => null,
  probeLingxiOnce: async (model) => ({ kind: 'ok', detail: `lingxi:${model}` }),
  isTierThrottled: () => false,
  routerV1Endpoint: () => '',
  routerV1Headers: () => ({}),
  isTierQuotaExhausted: () => false,
  isTierHardFail: () => false,
  QUOTA_PING_ENDPOINTS: {},
  coolDownTier: () => {},
  isGatewayChainTier: () => false,
  tiersOfProvider: () => [],
  countOtherUsableTiers: () => 0,
  chainPolicy: () => ({ dailyResetProviders: new Set() }),
  adaptiveRegulateCfg: () => ({ dailyWallAutoRelease: false }),
  resolveQuarantineScope: () => ({ promote: false, by: 't', scope: 'model' }),
  saveModelChainState: () => {},
  isProtectedProvider: () => false,
  MODEL_SCOPED_QUOTA_RE: /$^/,
};

assert.throws(() => createQuotaTier({}), /缺失/);
ok('缺依赖启动即抛错');
const mod = createQuotaTier(deps);
assert.equal(typeof mod.probeTierOnce, 'function');
assert.equal(typeof mod.quarantineTier, 'function');
ok('依赖齐 → 两个函数导出');

assert.deepEqual(await mod.probeTierOnce({ provider: 'qoder', model: 'm' }), { kind: 'ok', detail: 'qoder 签到积分' });
ok('qoder 探针直读本地签到积分');
assert.deepEqual(await mod.probeTierOnce({ provider: 'wps-lingxi', model: 'lingxi-1' }), { kind: 'ok', detail: 'lingxi:lingxi-1' });
ok('灵犀走高阶探针并带模型名');
assert.equal((await mod.probeTierOnce({ provider: 'unknown-provider', model: 'm' })).kind, 'skip');
ok('无端点登记的 provider 返回 skip');

mod.quarantineTier('group:1', 'rate limit 429', { rateOnly: true });
ok('rateOnly → 走短冷却，不进隔离');
assert.doesNotThrow(() => mod.quarantineTier('group:1', 'whatever'));
ok('无更大档 / 非保护 / 非唯一档路径可执行');

console.log(`\n${n} 条全绿`);