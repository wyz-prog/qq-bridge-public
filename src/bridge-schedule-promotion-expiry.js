// 整函数搬出：schedulePromotionExpiry（25 行，原 src/bridge.js L11133~L11157）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSchedulePromotionExpiry(deps) {
  const sessionModelCache = deps.sessionModelCache;
  const modelAppliedSessions = deps.modelAppliedSessions;
  const log = deps.log;
  const effectivePromotion = deps.effectivePromotion;
  const refreshAutoPromotion = deps.refreshAutoPromotion;
  const setPromotionTimer = deps.setPromotionTimer;
  const bumpModelSelectionEpoch = deps.bumpModelSelectionEpoch;

  const getPromotionTimer = deps.getPromotionTimer;
  function schedulePromotionExpiry() {
    if (getPromotionTimer()) { clearTimeout(getPromotionTimer()); setPromotionTimer(null); }
    const ends = ['private', 'group']
      .map((k) => Number(effectivePromotion(k)?.until || 0))
      .filter((t) => t > Date.now());
    if (!ends.length) return;
    const at = Math.min(...ends);
    setPromotionTimer(setTimeout(() => {
      try {
        let cleared = 0;
        for (const sid of sessionModelCache.keys()) {
          if (modelAppliedSessions.delete(sid)) cleared += 1;
        }
        bumpModelSelectionEpoch();
        log(`[modelChain] 🎫 促销窗口到期，${cleared} 个会话的模型应用记录已作废，下一条消息按新链重选`);
      } catch (e) {
        log('⚠️ 促销到期清理失败：' + (e?.message ?? e));
      }
      // 人工窗口到期后，自动计划可能立刻又算出「还有临期积分」——重算一次，
      // 别让「人工 demote」变成必须人工再 promote 的坑。
      try { refreshAutoPromotion('窗口到期重算'); } catch { /* 重算失败等下个周期 */ }
      schedulePromotionExpiry();
    }, Math.max(1000, at - Date.now() + 1000)));
    getPromotionTimer()?.unref?.();
  }

  return schedulePromotionExpiry;
}
