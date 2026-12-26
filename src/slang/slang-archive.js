/**
 * 黑话冷档：把「被 2000 条上限挤出去」的词条做成可检索的本地文件层。
 *
 * 背景（2026-11-08）：slang.json 是热库，slang-capped-archive.jsonl 是 append-only 留痕，
 * 但留痕此前**只写不读**，日志里那句「可随时捞回」从来没有实现。结果就是热库一满，
 * 冷词失联 → 学习器下次又把它当新词学一遍 → 反复烧 token。
 *
 * 这里解决的是「查得回来」，不是「把上限取消」：
 *   · 热库仍然只留 2000 条（每轮注入只挑 confirmed 的前 8 条，留太多没意义）；
 *   · 冷档按内容稳定哈希切成 32 个本地 JSON 分片 + index.json（词→分片号）+ 人可读 INDEX.md；
 *   · 精确查词走索引只读 1 个分片，模糊查词才扫全部分片；
 *   · 不做自动回灌 —— 回灌会立刻把热库再撑满，形成乒乓。
 *
 * 纯函数与文件 IO 分开，离线用例可以直接 import 测同一份实现。
 */
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_SHARD_COUNT = 32;
export const SHARD_FILE_RE = /^shard-\d{2}\.json$/;

/** 稳定哈希：同一词条永远落同一分片，重建索引也不会漂移。 */
export function shardIndexOf(content, shards = DEFAULT_SHARD_COUNT) {
  let h = 2166136261;
  for (const ch of String(content ?? '')) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % Math.max(1, Number(shards) || DEFAULT_SHARD_COUNT);
}

/** 单行容错：归档是 append-only 流水账，允许有半截行/坏行，绝不能因一行毁掉整份冷档。 */
export function parseArchiveLine(line) {
  if (!line || !String(line).trim()) return null;
  try {
    const rec = JSON.parse(line);
    if (!rec || typeof rec !== 'object' || !rec.entry || typeof rec.entry !== 'object') return null;
    const content = String(rec.entry.content ?? '').trim();
    if (!content) return null;
    return { archivedAt: rec.archivedAt || '', reason: rec.reason || '', entry: rec.entry };
  } catch {
    return null;
  }
}

export function readArchiveRecords(file, { maxRecords = 200000 } = {}) {
  if (!file || !fs.existsSync(file)) return [];
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const rec = parseArchiveLine(line);
    if (rec) out.push(rec);
    if (out.length >= maxRecords) break;
  }
  return out;
}

function rankOf(e) {
  const status = String(e?.status ?? '');
  const rank = status === 'confirmed' ? 2 : (status === 'candidate' ? 1 : 0);
  return rank * 1e12 + (Number(e?.count) || 0) * 1e6 + (Date.parse(e?.updatedAt || '') || 0) / 1000;
}

/** 同一词条可能被反复挤出多次，保留信息最全的那一条。 */
export function dedupeArchiveRecords(records) {
  const by = new Map();
  for (const rec of Array.isArray(records) ? records : []) {
    const e = rec?.entry;
    if (!e) continue;
    const content = String(e.content ?? '').trim();
    if (!content) continue;
    const cur = { ...e, content, _archivedAt: rec.archivedAt || '', _reason: rec.reason || '' };
    const prev = by.get(content);
    if (!prev || rankOf(cur) > rankOf(prev)) by.set(content, cur);
  }
  return [...by.values()];
}

/** 原子写：先写临时文件再 rename，避免半截 JSON 让整个分片不可读。 */
function atomicWrite(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  for (let i = 0; i < 4; i += 1) {
    try { fs.renameSync(tmp, file); return true; } catch (error) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error?.code)) throw error;
      // Windows 上文件被短暂占用，退让后重试；最终仍失败时不要丢数据。
    }
  }
  fs.writeFileSync(file, text, 'utf8');
  try { fs.unlinkSync(tmp); } catch {}
  return false;
}

function bigrams(s) {
  const t = String(s ?? '').toLowerCase().replace(/\s+/g, '');
  const out = new Set();
  for (let i = 0; i < t.length - 1; i += 1) out.add(t.slice(i, i + 2));
  if (t.length === 1) out.add(t);
  return out;
}

function similarity(a, b) {
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter += 1;
  return inter / (A.size + B.size - inter);
}

export function scoreArchiveEntry(entry, q) {
  const query = String(q ?? '').trim().toLowerCase();
  if (!query) return 0;
  const content = String(entry?.content ?? '');
  if (content.toLowerCase() === query) return 1000;
  if (content.toLowerCase().includes(query)) return 800 - Math.min(200, content.length);
  const rest = [entry?.meaning, entry?.usage, entry?.example, entry?.risk]
    .filter(Boolean).join(' ').toLowerCase();
  if (rest.includes(query)) return 400;
  return Math.round(similarity(content, query) * 100);
}

/**
 * 把冷档重建成本地分片文件。幂等：同样的输入产出同样的文件集合。
 * 只写精确命名的分片，不删目录里任何别的东西（宁可留旧片，不可误删用户文件）。
 */
export function buildArchiveShards(records, dir, { shards = DEFAULT_SHARD_COUNT, source = '' } = {}) {
  const n = Math.max(1, Math.min(256, Number(shards) || DEFAULT_SHARD_COUNT));
  const entries = dedupeArchiveRecords(records);
  fs.mkdirSync(dir, { recursive: true });
  const buckets = Array.from({ length: n }, () => []);
  const map = {};
  for (const e of entries) {
    const i = shardIndexOf(e.content, n);
    buckets[i].push(e);
    map[e.content] = i;
  }
  const pad = String(Math.max(2, String(n - 1).length));
  for (let i = 0; i < n; i += 1) {
    const name = `shard-${String(i).padStart(Number(pad), '0')}.json`;
    atomicWrite(path.join(dir, name), JSON.stringify(buckets[i], null, 2));
  }
  const meta = {
    version: 1,
    builtAt: new Date().toISOString(),
    source: String(source || ''),
    shardCount: n,
    uniqueEntries: entries.length,
    rawRecords: Array.isArray(records) ? records.length : 0,
    map,
  };
  atomicWrite(path.join(dir, 'index.json'), JSON.stringify(meta, null, 2));
  const confirmed = entries.filter((e) => e.status === 'confirmed').length;
  const withMeaning = entries.filter((e) => e.meaning).length;
  const lines = [
    '# 黑话冷档（本地文件层）',
    '',
    `> 由 \`slang-capped-archive.jsonl\` 生成 · ${meta.builtAt}`,
    `> 热库 \`slang.json\` 只留 2000 条；这里是**被挤出去、但查得回来**的那一批。`,
    '',
    `原始记录 ${meta.rawRecords} 条 → 去重后 **${entries.length} 条**（已确认 ${confirmed}、有释义 ${withMeaning}），分成 ${n} 个分片。`,
    '',
    '## 怎么查',
    '- 精确查一个词：`node scripts/slang-archive-query.mjs "活人感"`（只读 index 指向的那一个分片）',
    '- 模糊查：`node scripts/slang-archive-query.mjs "投流" --limit 8`',
    '- 运行时：`qq_slang_query` 在热库没命中时会附带 `archived` 字段返回冷档结果',
    '- 重建：`node scripts/slang-archive-build.mjs`（挤出新词后桥接会自动跑一次）',
    '',
    '> 冷档**只读**，不自动回灌热库：回灌会立刻把 2000 条再撑满，形成乒乓。',
    '',
    '## 分片一览',
    '',
    '| 分片 | 条数 | 词例 |',
    '|---|---:|---|',
  ];
  for (let i = 0; i < n; i += 1) {
    const name = `shard-${String(i).padStart(Number(pad), '0')}.json`;
    const sample = buckets[i].slice(0, 6).map((e) => e.content).join('、') || '（空）';
    lines.push(`| ${name} | ${buckets[i].length} | ${sample.replace(/\|/g, '\\|')} |`);
  }
  atomicWrite(path.join(dir, 'INDEX.md'), lines.join('\n') + '\n');
  return { ok: true, dir, shards: n, rawRecords: meta.rawRecords, uniqueEntries: entries.length, byShard: buckets.map((b) => b.length) };
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/**
 * 查冷档。精确命中走索引只读 1 片；否则扫全部分片按相关度排序。
 * 任何坏文件都降级为「这条查不到」，绝不抛异常打断主流程。
 */
export function queryArchiveShards(dir, q, { limit = 10, fuzzy = true } = {}) {
  const query = String(q ?? '').trim();
  const n = Math.max(1, Math.min(100, Number(limit) || 10));
  if (!dir || !query) return { ok: false, reason: 'empty-query', total: 0, entries: [] };
  const meta = readJson(path.join(dir, 'index.json'));
  if (!meta || !meta.map || !Number.isFinite(Number(meta.shardCount))) {
    return { ok: false, reason: 'no-index', total: 0, entries: [] };
  }
  const pad = String(Math.max(2, String(meta.shardCount - 1).length));
  const shardFile = (i) => path.join(dir, `shard-${String(i).padStart(Number(pad), '0')}.json`);
  const exactShard = meta.map[query];
  const found = [];
  if (Number.isFinite(exactShard)) {
    const list = readJson(shardFile(exactShard));
    if (Array.isArray(list)) for (const e of list) if (String(e?.content ?? '') === query) found.push(e);
  }
  if (fuzzy && found.length < n) {
    for (let i = 0; i < meta.shardCount; i += 1) {
      if (i === exactShard) continue;
      const list = readJson(shardFile(i));
      if (!Array.isArray(list)) continue;
      for (const e of list) {
        const s = scoreArchiveEntry(e, query);
        if (s > 0) found.push(e);
      }
    }
  }
  const scored = found
    .map((e) => ({ e, s: scoreArchiveEntry(e, query) }))
    .sort((a, b) => b.s - a.s || String(a.e.content).length - String(b.e.content).length);
  const seen = new Set();
  const entries = [];
  for (const { e } of scored) {
    const c = String(e?.content ?? '');
    if (!c || seen.has(c)) continue;
    seen.add(c);
    entries.push(e);
    if (entries.length >= n) break;
  }
  return { ok: true, exact: entries.some((e) => String(e.content ?? '') === query), total: entries.length, entries };
}

/** 桥接挤出新词后调用：重建分片，失败只返回错误，绝不影响主库保存。 */
export function refreshArchiveShards(archiveFile, dir, opts = {}) {
  try {
    const records = readArchiveRecords(archiveFile);
    return buildArchiveShards(records, dir, { ...opts, source: archiveFile });
  } catch (error) {
    return { ok: false, error: error?.message ?? String(error) };
  }
}
