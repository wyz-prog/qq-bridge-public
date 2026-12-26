// 整函数搬出：startLifeConsolidation（20 行，原 src/bridge.js L7883~L7902）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createStartLifeConsolidation(deps) {
  const diaryTodaySH = deps.diaryTodaySH;
  const rebuildLife = deps.rebuildLife;
  const resolveLifeConfig = deps.resolveLifeConfig;
  const log = deps.log;
  const cfg = deps.cfg;
  const STATE_DIR = deps.STATE_DIR;

  function startLifeConsolidation() {
    let lastSlot = '';
    const tick = () => {
      if (cfg.socialV2?.lifeConsolidation?.enabled === false) return;
      const want = String(cfg.socialV2?.lifeConsolidation?.at || '23:50').trim();
      const now = new Date();
      const hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const slot = `${diaryTodaySH()}@${want}`;
      if (hm !== want || lastSlot === slot) return;
      lastSlot = slot;
      try {
        const r = rebuildLife(STATE_DIR, { lcfg: resolveLifeConfig(cfg) });
        log(`[life] 夜间整固完成：${Number(r?.episodes) || 0} 条经历 / ${Number(r?.chapters) || 0} 个章节（${Number(r?.files) || 0} 篇日记原件重建）`);
      } catch (error) {
        log(`[life] 夜间整固失败：${error?.message ?? error}`);
      }
    };
    setInterval(tick, 60_000).unref?.();
    log(`[life] 夜间整固已挂上：每天 ${String(cfg.socialV2?.lifeConsolidation?.at || '23:50')}`);
  }

  return startLifeConsolidation;
}
