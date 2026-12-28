// 整函数搬出：intimacyDetailOfV2（41 行，原 src/bridge.js L18849~L18889）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createIntimacyDetailOfV2(deps) {
  const resolveCurveConfig = deps.resolveCurveConfig;
  const saturatingTalk = deps.saturatingTalk;
  const resolveAffinityConfig = deps.resolveAffinityConfig;
  const affinityToIntimacy = deps.affinityToIntimacy;
  const applyHighTierGate = deps.applyHighTierGate;
  const relationshipFor = deps.relationshipFor;
  const isOwnerPrivateKey = deps.isOwnerPrivateKey; // gitleaks:allow（函数名/键名，不是密钥）
  const cfg = deps.cfg;
  const affinityStore = deps.affinityStore;

  function intimacyDetailOfV2(key, st) {
    const now = Date.now();
    const list = Array.isArray(st?.recentMessages) ? st.recentMessages : [];
    const week = 7 * 24 * 3600_000;
    const peerWeek = list.filter((m) => m && !m.isSelf && now - Number(m.time || 0) < week).length;
    const selfWeek = list.filter((m) => m && m.isSelf && now - Number(m.time || 0) < week).length;
    const sender = [...list].reverse().find((m) => m && !m.isSelf && m.sender)?.sender || '';
    const lastPeerAt = [...list].reverse().find((m) => m && !m.isSelf && m.time)?.time || 0;
    // 2026-11-19 老大拍板「越往后越难生」：聊天量改饱和曲线（边际递减），
    // 好感改正负双向（正面才加、负面真扣），高档加好感达标 gate。纯函数都在 intimacy-curve-lib。
    const curveCfg = resolveCurveConfig(cfg);
    const parts = { peerTalk: saturatingTalk(peerWeek, curveCfg), selfTalk: saturatingTalk(selfWeek, curveCfg), affinity: 0, impression: 0, owner: 0, cold: 0 };
    // 好感账本原始值（含 null=没打过账），gate 要靠它区分「没记账」与「记账且分低」。
    let rawAffinity = null;
    try {
      if (sender && venueOf(key).isPrivate) {
        rawAffinity = affinityStore.displayOf(key, String(sender), resolveAffinityConfig(cfg));
        // 好感→亲密度：s>base 正面饱和加分、s<wary 负面线性扣分、中性带给 0、null 兼容给 0。
        const acfg = resolveAffinityConfig(cfg);
        // 统筹（2026-11-26）：曲线吃的是合成态度分；rawAffinity 仍保留原值给 gate 用
        // （gate 靠「null=没记账」区分从没打过交道的人，不能被多轴顶掉）。
        const relScore = relationshipFor(key, String(sender)).score;
        parts.affinity = affinityToIntimacy(relScore ?? rawAffinity, acfg, curveCfg);
      }
    } catch {}
    try {
      if (sender && st?.memberImpressions?.[String(sender)]) parts.impression = 15;
    } catch {}
    const owner = isOwnerPrivateKey(key);
    if (owner) parts.owner = 50;
    // 冷淡衰减：对方一周没露面（且不是你自己）→ 关系自然淡一点
    if (venueOf(key).isPrivate && !owner && peerWeek === 0 && lastPeerAt && now - lastPeerAt > 72 * 3600_000) parts.cold = -10;
    // 2026-11-17 老大定：上限按人分档——老大私聊可到 100，其余会话一律封顶 80。
    const cap = owner ? 100 : 80;
    let score = Math.round(Math.max(0, Math.min(cap,
      parts.peerTalk + parts.selfTalk + parts.affinity + parts.impression + parts.owner + parts.cold)));
    // 高档 gate：有账本且好感未达标（<base）→ 压到 gateFloor（进不了亲近/交心档）。
    // 没账本（null）兼容放行、老大家人豁免——只压「骂她却聊很多」的人。
    score = applyHighTierGate(score, rawAffinity, { owner }, curveCfg);
    return { score, parts, peerWeek, selfWeek, sender };
  }

  return intimacyDetailOfV2;
}
