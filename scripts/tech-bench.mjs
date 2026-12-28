#!/usr/bin/env node
// 技术检索的离线基准（2026-12-13，ADR-0050）
//
// 为什么要有：`tech-recall` 是给改码/排障 agent 的入口，但它的质量此前只有两个手测例子
// （0.744 / 0.792），不能当"能用"的证据。这里拿 235 条池内案例的 symptom 原话当 query，
// 量 top-1 / top-3 是否命中自己——这是"口语换说法能不能找回同一篇复盘"的机械判据。
//
// 为什么能进 verify：查询向量一次算完落盘（`state/experience/vectors-tech-query.json`），
// 之后每次评估只用缓存，离线、零 token、毫秒级。没有缓存时步骤 SKIP，不会在干净检出里红。
//
// 2026-12-28 修：查询集必须冻结。原来查询 = 池内案例「当前」symptom，向量缓存又按 text 的 sha1 存，
// 案例只要改一次措辞，旧向量就失配被 `continue` 跳过——于是每次评估的样本量都在变（基线时 229 条、
// 12-28 只剩 191 条），拿两个不同分母算出的命中率比基线，必然假红。现在查询集落盘冻结
// （`state/experience/tech-bench-queries.json`，不入库、不进公开仓，因为里面是症状原话），
// 只有显式 `--freeze` 才重取；缺向量时整步 SKIP 而不是拿子集硬算。
//
// 用法：
//   node scripts/tech-bench.mjs --freeze    重取查询集（案例大改后才用）
//   node scripts/tech-bench.mjs --vectors   先建（或补齐）查询向量缓存（要联网、一次性）
//   node scripts/tech-bench.mjs             对比基线（top-1 / top-3 / MRR）
//   node scripts/tech-bench.mjs --update    写基线 docs/tech-bench-baseline.json
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import yaml from 'js-yaml';
import { cosine, bailianEmbed } from '../src/bailian-api.js';
import { SEMANTIC_DEFAULTS } from '../src/experience/experience-semantic.js';
import { writeFileAtomic } from '../src/atomic-write.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const POOL = path.join(ROOT, 'state', 'experience', 'tech-policy.json');
const POOL_V = path.join(ROOT, 'state', 'experience', 'vectors-tech.json');
const QV = path.join(ROOT, 'state', 'experience', 'vectors-tech-query.json');
const BASE = path.join(ROOT, 'docs', 'tech-bench-baseline.json');
const QSET = path.join(ROOT, 'state', 'experience', 'tech-bench-queries.json');
const CASES = path.join(ROOT, 'knowledge-base', 'cases');

const h = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);

function symptomOf(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return '';
  let fm = {};
  try { fm = yaml.load(m[1]) || {}; } catch { return ''; }
  const s = Array.isArray(fm.symptom) ? fm.symptom[0] : fm.symptom;
  return String(s || '').trim();
}

if (!fs.existsSync(POOL) || !fs.existsSync(POOL_V)) {
  console.log('[tech-bench] 没有技术池或池向量（先跑 tech-sync.mjs + tech-shadow.mjs）——SKIP');
  process.exit(0);
}
const pool = JSON.parse(fs.readFileSync(POOL, 'utf8')).items || [];
const poolVec = JSON.parse(fs.readFileSync(POOL_V, 'utf8')).items || {};

// 只评池内案例：9 篇纯叙述型没入池，它们本来就不该被检索到
function liveQueries() {
  const out = [];
  for (const it of pool) {
    const f = path.join(CASES, `${it.caseId}.md`);
    if (!fs.existsSync(f)) continue;
    const s = symptomOf(f);
    if (s.length < 4) continue;
    out.push({ id: it.id, text: s });
  }
  return out;
}

// 冻结查询集：盘上有就用盘上的（案例改措辞不再影响样本），没有或 --freeze 才重取
let queries;
if (args.includes('--freeze') || !fs.existsSync(QSET)) {
  queries = liveQueries();
  fs.mkdirSync(path.dirname(QSET), { recursive: true });
  // 查询集是后续每次评估的输入，直接 writeFileSync 半截就能让门禁静默退化（读不动→SKIP）
  await writeFileAtomic(QSET, `${JSON.stringify({ at: new Date().toISOString().slice(0, 10), items: queries }, null, 2)}\n`, {});
  console.log(`[tech-bench] 查询集${args.includes('--freeze') ? '已重取' : '首次冻结'} ${queries.length} 条 → state/experience/tech-bench-queries.json`);
} else {
  try { queries = JSON.parse(fs.readFileSync(QSET, 'utf8')).items || []; } catch { console.log('[tech-bench] 查询集文件读不动（跑 --freeze）——SKIP'); process.exit(0); }
}
if (!queries.length) { console.log('[tech-bench] 查询集为空——SKIP'); process.exit(0); }

// 查询集指纹：基线里记这个。指纹变了说明样本换了，跨指纹比命中率没有意义。
const fp = h(queries.map((q) => `${q.id}:${q.text}`).sort().join('|'));

if (args.includes('--vectors')) {
  let cache = { items: {} };
  try { cache = JSON.parse(fs.readFileSync(QV, 'utf8')); } catch { /* 首建 */ }
  cache.items ||= {};
  const need = queries.filter((q) => !cache.items[h(q.text)]);
  let done = 0;
  for (let i = 0; i < need.length; i += 10) {
    const batch = need.slice(i, i + 10);
    const r = await bailianEmbed({ input: batch.map((q) => q.text), model: SEMANTIC_DEFAULTS.model, dimensions: SEMANTIC_DEFAULTS.dim, timeoutMs: 8000 });
    if (!r?.vectors) { console.error('[tech-bench] 建查询向量失败'); process.exit(1); }
    batch.forEach((q, k) => { cache.items[h(q.text)] = r.vectors[k]; });
    done += batch.length;
  }
  cache.model = SEMANTIC_DEFAULTS.model;
  fs.mkdirSync(path.dirname(QV), { recursive: true });
  fs.writeFileSync(QV, JSON.stringify(cache), 'utf8');
  console.log(`[tech-bench] 查询向量 +${done}（共 ${Object.keys(cache.items).length}）`);
  process.exit(0);
}

let qc = null;
try { qc = JSON.parse(fs.readFileSync(QV, 'utf8')); } catch { /* 没有缓存 */ }
if (!qc?.items) { console.log('[tech-bench] 没有查询向量缓存（先跑 --vectors）——SKIP'); process.exit(0); }
const vecs = pool.map((it) => ({ id: it.id, v: poolVec[it.id]?.v })).filter((x) => Array.isArray(x.v));
// 池里删掉的案例，冻结查询里还留着 —— 它们的 id 不在 vecs 里，findIndex 恒为 -1，
// 会变成白丢的 miss（删 3 条就能把 top1 拖过 0.01 容差，池规模守卫 5% 又看不见）。
// 评分前剔掉并报条数，别让「删案例」冒充「检索退化」。
// 2026-12-28（审查收低建议）：这一块必须排在「查询向量缺」之前。反过来的话，
// 一条案例刚被删、它的查询向量又恰好没补，会先报「跑 --vectors 补齐」——把人引去
// 补一条根本不该在查询集里的向量；真正该做的是 --freeze 重取查询集。
const known = new Set(vecs.map((x) => x.id));
const usable = queries.filter((q) => known.has(q.id));
const dropped = queries.length - usable.length;
if (dropped) console.log(`[tech-bench] 冻结查询里 ${dropped} 条案例已不在池里，本次不参与评分（确认后跑 --freeze 重取查询集）`);
if (!usable.length) { console.log('[tech-bench] 冻结查询全部不在池里——SKIP（跑 --freeze）'); process.exit(0); }

// 缺一条就 SKIP：拿子集算出的命中率分母不同，跟基线比出来的「跌破」全是假的。
// 分母用 usable：已剔除的那批不该算进 N/M，否则提示里的两个数也对不上。
const missing = usable.filter((q) => !qc.items[h(q.text)]).length;
if (missing) { console.log(`[tech-bench] 查询向量缺 ${missing}/${usable.length}（跑 --vectors 补齐）——SKIP`); process.exit(0); }

let n = 0; let top1 = 0; let top3 = 0; let mrr = 0;
const misses = [];
for (const q of usable) {
  const qv = qc.items[h(q.text)];
  n++;
  const ranked = vecs.map((x) => ({ id: x.id, cos: cosine(qv, x.v) })).sort((a, b) => b.cos - a.cos);
  const idx = ranked.slice(0, 3).findIndex((x) => x.id === q.id);
  if (idx === 0) top1++;
  if (idx >= 0) { top3++; mrr += 1 / (idx + 1); }
  else if (misses.length < 6) misses.push({ query: q.text, cos: ranked[0]?.cos });
}

const result = {
  at: new Date().toISOString().slice(0, 10),
  pool: vecs.length,
  queries: n,
  fp,
  top1: Number((top1 / n).toFixed(4)),
  top3: Number((top3 / n).toFixed(4)),
  mrr: Number((mrr / n).toFixed(4))
};

console.log(`[tech-bench] 池 ${vecs.length} 条 · 查询 ${n} 条（池内案例 symptom 原话）`);
console.log(`  top-1 命中 ${result.top1} · top-3 命中 ${result.top3} · MRR ${result.mrr}`);
if (misses.length) console.log(`  漏召回示例数 ${misses.length}（只报条数，不贴原文）`);

if (args.includes('--update')) {
  fs.writeFileSync(BASE, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  console.log(`[tech-bench] 已写基线 ${path.relative(ROOT, BASE)}（查询集指纹 ${fp}）`);
} else if (fs.existsSync(BASE)) {
  const b = JSON.parse(fs.readFileSync(BASE, 'utf8'));
  const d = (k, min) => {
    const diff = result[k] - b[k];
    const bad = diff < -min;
    return `${bad ? '✗' : '✓'} ${k} ${b[k]} → ${result[k]}（${diff >= 0 ? '+' : ''}${diff.toFixed(4)}）`;
  };
  console.log(`  对比基线（${b.at}）：${d('top1', 0.01)} · ${d('top3', 0.01)} · ${d('mrr', 0.01)}`);
  // 基线必须在同一份查询集、同一个池规模下比。样本换了，这几个数字只是参考，不是退化。
  const why = [];
  if (!b.fp || b.fp !== result.fp) why.push(`查询集换了或基线没记指纹（${b.queries} 条 → ${result.queries} 条，指纹 ${b.fp || '无'} → ${result.fp}）`);
  if (b.pool && Math.abs(result.pool - b.pool) > Math.max(3, b.pool * 0.05)) why.push(`池规模变了（${b.pool} → ${result.pool}）`);
  if (why.length) {
    console.log(`  [tech-bench] ${why.join('；')}——跨样本只作参考，不判红（确认后跑 --update 重录基线）`);
  } else if (result.top1 < b.top1 - 0.01 || result.top3 < b.top3 - 0.01) {
    console.log('  [tech-bench] 检索质量跌破基线（top1/top3 各允许 ±0.01 抖动）');
    process.exit(1);
  }
} else {
  console.log('  还没有基线（先跑 --update）');
}
