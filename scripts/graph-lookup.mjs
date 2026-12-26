#!/usr/bin/env node
// 按"专名"查历史事故（2026-12-13，ADR-0052）
//
// 与 `tech-recall.mjs` 的分工：那条按**症状原话**做语义检索（口语换说法能命中）；
// 这条按**文件 / 命令 / 工具 / 项目**这类专名走图，回答的是"我正要改这个文件，
// 它历史上出过什么事"。改码前该看的是后者，排障问现象时用前者。
//
// 图不是主召回通道（ADR-0048 已否证接注入），但它的覆盖是 234/244（96%）、
// 专名之间是人工标注 + 正文正则捞出来的硬关系，当"人工排查索引"是它该干的活。
//
// 用法：
//   node scripts/graph-lookup.mjs "bridge.js"
//   node scripts/graph-lookup.mjs "memory-upkeep.mjs" --k=6 --hop=1
//   node scripts/graph-lookup.mjs --list=file --limit=20     列出某类实体（file/cmd/tool/project）
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { openGraph, neighbors, entityKey } from '../src/experience/experience-graph.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const DB = path.join(ROOT, 'state', 'graph.db');
const CASES = path.join(ROOT, 'knowledge-base', 'cases');
const args = process.argv.slice(2);
const flags = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => {
  const [k, v] = a.replace(/^--/, '').split('=');
  return [k, v ?? true];
}));
const terms = args.filter((a) => !a.startsWith('--'));

if (!fs.existsSync(DB)) { console.log('[graph-lookup] 没有 state/graph.db（先跑 graph-extract）——SKIP'); process.exit(0); }
const db = openGraph(DB);

if (flags.list) {
  const kind = String(flags.list);
  const limit = Math.max(1, Number(flags.limit) || 20);
  const rows = db.prepare('SELECT name, kind, mentions FROM entity WHERE kind=? ORDER BY mentions DESC LIMIT ?').all(kind, limit);
  console.log(`[graph-lookup] ${kind} 类实体 ${rows.length} 条（按提及次数）`);
  for (const r of rows) console.log(`  ${r.name}  ×${r.mentions}`);
  process.exit(0);
}

if (!terms.length) {
  console.log('用法：node scripts/graph-lookup.mjs "<文件名|命令|工具|项目>" [--k=5] [--hop=1]');
  process.exit(0);
}

const titleCache = new Map();
function titleOf(itemId) {
  if (!itemId.startsWith('case:')) return itemId;
  const id = itemId.slice(5);
  if (titleCache.has(id)) return titleCache.get(id);
  let title = id;
  try {
    const raw = fs.readFileSync(path.join(CASES, `${id}.md`), 'utf8');
    const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    const fm = m ? (yaml.load(m[1]) || {}) : {};
    title = String(fm.title || '').trim() || raw.match(/^#\s+(.+)$/m)?.[1]?.trim() || id;
  } catch { /* 文件不在就退回 id */ }
  titleCache.set(id, title);
  return title;
}

const k = Math.max(1, Number(flags.k) || 5);
const allItems = new Map();
const allEnts = new Map();
for (const term of terms) {
  const key = entityKey(term);
  let hit = db.prepare('SELECT key, name, kind, mentions FROM entity WHERE key=?').get(key);
  if (!hit) {
    // 没精确命中就按名字模糊找——"bridge.js" 在库里是 "src/bridge.js" 这种形态
    const like = `%${String(term).replace(/[%_]/g, '')}%`;
    const candidates = db.prepare('SELECT key, name, kind, mentions FROM entity WHERE name LIKE ? ORDER BY mentions DESC LIMIT 3').all(like);
    if (!candidates.length) { console.log(`  ✗ 「${term}」不在图里（图覆盖 234/244，纯叙述型案例没有专名）`); continue; }
    console.log(`  模糊命中「${term}」→ ${candidates.map((c) => c.name).join(' / ')}`);
    for (const c of candidates) { allEnts.set(c.key, c); collect(c.key, c.name); }
    continue;
  }
  allEnts.set(hit.key, hit);
  collect(hit.key, hit.name);
}

function collect(key, name) {
  const direct = db.prepare(`SELECT item_id, at FROM item_entity WHERE entity_key=? ORDER BY at DESC LIMIT ?`).all(key, k);
  if (direct.length) {
    if (!allItems.has(name)) allItems.set(name, []);
    allItems.get(name).push(...direct.map((r) => ({ item: r.item_id, at: r.at, via: '直接' })));
  }
  const hop = Number(flags.hop) || 1;
  const nb = neighbors(db, [key], { limit: 12 });
  for (const item of nb.items || []) {
    if (!allItems.has(name)) allItems.set(name, []);
    allItems.get(name).push({ item: String(item.key || item.item_id || item), at: Number(item.at) || 0, via: `${hop} 跳` });
  }
}

console.log(`[graph-lookup] 实体 ${allEnts.size} 个 · 命中案例 ${new Set([...allItems.values()].flat().map((x) => x.item)).size} 条`);
for (const [name, rows] of allItems) {
  const uniq = new Map();
  for (const r of rows) if (!uniq.has(r.item)) uniq.set(r.item, r);
  const list = [...uniq.values()].slice(0, k);
  console.log(`\n  ${name}`);
  for (const r of list) {
    // 案例文件名自带日期（20261206-xxx.md）才是事故当天；入库时间只是抽图时间
    const stamp = r.item.match(/^case:(\d{4})(\d{2})(\d{2})-/);
    const d = stamp ? `${stamp[1]}-${stamp[2]}-${stamp[3]}` : (r.at ? new Date(r.at).toISOString().slice(0, 10) : '');
    const rel = r.item.startsWith('case:') ? `knowledge-base/cases/${r.item.slice(5)}.md` : r.item;
    console.log(`    [${r.via}] ${d} ${titleOf(r.item)}`);
    console.log(`           ${rel}`);
  }
}
console.log('\n只给标题与路径，不给正文（正文里可能有群号、人名、内网地址）。');
