// bridge-state.js 的守卫测试（2026-12-15 第五刀）。
//
// 这个模块全是状态容器，没有逻辑可测 —— 能测的只有「约定」：
//   1. 导出的每个东西都必须是 Map/Set（谁往里塞了个普通对象，说明搬错了）；
//   2. 导出名单是固定的 63 个（新增/删除都该是有意识的行为，不该悄悄发生）；
//   3. 跨模块共享的是同一个实例（这是整套搬迁成立的前提）。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as state from '../src/bridge-state.js';

const EXPECTED = [
  'collectors', 'queued', 'pending', 'lastSendFailed', 'turnGates', 'recentSendLedger',
  'inboundShield', 'capacityRetryState', 'codeartsConcurrencyWaits', 'compactQuotaStreak',
  'modelAppliedSessions', 'sessionModelCache', 'promotionBalanceSamples', 'modelChainCursor',
  'modelChainDemotedAt', 'modelChainCapFails', 'modelFailureCooldown', 'modelTierFailAt',
  'modelTierQuarantine', 'tierQuotaStrikes', 'modelProviderQuarantine', 'modelTierCooldown',
  'tierThrottleStreak', 'gwProviderInflight', 'gwProviderRpm', 'gwRetryStats', 'pluginProxySessions',
  'pluginProxyWaiters', 'modelTierFailLog', 'recentTierFailKeys', 'tierHealth', 'smartLastSwitchAt',
  'promptOverflowStreak', 'promptOverflowAscendAt', 'sessionModelReadCache', 'tierCapPenalty',
  'providerCapPenalty', 'concurrencyMovedAt', 'rateMovedAt', 'keyContextCache', 'windowShrinkRotatedAt',
  'compactionRotatedAt', 'pendingRotateOnTurnStart', 'tailRewindAt', 'allFailStreak', 'allFailTimers',
  'sessionOnVisionModel', 'visionBorrowed', 'sessionStickyVision', 'messageMediaStore', 'seenForwardIds',
  'lastSpeakerQq', 'inboundSeen', 'socialV2CheckReported', 'initialPrompts', 'staleUnreadWakeAt',
  'desktopEventSeen', 'privateTurnWatchdog', 'groupMemberNameCache', 'groupMemberIdsCache',
  'groupAtMembersCache', 'replyInfoCache', 'pendingWakeLogState',
  // 2026-12-22 补：两个都是有意加的导出（见 src/bridge-state.js L294~L301 的注释），
  // 名单没跟上，测试就一直红着没人管——这就是「写死数量」型测试的典型腐化。
  'S', 'TIMER_WAKE_REASONS',
];

// 唯一允许的非容器导出：S 是 main() 顶层作用域的单一状态对象，按设计就是 plain object。
const NON_CONTAINER = new Set(['S']);

test('导出名单与约定一致（变了就打印差集，照着同步 EXPECTED）', () => {
  const actual = Object.keys(state).sort();
  const expected = [...EXPECTED].sort();
  const extra = actual.filter((x) => !expected.includes(x));
  const missing = expected.filter((x) => !actual.includes(x));
  assert.deepEqual(
    { count: actual.length, extra, missing },
    { count: expected.length, extra: [], missing: [] },
    `导出名单变了：多出 ${JSON.stringify(extra)}，缺失 ${JSON.stringify(missing)}。`
      + '确认是有意改动后，把名字加/删进 EXPECTED（新增非 Map/Set 的导出还要进 NON_CONTAINER）',
  );
});

test('每个导出都是 Map 或 Set（S 除外），没有混进普通对象', () => {
  for (const name of EXPECTED) {
    if (NON_CONTAINER.has(name)) continue;
    const v = state[name];
    assert.ok(v instanceof Map || v instanceof Set, `${name} 不是容器：${Object.prototype.toString.call(v)}`);
  }
});

test('跨模块是同一个实例：两次 import 拿到同一个对象', async () => {
  const again = await import('../src/bridge-state.js');
  assert.equal(again.pending, state.pending);
  // 在一处写、在另一处读，是这套搬迁成立的前提
  again.pending.set('__probe__', 1);
  assert.equal(state.pending.get('__probe__'), 1);
  state.pending.delete('__probe__');
});

test('容器可正常增删（没有意外的 freeze）', () => {
  assert.equal(Object.isFrozen(state.pending), false);
  const m = state.modelTierQuarantine;
  m.set('k', { at: 1 });
  assert.deepEqual(m.get('k'), { at: 1 });
  m.delete('k');
});