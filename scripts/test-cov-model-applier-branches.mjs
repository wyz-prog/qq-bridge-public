// 模型应用器分支直测：把 createModelApplier 内部 5 条失败/重试分支逐一钉住。
// 基线缺口（CI 实测 行 70.8% / 函数 75%）：44-47 直连档早退、107-111 effort 重试、
// 117-125 model-unavailable 拉黑（含网关豁免）、130-135 not-found 终态、84-97 链漂移告警。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createModelApplier } from '../src/bridge-model-applier.js';

function makeSink() {
  const events = [];
  const sink = {
    events,
    unwrap: (v) => v,
    modelSelectionEpoch: 7,
    modelAppliedSessions: new Map(),
    sessionModelCache: new Map(),
    sessionModelReadCache: new Map(),
    sessionOnVisionModel: new Map(),
    sessionStickyVision: new Map(),
    writeAppliedBaseline: (...a) => events.push(['baseline', ...a]),
    log: (m) => events.push(['log', String(m)]),
    logThrottled: (k, ms, m) => events.push(['throttled', k, String(m)]),
    sleep: async () => {},
  };
  return sink;
}

function build({ api, chain = ['a/x'], isGateway = () => false, sink = makeSink() }) {
  const deps = {
    ...sink,
    api,
    resolveModelChain: () => chain.map((s) => {
      const [provider, model] = s.split('/');
      return { provider, model };
    }),
  };
  // isGateway === null 表示「不注入该依赖」，用于钉住内置 fallback（不传时按非网关处理）。
  if (isGateway !== null) deps.isGatewayChainTier = isGateway;
  const apply = createModelApplier(deps);
  return { apply, sink };
}

const arg = (over = {}) => ({ sessionId: 's1', provider: 'a', model: 'x', effort: null, key: 'private', sig: 'sig1', source: 'default', onVision: false, ...over });

test('成功应用：写缓存、清视觉标记、onVision 写粘性档', async () => {
  const calls = [];
  const sink = makeSink();
  sink.sessionModelReadCache.set('s1', 1);
  sink.sessionOnVisionModel.set('s1', true);
  const { apply } = build({
    sink,
    api: { sessions: { selectModel: async (a) => { calls.push(a); return { selected: { provider: 'a', model: 'x', reasoningEffort: 'low' } }; } } },
  });
  const r = await apply(arg({ effort: 'low', onVision: true }));
  assert.equal(r, 'applied');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].reasoningEffort, 'low');
  assert.ok(sink.modelAppliedSessions.has('s1'), '应记已应用');
  assert.equal(sink.sessionModelCache.get('s1').model, 'x');
  assert.equal(sink.sessionOnVisionModel.get('s1'), false, '视觉标记必须归零');
  assert.ok(sink.sessionStickyVision.has('s1'), 'onVision 应写粘性档');
  assert.equal(sink.sessionModelReadCache.has('s1'), false, '读缓存应清掉');
});

test('effort 为空时不带 reasoningEffort 字段', async () => {
  const calls = [];
  const { apply } = build({ api: { sessions: { selectModel: async (a) => { calls.push(a); return { selected: { provider: 'a', model: 'x' } }; } } } });
  await apply(arg({ effort: '   ' }));
  assert.equal('reasoningEffort' in calls[0], false, '空白 effort 不该带字段');
});

test('桥侧直连档入口即拦：不调 API、不打冷却', async () => {
  const calls = [];
  const { apply, sink } = build({ api: { sessions: { selectModel: async (a) => { calls.push(a); return {}; } } } });
  const r = await apply(arg({ provider: 'loomy-direct', model: 'glm' }));
  assert.equal(r, 'failed');
  assert.equal(calls.length, 0, '直连档不该烧一轮');
  assert.ok(sink.events.some((e) => e[0] === 'log' && /桥侧直连档/.test(e[1])));
});

test('effort 不被支持：去掉 effort 再试一次后成功', async () => {
  let n = 0;
  const calls = [];
  const { apply } = build({
    api: { sessions: { selectModel: async (a) => { n += 1; calls.push(a); if (n === 1) throw new Error('session/model-unavailable: does not support reasoning effort "low"'); return { selected: { provider: 'a', model: 'x' } }; } } },
  });
  const r = await apply(arg({ effort: 'low' }));
  assert.equal(r, 'applied');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].reasoningEffort, 'low');
  assert.equal('reasoningEffort' in calls[1], false, '重试时不该再带 effort');
});

test('model-unavailable 非网关档：按住 10 分钟并回 failed', async () => {
  const { apply, sink } = build({
    api: { sessions: { selectModel: async () => { throw new Error('session/model-unavailable: Select an available model before sending'); } } },
  });
  const r = await apply(arg());
  assert.equal(r, 'failed');
  assert.ok(sink.events.some((e) => e[0] === 'log' && /按住 10 分钟/.test(e[1])));
  assert.ok(sink.events.some((e) => e[0] === 'throttled'), '应写一条节流日志');
});

test('model-unavailable 网关别名：不按单档拉黑', async () => {
  const { apply, sink } = build({
    isGateway: () => true,
    api: { sessions: { selectModel: async () => { throw new Error('session/model-unavailable: nope'); } } },
  });
  const r = await apply(arg());
  assert.equal(r, 'failed');
  assert.ok(sink.events.some((e) => e[0] === 'log' && /网关别名/.test(e[1])));
});

test('两次都 not-found：记 epoch 并回 not-found', async () => {
  const { apply, sink } = build({
    api: { sessions: { selectModel: async () => { throw new Error('session/not-found: no such session'); } } },
  });
  const r = await apply(arg());
  assert.equal(r, 'not-found');
  assert.equal(sink.modelAppliedSessions.get('s1'), 7, '应记 epoch 防刷屏');
});

test('选中档不在有效链：打配置漂移告警；-vision 孪生豁免', async () => {
  const sink1 = makeSink();
  const { apply: apply1 } = build({
    sink: sink1,
    chain: ['b/y'],
    api: { sessions: { selectModel: async () => ({ selected: { provider: 'a', model: 'x' } }) } },
  });
  await apply1(arg());
  assert.ok(sink1.events.some((e) => e[0] === 'log' && /配置漂移/.test(e[1])), '不在链里应告警');

  const sink2 = makeSink();
  const { apply: apply2 } = build({
    sink: sink2,
    chain: ['b/y'],
    api: { sessions: { selectModel: async () => ({ selected: { provider: 'a-vision', model: 'x' } }) } },
  });
  await apply2(arg());
  assert.equal(sink2.events.some((e) => e[0] === 'log' && /配置漂移/.test(e[1])), false, '识图孪生档应豁免');
});

test('key 为空时跳过链校验；普通错误回 failed', async () => {
  const { apply, sink } = build({
    api: { sessions: { selectModel: async () => { throw new Error('boom'); } } },
  });
  const r = await apply(arg({ key: '' }));
  assert.equal(r, 'failed');
  assert.equal(sink.events.some((e) => e[0] === 'log' && /配置漂移/.test(e[1])), false);
});

test('未注入网关判定时按非网关处理（内置 fallback 生效）', async () => {
  const { apply, sink } = build({
    isGateway: null,
    api: { sessions: { selectModel: async () => { throw new Error('session/model-unavailable: nope'); } } },
  });
  const r = await apply(arg());
  assert.equal(r, 'failed');
  assert.ok(sink.events.some((e) => e[0] === 'log' && /按住 10 分钟/.test(e[1])), '未注入时应按非网关拉黑');
});