// 本地黑话种子字典（离线）。
//
// 为什么要有：`state/slang.json` 里绝大多数词条只有「词」没有「释义」——
// 释义原本只有两条来源：AI 提取时顺带写、或 autoResearch 联网研究（默认关）。
// 结果是 2000 条里约九成是裸词，既不能注入聊天（buildSlangContext 只取有释义的），
// 也不能被人工「批量确认」带走。把一份公开词表放到本地，就能零 token 地把这部分补上。
//
// 数据来源：chinese-meme-dict（CC BY 4.0），转换说明与署名见 data/slang-seed/ATTRIBUTION.md。
// 边界：只补「空的 meaning」，不确认、不改 status、不覆盖已有释义；查不到就是查不到。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const SLANG_SEED_FILE = path.join(HERE, '..', '..', 'data', 'slang-seed', 'memes.jsonl');
export const SLANG_SEED_SOURCE = 'seed:chinese-meme-dict';
export const SLANG_SEED_URL = 'https://github.com/re-skylar/chinese-meme-dict';
export const SLANG_SEED_NOTICE = 'chinese-meme-dict — 作者：sky（出力）、楠（出token）— CC BY 4.0';

// 2.2MB / 1 万行的词表，进程内只解析一次：启动时回填用一次，之后查询直接读 Map。
let cache = null;

function normKey(term) {
  return String(term ?? '').trim().toLowerCase();
}

/**
 * 加载（并缓存）种子词表。
 * 读失败不抛：种子只是旁路增强，缺了它桥接照常跑，只是没有离线释义可用。
 */
export function loadSlangSeed({ file = SLANG_SEED_FILE, force = false } = {}) {
  if (cache && !force && cache.file === file) return cache;
  const map = new Map();
  let error = null;
  try {
    const text = fs.readFileSync(file, 'utf8');
    for (const line of text.split('\n')) {
      const raw = line.trim();
      if (!raw) continue;
      let item;
      try { item = JSON.parse(raw); } catch { continue; } // 单行坏掉不拖累整表
      const term = String(item?.t ?? '').trim();
      const meaning = String(item?.m ?? '').trim();
      if (!term || !meaning) continue;
      const key = normKey(term);
      if (map.has(key)) continue; // 上游有重复词，先到先得
      map.set(key, {
        term,
        meaning,
        origin: String(item?.o ?? '').trim(),
        tags: Array.isArray(item?.tag) ? item.tag.map((t) => String(t ?? '').trim()).filter(Boolean) : [],
      });
    }
  } catch (err) {
    error = String(err?.message ?? err);
  }
  cache = { file, map, error, loadedAt: Date.now() };
  return cache;
}

export function slangSeedStats() {
  const { file, map, error } = loadSlangSeed();
  return { file, entries: map.size, error };
}

/** 精确查词（忽略大小写与首尾空白）。 */
export function lookupSlangSeed(term) {
  const key = normKey(term);
  if (!key) return null;
  return loadSlangSeed().map.get(key) ?? null;
}

/**
 * 模糊查：先词面再释义，按「完全相同 → 前缀 → 包含」排，最多 limit 条。
 * 只给 `qq_slang_query` 兜底用，q 至少要 1 个字符，避免把整表倒出去。
 */
export function searchSlangSeed(q, { limit = 8 } = {}) {
  const needle = normKey(q);
  if (!needle) return { total: 0, entries: [] };
  const exact = [];
  const prefix = [];
  const partial = [];
  for (const entry of loadSlangSeed().map.values()) {
    const term = normKey(entry.term);
    if (term === needle) exact.push(entry);
    else if (term.startsWith(needle)) prefix.push(entry);
    else if (term.includes(needle) || entry.meaning.toLowerCase().includes(needle)) partial.push(entry);
  }
  const all = [...exact, ...prefix, ...partial];
  const max = Math.max(1, Math.min(30, Number(limit) || 8));
  return { total: all.length, entries: all.slice(0, max) };
}

/**
 * 给黑话库补释义（幂等）。
 *
 * 只动 `meaning` 为空、且种子里有对应词的条目；状态一律保持原样（候选仍是候选）。
 * 返回 filled 让调用方决定是否落盘 —— 0 条就不要多写一次 2000 条的大文件。
 */
export function backfillSlangSeed(entries) {
  const list = Array.isArray(entries) ? entries : [];
  let filled = 0;
  for (const entry of list) {
    if (!entry || !entry.content || entry.meaning) continue;
    const hit = lookupSlangSeed(entry.content);
    if (!hit) continue;
    entry.meaning = hit.meaning;
    if (!Array.isArray(entry.sources)) entry.sources = [];
    if (!entry.sources.includes(SLANG_SEED_URL)) entry.sources.push(SLANG_SEED_URL);
    entry.updatedAt = new Date().toISOString();
    filled += 1;
  }
  return { filled, total: list.length, seedEntries: loadSlangSeed().map.size };
}
