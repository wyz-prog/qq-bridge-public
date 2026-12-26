// 整函数搬出：lastQzonePostAt（21 行，原 src/bridge.js L3416~L3436）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createLastQzonePostAt(deps) {
  const fs = deps.fs;
  const readToolLog = deps.readToolLog;
  const setQzoneLastPostCache = deps.setQzoneLastPostCache;
  const QZONE_FILE = deps.QZONE_FILE;

  const getQzoneLastPostCache = deps.getQzoneLastPostCache;
  function lastQzonePostAt() {
    const now = Date.now();
    if (now - getQzoneLastPostCache().checkedAt < 5 * 60 * 1000) return getQzoneLastPostCache().ts;
    let ts = 0;
    try {
      const saved = JSON.parse(fs.readFileSync(QZONE_FILE, 'utf8'));
      const t = Number(saved?.lastAt);
      if (Number.isFinite(t) && t > 0) ts = t;
    } catch { /* 没落盘就回退到日志 */ }
    if (!ts) {
      try {
        for (const row of readToolLog(600)) {
          if (!String(row?.tool ?? '').includes('qq_post_qzone')) continue;
          const t = Date.parse(String(row?.time ?? ''));
          if (Number.isFinite(t) && t > ts) ts = t;
        }
      } catch { /* 读不到就当没发过 */ }
    }
    setQzoneLastPostCache({ checkedAt: now, ts });
    return ts;
  }

  return lastQzonePostAt;
}
