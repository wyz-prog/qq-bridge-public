// src/console-routes-social-send-burst.js 单测：24 个依赖全 stub，只测本模块的判断顺序与副作用。
// 2026-12-13 第十九刀（socialV2/send-burst 168 行搬出）。
import { createSendBurstRoute } from '../src/console-routes/console-routes-social-send-burst.js';

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  fail++; fails.push(`${name}${extra ? ' — ' + extra : ''}`);
}
function eq(name, actual, expected) {
  ok(name, JSON.stringify(actual) === JSON.stringify(expected), `期望 ${JSON.stringify(expected)}，实得 ${JSON.stringify(actual)}`);
}

const URL_BURST = { pathname: '/api/socialV2/send-burst' };
const post = (extra) => ({ method: 'POST', headers: { 'x-agent-token': 'tok' }, ...(extra || {}) });

function mkDeps(over) {
  const sent = [];
  const calls = { send: 0, recorded: [], saved: 0, activity: [], scheduled: 0, repeats: 0, cleaned: 0, logs: [] };
  const st = { sendTimes: [], lastAiReplyAt: 0, lastActionAt: 0, wakeConfig: { noActionCount: 3 } };
  const deps = {
    readBody: async () => ({ key: 'group:100', messages: ['你好'] }),
    groupBudgetSendError: () => null,
    sendJson: (o, code) => sent.push({ o, code }),
    cfg: { socialV2: { send: {} } },
    pickSendMaxChars: () => 500,
    log: (m) => calls.logs.push(m),
    applyRepeatGuardV2: ({ messages }) => { calls.repeats++; return { messages, dropped: [] }; },
    tokenCanSendTo: () => true,
    v2SessionAllowed: () => true,
    v2ToolEnabled: () => true,
    currentMode: 'reserved2',
    modeAllowed: () => true,
    shouldBlockSilentReply: () => false,
    cleanOutbound: (key, text) => { calls.cleaned++; return { ok: true, text }; },
    getSocialV2State: () => st,
    computeGapsV2: () => [0],
    sendMessagesV2: async (key, msgs) => msgs.map((m) => ({ text: m })),
    resolveReadDelayV2: () => 0,
    recordSentMessagesV2: (key, list) => calls.recorded.push(list.length),
    saveSocialV2State: () => { calls.saved++; },
    appendActivity: (s) => calls.activity.push(s),
    scheduleReplyCheckV2: () => { calls.scheduled++; },
    findCjkSpaceWarning: () => null,
    findSplitBoundaryWarning: () => null
  };
  return { deps: { ...deps, ...(over || {}) }, sent, st, calls };
}

async function run() {
  // 1 路由未命中
  {
    const { deps, sent, calls } = mkDeps();
    const h = createSendBurstRoute(deps);
    eq('GET 不处理', await h({ method: 'GET', headers: {} }, URL_BURST), false);
    eq('别的路径不处理', await h(post(), { pathname: '/api/socialV2/send-message' }), false);
    eq('未命中不写响应', sent.length, 0);
    eq('未命中不碰复读闸门', calls.repeats, 0);
  }

  // 2 群额度闸门在最前（连 messages 都没解析）
  {
    const { deps, sent, calls } = mkDeps({ groupBudgetSendError: () => '本群今日额度已用完' });
    await createSendBurstRoute(deps)(post(), URL_BURST);
    eq('额度拦截 403', sent[0].code, 403);
    eq('额度拦截文案', sent[0].o.error, '本群今日额度已用完');
    eq('额度拦截在复读闸门之前', calls.repeats, 0);
  }

  // 3 messages 的四种形态
  {
    const a = mkDeps({ readBody: async () => ({ key: 'group:100', messages: '["一","二"]' }) });
    await createSendBurstRoute(a.deps)(post(), URL_BURST);
    eq('JSON 数组字符串 → 两条', a.sent[0].o.sent, 2);

    const b = mkDeps({ readBody: async () => ({ key: 'group:100', messages: '"单条"' }) });
    await createSendBurstRoute(b.deps)(post(), URL_BURST);
    eq('JSON 字符串 → 一条', b.sent[0].o.sent, 1);

    const c = mkDeps({ readBody: async () => ({ key: 'group:100', messages: '  纯文本  ' }) });
    await createSendBurstRoute(c.deps)(post(), URL_BURST);
    eq('纯文本 → 一条', c.sent[0].o.sent, 1);

    const d = mkDeps({ readBody: async () => ({ key: 'group:100', messages: ['  ', '', null] }) });
    await createSendBurstRoute(d.deps)(post(), URL_BURST);
    eq('全空白 → 400', d.sent[0].code, 400);
    eq('全空白文案', d.sent[0].o.error, 'key 和 messages 不能为空');
  }


  // 5 引用参数：burst 不支持
  {
    const { deps, sent } = mkDeps({ readBody: async () => ({ key: 'group:100', messages: ['一'], replyToMessageId: ' 42 ' }) });
    await createSendBurstRoute(deps)(post(), URL_BURST);
    eq('带引用 400', sent[0].code, 400);
    ok('引用提示改用 qq_reply', /请使用 qq_reply/.test(sent[0].o.error), sent[0].o.error);
  }

  // 6 复读闸门全灭 → 专用错误 + repeatBlocked
  {
    const { deps, sent } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一', '二'] }),
      applyRepeatGuardV2: () => ({ messages: [], dropped: [{ notice: '刚说过「一」' }, { notice: '刚说过「二」' }] })
    });
    await createSendBurstRoute(deps)(post(), URL_BURST);
    eq('复读全灭 400', sent[0].code, 400);
    eq('带 repeatBlocked', sent[0].o.repeatBlocked, true);
    eq('错误里逐条列出', sent[0].o.error, '刚说过「一」\n刚说过「二」');
  }

  // 7 burstEnabled=false 且多条 → 403
  {
    const { deps, sent } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一', '二'] }),
      cfg: { socialV2: { send: { burstEnabled: false } } }
    });
    await createSendBurstRoute(deps)(post(), URL_BURST);
    eq('禁用多条 403', sent[0].code, 403);
    ok('提示合并为一条', /合并为一条/.test(sent[0].o.error));
  }

  // 8 五道身份/模式闸门
  {
    const mk = (over) => mkDeps(over);
    const a = mk({ tokenCanSendTo: () => false });
    await createSendBurstRoute(a.deps)(post(), URL_BURST);
    eq('token 不认 403', a.sent[0].o.error, 'agent token 无效');

    const b = mk({ v2SessionAllowed: () => false });
    await createSendBurstRoute(b.deps)(post(), URL_BURST);
    eq('会话不允许 403', b.sent[0].o.error, '目标不在当前模式允许范围内');

    const c = mk({ v2ToolEnabled: () => false });
    await createSendBurstRoute(c.deps)(post(), URL_BURST);
    eq('工具未启用 403', c.sent[0].o.error, '工具未启用：qq_send_burst');

    const d = mk({ currentMode: 'legacy' });
    await createSendBurstRoute(d.deps)(post(), URL_BURST);
    eq('非 reserved2 403', d.sent[0].code, 403);
    ok('非 reserved2 说明等待', /等十几秒再试/.test(d.sent[0].o.error));

    // 身份票（服务主体长期票）豁免模式闸：legacy 也放行；会话票（identityTokenOk 判 false）仍须 reserved2。
    const f = mk({ currentMode: 'legacy', identityTokenOk: () => true });
    await createSendBurstRoute(f.deps)(post(), URL_BURST);
    eq('身份票 legacy 豁免模式闸', f.sent[0].code !== 403, true);

    const g = mk({ currentMode: 'legacy', identityTokenOk: () => false });
    await createSendBurstRoute(g.deps)(post(), URL_BURST);
    eq('会话票 legacy 仍 403', g.sent[0].code, 403);

    const e = mk();
    await createSendBurstRoute(e.deps)(post({ headers: {} }), URL_BURST);
    eq('无 agent token 403', e.sent[0].o.error, 'reserved2 模式发送必须携带 agent token');
  }

  // 9 key 格式 / id / modeAllowed / 静默
  {
    const a = mkDeps({ readBody: async () => ({ key: 'group-100', messages: ['一'] }) });
    await createSendBurstRoute(a.deps)(post(), URL_BURST);
    eq('key 格式 400', a.sent[0].o.error, 'key 格式应为 group:群号 或 private:QQ号');

    const b = mkDeps({ readBody: async () => ({ key: 'group:0', messages: ['一'] }) });
    await createSendBurstRoute(b.deps)(post(), URL_BURST);
    eq('id 非法 403', b.sent[0].code, 403);

    const c = mkDeps({ readBody: async () => ({ key: 'group:100', messages: ['一'] }), modeAllowed: () => false });
    await createSendBurstRoute(c.deps)(post(), URL_BURST);
    eq('modeAllowed 拒 403', c.sent[0].code, 403);

    const d = mkDeps({ readBody: async () => ({ key: 'group:100', messages: ['一'] }), shouldBlockSilentReply: () => true });
    await createSendBurstRoute(d.deps)(post(), URL_BURST);
    eq('静默模式 403', d.sent[0].o.error, '静默模式已开启，当前不允许发送');
  }

  // 10 条数上限 / 单条长度 / 净化拒收
  {
    const a = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一', '二', '三'] }),
      cfg: { socialV2: { send: { burstMaxMessages: 2, burstEnabled: true } } }
    });
    await createSendBurstRoute(a.deps)(post(), URL_BURST);
    eq('超条数 400', a.sent[0].o.error, '最多发送 2 条');

    const b = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['很长的一条'] }),
      pickSendMaxChars: () => 3
    });
    await createSendBurstRoute(b.deps)(post(), URL_BURST);
    eq('超长 400', b.sent[0].code, 400);
    ok('错误里带这条多长', /这条 5 字/.test(b.sent[0].o.error), b.sent[0].o.error);

    const c = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一'] }),
      cleanOutbound: () => ({ ok: false, error: '含密钥' })
    });
    await createSendBurstRoute(c.deps)(post(), URL_BURST);
    eq('净化拒收 403', c.sent[0].code, 403);
    eq('净化拒收文案', c.sent[0].o.error, '含密钥');

    // 10b 单条长度边界：恰好等于上限必须放行。
    // 2026-12-23 加（变异冒烟抓到 `>`→`>=` 存活）：没有这条时，「等于上限也拒」的改法全绿放行。
    const d = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一二三'] }), // 正好 3 字
      pickSendMaxChars: () => 3
    });
    await createSendBurstRoute(d.deps)(post(), URL_BURST);
    ok('恰好等于上限放行（不报 400）', d.sent[0]?.code !== 400, `code=${d.sent[0]?.code} err=${d.sent[0]?.o?.error}`);
  }

  // 11 净化改写要原地生效（发出去的是改写后的）
  {
    let seen = null;
    const { deps } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['原文'] }),
      cleanOutbound: () => ({ ok: true, text: '改写后' }),
      sendMessagesV2: async (k, msgs) => { seen = msgs.slice(); return msgs.map(() => ({})); }
    });
    await createSendBurstRoute(deps)(post(), URL_BURST);
    eq('发的是改写后的文本', seen, ['改写后']);
  }

  // 12 正常路径：预占额度 + 记账 + 活动 + 排回复检查
  {
    const { deps, sent, st, calls } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一', '二'] }),
      sendMessagesV2: async (k, msgs) => msgs.map((m) => ({ text: m }))
    });
    await createSendBurstRoute(deps)(post(), URL_BURST);
    eq('正常 ok', sent[0].o.ok, true);
    eq('正常 sent 2', sent[0].o.sent, 2);
    eq('正常 failed 0', sent[0].o.failed, 0);
    eq('预占 2 条额度', st.sendTimes.length, 2);
    eq('noActionCount 归零', st.wakeConfig.noActionCount, 0);
    ok('lastAiReplyAt 刷新', st.lastAiReplyAt > 0);
    eq('落盘一次', calls.saved, 1);
    eq('记账一次（2 条）', calls.recorded, [2]);
    eq('活动日志一条', calls.activity.length, 1);
    eq('排了回复检查', calls.scheduled, 1);
  }

  // 13 限频 429：不预占额度
  {
    const { deps, sent, st } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一'] }),
      cfg: { socialV2: { send: { maxSendPerMinute: 1 } } }
    });
    st.sendTimes = [Date.now()];
    await createSendBurstRoute(deps)(post(), URL_BURST);
    eq('超频 429', sent[0].code, 429);
    eq('超频不预占', st.sendTimes.length, 1);
  }

  // 13b 小时限额单独生效（分钟不命中也要拦）
  {
    const { deps, sent, st } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一'] }),
      cfg: { socialV2: { send: { maxSendPerHour: 1 } } }
    });
    st.sendTimes = [Date.now() - 30 * 60000];
    await createSendBurstRoute(deps)(post(), URL_BURST);
    eq('小时限额 429', sent[0].code, 429);
    eq('小时限额不预占', st.sendTimes.length, 1);
  }
  // 14 发送抛错：回滚预占 + 500
  {
    const { deps, sent, st, calls } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一', '二'] }),
      sendMessagesV2: async () => { throw new Error('上游 502'); }
    });
    await createSendBurstRoute(deps)(post(), URL_BURST);
    eq('失败 500', sent[0].code, 500);
    eq('失败文案', sent[0].o.error, '上游 502');
    eq('预占已回滚', st.sendTimes.length, 0);
    ok('失败也落盘了', calls.saved >= 1);
  }

  // 15 部分成功：只记已发的，回滚未发的
  {
    const { deps, sent, st, calls } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一', '二', '三'] }),
      sendMessagesV2: async () => { const e = new Error('第三条炸了'); e.sent = [{ text: '一' }]; throw e; }
    });
    await createSendBurstRoute(deps)(post(), URL_BURST);
    eq('部分成功也返 500', sent[0].code, 500);
    eq('已发的被记账', calls.recorded, [1]);
    eq('回滚 2 条', st.sendTimes.length, 1);
  }

  // 16 ≥6 条带刷屏提示；有空格/切分告警时透传
  {
    const six = ['1', '2', '3', '4', '5', '6'];
    const { deps, sent } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: six }),
      findCjkSpaceWarning: () => '中英文之间多了空格',
      findSplitBoundaryWarning: () => '句子像是被切开了'
    });
    await createSendBurstRoute(deps)(post(), URL_BURST);
    ok('≥6 条带 hint', /连发了 6 条/.test(sent[0].o.hint || ''), sent[0].o.hint);
    eq('透传空格告警', sent[0].o.warn, '中英文之间多了空格');
    eq('透传切分告警', sent[0].o.splitWarn, '句子像是被切开了');
  }

  // 17 复读部分拦下：正常发，但把 droppedRepeats 透传
  {
    const { deps, sent } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一', '二'] }),
      applyRepeatGuardV2: () => ({ messages: ['二'], dropped: [{ notice: '刚说过「一」' }] })
    });
    await createSendBurstRoute(deps)(post(), URL_BURST);
    eq('部分拦下仍 ok', sent[0].o.ok, true);
    eq('droppedRepeats 1', sent[0].o.droppedRepeats, 1);
    eq('repeatNotice 透传', sent[0].o.repeatNotice, '刚说过「一」');
  }

  // 18 私聊：条数上限走 maxBubblesPrivate（这里只验不炸 + 正常发）
  {
    const { deps, sent } = mkDeps({ readBody: async () => ({ key: 'private:555', messages: ['在'] }) });
    await createSendBurstRoute(deps)(post(), URL_BURST);
    eq('私聊正常发', sent[0].o.ok, true);
  }

  // 18b 私聊截断走 maxBubblesPrivate，不串到群档 maxBubblesGroup（venueOf 场所分流回归）
  {
    const { deps, calls } = mkDeps({
      readBody: async () => ({ key: 'private:555', messages: ['一', '二', '三'] }),
      cfg: { socialV2: { send: { maxBubblesPrivate: 1, maxBubblesGroup: 2 } } }
    });
    await createSendBurstRoute(deps)(post(), URL_BURST);
    ok('私聊按 private 档截断，实发不超过 private 上限 1', (calls.recorded[0] ?? 0) <= 1, `recorded=${calls.recorded[0]}`);
  }

  // 19 群会话按 maxBubblesGroup 截断（`|| 0` 兜底被换 `&& 0` 时，上限静默变 0 = 不截）
  {
    const { deps, calls } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一', '二', '三', '四'] }),
      cfg: { socialV2: { send: { maxBubblesGroup: 2 } } }
    });
    await createSendBurstRoute(deps)(post(), URL_BURST);
    eq('maxBubblesGroup=2 → 实发 2 条', calls.recorded[0], 2);
  }

  // 20 一分钟窗口边界：now - t 恰好 60000ms 不算本分钟（`<` 被换 `<=` 时会误判超频）
  //    时间必须钉死。用「现场 Date.now() - 60000」时，调用时又过了几微秒，差值总是 > 60000，
  //    `<` 换成 `<=` 也一样通过 —— 2026-12-22 CI 变异冒烟存活的第 95 行就是这个原因。
  {
    const FIXED = 1700000000000;
    const realNow = Date.now;
    Date.now = () => FIXED;
    try {
      const { deps, sent, st } = mkDeps({
        readBody: async () => ({ key: 'group:100', messages: ['一'] }),
        cfg: { socialV2: { send: { maxSendPerMinute: 1 } } }
      });
      st.sendTimes = [FIXED - 60000];            // 恰好 60 秒前：不计入本分钟，不该 429
      await createSendBurstRoute(deps)(post(), URL_BURST);
      ok('窗口边界（恰好 60000ms）不算本分钟', sent[0]?.o?.ok === true, JSON.stringify(sent[0]?.o));

      // 反向对照：差 1ms 就必须算进本分钟并 429，防判据被写成「永远不计入」也照样绿
      const { deps: deps2, sent: sent2, st: st2 } = mkDeps({
        readBody: async () => ({ key: 'group:100', messages: ['一'] }),
        cfg: { socialV2: { send: { maxSendPerMinute: 1 } } }
      });
      st2.sendTimes = [FIXED - 59999];
      await createSendBurstRoute(deps2)(post(), URL_BURST);
      eq('窗口内 59999ms 计入本分钟 → 429', sent2[0]?.code, 429);
    } finally {
      Date.now = realNow;
    }
  }

  // 21 一条都没发出去时不排回复检查（`>` 被换 `>=` 时空数组也会排，白跑一轮）
  {
    const { deps, calls } = mkDeps({
      readBody: async () => ({ key: 'group:100', messages: ['一'] }),
      sendMessagesV2: async () => []
    });
    await createSendBurstRoute(deps)(post(), URL_BURST);
    eq('零条成功不排回复检查', calls.scheduled, 0);
  }
}

await run();
console.log(`\n${pass} 通过 / ${fail} 失败`);
if (fail) { for (const f of fails) console.log('  ✖ ' + f); process.exit(1); }