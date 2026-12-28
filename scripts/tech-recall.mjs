#!/usr/bin/env node
// 技术经验的语义检索入口（2026-12-13，ADR-0049 补：服务对象纠正）
//
// 这个池子不是给 DSH 聊天注入用的——DSH 的场景是聊天，技术词出现率 800 条里 1 条，
// 用聊天流量去判它等于拿错分母。真正会用它的是**改码/排障的 agent**（桥接自己、Trae、
// WorkBuddy、豆包…），它们手里的 query 是"症状原话"，正好是案例库里 symptom 那一栏。
//
// 图书馆的 kb_search 是关键词检索；这里补的是语义通道（bench 实测口语症状 Recall@5
// 0.6025 vs 字面 0.4672）。给 agent 一条命令就能查，不必读 bench 脚本。
//
// 用法：node scripts/tech-recall.mjs "症状原话" [--k=3]
// 输出：top-k 案例标题 + 文件路径 + 余弦。不打印案例正文（调用方自己按路径去读）。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { bailianEmbed, cosine } from '../src/bailian-api.js';
import { SEMANTIC_DEFAULTS } from '../src/experience/experience-semantic.js';
import { openGraph, isHandleName } from '../src/experience/experience-graph.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const flags = args.filter((a) => a.startsWith('--'));
const q = args.filter((a) => !a.startsWith('--')).join(' ').trim();
const K = Number((flags.find((a) => a.startsWith('--k=')) || '').split('=')[1]) || 3;
const STATE = (flags.find((a) => a.startsWith('--state=')) || '').slice(8) || path.join(ROOT, 'state');

const POOL = path.join(STATE, 'experience', 'tech-policy.json');
const VCACHE = path.join(STATE, 'experience', 'vectors-tech.json');
if (!q) { console.error('用法：node scripts/tech-recall.mjs "症状原话" [--k=3]'); process.exit(2); }
if (!fs.existsSync(POOL)) { console.error('还没有 tech-policy.json，先跑 node scripts/tech-sync.mjs'); process.exit(1); }

const pool = JSON.parse(fs.readFileSync(POOL, 'utf8')).items || [];
let cache = { items: {} };
try { cache = JSON.parse(fs.readFileSync(VCACHE, 'utf8')); } catch { /* 没有缓存就现场建 */ }
cache.items ||= {};

// 按**文本指纹**判缓存，不是按 id。原来只判 `!cache.items[it.id]`：案例正文改过之后
// 旧向量就是错的，但 id 还在，于是永远不重算。2026-12-28 实测池里 235 条向量还是 12-13
// 那版、案例这半个月改写过，同案例「symptom 原话 vs 池向量」余弦中位只有 0.62，
// 技术检索基准因此假跌（top-1 0.655 → 0.606）。
const textOf = (it) => `${it.scene || ''} ${it.action || ''}`.trim();
const hOf = (it) => crypto.createHash('sha1').update(textOf(it)).digest('hex').slice(0, 12);

const need = pool.filter((it) => cache.items[it.id]?.h !== hOf(it));
let embedded = 0;
if (need.length) {
  for (let i = 0; i < need.length; i += 10) {
    const batch = need.slice(i, i + 10);
    const r = await bailianEmbed({ input: batch.map(textOf), model: SEMANTIC_DEFAULTS.model, dimensions: SEMANTIC_DEFAULTS.dim, timeoutMs: 8000 });
    if (!r?.vectors) { console.error('建向量失败（接口不可用）；先跑 tech-shadow.mjs 试试'); process.exit(1); }
    batch.forEach((it, k) => {
      cache.items[it.id] = { h: hOf(it), v: r.vectors[k] };
    });
    embedded += batch.length;
  }
  fs.mkdirSync(path.dirname(VCACHE), { recursive: true });
  fs.writeFileSync(VCACHE, JSON.stringify(cache), 'utf8');
}

const qv = (await bailianEmbed({ input: [q], model: SEMANTIC_DEFAULTS.model, dimensions: SEMANTIC_DEFAULTS.dim, timeoutMs: 8000 }))?.vectors?.[0];
if (!qv) { console.error('查询向量失败'); process.exit(1); }

const ranked = pool
  .map((it) => ({ it, cos: cosine(qv, cache.items[it.id]?.v || []) }))
  .filter((x) => x.cos > 0)
  .sort((a, b) => b.cos - a.cos)
  .slice(0, K);

if (embedded) console.log(`[tech-recall] 顺手补了 ${embedded} 条向量`);
if (!ranked.length) { console.log('没有匹配'); process.exit(0); }

// 查到案例后再接一段图（2026-12-13，ADR-0053 补）：
// 语义说"这篇最像"，图说"跟它撞过同一个文件/命令的还有几篇"。
// 只给条数、日期、路径——多跳上下文在排障时经常比 0.05 的余弦差更有用。
let db = null;
const GRAPH = path.join(STATE, 'graph.db');
if (fs.existsSync(GRAPH)) {
  try { db = openGraph(GRAPH); } catch { db = null; }
}
// 能当"同一个地方"的专名判在 src/experience-graph.js 的 isHandleName 里（有单测守着）。
function sameEntityCases(ref) {
  if (!db) return [];
  const caseId = `case:${path.basename(String(ref || ''), '.md')}`;
  const ents = db.prepare(`SELECT e.key, e.name FROM item_entity ie JOIN entity e ON e.key = ie.entity_key
    WHERE ie.item_id = ?`).all(caseId)
    .filter((r) => isHandleName(r.name));
  if (!ents.length) return [];
  const ph = ents.map(() => '?').join(',');
  const rows = db.prepare(`SELECT ie.item_id AS id, count(*) AS n FROM item_entity ie
    WHERE ie.entity_key IN (${ph}) AND ie.item_id <> ? GROUP BY ie.item_id ORDER BY n DESC LIMIT 3`)
    .all(...ents.map((e) => e.key), caseId);
  const names = new Map(ents.map((e) => [e.key, e.name]));
  return rows.filter((r) => String(r.id).startsWith('case:')).map((r) => ({
    id: String(r.id).slice(5),
    shared: r.n,
    via: ents.map((e) => names.get(e.key)).slice(0, 2).join('、')
  }));
}

console.log(`[tech-recall] 池 ${pool.length} 条 · 取 top-${K}（cos≥${SEMANTIC_DEFAULTS.admitGate} 才是"够近"）`);
for (const { it, cos } of ranked) {
  const ok = cos >= SEMANTIC_DEFAULTS.admitGate ? '✓' : '·';
  console.log(`${ok} ${cos.toFixed(3)}  ${it.scene.slice(0, 60)}`);
  console.log(`     ${it.source.ref}`);
  // 至少共享 1 个"像专名"的东西才列（via 里会写明撞的是哪个）：
  // ADR-0047 的教训是共享一个中文泛词（"重启"）连谁都像，所以名字本身先过 isHandle。
  const sibs = sameEntityCases(it.source.ref);
  if (sibs.length) {
    const bits = sibs.slice(0, 2).map((s) => {
      const stamp = s.id.match(/^(\d{4})(\d{2})(\d{2})-/);
      const tag = stamp ? `${stamp[1]}-${stamp[2]}-${stamp[3]}` : '无日期';
      return `${tag} ${s.id.length > 34 ? `${s.id.slice(0, 34)}…` : s.id}（${s.shared}）`;
    });
    console.log(`     ↳ 同专名还出过 ${sibs.length} 篇：${bits.join(' · ')}`);
    console.log(`     撞的是：${sibs[0].via}`);
  }
}
if (db) db.close();
