// 整函数搬出：touchCollectedManifest（20 行，原 src/bridge.js L4138~L4157）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createTouchCollectedManifest(deps) {
  const path = deps.path;
  const fs = deps.fs;
  const log = deps.log;
  const COLLECTED_MEME_PACK = deps.COLLECTED_MEME_PACK;
  const MEME_ROOT = deps.MEME_ROOT;
  const readJsonSafe = deps.readJsonSafe;

  function touchCollectedManifest(category, desc) {
    const dir = path.join(MEME_ROOT, COLLECTED_MEME_PACK);
    const file = path.join(dir, 'manifest.json');
    const manifest = readJsonSafe(file, null) || {
      id: COLLECTED_MEME_PACK,
      name: '鲸鲸自己收藏的',
      version: '1.0.0',
      description: 'AI 在聊天里看到并主动收藏的表情（qq_save_meme 写入）',
      license: 'unknown',
      categories: {}
    };
    manifest.categories = manifest.categories && typeof manifest.categories === 'object' ? manifest.categories : {};
    if (desc && !manifest.categories[category]) manifest.categories[category] = String(desc).slice(0, 80);
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    } catch (error) {
      log(`[meme] 写 collected manifest 失败：${error?.message ?? error}`);
    }
  }

  return touchCollectedManifest;
}
