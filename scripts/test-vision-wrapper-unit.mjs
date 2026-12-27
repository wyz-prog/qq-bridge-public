// test-vision-wrapper-unit.mjs —— 第 77 刀：createVisionWrapperApplier 直测
// 覆盖：无孪生 / 成功勾选 / effort 被拒重试 / route 缺失记否定缓存 / 偶发失败不记缓存。
import { createVisionWrapperApplier } from '../src/bridge-vision-wrapper.js';

let n = 0;
const okA = async (cond, msg) => { n++; if (!cond) { console.error('✗ ' + msg); process.exit(1); } };

const makeDeps = (over = {}) => {
  const calls = [];
  const rec = (name) => (...a) => { calls.push([name, ...a]); };
  const deps = {
    visionWrapperFor: () => 'kilo-auto',
    unwrap: (v) => v,
    api: { sessions: { selectModel: async () => ({ selected: { provider: 'kilo-auto', model: 'kilo-auto' } }) } },
    modelAppliedSessions: new Map(),
    modelSelectionEpoch: 7,
    sessionModelCache: new Map(),
    writeAppliedBaseline: rec('writeAppliedBaseline'),
    sessionModelReadCache: new Map(),
    sessionOnVisionModel: new Map(),
    sessionStickyVision: new Map(),
    log: rec('log'),
    logThrottled: rec('logThrottled'),
    VISION_TWIN_MISSING: new Set(),
    ...over,
  };
  return { deps, names: () => calls.map((c) => c[0]) };
};

const ARGS = { sessionId: 's', picked: {}, provider: 'zhipu', model: 'glm-5', effort: 'high', needVision: true, key: 'k', sig: 'sig1' };

// 1. 无孪生：直接 null 不调用 api
{
  let apiCalls = 0;
  const { deps } = makeDeps({ visionWrapperFor: () => null, api: { sessions: { selectModel: async () => { apiCalls++; } } } });
  const f = createVisionWrapperApplier(deps);
  const r = await f(ARGS);
  await okA(r === null && apiCalls === 0, '无孪生：返回 null 且不调 api');
}

// 2. 成功：applied + 三个缓存都写
{
  const { deps, names } = makeDeps();
  const f = createVisionWrapperApplier(deps);
  const r = await f(ARGS);
  await okA(r === 'applied', '成功：返回 applied');
  await okA(deps.modelAppliedSessions.get('s')?.epoch === 7, '成功：记 applied epoch');
  await okA(deps.sessionModelCache.get('s')?.actualProvider === 'kilo-auto', '成功：记真实 provider');
  await okA(deps.sessionStickyVision.get('s')?.key === 'k', '成功：needVision 时粘识图');
  await okA(names().includes('writeAppliedBaseline'), '成功：写基线');
  await okA(deps.sessionOnVisionModel.get('s') === false, '成功：标记不在视觉档');
}

// 3. effort 被拒一次：去掉 effort 重试成功
{
  let attempt = 0;
  const { deps } = makeDeps({
    api: { sessions: { selectModel: async (args) => {
      attempt++;
      if (attempt === 1 && args.reasoningEffort) throw new Error('this model does not support reasoning effort');
      return { selected: { provider: 'kilo-auto', model: 'kilo-auto' } };
    } } },
  });
  const f = createVisionWrapperApplier(deps);
  const r = await f(ARGS);
  await okA(r === 'applied' && attempt === 2, 'effort 拒：重试后成功');
}

// 4. route 缺失：记 VISION_TWIN_MISSING 并返回 null
{
  const { deps, names } = makeDeps({ api: { sessions: { selectModel: async () => { throw new Error('route kilo-auto not registered'); } } } });
  const f = createVisionWrapperApplier(deps);
  const r = await f(ARGS);
  await okA(r === null, 'route 缺失：返回 null');
  await okA(deps.VISION_TWIN_MISSING.has('zhipu/glm-5'), 'route 缺失：记否定缓存');
  await okA(names().includes('logThrottled'), 'route 缺失：写节流日志');
}

// 5. 偶发失败（会话忙）：不记否定缓存
{
  const { deps } = makeDeps({ api: { sessions: { selectModel: async () => { throw new Error('session is busy'); } } } });
  const f = createVisionWrapperApplier(deps);
  const r = await f(ARGS);
  await okA(r === null, '偶发失败：返回 null');
  await okA(deps.VISION_TWIN_MISSING.size === 0, '偶发失败：不记否定缓存');
}

// 6. 已记过的缺失不重复报日志
{
  const { deps, names } = makeDeps({ api: { sessions: { selectModel: async () => { throw new Error('no such model'); } } } });
  deps.VISION_TWIN_MISSING.add('zhipu/glm-5');
  const f = createVisionWrapperApplier(deps);
  await f(ARGS);
  await okA(names().filter((x) => x === 'log').length === 0, '已记缺失：不重复 log');
}

// 7. needVision=false：成功也不粘识图
{
  const { deps } = makeDeps();
  const f = createVisionWrapperApplier(deps);
  await f({ ...ARGS, needVision: false });
  await okA(deps.sessionStickyVision.size === 0, 'needVision=false：不粘识图');
}

// 8. effort 为空：不满足 wrapperEffort != null，不重试，只试一次
{
  let calls = 0;
  const { deps } = makeDeps({ api: { sessions: { selectModel: async () => { calls++; throw new Error('does not support reasoning effort'); } } } });
  const f = createVisionWrapperApplier(deps);
  const r = await f({ ...ARGS, effort: null });
  await okA(r === null && calls === 1, 'effort 空：不重试，只试一次');
}

console.log(`✓ ${n} 条断言全部通过`);