// 整函数搬出：pruneGeneratedImages（11 行，原 src/bridge.js L4637~L4647）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPruneGeneratedImages(deps) {
  const fs = deps.fs;
  const saveGeneratedIndex = deps.saveGeneratedIndex;
  const generatedImageStore = deps.generatedImageStore;
  const GENERATED_IMAGE_KEEP = deps.GENERATED_IMAGE_KEEP;

  function pruneGeneratedImages() {
    let pruned = false;
    while (generatedImageStore.size > GENERATED_IMAGE_KEEP) {
      const oldest = generatedImageStore.keys().next().value;
      const old = generatedImageStore.get(oldest);
      generatedImageStore.delete(oldest);
      try { fs.unlinkSync(old.file); } catch { /* 文件已不在则忽略 */ }
      pruned = true;
    }
    if (pruned) saveGeneratedIndex();
  }

  return pruneGeneratedImages;
}
