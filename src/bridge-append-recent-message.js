// 整函数搬出：appendRecentMessage（32 行，原 src/bridge.js L15151~L15182）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { isSystemNotice } from './system-notice.js';

export function createAppendRecentMessage(deps) {
  const truncateText = deps.truncateText;
  const updateAffinityForMessage = deps.updateAffinityForMessage;
  const recordRelationshipSignals = deps.recordRelationshipSignals;
  const updateEmotionForMessage = deps.updateEmotionForMessage;
  const social = deps.social;
  const cfg = deps.cfg;

  // 2026-12-27：入站就要标清「谁说的、从哪来的」。
  // 现场：电脑侧通知被收进 recentMessages 之后，和用户发言长得一模一样，
  // 上层（唤醒注入 / 上下文块）无从分辨，于是「她以为是我在跟她说话」。
  // 补两个字段，不拦消息、不丢内容，只把来源显式化，让上层有据可判：
  //   kind      —— 场所：'private' 私聊 / 'group' 群聊（值取自 QQ 事件 post_type）
  //   fromNotice —— 这条是不是机器播报（⚠️ 打头的故障话术），不是人说的话
  // 注意：这里只做标注，丢弃与否仍由各家投影层各按自己的口径决定，
  // 免得在入口拦掉一种本该被记下来的东西。
  function appendRecentMessage(key, sender, textContent, plainText, quoteTargetIsSelf = false, isOwner = false, media = [], messageRef = '', senderQq = '', kind = '') {
    // 好感度记账（2026-10-26）：唯一入站消息入口就在这，顺手记一笔。
    // 异常在 updateAffinityForMessage 内部吞掉，绝不连累消息流。
    // 只吃正文 plainText：textContent 含 `[引用 某人：原文]`，引用里的旧攻击词不算当前发言者的账。
    updateAffinityForMessage(key, sender, String(plainText || textContent || ''), isOwner);
    // 关系侧记账（语义影子 + 多轴账本）抽成共用函数，一代/二代两条分支都调——
    // 见 recordRelationshipSignals：二代分支在 appendRecentMessage 之前就 return 了，
    // 记账挂在一代路径上＝生产上永远不执行（本轮真实踩到）。
    recordRelationshipSignals(key, sender, String(plainText || textContent || ''), isOwner);
    // 情绪记账（2026-10-30）：与好感度同一入口，但记的是「她此刻的状态」。
    // senderQq 必须传：按人记账靠它区分「谁说的」，拿不到就退化成按会话。
    // 同理只吃正文，避免引用块里机器人自己说过的话被当成对方挑衅。
    updateEmotionForMessage(key, sender, String(plainText || textContent || ''), isOwner, quoteTargetIsSelf, media, senderQq);
    if (!social.recentMessages.has(key)) social.recentMessages.set(key, []);
    const arr = social.recentMessages.get(key);
    arr.push({
      sender,
      // qq 存下来是给唤醒注入用的：buildWakePromptV2 只有会话 key，
      // 想知道「这一轮是谁引起的」只能从这里取最后一条。
      qq: senderQq ? String(senderQq) : '',
      text: truncateText(String(textContent), 200),
      plain: truncateText(String(plainText ?? textContent), 200),
      quoteTargetIsSelf: !!quoteTargetIsSelf,
      isOwner: !!isOwner,
      media: Array.isArray(media) ? media : [],
      messageId: messageRef ? String(messageRef) : '',
      hasMedia: Array.isArray(media) && media.length > 0,
      kind: String(kind || ''),
      fromNotice: isSystemNotice(String(plainText ?? textContent ?? '')),
      time: Date.now()
    });
    const cap = Math.max(50, Number(cfg.social?.contextWindow ?? 15) * 2);
    while (arr.length > cap) arr.shift();
  }

  return appendRecentMessage;
}
