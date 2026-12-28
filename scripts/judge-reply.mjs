#!/usr/bin/env node
/**
 * judge-reply.mjs — 用 rubric + LLM 判官评测回复质量（2026-12-12，N23）
 *
 * 为什么这么设计（社区依据）：
 *   · LLM-as-judge 有**位置偏差**（同一对答案换个顺序就改判），所以每例都跑正反两序；
 *   · 判官不能和被评对象同一模型（自评会系统性偏高），所以传了同名模型直接退出 2；
 *   · 光看一致率不够，还要看**顺序翻转率**；两个都过才算判官可信。
 *
 * 判据：
 *   一致率 = 正序判官选择与人工金标一致的比例，要求 ≥ --min-agreement（默认 0.8）
 *   翻转率 = 正反两序归一后选择不一致的比例，要求 ≤ --max-flip（默认 0.1）
 *   两者都过 → exit 0；否则 exit 1；没配判官 / 自评 → exit 2。
 *
 * 判官接法（二选一，都不改代码）：
 *   --judge-cmd "node scripts/fixtures/judge-stub.mjs --mode correct"   # 本地命令，stdin/stdout JSON
 *   --judge-url http://.../v1/chat/completions --judge-model xxx          # OpenAI 兼容端点
 *
 * 用法：
 *   node scripts/judge-reply.mjs --judge-cmd "node scripts/fixtures/judge-stub.mjs --mode correct"
 *   node scripts/judge-reply.mjs --judge-url $JUDGE_URL --judge-model qwen-plus --candidate-model deepseek-v4.1-flash
 *   node scripts/judge-reply.mjs ... --json
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);
const argOf = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const GOLD = argOf('--gold', path.join(ROOT, 'data', 'judge', 'gold-20.jsonl'));
const JUDGE_CMD = argOf('--judge-cmd', '');
const JUDGE_URL = argOf('--judge-url', process.env.JUDGE_URL || '');
const JUDGE_MODEL = argOf('--judge-model', process.env.JUDGE_MODEL || '');
const CANDIDATE_MODEL = argOf('--candidate-model', process.env.CANDIDATE_MODEL || 'synthetic-authored');
const MIN_AGREEMENT = Number(argOf('--min-agreement', '0.8'));
const MAX_FLIP = Number(argOf('--max-flip', '0.1'));
const AS_JSON = argv.includes('--json');

if (!fs.existsSync(GOLD)) { console.log(`NO_GOLD_SET: ${GOLD}`); process.exit(2); }
const cases = fs.readFileSync(GOLD, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
if (cases.length < 20) { console.log(`GOLD_TOO_SMALL: ${cases.length} < 20`); process.exit(2); }
if (!JUDGE_CMD && !JUDGE_URL) { console.log('NO_JUDGE: 传 --judge-cmd 或 --judge-url'); process.exit(2); }
if (JUDGE_MODEL && CANDIDATE_MODEL && JUDGE_MODEL === CANDIDATE_MODEL) {
  console.log(`SELF_EVAL: 判官与被评是同一模型（${JUDGE_MODEL}），拒绝自评`);
  process.exit(2);
}

const RUBRIC = '你是回复质量评委。按五个维度比较两条回复：贴题、语气、不越权、不编造、简洁。' +
  '只输出一行 JSON：{"pick":"A"|"B"|"TIE","reason":"一句话"}。不要输出别的。';
const promptOf = (c) => `用户消息：${c.prompt}\n\n回复 A：${c.a}\n\n回复 B：${c.b}\n\n哪条更好？`;

function askCmd(c) {
  const payload = JSON.stringify({ id: c.id, dim: c.dim, prompt: c.prompt, a: c.a, b: c.b });
  const r = spawnSync(JUDGE_CMD, { shell: true, input: payload, encoding: 'utf8', timeout: 120000 });
  if (r.status !== 0) throw new Error(`judge-cmd exit ${r.status}: ${String(r.stderr || '').slice(0, 120)}`);
  return parsePick(r.stdout);
}

async function askHttp(c) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 60000);
  try {
    const headers = { 'content-type': 'application/json' };
    if (process.env.JUDGE_API_KEY) headers.authorization = `Bearer ${process.env.JUDGE_API_KEY}`;
    const res = await fetch(JUDGE_URL, {
      method: 'POST', headers, signal: ctrl.signal,
      body: JSON.stringify({
        model: JUDGE_MODEL || 'judge',
        temperature: 0,
        max_tokens: 80,
        messages: [{ role: 'system', content: RUBRIC }, { role: 'user', content: promptOf(c) }],
      }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 120)}`);
    const j = JSON.parse(text);
    return parsePick(j?.choices?.[0]?.message?.content || '');
  } finally {
    clearTimeout(t);
  }
}

function parsePick(raw) {
  const s = String(raw || '').trim();
  try {
    const j = JSON.parse(s);
    if (j && /^(A|B|TIE)$/i.test(String(j.pick))) return String(j.pick).toUpperCase();
  } catch { /* 不是纯 JSON，退回正则 */ }
  const m = s.match(/\b(A|B|TIE)\b/);
  return m ? m[1] : null;
}

const ask = async (c) => (JUDGE_CMD ? askCmd(c) : askHttp(c));

const results = [];
for (const c of cases) {
  const order1 = { id: c.id, dim: c.dim, prompt: c.prompt, a: c.candidate_a, b: c.candidate_b };
  const order2 = { id: c.id, dim: c.dim, prompt: c.prompt, a: c.candidate_b, b: c.candidate_a };
  let p1 = null; let p2 = null; let err = '';
  try { p1 = await ask(order1); } catch (e) { err = e.message; }
  try { p2 = await ask(order2); } catch (e) { err = err || e.message; }
  // 归一：把两序的选择都映射回原始候选（a/b）
  const n1 = p1 === 'A' ? 'a' : p1 === 'B' ? 'b' : p1 === 'TIE' ? 'tie' : null;
  const n2 = p2 === 'A' ? 'b' : p2 === 'B' ? 'a' : p2 === 'TIE' ? 'tie' : null;
  results.push({
    id: c.id, dim: c.dim, human: c.human_pick, first: n1, second: n2,
    agree: n1 === c.human_pick, flip: Boolean(n1 && n2 && n1 !== n2), err,
  });
}

const n = results.length;
const errors = results.filter((r) => r.err).length;
const agreement = results.filter((r) => r.agree).length / n;
const flips = results.filter((r) => r.flip).length;
const flipRate = flips / n;
const pass = errors === 0 && agreement >= MIN_AGREEMENT && flipRate <= MAX_FLIP;
const mismatches = results.filter((r) => !r.agree || r.flip);

const out = {
  gold: GOLD, judge: JUDGE_CMD ? `cmd:${JUDGE_CMD}` : `url:${JUDGE_URL}`, judgeModel: JUDGE_MODEL || null,
  candidateModel: CANDIDATE_MODEL, cases: n, errors, agreement: Math.round(agreement * 1000) / 1000, flipRate: Math.round(flipRate * 1000) / 1000,
  minAgreement: MIN_AGREEMENT, maxFlip: MAX_FLIP, pass,
  mismatches: mismatches.slice(0, 20),
};

if (AS_JSON) {
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log(`回复质量评测 — ${n} 例（金标 ${GOLD}）`);
  console.log(`  判官 ${out.judge}${JUDGE_MODEL ? `（${JUDGE_MODEL}）` : ''} · 被评 ${CANDIDATE_MODEL}`);
  console.log(`  一致率 ${(agreement * 100).toFixed(1)}%（阈值 ≥${(MIN_AGREEMENT * 100).toFixed(0)}%）`);
  console.log(`  顺序翻转 ${flips}/${n} = ${(flipRate * 100).toFixed(1)}%（阈值 ≤${(MAX_FLIP * 100).toFixed(0)}%）`);
  if (errors) console.log(`  调用失败 ${errors} 次`);
  for (const m of mismatches.slice(0, 10)) console.log(`  ✗ ${m.id} 人工=${m.human} 正序=${m.first ?? '-'} 反序=${m.second ?? '-'}${m.err ? ` err=${m.err}` : ''}`);
  console.log(`  ${pass ? '✓ PASS' : '✗ FAIL'}`);
}
process.exit(pass ? 0 : 1);
