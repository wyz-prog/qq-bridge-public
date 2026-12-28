// 整函数搬出：recordRelationshipSignals（40 行，原 src/bridge.js L16332~L16371）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createRecordRelationshipSignals(deps) {
  const classifyMessage = deps.classifyMessage;
  const log = deps.log;
  const social = deps.social;
  const affinityShadow = deps.affinityShadow;
  const axesStore = deps.axesStore;
  const axisSelfEval = deps.axisSelfEval;

  function recordRelationshipSignals(key, sender, body, isOwner = false, prevMessages = null) {
    const text = String(body || '');
    // 上下文（最近两条）：影子判定与轴自评都要它；提前算好，两处共用。
    let prevForShadow = [];
    try {
      const pool = Array.isArray(prevMessages) ? prevMessages : (social.recentMessages.get(key) || []);
      prevForShadow = pool.slice(-2)
        .map((m) => ({ text: String(m?.text || m?.plain || '') })).filter((m) => m.text);
    } catch { /* 上下文读不到就当没有 */ }
    // ① 语义判定·影子模式：只记录不改账。不 await、不阻塞消息流。
    try {
      affinityShadow.judgeMessage(key, sender, text, { prev: prevForShadow, isOwner: !!isOwner })
        .catch(() => {});
    } catch { /* 影子判定永远不连累消息流 */ }
    // ② 多轴账本：每条入站消息过一遍五轴信号（夸骂/守信/失约/有趣/主动关心/私聊/深夜）。
    const verdict = (() => { try { return classifyMessage(text); } catch { return null; } })();
    const isPrivate = venueOf(key).isPrivate;
    const hour = new Date().getHours();
    try {
      axesStore.recordMessage(key, sender, text, {
        wordVerdict: verdict,
        isPrivate,
        isOwner: !!isOwner,
        hour
      });
    } catch (error) {
      log('[多轴] 入站记账失败（已吞，不连累消息流）：' + String(error?.message ?? error));
    }
    // ③ 五轴模型自评影子（2026-11-26）：词表管硬信号、模型管软轴。
    //    只记录不改账；evidence 必须真在原文里才作数（模型自评的刹车）。
    try {
      axisSelfEval.judgeMessage(key, sender, text, {
        prev: prevForShadow,
        isOwner: !!isOwner,
        wordVerdict: verdict,
        isPrivate,
        hour
      }).catch(() => {});
    } catch { /* 轴自评永远不连累消息流 */ }
  }

  return recordRelationshipSignals;
}
