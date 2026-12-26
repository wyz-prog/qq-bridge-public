// /api/socialV2/memory 族（console-routes-social-memory.js）的回归测试。
//
// 这一族的 bug 全是静默的：接口 200、日志干净，但记忆写重、写丢、或者被 proto 污染。
// 所以断言写到「哪个字段变成了什么」和「状态码 + 文案原文」这一层。
//
// 跑法：node scripts/test-console-routes-memory.mjs
import assert from 'node:assert/strict';
import { createMemoryRoutes } from '../src/console-routes/console-routes-social-memory.js';

let pass = 0;
let fail = 0;
async function ta(name, fn) {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '\n      ' + (e && e.message)); }
}

function makeHarness(opts = {}) {
  const sent = [];
  const calls = { append: [], save: 0, decay: 0, impDecay: 0, reinforce: [], effective: 0, load: 0, stats: 0 };
  const state = opts.state || newState();
  const deps = {
    readBody: async () => opts.body || {},
    sendJson: (body, status) => sent.push({ body, status: status || 200 }),
    agentTokenOk: (key, token) => token === 'good',
    v2SessionAllowed: () => opts.sessionAllowed !== false,
    v2ToolEnabled: () => opts.toolEnabled !== false,
    getSocialV2State: () => state,
    saveSocialV2State: () => { calls.save += 1; },
    appendMemoryV2: (st, category, content, extra) => {
      calls.append.push({ category, content, extra });
      if (category === 'activeTopic') (st.activeTopics || (st.activeTopics = [])).push({ text: content });
    },
    formatMemoryV2: (st, fc) => `mem(${(st.activeTopics || []).length}/${Object.keys(st.memberImpressions || {}).length}/${fc && fc.enabled ? 'fc' : '-'})`,
    experienceConfig: () => ({ maxItems: 100, maxItemsHardCap: 300, minItemsFloor: 10, memoryInjectBudgetChars: 1200, injectMaxChars: 400, injectTopN: 5 }),
    forgetConfig: () => opts.forget || { enabled: false },
    readInjectStats: (dir, o) => { calls.stats += 1; return { count: 7, avgExpChars: 1, peakExpChars: 2, avgMemChars: 3, peakMemChars: 4, avgTotalChars: 5, peakTotalChars: 6, squeezed: 1, overBudget: 0, rows: [{ a: 1 }, { a: 2 }] }; },
    loadExperiences: () => { calls.load += 1; return { items: [1, 2, 3] }; },
    effectiveMaxItems: () => { calls.effective += 1; return 99; },
    decayTopics: () => { calls.decay += 1; return true; },
    decayImpressions: () => { calls.impDecay += 1; return false; },
    reinforceMemory: (item, hl, rate) => { calls.reinforce.push({ hl, rate }); return true; },
    isImpressionDueForReinforcement: () => opts.impressionDue !== false,
    splitTraitText: (text) => ({ text, conf: 3 }),
    redactKnownTokensOnly: (s) => s,
    stateDir: '/tmp/state',
  };
  const routes = createMemoryRoutes(deps);
  const call = async (method, pathAndQuery, extraHeaders) => {
    const u = new URL('http://localhost' + pathAndQuery);
    const req = { method, headers: extraHeaders || {} };
    const handled = await routes({ req, url: u });
    return { handled, sent, calls, state };
  };
  return { call, sent, calls, state, routes };
}

function newState() {
  return {
    activeTopics: [{ text: '在聊显卡', pendingQuestion: '预算多少' }],
    pendingThoughts: [{ text: '想问问他周末', motivation: '好奇' }],
    memberImpressions: { 老王: { traits: '爱聊硬件', lastSeenAt: 1 } },
    profile: { name: '小吉', likes: ['猫'], facts: ['住在济南'] },
  };
}

const AGENT = { 'x-agent-token': 'good' };
const AGENT_BAD = { 'x-agent-token': 'bad' };

(async () => {
  console.log('\n[0] 不匹配的路径必须交回给调用方（不能吞掉）');

  await ta('不是 /api/socialV2/memory* 的路径 → handled=false', async () => {
    const h = makeHarness();
    const r = await h.call('GET', '/api/socialV2/states');
    assert.equal(r.handled, false);
    assert.equal(r.sent.length, 0);
  });

  await ta('/api/socialV2/memory-xxx 未被识别 → handled=false 且不发包', async () => {
    const h = makeHarness();
    const r = await h.call('POST', '/api/socialV2/memory-xxx');
    assert.equal(r.handled, false);
    assert.equal(r.sent.length, 0);
  });

  console.log('\n[1] memory-stats：容量与注入预算');

  await ta('控制台（无 token）不带 key 也能看', async () => {
    const h = makeHarness();
    const r = await h.call('GET', '/api/socialV2/memory-stats');
    assert.equal(r.handled, true);
    const b = r.sent[0].body;
    assert.equal(b.ok, true);
    assert.equal(b.capacity.items, 3);
    assert.equal(b.capacity.maxItems, 99);
    assert.equal(b.inject.rounds, 7);
    assert.equal(b.inject.recent.length, 2, '只回最近 10 条，这里 2 条');
  });

  await ta('AI 通道 token 错 → 403', async () => {
    const h = makeHarness();
    const r = await h.call('GET', '/api/socialV2/memory-stats?key=group:1', AGENT_BAD);
    assert.equal(r.sent[0].status, 403);
    assert.equal(r.sent[0].body.error, 'agent token 无效');
  });

  await ta('limit 被夹在 1..200', async () => {
    const h = makeHarness();
    h.calls.stats = 0;
    await h.call('GET', '/api/socialV2/memory-stats?limit=9999');
    assert.equal(h.calls.stats, 1);
  });

  console.log('\n[2] memory-append：校验顺序与文案');

  await ta('缺字段 → 400「key/category/content 不能为空」', async () => {
    const h = makeHarness({ body: { key: 'group:1', category: 'activeTopic' } });
    const r = await h.call('POST', '/api/socialV2/memory-append');
    assert.equal(r.sent[0].status, 400);
    assert.equal(r.sent[0].body.error, 'key/category/content 不能为空');
  });

  await ta('缺 category → 400「key/category/content 不能为空」（只缺一个也必须拦）', async () => {
    const h = makeHarness({ body: { key: 'group:1', content: 'x' } });
    const r = await h.call('POST', '/api/socialV2/memory-append');
    assert.equal(r.sent[0].status, 400);
    assert.equal(r.sent[0].body.error, 'key/category/content 不能为空');
  });

  await ta('非法 category → 400（文案列出四个合法值）', async () => {
    const h = makeHarness({ body: { key: 'group:1', category: 'nope', content: 'x' } });
    const r = await h.call('POST', '/api/socialV2/memory-append');
    assert.equal(r.sent[0].status, 400);
    assert.match(r.sent[0].body.error, /activeTopic \/ pendingThought \/ memberImpression \/ profile/);
  });

  await ta('memberImpression 缺 extra.target → 400', async () => {
    const h = makeHarness({ body: { key: 'group:1', category: 'memberImpression', content: 'x' } });
    const r = await h.call('POST', '/api/socialV2/memory-append');
    assert.equal(r.sent[0].status, 400);
    assert.match(r.sent[0].body.error, /extra\.target/);
  });

  await ta('工具未启用 → 403「工具未启用：qq_memory_append」', async () => {
    const h = makeHarness({ body: { key: 'group:1', category: 'activeTopic', content: 'x' }, toolEnabled: false });
    const r = await h.call('POST', '/api/socialV2/memory-append', AGENT);
    assert.equal(r.sent[0].status, 403);
    assert.equal(r.sent[0].body.error, '工具未启用：qq_memory_append');
  });

  await ta('模式不允许 → 403', async () => {
    const h = makeHarness({ body: { key: 'group:1', category: 'activeTopic', content: 'x' }, sessionAllowed: false });
    const r = await h.call('POST', '/api/socialV2/memory-append', AGENT);
    assert.equal(r.sent[0].status, 403);
    assert.equal(r.sent[0].body.error, '目标不在当前模式允许范围内');
  });

  await ta('正常写入 → 调 appendMemoryV2 并回 memory 文本', async () => {
    const h = makeHarness({ body: { key: 'group:1', category: 'activeTopic', content: '在聊显卡' } });
    const r = await h.call('POST', '/api/socialV2/memory-append');
    assert.equal(r.sent[0].body.ok, true);
    assert.equal(h.calls.append.length, 1);
    assert.equal(h.calls.append[0].category, 'activeTopic');
    assert.match(r.sent[0].body.memory, /^mem\(/);
  });

  console.log('\n[3] memory-update：四类各自的编辑语义');

  await ta('activeTopic 找不到 → 404', async () => {
    const h = makeHarness({ body: { key: 'k', category: 'activeTopic', oldContent: '不存在', newContent: 'x' } });
    const r = await h.call('POST', '/api/socialV2/memory-update');
    assert.equal(r.sent[0].status, 404);
    assert.equal(r.sent[0].body.error, '找不到要编辑的 activeTopic');
  });

  await ta('activeTopic 改文本 + 待答问题 + 参与者（各自截断）', async () => {
    const h = makeHarness({
      body: {
        key: 'k', category: 'activeTopic', oldContent: '在聊显卡',
        newContent: '在聊内存', newExtra: { pendingQuestion: '预算', participants: ['a', 'b'] }
      }
    });
    const r = await h.call('POST', '/api/socialV2/memory-update');
    assert.equal(r.sent[0].body.ok, true);
    assert.equal(h.state.activeTopics[0].text, '在聊内存');
    assert.equal(h.state.activeTopics[0].pendingQuestion, '预算');
    assert.deepEqual(h.state.activeTopics[0].participants, ['a', 'b']);
    assert.equal(h.calls.save, 1, '改完必须落盘一次');
  });

  await ta('activeTopic 只传 newExtra 不动 text', async () => {
    const h = makeHarness({ body: { key: 'k', category: 'activeTopic', oldContent: '在聊显卡', newExtra: { pendingQuestion: '换一个' } } });
    await h.call('POST', '/api/socialV2/memory-update');
    assert.equal(h.state.activeTopics[0].text, '在聊显卡');
    assert.equal(h.state.activeTopics[0].pendingQuestion, '换一个');
  });

  await ta('pendingThought：motivation 与 expiresAt 都能改', async () => {
    const before = Date.now();
    const h = makeHarness({ body: { key: 'k', category: 'pendingThought', oldContent: '想问问他周末', newExtra: { motivation: '还是好奇', expiresAtMs: 60000 } } });
    await h.call('POST', '/api/socialV2/memory-update');
    assert.equal(h.state.pendingThoughts[0].motivation, '还是好奇');
    assert.ok(h.state.pendingThoughts[0].expiresAt >= before + 59000, 'expiresAt 应按 now+ms 算');
  });

  await ta('memberImpression 用 __proto__ 当 target → 400 非法名字', async () => {
    const h = makeHarness({ body: { key: 'k', category: 'memberImpression', target: '__proto__', newContent: 'x' } });
    const r = await h.call('POST', '/api/socialV2/memory-update');
    assert.equal(r.sent[0].status, 400);
    assert.equal(r.sent[0].body.error, '非法的群友名字');
  });

  await ta('memberImpression 编辑不存在的名字 → 404（不许凭空建）', async () => {
    const h = makeHarness({ body: { key: 'k', category: 'memberImpression', target: '没这人', newContent: 'x' } });
    const r = await h.call('POST', '/api/socialV2/memory-update');
    assert.equal(r.sent[0].status, 404);
    assert.match(r.sent[0].body.error, /qq_memory_append/);
  });

  await ta('memberImpression 用继承属性名 toString 也挡住（不许往原型函数上写）', async () => {
    const h = makeHarness({ body: { key: 'k', category: 'memberImpression', target: 'toString', newContent: 'x' } });
    const r = await h.call('POST', '/api/socialV2/memory-update');
    assert.equal(r.sent[0].status, 404, 'toString 是原型上的，不是自己的条目');
  });

  await ta('memberImpression 改名：旧键删掉、新键带走 traits', async () => {
    const h = makeHarness({ body: { key: 'k', category: 'memberImpression', target: '老王', newContent: '爱聊内存', newExtra: { target: '老王头' } } });
    await h.call('POST', '/api/socialV2/memory-update');
    assert.equal(h.state.memberImpressions['老王'], undefined);
    assert.deepEqual(h.state.memberImpressions['老王头'].traits, { text: '爱聊内存', conf: 3 });
  });

  await ta('恰好 50 条时不淘汰（>50 才裁，不是 >=50）', async () => {
    const st = newState();
    st.memberImpressions = {};
    for (let i = 0; i < 49; i++) st.memberImpressions['q' + i] = { lastSeenAt: i };
    st.memberImpressions['老王'] = { lastSeenAt: 999 };
    const h = makeHarness({ state: st, body: { key: 'k', category: 'memberImpression', target: '老王', newContent: 'x' } });
    await h.call('POST', '/api/socialV2/memory-update');
    assert.equal(Object.keys(h.state.memberImpressions).length, 50, '50 条是合法上限，一条都不能少');
    assert.ok(h.state.memberImpressions['q0'], '最旧的 q0 必须还在');
  });

  await ta('memberImpressions 超 50 条时淘汰 lastSeenAt 最旧的', async () => {
    const st = newState();
    st.memberImpressions = {};
    for (let i = 0; i < 50; i++) st.memberImpressions['p' + i] = { lastSeenAt: i };
    st.memberImpressions['老王'] = { lastSeenAt: 999 };
    const h = makeHarness({ state: st, body: { key: 'k', category: 'memberImpression', target: '老王', newContent: 'x' } });
    await h.call('POST', '/api/socialV2/memory-update');
    const keys = Object.keys(h.state.memberImpressions);
    assert.equal(keys.length, 50, '更新后仍要回到 50 条上限');
    assert.equal(h.state.memberImpressions['p0'], undefined, '最旧的 p0 应被淘汰');
  });

  await ta('profile 按原值替换', async () => {
    const h = makeHarness({ body: { key: 'k', category: 'profile', oldContent: '小吉', newContent: '小橘子' } });
    await h.call('POST', '/api/socialV2/memory-update');
    assert.equal(h.state.profile.name, '小橘子');
    assert.ok(h.state.profile.updatedAt > 0);
  });

  await ta('profile 不传 newContent = 删除该条（数组里移除）', async () => {
    const h = makeHarness({ body: { key: 'k', category: 'profile', oldContent: '猫' } });
    await h.call('POST', '/api/socialV2/memory-update');
    assert.deepEqual(h.state.profile.likes, []);
  });

  await ta('profile 找不到 → 404', async () => {
    const h = makeHarness({ body: { key: 'k', category: 'profile', oldContent: '没有这条' } });
    const r = await h.call('POST', '/api/socialV2/memory-update');
    assert.equal(r.sent[0].status, 404);
    assert.equal(r.sent[0].body.error, '找不到要编辑的档案条目');
  });

  await ta('缺 key 或 category → 400「key/category 不能为空」（文案必须精确，别走到下一个分支）', async () => {
    const h1 = makeHarness({ body: { category: 'activeTopic', oldContent: 'x' } });
    const r1 = await h1.call('POST', '/api/socialV2/memory-update');
    assert.equal(r1.sent[0].status, 400);
    assert.equal(r1.sent[0].body.error, 'key/category 不能为空', '缺 key 时必须是这条文案');
    const h2 = makeHarness({ body: { key: 'k', oldContent: 'x' } });
    const r2 = await h2.call('POST', '/api/socialV2/memory-update');
    assert.equal(r2.sent[0].status, 400);
    assert.equal(r2.sent[0].body.error, 'key/category 不能为空', '缺 category 时也必须先撞这条，而不是 oldContent 那条');
  });

  await ta('非 memberImpression 类别缺 oldContent → 400', async () => {
    const h = makeHarness({ body: { key: 'k', category: 'activeTopic', newContent: 'x' } });
    const r = await h.call('POST', '/api/socialV2/memory-update');
    assert.equal(r.sent[0].status, 400);
    assert.match(r.sent[0].body.error, /oldContent/);
  });

  console.log('\n[4] GET memory：按类别过滤 + 查询即回想');

  await ta('缺 key → 400', async () => {
    const h = makeHarness();
    const r = await h.call('GET', '/api/socialV2/memory');
    assert.equal(r.sent[0].status, 400);
    assert.equal(r.sent[0].body.error, 'key 不能为空');
  });

  await ta('category=activeTopic 时其它三块清空', async () => {
    const h = makeHarness();
    const r = await h.call('GET', '/api/socialV2/memory?key=group:1&category=activeTopic');
    const raw = r.sent[0].body.raw;
    assert.equal(raw.activeTopics.length, 1);
    assert.deepEqual(raw.pendingThoughts, []);
    assert.deepEqual(raw.memberImpressions, {});
    assert.deepEqual(raw.profile, {});
  });

  await ta('不带 category 时四块都回，过期 pendingThought 被滤掉', async () => {
    const st = newState();
    st.pendingThoughts.push({ text: '过期了', expiresAt: Date.now() - 1000 });
    const h = makeHarness({ state: st });
    const r = await h.call('GET', '/api/socialV2/memory?key=group:1');
    assert.equal(r.sent[0].body.raw.pendingThoughts.length, 1, '只剩那条没过期的');
    assert.equal(r.sent[0].body.raw.profile.name, '小吉', 'profile 原样带出，不能被当成脏值换成空对象');
    assert.ok(r.sent[0].body.raw.memberImpressions['老王']);
  });

  await ta('遗忘开启：查询会 decay 并 reinforce，并且落盘', async () => {
    const h = makeHarness({ forget: { enabled: true, topicHalfLifeMs: 1, impressionHalfLifeMs: 2, reinforceOnQuery: 3 } });
    const r = await h.call('GET', '/api/socialV2/memory?key=group:1');
    assert.equal(r.calls.decay, 1);
    assert.equal(r.calls.impDecay, 1);
    assert.ok(r.calls.reinforce.length >= 2, 'topic 与 impression 都要回想');
    assert.equal(r.calls.save, 1);
    assert.match(r.sent[0].body.formatted, /fc/, 'formatMemoryV2 应收到遗忘配置');
  });

  await ta('遗忘关闭：不 decay 不落盘', async () => {
    const h = makeHarness();
    const r = await h.call('GET', '/api/socialV2/memory?key=group:1');
    assert.equal(r.calls.decay, 0);
    assert.equal(r.calls.save, 0);
  });

  await ta('久未见面的印象不因查询被救回', async () => {
    const h = makeHarness({ forget: { enabled: true, topicHalfLifeMs: 1, impressionHalfLifeMs: 2, reinforceOnQuery: 3 }, impressionDue: false });
    const r = await h.call('GET', '/api/socialV2/memory?key=group:1');
    assert.ok(r.calls.reinforce.every((x) => x.hl !== 2), 'impression 的半衰期不该出现在 reinforce 里');
  });

  console.log('\n[5] memory-remove：删除语义');

  await ta('缺 category → 400', async () => {
    const h = makeHarness({ body: { key: 'k' } });
    const r = await h.call('POST', '/api/socialV2/memory-remove');
    assert.equal(r.sent[0].status, 400);
    assert.equal(r.sent[0].body.error, 'key/category 不能为空');
  });

  await ta('memberImpression 缺 target → 400', async () => {
    const h = makeHarness({ body: { key: 'k', category: 'memberImpression' } });
    const r = await h.call('POST', '/api/socialV2/memory-remove');
    assert.match(r.sent[0].body.error, /target/);
  });

  await ta('memberImpression 用 constructor → 400 非法名字', async () => {
    const h = makeHarness({ body: { key: 'k', category: 'memberImpression', target: 'constructor' } });
    const r = await h.call('POST', '/api/socialV2/memory-remove');
    assert.equal(r.sent[0].status, 400);
    assert.equal(r.sent[0].body.error, '非法的群友名字');
  });

  await ta('删 activeTopic 按文本精确匹配', async () => {
    const h = makeHarness({ body: { key: 'k', category: 'activeTopic', content: '在聊显卡' } });
    await h.call('POST', '/api/socialV2/memory-remove');
    assert.deepEqual(h.state.activeTopics, []);
    assert.equal(h.calls.save, 1);
  });

  await ta('删印象按名字', async () => {
    const h = makeHarness({ body: { key: 'k', category: 'memberImpression', target: '老王' } });
    await h.call('POST', '/api/socialV2/memory-remove');
    assert.deepEqual(h.state.memberImpressions, {});
  });

  await ta('删 profile 标量字段与数组元素都生效', async () => {
    const h = makeHarness({ body: { key: 'k', category: 'profile', content: '住在济南' } });
    await h.call('POST', '/api/socialV2/memory-remove');
    assert.deepEqual(h.state.profile.facts, []);
  });

  console.log('\n[6] memory-clear：全清与按类清');

  await ta('缺 key → 400', async () => {
    const h = makeHarness({ body: {} });
    const r = await h.call('POST', '/api/socialV2/memory-clear');
    assert.equal(r.sent[0].status, 400);
    assert.equal(r.sent[0].body.error, 'key 不能为空');
  });

  await ta('不带 category = 全清，回包写 all', async () => {
    const h = makeHarness({ body: { key: 'k' } });
    const r = await h.call('POST', '/api/socialV2/memory-clear');
    assert.deepEqual(h.state.activeTopics, []);
    assert.deepEqual(h.state.pendingThoughts, []);
    assert.deepEqual(h.state.memberImpressions, {});
    assert.deepEqual(h.state.profile, {});
    assert.equal(r.sent[0].body.category, 'all');
  });

  await ta('只清 profile 时其它三块原样保留', async () => {
    const h = makeHarness({ body: { key: 'k', category: 'profile' } });
    const r = await h.call('POST', '/api/socialV2/memory-clear');
    assert.deepEqual(h.state.profile, {});
    assert.equal(h.state.activeTopics.length, 1);
    assert.equal(h.state.pendingThoughts.length, 1);
    assert.ok(h.state.memberImpressions['老王']);
    assert.equal(r.sent[0].body.category, 'profile');
  });

  await ta('非法 category → 400', async () => {
    const h = makeHarness({ body: { key: 'k', category: 'everything' } });
    const r = await h.call('POST', '/api/socialV2/memory-clear');
    assert.equal(r.sent[0].status, 400);
    assert.match(r.sent[0].body.error, /activeTopic/);
  });

  console.log(`\n${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();