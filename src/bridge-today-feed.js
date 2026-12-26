// 整函数搬出：todayFeed（9 行，原 src/bridge.js L6275~L6283）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createTodayFeed(deps) {
  const readTodayFeed = deps.readTodayFeed;
  const sumFeedYuan = deps.sumFeedYuan;
  const FOOD_CFG = deps.FOOD_CFG;
  const getFeedCache = deps.getFeedCache;
  const setFeedCache = deps.setFeedCache;
  const getFeedCacheAt = deps.getFeedCacheAt;
  const setFeedCacheAt = deps.setFeedCacheAt;
  const FOOD_LEDGER_FILE = deps.FOOD_LEDGER_FILE;

  function todayFeed() {
    if (!FOOD_CFG.enabled) return { yuan: 0, rawYuan: 0, count: 0, capped: false, entries: [] };
    const now = Date.now();
    if (getFeedCache() && now - getFeedCacheAt() < 30000) return getFeedCache();
    const entries = readTodayFeed({ file: FOOD_LEDGER_FILE, now });
    setFeedCache({ ...sumFeedYuan({ entries, now, capYuan: FOOD_CFG.dailyCapYuan }), entries });
    setFeedCacheAt(now);
    return getFeedCache();
  }

  return todayFeed;
}
