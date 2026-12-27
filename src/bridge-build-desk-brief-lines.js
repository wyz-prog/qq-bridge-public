// 整函数搬出：buildDeskBriefLines（30 行，原 src/bridge.js L3729~L3758）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBuildDeskBriefLines(deps) {
  const buildDeskBriefBlock = deps.buildDeskBriefBlock;
  const readDeskSnapshot = deps.readDeskSnapshot;
  const readHeavyLane = deps.readHeavyLane;
  const readUsageSummary = deps.readUsageSummary;
  const log = deps.log;
  const readHandyOffer = deps.readHandyOffer;
  const buildHandyOfferBlock = deps.buildHandyOfferBlock;
  const markHandyOfferTold = deps.markHandyOfferTold;
  const fs = deps.fs;
  const path = deps.path;
  const setDeskBriefCache = deps.setDeskBriefCache;
  const STATE_DIR = deps.STATE_DIR;

  const getDeskBriefCache = deps.getDeskBriefCache;
  function buildDeskBriefLines() {
    const now = Date.now();
    if (now - getDeskBriefCache().at < 30_000) return getDeskBriefCache();
    let line = '';
    let offerLine = '';
    try {
      line = buildDeskBriefBlock({
        snapshot: readDeskSnapshot(STATE_DIR, { now }),
        lane: readHeavyLane(STATE_DIR, { now }),
        summary: readUsageSummary(STATE_DIR),
        now
      });
    } catch (err) {
      log('[桌面简报] 生成失败（不影响对话）：' + String(err?.message ?? err));
    }
    try {
      const offer = readHandyOffer(STATE_DIR);
      offerLine = buildHandyOfferBlock({ offer, now });
      // 注入过就记账：同一条只提一次——提第二次就不是"她留意到了"，是唠叨。
      if (offerLine) markHandyOfferTold(STATE_DIR, offer, { now });
    } catch { /* 报价读不出来不影响对话 */ }
    setDeskBriefCache({ at: now, line, offerLine });
    // 2026-12-14：留一份"最后一次真正拼进提示词的样子"，否则没法证明这段真进了请求体
    // （只看日志无法区分"生成了"和"发出去了"）。失败也不影响对话。
    try {
      fs.writeFileSync(path.join(STATE_DIR, 'desk-brief-last.json'),
        JSON.stringify({ at: now, line, offerLine }, null, 2), 'utf8');
    } catch { /* 诊断文件写不出来不影响对话 */ }
    return getDeskBriefCache();
  }

  return buildDeskBriefLines;
}
