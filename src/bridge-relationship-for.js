// 整函数搬出：relationshipFor（18 行，原 src/bridge.js L3500~L3517）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRelationshipFor(deps) {
  const resolveAffinityConfig = deps.resolveAffinityConfig;
  const composeAttitudeScore = deps.composeAttitudeScore;
  const log = deps.log;
  const cfg = deps.cfg;
  const affinityStore = deps.affinityStore;
  const axesStore = deps.axesStore;

  function relationshipFor(key, sender) {
    try {
      const acfgR = resolveAffinityConfig(cfg);
      const who = String(sender || '');
      if (!who) return { score: null, source: 'none', axesScore: null, axesRead: null };
      const grudge = acfgR.enabled ? affinityStore.displayOf(key, who, acfgR) : null;
      const axRead = axesStore.read(key, who);
      const composed = composeAttitudeScore({
        grudgeScore: grudge,
        axes: axRead?.axes || null,
        thresholds: { hostile: acfgR.hostile, wary: acfgR.wary, base: acfgR.base, warmOffset: 18 }
      });
      return { ...composed, axesRead: axRead, grudgeScore: grudge };
    } catch (error) {
      log('[统筹] 态度分读取异常，退回纯记仇分：' + String(error?.message ?? error));
      return { score: null, source: 'none', axesScore: null, axesRead: null };
    }
  }

  return relationshipFor;
}
