#!/usr/bin/env node
// arbitrate-history-attacks.mjs — 历史扣分逐条语义仲裁（2026-11-26）
//
// 为什么要有：词表规则在真实群聊里错得离谱（实测「豆包那张嘴见谁都判肥胖」也算骂她）。
// 洗历史账不能靠"把旧扣分按新词表再过一遍"——那只是换一把同样钝的刀。
// 这里用与评测集同一套方法重判每一条历史攻击候选：**双模型交叉（qwen-plus + deepseek-v4.1-flash），
// 两边都判 attack 且指向 her 才算数**；分歧留给人工仲裁（输出清单）。
//
// 候选召回：旧规则(P0 前备份)判的攻击 ∪ 新词表判的攻击 ∪ 两种规则判的哄。
// 召回率不足是已知取舍：宁可漏记不可误记（项目口径）。
//
// 用法：node scripts/arbitrate-history-attacks.mjs [--limit N] [--resume]
// 产出：data/affinity-eval/history-arbitration.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyMessage as classifyNew } from '../src/affinity/affinity-lib.js';
import { classifyMessage as classifyOld } from './_oldrules/affinity-lib.js';
import { createAffinitySemanticJudge } from '../src/affinity/affinity-semantic.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CORPUS = path.join(ROOT, 'data', 'affinity-eval', 'corpus-raw.jsonl');
const LEDGER = path.join(ROOT, 'state', 'affinity.json');
const INDEX = path.join(ROOT, 'data', 'affinity-eval', 'sample-index.json');
const OUT = path.join(ROOT, 'data', 'affinity-eval', 'history-arbitration.json');
const LEGACY_CONV = 'group:<group-id>';

const argOf = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const LIMIT = Number(argOf('--limit', '0')) || 0;

const rows = fs.readFileSync(CORPUS, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean)
  .sort((a, b) => (Number(a.eventTs) || 0) - (Number(b.eventTs) || 0));
const ledger = JSON.parse(fs.readFileSync(LEDGER, 'utf8')).people || {};
const index = JSON.parse(fs.readFileSync(INDEX, 'utf8'));

// ── 候选 + 上下文 ────────────────────────────────────────────────────────
const convRows = new Map();
for (const r of rows) {
  const c = String(r.conv || '').trim() || LEGACY_CONV;
  if (!convRows.has(c)) convRows.set(c, []);
  convRows.get(c).push(r);
}
const candidates = [];
for (const r of rows) {
  const conv = String(r.conv || '').trim();
  const key = conv || LEGACY_CONV;
  const id = key + '::' + r.sender;
  if (!ledger[id]) continue;                       // 没进过账本的人不参与洗账
  const o = classifyOld(r.text);
  const n = classifyNew(r.text);
  const isAttack = o.attack || n.attack;
  const isKind = o.kind || n.kind;
  if (!isAttack && !isKind) continue;
  const siblings = convRows.get(key) || [];
  const pos = siblings.indexOf(r);
  const prev = siblings.slice(Math.max(0, pos - 2), pos).map((p) => ({ text: p.text }));
  candidates.push({
    id: key + '::' + r.sender + '#' + r.seq,
    key, sender: r.sender, seq: r.seq,
    legacy: !conv,
    at: Number(r.eventTs) || 0,
    text: String(r.text || '').replace(/\s+/g, ' ').slice(0, 300),
    old: { attack: !!o.attack, dirty: !!o.dirty, types: o.types || [], kind: !!o.kind },
    neu: { attack: !!n.attack, dirty: !!n.dirty, types: n.types || [], kind: !!n.kind },
    prev
  });
}

// ── 已有的仲裁结果（续跑） ────────────────────────────────────────────────
let saved = { version: 1, builtAt: Date.now(), items: [] };
if (fs.existsSync(OUT)) { try { saved = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch {} }
// 任一模型判不出（label 为 null，deepseek 偶发正文为空）→ 这次结果作废，重判。
const done = new Map((saved.items || []).filter((it) => it?.a?.label && it?.b?.label).map((it) => [it.id, it]));
const todo = candidates.filter((c) => !done.has(c.id));
const list = LIMIT ? todo.slice(0, LIMIT) : todo;
console.log('[仲裁] 候选 ' + candidates.length + ' 条｜已判 ' + done.size + '｜本次待判 ' + list.length);

const MODELS = ['qwen-plus', 'deepseek-v4.1-flash'];
const judgeA = createAffinitySemanticJudge({ index, config: { enabled: true, llmModel: MODELS[0], llmMaxTokens: 800 } });
const judgeB = createAffinitySemanticJudge({ index, config: { enabled: true, llmModel: MODELS[1], llmMaxTokens: 800 } });

let n = 0;
for (const c of list) {
  const a = await judgeA.judge(c.text, { prev: c.prev });
  const b = await judgeB.judge(c.text, { prev: c.prev });
  const isAttack = (x) => x && x.label === 'attack' && x.target === 'her';
  const consensus = isAttack(a) && isAttack(b);
  const item = {
    id: c.id, key: c.key, sender: c.sender, seq: c.seq, legacy: c.legacy, at: c.at, text: c.text,
    old: c.old, neu: c.neu,
    a: { label: a.label, target: a.target, method: a.method, reason: a.reason || '', sim: a.confidence ?? a.sim },
    b: { label: b.label, target: b.target, method: b.method, reason: b.reason || '', sim: b.confidence ?? b.sim },
    consensus
  };
  done.set(c.id, item);
  saved.items = Array.from(done.values());
  saved.builtAt = Date.now();
  fs.writeFileSync(OUT, JSON.stringify(saved, null, 2), 'utf8');
  n += 1;
  console.log('[' + n + '/' + list.length + '] ' + c.sender + (c.legacy ? '(旧格式)' : '') + ' A=' + (a.label || 'null') + '/' + (a.target || '-') + ' B=' + (b.label || 'null') + '/' + (b.target || '-') + ' 共识=' + (consensus ? '攻击' : '非攻击') + ' :: ' + c.text.slice(0, 60));
}

// ── 汇总 ──────────────────────────────────────────────────────────────────
const items = Array.from(done.values());
const attackIds = new Set(items.filter((i) => i.consensus).map((i) => i.id));
const disagree = items.filter((i) => !i.consensus && ((i.a.label === 'attack' || i.b.label === 'attack') || i.a.label === null || i.b.label === null));
console.log('');
console.log('[仲裁] 合计 ' + items.length + ' 条｜判为真攻击 ' + attackIds.size + ' 条｜需人工仲裁 ' + disagree.length + ' 条');
console.log('[仲裁] 输出：' + OUT);
