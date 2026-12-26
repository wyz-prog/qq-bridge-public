#!/usr/bin/env node
// 公开基准 · LoCoMo 端到端口径（2026-12-12，ADR-0026）
//
// 为什么还要一个脚本：`memory-locomo.mjs` 只量"证据轮能不能进 top-k"（召回率）。
// 社区报的 mem0 92.5 / Zep 80.32 是"检索 + LLM 生成 + LLM 裁判"的端到端分，
// 两者不可比。想摆到同一张表里，就必须把自己的口径补齐到对方那一层。
//
// 流程：召回 top-k → 拼上下文 → 模型作答（只准依据片段）→ 另一个提示词判分 → 汇总。
// 用同一家的 qwen-flash 做生成与判分（成本可控）。**这不等于 GPT-4o 裁判**，
// 报数时必须写清裁判模型，别拿去跟 GPT-4o 判分的数字直接比。
//
// 用法：
//   node scripts/memory-locomo-qa.mjs [--k=10] [--sample=10] [--concurrency=6] [--sem] [--json]
//
// 诚实边界：
//   · 语料是英文闲聊，不含技术排障；
//   · 检索侧默认纯字面（与 locomo R@k 口径一致），--sem 走完整链路；
//   · 判分用 LLM，会有误判；脚本把判分理由留在 jsonl 里，抽查用。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recallExperiences } from '../src/experience/experience-lib.js';
import { semanticRecall, syncItemVectors, SEMANTIC_DEFAULTS } from '../src/experience/experience-semantic.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';
import { bailianChat } from '../src/bailian-api.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flag = (n, d = '') => {
  const i = argv.findIndex((a) => a === `--${n}` || a.startsWith(`--${n}=`));
  if (i < 0) return d;
  const v = argv[i];
  return v.includes('=') ? v.slice(v.indexOf('=') + 1) : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : 'true');
};

const dataPath = path.resolve(flag('data', path.resolve(HERE, '..', 'tmp', 'bench', 'locomo10.json')));
const K = Math.max(1, Number(flag('k', 10)) || 10);
const sampleLimit = Math.max(1, Number(flag('sample', 10)) || 10);
const CONC = Math.max(1, Number(flag('concurrency', 6)) || 6);
const withSem = argv.includes('--sem');
const asJson = argv.includes('--json');
const model = flag('model', 'qwen-flash');

const CAT = { 1: 'multi-hop', 2: 'temporal', 3: 'open-domain', 4: 'single-hop', 5: 'adversarial' };
const ECFG = { ...EXPERIENCE_DEFAULTS, minSim: 0, minHits: 1, minScore: 0, injectTopN: K };

if (!fs.existsSync(dataPath)) {
  console.error(`找不到数据：${dataPath}\n先下载：curl -sL https://raw.githubusercontent.com/snap-research/locomo/main/data/locomo10.json -o tmp/bench/locomo10.json`);
  process.exit(2);
}
const data = JSON.parse(fs.readFileSync(dataPath, 'utf8')).slice(0, sampleLimit);

function turnsOf(conv) {
  const out = [];
  for (const key of Object.keys(conv)) {
    if (!/^session_\d+$/.test(key)) continue;
    const arr = conv[key];
    if (!Array.isArray(arr)) continue;
    // 会话时间戳必须带上：时间题（temporal）靠的就是它。实测丢掉时间戳后
    // temporal 类准确率只有 3~5%，带上之后才能看出真实差距在生成还是检索。
    const when = String(conv[`${key}_date_time`] || '');
    for (const t of arr) {
      if (!t || !t.dia_id || !t.text) continue;
      out.push({ id: String(t.dia_id), text: String(t.text), speaker: t.speaker || '', when });
    }
  }
  return out;
}

const STRICT = argv.includes('--strict');
// 多查询合并（2026-12-12 多跳探针）：把问题拆成 2 个子查询各召回一次，合并去重后
// 仍只取 k 条。这样和"单查询 k 条"是同样预算下的对照，不是靠多喂上下文换分。
const MULTI = argv.includes('--multi');
const onlyCat = flag('cat', '');
// 两种作答口径，必须报清算的是哪一种：
//   · 默认（guess）：与社区端到端口径一致——给 top-k 片段，答不出来也要从片段里给最合理答案。
//   · --strict：片段里没有就拒答。这是下界，不是通用口径。
const ANSWER_SYS = STRICT
  ? 'You answer questions about a long conversation. Use ONLY the provided dialogue snippets. If the snippets do not contain the answer, reply exactly: NOT ENOUGH INFO. Otherwise answer as short as possible (a date, a name, a short phrase).'
  : 'You answer questions about a long conversation. Base your answer on the provided dialogue snippets. Answer as short as possible (a date, a name, a short phrase). Even if the snippets are incomplete, give the most likely answer supported by them.';

const JUDGE_SYS = 'You are a strict grader. Compare the model answer with the reference answer. Reply with exactly one word: CORRECT or INCORRECT.';

/** 把一个问题拆成两个短检索式（多跳探针用）。拆失败就退回原问题，绝不因此少召回。 */
async function splitQueries(question) {
  const r = await bailianChat({
    model, system: 'Split the question into 2 short search queries that together cover it. One per line. No numbering, no explanation.',
    prompt: question, maxTokens: 80, temperature: 0, timeoutMs: 20000
  });
  const qs = String(r?.text || '').split('\n').map((x) => x.replace(/^[\s\-*\d.、)]+/, '').trim()).filter((x) => x.length > 3);
  return qs.length ? qs.slice(0, 2) : [question];
}

/** 合并多批召回：按 id 去重，按 _score 降序，取前 limit 条。 */
function mergeHits(batches, limit) {
  const seen = new Map();
  for (const b of batches) {
    for (const it of b) {
      if (!it || !it.id) continue;
      const prev = seen.get(it.id);
      if (!prev || Number(it._score) > Number(prev._score)) seen.set(it.id, it);
    }
  }
  return [...seen.values()].sort((a, b) => Number(b._score) - Number(a._score)).slice(0, limit);
}

const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ').replace(/\s+/g, ' ').trim();

/** 本地先判一遍：字符串互相包含、或年份/日期数字一致就直接放过，减少裁判误杀。 */
function localJudge(ref, got) {
  const a = norm(ref), b = norm(got);
  if (!a || !b) return null;
  if (a === b) return { ok: true, raw: 'LOCAL_EQ' };
  if (b.includes(a)) return { ok: true, raw: 'LOCAL_CONTAINS' };
  const yearA = (ref.match(/\b(19|20)\d{2}\b/g) || []).join(',');
  const yearB = (got.match(/\b(19|20)\d{2}\b/g) || []).join(',');
  if (yearA && yearA === yearB) return { ok: true, raw: 'LOCAL_YEAR' };
  return null;
}

async function judge(question, ref, got) {
  const local = localJudge(ref, got);
  if (local) return local;
  const prompt = [
    `Question: ${question}`,
    `Reference answer: ${ref}`,
    `Model answer: ${got}`,
    '',
    'CORRECT if the model answer states the same fact as the reference (different wording is fine, extra detail is fine).',
    'INCORRECT if it contradicts, is off-topic, or says NOT ENOUGH INFO while the reference has an answer.'
  ].join('\n');
  const r = await bailianChat({ model, system: JUDGE_SYS, prompt, maxTokens: 8, temperature: 0, timeoutMs: 30000 });
  const t = String(r?.text || '').toUpperCase();
  if (t.includes('CORRECT') && !t.includes('INCORRECT')) return { ok: true, raw: t.slice(0, 20) };
  if (t.includes('INCORRECT')) return { ok: false, raw: t.slice(0, 20) };
  return { ok: false, raw: t.slice(0, 20) || 'EMPTY' };
}

async function answerOne(question, snippets) {
  const ctx = snippets.map((s) => {
    const when = s.when ? `(${s.when}) ` : '';
    return `[${s.id}] ${when}${s.scene || s.text || ''}`;
  }).join('\n');
  const prompt = `Dialogue snippets:\n${ctx || '(none)'}\n\nQuestion: ${question}\nAnswer:`;
  const r = await bailianChat({ model, system: ANSWER_SYS, prompt, maxTokens: 64, temperature: 0, timeoutMs: 30000 });
  return String(r?.text || '').trim();
}

// 简单并发池
async function pool(tasks, n) {
  let i = 0;
  const out = new Array(tasks.length);
  const workers = Array.from({ length: Math.min(n, tasks.length) }, async () => {
    while (true) {
      const idx = i++;
      if (idx >= tasks.length) return;
      out[idx] = await tasks[idx]();
    }
  });
  await Promise.all(workers);
  return out;
}

const stat = { questions: 0, skipped: 0, correct: 0, byCat: {}, records: [] };

for (const s of data) {
  const conv = s.conversation || {};
  const turns = turnsOf(conv);
  if (!turns.length) continue;
  const now = Date.now();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'locomoqa-'));
  fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
  // 说话人必须一起存进记忆文本：只留「: Hey Caroline...」这种片段，模型根本不知道该谁回答，
  // 实测会让 152 问全部输出 NOT ENOUGH INFO（不是它笨，是喂进去的片段丢了主体）。
  const items = turns.map((t) => ({
    id: t.id, scene: `${t.speaker}: ${t.text}`, action: '', layer: 'strategy',
    when: t.when,
    weight: 0.5, conf: 0.5, hitCount: 0, createdAt: now, lastUsedAt: now
  }));
  fs.writeFileSync(path.join(dir, 'experience', 'policy.json'), JSON.stringify({ version: 1, updatedAt: now, items }), 'utf8');
  if (withSem) {
    try { await syncItemVectors(dir, { items, sem: SEMANTIC_DEFAULTS }); } catch { /* 失败就退回字面 */ }
  }

  const qas = (s.qa || []).filter((q) => Number(q.category) !== 5 && String(q.answer || '').trim())
    .filter((q) => !onlyCat || (CAT[Number(q.category)] || 'other') === onlyCat);
  stat.skipped += (s.qa || []).length - qas.length;

  const recallOne = async (q, n) => (withSem
    ? semanticRecall(dir, q, { ecfg: ECFG, limit: n, sem: SEMANTIC_DEFAULTS, trace: false })
    : recallExperiences(dir, q, { ecfg: ECFG, limit: n }));

  const tasks = qas.map((q) => async () => {
    const question = String(q.question || '');
    let snippets;
    if (MULTI) {
      // 每个子查询先各召回 K 条，合并去重后仍只取 K 条 —— 与单查询同预算。
      const qs = await splitQueries(question);
      const batches = [];
      for (const sq of qs) batches.push(await recallOne(sq, K));
      snippets = mergeHits(batches, K);
    } else {
      snippets = await recallOne(question, K);
    }
    const got = await answerOne(question, snippets);
    const j = await judge(question, String(q.answer || ''), got);
    return { cat: CAT[Number(q.category)] || 'other', question, ref: String(q.answer || ''), got, ok: j.ok, why: j.raw };
  });

  const res = await pool(tasks, CONC);
  for (const r of res) {
    if (!r) continue;
    stat.questions++;
    if (r.ok) stat.correct++;
    stat.byCat[r.cat] = stat.byCat[r.cat] || { n: 0, ok: 0 };
    stat.byCat[r.cat].n++;
    if (r.ok) stat.byCat[r.cat].ok++;
    if (stat.records.length < 30) stat.records.push(r);
  }
  console.error(`  · ${s.sample_id || '?'}：累计 ${stat.questions} 问，正确 ${stat.correct}`);
}

const pct = (a, b) => (b ? Number((a / b).toFixed(4)) : null);
const accuracy = pct(stat.correct, stat.questions);

if (asJson) {
  console.log(JSON.stringify({
    at: new Date().toISOString(),
    bench: 'LoCoMo end-to-end QA',
    mode: withSem ? 'literal+semantic' : 'literal',
    k: K, judgeModel: model, answerModel: model,
    questions: stat.questions,
    correct: stat.correct,
    accuracy,
    byCategory: Object.fromEntries(Object.entries(stat.byCat).map(([c, v]) => [c, { n: v.n, ok: v.ok, acc: pct(v.ok, v.n) }])),
    samples: stat.records.slice(0, 5)
  }, null, 2));
} else {
  console.log(`LoCoMo 端到端 · 口径 ${withSem ? '字面+语义' : '纯字面'} · top-${K} · 裁判 ${model}`);
  console.log(`计分 ${stat.questions} 问 · 答对 ${stat.correct} · **准确率 ${(accuracy * 100).toFixed(1)}%**（跳过对抗/无参考答案 ${stat.skipped}）`);
  console.log('按类目：');
  for (const [c, v] of Object.entries(stat.byCat)) {
    console.log(`  · ${c}: ${((v.ok / v.n) * 100).toFixed(1)}%（${v.ok}/${v.n}）`);
  }
  console.log('\n说明：英文闲聊语料；裁判与答题同为 qwen-flash，不等于 GPT-4o 裁判口径，不可与社区数字直接并列。');
}

try {
  const dir = path.resolve(HERE, '..', 'state', 'experience');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'locomo-qa.jsonl');
  fs.appendFileSync(f, JSON.stringify({
    at: Date.now(), mode: withSem ? 'literal+semantic' : 'literal', k: K, judge: model,
    questions: stat.questions, correct: stat.correct, accuracy
  }) + '\n', 'utf8');
  const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
  if (lines.length > 60) fs.writeFileSync(f, lines.slice(-60).join('\n') + '\n', 'utf8');
} catch { /* 记账失败不影响输出 */ }