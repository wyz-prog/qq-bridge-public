// 记忆召回自建小基准（2026-12-11）
//
// 为什么要有：改了召回算法，只能证明「测试没红」，证明不了「召回变准」。
// 这里用 244 个真实案例做语料：**场景 = 案例标题，查询 = 案例的 symptom 原话**
// （symptom 是作者按用户口语写的，和标题措辞不同），量「换个说法还找不找得到」。
//
// 语料直接写库，不走 addExperience：本基准量的是**召回**，不是写入查重。
// 语料是生成的，不是线上真实提问——结论只能内部横向比，不要对外当 benchmark 报。
//
// 用法：
//   node scripts/memory-bench.mjs            对比基线，打印差值
//   node scripts/memory-bench.mjs --update   把本次结果写成新基线
//   node scripts/memory-bench.mjs --top=5    改口径（默认 Recall@5）
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { recallExperiences, buildExperienceBlock } from '../src/experience/experience-lib.js';
import { syncItemVectors, semanticRecall, readVectorCache, SEMANTIC_DEFAULTS } from '../src/experience/experience-semantic.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const CASES = path.join(ROOT, 'knowledge-base', 'cases');
const BASELINE = path.join(ROOT, 'docs', 'memory-bench-baseline.json');
const BASELINE_SEM = path.join(ROOT, 'docs', 'memory-bench-baseline-semantic.json');
const args = process.argv.slice(2);
const UPDATE = args.includes('--update');
const TOP = Number((args.find((a) => a.startsWith('--top=')) || '').split('=')[1]) || 5;

// 案例卡有两种写法：frontmatter 里 inline 数组，或块状数组；还有一部分症状只写在正文
// 「# 症状（现场原话）」段里。早年用正则只认 `symptom: [a, b]`，另外两种一律当"读不到"，
// 语料就这么少了一截——bench 的语料面等于被解析器而不是被案例库决定了。改走 yaml。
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
    const i = body.findIndex((l) => /^#{1,3}\s*症状/.test(l));
    if (i >= 0) {
      const buf = [];
      for (let j = i + 1; j < body.length; j++) {
        if (/^#{1,3}\s/.test(body[j])) break;
        buf.push(body[j]);
      }
      const text = buf.join(' ').replace(/\s+/g, ' ').trim();
      const q = text.match(/[「"“]([^」"”]{4,40})[」"”]/);
      const s = (q ? q[1] : text.slice(0, 40)).trim();
      if (s) symptoms = [s];
    }
  }
  if (!symptoms.length) return null;
  return {
    id: String(fm.id || path.basename(file, '.md')).replace(/^["']|["']$/g, ''),
    title,
    query: symptoms[0],
    symptoms,
    src: String(fm.symptomSource || 'author')
  };
}

// 语料只在「本机全量检出」里：knowledge-base/cases 是真实案例库（含现场原话），
// 属于私料，镜像白名单与公开检出故意不含。那种检出里跑这个脚本，结果不是"召回退步"，
// 而是"尺子不在"——过去它以 ENOENT/空语料 exit 1 报红，CI 上等于每天红一次且没人能修，
// 长期红项会把所有人的"红"训练成噪音。这里明确按不适用跳过，本机照旧判红。
if (!fs.existsSync(CASES)) {
  console.log('⏭ 跳过：knowledge-base/cases 不在本检出（含真实案例的私料，镜像/公开检出不含）。');
  console.log('   召回棘轮只在本机全量检出里有意义；CI 上这一项不适用。');
  process.exit(0);
}

const cases = fs.readdirSync(CASES).filter((f) => f.endsWith('.md')).map((f) => parseCase(path.join(CASES, f))).filter(Boolean);
if (!cases.length) { console.error('没找到案例，先看 knowledge-base/cases'); process.exit(1); }

// 建临时库：一条案例 = 一条经验（场景=标题）
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-bench-'));
fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
const at = Date.now();
const items = cases.map((c, i) => ({
  id: `${i}`,
  scene: c.title,
  action: '见案例库',
  outcome: 'good',
  layer: 'strategy',
  weight: 0.6,
  conf: 0.5,
  hitCount: 0,
  createdAt: at,
  lastUsedAt: at,
  source: { kind: 'file', ref: `knowledge-base/cases/${c.id}`, trust: 0.5 },
  caseId: c.id
}));
fs.writeFileSync(path.join(dir, 'experience', 'policy.json'), JSON.stringify({ version: 1, updatedAt: at, items }), 'utf8');

// 跑：每个案例的 symptom 原话去查，看能不能把「自己那条」捞进前 TOP
// --semantic：先给语料算一遍向量（走百炼 text-embedding-v4），再走语义召回。
//   没 key / 接口失败时自动退回字面召回，并明确提示"这次量的是字面口径"。
const SEMANTIC = args.includes('--semantic');
const GATE = Number((args.find((a) => a.startsWith('--gate=')) || '').split('=')[1]) || SEMANTIC_DEFAULTS.admitGate;
const sem = { ...SEMANTIC_DEFAULTS, admitGate: GATE, maxPerRun: 400 }; // 基准要一次算全，线上才限流
let semOn = false;
if (SEMANTIC) {
  const t0 = Date.now();
  const r = await syncItemVectors(dir, { items, sem, log: () => {} });
  const cache = readVectorCache(dir);
  const have = Object.keys(cache.items || {}).length;
  semOn = r.ok && have >= cases.length;
  console.log(`[语义] 向量 ${have}/${cases.length} 条，${Date.now() - t0}ms，admitGate=${GATE}${semOn ? '' : '（不可用，退回字面口径）'}`);
  if (r.error) console.log(`[语义] ${r.error}`);
}
let hits = 0, mrrSum = 0, blockChars = 0;
const bySrc = new Map();
const misses = [];
if (SEMANTIC && semOn && args.includes('--sweep')) {
  // 扫参：一次把查询向量算完，然后同一批向量上试多组 gate/权重，避免每组都重算（每次重算约 40s）。
  const { bailianEmbed, cosine } = await import('../src/bailian-api.js');
  const cache = readVectorCache(dir);
  const qvecs = new Map();
  const t0 = Date.now();
  for (let i = 0; i < cases.length; i += 10) {
    const batch = cases.slice(i, i + 10);
    const r = await bailianEmbed({ input: batch.map((c) => c.query), model: sem.model, dimensions: sem.dim, timeoutMs: 8000 });
    if (!r?.vectors) { console.log('查询向量失败，扫参中止'); break; }
    batch.forEach((c, k) => qvecs.set(c.id, r.vectors[k]));
  }
  console.log(`[扫参] ${qvecs.size} 条查询向量，${Date.now() - t0}ms`);
  const grid = [];
  for (const gate of [0.45, 0.5, 0.55, 0.6, 0.65]) for (const w of [0.15, 0.25, 0.35]) grid.push({ gate, w });
  for (const g of grid) {
    let h = 0, m = 0, bc = 0, ret = 0, junk = 0;
    for (const c of cases) {
      const qv = qvecs.get(c.id);
      const boost = new Map(); const admit = new Set();
      for (const it of items) {
        const cur = cache.items[it.id]; if (!cur) continue;
        const co = cosine(qv, cur.v);
        if (!(co > 0)) continue;
        boost.set(it.id, co * g.w);
        if (co >= g.gate) admit.add(it.id);
      }
      const found = recallExperiences(dir, c.query, { limit: TOP, rankBoost: boost, admitExtra: admit });
      const idx = found.findIndex((it) => it.caseId === c.id);
      if (idx >= 0) { h++; m += 1 / (idx + 1); }
      ret += found.length;
      junk += found.filter((it) => it.caseId !== c.id).length;
      bc += buildExperienceBlock(found).length;
    }
    const avgRet = ret / cases.length;
    console.log(`  gate=${g.gate} w=${g.w} → Recall ${(h / cases.length).toFixed(4)} · MRR ${(m / cases.length).toFixed(4)} · 均返 ${avgRet.toFixed(2)} 条（废 ${(junk / cases.length).toFixed(2)}） · 字数 ${Math.round(bc / cases.length)}`);
  }
  process.exit(0);
}
for (const c of cases) {
  const found = semOn
    ? await semanticRecall(dir, c.query, { limit: TOP, sem })
    : recallExperiences(dir, c.query, { limit: TOP });
  const idx = found.findIndex((it) => it.caseId === c.id);
  if (idx >= 0) { hits++; mrrSum += 1 / (idx + 1); }
  else if (misses.length < 8) misses.push({ query: c.query, expect: c.title });
  blockChars += buildExperienceBlock(found).length;
  const b = bySrc.get(c.src) || { n: 0, hit: 0 };
  b.n++; if (idx >= 0) b.hit++;
  bySrc.set(c.src, b);
}

// 语料指纹：语料条数会变、内容也会删改（条数一样但换了题也够呛）。
// baseline 不记指纹时，两次结果本来就不是同一把尺子量出来的。
//
// 2026-12-15 修：原来只把 case id 拼进去，于是「70 张卡补 frontmatter/symptom」这种改动
// 条数没变、id 没变、指纹也没变，bench 把「换了尺子」误报成「召回退步 4 个点」。
// 指纹必须覆盖真正决定难度的东西：标题（语料侧）和查询原文（symptom 第一条）。
const corpusFingerprint = crypto
  .createHash('sha1')
  .update(cases.map((c) => `${c.id}\u0000${c.title}\u0000${c.query}`).sort().join('|'))
  .digest('hex')
  .slice(0, 10);

const result = {
  at: new Date().toISOString().slice(0, 10),
  corpus: cases.length,
  corpusFingerprint,
  top: TOP,
  recall: Number((hits / cases.length).toFixed(4)),
  mrr: Number((mrrSum / cases.length).toFixed(4)),
  avgBlockChars: Math.round(blockChars / cases.length),
  bySource: Object.fromEntries([...bySrc.entries()].map(([k, v]) => [k, { n: v.n, recall: Number((v.hit / v.n).toFixed(4)) }]))
};
// 主口径只认人工标注的症状（author/manual）：自动抽出来的症状与工程化标题几乎无字面重叠，
// 混进总分只会把"这批题更难"读成"召回退步"。全量分照样打出来，但不拿来判棘轮。
const CURATED = new Set(['author', 'manual']);
{
  let n = 0, hit = 0;
  for (const [k, v] of bySrc) if (CURATED.has(k)) { n += v.n; hit += v.hit; }
  if (n) result.recallCurated = Number((hit / n).toFixed(4));
}
fs.rmSync(dir, { recursive: true, force: true });

console.log(`语料 ${result.corpus} 条 · 口径 Recall@${TOP}`);
console.log(`  Recall@${TOP}  ${result.recall}`);
console.log(`  MRR          ${result.mrr}`);
console.log(`  平均注入字数  ${result.avgBlockChars}`);
// 分组：语料来源不同，难度本来就不同。混在一起看总分，会把"这批题更难"读成"算法退步"。
const srcRows = Object.entries(result.bySource).sort((a, b) => b[1].n - a[1].n);
if (srcRows.length > 1) console.log(`  分组（按 symptomSource）：${srcRows.map(([k, v]) => `${k} ${v.n}条/${v.recall}`).join(' · ')}`);

if (misses.length) {
  console.log('\n漏召回示例（查询 → 该中的标题）：');
  for (const m of misses) console.log(`  「${m.query}」 → 「${m.expect}」`);
}

const BASELINE_FILE = SEMANTIC ? BASELINE_SEM : BASELINE;
if (UPDATE) {
  fs.writeFileSync(BASELINE_FILE, JSON.stringify(result, null, 2) + '\n', 'utf8');
  console.log(`\n已写基线：${path.relative(ROOT, BASELINE_FILE)}`);
} else if (fs.existsSync(BASELINE_FILE)) {
  const base = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));
  const d = (k) => (result[k] - base[k] >= 0 ? '+' : '') + (result[k] - base[k]).toFixed(4);
  // 棘轮比的是"人工标注子集"的口径（recallCurated）；老基线没有这个字段就退回全量。
  const pick = (o) => o.recallCurated ?? o.recall;
  console.log(`\n对比基线（${base.at}，Recall ${base.recall}${base.recallCurated != null ? ` · 人工子集 ${base.recallCurated}` : ''} / MRR ${base.mrr}）：`);
  if (result.recallCurated != null) console.log(`  人工子集 ${result.recallCurated}（棘轮就看这个）`);
  console.log(`  Recall ${d('recall')} · MRR ${d('mrr')} · 注入字数 ${result.avgBlockChars - base.avgBlockChars}`);
  // 语料变了就不是同一把尺子：条数不同、或条数相同但内容换了（指纹不符），
  // 差值只作参考、直接判红会变成"每沉淀一条案例就报一次回归"，棘轮最后没人信。
  const corpusChanged = base.corpus !== result.corpus;
  const fpChanged = Boolean(base.corpusFingerprint) && base.corpusFingerprint !== corpusFingerprint;
  // 人工子集的口径只看"人工标注那批题"，语料新增自动抽取的卡不影响它——
  // 这种时候不该因为语料变了就整轮跳过棘轮。
  // 但「题本身变了」是另一回事：2026-12-15 给 70 张卡补 symptom 之后，人工那批的查询原文
  // 换了一大批，条数没变、字段还在，curatedComparable 却仍为真，于是拿新题去比旧分 → 假红。
  // 所以指纹一变，人工子集也不再可比，必须先 --update 重定基线。
  const curatedComparable = base.recallCurated != null && result.recallCurated != null && !fpChanged;
  if ((corpusChanged || fpChanged) && !curatedComparable) {
    console.log(`\n⚠ 评测语料已变（${base.corpus ?? '?'} 条 → ${result.corpus} 条${fpChanged ? `，指纹 ${base.corpusFingerprint} → ${corpusFingerprint}` : '，基线无指纹'}）`);
    console.log('  语料变多/变难本身会让 Recall 掉，这次差值不能当回归判据。');
    console.log(`  确认算法这版没问题后重定基线：node scripts/memory-bench.mjs${SEMANTIC ? ' --semantic' : ''} --update`);
    process.exit(0);
  }
  // 覆盖率棘轮的口径：Recall 掉了就是回归，直接红。
  if (pick(result) < pick(base) - 1e-9) {
    console.error('\n❌ Recall 比基线低，这是回归。要么修召回，要么证明基线本身错了再 --update。');
    process.exit(1);
  }
} else {
  console.log('\n还没有基线。确认这版没问题后跑：node scripts/memory-bench.mjs --update');
}
// 见 ADR-0051：无私料检出（knowledge-base/cases 不在）时按不适用跳过，而不是长期报红
