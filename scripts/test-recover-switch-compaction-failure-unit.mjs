// bridge-recover-switch-compaction-failure.js 直测：四类分支逐条钉死。
import assert from 'node:assert/strict';
import { createRecoverSwitchCompactionFailure } from '../src/bridge-recover-switch-compaction-failure.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

function mk(over = {}) {
  const calls = { save: 0, bump: 0, ensure: [], throttled: [], logs: [], retry: 0, reset: 0 };
  const deps = {
    modelTierFailAt: new Map(),
    modelChainCursor: new Map(),
    modelChainDemotedAt: new Map(),
    modelAppliedSessions: new Set(['s1']),
    log: (m) => calls.logs.push(m),
    logThrottled: (k, ms, m) => calls.throttled.push(m),
    currentContextTokens: () => 0,
    pickBiggerWindowTier: () => null,
    clampKindCeiling: (k, i) => i,
    resolveModelChain: () => [{ provider: 'p2', model: 'm2' }],
    ensureChatModel: async (sid, key) => { calls.ensure.push([sid, key]); },
    scheduleCapacityRetry: () => { calls.retry += 1; return 120; },
    recoverPromptOverflow: () => { calls.reset += 1; return true; },
    saveModelChainState: () => { calls.save += 1; },
    bumpModelSelectionEpoch: () => { calls.bump += 1; },
    ...over,
  };
  return { fn: createRecoverSwitchCompactionFailure(deps), deps, calls };
}

ok('摘要不比原文小 → 判良性，不升档不换本子');
{
  const { fn, deps, calls } = mk();
  const r = fn('group:1', 's1', 'summary is not smaller than the shadowed content (481>=481)');
  assert.equal(r, false);
  assert.equal(deps.modelTierFailAt.size, 0);
  assert.equal(calls.reset, 0);
  assert.ok(calls.throttled.some((m) => /摘要不比原文小/.test(m)));
}

ok('有更大窗口档 → 升档并重试，清掉该会话模型缓存');
{
  const { fn, deps, calls } = mk({ pickBiggerWindowTier: () => ({ index: 2, provider: 'p2', model: 'm2', window: 200000 }) });
  const r = fn('group:1', 's1', 'Cannot switch to model-x: context overflow');
  assert.equal(r, true);
  assert.equal(deps.modelTierFailAt.has('model-x'), true);
  assert.equal(deps.modelChainCursor.get('group:1'), 2);
  assert.equal(deps.modelChainDemotedAt.has('group:1'), true);
  assert.equal(calls.save, 1);
  assert.equal(calls.bump, 1);
  assert.equal(deps.modelAppliedSessions.has('s1'), false);
  assert.deepEqual(calls.ensure, [['s1', 'group:1']]);
  assert.equal(calls.retry, 1);
}

ok('无更大档且 ctx>0 → 静默换新会话');
{
  const { fn, calls } = mk({ currentContextTokens: () => 1000 });
  const r = fn('group:1', '', 'boom');
  assert.equal(r, true);
  assert.equal(calls.reset, 1);
  assert.ok(calls.throttled.some((m) => /静默换新会话/.test(m)));
}

ok('无更大档且 ctx=0 → 保持原模型、不隔离任何档');
{
  const { fn, deps, calls } = mk({ currentContextTokens: () => 0 });
  const r = fn('group:1', null, 'Cannot switch to z');
  assert.equal(r, false);
  assert.equal(calls.reset, 0);
  assert.equal(deps.modelTierFailAt.has('z'), true);
  assert.ok(calls.throttled.some((m) => /已无更大窗口档/.test(m)));
}

console.log(`\n${n} 条全绿`);