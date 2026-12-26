// 上游 family 限流换档判据（tier-family-lib.js）。
// 场景（老大 12-05 现场）：搭子网关 user_rate_limit_exceeded，privateChain 里
// officeace / wps-lingxi / dumate 三个马甲被当不同厂商逐档试，光标推到链尾，
// modelscope / router 这些不同上游的档反而永远轮不到。

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  familyOfProvider, isUpstreamRateLimit, nextTierOutsideFamily,
  cooldownFamilyTargets, DAZI_FAMILY
} from '../src/tier/tier-family-lib.js';

const CHAIN = [
  { provider: 'officeace', model: 'glm-5.3' },
  { provider: 'modelscope', model: 'ZhipuAI/GLM-5.2' },
  { provider: 'router', model: 'loomy-glm' },
  { provider: 'raccoon', model: 'sn-sensenova-6-9-flash' },
  { provider: 'our-free-model', model: 'kilo-auto/free' },
  { provider: 'wps-lingxi', model: 'deepseek-v4.1-flash' },
  { provider: 'dumate', model: 'deepseek-v41-flash' },
  { provider: 'teleagent', model: 'chat-lite' }
];

const DAZI_429 = '搭子网关限流 (HTTP 429)：{"error":{"code":"user_rate_limit_exceeded","message":"user_rate_limit_exceeded. 用户级限流","type":"rate_limit_exceeded"},"gd_id":"gd-9n0e9ce16t"}';

test('familyOfProvider：搭子系三个马甲归同一族，其他厂商不归', () => {
  for (const p of DAZI_FAMILY.members) assert.equal(familyOfProvider(p), 'dazi', p);
  assert.equal(familyOfProvider('officeace'), 'dazi');
  assert.equal(familyOfProvider('WPS-Lingxi'), 'dazi', '大小写不敏感');
  assert.equal(familyOfProvider('zhipu'), null);
  assert.equal(familyOfProvider('modelscope'), null);
  assert.equal(familyOfProvider(''), null);
});

test('isUpstreamRateLimit：账号级限流认得出，模型级 1305 不算', () => {
  assert.equal(isUpstreamRateLimit(DAZI_429), true);
  assert.equal(isUpstreamRateLimit('搭子账号全部在冷却中，约 39 秒后恢复'), true);
  assert.equal(isUpstreamRateLimit('智谱 1305 该模型当前访问量过大'), false);
  assert.equal(isUpstreamRateLimit('8 requests per minute'), false);
  assert.equal(isUpstreamRateLimit(''), false);
});

test('nextTierOutsideFamily：族内失败直接跳到族外下一档，不逐个马甲试', () => {
  assert.equal(nextTierOutsideFamily(CHAIN, 0, 'dazi'), 1, 'officeace 失败 → modelscope（不同上游）');
  assert.equal(nextTierOutsideFamily(CHAIN, 5, 'dazi'), 7, 'wps-lingxi 失败 → teleagent（族外）');
  assert.equal(nextTierOutsideFamily(CHAIN, 6, 'dazi'), 7, 'dumate 失败 → teleagent');
  assert.equal(nextTierOutsideFamily(CHAIN, 7, 'dazi'), 1, '族尾回绕到族外第一档');
  assert.equal(nextTierOutsideFamily(CHAIN, 1, null), -1, '非族限流不跳');
  assert.equal(nextTierOutsideFamily([], 0, 'dazi'), -1, '空链');
});

test('cooldownFamilyTargets：整族档位全列出来，族外一档不碰', () => {
  const targets = cooldownFamilyTargets(CHAIN, 'dazi');
  assert.deepEqual(targets, [
    'officeace/glm-5.3', 'wps-lingxi/deepseek-v4.1-flash', 'dumate/deepseek-v41-flash'
  ]);
  assert.equal(cooldownFamilyTargets(CHAIN, null).length, 0);
  assert.equal(cooldownFamilyTargets([], 'dazi').length, 0);
});

test('真链路模拟：搭子限流三次不再在马甲里打转', () => {
  let cursor = 0;
  const seen = [];
  for (let i = 0; i < 3; i++) {
    const next = nextTierOutsideFamily(CHAIN, cursor, 'dazi');
    assert.ok(next >= 0, '每次都能找到族外档');
    cursor = next;
    seen.push(CHAIN[cursor].provider);
    // 族外档若仍失败（比如也限流），按普通换档 +1
    cursor = (cursor + 1) % CHAIN.length;
  }
  assert.equal(seen[0], 'modelscope', '第一次就跳出搭子系');
  assert.notEqual(seen[1], 'wps-lingxi', '不再试同上游马甲');
  assert.notEqual(seen[2], 'dumate');
});
