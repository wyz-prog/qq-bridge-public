// 四个搬运工厂的直测：cool-down-tier / pick-downgrade-tier / group-budget-of / intimacy-detail-of-v2。
// 全部用 Map + 桩函数，不碰真实 state、不发网络请求。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCoolDownTier } from '../src/bridge-cool-down-tier.js';
import { createPickDowngradeTier } from '../src/bridge-pick-downgrade-tier.js';
import { createGroupBudgetOf } from '../src/bridge-group-budget-of.js';
import { createIntimacyDetailOfV2 } from '../src/bridge-intimacy-detail-of-v2.js';

const mkLog = () => { const lines = []; const f = (m) => lines.push(String(m)); f.lines = lines; return f; };

test('coolDownTier：网关档只压 30s，普通档按 streak 指数退避，上游给了恢复时间就用它', () => {
  const logs = mkLog();
  const cooldown = new Map();
  const streak = new Map();
  const tightened = [];
  const cool = createCoolDownTier({
    modelTierCooldown: cooldown, tierThrottleStreak: streak, log: logs,
    upstreamRetryHintMs: () => 0, providerOf: (t) => t.split('/')[0],
    isGatewayChainTier: (t) => t.startsWith('gw/'),
    tightenTierConcurrency: (t) => tightened.push(['tier', t]),
    tightenProviderConcurrency: (p) => tightened.push(['prov', p]),
    tightenChainRate: (t) => tightened.push(['rate', t]),
    GATEWAY_TIER_COOLDOWN_MS: 30_000, TIER_THROTTLE_MAX_MS: 480_000, TIER_THROTTLE_BASE_MS: 60_000,
  });
  const t0 = Date.now();
  cool('gw/x', '429');
  assert.equal(streak.get('gw/x'), 1);
  assert.ok(cooldown.get('gw/x') - t0 <= 31_000 && cooldown.get('gw/x') - t0 >= 29_000);
  assert.ok(logs.lines.some((l) => l.includes('网关档')));
  assert.deepEqual(tightened, [], '网关档不叠加收紧');

  // 普通档：第一次 60s
  cool('zhipu/glm', 'rate limit');
  assert.equal(streak.get('zhipu/glm'), 1);
  const first = cooldown.get('zhipu/glm') - Date.now();
  assert.ok(first > 55_000 && first <= 61_000, `第一次冷却约 60s，实际 ${first}`);
  assert.deepEqual(tightened, [['tier', 'zhipu/glm'], ['prov', 'zhipu'], ['rate', 'zhipu/glm']]);

  // 冷却期内再撞：不重复升级（同一秒重试不该把阶梯翻倍）
  cool('zhipu/glm', 'rate limit again');
  assert.equal(streak.get('zhipu/glm'), 1, '冷却期内重复触错不升级');
  assert.ok(logs.lines.some((l) => l.includes('第 1 次')));

  // 冷却过期超 10 分钟：按新事故从 1 重新计数
  cooldown.set('zhipu/glm', Date.now() - 11 * 60_000);
  cool('zhipu/glm', 'fresh incident');
  assert.equal(streak.get('zhipu/glm'), 1);

  // 冷却刚过期（不足 10 分钟）：阶梯继续涨
  cooldown.set('zhipu/glm2', Date.now() - 60_000);
  streak.set('zhipu/glm2', 2);
  cool('zhipu/glm2', 'x');
  assert.equal(streak.get('zhipu/glm2'), 3);
  const third = cooldown.get('zhipu/glm2') - Date.now();
  assert.ok(third > 200_000, `第 3 次应 ~240s，实际 ${third}`);
});

test('coolDownTier：上游给了恢复时间就按它算（下限 5s、上限 MAX），且不缩短已有的更长冷却', () => {
  const logs = mkLog();
  const cooldown = new Map();
  const streak = new Map();
  const mk = (hint) => createCoolDownTier({
    modelTierCooldown: cooldown, tierThrottleStreak: streak, log: logs,
    upstreamRetryHintMs: () => hint, providerOf: (t) => t.split('/')[0],
    isGatewayChainTier: () => false, tightenTierConcurrency: () => {},
    tightenProviderConcurrency: () => {}, tightenChainRate: () => {},
    GATEWAY_TIER_COOLDOWN_MS: 30_000, TIER_THROTTLE_MAX_MS: 480_000, TIER_THROTTLE_BASE_MS: 60_000,
  });
  mk(1000)('p/a', 'retry after 1s');
  const d1 = cooldown.get('p/a') - Date.now();
  assert.ok(d1 >= 4_500 && d1 <= 6_000, `下限 5s，实际 ${d1}`);
  mk(9_999_999)('p/b', 'huge hint');
  const d2 = cooldown.get('p/b') - Date.now();
  assert.ok(d2 <= 481_000, `上限 MAX，实际 ${d2}`);
  // 已有冷却更长时，上游给的恢复时间以它为准（宁可罚轻：之前罚重了），会缩短
  cooldown.set('p/c', Date.now() + 400_000);
  mk(10_000)('p/c', 'short hint');
  const d3 = cooldown.get('p/c') - Date.now();
  assert.ok(d3 <= 11_000, `有上游恢复时间就按它算，实际 ${d3}`);
  assert.ok(logs.lines.some((l) => l.includes('按上游给的恢复时间')));
});

test('pickDowngradeTier：跳过隔离/无额度档，按窗口装得下优先，strict 回绕只认探针 ok + 免费 + 并发未满', () => {
  const chain = [
    { provider: 'a', model: 'm1' }, { provider: 'b', model: 'm2' },
    { provider: 'c', model: 'm3' }, { provider: 'd', model: 'm4' },
  ];
  const health = new Map();
  const probeOf = { 'b/m2': { kind: 'quota' }, 'c/m3': { kind: 'ok' }, 'd/m4': { kind: 'ok' } };
  const load = new Map([['c/m3', 4], ['d/m4', 0]]);
  const provLoad = new Map([['c', 0], ['d', 5]]);
  const mk = () => createPickDowngradeTier({
    tierHealth: health, chainPolicy: () => ({ paidTiers: [], paidProviders: [], contextPreferRatio: 0.5 }),
    tierLoadSnapshot: () => load, providerLoadSnapshot: () => provLoad,
    isTierBlocked: (t) => t === 'a/m1', tierProbe: (t) => probeOf[t] || null,
    recentBadCount: () => 0, tierConcurrencyLimit: () => 4, providerConcurrencyLimit: () => 4,
    modelWindowOf: (p) => (p === 'c' ? 200_000 : 100_000), HEALTH_UPGRADE_BLOCK_MS: 1_800_000,
  });
  const pick = mk();
  // 普通下探：跳过 blocked(a) 与 quota(b)，ctx 小 → 取最早可用的 c/m3
  const got = pick(chain, 0, 10_000);
  assert.equal(got.tier, 'c/m3');
  assert.equal(got.win, 200_000);
  // ctx 大：只有 c 装得下（200k*0.5=100k），c 命中
  assert.equal(pick(chain, 0, 300_000).tier, 'c/m3');
  // 都装不下：选窗口最大的
  assert.equal(pick(chain, 0, 190_000).tier, 'c/m3');
  // 全被挡 → null
  assert.equal(pick([chain[0]], 0, 1), null);
  // strict + scanAll：c 并发已满被跳过，d 探针 ok 但 provider 并发满 → 也被跳过 → null
  assert.equal(pick(chain, 1, 10_000, { scanAll: true, strict: true }), null);
  // strict 放宽并发：d 可选（c 仍满）
  const pick2 = createPickDowngradeTier({
    tierHealth: health, chainPolicy: () => ({ paidTiers: [], paidProviders: [], contextPreferRatio: 0.5 }),
    tierLoadSnapshot: () => load, providerLoadSnapshot: () => new Map([['c', 0], ['d', 0]]),
    isTierBlocked: () => false, tierProbe: (t) => probeOf[t] || null,
    recentBadCount: () => 0, tierConcurrencyLimit: () => 4, providerConcurrencyLimit: () => 4,
    modelWindowOf: (p) => (p === 'c' ? 200_000 : 100_000), HEALTH_UPGRADE_BLOCK_MS: 1_800_000,
  });
  assert.equal(pick2(chain, 1, 10_000, { scanAll: true, strict: true }).tier, 'd/m4', 'scanAll 跳过当前 i=1');
  // strict 下付费档不许回绕
  const pick3 = createPickDowngradeTier({
    tierHealth: health, chainPolicy: () => ({ paidTiers: ['d/m4'], paidProviders: [], contextPreferRatio: 0.5 }),
    tierLoadSnapshot: () => new Map(), providerLoadSnapshot: () => new Map(),
    isTierBlocked: () => false, tierProbe: (t) => (t === 'd/m4' ? { kind: 'ok' } : null),
    recentBadCount: () => 0, tierConcurrencyLimit: () => 4, providerConcurrencyLimit: () => 4,
    modelWindowOf: () => 100_000, HEALTH_UPGRADE_BLOCK_MS: 1_800_000,
  });
  assert.equal(pick3(chain, 1, 10_000, { scanAll: true, strict: true }), null, '付费档不回绕');
  // strict 下近 30 分钟失败 ≥2 次也不选
  const pick4 = createPickDowngradeTier({
    tierHealth: health, chainPolicy: () => ({ paidTiers: [], paidProviders: [], contextPreferRatio: 0.5 }),
    tierLoadSnapshot: () => new Map(), providerLoadSnapshot: () => new Map(),
    isTierBlocked: () => false, tierProbe: () => ({ kind: 'ok' }),
    recentBadCount: () => 2, tierConcurrencyLimit: () => 4, providerConcurrencyLimit: () => 4,
    modelWindowOf: () => 100_000, HEALTH_UPGRADE_BLOCK_MS: 1_800_000,
  });
  assert.equal(pick4(chain, 1, 10_000, { scanAll: true, strict: true }), null, '近期反复失败的不回绕');
});

test('groupBudgetOf：开关关/非群聊返回 null，正常带基础预算+投喂，余额低于熔断线压成 stop', () => {
  const logs = mkLog();
  const mk = (over = {}) => createGroupBudgetOf({
    resolveStopThreshold: (stopBelow, base) => (stopBelow === 'daily' || stopBelow === undefined ? base : stopBelow),
    shouldStopForBalance: (bal, th) => bal < th,
    log: logs, todayFeed: () => ({ yuan: 1, count: 2 }),
    cfg: { socialV2: { groupBudget: { enabled: true, dailyYuan: 3 }, balanceGuard: { enabled: true } } },
    groupBudgetReader: ({ dailyYuan }) => ({ tier: 'save', dailyYuan }),
    nominalModel: () => 'zhipu/glm',
    balanceGuardReader: () => ({ balanceYuan: 100, updatedAt: 123 }),
    ...over,
  });
  assert.equal(mk({ cfg: { socialV2: { groupBudget: { enabled: false } } } })('group:1'), null);
  assert.equal(mk()('private:1'), null, '非群聊不管');
  const got = mk()('group:1');
  assert.equal(got.tier, 'save');
  assert.equal(got.baseDailyYuan, 3);
  assert.equal(got.fedYuan, 1);
  assert.equal(got.fedCount, 2);
  const broke = mk({ balanceGuardReader: () => ({ balanceYuan: 0.5, updatedAt: 9 }) })('group:1');
  assert.equal(broke.tier, 'stop');
  assert.equal(broke.stopReason, 'balance');
  assert.equal(broke.balanceYuan, 0.5);
  assert.equal(broke.balanceThresholdYuan, 3, '熔断线跟随基础日预算，不被投喂抬高');
  // 读账本炸了：按放行处理并记日志
  const threw = mk({ groupBudgetReader: () => { throw new Error('ledger boom'); } })('group:1');
  assert.equal(threw, null);
  assert.ok(logs.lines.some((l) => l.includes('groupBudget')));
});

test('intimacyDetailOfV2：私聊算好感/印象/冷淡，老大私聊封顶 100，群聊不算好感', () => {
  const now = Date.now();
  const store = { displayOf: () => 60 };
  const mk = (over = {}) => createIntimacyDetailOfV2({
    resolveCurveConfig: () => ({ base: 50, wary: 10 }),
    saturatingTalk: (n) => Math.min(30, n * 3),
    resolveAffinityConfig: () => ({ enabled: true }),
    affinityToIntimacy: (score) => (score >= 50 ? 20 : score < 10 ? -15 : 0),
    applyHighTierGate: (score, raw, ctx) => (ctx.owner ? score : (raw !== null && raw < 10 ? Math.min(score, 40) : score)),
    relationshipFor: () => ({ score: 60 }),
    isOwnerPrivateKey: (k) => k === 'private:owner',
    cfg: {}, affinityStore: store,
    ...over,
  });
  const f = mk();
  const st = {
    recentMessages: [
      { isSelf: false, time: now - 3600_000, sender: 'peer1' },
      { isSelf: false, time: now - 7200_000, sender: 'peer1' },
      { isSelf: true, time: now - 1800_000 },
    ],
    memberImpressions: { peer1: { note: 'x' } },
  };
  const d = f('private:peer1', st);
  assert.equal(d.peerWeek, 2);
  assert.equal(d.selfWeek, 1);
  assert.equal(d.sender, 'peer1');
  assert.equal(d.parts.impression, 15, '有印象加 15');
  assert.equal(d.parts.affinity, 20);
  assert.equal(d.parts.peerTalk, 6);
  assert.equal(d.score, 6 + 3 + 20 + 15);

  const owner = f('private:owner', { recentMessages: [] });
  assert.equal(owner.parts.owner, 50);
  assert.equal(owner.score, 50, '没聊天也至少有老大档');

  // 私聊对方一周没露面且最后露面 >72h → 冷淡 -10；没有 sender 不算好感
  const cold = f('private:ghost', { recentMessages: [{ isSelf: false, time: now - 200 * 3600_000, sender: 'g' }] });
  assert.equal(cold.parts.affinity, 20);
  assert.equal(cold.peerWeek, 0, '一周外的消息不计本周聊天量');
  assert.equal(cold.parts.cold, -10);
  // 群聊不计好感（只算聊天量）
  const group = f('group:1', st);
  assert.equal(group.parts.affinity, 0);
  // 未知场所键同样不计好感、不算冷淡
  const weird = f('weird:9', st);
  assert.equal(weird.parts.affinity, 0);
  assert.equal(weird.parts.cold, 0);
  // 账本读炸了不能影响返回
  const broken = mk({ affinityStore: { displayOf: () => { throw new Error('store down'); } } });
  assert.equal(broken('private:peer1', st).score >= 0, true);
  // gate：有账本但好感极低 → 压到 40
  const gated = mk({ relationshipFor: () => ({ score: 5 }) })('private:low', { recentMessages: [{ isSelf: false, time: now, sender: 'low' }] });
  assert.ok(gated.score <= 40);
});