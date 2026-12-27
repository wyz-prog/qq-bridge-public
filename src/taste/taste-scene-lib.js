// 相册 / 日记 → 好恶账本 的纯函数层（2026-12-14）。
//
// ── 为什么单独一层 ─────────────────────────────────────────────────────────
// 相册回流（scripts/album-to-taste.mjs）要读 sqlite、写游标、调 createTasteStore，
// 这些 I/O 都不该混进判断逻辑里。本文件零 I/O、不抛错，坏输入一律返回 []，
// 这样 test-taste-scene.mjs 不用造 sqlite 就能把「读行 → 映射 → 去重」测干净。
//
// ── 口径（别改坏）──────────────────────────────────────────────────────────
// 1. 只认她自己写的 feeling 与 tags，系统不猜：没有 feeling 标记就不记，
//    "一般（meh）"是噪声，不写进偏好账。
// 2. 对象只从 tags 里取；tags 给不出合格对象就宁可空着，不拿 description 硬凑。
// 3. why 是她自己写的那句 description（前 40 字），不是模型脑补的理由。
// 4. 相册条目 source='self'（她亲手收的，优先级高于自动抓取），category='image'；
//    日记抓取沿用 taste-lib 的 extractTasteMentions，source='auto'。

import { extractTasteMentions } from './taste-lib.js';

const SENT_BY_FEELING = Object.freeze({ like: 0.7, dislike: -0.7 });
const MAX_TAGS = 2;        // 一张图最多长 2 条口味，避免一张图刷屏
const TAG_MIN = 2;
const TAG_MAX = 12;
const WHY_MAX = 40;

// 不是「口味对象」的泛词：她打的这类标签只描述照片形态，入账只会变成杂货堆。
const GENERIC_TAGS = new Set([
  '照片', '相片', '照片儿', '截图', '图片', '图', '相册', '手机', '自拍',
  '风景', '风景照', '画面', '壁纸', '头像', '随手拍', '日常', '记录', '收藏', '图册'
]);

const FEELING_TAG_RE = /^feeling:(like|meh|dislike)\s*$/i;

/** 把 tags 规整成字符串数组：数组原样用，JSON 字符串尝试解析，烂输入给 []。 */
function safeArrayTags(tags) {
  if (Array.isArray(tags)) return tags;
  if (typeof tags === 'string' && tags.trim()) {
    try {
      const parsed = JSON.parse(tags);
      return Array.isArray(parsed) ? parsed : [];
    } catch { return []; }
  }
  return [];
}

/**
 * 解析 feeling：显式参数优先，没有就从 tags 里找 'feeling:like' 这类串。
 * 返回 'like' | 'dislike' | 'meh' | ''（取不到为空，绝不猜）。
 */
export function resolveFeeling({ tags, feeling } = {}) {
  try {
    const direct = String(feeling ?? '').trim().toLowerCase();
    if (direct === 'like' || direct === 'dislike' || direct === 'meh') return direct;
    for (const raw of safeArrayTags(tags)) {
      const m = FEELING_TAG_RE.exec(String(raw ?? '').trim());
      if (m) return m[1].toLowerCase();
    }
  } catch { /* 烂输入落空 */ }
  return '';
}

/**
 * 从 tags 里挑出合格的「东西」：
 * 去掉 feeling:* 前缀、泛词、单字、超 12 字、重复；最多 2 个，保持原顺序。
 */
export function filterPhotoTags(tags) {
  const out = [];
  const seen = new Set();
  try {
    for (const raw of safeArrayTags(tags)) {
      const t = String(raw ?? '').trim();
      if (!t || FEELING_TAG_RE.test(t)) continue;
      if (GENERIC_TAGS.has(t) || GENERIC_TAGS.has(t.toLowerCase())) continue;
      if (t.length < TAG_MIN || t.length > TAG_MAX) continue;
      if (seen.has(t)) continue;
      seen.add(t);
      out.push(t);
      if (out.length >= MAX_TAGS) break;
    }
  } catch { return []; }
  return out;
}

/** why：她自己写的 description，压平空白（含 NBSP/全角空格）后取前 40 字。 */
function trimWhy(description) {
  try {
    return String(description ?? '')
      .replace(/[\s 　]+/g, ' ')
      .trim()
      .slice(0, WHY_MAX);
  } catch { return ''; }
}

/**
 * 一张相册照片 → 好恶条目数组。
 *
 * feeling=like → +0.7；dislike → -0.7；meh / 无标记 → []（"一般"是噪声，不写偏好）。
 * 条目：{ thing, sentiment, why, category:'image', source:'self', savedAt? }
 */
export function tasteFromPhoto({ tags, description, feeling, savedAt } = {}) {
  try {
    const f = resolveFeeling({ tags, feeling });
    const sentiment = SENT_BY_FEELING[f];
    if (!Number.isFinite(sentiment)) return [];
    const things = filterPhotoTags(tags);
    if (!things.length) return [];
    const why = trimWhy(description);
    return things.map((thing) => ({
      thing, sentiment, why,
      category: 'image',
      source: 'self',
      ...(savedAt ? { savedAt: String(savedAt) } : {})
    }));
  } catch { return []; }
}

/**
 * 一段她自己的话 → 好恶条目。直接复用 taste-lib 的 extractTasteMentions，
 * 方向/对象由它判，这里只做形状映射；空文本返回 []。
 */
export function tasteFromDiary(text) {
  try {
    if (text == null || String(text).trim() === '') return [];
    const mentions = extractTasteMentions(text) || [];
    return mentions.map((m) => ({
      thing: m.thing,
      sentiment: Number(m.sentiment) || 0,
      why: m.why || '',
      category: m.category || 'taste',
      source: 'auto'
    }));
  } catch { return []; }
}

/**
 * 稳态口味：同一个 tag 被 like ≥ minLikes（默认 3）次，说明不是随口一句，
 * 升成一条长期口味，sentiment 取均值，why 写「N 张照片都对味」。
 * 只统计正向；负向不在这里聚合（讨厌的东西单条入账即可，不攒堆）。
 */
export function aggregateTagTaste(records, { minLikes = 3 } = {}) {
  try {
    const list = Array.isArray(records) ? records : [];
    const min = Math.max(1, Number(minLikes) || 3);
    const groups = new Map();
    for (const r of list) {
      const thing = String(r?.thing ?? '').trim();
      const s = Number(r?.sentiment);
      if (!thing || !Number.isFinite(s) || s <= 0) continue;
      const g = groups.get(thing) || { sum: 0, n: 0 };
      g.sum += s;
      g.n += 1;
      groups.set(thing, g);
    }
    const out = [];
    for (const [thing, g] of groups) {
      if (g.n < min) continue;
      out.push({
        thing,
        sentiment: Number((g.sum / g.n).toFixed(3)),
        why: `${g.n} 张照片都对味`,
        category: 'image',
        source: 'self'
      });
    }
    return out;
  } catch { return []; }
}

/**
 * CLI 的纯管道：相册行 → 游标去重 → 映射成待入账条目。
 * 与 sqlite / 文件系统无关，测试直接喂假行即可。
 *
 * @param {Array<{id:string,savedAt:string,description:string,tags}>} rows 按 savedAt 升序
 * @param {{savedAt:string,id:string}|null} cursor 上次处理到的位置
 * @param {{since?:string}} opts since=YYYY-MM-DD 只收该日（含）之后
 * @returns {{records:Array, nextCursor:{savedAt,id}|null, scanned:number, noFeelingCount:number}}
 */
export function planAlbumRecords(rows, cursor, { since = '' } = {}) {
  try {
    const list = Array.isArray(rows) ? rows : [];
    const cur = cursor && typeof cursor === 'object' ? cursor : null;
    const sinceStr = String(since || '').trim().slice(0, 10);
    const records = [];
    let scanned = 0;
    let noFeeling = 0;
    let last = null;
    for (const row of list) {
      const savedAt = String(row?.savedAt ?? '');
      const id = String(row?.id ?? '');
      if (!savedAt || !id) continue;
      // 游标：已处理过的（同时间且 id 不新）跳过，保证幂等重跑不重复入账
      if (cur && cur.savedAt) {
        const cmp = savedAt.localeCompare(String(cur.savedAt));
        if (cmp < 0 || (cmp === 0 && (!cur.id || id <= String(cur.id)))) continue;
      }
      // --since：只收该日期（含）之后，用于回溯补账
      if (sinceStr && savedAt.slice(0, 10) < sinceStr) continue;
      scanned += 1;
      const entries = tasteFromPhoto({ tags: row.tags, description: row.description, savedAt });
      if (!entries.length) noFeeling += 1;
      for (const e of entries) records.push({ ...e, photoId: id });
      last = { savedAt, id };
    }
    return { records, nextCursor: last, scanned, noFeelingCount: noFeeling };
  } catch {
    return { records: [], nextCursor: null, scanned: 0, noFeelingCount: 0 };
  }
}
