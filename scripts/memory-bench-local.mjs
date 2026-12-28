// 本地嵌入 A/B 基准（2026-12-17）
//
// 目的：把「每轮查一次远端 embed」换成「本机 ONNX 小模型」之前，先回答一个问题——
// **本地模型召回得准不准**。快 20 倍但召回掉一半，换它没意义。
//
// 语料与 memory-bench 完全同源（knowledge-base/cases：文档=title，查询=symptom），
// 所以三个数可以直接并排看：
//   字面管线   recall@5 = 0.4262（docs/memory-bench-baseline.json）
//   语义管线   recall@5 = 0.6066（docs/memory-bench-baseline-semantic.json，text-embedding-v4）
//   本脚本     纯向量 top-k（bge-small-zh-v1.5，量化 512 维），不跑真实召回管线
//
// 注意口径：本脚本量的是**纯向量排序**，不含平台的 minScore 闸、族去重、场景加权。
// 所以它给出的数不能直接说「语义管线会变成 X」，只能回答「本地向量本身够不够用」。
//
// 用法：
//   node scripts/memory-bench-local.mjs
//   node scripts/memory-bench-local.mjs --top=10
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';

const ROOT = path.resolve(import.meta.dirname, '..');
const CASES = path.join(ROOT, 'knowledge-base', 'cases');
const MODEL = process.env.EMBED_MODEL || 'Xenova/bge-small-zh-v1.5';
const args = process.argv.slice(2);
const TOP = Number((args.find((a) => a.startsWith('--top=')) || '').split('=')[1]) || 5;
const LIMIT = Number((args.find((a) => a.startsWith('--limit=')) || '').split('=')[1]) || 0;

function parseCase(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  let fm;
  try { fm = yaml.load(m[1]) || {}; } catch { return null; }
  const title = String(fm.title || '').replace(/^["']|["']$/g, '').trim();
  if (!title) return null;
  let symptoms = Array.isArray(fm.symptom)
    ? fm.symptom.map((s) => String(s).trim()).filter(Boolean)
    : (typeof fm.symptom === 'string' && fm.symptom.trim() ? [fm.symptom.trim()] : []);
  if (!symptoms.length) {
    const body = raw.slice(m[0].length).split(/\r?\n/);
    const at = body.findIndex((l) => /^#+\s*症状/.test(l.trim()));
    if (at >= 0) {
      for (const l of body.slice(at + 1)) {
        const t = l.trim();
        if (!t) continue;
        if (/^#/.test(t)) break;
        symptoms.push(t.replace(/^[-*>\d.\s]+/, '').trim());
        if (symptoms.length >= 3) break;
      }
    }
  }
  symptoms = symptoms.filter((s) => s && s.length >= 4);
  if (!symptoms.length) return null;
  return { title, symptoms, source: String(fm.source || 'unknown') };
}

const files = fs.readdirSync(CASES).filter((f) => /\.(md|ya?ml)$/i.test(f));
let cases = files.map((f) => parseCase(path.join(CASES, f))).filter(Boolean);
if (LIMIT) cases = cases.slice(0, LIMIT);
if (!cases.length) { console.error('语料为空：knowledge-base/cases 没解析出可用案例'); process.exit(1); }

// 建索引：文档=标题（与 memory-bench 一致），一条案例一条文档。
const docs = cases.map((c) => c.title);

// --remote：用同一套语料跑云端 text-embedding-v4 的**纯向量**结果，作为同口径对照。
// 为什么必须有它：memory-bench 的 0.6066 是走完整召回管线（字面融合 + 场景加权 + 族去重）得出的，
// 拿它跟「纯向量 0.477」比是不公平的，会比出假差距——上一次 bigram 判据就是栽在没设对照组。
const REMOTE = args.includes('--remote');
let loadMs = 0;
let embed;
if (REMOTE) {
  const { bailianEmbed } = await import('../src/bailian-api.js');
  const B = 10;
  embed = async (texts) => {
    const out = [];
    for (let i = 0; i < texts.length; i += B) {
      const r = await bailianEmbed({ model: 'text-embedding-v4', input: texts.slice(i, i + B), dimensions: 512 });
      if (!r || !Array.isArray(r.vectors) || !r.vectors.length) throw new Error(`embed 空返回 @${i}`);
      out.push(...r.vectors);
    }
    return out;
  };
} else {
  const { env, pipeline } = await import('@xenova/transformers');
  env.remoteHost = process.env.HF_ENDPOINT || 'https://hf-mirror.com';
  env.cacheDir = process.env.EMBED_CACHE || path.join(ROOT, 'data', 'models');
  env.allowLocalModels = true;
  const t0 = Date.now();
  const pipe = await pipeline('feature-extraction', MODEL, { quantized: true });
  loadMs = Date.now() - t0;
  embed = async (texts) => {
    const out = await pipe(texts, { pooling: 'mean', normalize: true });
    const dim = out.dims[out.dims.length - 1];
    const arr = [];
    for (let i = 0; i < texts.length; i++) arr.push(Array.from(out.data.slice(i * dim, (i + 1) * dim)));
    return arr;
  };
}

const tDoc = Date.now();
const docVecs = await embed(docs);
const docMs = Date.now() - tDoc;

const queries = [];
for (let i = 0; i < cases.length; i++) for (const s of cases[i].symptoms) queries.push({ q: s, gold: i, source: cases[i].source });
const tQ = Date.now();
const qVecs = await embed(queries.map((x) => x.q));
const qMs = Date.now() - tQ;

function cosine(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += a[i] * b[i];
  return d;
}

let hit = 0, rr = 0;
const bySource = new Map();
for (let qi = 0; qi < queries.length; qi++) {
  const scored = docVecs.map((v, i) => [i, cosine(qVecs[qi], v)]).sort((x, y) => y[1] - x[1]);
  const rank = scored.slice(0, TOP).findIndex(([i]) => i === queries[qi].gold);
  const found = rank >= 0;
  if (found) { hit++; rr += 1 / (rank + 1); }
  const s = queries[qi].source;
  const cur = bySource.get(s) || { n: 0, hit: 0 };
  cur.n++; if (found) cur.hit++;
  bySource.set(s, cur);
}

const recall = hit / queries.length;
console.log(`本地嵌入 A/B｜模型=${MODEL} 量化 ｜ 文档 ${docs.length} 条 / 查询 ${queries.length} 条`);
console.log(`耗时：加载 ${loadMs}ms · 建索引 ${docMs}ms · 查询批 ${qMs}ms（${(qMs / queries.length).toFixed(1)}ms/条）`);
console.log(`Recall@${TOP} = ${recall.toFixed(4)}   MRR = ${(rr / queries.length).toFixed(4)}`);
console.log('对照：字面管线 0.4262（top5） / 语义管线 0.6066（text-embedding-v4, top5）');
const rows = [...bySource.entries()].filter(([, v]) => v.n >= 5).sort((a, b) => b[1].n - a[1].n);
for (const [k, v] of rows) console.log(`  ${k.padEnd(16)} n=${String(v.n).padStart(3)} recall=${(v.hit / v.n).toFixed(3)}`);
