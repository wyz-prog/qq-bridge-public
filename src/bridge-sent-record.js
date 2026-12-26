// 整函数搬出：recordSentMessagesV2（82 行，原 src/bridge.js L21746~L21827）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { noteSelfSent } from './social/self-sent-dedupe.js';

export function createRecordSentMessagesV2(deps) {
  const ackVideoJobNotices = deps.ackVideoJobNotices;
  const ackMemeJobNotices = deps.ackMemeJobNotices;
  const getSocialV2State = deps.getSocialV2State;
  const redactKnownTokensOnly = deps.redactKnownTokensOnly;
  const saveSocialV2State = deps.saveSocialV2State;
  const cfg = deps.cfg;
  const FOOD_CFG = deps.FOOD_CFG;
  const aiSent = deps.aiSent;
  const log = deps.log;
  const countBegsToday = deps.countBegsToday;
  const describeCooldown = deps.describeCooldown;
  const noteDayMessage = deps.noteDayMessage;

  function recordSentMessagesV2(key, messages, opts = {}) {
    // 真的发出话 → 之前注入的视频任务回执算送达，清掉 pending（2026-11-15）。
    // 这是「回执是否被看到」的唯一可靠信号：投递失败的路径走不到这里，下一轮还能补。
    ackVideoJobNotices(key);
    ackMemeJobNotices(key);
    const st = getSocialV2State(key);
    const now = Date.now();
    const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
    const list = Array.isArray(messages) ? messages : [];
    // 讨饭落账：许可被这条消息真正用掉了，才算「讨了一次饭」。
    // 为什么不在开许可时记：开了许可但这一轮没说出话（改主意、被别的闸门拦下）不该吃冷却，
    // 否则一次没发出去的讨饭会白占两小时额度。
    if (st.begLicense && Number(st.begLicense.used) > 0 && st.begLicense.logged !== true) {
      st.begLicense.logged = true;
      const sevenDaysAgo = now - 7 * 24 * 3600 * 1000;
      const times = (Array.isArray(st.begTimes) ? st.begTimes : [])
        .map((t) => Number(t)).filter((t) => Number.isFinite(t) && t > sevenDaysAgo);
      times.push(now);
      st.begTimes = times.slice(-30);
      log(`[food] ${key} 说出一句讨饭，今日已讨 ${countBegsToday({ entries: times.map((at) => ({ at, source: 'beg' })), now })} 次，冷却 ${describeCooldown(FOOD_CFG.begCooldownMs)}`);
    }
    for (let i = 0; i < list.length; i++) {
      const text = redactKnownTokensOnly(String(list[i] ?? '')).slice(0, 200);
      // 2026-12-24：记一笔「这句是我说出去的」。sent-ack 的补记会据此跳过同句，
      // 免得同一句话在日档与 recentMessages 里各出现两行（一条无 id、一条带 id）。
      try { noteSelfSent(key, text, now + i * 1000); } catch { /* 记账坏了不挡发送 */ }
      // 2026-11-22：写入平台 message_id。判重靠它，不靠内容哈希。
      // 背景：她发出去的话在掉线重连后被 history 原样回显一遍（sender 变成她的昵称、
      // 还带 history:true），而本地入账这条没有 id，`catchUpLostHistory` 的
      // existingIds 只认 messageId —— 于是同一句在上下文里出现两次。
      // 实测 16 组重复全部是这个形状（本地 sender='我' 无 id / 回显 sender='小吉' 有 id）。
      // 上一版的兜底是「同文本 + ±120s 窗口」，但真实补历史发生在掉线数小时后，
      // |Δt| 恒 > 2 分钟，窗口从来没命中过 —— 这条路走不通，所以改成补 id。
      // 取不到的（例如表情/网关没回 message_id）留 null，交给原有的内容兜底。
      const mid = Array.isArray(messages?.ids) ? messages.ids[i] : null;
      // 2026-11-04 修（老大：「我那边把自己的话看成我的话了」）：
      // 以前这里只写 recentMessages，**从不往 aiSent 指纹账本登记**。
      // 而补历史时 byHuman 的判据是「账本里没有 = 人手打的」，于是：
      //   bridge 发出去的话 → 从 QQ 历史读回来 → 账本里查不到 → 全被标「主人手动：」
      //   → 她读到「主人手动：嗯，是挺无聊的」，就以为这句是老大说的。
      // 一句自己的话被自己转述成老大的话，这就是身份错乱的来源。
      // 每次真正发出去就登记一枚指纹，补历史时才能对上。
      aiSent.record(key, text, now + i * 1000);
      // 桥接自己发的故障/系统通知**不算她说过的话**（2026-10-31）。
      // 以前「⚠️ 这段对话我记太多了，换个新本子」被记成她的一句发言，下次唤醒
      // 她读到「自己」说过这句，就接着回一句「这条我才看到，明白了，换个新本子」——
      // 自激循环，实测滚出好几条。系统话就该只是系统话。
      // 2026-11-11 补两条：`⚠️ 有一条发给…的回复里有我处理不掉的敏感内容`（出站拦截通知）
      // 一直没被覆盖，以及管家 QQ 兜底用的 `⚠️【管家】…`。两者都是桥发的系统话，
      // 不排除就会被读成「她自己说过」，下次唤醒接着回一句 —— 自激循环的老来源。
      if (/^⚠️\s*(这段对话我记太多了|上下文太长|本条回复因疑似包含敏感信息|消息未被接受|agent 处理出错|有一条发给.*敏感内容|【管家】)/.test(text)) continue;
      // 自己说的话也进日档（2026-11-29），这样时间线里能看到一来一回。
      try { if (cfg.socialV2?.dayArchive?.enabled !== false) noteDayMessage(key, { text, time: now + i * 1000, messageId: mid }, { self: true }); } catch { /* 日档坏了不挡发送 */ }
      st.recentMessages.push({
        sender: '我',
        text,
        plain: text,
        // 平台 id：补历史时 catchUpLostHistory 的 existingIds 会拿它去重。
        // 形状与 normalizeHistoryMessage 一致（String），因为 SnowLuma 给的是
        // 4 字节有符号整数、可能为负，用字符串比较才不会被 Number/String 差异坑到。
        messageId: mid == null ? null : String(mid),
        quoteTargetIsSelf: false,
        // ⚠️ 这里**必须是 false**（2026-10-31 修，老大反馈「明明是她发的，她说是老大发的」）。
        // 这个函数记的是 AI 自己发出去的消息，把 isOwner 标成 true，等于每句自己说的话
        // 都被记成「老大说的」：大厅 digest 里变成「老大：哼什么哼，又不乖了」，
        // 她再转述就成了「老大说我又不乖了」——老大看到的是自己的号在替她认领她的话。
        isOwner: false,
        ownerLabel: '',
        isSelf: true,
        // 系统提醒照常记进上下文（她本人需要看见），但不算她的发言：
        // 语料抽取与打分据此跳过。2026-11-24 码道签到登录态提醒即走这条。
        ...(opts.systemNotice === true ? { systemNotice: true } : {}),
        time: now + i * 1000
      });
    }
    if (st.recentMessages.length > recentLimit) st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
    // 本轮已开口：唤醒账本记一笔（一次发多条也只算「说过话」）。
    if (st.wakeTurn && typeof st.wakeTurn === 'object') {
      st.wakeTurn.sent = (Number(st.wakeTurn.sent) || 0) + list.length;
    }
    st.preSleepWaitSatisfiedAt = 0;
    st.preSleepWaitObservedAt = 0;
    st.preSleepWaitAccumMs = 0;
    saveSocialV2State();
  }

  return recordSentMessagesV2;
}
