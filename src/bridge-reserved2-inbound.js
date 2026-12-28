// 二代仿真模式（reserved2）的入站消息处理：入站主链路，二代的唯一入口。
//
// 2026-12-15 第 67 刀从 handleIncoming 整段搬出，逻辑零改动：
// 返回 true = 已处理（调用方直接 return），false = 当前不是 reserved2 模式，交下游。
//
// 这块以前是 handleIncoming 里 656 行中的 84 行，三处记账都写在这里，
// 而且每处都附了「为什么必须在这」的注释 —— 那些注释是踩出来的，全部原样保留：
//   ① lastSpeakerQq  供 buildWakePromptV2 按人出情绪行
//   ② 情绪/好感记账  二代在 appendRecentMessage 之前就 return 了，不在这里补，
//                    state/emotion.db 永远是空库，「困了就不唤醒」的闸门等于没装
//   ③ 待续事抽取     一代那条 isSocialEnabled() 只在 reserved 成立，线上跑的是
//                    reserved2 —— 挂一代等于永远抽成空表
//
// 四个出口全是「已处理」，包括「重复消息丢弃」和「AI 已暂停」：消息进来了、
// 桥接做了决定（丢掉 / 只入库不唤醒），这就叫处理完了，不能交给下游再走一遍。

import { recordInbound } from './inbound/inbound-silence.js';

export function createReserved2Inbound({
  isDuplicateInbound,
  log,
  appendSocialV2Message,
  extractForwardIds,
  feedSlangWindow,
  socialV2,
  appendActivity,
  getSocialV2State,
  lastSpeakerQq,
  updateAffinityForMessage,
  updateEmotionForMessage,
  recordRelationshipSignals,
  absorbPendingTopic,
  FOOD_CFG,
  detectRedPacket,
  saveSocialV2State,
  todayFeed,
  recordFeed,
  scheduleWakeV2,
  evaluateWakeTriggerV2,
  getCurrentMode
}) {
  /**
   * @param {{ key: string, kind: string, event: object, textContent: string,
   *           plainContent: string, quoteTargetIsSelf: boolean, isOwner: boolean,
   *           mediaList: any }} args
   * @returns {boolean} 是否已处理
   */
  return function handleReserved2Inbound(args) {
    const currentMode = typeof getCurrentMode === 'function' ? getCurrentMode() : undefined;
    if (currentMode !== 'reserved2') return false;

    const { key, kind, event, textContent, plainContent, quoteTargetIsSelf, isOwner, mediaList } = args;

    // 私聊**也要留名字**（2026-10-31 老大：「不要让他谁都叫老大，只有管理员是老大，别的直接说名字」）。
    // 原来私聊一律写死成「私聊」，提示词里只能看到「私聊：哼哼」，
    // 模型分不清是谁在说话，就自己编称呼——最常见的就是把谁都当成「老大」。
    const sender = event.sender?.card || event.sender?.nickname || String(event.user_id ?? '') || '对方';

    // 同一条消息被上游重投：直接丢弃，不写库、不排唤醒（否则她会把同一句话再回一遍）。
    if (isDuplicateInbound(key, event.message_id ?? event.msg_id ?? null)) {
      log(`[reserved2] 入站重复事件（同一 message_id 已处理过）跳过 ${key}：「${String(plainContent || textContent).slice(0, 30)}」`);
      return true;
    }

    // 入站时间戳（2026-12-25）：给「入站静默看门狗」留下基准。
    // 现场：hook 悄悄哑掉时桥上一条事件都没有，谁都不知道该去补历史；
    // 有了这个时间戳，心跳才能判「静默太久 → 主动捞一次」。
    recordInbound(key);

    appendSocialV2Message(key, sender, textContent, plainContent, quoteTargetIsSelf, isOwner,
      event.message_id ?? event.msg_id ?? null, mediaList, event.user_id ?? null,
      extractForwardIds(event.message ?? []));

    // 二代同样收集群聊黑话学习素材（AI 自主提交之外，桥接仍自动提取高频陌生词）
    if (kind === 'group') feedSlangWindow(key, sender, plainContent);

    if (socialV2.paused) {
      appendActivity(`${key} [reserved2] AI 已暂停，消息仅入库不唤醒：${textContent.slice(0, 80)}`);
      return true;
    }

    const st = getSocialV2State(key);

    // 说话人 QQ 与情绪记账（2026-10-30 修正）。
    // 二代这条链路在下方 appendRecentMessage 之前就 return 了，所以两件事必须在这里补：
    //   ① 存 speakerQq 供 buildWakePromptV2 按人出情绪行；
    //   ② 记一笔情绪账 —— 否则 state/emotion.db 永远是空库，
    //      「困了就不唤醒」的闸门因为查不到情绪而永远放行，等于没装。
    // 注意只在二代分支加：一代走 appendRecentMessage 时已经记过，这里再记就是双份。
    lastSpeakerQq.set(key, String(event.user_id ?? ''));

    // 好感记账（2026-11-23 补齐）：二代分支在下方 appendRecentMessage 之前就 return 了，
    // 而好感账唯一入口恰好在那里面 —— 不在这里补，线上（跑的就是 reserved2）
    // 的好感本永远是空的，「被哄/被骂」永远不落账。
    // 与情绪记账同源同参：只吃当前消息自己的话，引用块里的旧攻击词不算对方头上。
    // 2026-12-27 加 try：这里原来裸调，一旦好感模块自己抛错，就会把下面那笔情绪账（L101）
    // 整段跳过——两条账共用一个执行序列，一笔挂了不该连坐另一笔。
    try { updateAffinityForMessage(key, sender, plainContent || textContent, isOwner); } catch (error) {
      log(`[reserved2] ${key} 好感记账异常（不影响情绪账）：${error?.message ?? error}`);
    }

    // 情绪判定只吃「当前消息自己的话」：textContent 含 `[引用 某人：原文]`，
    // 引用里常是机器人自己说过的攻击词（"你俩对线"），拿它判会把旧话算到对方头上。
    // plainContent 已剥引用；万一 it 空（纯引用消息）退回 textContent，判定器层也会再剥一次。
    updateEmotionForMessage(key, sender, plainContent || textContent, isOwner, quoteTargetIsSelf, mediaList, String(event.user_id ?? ''));

    // 关系侧记账（语义影子 + 多轴五轴）：二代分支同样要记，否则影子/五轴/阶梯在生产上永远是空的
    // （本轮真实踩到：记账挂在一代 appendRecentMessage 上，线上二代早就 return 了）。
    recordRelationshipSignals(key, sender, plainContent || textContent, isOwner,
      (Array.isArray(st?.recentMessages) ? st.recentMessages : null));

    // 「待续的事」抽取（2026-11-20）：**必须放在 v2 分支**。一代那条 `isSocialEnabled()`
    // 只有在 currentMode === 'reserved' 时才成立，而线上跑的是 reserved2 ——
    // 抽一代等于把表永远抽成空的（本项目最经典的"改了没生效"）。
    absorbPendingTopic(key, sender, plainContent || textContent);

    // 红包 = 投喂。语义与限制见 food-bank.js 文件头：机器人领不了 QQ 红包
    // （SnowLuma 只给一句纯文本、SDK 无红包接口），所以这里把「有人发红包」
    // 记成一次投喂，按固定饭量补当日群聊额度，并把她叫醒道谢。
    if (kind === 'group' && FOOD_CFG.enabled) {
      const redPacket = detectRedPacket({ segments: event.message ?? [], text: plainContent });
      if (redPacket) {
        const dedupId = String(event.message_id ?? event.message_seq ?? '');
        const seen = Array.isArray(st.fedRedPacketIds) ? st.fedRedPacketIds : [];
        if (dedupId && seen.includes(dedupId)) {
          log(`[food] 重复红包事件，已记过账，跳过 ${key} ${dedupId}`);
        } else {
          if (dedupId) {
            st.fedRedPacketIds = [...seen, dedupId].slice(-100);
            saveSocialV2State();
          }
          const before = todayFeed();
          recordFeed({ yuan: FOOD_CFG.yuanPerRedPacket, by: sender, source: 'redpacket', note: redPacket.text });
          const after = todayFeed();
          if (after.yuan > before.yuan) {
            log(`[food] ${key} 收到「${sender}」的红包 → 投喂 +¥${(after.yuan - before.yuan).toFixed(2)}（今日累计 ¥${after.yuan.toFixed(2)} / 上限 ¥${FOOD_CFG.dailyCapYuan}）`);
          } else {
            log(`[food] ${key} 收到「${sender}」的红包，但今日投喂已达上限 ¥${FOOD_CFG.dailyCapYuan}，不再加额度`);
          }
          // 「饭来了」是强信号：红包文本里没有关键词，靠 evaluateWakeTriggerV2 唤不醒她，
          // 必须直接排一次唤醒，否则她会错过这口饭。
          scheduleWakeV2(key, 'feed');
        }
      }
    }

    if (!st.bootstrapSent) {
      st.bootstrapSent = true;
      saveSocialV2State();
      scheduleWakeV2(key, 'bootstrap');
    } else {
      const reason = evaluateWakeTriggerV2(key, st, event, kind, textContent, plainContent, quoteTargetIsSelf);
      if (reason) {
        scheduleWakeV2(key, reason);
      }
    }

    appendActivity(`${key} [reserved2] 消息已入未读：${textContent.slice(0, 80)}`);
    return true;
  };
}