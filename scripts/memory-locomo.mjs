#!/usr/bin/env node
// 公开基准 · LoCoMo（ACL 2024，Evaluating Very Long-Term Conversational Memory）
//
// 为什么接这个：我们此前的两套基线都是自己出的题（自己写笔记、自己提问），
// 分数再高也只证明"我们的库认识我们的问法"。社区里 LoCoMo 是公认的外部尺子：
// 10 段超长对话（平均约 600 轮、跨 30 多个 session）、约 1986 个问题，
// 而且**带轮级证据标注**（evidence: ["D1:3"]）——正好能单独量"召回"这一环，
// 不必先接 LLM 裁判。
//
// 口径说明（不许美化）：
//   · 每个 dialogue turn 当成一条记忆（id = dia_id，正文 = text）；
//   · 召回时把门槛全关掉（minSim 0 / minHits 1 / minScore 0）——量的是**排序**，
//     不是"我们的门槛在英文上放不放行"；门槛另由 abs-bench 管；
//   · 命中 = 该问题标注的任意一条证据轮出现在 top-k 里；
//   · category 5 是对抗题（"这个问题答案不在对话里"），单独报，不计入 R@k。
//
// 它**不是**我们线上效果的代表：LoCoMo 是英文、两人闲聊、无技术排障。
// 当成"对外可比的外部效度检查"读，别当成绩单。
//
// 用法：
//   curl -sL https://raw.githubusercontent.com/snap-research/locomo/main/data/locomo10.json -o tmp/bench/locomo10.json
//   node scripts/memory-locomo.mjs [--data=tmp/bench/locomo10.json] [--k=10,30] [--sample=10] [--json]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recallExperiences } from '../src/experience/experience-lib.js';
import { semanticRecall, syncItemVectors, SEMANTIC_DEFAULTS } from '../src/experience/experience-semantic.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flag = (n, d = '') => {
  const i = argv.findIndex((a) => a === `--${n}` || a.startsWith(`--${n}=`));
  if (i < 0) return d;
  const v = argv[i];
  return v.includes('=') ? v.slice(v.indexOf('=') + 1) : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : 'true');
};

const dataPath = path.resolve(flag('data', path.resolve(HERE, '..', 'tmp', 'bench', 'locomo10.json')));
const KS = String(flag('k', '10,30')).split(',').map((x) => Number(x)).filter((n) => n > 0);
const maxK = Math.max(...KS);
const sampleLimit = Math.max(1, Number(flag('sample', 10)) || 10);
// --sem：走完整链路（BM25 + 语义向量）。不传就是纯字面——两者必须分开报，
// 否则说不清"语义通道在公开基准上到底值多少分"。
const withSem = argv.includes('--sem');
const asJson = argv.includes('--json');

const CAT = { 1: 'multi-hop', 2: 'temporal', 3: 'open-domain', 4: 'single-hop', 5: 'adversarial' };

// 门槛全关：只量排序能力（见文件头"口径说明"）
const ECFG = { ...EXPERIENCE_DEFAULTS, minSim: 0, minHits: 1, minScore: 0, injectTopN: maxK };

if (!fs.existsSync(dataPath)) {
  console.error(`找不到数据：${dataPath}\n先下载：curl -sL https://raw.githubusercontent.com/snap-research/locomo/main/data/locomo10.json -o tmp/bench/locomo10.json`);
  process.exit(2);
}

const data = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
const samples = data.slice(0, sampleLimit);

/** 把一段对话的所有轮次摊平成"记忆条目" */
function turnsOf(conv) {
  const out = [];
  for (const key of Object.keys(conv)) {
    if (!/^session_\d+$/.test(key)) continue;
    const arr = conv[key];
    if (!Array.isArray(arr)) continue;
    for (const t of arr) {
      if (!t || !t.dia_id || !t.text) continue;
      out.push({ id: String(t.dia_id), text: String(t.text), speaker: t.speaker || '' });
    }
  }
  return out;
}

/** evidence 可能是 "D1:3" 或 "D8:6; D9:17" —— 全部拆出来 */
function evidenceIds(ev) {
  const raw = Array.isArray(ev) ? ev : [ev];
  const out = [];
  for (const s of raw) {
    for (const part of String(s || '').split(/[;,]/)) {
      const v = part.trim().replace(/\s+/g, '');
      if (v) out.push(v);
    }
  }
  return out;
}

const stat = {
  samples: 0,
  turns: 0,
  questions: 0,
  skippedAdversarial: 0,
  byK: Object.fromEntries(KS.map((k) => [k, { hit: 0, n: 0 }])),
  byCat: {} // cat -> { k: {hit,n} }
};

for (const s of samples) {
  const sampleId = s.sample_id || `sample${stat.samples}`;
  const conv = s.conversation || {};
  const turns = turnsOf(conv);
  if (!turns.length) continue;
  const now = Date.now();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'locomo-'));
  fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
  const items = turns.map((t) => ({
    id: t.id,
    scene: t.text,
    action: '',
    layer: 'strategy', // 不能用 observe：那层不进召回
    weight: 0.5,
    conf: 0.5,
    hitCount: 0,
    createdAt: now,
    lastUsedAt: now
  }));
  fs.writeFileSync(path.join(dir, 'experience', 'policy.json'), JSON.stringify({ version: 1, updatedAt: now, items }), 'utf8');

  // 语义臂：先把这段对话的轮次向量算好（按场景哈希缓存，重跑不重算）
  if (withSem) {
    try { await syncItemVectors(dir, { items, sem: SEMANTIC_DEFAULTS }); } catch (e) { console.error(`  ! 向量同步失败（${sampleId}）：${e?.message ?? e}，该段退回字面`); }
  }

  stat.samples++;
  stat.turns += turns.length;

  for (const q of s.qa || []) {
    const cat = Number(q.category) || 0;
    if (cat === 5) { stat.skippedAdversarial++; continue; }
    const ev = evidenceIds(q.evidence);
    if (!ev.length) continue; // 没有证据标注的问题量不了召回，跳过并计数
    stat.questions++;
    const hits = withSem
      ? await semanticRecall(dir, String(q.question || ''), { ecfg: ECFG, limit: maxK, sem: SEMANTIC_DEFAULTS, trace: false })
      : recallExperiences(dir, String(q.question || ''), { ecfg: ECFG, limit: maxK });
    const ids = hits.map((h) => h.id);
    const catName = CAT[cat] || `cat${cat}`;
    stat.byCat[catName] = stat.byCat[catName] || Object.fromEntries(KS.map((k) => [k, { hit: 0, n: 0 }]));
    for (const k of KS) {
      const top = ids.slice(0, k);
      const ok = ev.some((e) => top.includes(e));
      stat.byK[k].n++;
      if (ok) stat.byK[k].hit++;
      stat.byCat[catName][k].n++;
      if (ok) stat.byCat[catName][k].hit++;
    }
  }
}

const rate = (a, b) => (b ? Number((a / b).toFixed(4)) : null);

if (asJson) {
  const out = {
    at: new Date().toISOString(),
    bench: 'LoCoMo (snap-research/locomo, public release)',
    mode: withSem ? 'literal+semantic' : 'literal',
    dataPath,
    library: { samples: stat.samples, turns: stat.turns, questions: stat.questions, skippedAdversarial: stat.skippedAdversarial },
    recall: Object.fromEntries(KS.map((k) => [k, { n: stat.byK[k].n, hit: stat.byK[k].hit, rate: rate(stat.byK[k].hit, stat.byK[k].n) }])),
    byCategory: Object.fromEntries(Object.entries(stat.byCat).map(([c, v]) => [c, Object.fromEntries(KS.map((k) => [k, { n: v[k].n, hit: v[k].hit, rate: rate(v[k].hit, v[k].n) }]))]))
  };
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log(`LoCoMo 召回基准 · ${path.basename(dataPath)} · 门槛全关（只量排序） · 口径 ${withSem ? '字面+语义' : '纯字面'}`);
  console.log(`对话 ${stat.samples} 段 · 轮次 ${stat.turns} 条 · 计分问题 ${stat.questions}（跳过对抗 ${stat.skippedAdversarial}）`);
  for (const k of KS) {
    const r = rate(stat.byK[k].hit, stat.byK[k].n);
    console.log(`R@${k} = ${(r * 100).toFixed(1)}%（${stat.byK[k].hit}/${stat.byK[k].n}）`);
  }
  console.log('按类目：');
  for (const [c, v] of Object.entries(stat.byCat)) {
    const parts = KS.map((k) => `R@${k} ${((rate(v[k].hit, v[k].n) || 0) * 100).toFixed(1)}%（n=${v[k].n}）`);
    console.log(`  · ${c}: ${parts.join(' / ')}`);
  }
  console.log('\n说明：英文闲聊语料，不含技术排障；这是外部效度检查，不是线上效果。');
}

// 留痕（和 memory-bench / abs-bench 的写法一致）
try {
  const dir = path.resolve(HERE, '..', 'state', 'experience');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'locomo-bench.jsonl');
  fs.appendFileSync(f, JSON.stringify({
    at: Date.now(),
    samples: stat.samples,
    turns: stat.turns,
    questions: stat.questions,
    recall: Object.fromEntries(KS.map((k) => [k, rate(stat.byK[k].hit, stat.byK[k].n)]))
  }) + '\n', 'utf8');
  const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
  if (lines.length > 60) fs.writeFileSync(f, lines.slice(-60).join('\n') + '\n', 'utf8');
} catch { /* 记账失败不影响输出 */ }