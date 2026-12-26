#!/usr/bin/env node
// 写入维出口：归档只读回溯（ADR-0056）
// 背景：observe 层 14 天过期后并不是硬删，而是进 state/experience/archive.jsonl
// （reason: observe-expired / observe-merged / gc / merged-or-superseded-conflict）。
// 但这条归档此前没有查询入口，等于"存下来了但找不回来"，写入侧缺一个出口。
// 本脚本只读，不写库、不改归档、不参与注入（归档条目一辈子不会被塞进上下文）。
//
// 用法：
//   node scripts/archive-recall.mjs --stats
//   node scripts/archive-recall.mjs "他熬夜还嘴硬" [--k=5] [--since=2026-12-01] [--state=<dir>]
//   node scripts/archive-recall.mjs "…" --json
//
// 判据（沿用 experience-core 的 bigram）：中文字二元、英文整词，命中 ≥2 gram 才算，
// 单 gram 撞上（"一直""失败"）一律不算命中——这是 2026-12-12 拒答基准查出来的误召回根因。
import fs from 'node:fs';
import path from 'node:path';
import { bigrams, overlapScore, overlapHits } from '../src/experience/experience-core.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const argOf = (n, d) => {
  const a = process.argv.find((x) => x.startsWith(`--${n}=`));
  return a ? a.split('=').slice(1).join('=') : d;
};
const has = (n) => process.argv.includes(`--${n}`);
const stateDir = path.resolve(argOf('state', path.join(ROOT, 'state')));
const k = Math.max(1, Number(argOf('k', 5)) || 5);
const since = argOf('since', '');
const jsonOut = has('json');
const query = process.argv.slice(2).find((x) => !x.startsWith('--')) || '';

const file = path.join(stateDir, 'experience', 'archive.jsonl');
// 分片目录（ADR-0056 第二轮）：超过 historyMaxEntries 时最老的行滚到这里（archive-YYYY-MM.jsonl），
// 所以查询必须同时扫主文件与分片，否则"滚出去"的那部分又变成找不回来。
const shardDir = path.join(stateDir, 'experience', 'archive');
const sources = [];
if (fs.existsSync(file)) sources.push({ name: 'archive.jsonl', path: file, shard: false });
if (fs.existsSync(shardDir)) {
  for (const n of fs.readdirSync(shardDir).filter((x) => x.endsWith('.jsonl')).sort()) {
    sources.push({ name: `archive/${n}`, path: path.join(shardDir, n), shard: true });
  }
}
if (!sources.length) {
  if (jsonOut) console.log(JSON.stringify({ ok: false, reason: 'no-archive', file }));
  else console.log('[archive-recall] 还没有 archive.jsonl（至今没有任何条目被归档）');
  process.exit(0);
}

const sinceTs = since ? Date.parse(`${since}T00:00:00+08:00`) : 0;
if (since && Number.isNaN(sinceTs)) { console.error(`[archive-recall] --since 不是合法日期：${since}`); process.exit(2); }

const rows = [];
let bad = 0;
for (const src of sources) {
  for (const line of fs.readFileSync(src.path, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (sinceTs && (Number(r.at) || 0) < sinceTs) continue;
      r.__src = src.name;
      r.__shard = src.shard;
      rows.push(r);
    } catch { bad++; }
  }
}

const REASON_CN = {
  'observe-expired': '过期',
  'observe-merged': '合并',
  'observe-promoted-or-expired': '过期/晋升',
  'merged-or-superseded-conflict': '冲突合并',
  'gc': '配额回收',
};
const cn = (r) => REASON_CN[r] || r || '未标';

const day = (ts) => {
  const n = Number(ts) || 0;
  if (!n) return '未知日期';
  const d = new Date(n + 8 * 3600000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
};

// ── stats / 无 query：只报规模和分布 ────────────────────────────────────
if (has('stats') || !query) {
  const byReason = {};
  for (const r of rows) byReason[cn(r.reason)] = (byReason[cn(r.reason)] || 0) + 1;
  const ats = rows.map((r) => Number(r.at) || 0).filter(Boolean);
  const span = ats.length ? `${day(Math.min(...ats))} → ${day(Math.max(...ats))}` : '无';
  const shardCount = rows.filter((r) => r.__shard).length;
  if (jsonOut) {
    console.log(JSON.stringify({ ok: true, total: rows.length, badLines: bad, byReason, span, shardDir: `${shardCount} 条在分片`, hint: 'node scripts/archive-recall.mjs "<原话>"' }, null, 2));
    process.exit(0);
  }
  const parts = Object.entries(byReason).map(([n, c]) => `${n} ${c}`).join(' / ');
  console.log(`[archive-recall] 归档 ${rows.length} 条（${parts}），跨度 ${span}（主文件 ${rows.length - shardCount} · 分片 ${shardCount}）${bad ? ` · 坏行 ${bad}` : ''}`);
  console.log('  回溯：node scripts/archive-recall.mjs "<当时那句话>" --k=5');
  process.exit(0);
}

// ── query：按 bigram 命中（≥2 gram）排序 ───────────────────────────────
// 例外：用户只给了一个中文双字词（"熬夜""回家"）时，只有 1 gram，硬卡 ≥2 等于永远查不到。
// 这种单 gram 放行，但①必须在停用词表之外（"一直""就是"这类虚词撞上不算），
// ②分数天然低（overlapScore 分母是 1），排不到前面——只当弱线索。
const STOP = new Set(['一直', '就是', '这个', '那个', '什么', '我们', '他们', '她们', '觉得', '可以',
  '不是', '没有', '现在', '已经', '因为', '所以', '但是', '如果', '然后', '时候', '自己', '这样', '那样']);
const qg = bigrams(query);
if (!qg.size) { console.error('[archive-recall] 查询没有可比的字词（至少给两个字/一个英文词）'); process.exit(2); }
const weakSingle = qg.size === 1 && [...qg][0].length >= 2 && !STOP.has([...qg][0]);
const hits = [];
for (const r of rows) {
  const it = r.item || {};
  const text = `${it.scene || ''} ${it.when || ''} ${it.action || ''} ${it.evidence || ''} ${(it.tags || []).join(' ')}`;
  const dg = bigrams(text);
  const n = overlapHits(qg, dg);
  if (n < 2 && !(weakSingle && n === 1)) continue;
  hits.push({ score: Number(overlapScore(qg, dg).toFixed(3)), grams: n, at: Number(r.at) || 0, reason: cn(r.reason), src: r.__src, shard: !!r.__shard, it });
}
hits.sort((a, b) => (b.score - a.score) || (b.at - a.at));
const top = hits.slice(0, k);

if (jsonOut) {
  console.log(JSON.stringify({ ok: true, query, matched: hits.length, shown: top.length, items: top.map((h) => ({
    score: h.score, grams: h.grams, date: day(h.at), reason: h.reason,
    scene: h.it.scene || '', action: h.it.action || '', evidence: h.it.evidence || '', id: h.it.id || '', source: h.src,
  })) }, null, 2));
  process.exit(0);
}

console.log(`[archive-recall] "${query}" 命中 ${hits.length} 条（归档共 ${rows.length} 条），下列 ${top.length} 条：`);
for (const [i, h] of top.entries()) {
  const tag = h.grams === 1 ? `${h.grams}gram·弱` : `${h.grams}gram`;
  const where = h.shard ? ` · ${h.src}` : '';
  console.log(`  ${i + 1}. ${h.score} · ${tag} · ${day(h.at)} · ${h.reason}${where} | ${h.it.scene || '（无场景）'} → ${(h.it.action || '').slice(0, 70)}`);
  if (h.it.evidence) console.log(`       原话：${String(h.it.evidence).slice(0, 90)}`);
}
if (!top.length) console.log('  （没有一条同时命中 2 个以上字词，说明这段经历当时没留下来，或者换个说法再查）');
