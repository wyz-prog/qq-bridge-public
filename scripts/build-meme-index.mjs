// 表情库索引生成器：扫描 assets/memes/<pack>/memes/<category>/* 生成 state/meme-index.json。
//
// 设计要点：
// - 包结构沿用 AstrBot Meme Pack 规范（manifest.json + memes/<分类>/），所以可以直接装社区包。
// - 文件名本身就是中文语义标签（如「0103_点赞.gif」「0061_带薪拉屎(困难模式).gif」），
//   去掉数字前缀和下划线后即为 label，检索靠 category + label 双通道。
// - SHA-256 用于跨包去重：同一个梗图被多个包收录时只保留一份。
// - 超过 maxBytes 的条目保留在索引里但标记 oversized，发送时明确拒绝并建议换图，
//   而不是让上层拿到「找不到」这种误导性错误。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MEME_ROOT = path.join(ROOT, 'assets', 'memes');
const STATE_DIR = path.join(ROOT, 'state');
const INDEX_FILE = path.join(STATE_DIR, 'meme-index.json');
const IMAGE_EXT = new Set(['.gif', '.png', '.jpg', '.jpeg', '.webp', '.bmp']);

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

// 「0103_点赞.gif」→「点赞」；「0061_带薪拉屎(困难模式).gif」→「带薪拉屎(困难模式)」
//
// 数字后可选的 `*` 必须改成 `+`：QQ 表情库的文件名是「<sha8>_<名字>」，而 sha8 是十六进制，
// 以数字开头的概率约 5/8（如「6914b6fd_翻白眼」）。用 `*` 时正则只吃掉「6914」，
// 名字被削成「b6fd_翻白眼」——这类错误只在 30 秒后的全量重建时才暴露，
// 表现为「刚收藏时名字是对的，过一会儿就乱了」。
function labelFromFilename(name) {
  const base = name.replace(/\.[^.]+$/, '');
  return base.replace(/^\d+[_\-.\s]+/, '').trim() || base;
}

// AI 收藏的图固定命名为「<sha8>_<label>.<ext>」，按固定格式剥前缀，
// 不依赖「数字+分隔符」的启发式，中文/字母开头的名字都不会被误伤。
function labelFromCollected(name) {
  const base = name.replace(/\.[^.]+$/, '');
  const m = /^[0-9a-f]{8}_(.+)$/i.exec(base);
  return m ? (m[1].trim() || base) : base;
}

function listPacks() {
  if (!fs.existsSync(MEME_ROOT)) return [];
  return fs.readdirSync(MEME_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

function build() {
  const packs = [];
  const memes = [];
  const seenHash = new Map();
  let oversized = 0;
  let dup = 0;

  // 读上一次索引，用于继承增量写入才有的附加字段（sourceUrl / collectedFrom / collectedAt）。
  const prev = readJsonSafe(INDEX_FILE) || {};
  const prevByRel = new Map(
    (Array.isArray(prev.memes) ? prev.memes : [])
      .filter((m) => m && m.rel)
      .map((m) => [m.rel, m])
  );

  for (const packId of listPacks()) {
    const packDir = path.join(MEME_ROOT, packId);
    const manifest = readJsonSafe(path.join(packDir, 'manifest.json')) || {};
    const memesRoot = path.join(packDir, 'memes');
    if (!fs.existsSync(memesRoot)) continue;
    const categories = {};
    for (const [k, v] of Object.entries(manifest.categories || {})) {
      categories[k] = typeof v === 'string' ? v : String(v?.description || '');
    }
    let packCount = 0;
    for (const catDir of fs.readdirSync(memesRoot, { withFileTypes: true })) {
      if (!catDir.isDirectory()) continue;
      const category = catDir.name;
      const full = path.join(memesRoot, category);
      for (const f of fs.readdirSync(full, { withFileTypes: true })) {
        if (!f.isFile()) continue;
        const ext = path.extname(f.name).toLowerCase();
        if (!IMAGE_EXT.has(ext)) continue;
        const abs = path.join(full, f.name);
        let stat;
        try { stat = fs.statSync(abs); } catch { continue; }
        if (!stat.size) continue;
        const buf = fs.readFileSync(abs);
        const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
        // 跨包去重：同图只留第一份（按 pack 名的字典序，先装的优先）
        if (seenHash.has(sha256)) { dup++; continue; }
        seenHash.set(sha256, true);
        const isOversized = stat.size > (Number(process.env.MEME_MAX_BYTES) || 8388608);
        if (isOversized) oversized++;
        const rel = path.relative(ROOT, abs).split(path.sep).join('/');
        // 继承上一次索引里的附加字段（采集来源/时间）。这些字段只有桥接增量写入时才有，
        // 全量重建不继承的话每 30 秒就被抹一次。
        const old = prevByRel.get(rel);
        memes.push({
          id: `${packId}/${category}/${f.name}`,
          pack: packId,
          category,
          label: packId === 'collected' ? labelFromCollected(f.name) : labelFromFilename(f.name),
          file: abs,
          rel,
          ext,
          bytes: stat.size,
          sha256,
          oversized: isOversized,
          ...(old?.sourceUrl ? { sourceUrl: old.sourceUrl } : {}),
          ...(old?.collectedFrom ? { collectedFrom: old.collectedFrom } : {}),
          ...(old?.collectedAt ? { collectedAt: old.collectedAt } : {})
        });
        packCount++;
      }
    }
    packs.push({
      id: packId,
      name: String(manifest.name || packId),
      version: String(manifest.version || ''),
      description: String(manifest.description || ''),
      license: String(manifest.license || ''),
      categories,
      count: packCount
    });
  }

  // 分类说明取合并视图（同名分类以先出现的包为准）
  const allCategories = {};
  for (const p of packs) for (const [k, v] of Object.entries(p.categories)) if (!allCategories[k]) allCategories[k] = v;

  const index = {
    generatedAt: new Date().toISOString(),
    total: memes.length,
    oversized,
    deduped: dup,
    packs,
    categories: allCategories,
    counts: memes.reduce((m, x) => { m[x.category] = (m[x.category] || 0) + 1; return m; }, {}),
    memes
  };
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const tmp = `${INDEX_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(index, null, 2), 'utf8');
  fs.renameSync(tmp, INDEX_FILE);
  return index;
}

const idx = build();
console.log(`索引完成：${idx.packs.length} 个包 / ${idx.total} 张表情 / 去重 ${idx.deduped} / 超限 ${idx.oversized}`);
console.log('分类分布：');
for (const [k, v] of Object.entries(idx.counts).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${k.padEnd(14)} ${String(v).padStart(3)} 张  ${String(idx.categories[k] || '').slice(0, 40)}`);
}
console.log('索引文件:', path.relative(ROOT, INDEX_FILE));
