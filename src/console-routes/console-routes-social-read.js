// 控制台 /api/socialV2 的三个只读端点：unread / recent / day-timeline
// （2026-12-13 从 bridge.js 的 startConsoleServer 那个 1 万行匿名处理器里搬出来，第五刀）
//
// 为什么先搬这三个：它们是**只读且共享同一套守卫**的一族——
//   ① 都先校验 key（空 key / agent token 越权 / 模式不允许 / 工具未启用，四道 403/400）
//   ② 都要区分「本人读」和「拿私聊令牌看群」：跨会话只读**不推进对方水位**，
//      否则私聊瞄一眼，群那边 readThroughSeq 被推走，她反而「以为看过了」而漏消息
//   ③ 都是「读回来给模型看」的数据，错了不会抛错，只会让她看不见消息或把同一批消息看两遍
// 这三条都属于「静默错」：日志干净、接口 200、行为不对。
//
// 依赖全部由调用方注入（sendJson / 四个守卫 / 状态读取 / 水位推进 / 表情图补全 / 日档）。
// 行为与搬出来之前逐字一致；注释里的日期与判断保留，那是当时的取舍记录。

/**
 * @param {object} deps
 * @param {(body:any,status?:number)=>void} deps.sendJson  控制台统一响应
 * @param {(key:string,token:string)=>boolean} deps.tokenCanReadSession
 * @param {(key:string)=>boolean} deps.v2SessionAllowed
 * @param {(tool:string)=>boolean} deps.v2ToolEnabled
 * @param {(key:string)=>object} deps.getSocialV2State
 * @param {(key:string,token?:string)=>boolean} deps.isCrossSessionUse
 * @param {(st:object,msgs:any[])=>number} deps.noteModelMessagesV2
 * @param {(st:object)=>number} deps.readThroughSeqV2
 * @param {(msgs:any[])=>Promise<any[]>} deps.withFaceImages
 * @param {()=>string} deps.chatDayOf
 * @param {(day:string,opts:object)=>object} deps.buildDayTimeline
 * @param {(day:string)=>string[]} deps.listDayKeys
 * @returns {Record<string, (ctx:{req:object,url:URL})=>Promise<void>>}
 */
export function createSocialReadRoutes(deps) {
  const {
    sendJson,
    tokenCanReadSession,
    v2SessionAllowed,
    v2ToolEnabled,
    getSocialV2State,
    isCrossSessionUse,
    noteModelMessagesV2,
    readThroughSeqV2,
    withFaceImages,
    chatDayOf,
    buildDayTimeline,
    listDayKeys,
  } = deps;

  // 四道守卫。为什么写成一个函数：三个端点原来各抄一遍，抄的时候漏一条就是越权，
  // 而且漏了不报错——所以这里只留一份，新增只读端点直接复用。
  // toolName 是「未启用时要报的那个工具名」，文案要跟 preset 里的工具名一致，否则模型照着改也改不对。
  const guard = (req, key, tool, toolName) => {
    if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return false; }
    if (req.headers['x-agent-token'] && !tokenCanReadSession(key, req.headers['x-agent-token'])) {
      sendJson({ ok: false, error: 'agent token 无效' }, 403);
      return false;
    }
    if (req.headers['x-agent-token'] && !v2SessionAllowed(key)) {
      sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
      return false;
    }
    if (req.headers['x-agent-token'] && !v2ToolEnabled(tool)) {
      sendJson({ ok: false, error: `工具未启用：${toolName}` }, 403);
      return false;
    }
    return true;
  };

  return {
    '/api/socialV2/unread': async ({ req, url }) => {
      const key = String(url.searchParams.get('key') ?? '').trim();
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 30));
      if (!guard(req, key, 'getUnread', 'qq_get_unread_messages')) return;
      const afterRaw = url.searchParams.get('afterSeq');
      const afterSeq = afterRaw === null ? null : Number(afterRaw);
      if (afterRaw !== null && (!/^\d+$/.test(afterRaw) || !Number.isSafeInteger(afterSeq) || afterSeq < 0)) {
        sendJson({ ok: false, error: 'afterSeq 必须是非负安全整数；从最早未读开始请传 0' }, 400);
        return;
      }
      const st = getSocialV2State(key);
      // Preserve the old tail read by default; cursor paging lets a backlog
      // larger than one response be read completely, even outside recent.
      const messages = afterSeq === null ? st.unread.slice(-limit)
        : st.unread.filter((m) => Number.isSafeInteger(m.seq) && m.seq > afterSeq).slice(0, limit);
      // 跨会话只读（拿私聊令牌看群）不推进对方水位：否则私聊瞄一眼，
      // 群那边的 readThroughSeq 被推走，群里她反而「以为看过了」而漏消息。
      const crossRead = isCrossSessionUse(key, req.headers['x-agent-token']);
      const readThroughSeq = (req.headers['x-agent-token'] && !crossRead) ? noteModelMessagesV2(st, messages) : readThroughSeqV2(st);
      sendJson({ ok: true, key, unreadCount: st.unread.length, messages: await withFaceImages(messages), readThroughSeq });
    },

    '/api/socialV2/recent': async ({ req, url }) => {
      const key = String(url.searchParams.get('key') ?? '').trim();
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 20));
      const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
      if (!guard(req, key, 'getRecent', 'qq_get_recent_messages')) return;
      const st = getSocialV2State(key);
      const start = Math.max(0, st.recentMessages.length - offset - limit);
      const end = Math.max(0, st.recentMessages.length - offset);
      const messages = st.recentMessages.slice(start, end);
      // 跨会话只读（拿私聊令牌看群）不推进对方水位：否则私聊瞄一眼，
      // 群那边的 readThroughSeq 被推走，群里她反而「以为看过了」而漏消息。
      const crossRead = isCrossSessionUse(key, req.headers['x-agent-token']);
      const readThroughSeq = (req.headers['x-agent-token'] && !crossRead) ? noteModelMessagesV2(st, messages) : readThroughSeqV2(st);
      sendJson({ ok: true, key, messages: await withFaceImages(messages), readThroughSeq });
    },

    // 全天时间线（2026-11-29）：给睡前日记和事后回溯用。
    // 素材是 state/chat-days/*.jsonl 的逐条日档（比 recentMessages 的 300 条窗口久），
    // 太长时按「自己全留、别人均匀抽样」压缩，保证不撑爆模型的上下文。
    '/api/socialV2/day-timeline': async ({ req, url }) => {
      const key = String(url.searchParams.get('key') ?? '').trim();
      if (!guard(req, key, 'getRecent', 'qq_day_timeline')) return;
      const day = String(url.searchParams.get('date') ?? '').trim() || chatDayOf();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) { sendJson({ ok: false, error: 'date 要 YYYY-MM-DD' }, 400); return; }
      const maxChars = Math.min(20000, Math.max(1000, Number(url.searchParams.get('maxChars')) || 6000));
      const r = buildDayTimeline(day, { key, maxChars });
      sendJson({ ok: true, key, ...r, keys: listDayKeys(day) });
    },
  };
}