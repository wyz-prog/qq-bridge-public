// 整函数搬出：ensureGeneratedIndexLoaded（12 行，原 src/bridge.js L4622~L4633）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createEnsureGeneratedIndexLoaded(deps) {
  const fs = deps.fs;
  const getGeneratedIndexLoaded = deps.getGeneratedIndexLoaded;
  const setGeneratedIndexLoaded = deps.setGeneratedIndexLoaded;
  const GENERATED_INDEX_FILE = deps.GENERATED_INDEX_FILE;
  const generatedImageStore = deps.generatedImageStore;

  function ensureGeneratedIndexLoaded() {
    if (getGeneratedIndexLoaded()) return;
    setGeneratedIndexLoaded(true);
    try {
      const parsed = JSON.parse(fs.readFileSync(GENERATED_INDEX_FILE, 'utf8'));
      for (const [id, e] of Object.entries(parsed ?? {})) {
        if (!id || !e?.file || generatedImageStore.has(id)) continue;
        if (!fs.existsSync(e.file)) continue; // 文件已被清理：条目作废
        generatedImageStore.set(id, { key: e.key, file: e.file, prompt: e.prompt, createdAt: Number(e.createdAt) || 0 });
      }
    } catch { /* 首次没有索引文件，正常 */ }
  }

  return ensureGeneratedIndexLoaded;
}
