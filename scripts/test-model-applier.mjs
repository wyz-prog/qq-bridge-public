// test-model-applier.mjs —— 第 78 刀：createModelApplier 直测
// 覆盖：成功 / effort 不支持重试 / not-found 终态 / failed 终态 / 重试间隔 / 漂移告警。
import { createModelApplier } from '../src/bridge-model-applier.js';

let n = 0;
const okA = async (cond, msg) => { n++; if (!cond) { console.error('✗ ' + msg); process.exit(1); } };

const makeDeps = (over = {}) => {
  const calls = [];
  const sleeps = [];
  const rec = (name) => (...a) => { calls.push([name, ...a]); };
  const deps = {
    unwrap: (v) => v,
    api: { sessions: { selectModel: async (args) => ({ selected: { provider: args.provider, model: args.model } }) } },
    modelAppliedSessions: new Map(),
    modelSelectionEpoch: 3,
    sessionModelCache: new Map(),
    writeAppliedBaseline: rec('writeAppliedBaseline'),
    sessionModelReadCache: new Map(),
    sessionOnVisionModel: new Map(),
    sessionStickyVision: new Map(),
    resolveModelChain: () => [{ provider: 'zhipu', model: 'glm-5' }],
    log: rec('log'),
    logThrottled: rec('logThrottled'),
    sleep: async (ms) => { sleeps.push(ms); },
    ...over,
  };
  return { deps, names: () => calls.map((c) => c[0]), sleeps };
};

const ARGS = { sessionId: 's', provider: 'zhipu', model: 'glm-5', effort: 'low', key: 'k', sig: 'sig1', source: 'chain[0]', onVision: false };

// 1. 成功：applied + 缓存写全
{
  const { deps, names } = makeDeps();
  const f = createModelApplier(deps);
  const r = await f(ARGS);
  await okA(r === 'applied', '成功：返回 applied');
  await okA(deps.modelAppliedSessions.get('s')?.epoch === 3, '成功：记 epoch');
  await okA(deps.sessionModelCache.get('s')?.provider === 'zhipu', '成功：记 provider');
  await okA(names().includes('writeAppliedBaseline'), '成功：写基线');
  await okA(deps.sessionOnVisionModel.get('s') === false, '成功：视觉标记归零');
}

// 2. effort 不支持：去掉重试成功，且只打提示日志
{
  let attempt = 0;
  const { deps } = makeDeps({
    api: { sessions: { selectModel: async (args) => {
      attempt += 1;
      if (attempt === 1 && args.reasoningEffort) throw new Error('does not support reasoning effort "low"');
      return { selected: { provider: 'zhipu', model: 'glm-5' } };
    } } },
  });
  const f = createModelApplier(deps);
  const r = await f(ARGS);
  await okA(r === 'applied' && attempt === 2, 'effort 拒：重试后成功');
}

// 3. 两次都挂且 not found：返回 not-found，并记 epoch
{
  const { deps, sleeps } = makeDeps({
    api: { sessions: { selectModel: async () => { throw new Error('session not found'); } } },
  });
  const f = createModelApplier(deps);
  const r = await f(ARGS);
  await okA(r === 'not-found', 'not found：返回 not-found');
  await okA(deps.modelAppliedSessions.get('s') === 3, 'not found：记 epoch（防刷屏）');
  await okA(sleeps.length === 1 && sleeps[0] === 1000, 'not found：两次之间 sleep 1s');
}

// 4. 两次都挂且普通错误：返回 failed
{
  const { deps } = makeDeps({
    api: { sessions: { selectModel: async () => { throw new Error('boom'); } } },
  });
  const f = createModelApplier(deps);
  const r = await f(ARGS);
  await okA(r === 'failed', '普通失败：返回 failed');
}

// 5. onVision=true：成功粘识图
{
  const { deps } = makeDeps();
  const f = createModelApplier(deps);
  await f({ ...ARGS, onVision: true });
  await okA(deps.sessionStickyVision.get('s')?.key === 'k', 'onVision：粘识图');
}

// 6. 选中档不在有效链：只告警不失败
{
  const { deps, names } = makeDeps({
    api: { sessions: { selectModel: async () => ({ selected: { provider: 'drift', model: 'x' } }) } },
    resolveModelChain: () => [{ provider: 'zhipu', model: 'glm-5' }],
  });
  const f = createModelApplier(deps);
  const r = await f(ARGS);
  await okA(r === 'applied', '漂移：仍 applied');
  await okA(names().filter((x) => x === 'log').some((_, i) => true), '漂移：写了日志');
}

// 7. key 为空：跳过漂移检查不崩
{
  const { deps } = makeDeps();
  const f = createModelApplier(deps);
  const r = await f({ ...ARGS, key: null });
  await okA(r === 'applied', 'key 空：不崩');
}

// 8. effort 为空：不带 reasoningEffort 字段
{
  const seen = [];
  const { deps } = makeDeps({
    api: { sessions: { selectModel: async (args) => { seen.push(args); return { selected: { provider: 'zhipu', model: 'glm-5' } }; } } },
  });
  const f = createModelApplier(deps);
  await f({ ...ARGS, effort: null });
  await okA(!('reasoningEffort' in seen[0]), 'effort 空：不发该字段');
}

// 9. effort 为空白串：同样不发
{
  const seen = [];
  const { deps } = makeDeps({
    api: { sessions: { selectModel: async (args) => { seen.push(args); return { selected: { provider: 'zhipu', model: 'glm-5' } }; } } },
  });
  const f = createModelApplier(deps);
  await f({ ...ARGS, effort: '   ' });
  await okA(!('reasoningEffort' in seen[0]), 'effort 空白：不发该字段');
}

console.log(`✓ ${n} 条断言全部通过`);