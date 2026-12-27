// 第二十二刀：POST /api/socialV2/wait（356 行，本线最长的一刀）整段搬出的行为证明。
//
// 这个端点最容易出的错不是算错时间，而是**边界放错位置**：
// ① 令牌三道闸写成 && 或 ||，跨会话能读不能等、或者谁都能等；
// ② 单轮次数上限放在租约之后，超限的请求还占一次 15 分钟租约；
// ③ 出口复核漏一条，退役令牌能拿到 200；
// ④ 缓存护栏没生效，一次等 600 秒把 prompt cache 等过期（实测 80% 的 cacheMiss 来自这里）。
//
// 测试必须避免真等：注入 sleep 推进假时钟，`Date.now` 在 run 期间被替换。
import assert from 'node:assert/strict';
import { createWaitRoute } from '../src/console-routes/console-routes-social-wait.js';

let pass = 0;
let fail = 0;
async function ta(name, fn) {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '\n      ' + (e && e.message)); }
}

const KEY = 'private:1';
const DEFAULT_CFG = { socialV2: { wait: { minMs: 1000, maxMs: 10000, defaultMs: 1000, minQuietAfterNewMs: 1000 } } };

function harness(opts = {}) {
  const onSleep = opts.onSleep;
  const clock = { now: 1_000_000 };
  const sent = [];
  const calls = { sleep: [], throttle: [], note: 0, cancel: 0, saved: 0 };
  const st = opts.st || {
    unread: [], recentMessages: [], recentSelfSent: [], lastUnreadSeq: 0, readThroughSeq: 0, lastAiReplyAt: 0,
  };
  const conversations = new Map();
  conversations.set(opts.key || KEY, opts.orphan ? { replaced: true } : st);
  const deps = {
    readBody: async () => ({}),
    sendJson: (b, s) => sent.push({ body: b, status: s || 200 }),
    // 三道闸默认全放行；用例只翻自己关心的那一道。
    tokenCanReadSession: () => opts.tokenReadOk !== false,
    v2SessionAllowed: () => opts.sessionAllowed !== false,
    v2ToolEnabled: (n) => !(opts.tools && opts.tools[n] === false),
    socialV2: { paused: !!opts.paused, conversations },
    getSocialV2State: () => st,
    readThroughSeqV2: (s) => s.readThroughSeq || 0,
    cfg: opts.cfg || DEFAULT_CFG,
    canonicalV2Key: (k) => k,
    MAX_WAITS_PER_TURN_DEFAULT: 4,
    turnWaitCounts: opts.turnWaitCounts || new Map(),
    TURN_WAIT_COUNT_TTL_MS: 600000,
    logThrottled: (...a) => calls.throttle.push(a.join(' ')),
    closingTools: () => '（收尾工具）',
    activeWaits: opts.activeWaits || new Map(),
    ACTIVE_WAIT_LEASE_MS: 900000,
    suggestQuietMsV2: () => (opts.suggestQuietMs ?? 1000),
    cancelReplyCheckV2: () => { calls.cancel += 1; },
    isPrivateKey: (k) => String(k).startsWith('private:'),
    sleep: async (ms) => {
      calls.sleep.push(ms);
      clock.now += ms;
      if (onSleep) onSleep(st, calls.sleep.length);
    },
    currentMode: 'reserved2',
    preSleepWaitMsV2: () => (opts.preSleepWaitMs ?? 180000),
    preSleepWaitBlockedV2: () => !!opts.blocked,
    residentBudgetV2: () => opts.resident || {
      quietMs: 0, idleMs: 300000, maxIncoming: 500, maxSent: 30, maxHardMs: 3600000,
      hardHit: false, sentHit: false, timeHit: false, quotaHit: false,
    },
    saveSocialV2State: () => { calls.saved += 1; },
    noteModelMessagesV2: (s, msgs) => { calls.note += 1; return msgs.length ? msgs[msgs.length - 1].seq : (s.readThroughSeq || 0); },
  };
  const route = createWaitRoute(deps);
  const req = {
    method: opts.method || 'POST',
    headers: opts.headers || {},
    url: '/api/socialV2/wait',
    on: (ev, fn) => { if (opts.onReqClose) opts.onReqClose(ev, fn); },
  };
  const res = { on: () => {} };
  const run = async (body = opts.body || { key: KEY }) => {
    deps.readBody = async () => body;
    const realNow = Date.now;
    Date.now = () => clock.now;
    try {
      return await route(req, { pathname: opts.pathname || '/api/socialV2/wait', searchParams: new URLSearchParams() }, res);
    } finally { Date.now = realNow; }
  };
  return { run, sent, calls, clock, st, deps, conversations };
}

console.log('【路由守卫：不能抢别人的请求】');
await ta('GET 同路径 / POST 别的路径都返回 false，且不回包', async () => {
  const a = harness({ method: 'GET' });
  assert.equal(await a.run(), false);
  const b = harness({ pathname: '/api/socialV2/wait2' });
  assert.equal(await b.run(), false);
  assert.equal(a.sent.length + b.sent.length, 0);
});

console.log('【入口校验】');
await ta('key 为空 → 400，且不读状态、不占租约', async () => {
  const h = harness();
  await h.run({ key: '   ' });
  assert.equal(h.sent[0].status, 400);
  assert.match(h.sent[0].body.error, /key/);
  assert.equal(h.deps.activeWaits.size, 0);
});
await ta('purpose 不是 messages/reply → 400', async () => {
  const h = harness();
  await h.run({ key: KEY, purpose: 'sleep' });
  assert.equal(h.sent[0].status, 400);
  assert.match(h.sent[0].body.error, /purpose/);
});

console.log('【三道令牌闸：任一不过就 403，三个都要在】');
await ta('令牌读不了该会话 → 403 agent token 无效', async () => {
  const h = harness({ tokenReadOk: false, headers: { 'x-agent-token': 't' } });
  await h.run();
  assert.equal(h.sent[0].status, 403);
  assert.match(h.sent[0].body.error, /agent token 无效/);
});
await ta('目标不在当前模式范围 → 403', async () => {
  const h = harness({ sessionAllowed: false, headers: { 'x-agent-token': 't' } });
  await h.run();
  assert.equal(h.sent[0].status, 403);
  assert.match(h.sent[0].body.error, /不在当前模式允许范围内/);
});
await ta('waitMessages 工具关掉 → 403', async () => {
  const h = harness({ tools: { waitMessages: false }, headers: { 'x-agent-token': 't' } });
  await h.run();
  assert.equal(h.sent[0].status, 403);
  assert.match(h.sent[0].body.error, /工具未启用/);
});
await ta('不带令牌时三道闸全部跳过（内部调用路径不能被误拦）', async () => {
  const h = harness({ tokenReadOk: false, sessionAllowed: false, tools: { waitMessages: false } });
  await h.run();
  assert.equal(h.sent[0].status, 200);
});
await ta('暂停态直接回 paused，不挂起、不占租约', async () => {
  const h = harness({ paused: true });
  await h.run();
  assert.equal(h.sent[0].body.paused, true);
  assert.equal(h.calls.sleep.length, 0);
  assert.equal(h.deps.activeWaits.size, 0);
});

console.log('【单轮次数闸：超限就回「别等了」，不占租约】');
await ta('本回合已达上限 → capped:true，且不进入等待循环', async () => {
  const turnWaitCounts = new Map([[KEY, { n: 4, at: 1_000_000 }]]);
  const h = harness({ turnWaitCounts });
  await h.run();
  assert.equal(h.sent[0].body.capped, true);
  assert.equal(h.sent[0].body.timeout, true);
  assert.match(h.sent[0].body.hint, /达到上限/);
  assert.equal(h.calls.sleep.length, 0);
  assert.equal(h.deps.activeWaits.size, 0);
});
await ta('计数过期（超过 TTL）不算数，正常进入等待', async () => {
  const turnWaitCounts = new Map([[KEY, { n: 9, at: 1_000_000 - 600001 }]]);
  const h = harness({ turnWaitCounts });
  await h.run({ key: KEY, timeoutMs: 1000 });
  assert.equal(h.sent[0].body.capped, undefined);
  assert.equal(h.sent[0].body.ok, true);
});
await ta('计数恰好落在 TTL 边界上算过期（别让她被一条僵尸记录卡住一轮）', async () => {
  const turnWaitCounts = new Map([[KEY, { n: 4, at: 1_000_000 - 600000 }]]);
  const h = harness({ turnWaitCounts });
  await h.run({ key: KEY, timeoutMs: 1000 });
  assert.equal(h.sent[0].body.capped, undefined);
});

console.log('【并发租约：同一会话不能同时挂两个】');
await ta('已有未过期的等待租约 → 429，且不重复挂起', async () => {
  const activeWaits = new Map([[KEY, 1_000_000 - 1000]]);
  const h = harness({ activeWaits });
  await h.run({ key: KEY, timeoutMs: 1000 });
  assert.equal(h.sent[0].status, 429);
  assert.equal(h.calls.sleep.length, 0);
});
await ta('租约过期（残留）允许接管', async () => {
  const activeWaits = new Map([[KEY, 1_000_000 - 900001]]);
  const h = harness({ activeWaits });
  await h.run({ key: KEY, timeoutMs: 1000 });
  assert.equal(h.sent[0].body.ok, true);
});

console.log('【messages 等待：只有等待期间新到的才算 arrived】');
await ta('等到新消息 → arrived:true，newMessages 带出来、水位推进', async () => {
  const h = harness({
    onSleep: (st) => {
      if (st.lastUnreadSeq === 0) {
        st.lastUnreadSeq = 3;
        st.recentMessages.push({ seq: 3, isSelf: false, text: '在吗' });
        st.readThroughSeq = 2;
      }
    },
  });
  await h.run({ key: KEY, timeoutMs: 5000 });
  const b = h.sent[0].body;
  assert.equal(b.arrived, true);
  assert.equal(b.quiet, true);
  assert.equal(b.newMessages.length, 1);
  assert.equal(b.newMessages[0].seq, 3);
  // 不带 x-agent-token（内部调用）时不推进已读水位：推进只属于模型自己读过的账。
  assert.equal(b.readThroughSeq, 2);
  assert.equal(b.timeout, false);
});
await ta('带令牌调用时水位由 noteModelMessages 推进（模型读过才算读）', async () => {
  const h = harness({
    headers: { 'x-agent-token': 't' },
    onSleep: (st) => {
      if (st.lastUnreadSeq === 0) {
        st.lastUnreadSeq = 3;
        st.recentMessages.push({ seq: 3, isSelf: false, text: '在吗' });
        st.readThroughSeq = 2;
      }
    },
  });
  await h.run({ key: KEY, timeoutMs: 5000 });
  assert.equal(h.calls.note, 1);
  assert.equal(h.sent[0].body.readThroughSeq, 3);
});
await ta('没等到消息 → arrived:false、timeout:true，但 waitedMs 是真实耗时', async () => {
  const h = harness();
  await h.run({ key: KEY, timeoutMs: 5000 });
  const b = h.sent[0].body;
  assert.equal(b.arrived, false);
  assert.equal(b.timeout, true);
  assert.ok(b.waitedMs >= 5000, `waitedMs=${b.waitedMs}`);
  assert.deepEqual(b.newMessages, []);
});
await ta('等到消息且安静满静默窗口 → timeout 应为 false（不能把「收到消息」误判成超时）', async () => {
  const h = harness({
    onSleep: (st) => {
      if (st.lastUnreadSeq === 0) { st.lastUnreadSeq = 1; st.recentMessages.push({ seq: 1, isSelf: false, text: 'hi' }); }
    },
  });
  await h.run({ key: KEY, timeoutMs: 5000 });
  const b = h.sent[0].body;
  assert.equal(b.arrived, true);
  assert.equal(b.quiet, true);
  assert.equal(b.timeout, false);
});
await ta('时长恰好到点就收口，不多空转一轮（预算不是说辞）', async () => {
  const cfg = { socialV2: { wait: { minMs: 100, maxMs: 10000, defaultMs: 900, minQuietAfterNewMs: 1000 } } };
  const h = harness({ cfg });
  await h.run({ key: KEY, timeoutMs: 900 });
  assert.ok(h.sent[0].body.waitedMs <= 900, `waitedMs=${h.sent[0].body.waitedMs}`);
});
await ta('静默窗口内又来一条 → 静默重新计时，仍按窗口收口而不是拖到硬上限', async () => {
  let pushed = false;
  const h = harness({
    onSleep: (st, n) => {
      if (st.lastUnreadSeq === 0) { st.lastUnreadSeq = 1; st.recentMessages.push({ seq: 1, isSelf: false, text: 'a' }); return; }
      if (!pushed && n >= 4) { pushed = true; st.lastUnreadSeq = 2; st.recentMessages.push({ seq: 2, isSelf: false, text: 'b' }); }
    },
  });
  await h.run({ key: KEY, timeoutMs: 5000 });
  const b = h.sent[0].body;
  assert.equal(b.arrived, true);
  assert.equal(b.quiet, true);
  assert.equal(b.newMessages.length, 2);
});
await ta('会话重置（状态对象被换掉）→ 403，且本回合计数退回', async () => {
  const turnWaitCounts = new Map();
  const h = harness({ orphan: true, turnWaitCounts });
  await h.run({ key: KEY, timeoutMs: 1000 });
  assert.equal(h.sent[0].status, 403);
  assert.match(h.sent[0].body.error, /已重置或权限已变化/);
  assert.equal(turnWaitCounts.has(KEY), false);
});

console.log('【补发窗口：按已读水位取，不被上限静默截断】');
await ta('积压 40 条 → 只给最老 30 条并标 partial，读数说得出「还有更老的」', async () => {
  const st = {
    unread: [], recentSelfSent: [], lastUnreadSeq: 40, readThroughSeq: 0,
    recentMessages: Array.from({ length: 40 }, (_, i) => ({ seq: i + 1, isSelf: false, text: `m${i + 1}` })),
  };
  const h = harness({ st });
  await h.run({ key: KEY, timeoutMs: 1000 });
  const b = h.sent[0].body;
  assert.equal(b.partial, true);
  assert.equal(b.newMessages.length, 30);
  assert.equal(b.newMessages[0].seq, 1);
  assert.equal(b.newMessages[29].seq, 30);
});
await ta('补发窗口不把自己发的消息当成新消息', async () => {
  const st = {
    unread: [], recentSelfSent: [], lastUnreadSeq: 2, readThroughSeq: 0,
    recentMessages: [{ seq: 1, isSelf: true, text: '我刚说的' }, { seq: 2, isSelf: false, text: '对方说的' }],
  };
  const h = harness({ st });
  await h.run({ key: KEY, timeoutMs: 1000 });
  assert.deepEqual(h.sent[0].body.newMessages.map((m) => m.seq), [2]);
});
await ta('getUnread 关掉时 reply 等待不把 unread 混进 newMessages', async () => {
  const st = {
    unread: [{ seq: 5, isSelf: false, text: '未读' }], recentMessages: [], recentSelfSent: [],
    lastUnreadSeq: 5, readThroughSeq: 0, lastAiReplyAt: 0,
    lastIncomingAt: 1_000_000,
  };
  const h = harness({ st, tools: { getUnread: false } });
  await h.run({ key: KEY, purpose: 'reply', timeoutMs: 1000, quietMs: 1000 });
  assert.deepEqual(h.sent[0].body.newMessages, []);
});

console.log('【reply 等待：静默够了就回，不给沉睡倒计时】');
await ta('reply 等满静默 → quiet:true、purpose:reply，不带 preSleep 字段', async () => {
  const h = harness({ suggestQuietMs: 1000 });
  await h.run({ key: KEY, purpose: 'reply', timeoutMs: 5000, quietMs: 1000 });
  const b = h.sent[0].body;
  assert.equal(b.purpose, 'reply');
  assert.equal(b.quiet, true);
  assert.equal(b.timeout, false);
  assert.equal(b.preSleepWaitMs, undefined);
  assert.equal(b.canSleepNow, undefined);
});
await ta('reply 等待也按硬预算到点收口，边界上不多睡一轮', async () => {
  const h = harness({ suggestQuietMs: 100000 });
  await h.run({ key: KEY, purpose: 'reply', timeoutMs: 900, quietMs: 100000 });
  // DEFAULT_CFG 的 minMs 是 1000，所以硬预算是 1000；边界含等会变成 1001。
  assert.ok(h.sent[0].body.waitedMs <= 1000, `waitedMs=${h.sent[0].body.waitedMs}`);
});

console.log('【缓存护栏：单次等待不许跨过 5 分钟线】');
await ta('请求 600000ms → 实际压到 240000，并把 waitCapped 告诉模型', async () => {
  const cfg = { socialV2: { wait: { minMs: 1000, maxMs: 600000, defaultMs: 600000, minQuietAfterNewMs: 1000 } } };
  const h = harness({ cfg });
  await h.run({ key: KEY, timeoutMs: 600000 });
  const b = h.sent[0].body;
  assert.equal(b.waitCapped, true);
  assert.equal(b.waitCapMs, 240000);
  assert.equal(b.requestedTimeoutMs, 600000);
  // 实际挂起时间不许超过 240s（+ 静默窗口）
  assert.ok(b.waitedMs <= 240000 + 5000, `waitedMs=${b.waitedMs}`);
});

console.log('【收尾提示三分支：只在真能收尾时说能收尾】');
await ta('私聊还有未读没回 → canSleepNow:false，提示先回', async () => {
  const st = {
    unread: [{ seq: 7, isSelf: false, time: 1_000_000, text: '?' }], recentMessages: [], recentSelfSent: [],
    lastUnreadSeq: 7, readThroughSeq: 0, lastAiReplyAt: 0,
  };
  const h = harness({ st });
  await h.run({ key: KEY, timeoutMs: 1000 });
  const b = h.sent[0].body;
  assert.equal(b.canSleepNow, false);
  assert.match(b.hint, /先把它们回掉/);
});
await ta('私聊里只有自己发的消息，不算「有未读没回」，不该拦着她收尾', async () => {
  const st = {
    unread: [{ seq: 2, isSelf: true, time: 1_000_000, text: '我刚说的' }], recentMessages: [], recentSelfSent: [],
    lastUnreadSeq: 2, readThroughSeq: 2, lastAiReplyAt: 0,
  };
  const h = harness({ st });
  await h.run({ key: KEY, timeoutMs: 1000 });
  assert.equal(h.sent[0].body.canSleepNow, true);
});
await ta('沉睡闸门未放行 → canSleepNow:false，给的是「还能待多久」', async () => {
  const h = harness({ blocked: true, resident: { quietMs: 20000, idleMs: 300000, maxIncoming: 500, maxSent: 30, hardHit: false } });
  await h.run({ key: KEY, timeoutMs: 1000 });
  const b = h.sent[0].body;
  assert.equal(b.canSleepNow, false);
  assert.match(b.hint, /还能继续待着/);
  assert.ok(b.preSleepWaitRemainingMs >= 0);
});
await ta('闸门放行 → canSleepNow:true，hint 写明理由', async () => {
  const h = harness({ resident: { quietMs: 400000, idleMs: 300000, maxIncoming: 500, maxSent: 30, hardHit: false, sentHit: true } });
  await h.run({ key: KEY, timeoutMs: 1000 });
  const b = h.sent[0].body;
  assert.equal(b.canSleepNow, true);
  assert.match(b.hint, /可以直接收尾/);
});

console.log('【沉睡前记账：观察窗口只认单次等够的调用】');
await ta('单次等满观察窗口且无新消息 → preSleepWaitSatisfied:true，并记下满足时间', async () => {
  const h = harness({ preSleepWaitMs: 5000 });
  await h.run({ key: KEY, timeoutMs: 5000 });
  assert.equal(h.sent[0].body.preSleepWaitSatisfied, true);
  assert.ok(h.st.preSleepWaitSatisfiedAt > 0);
});
await ta('短等待（不足观察窗口）→ 不满足，且累计清零', async () => {
  const h = harness({ preSleepWaitMs: 5000 });
  h.st.preSleepWaitAccumMs = 9999;
  await h.run({ key: KEY, timeoutMs: 1000 });
  assert.equal(h.sent[0].body.preSleepWaitSatisfied, false);
  assert.equal(h.st.preSleepWaitAccumMs, 0);
});
await ta('等待期间有新消息、且没等满观察窗口 → 不记为一次有效观察（preSleepCountsAsObservation:false）', async () => {
  const h = harness({ preSleepWaitMs: 5000 });
  h.onSleep = (st) => {
    if (st.lastUnreadSeq === 0) { st.lastUnreadSeq = 1; st.recentMessages.push({ seq: 1, isSelf: false, text: 'hi' }); }
  };
  await h.run({ key: KEY, timeoutMs: 1000 });
  assert.equal(h.sent[0].body.countsAsObservation, false);
});
await ta('等待期间有新消息、且等满观察窗口 → 记为有效观察（countsAsObservation:true）', async () => {
  const h = harness({ preSleepWaitMs: 1000 });
  h.onSleep = (st) => {
    if (st.lastUnreadSeq === 0) { st.lastUnreadSeq = 1; st.recentMessages.push({ seq: 1, isSelf: false, text: 'hi' }); }
  };
  await h.run({ key: KEY, timeoutMs: 5000 });
  assert.equal(h.sent[0].body.countsAsObservation, true);
});

console.log('【副作用：该清的清、该存的存】');
await ta('进入等待时取消回复检查定时器；非 reply 等待结束会 save 状态', async () => {
  const h = harness();
  await h.run({ key: KEY, timeoutMs: 1000 });
  assert.equal(h.calls.cancel, 1);
  assert.equal(h.calls.saved, 1);
});
await ta('reply 等待不写状态（它不改沉睡相关字段）', async () => {
  const h = harness();
  await h.run({ key: KEY, purpose: 'reply', timeoutMs: 1000, quietMs: 1000 });
  assert.equal(h.calls.saved, 0);
});
await ta('等待结束租约被释放，计数在 arrived 时归零', async () => {
  const turnWaitCounts = new Map();
  const h = harness({
    turnWaitCounts,
    onSleep: (st) => {
      if (st.lastUnreadSeq === 0) {
        st.lastUnreadSeq = 1;
        st.recentMessages.push({ seq: 1, isSelf: false, text: 'hi' });
      }
    },
  });
  await h.run({ key: KEY, timeoutMs: 5000 });
  assert.equal(h.deps.activeWaits.size, 0);
  assert.equal(turnWaitCounts.has(KEY), false);
});

console.log('【预算回退：cfg 没给 defaultMs、body 没给 timeoutMs 时，按 30000 缺省再被 maxMs 钳制，不能立刻空返】');
await ta('缺省预算来自 30000 回退，挂起时长要走到钳制后的预算而不是 0', async () => {
  const cfg = { socialV2: { wait: { minMs: 1000, maxMs: 10000, minQuietAfterNewMs: 1000 } } };
  const h = harness({ cfg });
  await h.run({ key: KEY });
  const b = h.sent[0].body;
  assert.equal(b.arrived, false);
  assert.equal(b.timeout, true);
  // 原实现：defaultMs=30000 → 被 maxMs=10000 钳制，循环要走到约 10000ms；
  // 变异成 && 后 defaultMs 变 NaN，循环条件 <NaN 直接不进，waitedMs≈0。
  assert.ok(b.waitedMs >= 9000, `waitedMs=${b.waitedMs}`);
});

console.log('【积压未回判定：早于上次 AI 回复时刻的未读不算待办，不能拦着收尾】');
await ta('未读消息时间早于 lastAiReplyAt → 不算积压，canSleepNow:true', async () => {
  const st = {
    unread: [{ seq: 9, isSelf: false, time: 100000, text: '旧消息（已经回过）' }],
    recentMessages: [], recentSelfSent: [], lastUnreadSeq: 9, readThroughSeq: 0, lastAiReplyAt: 200000,
  };
  const h = harness({ st });
  await h.run({ key: KEY, timeoutMs: 1000 });
  const b = h.sent[0].body;
  assert.equal(b.canSleepNow, true);
  assert.doesNotMatch(b.hint || '', /先把它们回掉/);
});

console.log('【timeout 字段：无到达且未到硬预算（请求被中止）也要报 timeout:true】');
await ta('等待中途被关闭、没等到消息、耗时不足预算 → timeout:true', async () => {
  let closeFn = null;
  const h = harness({
    onReqClose: (ev, fn) => { if (ev === 'close') closeFn = fn; },
    onSleep: () => { if (closeFn) { const f = closeFn; closeFn = null; f(); } },
  });
  await h.run({ key: KEY, timeoutMs: 5000 });
  const b = h.sent[0].body;
  assert.equal(b.arrived, false);
  assert.ok(b.waitedMs < 5000, `waitedMs=${b.waitedMs}`);
  // 原实现 timeout = !arrived || (...)，!arrived 已为 true；变异成 && 后因未到预算，timeout 变 false。
  assert.equal(b.timeout, true);
});

console.log('【出口复核：令牌入口放行、等待后失效 → 403，不能带 200 出去】');
await ta('令牌读权限在等待期间失效 → 403「会话已重置或权限已变化」', async () => {
  let calls = 0;
  const h = harness({ headers: { 'x-agent-token': 't' } });
  // 入口闸放行（第 1 次调用 true），出口复核时失效（第 2 次调用 false）。
  h.deps.tokenCanReadSession = () => { calls += 1; return calls <= 1; };
  await h.run({ key: KEY, timeoutMs: 1000 });
  assert.equal(h.sent[0].status, 403);
  assert.match(h.sent[0].body.error, /已重置或权限已变化/);
});

console.log('【reply 等待：等待期间新到的消息把静默起点重置为到达时刻】');
await ta('reply 等待中新消息重置 lastNewAt，到达后按新静默窗口收口', async () => {
  let pushed = false;
  const h = harness({
    suggestQuietMs: 1000,
    onSleep: (st) => {
      if (!pushed && st.lastUnreadSeq === 0) {
        pushed = true;
        st.lastUnreadSeq = 1;
        st.lastIncomingAt = h.clock.now;
      }
    },
  });
  await h.run({ key: KEY, purpose: 'reply', timeoutMs: 5000, quietMs: 1000 });
  const b = h.sent[0].body;
  assert.equal(b.arrived, true);
  assert.equal(b.quiet, true);
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail) process.exitCode = 1;