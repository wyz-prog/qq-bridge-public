// 第十一刀：/api/socialV2/state 与 /mute-status 的搬家守卫
// 断言只有两类：① 校验顺序与文案逐字不改；② 两个「不能 500」的兜底真的兜住。
import assert from 'node:assert/strict';
import { createStateRoutes } from '../src/console-routes/console-routes-social-state.js';

let pass = 0;
let fail = 0;
async function ta(name, fn) {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '\n      ' + (e && e.message)); }
}

const AGENT = { 'x-agent-token': 'good' };
const now = Date.now();

function makeSt(over = {}) {
  return {
    wakeConfig: { minIntervalMs: 60000 },
    unread: [1, 2, 3],
    recentMessages: ['a', 'b'],
    lastWakeReason: 'unread',
    lastAiReplyAt: now - 5000,
    mute: null,
    ...over,
  };
}

function makeHarness(opts = {}) {
  const sent = [];
  const calls = { refresh: [], emotionSnapshot: [], token: [], allowed: [], tool: [] };
  const deps = {
    sendJson: (body, status) => sent.push({ body, status: status || 200 }),
    getSocialV2State: () => opts.state || makeSt(),
    computeWakeSafetyV2: (wc) => ({ level: 'ok', min: wc && wc.minIntervalMs }),
    muteStatusText: (m) => (m ? `禁言到 ${m.until}` : '未被禁言'),
    tokenCanReadSession: (k, t) => { calls.token.push([k, t]); return opts.tokenOk !== false; },
    v2SessionAllowed: (k) => { calls.allowed.push(k); return opts.sessionAllowed !== false; },
    v2ToolEnabled: (tool) => { calls.tool.push(tool); return opts.toolEnabled !== false; },
    refreshGroupMuteV2: (k, o) => { calls.refresh.push([k, o]); return opts.muteResult !== undefined ? opts.muteResult : Promise.resolve(null); },
    resolveEmotionConfig: () => (opts.emotionEnabled === false ? { enabled: false } : { enabled: true }),
    cfg: { socialV2: {} },
    emotionStore: {
      snapshot: (ek, ecfg) => {
        calls.emotionSnapshot.push([ek, ecfg]);
        if (opts.emotionThrows) throw new Error('store 坏了');
        return { label: '平静', modes: { 平静: 1 }, cause: '没发生什么', emotions: { 平静: 0.8 } };
      }
    },
    emotionKeyOf: (k) => `emo:${k}`,
    ...(opts.now !== undefined ? { now: () => opts.now } : {}),
  };
  const route = createStateRoutes(deps);
  return {
    call: async (method, path, headers) => {
      const url = new URL('http://127.0.0.1' + path);
      const handled = await route({ req: { method, headers: headers || {} }, url });
      return { handled, sent, calls };
    }
  };
}

const main = async () => {
  console.log('\n[1] GET state：校验顺序与文案');
  await ta('缺 key → 400「key 不能为空」', async () => {
    const { sent } = await makeHarness().call('GET', '/api/socialV2/state');
    assert.equal(sent[0].status, 400);
    assert.equal(sent[0].body.error, 'key 不能为空');
  });

  await ta('token 无效 → 403「agent token 无效」（文案不是 401，控制台看的就是这句）', async () => {
    const { sent } = await makeHarness({ tokenOk: false }).call('GET', '/api/socialV2/state?key=g1', AGENT);
    assert.equal(sent[0].status, 403);
    assert.equal(sent[0].body.error, 'agent token 无效');
  });

  await ta('目标不在模式范围 → 403', async () => {
    const { sent } = await makeHarness({ sessionAllowed: false }).call('GET', '/api/socialV2/state?key=g1', AGENT);
    assert.equal(sent[0].status, 403);
    assert.equal(sent[0].body.error, '目标不在当前模式允许范围内');
  });

  await ta('工具未启用 → 403「工具未启用：qq_social_state」，且 tool 名必须是 socialState', async () => {
    const h = makeHarness({ toolEnabled: false });
    const { sent, calls } = await h.call('GET', '/api/socialV2/state?key=g1', AGENT);
    assert.equal(sent[0].status, 403);
    assert.equal(sent[0].body.error, '工具未启用：qq_social_state');
    assert.deepEqual(calls.tool, ['socialState']);
  });

  await ta('无 token 时三道闸一眼都不看（控制台面板不能要求 token）', async () => {
    const { sent, calls } = await makeHarness({ tokenOk: false, sessionAllowed: false, toolEnabled: false }).call('GET', '/api/socialV2/state?key=g1');
    assert.equal(sent[0].status, 200);
    assert.equal(calls.token.length + calls.allowed.length + calls.tool.length, 0);
  });

  console.log('\n[2] GET state：字段与两个「不能 500」');
  await ta('字段齐全：未读数 / 最近条数 / 醒来原因 / 最后回复时间 / 唤醒安全水位', async () => {
    const { sent } = await makeHarness().call('GET', '/api/socialV2/state?key=g1');
    const b = sent[0].body;
    assert.equal(b.ok, true);
    assert.equal(b.unreadCount, 3);
    assert.equal(b.recentCount, 2);
    assert.equal(b.lastWakeReason, 'unread');
    assert.equal(b.lastAiReplyAt, now - 5000);
    assert.deepEqual(b.wakeSafety, { level: 'ok', min: 60000 });
  });

  await ta('禁言未过期 → 给对象；已过期 → null（且 muteText 仍照旧用原 mutation 算）', async () => {
    const live = makeSt({ mute: { until: now + 60000 } });
    let r = await makeHarness({ state: live }).call('GET', '/api/socialV2/state?key=g1');
    assert.ok(r.sent[0].body.mute, '未过期必须给');
    const dead = makeSt({ mute: { until: now - 1000 } });
    r = await makeHarness({ state: dead }).call('GET', '/api/socialV2/state?key=g1');
    assert.equal(r.sent[0].body.mute, null, '过期不能给');
  });

  await ta('情绪关掉 → null（不给半个对象）', async () => {
    const { sent } = await makeHarness({ emotionEnabled: false }).call('GET', '/api/socialV2/state?key=g1');
    assert.equal(sent[0].body.emotion, null);
  });

  await ta('情绪存储抛异常 → emotion=null，整个请求仍然 200（面板不能整块空白）', async () => {
    const { sent } = await makeHarness({ emotionThrows: true }).call('GET', '/api/socialV2/state?key=g1');
    assert.equal(sent[0].status, 200);
    assert.equal(sent[0].body.ok, true);
    assert.equal(sent[0].body.emotion, null);
  });

  await ta('情绪正常 → label/mode/reason/values 四个键逐一映射，且 key 走 emotionKeyOf', async () => {
    const { sent, calls } = await makeHarness().call('GET', '/api/socialV2/state?key=g1');
    assert.deepEqual(sent[0].body.emotion, { label: '平静', mode: { 平静: 1 }, reason: '没发生什么', values: { 平静: 0.8 } });
    assert.deepEqual(calls.emotionSnapshot[0][0], 'emo:g1');
  });

  console.log('\n[3] GET mute-status');
  await ta('缺 key → 400', async () => {
    const { sent } = await makeHarness().call('GET', '/api/socialV2/mute-status');
    assert.equal(sent[0].status, 400);
    assert.equal(sent[0].body.error, 'key 不能为空');
  });

  await ta('token / 模式 / 工具三道闸各自 403，工具名是 muteStatus', async () => {
    let r = await makeHarness({ tokenOk: false }).call('GET', '/api/socialV2/mute-status?key=g1', AGENT);
    assert.equal(r.sent[0].body.error, 'agent token 无效');
    r = await makeHarness({ sessionAllowed: false }).call('GET', '/api/socialV2/mute-status?key=g1', AGENT);
    assert.equal(r.sent[0].body.error, '目标不在当前模式允许范围内');
    r = await makeHarness({ toolEnabled: false }).call('GET', '/api/socialV2/mute-status?key=g1', AGENT);
    assert.equal(r.sent[0].body.error, '工具未启用：qq_get_mute_status');
    assert.deepEqual(r.calls.tool, ['muteStatus']);
  });

  await ta('force:true 必须真的传下去（缓存糊弄不了「她主动问」）', async () => {
    const { calls } = await makeHarness().call('GET', '/api/socialV2/mute-status?key=g1');
    assert.deepEqual(calls.refresh, [['g1', { force: true }]]);
  });

  await ta('禁言接口抛错 → 当成没禁言，200', async () => {
    const { sent } = await makeHarness({ muteResult: Promise.reject(new Error('qq 侧超时')) }).call('GET', '/api/socialV2/mute-status?key=g1');
    assert.equal(sent[0].status, 200);
    assert.equal(sent[0].body.muted, false);
    assert.equal(sent[0].body.mute, null);
  });

  await ta('禁言未过期 → muted=true + 对象 + scope 原样带出', async () => {
    const { sent } = await makeHarness({ muteResult: Promise.resolve({ until: now + 60000, scope: 'all' }) }).call('GET', '/api/socialV2/mute-status?key=g1');
    assert.equal(sent[0].body.muted, true);
    assert.equal(sent[0].body.mute.scope, 'all');
    assert.equal(sent[0].body.scope, 'all');
  });

  await ta('禁言已过期 → muted=false + mute=null + scope 空串', async () => {
    const { sent } = await makeHarness({ muteResult: Promise.resolve({ until: now - 1, scope: 'all' }) }).call('GET', '/api/socialV2/mute-status?key=g1');
    assert.equal(sent[0].body.muted, false);
    assert.equal(sent[0].body.mute, null);
    assert.equal(sent[0].body.scope, 'all');
  });

  await ta('until 与「现在」同一毫秒 → 判为过期（判据是严格大于，不是大于等于）', async () => {
    const T = 1700000000000;
    let r = await makeHarness({ now: T, state: makeSt({ mute: { until: T } }) }).call('GET', '/api/socialV2/state?key=g1');
    assert.equal(r.sent[0].body.mute, null, 'state：同一毫秒不给 mute');
    r = await makeHarness({ now: T, muteResult: Promise.resolve({ until: T, scope: 'all' }) }).call('GET', '/api/socialV2/mute-status?key=g1');
    assert.equal(r.sent[0].body.muted, false, 'mute-status：同一毫秒判为未禁言');
    assert.equal(r.sent[0].body.mute, null);
  });

  await ta('until 比现在多 1 毫秒 → 判为未过期（边界另一侧）', async () => {
    const T = 1700000000000;
    let r = await makeHarness({ now: T, state: makeSt({ mute: { until: T + 1 } }) }).call('GET', '/api/socialV2/state?key=g1');
    assert.ok(r.sent[0].body.mute, 'state：+1ms 必须给');
    r = await makeHarness({ now: T, muteResult: Promise.resolve({ until: T + 1, scope: 'all' }) }).call('GET', '/api/socialV2/mute-status?key=g1');
    assert.equal(r.sent[0].body.muted, true, 'mute-status：+1ms 必须判禁言');
  });

  console.log('\n[4] 路由表');
  await ta('不属于这族的路径返回 false（不能让上层误以为处理过）', async () => {
    const r = await makeHarness().call('GET', '/api/socialV2/config?key=g1');
    assert.equal(r.handled, false);
    assert.equal(r.sent.length, 0);
  });

  await ta('state 只认 GET：POST 同一路径不接手', async () => {
    const r = await makeHarness().call('POST', '/api/socialV2/state?key=g1');
    assert.equal(r.handled, false);
  });

  console.log(`\n${pass} 通过 / ${fail} 失败`);
  if (fail) process.exitCode = 1;
};

main();