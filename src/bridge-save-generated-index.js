// 整函数搬出：saveGeneratedIndex（11 行，原 src/bridge.js L4622~L4632）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSaveGeneratedIndex(deps) {
  const fs = deps.fs;
  const log = deps.log;
  const generatedImageStore = deps.generatedImageStore;
  const GENERATED_INDEX_FILE = deps.GENERATED_INDEX_FILE;

  function saveGeneratedIndex() {
    try {
      const obj = {};
      for (const [id, e] of generatedImageStore) {
        obj[id] = { key: e.key, file: e.file, prompt: e.prompt, createdAt: e.createdAt };
      }
      fs.writeFileSync(GENERATED_INDEX_FILE, JSON.stringify(obj));
    } catch (error) {
      log(`[image] 生成图索引写入失败：${error?.message ?? error}`);
    }
  }

  return saveGeneratedIndex;
}
