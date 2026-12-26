#!/usr/bin/env node
// 好感度判定基线分析（2026-11-26）：用现行词表规则跑真实语料，产出误判候选清单。
// 用途：① 给「三次 fat 误扣」定性  ② 建评测集的 baseline 对照  ③ 改规则后复跑看差异。
import fs from 'node:fs';
import path from 'node:path';
import { classifyMessage } from '../src/affinity/affinity-lib.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\//, ''), '..');
const IN = process.argv[2] || path.join(ROOT, 'data', 'affinity-eval', 'corpus-raw.jsonl');
const OUT = process.argv[3] || path.join(ROOT, 'data', 'affinity-eval', 'corpus-baseline.jsonl');

const rows = fs.existsSync(IN)
  ? fs.readFileSync(IN, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean)
  : [];
if (!rows.length) { console.log('NO_CORPUS'); process.exit(1); }

const out = [];
const byType = new Map();
let atk = 0, kind = 0, neutral = 0;
for (const r of rows) {
  const v = classifyMessage(r.text);
  if (v.attack) { atk += 1; for (const t of v.types) byType.set(t, (byType.get(t) || 0) + 1); }
  else if (v.kind) kind += 1;
  else neutral += 1;
  out.push({ ...r, verdict: { attack: v.attack, dirty: v.dirty, types: v.types, kind: v.kind, kindKinds: v.kindKinds } });
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, out.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

const fmtTs = (ts) => { const d = new Date(ts); const p = (n) => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth()+1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()); };
console.log('total=' + rows.length + ' attack=' + atk + ' kind=' + kind + ' neutral=' + neutral);
console.log('byType=' + Array.from(byType.entries()).sort((a,b)=>b[1]-a[1]).map(([k,v])=>k+':'+v).join(' '));
console.log('--- 判为攻击的全部句子（逐条待人工定性）---');
for (const r of out.filter((x) => x.verdict.attack)) {
  console.log(fmtTs(r.eventTs) + ' | ' + r.sender + ' | ' + r.verdict.types.join('/') + (r.verdict.dirty ? '(脏)' : '') + ' | aim=' + (r.aim || '-') + ' | ' + r.text.replace(/\n/g, ' '));
}
