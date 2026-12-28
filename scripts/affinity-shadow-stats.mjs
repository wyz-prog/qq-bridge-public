#!/usr/bin/env node
// affinity-shadow-stats.mjs — 影子模式实况统计（2026-11-26）
//
// 回答三个问题：
//   1. 生产真实流量上，语义判定的标签分布长什么样（playful/other/praise/attack/self/null 各多少）
//   2. 词表与语义**分歧**多少条——分歧里「词表判骂但语义说不是」＝误扣候选（要修词表）
//      「语义判骂但词表没判」＝漏记候选（要补召回）
//   3. 影子判定有没有在烧预算/报错（used / skipped / errors）
//
// 用法：node scripts/affinity-shadow-stats.mjs [--days 1] [--json] [--limit 20]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROWS = path.join(ROOT, 'state', 'affinity-semantic-shadow.jsonl');
const STATE = path.join(ROOT, 'state', 'affinity-shadow-state.json');

const argOf = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const DAYS = Number(argOf('--days', '1')) || 1;
const LIMIT = Number(argOf('--limit', '20')) || 20;
const AS_JSON = process.argv.includes('--json');

if (!fs.existsSync(ROWS)) {
  console.log('[影子] 还没有影子流水：' + ROWS);
  console.log('[影子] 若已开启，检查 state/affinity-shadow-state.json 的 used/errors 与 bridge.log 的 [影子] 行。');
  process.exit(0);
}
const rows = fs.readFileSync(ROWS, 'utf8').split('\n').filter(Boolean)
  .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const cutoff = Date.now() - DAYS * 86400_000;
const recent = rows.filter((r) => Number(r.at) >= cutoff);

const labels = {};
let disagree = 0;
const falseCharge = [];   // 词表判骂、语义不判 → 误扣候选
const missCharge = [];    // 语义判骂、词表没判 → 漏记候选
for (const r of recent) {
  const k = String(r.label || 'null');
  labels[k] = (labels[k] || 0) + 1;
  const semAttack = r.label === 'attack' && r.target === 'her';
  const wordAttack = !!(r.word && r.word.attack);
  if (r.disagree) disagree += 1;
  if (wordAttack && !semAttack) falseCharge.push(r);
  if (!wordAttack && semAttack) missCharge.push(r);
}
let counter = {};
try { counter = JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { }

const out = {
  windowDays: DAYS,
  rows: recent.length,
  totalRows: rows.length,
  labels,
  disagree,
  falseCharge: falseCharge.length,
  missCharge: missCharge.length,
  counter
};

if (AS_JSON) {
  console.log(JSON.stringify({ ...out, falseChargeSamples: falseCharge.slice(0, LIMIT), missChargeSamples: missCharge.slice(0, LIMIT) }, null, 2));
  process.exit(0);
}

console.log('[影子] 近 ' + DAYS + ' 天 ' + out.rows + ' 条（全部 ' + out.totalRows + ' 条）');
console.log('[影子] 标签分布：' + (Object.entries(labels).map(([k, v]) => k + ' ' + v).join(' · ') || '—'));
console.log('[影子] 与词表分歧 ' + disagree + ' 条｜误扣候选（词表判骂·语义不判）' + out.falseCharge +
  ' 条｜漏记候选（语义判骂·词表没判）' + out.missCharge + ' 条');
console.log('[影子] 预算计数：' + JSON.stringify(counter));
const show = (title, list) => {
  if (!list.length) return;
  console.log('');
  console.log('── ' + title + '（前 ' + Math.min(LIMIT, list.length) + ' 条）');
  for (const r of list.slice(0, LIMIT)) {
    console.log('  [' + new Date(r.at).toLocaleTimeString() + '] ' + r.sender + '｜语义=' + r.label + '/' + r.target +
      '（' + r.method + '）｜词表=' + ((r.word && r.word.types || []).join('/') || '未判') + ' :: ' + String(r.text || '').slice(0, 60));
  }
};
show('误扣候选', falseCharge);
show('漏记候选', missCharge);
