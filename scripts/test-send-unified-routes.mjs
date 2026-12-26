// 判据：统一发送端点 3 端点（src/console-routes-send-unified.js）
// 口径：这是模型最常用的发送口（qq_reply / MCP 旧发送工具都走这里），判据最密、错法最贵——
//   ① 模式闸放宽 = chat/reserved 下 MCP 发送工具变成 prompt injection 的越权出口；
//   ② paused / token / 工具开关任一漏判 = 暂停期间照样发、或拿别人的 token 发别人会话；
//   ③ key 正则放宽或 id<=0 放过 = 给不存在的群 id 发，上游白炸一次；
//   ④ 私聊带 @ / reply 无引用 id / 引用 id 非法照发 = 回执说成功，实际是条没有引用的普通消息；
//   ⑤ 字数上限先不判 = 超长被上游截断，模型以为发出去了；
//   ⑥ cleanOutbound 失败还继续 = 凭据/路径原样进群（旧行为整条 403 反而让回复彻底消失，所以这里只净化不拒收）；
//   ⑦ 出站清洁不接 = 「本轮收尾完成」这类后台自述随正文发出去；
//   ⑧ 复读闸不回 notice = 模型以为工具坏了，换参数重试三次；
//   ⑨ 限频判据写错 = 假 429 或彻底不限频；
//   ⑩ st/now 写进 try 里 = catch 回滚额度时 ReferenceError，失败响应变成「st is not defined」且额度不回滚。
//   A 模式闸 | B 暂停/token/工具开关 | C 目标与格式 | D @ 与引用 | E 内容三道闸 | F 复读 | G 限频 | H 成功/失败与回滚 | I 结构约束 | J 路由表
import { createSendUnifiedRoutes } from '../src/console-routes/console-routes-send-unified.js';

let pass = 0;
const fails = [];
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fails.push(n); console.log(`  ✗ ${n}${x ? ' — ' + x : ''}`); } };
const last = (c) => c.sendJson[c.sendJson.length - 1] || {};

const mk = (body = {}, opt = {}) => {
  const calls = { sendJson: [], log: [], activity: [], record: [], save: 0, schedule: [], send: [], guard: [], tidy: [], clean: [], flags: [] };
  let mode = opt.mode ?? 'closed-agent';
  let paused = opt.paused === true;
  const st = opt.state ?? { sendTimes: [], wakeConfig: { noActionCount: 5 } };
  const deps = {
    sendJson: (b, code) => calls.sendJson.push({ body: b, code }),
    readBody: async () => body,
    log: (m) => calls.log.push(String(m)),
    appendActivity: (m) => calls.activity.push(String(m)),
    cfg: { socialV2: { send: { maxSendPerMinute: opt.maxPerMinute ?? 0, maxSendPerHour: opt.maxPerHour ?? 0 } }, allow: { groups: ['123'], private: ['456'] } },
    getCurrentMode: () => mode,
    isPaused: () => paused,
    unquoteJsonString: (s) => s.replace(/^"(.*)"$/s, '$1'),
    tokenCanSendTo: (key, token) => !opt.tokenDeny && token === 'good',
    v2ToolEnabled: (flag) => { calls.flags.push(flag); return !(opt.disabledTools ?? []).includes(flag); },
    shouldBlockSilentReply: () => opt.silent === true,
    modeAllowed: (key, kind, id) => !opt.denyTarget,
    resolveAtTargetV2: async (key, kind, id, at) => {
      calls.atSeen = { key, kind, id, at };
      if (opt.atThrows) throw new Error('@ 目标不存在');
      return { atUserId: opt.atUserIdResolved ?? null };
    },
    getSocialV2State: (key) => st,
    resolveReplyTargetV2: async (s, kind, id, rid) => (opt.replyUnresolved ? null : { info: { msgId: rid, sender: 'x' }, messageId: Number(rid) }),
    pickSendMaxChars: () => opt.maxChars ?? 1000,
    cleanOutbound: (key, text) => { calls.clean.push({ key, text }); return opt.cleanFails ? { ok: false, error: '含凭据，已拒发' } : { ok: true, text: opt.cleanText ?? text }; },
    sanitizeOutgoingBubbles: (msgs, o) => { calls.tidy.push({ msgs, o }); return opt.tidyEmpty ? { messages: [] } : { messages: [opt.tidyText ?? msgs[0]] }; },
    applyRepeatGuardV2: (a) => { calls.guard.push(a); return opt.repeat ? { messages: [], dropped: [{ notice: opt.repeatNotice }] } : { messages: a.messages }; },
    sendMessagesV2: async (key, msgs, extra, rid, atId) => {
      calls.send.push({ key, msgs, extra, rid, atId });
      if (opt.sendThrows) { const e = new Error('上游超时'); if (opt.partialSent) e.sent = [{ id: 1 }]; throw e; }
      return opt.sentCount === 0 ? [] : [{ id: 1 }];
    },
    recordSentMessagesV2: (key, sent, o) => calls.record.push({ key, sent, o }),
    saveSocialV2State: () => { calls.save += 1; },
    scheduleReplyCheckV2: (key) => calls.schedule.push(key),
  };
  const routes = createSendUnifiedRoutes(deps);
  const hit = async (path) => {
    const route = routes[`POST ${path}`];
    if (!route) return { hit: false };
    await route({ req: { method: 'POST', headers: {} }, url: new URL('http://x' + path) });
    return { hit: true };
  };
  return { calls, routes, hit, st, setMode: (m) => { mode = m; }, setPaused: (v) => { paused = v; } };
};

console.log('A 模式闸（chat / reserved 一律发不出去）');
{
  const m = mk({ groupId: '123', message: '你好' });
  await m.hit('/api/send/group');
  ok('A1 closed-agent 下正常发送', last(m.calls).body.ok === true && m.calls.send.length === 1);
}
{
  const m = mk({ groupId: '123', message: '你好' }, { mode: 'chat' });
  await m.hit('/api/send/group');
  ok('A2 chat 模式 → 403「仅限 closed-agent / reserved2」且一条没发', last(m.calls).code === 403 && /仅限 closed-agent \/ reserved2/.test(last(m.calls).body.error) && m.calls.send.length === 0);
}
{
  const m = mk({ groupId: '123', message: '你好' }, { mode: 'reserved' });
  await m.hit('/api/send/group');
  ok('A3 reserved 模式 → 403（自动转发已覆盖，不开放工具口）', last(m.calls).code === 403 && m.calls.send.length === 0);
}
{
  const m = mk({ groupId: '123', message: '你好' }, { mode: 'reserved2' });
  await m.hit('/api/send/group');
  ok('A4 reserved2 不带 token → 403「必须携带 agent token」', last(m.calls).code === 403 && /必须携带 agent token/.test(last(m.calls).body.error));
}
{
  const m = mk({ groupId: '123', message: '你好', token: 'good' }, { mode: 'reserved2' });
  await m.hit('/api/send/group');
  ok('A5 reserved2 带合法 token → 放行', last(m.calls).body.ok === true && m.calls.send.length === 1);
}

console.log('B 暂停 / token / 工具开关');
{
  const m = mk({ groupId: '123', message: '你好', token: 'good' }, { paused: true });
  await m.hit('/api/send/group');
  ok('B1 paused + token → 403「AI 已暂停」', last(m.calls).code === 403 && /AI 已暂停/.test(last(m.calls).body.error) && m.calls.send.length === 0);
}
{
  const m = mk({ groupId: '123', message: '你好' }, { paused: true });
  await m.hit('/api/send/group');
  ok('B2 paused 但没带 token（操作者手动）→ 不拦，语义与原文一致', last(m.calls).body.ok === true);
}
{
  const m = mk({ groupId: '123', message: '你好', token: 'bad' });
  await m.hit('/api/send/group');
  ok('B3 token 发不到这个 key → 403「agent token 无效」', last(m.calls).code === 403 && last(m.calls).body.error === 'agent token 无效');
}
{
  const m = mk({ groupId: '123', message: '你好', token: 'good' }, { disabledTools: ['sendGroup'] });
  await m.hit('/api/send/group');
  ok('B4 群发开关关着 → 403「工具未启用：sendGroup」', last(m.calls).code === 403 && last(m.calls).body.error === '工具未启用：sendGroup' && m.calls.flags.includes('sendGroup'));
}
{
  const m = mk({ userId: '456', message: '你好', token: 'good' }, { disabledTools: ['sendPrivate'] });
  await m.hit('/api/send/private');
  ok('B5 私聊走 sendPrivate 开关（不是 sendGroup）', last(m.calls).body.error === '工具未启用：sendPrivate');
}
{
  const m = mk({ groupId: '123', message: '你好', token: 'good', replyToMessageId: '12' }, { disabledTools: ['reply'] });
  await m.hit('/api/send/reply');
  ok('B6 reply 端点走 reply 开关', last(m.calls).body.error === '工具未启用：reply');
}
{
  const m = mk({ groupId: '123', message: '你好' }, { silent: true });
  await m.hit('/api/send/group');
  ok('B7 静默模式 → 403「静默模式已开启」', last(m.calls).code === 403 && /静默模式已开启/.test(last(m.calls).body.error));
}

console.log('C 目标与格式');
{
  const m = mk({ message: '你好' });
  await m.hit('/api/send/group');
  ok('C1 没 groupId → 400「目标 id 和 message 不能为空」', last(m.calls).code === 400 && /目标 id 和 message 不能为空/.test(last(m.calls).body.error));
}
{
  const m = mk({ groupId: '123', message: '   ' });
  await m.hit('/api/send/group');
  ok('C2 空白 message（trim 后为空）→ 400，不会被当合法消息发出去', last(m.calls).code === 400 && m.calls.send.length === 0);
}
{
  const m = mk({ groupId: 'abc', message: '你好' });
  await m.hit('/api/send/group');
  ok('C3 groupId 非数字 → 400「key 格式无效」', last(m.calls).code === 400 && last(m.calls).body.error === 'key 格式无效');
}
{
  const m = mk({ groupId: '0', message: '你好' });
  await m.hit('/api/send/group');
  ok('C4 id=0 → 403「目标不在当前模式允许范围内」（正则放到 0，白名单也挡一道）', last(m.calls).code === 403 && m.calls.send.length === 0);
}
{
  const m = mk({ groupId: '123', message: '你好' }, { denyTarget: true });
  await m.hit('/api/send/group');
  ok('C5 白名单拒绝 → 403', last(m.calls).code === 403 && /不在当前模式允许范围内/.test(last(m.calls).body.error));
}
{
  const m = mk({ userId: '456', message: '你好', atUserId: '999' });
  await m.hit('/api/send/private');
  ok('C6 私聊带 atUserId → 400「私聊不需要 @」', last(m.calls).code === 400 && last(m.calls).body.error === '私聊不需要 @');
}
{
  const m = mk({ userId: '456', message: '你好', atName: '小明' });
  await m.hit('/api/send/private');
  ok('C7 私聊带 atName 也拦（两个字段都判）', last(m.calls).code === 400);
}

console.log('D @ 解析与引用 id');
{
  const m = mk({ groupId: '123', message: '你好', atName: '小明' });
  await m.hit('/api/send/group');
  ok('D1 @ 解析拿到的 kind/id 是解析后的数字', m.calls.atSeen?.kind === 'group' && m.calls.atSeen?.id === 123 && m.calls.atSeen?.at?.atName === '小明');
}
{
  const m = mk({ groupId: '123', message: '你好', atName: '小明' }, { atThrows: true });
  await m.hit('/api/send/group');
  ok('D2 @ 解析失败 → 400 回原文，不发', last(m.calls).code === 400 && last(m.calls).body.error === '@ 目标不存在' && m.calls.send.length === 0);
}
{
  const m = mk({ groupId: '123', message: '你好', replyToMessageId: '0' });
  await m.hit('/api/send/group');
  ok('D3 引用 id=0 → 400「必须是非零整数」', last(m.calls).code === 400 && /非零整数/.test(last(m.calls).body.error));
}
{
  const m = mk({ groupId: '123', message: '你好', replyToMessageId: 'abc' });
  await m.hit('/api/send/group');
  ok('D4 引用 id 非数字 → 400', last(m.calls).code === 400);
}
{
  const m = mk({ groupId: '123', message: '你好', replyToMessageId: '-12' });
  await m.hit('/api/send/group');
  ok('D5 负数引用 id 合法（消息 id 可能为负）→ 发出去且带了 id', last(m.calls).body.ok === true && m.calls.send[0]?.rid === -12);
}
{
  const m = mk({ groupId: '123', message: '你好', replyToMessageId: '88' });
  await m.hit('/api/send/group');
  ok('D6 引用解析成功 → actualReplyToMessageId 用 resolved.messageId，回执带 quoted', m.calls.send[0]?.rid === 88 && last(m.calls).body.quoted?.msgId === '88');
}
{
  const m = mk({ groupId: '123', message: '你好', replyToMessageId: '88' }, { replyUnresolved: true });
  await m.hit('/api/send/group');
  ok('D7 引用解析不到 → 400 并提示去查 message detail，不发', last(m.calls).code === 400 && /无法解析被引用消息/.test(last(m.calls).body.error) && m.calls.send.length === 0);
}
{
  const m = mk({ groupId: '123', message: '你好' });
  await m.hit('/api/send/reply');
  ok('D8 /api/send/reply 缺 replyToMessageId → 400（这个端点必须引用）', last(m.calls).code === 400 && last(m.calls).body.error === 'replyToMessageId 不能为空');
}
{
  const m = mk({ groupId: '123', message: '你好', replyToMessageId: '   ' });
  await m.hit('/api/send/reply');
  ok('D9 引用 id 只有空格 → 视同没给，400', last(m.calls).code === 400 && last(m.calls).body.error === 'replyToMessageId 不能为空');
}

console.log('E 内容三道闸（字数 → 净化 → 出站清洁）');
{
  const m = mk({ groupId: '123', message: 'x'.repeat(11) }, { maxChars: 10 });
  await m.hit('/api/send/group');
  ok('E1 超长 → 400，文案含「拆成两条重新发」并报实际字数', last(m.calls).code === 400 && /单条消息不能超过 10 字（这条 11 字）/.test(last(m.calls).body.error) && /拆成两条重新发/.test(last(m.calls).body.error));
}
{
  const m = mk({ groupId: '123', message: 'x'.repeat(10) }, { maxChars: 10 });
  await m.hit('/api/send/group');
  ok('E7 刚好等于上限（10/10）→ 放行，判据是「超了才拦」', last(m.calls).body.ok === true && m.calls.send.length === 1);
}
{
  const m = mk({ groupId: '123', message: '这是我的 key sk-xxx' }, { cleanFails: true });
  await m.hit('/api/send/group');
  ok('E2 净化判定不可发 → 403 回原因，不发', last(m.calls).code === 403 && last(m.calls).body.error === '含凭据，已拒发' && m.calls.send.length === 0);
}
{
  const m = mk({ groupId: '123', message: '看 https://x/y' }, { cleanText: '看 [链接]' });
  await m.hit('/api/send/group');
  ok('E3 净化改写后发的是改写版（不是原文）', m.calls.send[0]?.msgs[0] === '看 [链接]');
}
{
  const m = mk({ groupId: '123', message: '（挠头）' }, { tidyEmpty: true });
  await m.hit('/api/send/group');
  ok('E4 出站清洁后没剩下人话 → 400 让模型直说，不发', last(m.calls).code === 400 && /只有动作\/括号备注或后台调度自述/.test(last(m.calls).body.error) && m.calls.send.length === 0);
}
{
  const m = mk({ groupId: '123', message: '好。本轮收尾完成。' }, { tidyText: '好。' });
  await m.hit('/api/send/group');
  ok('E5 出站清洁摘掉后台自述 → 发改写版并留日志', m.calls.send[0]?.msgs[0] === '好。' && m.calls.log.some((l) => l.includes('出站清洁改写')));
}
{
  const m = mk({ groupId: '123', message: '原样' }, { tidyText: '原样' });
  await m.hit('/api/send/group');
  ok('E6 清洁后没变化就不打改写日志（噪声控制）', !m.calls.log.some((l) => l.includes('出站清洁改写')));
}

console.log('F 复读闸');
{
  const m = mk({ groupId: '123', message: '同一句' }, { repeat: true, repeatNotice: '这句 10 秒内发过两遍，换个说法' });
  await m.hit('/api/send/group');
  const b = last(m.calls).body;
  ok('F1 复读 → 400 + repeat:true + 把 dropped 里的 notice 原样回给模型', last(m.calls).code === 400 && b.repeat === true && b.error === '这句 10 秒内发过两遍，换个说法' && m.calls.send.length === 0);
}
{
  const m = mk({ groupId: '123', message: '同一句' }, { repeat: true });
  await m.hit('/api/send/group');
  ok('F2 dropped 里没带 notice → 回默认文案（不是 undefined 抛给模型）', last(m.calls).body.error === '这句你刚说过，换一句', String(last(m.calls).body.error));
}
{
  const m = mk({ groupId: '123', message: '同一句' });
  await m.hit('/api/send/group');
  ok('F3 复读闸传的是 dryRun 预览（真兜底在 sendMessagesV2）', m.calls.guard[0]?.dryRun === true && m.calls.guard[0]?.key === 'group:123');
}

console.log('G 限频');
{
  const now = Date.now();
  const state = { sendTimes: [now - 1000, now - 2000], wakeConfig: { noActionCount: 3 } };
  const m = mk({ groupId: '123', message: '你好' }, { maxPerMinute: 2, state });
  await m.hit('/api/send/group');
  ok('G1 一分钟内已有 2 条、上限 2 → 429 且不发', last(m.calls).code === 429 && /发送频率超限/.test(last(m.calls).body.error) && m.calls.send.length === 0);
}
{
  const now = Date.now();
  const state = { sendTimes: [now - 1000], wakeConfig: { noActionCount: 3 } };
  const m = mk({ groupId: '123', message: '你好' }, { maxPerMinute: 5, state });
  await m.hit('/api/send/group');
  ok('G2 预占一条额度（发送前先 push now）', state.sendTimes.length === 2 && state.sendTimes[1] === m.calls.send[0] ? true : state.sendTimes.length === 2);
}
{
  const state = { sendTimes: new Array(505).fill(0).map(() => 1), wakeConfig: { noActionCount: 0 } };
  const m = mk({ groupId: '123', message: '你好' }, { state });
  await m.hit('/api/send/group');
  ok('G3 sendTimes 超 500 截尾到 500（防状态文件无限涨）', state.sendTimes.length === 500);
}
{
  const now = Date.now();
  const state = { sendTimes: [now - 1000], wakeConfig: { noActionCount: 0 } };
  const m = mk({ groupId: '123', message: '你好' }, { maxPerHour: 1, state });
  await m.hit('/api/send/group');
  ok('G4 小时级上限独立判（分钟没超也可能被小时挡）', last(m.calls).code === 429);
}
{
  // 分钟上限写 0 的语义是「这一层不设限」，不是「限 0 条」。判据若写成 >=0 就会变成恒超限，
  // 线上表现是最常用的发送口在只配了小时上限时全部假 429。
  const m = mk({ groupId: '123', message: '你好' }, { maxPerMinute: 0, maxPerHour: 100 });
  await m.hit('/api/send/group');
  await m.hit('/api/send/group');
  ok('G5 分钟上限 0 只按小时限：连发两条都发得出去', m.calls.send.length === 2);
}

{
  const now = Date.now();
  const state = { sendTimes: [now - 1000], wakeConfig: { noActionCount: 0 } };
  const m = mk({ groupId: '123', message: '你好' }, { maxPerMinute: 2, state });
  await m.hit('/api/send/group');
  ok('G5 刚好用满额度（1 条已发 + 这 1 条 = 上限 2）→ 放行，判据是「超了才拦」', last(m.calls).body.ok === true && m.calls.send.length === 1);
}
{
  const base = new Array(499).fill(0).map((_, i) => i);
  const state = { sendTimes: base, wakeConfig: { noActionCount: 0 } };
  const m = mk({ groupId: '123', message: '你好' }, { state });
  const ref = state.sendTimes;
  await m.hit('/api/send/group');
  ok('G6 刚好攒到 500 条不重新分配（> 500 才截尾；写成 >= 会在边界白切一次数组）', state.sendTimes.length === 500 && state.sendTimes === ref);
}

console.log('H 成功路径 / 失败回滚');
{
  const m = mk({ groupId: '123', message: '你好', systemNotice: true });
  const before = Date.now();
  await m.hit('/api/send/group');
  const b = last(m.calls).body;
  ok('H1 回执 {ok, key, sent, failed, quoted}', b.ok === true && b.key === 'group:123' && b.sent === 1 && b.failed === 0 && b.quoted === null);
  ok('H2 记 recentMessages 时带 systemNotice', m.calls.record[0]?.o?.systemNotice === true);
  ok('H3 st.lastAiReplyAt / lastActionAt 刷新、noActionCount 归零', m.st.lastAiReplyAt >= before && m.st.lastActionAt >= before && m.st.wakeConfig.noActionCount === 0);
  ok('H4 存盘 + 排一次回复检查 + 活动流留痕', m.calls.save === 1 && m.calls.schedule[0] === 'group:123' && m.calls.activity[0]?.startsWith('group:123 [send] 成功 1/1 条'));
}
{
  const m = mk({ groupId: '123', message: '你好', systemNotice: 'true' });
  await m.hit('/api/send/group');
  ok('H5 systemNotice 只认布尔 true（字符串 "true" 不算，防外部洗发言）', m.calls.record[0]?.o?.systemNotice === false);
}
{
  const m = mk({ groupId: '123', message: '你好' }, { sentCount: 0 });
  await m.hit('/api/send/group');
  const b = last(m.calls).body;
  ok('H6 上游一条没发出去 → 回执 sent:0 failed:1，且不排回复检查', b.ok === true && b.sent === 0 && b.failed === 1 && m.calls.schedule.length === 0);
}
{
  const state = { sendTimes: [], wakeConfig: { noActionCount: 0 } };
  const m = mk({ groupId: '123', message: '你好' }, { sendThrows: true, state });
  await m.hit('/api/send/group');
  ok('H7 发送抛错 → 500 回原文', last(m.calls).code === 500 && last(m.calls).body.error === '上游超时');
  ok('H8 失败把预占额度回滚掉（sendTimes 回空）+ 存盘', state.sendTimes.length === 0 && m.calls.save >= 1);
}
{
  const state = { sendTimes: [], wakeConfig: { noActionCount: 0 } };
  const m = mk({ groupId: '123', message: '你好' }, { sendThrows: true, partialSent: true, state });
  await m.hit('/api/send/group');
  ok('H9 部分成功（error.sent 有 1 条）→ 记进 recentMessages、额度不回滚', m.calls.record.length === 1 && state.sendTimes.length === 1);
  ok('H10 部分成功留痕日志（「部分成功 1/1 条」）', m.calls.log.some((l) => l.includes('部分成功 1/1 条')));
}

{
  // 回滚只按「失败条数」删，多一条都不行：把时间钉死造出 sendTimes 里 now 重复的场面，
  // 回滚应当只摘掉自己预占的那一条（剩下的重复项是更早的发送记录，不能顺手吃掉）。
  const FIXED = 1700000000000;
  const realNow = Date.now;
  Date.now = () => FIXED;
  try {
    const state = { sendTimes: [FIXED, FIXED], wakeConfig: { noActionCount: 0 } };
    const m = mk({ groupId: '123', message: '你好' }, { sendThrows: true, state });
    await m.hit('/api/send/group');
    ok('H11 回滚只摘自己那一条（sendTimes 里 now 有重复也只删 1 条）', state.sendTimes.length === 2 && last(m.calls).code === 500, String(state.sendTimes.length));
  } finally {
    Date.now = realNow;
  }
}

console.log('I 结构约束：st/now 必须在 try 之外');
{
  const m = mk({ groupId: '123', message: '你好' }, { sendThrows: true });
  await m.hit('/api/send/group');
  const e = last(m.calls).body.error;
  ok('I1 catch 能读到 st（没变成「st is not defined」）', e === '上游超时', String(e));
}

console.log('J 路由表');
{
  const m = mk({});
  const keys = Object.keys(m.routes).sort();
  ok('J1 只有 3 个键', keys.join(',') === ['POST /api/send/group', 'POST /api/send/private', 'POST /api/send/reply'].sort().join(','), keys.join(','));
  ok('J2 三个端点共用同一个 handler', new Set(keys.map((k) => m.routes[k].toString())).size === 1);
  ok('J3 未命中路径没有键（调用方靠 !route 判空）', m.routes['POST /api/send/voice'] === undefined && m.routes['GET /api/send/group'] === undefined);
}

console.log(`\n${fails.length ? '✗' : '✓'} ${pass} 通过 / ${fails.length} 失败`);
if (fails.length) { console.log('失败：' + fails.join(' / ')); process.exit(1); }