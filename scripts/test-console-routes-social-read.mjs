#!/usr/bin/env node
// test-console-routes-social-read：钉住从 bridge.js 搬出来的三个只读端点。
// 这些断言都落在「静默错」上——错了不抛错、日志干净、接口 200，只是她看不见消息或漏消息：
//   · 跨会话只读把对方水位推走 → 群里「她以为看过了」而漏消息
//   · afterSeq 边界放行非法值 → 从头读 or 直接空回，模型以为没消息
//   · 窗口计算 Math.max(0, ...) 写错 → offset 超过长度时返回整段（把老消息当新的）
import assert from 'node:assert/strict';
import { createSocialReadRoutes } from '../src/console-routes/console-routes-social-read.js';

let pass = 0;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);

const mkUrl = (q) => new URL(`http://x/api/socialV2/x?${q}`);
const req = (token) => ({ headers: token ? { 'x-agent-token': token } : {} });

// 默认全放行的依赖；每个用例只改它关心的一两项
const makeRoutes = (over = {}) => {
  const calls = { sendJson: [], note: [], state: [], face: 0 };
  const state = over.state || { unread: [], recentMessages: [] };
  const deps = {
    sendJson: (body, status) => calls.sendJson.push({ body, status }),
    tokenCanReadSession: () => true,
    v2SessionAllowed: () => true,
    v2ToolEnabled: () => true,
    getSocialV2State: (k) => { calls.state.push(k); return over.state || state; },
    isCrossSessionUse: () => false,
    noteModelMessagesV2: (st, msgs) => { calls.note.push(msgs.length); return 999; },
    readThroughSeqV2: () => 42,
    withFaceImages: async (msgs) => { calls.face += 1; return msgs; },
    chatDayOf: () => '2026-12-13',
    buildDayTimeline: (day, opts) => ({ day, opts, items: [] }),
    listDayKeys: (day) => [`${day}:group`],
    ...over.deps,
  };
  return { routes: createSocialReadRoutes(deps), calls };
};

const msg = (seq) => ({ seq, text: `m${seq}` });

t('只导出三个 GET 端点，没有漏出别的路径', () => {
  const { routes } = makeRoutes();
  assert.deepEqual(Object.keys(routes).sort(), ['/api/socialV2/day-timeline', '/api/socialV2/recent', '/api/socialV2/unread']);
});

// ── 守卫 ───────────────────────────────────────────────────────────────
t('空 key → 400，且根本不去读状态（读状态会推进水位）', async () => {
  const { routes, calls } = makeRoutes();
  await routes['/api/socialV2/unread']({ req: req('tok'), url: mkUrl('key=') });
  assert.equal(calls.sendJson[0].status, 400);
  assert.equal(calls.sendJson[0].body.error, 'key 不能为空');
  assert.deepEqual(calls.state, [], '空 key 不该读状态');
});

t('agent token 读不了这个会话 → 403，且不读状态', async () => {
  const { routes, calls } = makeRoutes({ deps: { tokenCanReadSession: () => false } });
  await routes['/api/socialV2/recent']({ req: req('tok'), url: mkUrl('key=group:1') });
  assert.equal(calls.sendJson[0].status, 403);
  assert.equal(calls.sendJson[0].body.error, 'agent token 无效');
  assert.deepEqual(calls.state, []);
});

t('目标不在当前模式允许范围 → 403（模式闸），不读状态', async () => {
  const { routes, calls } = makeRoutes({ deps: { v2SessionAllowed: () => false } });
  await routes['/api/socialV2/recent']({ req: req('tok'), url: mkUrl('key=group:1') });
  assert.equal(calls.sendJson[0].status, 403);
  assert.equal(calls.sendJson[0].body.error, '目标不在当前模式允许范围内');
  assert.deepEqual(calls.state, []);
});

t('工具未启用 → 403，且报的正是 preset 里的工具名（不然模型照着改也改不对）', async () => {
  const unread = makeRoutes({ deps: { v2ToolEnabled: (tool) => tool !== 'getUnread' } });
  await unread.routes['/api/socialV2/unread']({ req: req('tok'), url: mkUrl('key=group:1') });
  assert.equal(unread.calls.sendJson[0].body.error, '工具未启用：qq_get_unread_messages');

  const day = makeRoutes({ deps: { v2ToolEnabled: (tool) => tool !== 'getRecent' } });
  await day.routes['/api/socialV2/day-timeline']({ req: req('tok'), url: mkUrl('key=group:1') });
  assert.equal(day.calls.sendJson[0].body.error, '工具未启用：qq_day_timeline', 'day-timeline 复用 getRecent 开关，但文案是自己的');
});

t('不带 x-agent-token 时四道守卫全跳过（本地控制台直连不受影响）', async () => {
  const { routes, calls } = makeRoutes({
    state: { unread: [msg(1)], recentMessages: [msg(1)] },
    deps: { tokenCanReadSession: () => false, v2SessionAllowed: () => false, v2ToolEnabled: () => false },
  });
  await routes['/api/socialV2/unread']({ req: req(), url: mkUrl('key=group:1') });
  assert.equal(calls.sendJson[0].body.ok, true);
});

// ── unread ─────────────────────────────────────────────────────────────
t('默认取未读的尾巴（slice(-limit)），不是从头', async () => {
  const unread = Array.from({ length: 40 }, (_, i) => msg(i + 1));
  const { routes, calls } = makeRoutes({ state: { unread, recentMessages: [] } });
  await routes['/api/socialV2/unread']({ req: req(), url: mkUrl('key=group:1&limit=5') });
  const b = calls.sendJson[0].body;
  assert.deepEqual(b.messages.map((m) => m.seq), [36, 37, 38, 39, 40]);
  assert.equal(b.unreadCount, 40, 'unreadCount 报全量，不是这一页');
});

t('limit 夹在 1..100，非数字落回 30', async () => {
  const unread = Array.from({ length: 200 }, (_, i) => msg(i + 1));
  const big = makeRoutes({ state: { unread, recentMessages: [] } });
  await big.routes['/api/socialV2/unread']({ req: req(), url: mkUrl('key=g&limit=500') });
  assert.equal(big.calls.sendJson[0].body.messages.length, 100);

  const zero = makeRoutes({ state: { unread, recentMessages: [] } });
  await zero.routes['/api/socialV2/unread']({ req: req(), url: mkUrl('key=g&limit=0') });
  assert.equal(zero.calls.sendJson[0].body.messages.length, 30, 'limit=0 应落回默认 30，不是 1');

  const junk = makeRoutes({ state: { unread, recentMessages: [] } });
  await junk.routes['/api/socialV2/unread']({ req: req(), url: mkUrl('key=g&limit=abc') });
  assert.equal(junk.calls.sendJson[0].body.messages.length, 30);
});

t('afterSeq=0 → 从最早未读开始翻页，且跳过 seq 不是安全整数的脏项', async () => {
  const unread = [{ seq: undefined, text: 'x' }, { seq: 'oops', text: 'y' }, msg(1), msg(2), msg(3)];
  const { routes, calls } = makeRoutes({ state: { unread, recentMessages: [] } });
  await routes['/api/socialV2/unread']({ req: req(), url: mkUrl('key=g&afterSeq=0&limit=2') });
  assert.deepEqual(calls.sendJson[0].body.messages.map((m) => m.seq), [1, 2], '脏项必须被过滤，且从头开始');
});

t('afterSeq 非法（负数/小数/字母/超大）→ 400，且提示怎么从头读', async () => {
  for (const bad of ['-1', '1.5', 'x', '9007199254740993']) {
    const { routes, calls } = makeRoutes({ state: { unread: [], recentMessages: [] } });
    await routes['/api/socialV2/unread']({ req: req(), url: mkUrl(`key=g&afterSeq=${bad}`) });
    const r = calls.sendJson[0];
    assert.equal(r.status, 400, `${bad} 应 400，实际 ${r.status}`);
    assert.match(r.body.error, /非负安全整数/);
  }
});

t('跨会话只读不推水位：不调 noteModelMessagesV2，返回原水位', async () => {
  const { routes, calls } = makeRoutes({
    state: { unread: [msg(1)], recentMessages: [] },
    deps: { isCrossSessionUse: () => true },
  });
  await routes['/api/socialV2/unread']({ req: req('tok'), url: mkUrl('key=group:1') });
  assert.deepEqual(calls.note, [], '跨会话读绝不能推进对方水位');
  assert.equal(calls.sendJson[0].body.readThroughSeq, 42);
});

t('本人读（有 agent token 且非跨会话）才推水位', async () => {
  const { routes, calls } = makeRoutes({ state: { unread: [msg(1), msg(2)], recentMessages: [] } });
  await routes['/api/socialV2/unread']({ req: req('tok'), url: mkUrl('key=private:1') });
  assert.deepEqual(calls.note, [2]);
  assert.equal(calls.sendJson[0].body.readThroughSeq, 999);
});

t('没有 agent token（人自己看控制台）也不推水位', async () => {
  const { routes, calls } = makeRoutes({ state: { unread: [msg(1)], recentMessages: [] } });
  await routes['/api/socialV2/unread']({ req: req(), url: mkUrl('key=group:1') });
  assert.deepEqual(calls.note, []);
});

t('afterSeq 是「严格大于」：边界那条不能重复读（否则模型看到重复消息）', async () => {
  const unread = [msg(1), msg(2), msg(3), msg(4)];
  const { routes, calls } = makeRoutes({ state: { unread, recentMessages: [] } });
  await routes['/api/socialV2/unread']({ req: req(), url: mkUrl('key=g&afterSeq=2&limit=10') });
  assert.deepEqual(calls.sendJson[0].body.messages.map((m) => m.seq), [3, 4], 'afterSeq=2 必须跳过 seq=2 本身');
});

t('seq 是数字字符串也算脏：不能被 afterSeq 过滤放过（类型不对，下游按数字比会错位）', async () => {
  const unread = [{ seq: '5', text: 'str-seq' }, msg(6)];
  const { routes, calls } = makeRoutes({ state: { unread, recentMessages: [] } });
  await routes['/api/socialV2/unread']({ req: req(), url: mkUrl('key=g&afterSeq=0&limit=10') });
  assert.deepEqual(calls.sendJson[0].body.messages.map((m) => m.seq), [6], '字符串 seq 必须被过滤掉');
});

// ── recent ─────────────────────────────────────────────────────────────
t('recent 的窗口：offset 是「往回退多少条」，不是页码', async () => {
  const recentMessages = Array.from({ length: 10 }, (_, i) => msg(i + 1));
  const a = makeRoutes({ state: { unread: [], recentMessages } });
  await a.routes['/api/socialV2/recent']({ req: req(), url: mkUrl('key=g&limit=3&offset=0') });
  assert.deepEqual(a.calls.sendJson[0].body.messages.map((m) => m.seq), [8, 9, 10]);

  const b = makeRoutes({ state: { unread: [], recentMessages } });
  await b.routes['/api/socialV2/recent']({ req: req(), url: mkUrl('key=g&limit=3&offset=3') });
  assert.deepEqual(b.calls.sendJson[0].body.messages.map((m) => m.seq), [5, 6, 7], 'offset=3 应退回三格');
});

t('offset 超过总条数 → 空数组，不把整段老消息当新的返回', async () => {
  const { routes, calls } = makeRoutes({ state: { unread: [], recentMessages: [msg(1), msg(2)] } });
  await routes['/api/socialV2/recent']({ req: req(), url: mkUrl('key=g&limit=5&offset=99') });
  assert.deepEqual(calls.sendJson[0].body.messages, []);
});

t('recent 默认 limit 20、offset 负数按 0', async () => {
  const recentMessages = Array.from({ length: 50 }, (_, i) => msg(i + 1));
  const { routes, calls } = makeRoutes({ state: { unread: [], recentMessages } });
  await routes['/api/socialV2/recent']({ req: req(), url: mkUrl('key=g&offset=-5') });
  const list = calls.sendJson[0].body.messages;
  assert.equal(list.length, 20);
  assert.equal(list.at(-1).seq, 50);
});

t('recent 跨会话只读不推水位：有 token 但 crossRead，不调 noteModelMessagesV2，返回原水位（101 行 &&→|| 存活体）', async () => {
  const { routes, calls } = makeRoutes({
    state: { unread: [], recentMessages: [msg(1), msg(2)] },
    deps: { isCrossSessionUse: () => true },
  });
  await routes['/api/socialV2/recent']({ req: req('tok'), url: mkUrl('key=group:1') });
  assert.deepEqual(calls.note, [], 'recent 跨会话读绝不能推进对方 readThroughSeq（2026-12 漏消息事故）');
  assert.equal(calls.sendJson[0].body.readThroughSeq, 42, '必须走 readThroughSeqV2(st)，不能走 noteModelMessagesV2');
});

t('recent 本人读（有 token 且非跨会话）才推水位', async () => {
  const { routes, calls } = makeRoutes({ state: { unread: [], recentMessages: [msg(1), msg(2)] } });
  await routes['/api/socialV2/recent']({ req: req('tok'), url: mkUrl('key=private:1') });
  assert.deepEqual(calls.note, [2]);
  assert.equal(calls.sendJson[0].body.readThroughSeq, 999);
});

t('recent 没有 agent token（人自己看控制台）也不推水位', async () => {
  const { routes, calls } = makeRoutes({ state: { unread: [], recentMessages: [msg(1)] } });
  await routes['/api/socialV2/recent']({ req: req(), url: mkUrl('key=group:1') });
  assert.deepEqual(calls.note, []);
  assert.equal(calls.sendJson[0].body.readThroughSeq, 42);
});

// ── day-timeline ───────────────────────────────────────────────────────
t('day-timeline 不传 date → 用今天的日档名', async () => {
  const seen = [];
  const { routes, calls } = makeRoutes({ deps: { buildDayTimeline: (day, opts) => { seen.push([day, opts]); return {}; } } });
  await routes['/api/socialV2/day-timeline']({ req: req(), url: mkUrl('key=group:1') });
  assert.equal(seen[0][0], '2026-12-13');
  assert.equal(calls.sendJson[0].body.keys[0], '2026-12-13:group');
});

t('day-timeline 日期形状不对 → 400（不能把 today/20261213 丢给日档）', async () => {
  for (const bad of ['20261213', 'today', '2026/12/13']) {
    const { routes, calls } = makeRoutes();
    await routes['/api/socialV2/day-timeline']({ req: req(), url: mkUrl(`key=g&date=${bad}`) });
    assert.equal(calls.sendJson[0].status, 400, `${bad} 应 400`);
    assert.equal(calls.sendJson[0].body.error, 'date 要 YYYY-MM-DD');
  }
});

// 已知宽松（不是这一刀引入的，搬的时候原样保留）：正则只查形状，2026-13-99 也会放行，
// 交给日档读取时自己当空档处理。要收紧得先确认日档那边对非法日期的行为，别在路由层加半套校验。
t('日期只查形状：2026-13-99 仍放行（现状，记在弱项里）', async () => {
  const seen = [];
  const { routes } = makeRoutes({ deps: { buildDayTimeline: (day) => { seen.push(day); return {}; } } });
  await routes['/api/socialV2/day-timeline']({ req: req(), url: mkUrl('key=g&date=2026-13-99') });
  assert.deepEqual(seen, ['2026-13-99']);
});

t('maxChars 夹在 1000..20000，非数字落回 6000，并原样传给日档构造器', async () => {
  const seen = [];
  const mk = () => makeRoutes({ deps: { buildDayTimeline: (day, opts) => { seen.push(opts.maxChars); return {}; } } });
  for (const [q, want] of [['maxChars=100', 1000], ['maxChars=99999', 20000], ['maxChars=abc', 6000], ['', 6000]]) {
    const { routes } = mk();
    await routes['/api/socialV2/day-timeline']({ req: req(), url: mkUrl(`key=g&date=2026-12-12&${q}`) });
    assert.equal(seen.at(-1), want, `${q || '默认'} 应为 ${want}`);
  }
  const last = mk();
  await last.routes['/api/socialV2/day-timeline']({ req: req(), url: mkUrl('key=g&date=2026-12-12') });
  assert.equal(last.calls.sendJson[0].body.ok, true);
});

// 这些用例几乎全是 async（要 await 处理器），所以必须顺序 await，不能塞进同步 try/catch——
// 否则断言失败变成 unhandled rejection，看上去是「脚本崩了」而不是「第几条红了」。
for (const [name, fn] of tests) {
  try { await fn(); pass += 1; console.log(`  ✓ ${name}`); } catch (e) { console.log(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

console.log(`\n${process.exitCode ? '❌' : '✅'} ${pass}/${tests.length} 条断言通过`);