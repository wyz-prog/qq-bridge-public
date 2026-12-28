// 整函数搬出：buildRoastNudgeLine（34 行，原 src/bridge.js L3419~L3452）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createBuildRoastNudgeLine(deps) {
  const pickRoastProbe = deps.pickRoastProbe;
  const resolveAffinityConfig = deps.resolveAffinityConfig;
  const buildRoastNudge = deps.buildRoastNudge;
  const tierFloorForAffinity = deps.tierFloorForAffinity;
  const log = deps.log;
  const cfg = deps.cfg;
  const ROAST_TARGET_WORDS = deps.ROAST_TARGET_WORDS;
  const ROAST_TARGET_RE = deps.ROAST_TARGET_RE;
  const affinityStore = deps.affinityStore;

  function buildRoastNudgeLine(key, st) {
    if (cfg.socialV2?.roast?.enabled === false) return '';
    const isGroup = venueOf(key).isGroup;
    const probe = pickRoastProbe(st.recentMessages, {
      lookback: Math.max(1, Math.min(30, Number(cfg.socialV2?.roast?.lookback) || 8))
    });
    if (!probe) return '';
    if (isGroup) {
      // 只看原文，不拼 hitWords：攻击词本身不是指向词，拼进去等于自己给自己放行。
      const raw = String(probe.message.text || probe.message.plain || '').toLowerCase();
      const targeted = ROAST_TARGET_WORDS.some((w) => raw.includes(w)) || ROAST_TARGET_RE.test(raw);
      // 脏话类不受指向词门槛限制：对着满屏的人直接输出傻逼/nmsl，不用带"你"
      // 也基本是冲着在场的人来的，而她只要在场就是候选人。宁可她多警惕一次
      // （nudge 里写了"骂的不是你就走开"），也别让真骂到她头上的脏话漏过去。
      if (!targeted && !probe.types.includes('dirty')) return '';
    }
    // 2026-11-17 老大入账 + 逐步升降：读平滑当前值（display），不是目标值。
    const affinityCfg = resolveAffinityConfig(cfg);
    const affScore = affinityCfg.enabled
      ? affinityStore.displayOf(key, String(probe.message.sender || ''), affinityCfg)
      : null;
    const nudge = buildRoastNudge({
      types: probe.types,
      isGroup,
      isOwner: !!probe.message.isOwner,
      // 怼人模式升档依据：回看窗口里他骂了几条。没传字段时 buildRoastNudge 默认 1（档0）。
      attackCount: probe.attackCount ?? 1,
      tierFloor: tierFloorForAffinity(affScore, affinityCfg)
    });
    // 打日志是为了能验证"到底有没有识别到"：不记的话，表现不对时只能猜是没召回、
    // 被群聊指向词门槛挡了、还是模型没照做——三种原因对应的修法完全不同。
    log(`[还嘴] ${key} 识别到 ${probe.types.join('/')}（词：${probe.hitWords.join('、')}，连击 ${probe.attackCount ?? '?'}${affScore != null ? `，好感 ${Math.round(affScore)}` : ''}），注入 ${nudge.length} 字`);
    return nudge;
  }

  return buildRoastNudgeLine;
}
