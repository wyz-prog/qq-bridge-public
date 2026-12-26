// 第十二刀：send-poke 搬家守卫。这是发送族的第一刀，断言重点不是「能不能发」，
// 而是「该拦的一定拦住，且拦的理由和文案与搬家前逐字一致」——发送链路的错误文案
// 是运维唯一的线索，改一个字就可能让下一次排障走错方向。
import assert from 'node:assert/strict';
import { createSendPokeRoute } from '../src/console-routes/console-routes-social-poke.js';

let pass = 0;
let fail = 0;
async function ta(name, fn) {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '\n      ' + (e && e.message)); }
}

const AGENT = { 'x-agent-token': 'good' };

function makeSt(over = {}) {
  return { sendTimes: [], recentMessages: [], wakeConfig: { noActionCount: 3 }, ...over };
}

function makeHarness(opts = {}) {
  const sent = [];
  const calls = { raw: [], log: [], activity: [], save: 0, guard: 0, memberCheck: [], name: [] };
  const st = opts.state || makeSt();
  const deps = {
    readBody: async () => opts.body || {},
    sendJson: (body, status) => sent.push({ body, status: status || 200 }),
    currentMode: opts.currentMode !== undefined ? opts.currentMode : 'reserved2',
    tokenCanSendTo: () => opts.tokenOk !== false,
    v2SessionAllowed: () => opts.sessionAllowed !== false,
    v2ToolEnabled: () => opts.toolEnabled !== false,
    paused: () => opts.paused === true,
    modeAllowed: () => opts.modeAllowed !== false,
    cfg: opts.cfg || { socialV2: { send: {}, context: { recentLimit: 3 } } },
    shouldBlockSilentReply: () => opts.silent === true,
    assertGroupMember: async (gid, uid) => { calls.memberCheck.push([gid, uid]); return opts.memberError || null; },
    getSocialV2State: () => st,
    captureSendGuard: () => () => { calls.guard += 1; if (opts.guardThrows) { const e = new Error('模式已切换'); e.statusCode = 403; throw e; } },
    bot: { raw: async (action, params) => { calls.raw.push([action, params]); if (opts.rawThrows) throw new Error('OneBot 超时'); } },
    resolveGroupMemberName: async (gid, uid) => { calls.name.push([gid, uid]); return opts.memberName !== undefined ? opts.memberName : '老王'; },
    isOwnPrivateKey: () => opts.isOwnerChat === true,
    saveSocialV2State: () => { calls.save += 1; },
    log: (...a) => calls.log.push(a.join(' ')),
    appendActivity: (t) => calls.activity.push(t),
  };
  const route = createSendPokeRoute(deps);
  return {
    st,
    calls,
    call: async (body, headers) => {
      deps.readBody = async () => body || opts.body || {};
      const handled = await route({
        req: { method: 'POST', headers: headers !== undefined ? headers : (opts.noToken ? {} : AGENT) },
        url: new URL('http://127.0.0.1/api/socialV2/send-poke'),
      });
      return { handled, sent, calls };
    },
  };
}

const main = async () => {
  console.log('\n[1] 守卫顺序：该拦的一条都不能少');
  const cases = [
    ['缺 key → 400「key 不能为空」', {}, {}, 400, 'key 不能为空'],
    ['无 agent token → 403（reserved2 发送必须带 token）', { key: 'group:1', targetUserId: '2' }, { noToken: true }, 403, 'reserved2 模式发送拍一拍必须携带 agent token'],
    ['token 无权 → 403「agent token 无效」', { key: 'group:1', targetUserId: '2' }, { tokenOk: false }, 403, 'agent token 无效'],
    ['不在模式范围 → 403', { key: 'group:1', targetUserId: '2' }, { sessionAllowed: false }, 403, '目标不在当前模式允许范围内'],
    ['工具未启用 → 403「工具未启用：qq_send_poke」', { key: 'group:1', targetUserId: '2' }, { toolEnabled: false }, 403, '工具未启用：qq_send_poke'],
    ['二代暂停 → 403', { key: 'group:1', targetUserId: '2' }, { paused: true }, 403, '二代 AI 已暂停，不能发送拍一拍'],
    ['key 格式错 → 400', { key: 'g1', targetUserId: '2' }, {}, 400, 'key 格式应为 group:群号 或 private:QQ号'],
    ['modeAllowed 拦 → 403「当前模式不允许操作该会话」', { key: 'group:1', targetUserId: '2' }, { modeAllowed: false }, 403, '当前模式不允许操作该会话'],
    ['静默 → 403', { key: 'group:1', targetUserId: '2' }, { silent: true }, 403, '静默模式已开启，当前不允许拍一拍'],
    ['群聊缺 targetUserId → 400', { key: 'group:1' }, {}, 400, '群聊拍一拍必须指定 targetUserId（要拍的群友 QQ 号）'],
    ['targetUserId 非正整数 → 400', { key: 'group:1', targetUserId: 'abc' }, {}, 400, 'targetUserId 必须是正整数 QQ 号'],
    ['不是群成员 → 403，且把上游文案原样透出', { key: 'group:1', targetUserId: '2' }, { memberError: '该用户不在群里' }, 403, '该用户不在群里'],
  ];
  for (const [name, body, opt, status, msg] of cases) {
    await ta(name, async () => {
      const h = makeHarness(opt);
      const r = await h.call(body);
      assert.equal(r.sent[0].status, status);
      assert.equal(r.sent[0].body.error, msg);
      assert.equal(r.calls.raw.length, 0, '被拦下时绝不能真的发');
    });
  }

  await ta('非 reserved2 → 403，文案里必须带出当前模式（运维靠这句判断是不是重启没好）', async () => {
    const h = makeHarness({ currentMode: 'reserved1' });
    const r = await h.call({ key: 'group:1', targetUserId: '2' });
    assert.equal(r.sent[0].status, 403);
    assert.match(r.sent[0].body.error, /当前模式 reserved1/);
    assert.match(r.sent[0].body.error, /不用反复探测/);
  });

  await ta('key 为空先于模式判断：非 reserved2 且 key 空，先报 key（否则重启期间会误报模式问题）', async () => {
    const h = makeHarness({ currentMode: 'idle' });
    const r = await h.call({});
    assert.equal(r.sent[0].body.error, 'key 不能为空');
  });

  await ta('私聊不需要 targetUserId，也不问成员资格', async () => {
    const h = makeHarness({ isOwnerChat: true });
    const r = await h.call({ key: 'private:<qq-id>' });
    assert.equal(r.sent[0].body.ok, true);
    assert.equal(r.calls.memberCheck.length, 0);
  });

  console.log('\n[2] 频率上限');
  await ta('每分钟上限：已发 1 条、上限 2 → 第 2 条放行', async () => {
    const st = makeSt({ sendTimes: [Date.now() - 1000] });
    const h = makeHarness({ state: st, cfg: { socialV2: { send: { maxSendPerMinute: 2 }, context: { recentLimit: 100 } } } });
    const r = await h.call({ key: 'group:1', targetUserId: '2' });
    assert.equal(r.sent[0].body.ok, true);
  });

  await ta('每分钟上限：已发 2 条、上限 2 → 429，且不发', async () => {
    const now = Date.now();
    const st = makeSt({ sendTimes: [now - 1000, now - 2000] });
    const h = makeHarness({ state: st, cfg: { socialV2: { send: { maxSendPerMinute: 2 }, context: { recentLimit: 100 } } } });
    const r = await h.call({ key: 'group:1', targetUserId: '2' });
    assert.equal(r.sent[0].status, 429);
    assert.equal(r.sent[0].body.error, '发送频率超限，请稍后再试');
    assert.equal(r.calls.raw.length, 0);
  });

  await ta('每小时上限生效：一分钟内只 1 条但一小时已满 → 429', async () => {
    const now = Date.now();
    const st = makeSt({ sendTimes: [now - 30 * 60000, now - 40 * 60000] });
    const h = makeHarness({ state: st, cfg: { socialV2: { send: { maxSendPerMinute: 10, maxSendPerHour: 2 }, context: { recentLimit: 100 } } } });
    const r = await h.call({ key: 'group:1', targetUserId: '2' });
    assert.equal(r.sent[0].status, 429);
  });

  await ta('上限设 0 = 不限（两个 0 都不能拦）', async () => {
    const now = Date.now();
    const st = makeSt({ sendTimes: [now - 1000, now - 2000, now - 3000] });
    const h = makeHarness({ state: st, cfg: { socialV2: { send: { maxSendPerMinute: 0, maxSendPerHour: 0 }, context: { recentLimit: 100 } } } });
    const r = await h.call({ key: 'group:1', targetUserId: '2' });
    assert.equal(r.sent[0].body.ok, true);
  });

  console.log('\n[3] 成功路径');
  await ta('群聊：调 group_poke(group_id, user_id)，并记进最近消息（isOwner=false）', async () => {
    const h = makeHarness({ state: makeSt(), cfg: { socialV2: { send: {}, context: { recentLimit: 100 } } } });
    const r = await h.call({ key: 'group:123', targetUserId: '456' });
    assert.equal(r.sent[0].body.ok, true);
    assert.deepEqual(r.calls.raw, [['group_poke', { group_id: 123, user_id: 456 }]]);
    const msg = h.st.recentMessages.at(-1);
    assert.equal(msg.text, '[拍一拍] 你拍了拍 老王');
    assert.equal(msg.isOwner, false);
    assert.equal(msg.kind, 'poke');
    assert.equal(msg.poke.groupId, '123');
    assert.equal(r.calls.save, 1);
  });

  await ta('私聊对端是老大 → 记「老大」，不是「对方」', async () => {
    const h = makeHarness({ isOwnerChat: true, cfg: { socialV2: { send: {}, context: { recentLimit: 100 } } } });
    await h.call({ key: 'private:<qq-id>' });
    assert.equal(h.st.recentMessages.at(-1).text, '[拍一拍] 你拍了拍 老大');
    assert.equal(h.st.recentMessages.at(-1).poke.groupId, null);
    // 私聊没传 targetUserId，poke.targetId 必须退回会话 id（否则面板上「拍的谁」是空）
    assert.equal(h.st.recentMessages.at(-1).poke.targetId, '<qq-id>');
  });

  await ta('私聊对端不是老大 → 记「对方」（她不该猜）', async () => {
    const h = makeHarness({ isOwnerChat: false, cfg: { socialV2: { send: {}, context: { recentLimit: 100 } } } });
    await h.call({ key: 'private:999' });
    assert.equal(h.st.recentMessages.at(-1).text, '[拍一拍] 你拍了拍 对方');
  });

  await ta('群成员名拿不到 → 退回 QQ 号，不报错', async () => {
    const h = makeHarness({ memberName: '', cfg: { socialV2: { send: {}, context: { recentLimit: 100 } } } });
    await h.call({ key: 'group:123', targetUserId: '456' });
    assert.equal(h.st.recentMessages.at(-1).text, '[拍一拍] 你拍了拍 456');
  });

  await ta('成功后：lastActionAt / lastAiReplyAt 刷新、noActionCount 归零、睡前等待三计时清零', async () => {
    const st = makeSt({ preSleepWaitSatisfiedAt: 9, preSleepWaitObservedAt: 9, preSleepWaitAccumMs: 9 });
    const h = makeHarness({ state: st, cfg: { socialV2: { send: {}, context: { recentLimit: 100 } } } });
    await h.call({ key: 'group:123', targetUserId: '456' });
    assert.ok(st.lastActionAt > 0);
    assert.equal(st.wakeConfig.noActionCount, 0);
    assert.equal(st.preSleepWaitSatisfiedAt, 0);
    assert.equal(st.preSleepWaitAccumMs, 0);
  });

  await ta('recentLimit 截断：上限 3 时消息数组不超 3 条', async () => {
    const st = makeSt({ recentMessages: [{ text: 'a' }, { text: 'b' }, { text: 'c' }] });
    const h = makeHarness({ state: st, cfg: { socialV2: { send: {}, context: { recentLimit: 3 } } } });
    await h.call({ key: 'group:123', targetUserId: '456' });
    assert.equal(st.recentMessages.length, 3);
    assert.equal(st.recentMessages.at(-1).kind, 'poke');
  });

  await ta('成功要留两条痕：log 与 appendActivity', async () => {
    const h = makeHarness({ cfg: { socialV2: { send: {}, context: { recentLimit: 100 } } } });
    await h.call({ key: 'group:123', targetUserId: '456' });
    assert.match(h.calls.log.at(-1), /工具拍一拍 group:123 -> 456/);
    assert.match(h.calls.activity.at(-1), /工具拍一拍 -> 456/);
  });

  console.log('\n[4] 失败路径：配额必须回滚');
  await ta('bot.raw 抛错 → 500，sendTimes 回滚（失败不能吃配额）', async () => {
    const h = makeHarness({ rawThrows: true, cfg: { socialV2: { send: {}, context: { recentLimit: 100 } } } });
    const r = await h.call({ key: 'group:123', targetUserId: '456' });
    assert.equal(r.sent[0].status, 500);
    assert.match(r.sent[0].body.error, /拍一拍失败：OneBot 超时/);
    assert.equal(h.st.sendTimes.length, 0, '失败后计数必须回到 0');
    assert.equal(h.calls.save, 0, '失败不落盘');
  });

  await ta('发送前二次守卫抛 403 → 透出 403 与守卫自己的文案', async () => {
    const h = makeHarness({ guardThrows: true, cfg: { socialV2: { send: {}, context: { recentLimit: 100 } } } });
    const r = await h.call({ key: 'group:123', targetUserId: '456' });
    assert.equal(r.sent[0].status, 403);
    assert.match(r.sent[0].body.error, /模式已切换/);
    assert.equal(r.calls.raw.length, 0);
  });

  await ta('守卫二次拦静默（第一次没拦、第二次拦）也不能发', async () => {
    let first = true;
    const sent = [];
    const deps = {
      readBody: async () => ({ key: 'group:123', targetUserId: '456' }),
      sendJson: (b, s) => sent.push({ body: b, status: s || 200 }),
      currentMode: 'reserved2',
      tokenCanSendTo: () => true,
      v2SessionAllowed: () => true,
      v2ToolEnabled: () => true,
      paused: () => false,
      modeAllowed: () => true,
      cfg: { socialV2: { send: {}, context: { recentLimit: 100 } } },
      shouldBlockSilentReply: () => { const v = !first; first = false; return v; },
      assertGroupMember: async () => null,
      getSocialV2State: () => makeSt(),
      captureSendGuard: () => () => {},
      bot: { raw: async () => { throw new Error('不该发'); } },
      resolveGroupMemberName: async () => '老王',
      isOwnPrivateKey: () => false,
      saveSocialV2State: () => {},
      log: () => {},
      appendActivity: () => {},
    };
    await createSendPokeRoute(deps)({ req: { method: 'POST', headers: AGENT }, url: new URL('http://x/api/socialV2/send-poke') });
    assert.equal(sent[0].status, 403);
    assert.equal(sent[0].body.error, '拍一拍失败：静默模式已开启，当前不允许拍一拍');
  });

  console.log('\n[5] 补测：返回体字段、非法键、id=0 边界、挡下不动账');

  await ta('成功返回体逐字段：群聊 targetUserId 原样透传，不只断 ok', async () => {
    const h = makeHarness({ cfg: { socialV2: { send: {}, context: { recentLimit: 100 } } } });
    const r = await h.call({ key: 'group:123', targetUserId: '456' });
    assert.deepEqual(r.sent[0].body, { ok: true, key: 'group:123', kind: 'group', targetUserId: '456' });
  });

  await ta('成功返回体：私聊不传 targetUserId 时退回会话 id', async () => {
    const h = makeHarness({ isOwnerChat: false, cfg: { socialV2: { send: {}, context: { recentLimit: 100 } } } });
    const r = await h.call({ key: 'private:999' });
    assert.deepEqual(r.sent[0].body, { ok: true, key: 'private:999', kind: 'private', targetUserId: '999' });
  });

  await ta('缺参/类型错：key 只有前缀 group: → 400 key 格式', async () => {
    const h = makeHarness({});
    const r = await h.call({ key: 'group:', targetUserId: '2' });
    assert.equal(r.sent[0].status, 400);
    assert.equal(r.sent[0].body.error, 'key 格式应为 group:群号 或 private:QQ号');
    assert.equal(r.calls.raw.length, 0);
  });

  await ta('缺参/类型错：private:abc 非数字 → 400 key 格式', async () => {
    const h = makeHarness({});
    const r = await h.call({ key: 'private:abc' });
    assert.equal(r.sent[0].status, 400);
    assert.equal(r.sent[0].body.error, 'key 格式应为 group:群号 或 private:QQ号');
    assert.equal(r.calls.raw.length, 0);
  });

  await ta('缺参/类型错：key 传成数字类型 → 400 key 格式', async () => {
    const h = makeHarness({});
    const r = await h.call({ key: 12345, targetUserId: '2' });
    assert.equal(r.sent[0].status, 400);
    assert.equal(r.sent[0].body.error, 'key 格式应为 group:群号 或 private:QQ号');
    assert.equal(r.calls.raw.length, 0);
  });

  await ta('边界：group:0（id=0）→ 403「当前模式不允许操作该会话」，不发不动账', async () => {
    const st = makeSt({ sendTimes: [Date.now() - 1000], recentMessages: [{ text: '旧消息' }] });
    const h = makeHarness({ state: st, cfg: { socialV2: { send: {}, context: { recentLimit: 100 } } } });
    const r = await h.call({ key: 'group:0', targetUserId: '2' });
    assert.equal(r.sent[0].status, 403);
    assert.equal(r.sent[0].body.error, '当前模式不允许操作该会话');
    assert.equal(r.calls.raw.length, 0);
    assert.equal(st.sendTimes.length, 1, '被挡下不能推进 sendTimes');
    assert.equal(st.recentMessages.length, 1, '被挡下不能写 recentMessages');
    assert.equal(st.recentMessages[0].text, '旧消息');
  });

  await ta('边界：private:0（id=0）→ 403 同一文案，私聊也不能放过 0', async () => {
    const st = makeSt({});
    const h = makeHarness({ state: st, cfg: { socialV2: { send: {}, context: { recentLimit: 100 } } } });
    const r = await h.call({ key: 'private:0' });
    assert.equal(r.sent[0].status, 403);
    assert.equal(r.sent[0].body.error, '当前模式不允许操作该会话');
    assert.equal(r.calls.raw.length, 0);
    assert.equal(st.sendTimes.length, 0);
    assert.equal(st.recentMessages.length, 0);
  });

  await ta('边界：push 后 recentMessages 正好等于上限，旧消息全保留不裁', async () => {
    const st = makeSt({ recentMessages: [{ text: 'a' }, { text: 'b' }] });
    const h = makeHarness({ state: st, cfg: { socialV2: { send: {}, context: { recentLimit: 3 } } } });
    await h.call({ key: 'group:123', targetUserId: '456' });
    assert.equal(st.recentMessages.length, 3, '恰好 3 条，不裁不增');
    assert.equal(st.recentMessages[0].text, 'a');
    assert.equal(st.recentMessages[1].text, 'b');
    assert.equal(st.recentMessages.at(-1).kind, 'poke');
  });

  await ta('边界：sendTimes 已有 500 条，成功发送后裁到正好 500，最旧一条被挤出', async () => {
    const now = Date.now();
    const prefill = Array.from({ length: 500 }, (_, i) => now - (i + 1) * 1000);
    const st = makeSt({ sendTimes: prefill });
    const h = makeHarness({ state: st, cfg: { socialV2: { send: {}, context: { recentLimit: 100 } } } });
    const r = await h.call({ key: 'group:123', targetUserId: '456' });
    assert.equal(r.sent[0].body.ok, true);
    assert.equal(st.sendTimes.length, 500, '裁剪后恰好 500');
    assert.equal(st.sendTimes[0], prefill[1], '最旧一条（prefill[0]）被挤出');
    assert.equal(st.sendTimes.at(-1) >= now, true, '新发的一条在末尾（时间点由实现内部取，只能断范围）');
    // 2026-12-19 CI 上这条红过：测试用自己开头取的 now 当期望值，实现是在 call 内部又取一次
    // Date.now()，慢机或跨毫秒就是 +1ms，精确相等必然抖。白盒时间只能断区间。
    assert.equal(st.sendTimes.at(-1) <= Date.now() + 1000, true, '新发的时间不该跑到未来');
  });

  await ta('幂等：modeAllowed 拦 403，sendTimes/recentMessages 原样不动、不落盘', async () => {
    const st = makeSt({ sendTimes: [Date.now() - 1000], recentMessages: [{ text: '旧消息' }] });
    const h = makeHarness({ state: st, modeAllowed: false, cfg: { socialV2: { send: {}, context: { recentLimit: 100 } } } });
    const r = await h.call({ key: 'group:1', targetUserId: '2' });
    assert.equal(r.sent[0].status, 403);
    assert.equal(r.sent[0].body.error, '当前模式不允许操作该会话');
    assert.equal(r.calls.raw.length, 0);
    assert.equal(st.sendTimes.length, 1, '被拦不能推进 sendTimes');
    assert.equal(st.recentMessages.length, 1, '被拦不能写 recentMessages');
    assert.equal(h.calls.save, 0, '被拦不落盘');
  });

  await ta('幂等：429 频率超限，已记的 sendTimes 一条都不动、不落盘', async () => {
    const now = Date.now();
    const st = makeSt({ sendTimes: [now - 1000, now - 2000] });
    const h = makeHarness({ state: st, cfg: { socialV2: { send: { maxSendPerMinute: 2 }, context: { recentLimit: 100 } } } });
    const r = await h.call({ key: 'group:1', targetUserId: '2' });
    assert.equal(r.sent[0].status, 429);
    assert.equal(st.sendTimes.length, 2, '被限流不能吃配额');
    assert.equal(h.calls.save, 0, '被限流不落盘');
  });

  console.log('\n[6] 路由表');
  await ta('别的路径返回 false', async () => {
    const deps = { readBody: async () => ({}), sendJson: () => {}, currentMode: 'reserved2' };
    const handled = await createSendPokeRoute(deps)({ req: { method: 'POST', headers: {} }, url: new URL('http://x/api/socialV2/send-message') });
    assert.equal(handled, false);
  });

  console.log(`\n${pass} 通过 / ${fail} 失败`);
  if (fail) process.exitCode = 1;
};

main();