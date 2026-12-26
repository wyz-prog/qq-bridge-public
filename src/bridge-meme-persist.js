import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
// 整函数搬出：persistMemeBuffer（96 行，原 src/bridge.js L4710~L4805）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPersistMemeBuffer(deps) {
  const memeExtForMime = deps.memeExtForMime;
  const mimeFromBuffer = deps.mimeFromBuffer;
  const log = deps.log;
  const readJsonSafe = deps.readJsonSafe;
  const MEME_ROOT = deps.MEME_ROOT;
  const ROOT = deps.ROOT;
  const appendActivity = deps.appendActivity;
  const memeCollectCfg = deps.memeCollectCfg;
  const loadMemeIndex = deps.loadMemeIndex;
  const memePublicView = deps.memePublicView;
  const sanitizeMemeSlug = deps.sanitizeMemeSlug;
  const getMemeRootReal = deps.getMemeRootReal;
  const appendMemeToIndex = deps.appendMemeToIndex;
  const touchCollectedManifest = deps.touchCollectedManifest;
  const scheduleMemeIndexRebuild = deps.scheduleMemeIndexRebuild;
  const cfg = deps.cfg;
  const MEME_COLLECT_STATE_FILE = deps.MEME_COLLECT_STATE_FILE;
  const COLLECTED_MEME_PACK = deps.COLLECTED_MEME_PACK;

  async function persistMemeBuffer(key, { buffer, mimeType, category, label, note, source = '', sourceUrl = '', skipDailyQuota = false } = {}) {
    const ccfg = memeCollectCfg();
    const maxBytes = Number(ccfg.maxBytes) || Number(cfg.socialV2?.memes?.maxBytes) || 8388608;
    if (!buffer?.length) throw new Error('图片内容为空，无法收藏');
    if (buffer.length > maxBytes) {
      throw new Error(`这张图 ${(buffer.length / 1048576).toFixed(1)}MB，超过 ${(maxBytes / 1048576).toFixed(0)}MB 上限，收进来也发不出去`);
    }

    // 去重：同一张图（含被转发多次、从多个站点下到同一张）只留一份。
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const idx = loadMemeIndex();
    const existing = (idx.memes || []).find((m) => m && m.sha256 === sha256);
    if (existing) {
      return {
        duplicated: true,
        meme: memePublicView(existing, true),
        message: `这张库里已经有了（${existing.category}/${existing.label}），直接用 qq_send_meme 发就行`
      };
    }

    const dailyMax = Math.max(0, Number(ccfg.maxPerDay ?? 30));
    const day = new Date().toISOString().slice(0, 10);
    let collectState = readJsonSafe(MEME_COLLECT_STATE_FILE, {}) || {};
    if (collectState.day !== day) collectState = { day, count: 0 };
    const usedToday = Number(collectState.count) || 0;
    // 自己造的表情不走「收藏」配额：那是防"见一张收一张"把库搞脏的闸，
    // 而造图有独立的限频（每分钟 3 张 / 每 10 分钟 8 张）与单日上限，
    // 共用一个计数器会导致"今天偷了 30 张图，就再也造不出表情了"这种荒唐结果。
    if (!skipDailyQuota && dailyMax > 0 && usedToday >= dailyMax) {
      throw new Error(`今天已经收了 ${usedToday} 张，到上限 ${dailyMax} 张了，明天再收`);
    }

    const ext = memeExtForMime(mimeType || mimeFromBuffer(buffer));
    const catSlug = sanitizeMemeSlug(category, 24, 'collected').toLowerCase().replace(/\s+/g, '_') || 'collected';
    const stamp = new Date();
    const defaultLabel = `收藏${String(stamp.getMonth() + 1).padStart(2, '0')}${String(stamp.getDate()).padStart(2, '0')}-${sha256.slice(0, 4)}`;
    const cleanLabel = sanitizeMemeSlug(label, 40, defaultLabel);
    const fileName = `${sha256.slice(0, 8)}_${cleanLabel}${ext}`;
    const dir = path.join(MEME_ROOT, COLLECTED_MEME_PACK, 'memes', catSlug);

    // 落盘前二次校验：真实路径必须仍在 MEME_ROOT 内（防符号链接/穿越把文件写到库外面）。
    const rootReal = getMemeRootReal();
    if (!rootReal) throw new Error('表情目录不可用（assets/memes 不存在）');
    try {
      fs.mkdirSync(dir, { recursive: true });
      const dirReal = fs.realpathSync.native(dir);
      if (dirReal !== rootReal && !dirReal.startsWith(rootReal + path.sep)) {
        throw new Error('目标目录不在表情库内，已拒绝写入');
      }
      const abs = path.join(dirReal, fileName);
      fs.writeFileSync(abs, buffer);
      const rel = path.relative(ROOT, abs).split(path.sep).join('/');
      if (rel.startsWith('..')) throw new Error('目标路径不在表情库根目录内，已拒绝写入');
      const cleanNote = String(note ?? '').trim().slice(0, 80);
      const entry = {
        id: `${COLLECTED_MEME_PACK}/${catSlug}/${fileName}`,
        pack: COLLECTED_MEME_PACK,
        category: catSlug,
        label: cleanLabel,
        file: abs,
        rel,
        ext,
        bytes: buffer.length,
        sha256,
        oversized: false,
        collectedAt: stamp.toISOString(),
        collectedFrom: source || null,
        sourceUrl: sourceUrl || null
      };
      const indexed = appendMemeToIndex(entry, cleanNote || null);
      touchCollectedManifest(catSlug, cleanNote || null);
      try {
        if (!skipDailyQuota) {
          collectState.count = usedToday + 1;
          const tmpState = `${MEME_COLLECT_STATE_FILE}.${process.pid}.tmp`;
          fs.writeFileSync(tmpState, JSON.stringify(collectState, null, 2), 'utf8');
          fs.renameSync(tmpState, MEME_COLLECT_STATE_FILE);
        }
      } catch (error) {
        log(`[meme] 写收藏计数失败：${error?.message ?? error}`);
      }
      scheduleMemeIndexRebuild();
      log(`[meme] 收藏表情 ${catSlug}/${cleanLabel}（${(buffer.length / 1024).toFixed(0)}KB，来源 ${source || '?'}）`);
      appendActivity(`${key} [meme] 收藏表情：${catSlug}/${cleanLabel}`);
      return {
        duplicated: false,
        meme: memePublicView(entry, true),
        message: indexed
          ? `收好了：${catSlug}/${cleanLabel}，以后想发就发`
          : `图已经存到 ${catSlug}/${cleanLabel}，但表情索引正在重建，约 30 秒后才能检索到`
      };
    } catch (error) {
      if (String(error?.message || '').includes('已拒绝写入')) throw error;
      throw new Error(`保存表情失败：${error?.message ?? error}`);
    }
  }

  return persistMemeBuffer;
}
