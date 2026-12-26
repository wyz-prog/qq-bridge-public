// 整函数搬出：buildSlangMeaningMap（11 行，原 src/bridge.js L5707~L5717）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBuildSlangMeaningMap(deps) {
  const slangEntries = deps.slangEntries;

  function buildSlangMeaningMap() {
    const map = new Map();
    try {
      for (const e of Array.isArray(slangEntries) ? slangEntries : []) {
        const content = String(e?.content ?? '').trim();
        const meaning = String(e?.meaning ?? '').trim();
        if (content && meaning && !map.has(content)) map.set(content, meaning);
      }
    } catch {}
    return map;
  }

  return buildSlangMeaningMap;
}
