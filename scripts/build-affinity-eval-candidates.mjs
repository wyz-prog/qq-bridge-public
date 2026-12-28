#!/usr/bin/env node
// 好感度评测集候选构建（2026-11-26）
//
// 三件事：
//  ① 语料：真实入站消息（build-affinity-corpus.mjs 抽的 248 条）。
//  ② 补边界样本：旧规则只判出 6 条攻击，其中 5 条是误判 → 真骂被漏掉的样本必须挖出来，
//     否则评测集全是中性，测不出漏判。做法：只要句子里出现过任何骂词/夸词（不管
//     旧规则判没判成），都收进候选池，交给标注环节人工/LLM 定性。
//  ③ 带上下文：标注要能判「他/她/这」指代 → 每条附前 1~2 条同序列消息。
import fs from 'node:fs';
import path from 'node:path';
import { ROAST_TYPES } from '../src/roast-lib.js';
import { KINDNESS_TYPES } from '../src/affinity/affinity-lib.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\//, ''), '..');
const IN = path.join(ROOT, 'data', 'affinity-eval', 'corpus-raw.jsonl');
const OUT = path.join(ROOT, 'data', 'affinity-eval', 'eval-candidates.jsonl');

const rows = fs.existsSync(IN)
  ? fs.readFileSync(IN, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean)
  : [];
if (!rows.length) { console.log('NO_CORPUS'); process.exit(1); }

const ALL_WORDS = Array.from(new Set([
  ...ROAST_TYPES.flatMap((t) => t.keys || []),
  ...KINDNESS_TYPES.flatMap((t) => t.keys || [])
])).map((w) => String(w).toLowerCase());

// 按 seq 排序，前一条 = 上下文
const sorted = rows.slice().sort((a, b) => (a.seq || 0) - (b.seq || 0));
const out = [];
for (let i = 0; i < sorted.length; i += 1) {
  const r = sorted[i];
  const s = String(r.text || '').toLowerCase();
  const hit = ALL_WORDS.filter((w) => w && s.includes(w));
  const isCandidate = hit.length > 0 || r.aim === '你';
  if (!isCandidate) continue;
  const prev = sorted.slice(Math.max(0, i - 3), i).filter((x) => x.messageId !== r.messageId).slice(-2);
  out.push({
    id: 'c' + String(out.length + 1).padStart(3, '0'),
    seq: r.seq,
    sender: r.sender,
    text: r.text,
    aim: r.aim || '',
    at: r.at || '',
    eventTs: r.eventTs,
    hitWords: hit.slice(0, 6),
    prev: prev.map((p) => ({ sender: p.sender, text: String(p.text || '').slice(0, 120) }))
  });
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, out.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
console.log('corpus=' + rows.length + ' candidates=' + out.length + ' -> ' + OUT);
console.log('withHit=' + out.filter((r) => r.hitWords.length).length + ' aimOnly=' + out.filter((r) => !r.hitWords.length && r.aim === '你').length);
