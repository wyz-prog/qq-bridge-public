// src/console-routes-social-send-message.js 单测：32 个依赖全 stub，只测本模块的判断顺序与副作用。
// 2026-12-13 第二十刀（socialV2/send-message 280 行搬出）。
import { createSendMessageRoute } from '../src/console-routes/console-routes-social-send-message.js';
import { mock } from 'node:test';

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  fail++; fails.push(`${name}${extra ? ' — ' + extra : ''}`);
}
function eq(name, actual, expected) {
  ok(name, JSON.stringify(actual) === JSON.stringify(expected), `期望 ${JSON.stringify(expected)}，实得 ${JSON.stringify(actual)}`);
}

const URL_SEND = { pathname: '/api/socialV2/send-message' };
const post = (extra) => ({ method: 'POST', headers: { 'x-agent-token': 'tok' }, ...(extra || {}) });

function mkDeps(over) {
  const sent = [];
  const calls = { send: 0, recorded: [], saved: 0, activity: [], scheduled: 0, serve: 0, cleaned: 0, logs: [], steered: 0 };
  const st = { sendTimes: [], lastAiReplyAt: 0, lastActionAt: 0, wakeConfig: { noActionCount: 3 }, unread: [], recentSelfSent: [] };
  const deps = {
    readBody: async () => ({ key: 'group:100', messages: ['你好'] }),
    groupBudgetSendError: () => null,
    sendJson: (o, code) => sent.push({ o, code }),
    cfg: { socialV2: { send: {} } },
    pickSendMaxChars: () => 500,
    log: (m) => calls.logs.push(m),
    applyRepeatGuardV2: ({ messages }) => ({ messages, dropped: [] }),
    tokenCanSendTo: () => true,
    v2SessionAllowed: () => true,
    v2ToolEnabled: () => true,
    currentMode: 'reserved2',
    modeAllowed: () => true,
    resolveAtTargetV2: async () => ({}),
    shouldBlockSilentReply: () => false,
    cleanOutbound: (key, text) => { calls.cleaned++; return { ok: true, text }; },
    computeGapsV2: () => [0],
    getSocialV2State: () => st,
    readThroughSeqV2: () => 10,
    peopleEmotion: { snapshot: () => ({ fatigueLoad: 0 }) },
    saveSocialV2State: () => { calls.saved++; },
    resolveReplyTargetV2: async () => ({ info: { id: 1 }, messageId: 1 }),
    sendMessagesV2: async (key, msgs) => msgs.map((m) => ({ text: m })),
    resolveReadDelayV2: () => 0,
    recordSentMessagesV2: (key, list) => calls.recorded.push(list.length),
    recordServeSuccessFor: () => { calls.serve++; },
    appendActivity: (s) => calls.activity.push(s),
    scheduleReplyCheckV2: () => { calls.scheduled++; },
    findCjkSpaceWarning: () => null,
    findSplitBoundaryWarning: () => null,
    noteModelMessagesV2: () => { calls.steered++; },
    steerStats: { captured: 0, messages: 0, lastAt: 0, lastKey: '' },
    turnDeliveredSeqs: new Map()
  };
  return { deps: { ...deps, ...(over || {}) }, sent, st, calls };
}

async function run() {
  // 1 路由未命中
  {
    const { deps, sent } = mkDeps();
    const h = createSendMessageRoute(deps);
    eq('GET 不处理', await h({ method: 'GET', headers: {} }, URL_SEND), false);
    eq('别的路径不处理', await h(post(), { pathname: '/api/socialV2/send-burst' }), false);
    eq('未命中不写响应', sent.length, 0);
  }

  // 2 群额度闸门
  {
    const { deps, sent } = mkDeps({ groupBudgetSendError: () => '本群今日额度已用完' });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('额度 403', sent[0].code, 403);
    eq('额度文案', sent[0].o.error, '本群今日额度已用完');
  }

  // 3 messages 四形态
  {
    const a = mkDeps({ readBody: async () => ({ key: 'group:100', messages: '["一","二"]' }) });
    await createSendMessageRoute(a.deps)(post(), URL_SEND);
    eq('JSON 数组串 → 两条', a.sent[0].o.sent, 2);

    const b = mkDeps({ readBody: async () => ({ key: 'group:100', messages: '"单条"' }) });
    await createSendMessageRoute(b.deps)(post(), URL_SEND);
    eq('JSON 字符串 → 一条', b.sent[0].o.sent, 1);

    const c = mkDeps({ readBody: async () => ({ key: 'group:100', messages: '  纯文本  ' }) });
    await createSendMessageRoute(c.deps)(post(), URL_SEND);
    eq('纯文本 → 一条', c.sent[0].o.sent, 1);

    const d = mkDeps({ readBody: async () => ({ key: 'group:100', messages: ['  ', null] }) });
    await createSendMessageRoute(d.deps)(post(), URL_SEND);
    eq('全空白 400', d.sent[0].o.error, 'key 和 messages 不能为空');
  }

  // 3b 出门重复闸（2026-12-25 加的兜底）：待发内容是 10 分钟内已发两句的拼接 → 409，且日志带 [dup-out]。
  // 现场是 private 私聊 00:45 那三轮（第三条不是新话，是前两条拼起来重发）。
  {
    const a1 = '行啊，装睡就装睡，眼给你闭上。';
    const a2 = '就一条规矩：我闭着眼，随你；我睁眼的那一下，你得给我站直。';
    const merged = `${a1} ${a2}`;
    const now = Date.now();
    const { deps, sent, st, calls } = mkDeps({ readBody: async () => ({ key: 'private:100', messages: [merged] }) });
    st.recentSelfSent = [{ text: a1, time: now - 60_000 }, { text: a2, time: now - 30_000 }];
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('拼接复述 → 409', sent[0].code, 409);
    eq('拼接复述 → duplicateBlocked', sent[0].o.duplicateBlocked, true);
    ok('日志带 [dup-out] 前缀', calls.logs.some((m) => m.includes('[dup-out]')));
    eq('重复闸拦下时不该真发出去', calls.recorded.length, 0);
  }

  // 4 空 key
  {
    const { deps, sent } = mkDeps({ readBody: async () => ({ key: '  ', messages: ['一'] }) });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('空 key 400', sent[0].code, 400);
  }

  // 5 带引用时不做窄条件拆分（引用只能落在一条上）
  {
    let sentTo = null;
    // 这句按 splitCjkSpacePair 的判据（两段各 ≥3 字、首尾都是中文）确定会被拆，所以能真正验到「带引用不拆」
    const { deps } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['你们聊吃的 我困了'], replyToMessageId: '5' }),
      sendMessagesV2: async (k, msgs) => { sentTo = msgs.slice(); return msgs.map(() => ({})); }
    });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('带引用不拆', sentTo, ['你们聊吃的 我困了']);
  }

  // 5b 无引用时同一句要拆成两条
  {
    let sentTo = null;
    const { deps } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['你们聊吃的 我困了'] }),
      sendMessagesV2: async (k, msgs) => { sentTo = msgs.slice(); return msgs.map(() => ({})); }
    });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('无引用时拆两条', sentTo, ['你们聊吃的', '我困了']);
  }

  // 6 复读全灭
  {
    const { deps, sent } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一', '二'] }),
      applyRepeatGuardV2: () => ({ messages: [], dropped: [{ notice: '刚说过「一」' }, { notice: '刚说过「二」' }] })
    });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('复读全灭 400', sent[0].code, 400);
    eq('带 repeatBlocked', sent[0].o.repeatBlocked, true);
    eq('逐条列出', sent[0].o.error, '刚说过「一」\n刚说过「二」');
  }

  // 7 burstEnabled=false 多条
  {
    const { deps, sent } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一', '二'] }),
      cfg: { socialV2: { send: { burstEnabled: false } } }
    });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('禁用多条 403', sent[0].code, 403);
  }

  // 8 五道闸门
  {
    const a = mkDeps({ tokenCanSendTo: () => false });
    await createSendMessageRoute(a.deps)(post(), URL_SEND);
    eq('token 403', a.sent[0].o.error, 'agent token 无效');

    const b = mkDeps({ v2SessionAllowed: () => false });
    await createSendMessageRoute(b.deps)(post(), URL_SEND);
    eq('会话 403', b.sent[0].o.error, '目标不在当前模式允许范围内');

    const c = mkDeps({ v2ToolEnabled: () => false });
    await createSendMessageRoute(c.deps)(post(), URL_SEND);
    eq('工具 403', c.sent[0].o.error, '工具未启用：qq_send_message');

    const d = mkDeps({ currentMode: 'legacy' });
    await createSendMessageRoute(d.deps)(post(), URL_SEND);
    eq('非 reserved2 403', d.sent[0].code, 403);

    // 身份票（服务主体长期票）豁免模式闸：legacy 也放行；会话票（identityTokenOk 判 false）仍须 reserved2。
    const f = mkDeps({ currentMode: 'legacy', identityTokenOk: () => true });
    await createSendMessageRoute(f.deps)(post(), URL_SEND);
    eq('身份票 legacy 豁免模式闸', f.sent[0].code !== 403, true);

    const g = mkDeps({ currentMode: 'legacy', identityTokenOk: () => false });
    await createSendMessageRoute(g.deps)(post(), URL_SEND);
    eq('会话票 legacy 仍 403', g.sent[0].code, 403);

    const e = mkDeps();
    await createSendMessageRoute(e.deps)(post({ headers: {} }), URL_SEND);
    eq('缺 agent token 403', e.sent[0].o.error, 'reserved2 模式发送必须携带 agent token');
  }

  // 9 key 格式 / id / modeAllowed / @ 解析失败 / 静默 / 引用格式
  {
    const a = mkDeps({ readBody: async () => ({ key: 'group-1', messages: ['一'] }) });
    await createSendMessageRoute(a.deps)(post(), URL_SEND);
    eq('key 格式 400', a.sent[0].o.error, 'key 格式应为 group:群号 或 private:QQ号');

    const b = mkDeps({ readBody: async () => ({ key: 'group:0', messages: ['一'] }) });
    await createSendMessageRoute(b.deps)(post(), URL_SEND);
    eq('id 非法 403', b.sent[0].code, 403);

    const c = mkDeps({ readBody: async () => ({ key: 'group:100', messages: ['一'] }), modeAllowed: () => false });
    await createSendMessageRoute(c.deps)(post(), URL_SEND);
    eq('modeAllowed 403', c.sent[0].code, 403);

    const d = mkDeps({ resolveAtTargetV2: async () => { throw new Error('没找到这个人'); } });
    await createSendMessageRoute(d.deps)(post(), URL_SEND);
    eq('@ 解析失败 400', d.sent[0].code, 400);
    eq('@ 解析失败文案', d.sent[0].o.error, '没找到这个人');

    const e = mkDeps({ shouldBlockSilentReply: () => true });
    await createSendMessageRoute(e.deps)(post(), URL_SEND);
    eq('静默 403', e.sent[0].o.error, '静默模式已开启，当前不允许发送');

    const f = mkDeps({ readBody: async () => ({ key: 'group:100', messages: ['一'], replyToMessageId: '0' }) });
    await createSendMessageRoute(f.deps)(post(), URL_SEND);
    eq('引用 id 非法 400', f.sent[0].code, 400);
    ok('引用 id 非法文案', /replyToMessageId 必须是非零整数/.test(f.sent[0].o.error || ''), f.sent[0].o.error);
  }

  // 10 条数 / 长度 / 净化
  {
    const a = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一', '二', '三'] }),
      cfg: { socialV2: { send: { burstMaxMessages: 2, burstEnabled: true } } }
    });
    await createSendMessageRoute(a.deps)(post(), URL_SEND);
    eq('超条数 400', a.sent[0].o.error, '最多发送 2 条');

    const b = mkDeps({ readBody: async () => ({ key: 'group:100', messages: ['很长的一条'] }), pickSendMaxChars: () => 3 });
    await createSendMessageRoute(b.deps)(post(), URL_SEND);
    ok('超长带这条多长', /这条 5 字/.test(b.sent[0].o.error || ''), b.sent[0].o.error);

    const c = mkDeps({ readBody: async () => ({ key: 'group:100', messages: ['一'] }), cleanOutbound: () => ({ ok: false, error: '含密钥' }) });
    await createSendMessageRoute(c.deps)(post(), URL_SEND);
    eq('净化拒收 403', c.sent[0].code, 403);
  }

  // 10b 条数恰好等于上限要放行（边界不能拦）
  {
    const { deps, sent } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一', '二'] }),
      cfg: { socialV2: { send: { burstMaxMessages: 2, burstEnabled: true } } }
    });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('正好 2 条放行', sent[0].o.sent, 2);
  }

  // 11 净化改写落地
  {
    let seen = null;
    const { deps } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['原文'] }),
      cleanOutbound: () => ({ ok: true, text: '改写后' }),
      sendMessagesV2: async (k, msgs) => { seen = msgs.slice(); return msgs.map(() => ({})); }
    });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('发改写后的', seen, ['改写后']);
  }

  // 12 限频 429 不预占
  {
    const { deps, sent, st } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一'] }),
      cfg: { socialV2: { send: { maxSendPerMinute: 1 } } }
    });
    st.sendTimes = [Date.now()];
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('429', sent[0].code, 429);
    eq('不预占', st.sendTimes.length, 1);
  }

  // 13 小时限额
  {
    const { deps, sent, st } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一'] }),
      cfg: { socialV2: { send: { maxSendPerHour: 1 } } }
    });
    st.sendTimes = [Date.now() - 30 * 60000];
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('小时限额 429', sent[0].code, 429);
  }

  // 14 引用解析失败 → 回滚额度 + 400
  {
    const { deps, sent, st } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一', '二'], replyToMessageId: '77' }),
      resolveReplyTargetV2: async () => null
    });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('引用解析失败 400', sent[0].code, 400);
    ok('提示用 qq_get_message_detail', /qq_get_message_detail/.test(sent[0].o.error || ''));
    eq('额度已回滚', st.sendTimes.length, 0);
  }

  // 15 正常路径
  {
    const { deps, sent, st, calls } = mkDeps({ readBody: async () => ({ key: 'group:100', messages: ['一', '二'] }) });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('ok', sent[0].o.ok, true);
    eq('sent 2', sent[0].o.sent, 2);
    eq('failed 0', sent[0].o.failed, 0);
    eq('预占 2', st.sendTimes.length, 2);
    eq('noActionCount 归零', st.wakeConfig.noActionCount, 0);
    ok('lastAiReplyAt 刷新', st.lastAiReplyAt > 0);
    eq('落盘 ≥1', calls.saved >= 1, true);
    eq('记账 _', calls.recorded, [2]);
    eq('成功打点', calls.serve, 1);
    eq('活动日志', calls.activity.length, 1);
    eq('排回复检查', calls.scheduled, 1);
    eq('delays 回传', Array.isArray(sent[0].o.delays), true);
  }

  // 16 疲惫延迟：阈值以下不延迟，且不落盘
  {
    const { deps, st } = mkDeps({
      readBody: async () => ({ key: 'private:555', messages: ['在'] }),
      peopleEmotion: { snapshot: () => ({ fatigueLoad: 69 }) }
    });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('疲惫 69 不延迟', st.drowsyDelayAt, undefined);
  }

  // 16b 疲惫延迟边界：负荷恰好等于阈值 70 也要缓。
  // 2026-12-23 加（变异冒烟抓到 `>=`→`>` 存活）：原来的 69 用例只钉住「阈值以下不缓」，
  // 「等于阈值也缓」没人管，所以把 `>=` 改成 `>` 全绿放行。延迟本身 20s，用 mock timers 跳过等待。
  {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const { deps, st } = mkDeps({
        readBody: async () => ({ key: 'private:555', messages: ['在'] }),
        peopleEmotion: { snapshot: () => ({ fatigueLoad: 70 }) }
      });
      const pending = createSendMessageRoute(deps)(post(), URL_SEND);
      await new Promise((r) => setImmediate(r));
      ok('疲惫恰好 70 也延迟（边界含等号）', typeof st.drowsyDelayAt === 'number', `drowsyDelayAt=${st.drowsyDelayAt}`);
      mock.timers.tick(90000);
      await pending;
    } finally {
      mock.timers.reset();
    }
  }

  // 17 疲惫延迟：10 分钟内已经延迟过就不再延迟（防连续拖）
  {
    const { deps, st } = mkDeps({
      readBody: async () => ({ key: 'private:555', messages: ['在'] }),
      peopleEmotion: { snapshot: () => ({ fatigueLoad: 99 }) }
    });
    st.drowsyDelayAt = Date.now() - 60000;
    const t0 = Date.now();
    await createSendMessageRoute(deps)(post(), URL_SEND);
    ok('十分钟内不重复延迟', Date.now() - t0 < 3000, `${Date.now() - t0}ms`);
  }

  // 18 群聊永不进疲惫节奏：即使负荷 99 也不能设 drowsyDelayAt（只对私聊）
  {
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (fn) => { if (typeof fn === 'function') fn(); return 0; }; // 万一真的 sleep 了，别让测试等 70s
    try {
      const { deps, st } = mkDeps({
        readBody: async () => ({ key: 'group:100', messages: ['在'] }),
        peopleEmotion: { snapshot: () => ({ fatigueLoad: 99 }) }
      });
      const t0 = Date.now();
      await createSendMessageRoute(deps)(post(), URL_SEND);
      eq('群聊不设 drowsyDelayAt', st.drowsyDelayAt, undefined);
      ok('群聊不睡', Date.now() - t0 < 3000, `${Date.now() - t0}ms`);
    } finally { globalThis.setTimeout = realSetTimeout; }
  }

  // 18b 私聊高负荷且久未延迟 → 会真的进节奏（drowsyDelayAt 被写上）
  {
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (fn) => { if (typeof fn === 'function') fn(); return 0; };
    try {
      const { deps, st } = mkDeps({
        readBody: async () => ({ key: 'private:555', messages: ['在'] }),
        peopleEmotion: { snapshot: () => ({ fatigueLoad: 99 }) }
      });
      await createSendMessageRoute(deps)(post(), URL_SEND);
      ok('私聊写 drowsyDelayAt', typeof st.drowsyDelayAt === 'number' && st.drowsyDelayAt > 0, String(st.drowsyDelayAt));
    } finally { globalThis.setTimeout = realSetTimeout; }
  }

  // 18 发送抛错 → 500 且回滚
  {
    const { deps, sent, st } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一', '二'] }),
      sendMessagesV2: async () => { throw new Error('上游 502'); }
    });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('500', sent[0].code, 500);
    eq('文案', sent[0].o.error, '上游 502');
    eq('回滚', st.sendTimes.length, 0);
  }

  // 19 outreachHeld → 200 + ok:false + reason
  {
    const { deps, sent } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一'] }),
      sendMessagesV2: async () => { const e = new Error('本轮不适合主动外呼'); e.outreachHeld = true; throw e; }
    });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('outreachHeld 走 200', sent[0].code, 200);
    eq('outreachHeld ok:false', sent[0].o.ok, false);
    eq('outreachHeld reason', sent[0].o.reason, 'outreachHeld');
    eq('outreachHeld notSent', sent[0].o.notSent, true);
  }

  // 20 emptyAfterSanitize → 200 + reason
  {
    const { deps, sent } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一'] }),
      sendMessagesV2: async () => { const e = new Error('清完没内容了'); e.emptyAfterSanitize = true; throw e; }
    });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('emptyAfterSanitize reason', sent[0].o.reason, 'emptyAfterSanitize');
  }

  // 21 部分成功：记账 + 回滚未发
  {
    const { deps, sent, st, calls } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一', '二', '三'] }),
      sendMessagesV2: async () => { const e = new Error('第三条炸'); e.sent = [{ text: '一' }]; throw e; }
    });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('部分成功 500', sent[0].code, 500);
    eq('已发记账', calls.recorded, [1]);
    eq('回滚 2', st.sendTimes.length, 1);
  }

  // 22 ≥6 条带刷屏提示；空格/切分告警透传
  {
    const six = ['1', '2', '3', '4', '5', '6'];
    const { deps, sent } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: six }),
      findCjkSpaceWarning: () => '中英文间多了空格',
      findSplitBoundaryWarning: () => '句子被切开了'
    });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    ok('≥6 带 hint', /连发了 6 条/.test(sent[0].o.hint || ''), sent[0].o.hint);
    eq('空格告警', sent[0].o.warn, '中英文间多了空格');
    eq('切分告警', sent[0].o.splitWarn, '句子被切开了');
  }

  // 23 复读部分拦下：droppedRepeats 透传
  {
    const { deps, sent } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一', '二'] }),
      applyRepeatGuardV2: () => ({ messages: ['二'], dropped: [{ notice: '刚说过「一」' }] })
    });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('仍 ok', sent[0].o.ok, true);
    eq('droppedRepeats 1', sent[0].o.droppedRepeats, 1);
  }

  // 24 @ 成功：响应带 at
  {
    const { deps, sent } = mkDeps({ resolveAtTargetV2: async () => ({ atUserId: 999, atName: '小明' }) });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('at 回传', sent[0].o.at, { userId: 999, name: '小明' });
  }

  // 25 引用成功：响应带 quoted
  {
    const { deps, sent } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一'], replyToMessageId: '42' }),
      resolveReplyTargetV2: async () => ({ info: { id: 42, text: '原话' }, messageId: 42 })
    });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('quoted 回传', sent[0].o.quoted, { id: 42, text: '原话' });
  }

  // 26 引用 id 的三种空值都不该去解析（2026-12-14 补：变异体把 `||` 链换成 `&&` 时这条链没红）
  {
    let resolved = 0;
    for (const v of [undefined, null, '']) {
      const { deps, sent } = mkDeps({
        readBody: async () => ({ key: 'group:100', messages: ['一'], replyToMessageId: v }),
        resolveReplyTargetV2: async () => { resolved++; return { info: { id: 9 }, messageId: 9 }; }
      });
      await createSendMessageRoute(deps)(post(), URL_SEND);
      ok(`空引用 id ${String(v)} 照常发出`, sent[0]?.o?.ok === true, JSON.stringify(sent[0]?.o));
    }
    eq('三种空引用都不调 resolveReplyTargetV2', resolved, 0);
  }

  // 27 群会话按 maxBubblesGroup 截断（同一个 `|| 0` 兜底被换 `&& 0` 时，上限会静默变 0 = 不截）
  {
    const { deps, calls } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一', '二', '三', '四'] }),
      cfg: { socialV2: { send: { maxBubblesGroup: 2 } } }
    });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('maxBubblesGroup=2 → 实发 2 条', calls.recorded[0], 2);
  }

  // 28 正好等于单条上限不报错（`>` 被换成 `>=` 时，卡在上限的消息会被误判超长）
  {
    const { deps, sent } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一二三'] }),
      pickSendMaxChars: () => 3
    });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    ok('正好等于上限不报错', !sent[0] || sent[0].code !== 400, JSON.stringify(sent[0]?.o));
  }

  // 29 插话捕获要认「本轮最后一条自己发言」的时间戳（`|| 0` 被换 `&& 0` 时，已回过的旧消息会被当新插话重投）
  {
    const { deps, st, calls } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一'] })
    });
    const now = Date.now();
    st.recentSelfSent = [{ time: 0 }, { time: now }];
    st.unread = [{ seq: 11, text: '早就回过的话', time: now - 1000 }];
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('自己刚说过 → 之前的消息不当插话', calls.steered, 0);
  }

  // 30 边界：恰好 1 小时前的记录不计入小时限额（`<` 换 `<=` 会把恰好 1h 前的也算进 recentHour，误判 429）
  {
    const realNow = Date.now;
    const NOW = 1_700_000_000_000;
    Date.now = () => NOW;
    try {
      const { deps, sent, st } = mkDeps({
        readBody: async () => ({ key: 'group:100', messages: ['一'] }),
        cfg: { socialV2: { send: { maxSendPerHour: 1 } } }
      });
      st.sendTimes = [NOW - 3600000];
      await createSendMessageRoute(deps)(post(), URL_SEND);
      eq('恰好 1 小时前不计入 → 放行', sent[0].o.ok, true);
      eq('新额度照常预占', st.sendTimes.length, 2);
    } finally { Date.now = realNow; }
  }

  // 31 gapMode 归一化：fixed/byLength 原样透传，其余（含非法值）回退 auto（`===` 换 `!==` 恒真，非法值会漏进 computeGapsV2）
  {
    const seenFixed = [];
    const a = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一'], gapMode: 'fixed' }),
      computeGapsV2: (msgs, mode) => { seenFixed.push(mode); return [0]; }
    });
    await createSendMessageRoute(a.deps)(post(), URL_SEND);
    eq('fixed 原样透传', seenFixed[0], 'fixed');
    eq('fixed 路径 ok', a.sent[0].o.ok, true);

    const seenBad = [];
    const b = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一'], gapMode: 'weird' }),
      computeGapsV2: (msgs, mode) => { seenBad.push(mode); return [0]; }
    });
    await createSendMessageRoute(b.deps)(post(), URL_SEND);
    eq('非法 gapMode 归一 auto', seenBad[0], 'auto');
    eq('归一后仍 ok', b.sent[0].o.ok, true);
  }

  // 32 限额 0 = 不限：窗口内挤满记录也不被拦（`> 0` 守卫被破坏时会误限）
  {
    const { deps, sent, st } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一'] }),
      cfg: { socialV2: { send: { maxSendPerMinute: 0, maxSendPerHour: 0 } } }
    });
    const t = Date.now();
    st.sendTimes = Array.from({ length: 60 }, () => t);
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('限额 0 不拦', sent[0].o.ok, true);
  }

  // 33 闸位：超限 1 条 → 429 + 确切文案，且不预占
  {
    const { deps, sent, st } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一'] }),
      cfg: { socialV2: { send: { maxSendPerMinute: 1 } } }
    });
    st.sendTimes = [Date.now()];
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('429', sent[0].code, 429);
    eq('429 文案', sent[0].o.error, '发送频率超限，请稍后再试');
    eq('429 不预占', st.sendTimes.length, 1);
  }

  // 34 幂等/回滚：引用解析失败只还本次预占，旧记录不动
  {
    const { deps, sent, st } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一', '二'], replyToMessageId: '77' }),
      resolveReplyTargetV2: async () => null
    });
    const old = Date.now() - 1000;
    st.sendTimes = [old];
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('引用解析失败 400', sent[0].code, 400);
    eq('旧记录保留', st.sendTimes, [old]);
    eq('本次预占全还', st.sendTimes.length, 1);
  }

  // 35 出站清洁有丢弃/清洗 → 打清洁日志（cleanBubbles 的 tidy.dropped/cleaned 分支）
  {
    const { deps, sent, calls } = mkDeps({ readBody: async () => ({ key: 'group:100', messages: ['(叹气)'] }) });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('整条动作备注 400', sent[0].code, 400);
    ok('清洁日志已打', calls.logs.some((m) => m.startsWith('[reserved2] 出站清洁')), JSON.stringify(calls.logs));
  }

  // 36 插话捕获：记账到 steerStats + 本回合投递账本（captureSteer 主体）
  {
    const { deps, sent, st } = mkDeps({ readBody: async () => ({ key: 'group:100', messages: ['一'] }) });
    st.recentSelfSent = [];
    st.unread = [{ seq: 11, text: '中途新插话', time: Date.now() }];
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('插话捕获后照常发出', sent[0].o.ok, true);
    eq('steerStats 计数', deps.steerStats.captured, 1);
    eq('steerStats 消息数', deps.steerStats.messages, 1);
    eq('steerStats 落点', deps.steerStats.lastKey, 'group:100');
    eq('投递账本登记 seq', deps.turnDeliveredSeqs.get('group:100').has(11), true);
    ok('插话已注入响应', Array.isArray(sent[0].o.steeredMessages) && sent[0].o.steeredMessages.length === 1, JSON.stringify(sent[0].o.steeredMessages));
  }

  // 37 身份票配额：撞额度 429 + 剩余秒数（identityQuotaStatus 分支）
  {
    const { deps, sent } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一'] }),
      identityTokenOk: () => true,
      identityQuotaStatus: () => ({ allowed: false, retryAfterSec: 30 }),
      describeIdentityQuota: () => '这一小时说得够多了，缓一缓',
    });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('配额 429', sent[0].code, 429);
    eq('配额文案', sent[0].o.error, '这一小时说得够多了，缓一缓');
    eq('重试秒数', sent[0].o.retryAfterSec, 30);
  }

  // 38 别处刚说完 → 排队后照发，不再回 409（2026-12-25 改口径）
  //    原口径「位置冲突 409」会让她把「失败」当真、连着重试换写法，同一句话最后出现两个版本。
  {
    const { deps, sent } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一'] }),
      // waitSec 取 0：只验「不判失败、照发」，不在测试里真等 12 秒
      selfSpeechElsewhere: () => ({ key: 'private:555', agoSec: 1, waitSec: 0 }),
      describeSpeechElsewhere: () => '你刚在别处说完话，等一下再开口',
    });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('不再位置冲突', sent.every((x) => x.code !== 409), true);
    eq('照常发出去', sent[0].o?.ok, true);
    eq('发送成功一条', sent[0].o?.sent, 1);
  }

  // 39 自发言复读自检抛错 → 降级 null，不拖垮发送（buildSelfSaidNudge catch 分支）
  {
    const { deps, sent } = mkDeps({ readBody: async () => ({ key: 'group:100', messages: ['一'] }) });
    deps.getSocialV2State().recentSelfSent = [{ get text() { throw new Error('自检炸了'); } }];
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('自检失败仍发出', sent[0].o.ok, true);
    eq('不带 repeatWarning', 'repeatWarning' in sent[0].o, false);
  }

  // 40 疲惫节奏快照抛错 → 走正常秒回，不设延迟（applyFatigueDelay catch 分支）
  {
    const { deps, sent, st } = mkDeps({
      readBody: async () => ({ key: 'private:555', messages: ['在'] }),
      peopleEmotion: { snapshot: () => { throw new Error('情绪炸了'); } },
    });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('快照抛错仍发出', sent[0].o.ok, true);
    eq('不设 drowsyDelayAt', st.drowsyDelayAt, undefined);
  }

  // 41 身份票额度允许 → 不拦截，照常发送（quota.allowed 为真分支）
  {
    const { deps, sent } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一'] }),
      identityTokenOk: () => true,
      identityQuotaStatus: () => ({ allowed: true }),
    });
    await createSendMessageRoute(deps)(post(), URL_SEND);
    eq('额度允许照常发出', sent[0].o.ok, true);
    eq('未撞配额', sent[0].code, undefined);
  }

  // 42 没带身份票 → 压根不该去查配额（2026-12-21 补：L241 `identityHeader && identityTokenOk`
  // 变异成 `||` 后，没票也会调 identityTokenOk(undefined) 进而查配额，把「无票的普通调用」
  // 按身份票配额拦成 429；只带票的用例分辨不出这种错，这里数调用次数）
  {
    let quotaCalls = 0;
    const { deps } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一'] }),
      identityTokenOk: () => true,
      identityQuotaStatus: () => { quotaCalls++; return { allowed: false, retryAfterSec: 30 }; },
    });
    await createSendMessageRoute(deps)(post({ headers: {} }), URL_SEND);
    eq('无票不查配额', quotaCalls, 0);
  }
}

await run();
console.log(`\n${pass} 通过 / ${fail} 失败`);
if (fail) { for (const f of fails) console.log('  ✖ ' + f); process.exit(1); }