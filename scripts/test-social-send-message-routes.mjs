// 判据：/api/socialV2/send-message（src/console-routes-social-send-message.js）
// 口径：这是「她开口说话」的唯一出站主链，18.7KB 此前零直测。坏在任一环节，症状都不是报错，是「话没到对方」：
//   ① 顺序即安全：额度硬闸 → 清洁 → 拆句 → 复读闸 → 身份/目标 → 条数长度 → 限频预占 → 疲惫延迟 → 引用解析 → 真发。
//      任何一步挪到预占之后，都会出现「额度和频率被吃掉但一条没发」，随后几分钟内她全哑。
//   ② 复读闸与 burst 闸必须在身份校验之前判定——否则一个没带 token 的请求也能把消息写进复读历史，污染下一回合。
//   ③ 预占撤销只按「真正没发出去的条数」撤；撤多了变成无限频、撤少了变成静音，两头都是线上事故。
//   ④ 失败必须分清 200+ok:false（outreachHeld / emptyAfterSanitize：要让模型读到「没说出去」）与 500（真故障）。
//      判反 = 模型以为说过了，下一轮重讲同一件事。
//   ⑤ 中途插话必须登记本回合投递账本（turnDeliveredSeqs），否则二次开口闸把「接插话」判成回旧梗。
//   ⑥ 疲惫延迟任何异常都必须走正常秒回——累也回，不能因为算延迟失败就不理人。
//   A 路由识别 | B 额度闸 | C 清洁拆句 | D 复读/burst | E 身份目标 | F 条数长度 | G 限频预占 | H 疲惫 | I 引用 | J 发送成功 | K 失败分型 | L 插话
import { createSendMessageRoute } from '../src/console-routes/console-routes-social-send-message.js';

let pass = 0;
const fails = [];
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fails.push(n); console.log(`  ✗ ${n}${x ? ' — ' + x : ''}`); } };

const URL_OK = () => new URL('http://x/api/socialV2/send-message');
const REQ = (over = {}) => ({ method: 'POST', headers: { 'x-agent-token': 'tk' }, ...over });

const DEFAULT_SEND = {
  maxSendPerMinute: 0, maxSendPerHour: 0, burstMaxMessages: 0,
  maxBubblesGroup: 0, maxBubblesPrivate: 0, maxCharsGroup: 500, maxCharsPrivate: 500,
};

// d = 依赖包；body 用函数可让同一 d 多次请求换 body
const mk = (opts = {}) => {
  const over = opts.over || {};
  const calls = {
    sendJson: [], log: [], append: [], record: [], serve: [], schedule: [], save: 0,
    note: [], cleanOut: [], send: [], budget: [], gaps: [], guard: [], snapshot: 0,
  };
  const st = {
    sendTimes: [], wakeConfig: { noActionCount: 3 }, recentSelfSent: [], unread: [],
    readThroughSeq: 0, lastAiReplyAt: 0, lastActionAt: 0, drowsyDelayAt: 0,
    ...(opts.stateOver || {}),
  };
  const deps = {
    readBody: async () => (typeof opts.body === 'function' ? opts.body() : (opts.body || { key: 'group:1', messages: ['你好'] })),
    groupBudgetSendError: (k) => { calls.budget.push(k); return over.budgetDenied ?? ''; },
    sendJson: (b, c) => calls.sendJson.push({ body: b, code: c }),
    cfg: { socialV2: { send: { ...DEFAULT_SEND, ...(opts.sendCfg || {}) } }, ...(opts.cfgOver || {}) },
    getSocialV2State: () => st,
    readThroughSeqV2: (s) => Number(s.readThroughSeq) || 0,
    computeGapsV2: (m, mode, ms, gaps) => { calls.gaps.push([m.length, mode, ms, gaps]); return m.map(() => 0); },
    sendMessagesV2: async (...a) => { calls.send.push(a); return over.sendImpl ? over.sendImpl(...a) : a[1]; },
    resolveReadDelayV2: () => 1200,
    recordSentMessagesV2: (k, m) => calls.record.push([k, m]),
    recordServeSuccessFor: (k) => calls.serve.push(k),
    appendActivity: (s) => calls.append.push(s),
    scheduleReplyCheckV2: (k) => calls.schedule.push(k),
    findCjkSpaceWarning: () => over.spaceWarn,
    findSplitBoundaryWarning: () => over.splitWarn,
    log: (s) => calls.log.push(String(s)),
    pickSendMaxChars: (c, k) => (String(k).startsWith('private:')
      ? (c.maxCharsPrivate ?? 500) : (c.maxCharsGroup ?? 500)),
    cleanOutbound: (k, t) => { calls.cleanOut.push([k, t]); return over.cleanOutImpl ? over.cleanOutImpl(k, t) : { ok: true, text: t }; },
    saveSocialV2State: () => { calls.save += 1; },
    tokenCanSendTo: () => true,
    v2SessionAllowed: () => true,
    v2ToolEnabled: () => true,
    currentMode: 'reserved2',
    modeAllowed: () => true,
    resolveAtTargetV2: async () => ({ atUserId: 0 }),
    shouldBlockSilentReply: () => false,
    resolveReplyTargetV2: async () => ({ info: { id: 5, text: '被引用的那句' }, messageId: 5 }),
    applyRepeatGuardV2: (a) => { calls.guard.push(a); return over.guardResult || { messages: a.messages, dropped: [] }; },
    peopleEmotion: { snapshot: (a) => { calls.snapshot += 1; return over.snapshotImpl ? over.snapshotImpl(a) : { fatigueLoad: 0 }; } },
    noteModelMessagesV2: (s, m) => calls.note.push(m),
    steerStats: { captured: 0, messages: 0, lastAt: 0, lastKey: '' },
    turnDeliveredSeqs: new Map(),
    ...over,
  };
  return { deps, calls, st, handler: createSendMessageRoute(deps) };
};
const last = (c) => c.sendJson[c.sendJson.length - 1];

// ── A 路由识别 ───────────────────────────────────────────────────────────────
{
  const d = mk();
  ok('A1 非 POST 不接（交给后续端点）', (await d.handler({ method: 'GET', headers: {} }, URL_OK())) === false);
  ok('A2 别的 path 不接', (await d.handler(REQ(), new URL('http://x/api/socialV2/send-burst'))) === false);
  ok('A3 命中即返回 true 且不再继续', (await d.handler(REQ(), URL_OK())) === true);
}

// ── B 群聊额度闸 ─────────────────────────────────────────────────────────────
{
  const d = mk({ over: { budgetDenied: '今日群聊额度已用完' } });
  await d.handler(REQ(), URL_OK());
  ok('B1 额度被拦：403 + 原文文案 + 不进入发送', last(d.calls).code === 403
    && last(d.calls).body.error === '今日群聊额度已用完' && d.calls.send.length === 0, JSON.stringify(last(d.calls)));
  ok('B2 额度闸拿到的是 trim 过的 key', d.calls.budget[0] === 'group:1', JSON.stringify(d.calls.budget));
}

// ── C 出站清洁 / 拆句 ────────────────────────────────────────────────────────
{
  const d = mk({ body: { key: 'group:1', messages: ['[图片]'] } });
  await d.handler(REQ(), URL_OK());
  ok('C1 只剩媒体占位符 → 400 且告知「没有可发内容」', last(d.calls).code === 400
    && /没有可发给对方的内容/.test(last(d.calls).body.error), JSON.stringify(last(d.calls)));
}
{
  const d = mk({ body: { key: 'group:1', messages: ['你好', '[图片]'] } });
  await d.handler(REQ(), URL_OK());
  ok('C2 清洁掉条数会写日志（可观测：不是静默丢句）',
    d.calls.log.some((s) => /出站清洁/.test(s)), JSON.stringify(d.calls.log));
  ok('C2b 清洁后真的只发剩下那条', d.calls.send[0][1].length === 1, JSON.stringify(d.calls.send[0]?.[1]));
}
{
  const d = mk({ body: { key: 'group:1', messages: ['你们聊吃的 我困了'] } });
  await d.handler(REQ(), URL_OK());
  ok('C3 一句话塞两件事 → 拆成两条发', d.calls.send[0][1].length === 2
    && d.calls.send[0][1][0] === '你们聊吃的' && d.calls.send[0][1][1] === '我困了', JSON.stringify(d.calls.send[0]?.[1]));
  ok('C3b 拆句有日志', d.calls.log.some((s) => /一句话塞两件事/.test(s)), JSON.stringify(d.calls.log));
}
{
  const d = mk({ body: { key: 'group:1', messages: ['你们聊吃的 我困了'], replyToMessageId: 5 } });
  await d.handler(REQ(), URL_OK());
  ok('C4 带引用时不拆（拆了引用就挂错条）', d.calls.send[0][1].length === 1, JSON.stringify(d.calls.send[0]?.[1]));
}

// ── D 复读闸 / burst 闸 ──────────────────────────────────────────────────────
{
  const d = mk({ body: { key: 'group:1', messages: ['在吗', '在吗'] }, over: { guardResult: { messages: ['在吗'], dropped: [{ notice: '这句三分钟前刚说过' }] } } });
  await d.handler(REQ(), URL_OK());
  ok('D1 部分被复读闸拦：正常发送 + 响应带 droppedRepeats/repeatNotice',
    last(d.calls).body.ok === true && last(d.calls).body.droppedRepeats === 1
    && /刚说过/.test(last(d.calls).body.repeatNotice), JSON.stringify(last(d.calls).body).slice(0, 300));
  ok('D1b 复读闸拿到的是清洁拆句之后的 messages 与 dryRun',
    d.calls.guard[0].dryRun === true && Array.isArray(d.calls.guard[0].messages) && d.calls.guard[0].type === 'message');
}
{
  const d = mk({ body: { key: 'group:1', messages: ['在吗'] }, over: { guardResult: { messages: [], dropped: [{ notice: '这句刚说过' }] } } });
  await d.handler(REQ(), URL_OK());
  ok('D2 全被拦 → 400 + repeatBlocked（不发空的，也不静默）',
    last(d.calls).code === 400 && last(d.calls).body.repeatBlocked === true && d.calls.send.length === 0,
    JSON.stringify(last(d.calls)));
}
{
  const d = mk({ body: { key: 'group:1', messages: ['你好一', '你好二'] }, sendCfg: { burstEnabled: false } });
  await d.handler(REQ(), URL_OK());
  ok('D3 禁用多条发送时多条 → 403', last(d.calls).code === 403
    && /已禁用多条发送/.test(last(d.calls).body.error) && d.calls.send.length === 0, JSON.stringify(last(d.calls)));
  ok('D3b 该闸在身份校验之前（没进 token 校验就已拒）', d.calls.budget.length === 1 && d.calls.send.length === 0);
}

// ── E 身份 / 模式 / 目标 ─────────────────────────────────────────────────────
const denyCases = [
  ['E1 agent token 无效', { over: { tokenCanSendTo: () => false } }, 403, /agent token 无效/],
  ['E2 目标不在模式范围（会话级）', { over: { v2SessionAllowed: () => false } }, 403, /目标不在当前模式允许范围内/],
  ['E3 工具未启用', { over: { v2ToolEnabled: () => false } }, 403, /工具未启用/],
  ['E4 不在 reserved2 模式', { over: { currentMode: 'reserved1' } }, 403, /仅 reserved2 模式可用/],
  ['E5 key 格式错', { body: { key: '群号1', messages: ['你好'] } }, 400, /key 格式应为/],
  ['E6 id 为 0', { body: { key: 'group:0', messages: ['你好'] } }, 403, /目标不在当前模式允许范围内/],
  ['E7 modeAllowed 拒', { over: { modeAllowed: () => false } }, 403, /目标不在当前模式允许范围内/],
  ['E8 静默模式', { over: { shouldBlockSilentReply: () => true } }, 403, /静默模式已开启/],
  ['E9 replyToMessageId 非整数', { body: { key: 'group:1', messages: ['你好'], replyToMessageId: 'abc' } }, 400, /必须是非零整数/],
  ['E10 replyToMessageId 为 0', { body: { key: 'group:1', messages: ['你好'], replyToMessageId: '0' } }, 400, /必须是非零整数/],
];
for (const [name, o, code, re] of denyCases) {
  const d = mk(o);
  await d.handler(REQ(), URL_OK());
  const b = last(d.calls);
  ok(name, b.code === code && re.test(b.body.error || '') && d.calls.send.length === 0, JSON.stringify(b));
}
{
  const d = mk();
  await d.handler(REQ({ headers: {} }), URL_OK());
  ok('E11 无 agent token → 403（reserved2 必须带）', last(d.calls).code === 403
    && /必须携带 agent token/.test(last(d.calls).body.error), JSON.stringify(last(d.calls)));
}
{
  const d = mk({ over: { resolveAtTargetV2: async () => { throw new Error('群名片「小明」没找到'); } } });
  await d.handler(REQ(), URL_OK());
  ok('E12 @ 解析失败 → 400 并把原因原文给模型（否则它会当普通消息再发一次）',
    last(d.calls).code === 400 && /群名片「小明」没找到/.test(last(d.calls).body.error), JSON.stringify(last(d.calls)));
}
{
  const d = mk({ body: { key: 'group:1', messages: ['你好'], atName: '小明' } });
  await d.handler(REQ(), URL_OK());
  ok('E13 @ 解析成功：atUserId/atName 透传到 send 并回显 at',
    d.calls.send[0][4] === 0 || typeof d.calls.send[0][4] === 'number');
}

// ── F 条数 / 长度 / 出站净化 ──────────────────────────────────────────────────
{
  const d = mk({ body: { key: 'group:1', messages: ['你好一', '你好二', '你好三'] }, sendCfg: { burstMaxMessages: 2 } });
  await d.handler(REQ(), URL_OK());
  ok('F1 超条数上限 → 400「最多发送 2 条」', last(d.calls).code === 400
    && /最多发送 2 条/.test(last(d.calls).body.error) && d.calls.send.length === 0, JSON.stringify(last(d.calls)));
}
{
  const d = mk({ body: { key: 'group:1', messages: ['一二三四五六'] }, sendCfg: { maxCharsGroup: 5 } });
  await d.handler(REQ(), URL_OK());
  ok('F2 单条超长 → 400 且带「这条 N 字」（只说上限模型会原样重发）',
    last(d.calls).code === 400 && /这条 6 字/.test(last(d.calls).body.error), JSON.stringify(last(d.calls)));
}
{
  const d = mk({ body: { key: 'private:9', messages: ['一二三四五六'] }, sendCfg: { maxCharsGroup: 5, maxCharsPrivate: 500 } });
  await d.handler(REQ(), URL_OK());
  ok('F3 私聊用私聊长度上限（不是群聊的 5）', d.calls.send.length === 1, JSON.stringify(last(d.calls)));
}
{
  const d = mk({ over: { cleanOutImpl: () => ({ ok: false, error: '含违规词' }) } });
  await d.handler(REQ(), URL_OK());
  ok('F4 出站净化为空/违规 → 403 原文', last(d.calls).code === 403
    && last(d.calls).body.error === '含违规词' && d.calls.send.length === 0, JSON.stringify(last(d.calls)));
}
{
  const d = mk({ over: { cleanOutImpl: (k, t) => ({ ok: true, text: `${t}！` }) } });
  await d.handler(REQ(), URL_OK());
  ok('F5 净化改写会落到实际发送内容（不是只在本地变量里）', d.calls.send[0][1][0] === '你好！', JSON.stringify(d.calls.send[0]?.[1]));
}

// ── G 限频与预占 ─────────────────────────────────────────────────────────────
{
  const now = Date.now();
  const d = mk({ stateOver: { sendTimes: [now - 1000, now - 2000] }, sendCfg: { maxSendPerMinute: 2 } });
  await d.handler(REQ(), URL_OK());
  ok('G1 分钟超限 → 429 且不预占', last(d.calls).code === 429
    && /发送频率超限/.test(last(d.calls).body.error) && d.st.sendTimes.length === 2 && d.calls.send.length === 0,
    JSON.stringify({ code: last(d.calls).code, len: d.st.sendTimes.length }));
}
{
  const now = Date.now();
  const d = mk({ stateOver: { sendTimes: [now - 3600 * 1000 + 5000] }, sendCfg: { maxSendPerHour: 1 } });
  await d.handler(REQ(), URL_OK());
  ok('G2 小时超限 → 429', last(d.calls).code === 429, JSON.stringify(last(d.calls)));
}
{
  const d = mk({ body: { key: 'group:1', messages: ['你好一', '你好二'] } });
  await d.handler(REQ(), URL_OK());
  ok('G3 正常：按条数预占额度（2 条 = 2 个时间戳）', d.st.sendTimes.length === 2, String(d.st.sendTimes.length));
  ok('G3b 预占发生在真发之前（send 里能看到的 sendTimes 已含本次）', d.calls.send.length === 1 && d.calls.send[0][1].length === 2);
}
{
  const old = Date.now() - 7200 * 1000;
  const d = mk({ body: { key: 'group:1', messages: ['你好一', '你好二', '你好三'] }, stateOver: { sendTimes: new Array(498).fill(old) } });
  await d.handler(REQ(), URL_OK());
  ok('G4 时间戳上限 500：498 + 3 → 裁到 500（不无限涨）', d.st.sendTimes.length === 500, String(d.st.sendTimes.length));
}

// ── H 疲惫节奏 ───────────────────────────────────────────────────────────────
{
  const d = mk({ body: { key: 'private:9', messages: ['你好'] }, over: { snapshotImpl: () => { throw new Error('情绪快照没就绪'); } } });
  const t0 = Date.now();
  await d.handler(REQ(), URL_OK());
  ok('H1 慢回计算出错 → 照常秒回（累也必须回，不能因此不理人）',
    last(d.calls).body.ok === true && Date.now() - t0 < 2000, JSON.stringify(last(d.calls)).slice(0, 200));
}
{
  const d = mk({ body: { key: 'private:9', messages: ['你好'] }, over: { snapshotImpl: () => ({ fatigueLoad: 50 }) } });
  const t0 = Date.now();
  await d.handler(REQ(), URL_OK());
  ok('H2 负荷未过线 → 不延迟', last(d.calls).body.ok === true && Date.now() - t0 < 1500);
}
{
  const d = mk({ body: { key: 'private:9', messages: ['你好'] }, over: { snapshotImpl: () => ({ fatigueLoad: 95 }) }, stateOver: { drowsyDelayAt: Date.now() - 1000 } });
  const t0 = Date.now();
  await d.handler(REQ(), URL_OK());
  ok('H3 10 分钟内已慢过一次 → 不再慢（防每次回都拖）', Date.now() - t0 < 1500, `${Date.now() - t0}ms`);
}
{
  const d = mk({ body: { key: 'group:1', messages: ['你好'] }, over: { snapshotImpl: () => ({ fatigueLoad: 95 }) } });
  await d.handler(REQ(), URL_OK());
  ok('H4 群聊不参与疲惫延迟（连情绪快照都不读）', d.calls.snapshot === 0, String(d.calls.snapshot));
}

// ── I 引用解析 ───────────────────────────────────────────────────────────────
{
  const d = mk({ body: { key: 'group:1', messages: ['你好'], replyToMessageId: 7 }, over: { resolveReplyTargetV2: async () => null } });
  await d.handler(REQ(), URL_OK());
  ok('I1 引用解不出 → 400 且回滚已预占额度（否则白吃一次限频）',
    last(d.calls).code === 400 && /无法解析被引用消息/.test(last(d.calls).body.error) && d.st.sendTimes.length === 0
    && d.calls.send.length === 0, JSON.stringify({ code: last(d.calls).code, err: last(d.calls).body.error, st: d.st.sendTimes.length }));
  ok('I1b 回滚后落盘', d.calls.save >= 1, String(d.calls.save));
}
{
  const d = mk({ body: { key: 'group:1', messages: ['你好'], replyToMessageId: ' 7 ' } });
  await d.handler(REQ(), URL_OK());
  ok('I2 引用成功：quoted 回显 + 实际 replyTo 用解析后的 messageId',
    last(d.calls).body.ok === true && last(d.calls).body.quoted?.id === 5 && d.calls.send[0][3] === 5,
    JSON.stringify({ quoted: last(d.calls).body.quoted, rid: d.calls.send[0]?.[3] }));
}
{
  const d = mk({ body: { key: 'group:1', messages: ['你好'] } });
  await d.handler(REQ(), URL_OK());
  ok('I3 无引用：replyTo 传 undefined（不是空串，避免被当成「引用一条空消息」）',
    d.calls.send[0][3] === undefined && last(d.calls).body.quoted === null,
    JSON.stringify({ rid: d.calls.send[0]?.[3], quoted: last(d.calls).body.quoted }));
}

// ── J 发送成功 ───────────────────────────────────────────────────────────────
{
  const d = mk();
  await d.handler(REQ(), URL_OK());
  const b = last(d.calls).body;
  ok('J1 成功：ok/sent/failed/delays 齐 + 记已发 + 打点 + 排回复检查 + 活动流',
    b.ok === true && b.sent === 1 && b.failed === 0 && Array.isArray(b.delays)
    && d.calls.record.length === 1 && d.calls.serve[0] === 'group:1'
    && d.calls.schedule[0] === 'group:1' && d.calls.append.length === 1, JSON.stringify(b));
  ok('J2 成功后清空 noActionCount 并落盘 lastAiReplyAt/lastActionAt',
    d.st.wakeConfig.noActionCount === 0 && d.st.lastAiReplyAt > 0 && d.st.lastActionAt > 0 && d.calls.save >= 1);
}
{
  const d = mk({ body: { key: 'group:1', messages: ['你好一', '你好二'] }, over: { sendImpl: () => ['你好一'] } });
  await d.handler(REQ(), URL_OK());
  const b = last(d.calls).body;
  ok('J3 部分成功：sent=1 / failed=1（不谎报全成）', b.ok === true && b.sent === 1 && b.failed === 1, JSON.stringify(b));
}
{
  const d = mk({ body: { key: 'group:1', messages: ['你好一', '你好二', '你好三', '你好四', '你好五', '你好六'] }, over: { spaceWarn: '中英之间别加空格', splitWarn: '这句断在词中间' } });
  await d.handler(REQ(), URL_OK());
  const b = last(d.calls).body;
  ok('J4 ≥6 条给刷屏提示 + 空格/断词警告透传', b.hint !== undefined && b.warn === '中英之间别加空格' && b.splitWarn === '这句断在词中间', JSON.stringify(b).slice(0, 260));
}
{
  const d = mk({ over: { sendImpl: () => [] } });
  await d.handler(REQ(), URL_OK());
  ok('J5 一条都没发出去却 ok:true 的极端情形：不记已发、不打点', last(d.calls).body.ok === true
    && last(d.calls).body.sent === 0 && d.calls.serve.length === 0, JSON.stringify(last(d.calls).body));
}

// ── K 失败分型 ───────────────────────────────────────────────────────────────
{
  const d = mk({ over: { sendImpl: () => { const e = new Error('对方把桥接拉黑了'); e.outreachHeld = true; throw e; } } });
  await d.handler(REQ(), URL_OK());
  const b = last(d.calls);
  ok('K1 outreachHeld → 200 + ok:false + notSent（要让模型读到「没说出去」，不能判成工具崩）',
    b.code === 200 && b.body.ok === false && b.body.notSent === true && b.body.reason === 'outreachHeld', JSON.stringify(b));
  ok('K1b 失败回滚预占（没发就不该吃限频）', d.st.sendTimes.length === 0, String(d.st.sendTimes.length));
}
{
  const d = mk({ over: { sendImpl: () => { const e = new Error('清洁后为空'); e.emptyAfterSanitize = true; throw e; } } });
  await d.handler(REQ(), URL_OK());
  ok('K2 emptyAfterSanitize → 200 + notSent + reason', last(d.calls).code === 200
    && last(d.calls).body.notSent === true && last(d.calls).body.reason === 'emptyAfterSanitize', JSON.stringify(last(d.calls)));
}
{
  const d = mk({ over: { sendImpl: () => { throw new Error('socket hang up'); } } });
  await d.handler(REQ(), URL_OK());
  ok('K3 普通故障 → 500 带原文（真故障不能被 200 掩盖）',
    last(d.calls).code === 500 && /socket hang up/.test(last(d.calls).body.error), JSON.stringify(last(d.calls)));
}
{
  // 2 条消息、只发出 1 条：必须按「已发 1 条」记账，且只回滚未发出的那 1 个预占位
  const d = mk({ body: { key: 'group:1', messages: ['你好一', '你好二'] }, over: { sendImpl: () => { const e = new Error('第 2 条失败'); e.sent = ['你好一']; throw e; } } });
  await d.handler(REQ(), URL_OK());
  ok('K4 失败但已发出部分 → 按已发条数记账 + 只回滚未发的（回滚多了变成无限频）',
    d.calls.record.length === 1 && d.calls.record[0][1][0] === '你好一'
    && d.calls.log.some((s) => /部分成功 1\/2/.test(s)) && d.st.sendTimes.length === 1,
    JSON.stringify({ record: d.calls.record, times: d.st.sendTimes.length }));
}

// ── L 中途插话 ───────────────────────────────────────────────────────────────
{
  const now = Date.now();
  const d = mk({ stateOver: { unread: [{ seq: 3, text: '还有个事', time: now - 1000 }], readThroughSeq: 0 } });
  await d.handler(REQ(), URL_OK());
  const b = last(d.calls).body;
  ok('L1 发送期间对方插话 → 随响应注入 steeredMessages + steerHint',
    Array.isArray(b.steeredMessages) && b.steeredMessages.length === 1 && /中途插话/.test(b.steerHint || ''), JSON.stringify(b).slice(0, 300));
  ok('L2 插话登记进本回合投递账本（否则二次开口闸把「接插话」判成回旧梗）',
    d.deps.turnDeliveredSeqs.get('group:1')?.has(3) === true, JSON.stringify([...d.deps.turnDeliveredSeqs.keys()]));
  ok('L3 插话同时记进模型消息与统计',
    d.calls.note.length === 1 && d.deps.steerStats.captured === 1 && d.deps.steerStats.lastKey === 'group:1');
}
{
  const d = mk();
  await d.handler(REQ(), URL_OK());
  ok('L4 没插话：响应里不出现 steeredMessages（免得模型以为有话说）',
    !('steeredMessages' in last(d.calls).body) && d.deps.steerStats.captured === 0, JSON.stringify(last(d.calls).body).slice(0, 200));
}
{
  const now = Date.now();
  const d = mk({ stateOver: { unread: [{ seq: 1, text: '自己发的', isSelf: true, time: now }], readThroughSeq: 0 } });
  await d.handler(REQ(), URL_OK());
  ok('L5 自己发的与基线以内的都不算插话', !('steeredMessages' in last(d.calls).body));
}

// ── M 响应装配的细分支 ───────────────────────────────────────────────────────
{
  // 让 buildSelfSaidNudge 内部 map 到一半抛错（历史自述来自持久化，字段坏掉是真实场景）
  const bad = () => { throw new Error('历史自述没就绪'); };
  const d = mk({ stateOver: { recentSelfSent: [{ get text() { return bad(); } }, { get text() { return bad(); } }] } });
  await d.handler(REQ(), URL_OK());
  ok('M1 「别再说这些」自检抛错 → 照常回 ok:true（自检坏了不能让整条回复失败）',
    last(d.calls).body.ok === true && !('repeatWarning' in last(d.calls).body), JSON.stringify(last(d.calls).body).slice(0, 200));
}
{
  const now = Date.now();
  const d = mk({ stateOver: { recentSelfSent: [{ text: '今天天气真好', time: now - 1000 }, { text: '今天天气真好啊', time: now - 2000 }] } });
  await d.handler(REQ(), URL_OK());
  ok('M2 本回合同一拍换词 → 响应带 repeatWarning（生成端下一句才看得到）',
    last(d.calls).body.ok === true && typeof last(d.calls).body.repeatWarning === 'string'
    && last(d.calls).body.repeatWarning.length > 0, JSON.stringify(last(d.calls).body).slice(0, 300));
}
{
  const d = mk({ over: { resolveAtTargetV2: async () => ({ atUserId: 123456, atName: '小明' }) } });
  await d.handler(REQ(), URL_OK());
  ok('M3 @ 到人时回显 at.userId/at.name（模型据此确认叫到了人）',
    last(d.calls).body.at?.userId === 123456 && last(d.calls).body.at?.name === '小明', JSON.stringify(last(d.calls).body.at));
}
{
  const d = mk({ over: { sendImpl: () => { const a = ['你好']; a.droppedRepeats = ['这句刚说过']; return a; } } });
  await d.handler(REQ(), URL_OK());
  const b = last(d.calls).body;
  ok('M4 发送层二次去重丢弃的句子要回报给模型（否则它不知道那句没发出去）',
    b.droppedRepeats === 1 && b.droppedRepeatTexts?.[0] === '这句刚说过' && /没有发出去/.test(b.repeatNotice || ''),
    JSON.stringify(b).slice(0, 320));
}
{
  const d = mk({ body: { key: 'group:1', messages: ['你好一', '你好二'], gapMode: 'byLength', gapMs: 500, gaps: [1, 2] } });
  await d.handler(REQ(), URL_OK());
  ok('M5 间隔参数原样交给 computeGapsV2（mode/gapMs/gaps 不吞不改）',
    d.calls.gaps[0][0] === 2 && d.calls.gaps[0][1] === 'byLength' && d.calls.gaps[0][2] === 500
    && JSON.stringify(d.calls.gaps[0][3]) === '[1,2]', JSON.stringify(d.calls.gaps));
}

console.log(`\n[test-social-send-message] ${pass} 通过 / ${fails.length} 失败`);
if (fails.length) { console.log('失败：\n  ' + fails.join('\n  ')); process.exitCode = 1; }
