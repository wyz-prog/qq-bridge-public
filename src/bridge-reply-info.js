// 整函数搬出：resolveReplyInfo（97 行，原 src/bridge.js L22448~L22544）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createResolveReplyInfo(deps) {
  const replyInfoCache = deps.replyInfoCache;
  const log = deps.log;
  const segmentsToText = deps.segmentsToText;
  const pruneReplyInfoCache = deps.pruneReplyInfoCache;
  const findLocalReplyInfo = deps.findLocalReplyInfo;
  const resolveGroupMemberName = deps.resolveGroupMemberName;
  const onebotHttpAction = deps.onebotHttpAction;
  const REPLY_INFO_TTL_MS = deps.REPLY_INFO_TTL_MS;
  const REPLY_NEGATIVE_TTL_MS = deps.REPLY_NEGATIVE_TTL_MS;
  const bot = deps.bot;

  async function resolveReplyInfo(kind, convId, messageId, selfId = null) {
    pruneReplyInfoCache();
    const cacheKey = `${kind}:${String(convId)}:${String(messageId)}`;
    const hit = replyInfoCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < (hit.info ? REPLY_INFO_TTL_MS : REPLY_NEGATIVE_TTL_MS)) return hit.info;
    // 2026-12-08 本地优先：她自己发出去的话，本地账本里有真 messageId + 原文。
    // 现场 01:09 老大引用她 01:05 说的「亲够了就睡，不睡别烦我」（QQ 里 id=-15******65），
    // get_msg 当时返回的却是另一句「锅是群里的，碗是你的」，模型答的是那句错误的话。
    // 本地能对上 id 的，就别再问网关——账本是我们自己写的，比网关的 id 映射可信。
    const local = findLocalReplyInfo(kind, convId, messageId, selfId);
    if (local) {
      replyInfoCache.set(cacheKey, { info: local, ts: Date.now() });
      return local;
    }
    try {
      const numericId = Number(messageId);
      if (!Number.isSafeInteger(numericId)) {
        log(`引用消息 id 超出安全整数范围，拒绝解析: ${messageId}`);
        replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
        return null;
      }
      const raw = await bot.getMessage(numericId);
      if (!raw) {
        replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
        return null;
      }
      // 消息归属校验：防止跨会话读取其他群/私聊消息。
      // 若网关返回的 raw 对象连归属字段都缺失，则视为无法确认归属，拒绝返回内容。
      // 2026-12-08：再加 message_type 这一道——网关对私聊会带 message_type=private、
      // 对群聊带 group；只要这个字段存在就必须和当前会话类型一致，避免拿群消息 id 冒充私聊引用。
      const rawType = raw.message_type ?? raw.messageType;
      if (rawType != null && String(rawType) !== String(kind)) {
        replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
        return null;
      }
      if (kind === 'group') {
        const rawGroup = raw.group_id ?? raw.groupId;
        if (rawGroup == null) {
          replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
          return null;
        }
        if (String(rawGroup) !== String(convId)) {
          replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
          return null;
        }
      } else {
        const rawUser = raw.user_id ?? raw.userId ?? raw.sender?.user_id;
        const rawGroup = raw.group_id ?? raw.groupId;
        // 私聊消息必须同时满足：没有群归属，且发送者匹配。防止用群消息 id 跨会话读取。
        if (rawGroup != null) {
          replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
          return null;
        }
        if (rawUser == null) {
          replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
          return null;
        }
        if (String(rawUser) !== String(convId) && !(selfId != null && String(rawUser) === String(selfId))) {
          replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
          return null;
        }
      }
      const sender = raw.sender?.card || raw.sender?.nickname || String(raw.sender?.user_id ?? raw.user_id ?? '未知');
      // 被引用语音的音色归**被引用者**所有，不是当前发言人的（否则小吉会把别人的嗓子记到他头上）
      const voiceSpeaker = raw.sender?.user_id ?? raw.user_id ?? '';
      const text = await segmentsToText(raw.message ?? [], {
        resolveAtName: kind === 'group' ? (qq) => resolveGroupMemberName(convId, qq) : null,
        includeReply: false,
        // 被引用的消息本身可能就是语音（「他刚说的那个」）。不注入通道的话
        // 这里只会渲染成 `[语音]`，模型照样听不懂被引用的内容。
        translateVoice: onebotHttpAction,
        voiceSpeaker
      });
      const senderUserId = raw.sender?.user_id ?? raw.user_id ?? null;
      // 2026-12-02：被引用人是不是小吉自己，必须显式带出来。
      // 旧版只给 sender 昵称（「小吉」/「我」），模型看到整条消息 who=对方，
      // 就把引用里的内容也当成对方说的 —— 现场 16:34 老大引用「小吉：没积分了？…」，
      // 她 16:35 回「我刚那句『没积分了』不是我说的啊」，把话认成了别人的。
      // 11-08 案例的复发条件正是「新增喂给模型的通道时只留昵称、不留身份」。
      const isSelfRef = selfId != null && senderUserId != null && String(senderUserId) === String(selfId);
      const info = {
        sender: String(sender ?? ''),
        text: String(text ?? '').slice(0, 200),
        userId: senderUserId != null ? String(senderUserId) : null,
        isSelf: isSelfRef,
        // 网关返回的 time 是秒；统一换成毫秒，供引用行显示「N分钟前」。
        time: Number(raw.time) > 0 ? Number(raw.time) * 1000 : 0,
        source: 'gateway'
      };
      replyInfoCache.set(cacheKey, { info, ts: Date.now() });
      return info;
    } catch (error) {
      log('解析引用消息失败:', error?.message ?? error);
      replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
      return null;
    }
  }

  return resolveReplyInfo;
}
