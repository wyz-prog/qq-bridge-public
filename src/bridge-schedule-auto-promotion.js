// 整函数搬出：scheduleAutoPromotion（17 行，原 src/bridge.js L10851~L10867）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createScheduleAutoPromotion(deps) {
  const promotionPolicyCfg = deps.promotionPolicyCfg;
  const refreshAutoPromotion = deps.refreshAutoPromotion;
  const getPromotionRefreshTimer = deps.getPromotionRefreshTimer;
  const setPromotionRefreshTimer = deps.setPromotionRefreshTimer;
  const getPromotionBootTimer = deps.getPromotionBootTimer;
  const setPromotionBootTimer = deps.setPromotionBootTimer;

  function scheduleAutoPromotion() {
    if (getPromotionRefreshTimer()) { clearInterval(getPromotionRefreshTimer()); setPromotionRefreshTimer(null); }
    const pol = promotionPolicyCfg();
    if (!pol.enabled) return;
    // 启动后先给 15s（等配置/额度缓存就绪）再算第一次，之后定期重算。
    // 配置热重载也会走到这里，所以这个延时定时器要能取消，别每改一次配置就多挂一个。
    if (getPromotionBootTimer()) { clearTimeout(getPromotionBootTimer()); setPromotionBootTimer(null); }
    setPromotionBootTimer(setTimeout(() => {
      setPromotionBootTimer(null);
      try { refreshAutoPromotion('启动'); } catch { /* 下个周期 */ }
    }, 15_000));
    getPromotionBootTimer().unref?.();
    setPromotionRefreshTimer(setInterval(() => {
      try { refreshAutoPromotion('定时重算'); } catch { /* 下个周期 */ }
    }, pol.refreshMs));
    getPromotionRefreshTimer().unref?.();
  }

  return scheduleAutoPromotion;
}
