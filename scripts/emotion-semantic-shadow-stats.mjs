#!/usr/bin/env node
// emotion-semantic-shadow-stats.mjs — 情绪事件语义影子统计（2026-11-27）
//
// 回答三个问题：
//   1. 词表在生产里都记了哪些情绪事件（rule 分布）
//   2. 词表 vs 语义的分歧在哪：
//        drop    = 词表记了、语义说没发生  → 误记候选（要收词表）
//        missing = 词表没记、语义说发生了  → 漏记候选（要补召回）
//   3. 影子有没有在烧预算/报错（used / skipped / errors）
//
// 用法：node scripts/emotion-semantic-shadow-stats.mjs [--days 1] [--json] [--limit 20]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROWS = path.join(ROOT, 'state', 'emotion-semantic-shadow.jsonl');
const STATE = path.join(ROOT, 'state', 'emotion-semantic-shadow-state.json');

const argOf = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const DAYS = Number(argOf('--days', '1')) || 1;
const LIMIT = Number(argOf('--limit', '20')) || 20;
const AS_JSON = process.argv.includes('--json');

if (!fs.existsSync(ROWS)) {
  console.log('[情绪·语义] 还没有影子流水：' + ROWS);
  console.log('[情绪·语义] 若已开启，检查 state/emotion-semantic-shadow-state.json 的 used/errors 与 bridge.log 的 [情绪·语义] 行。');
  process.exit(0);
}

const rows = fs.readFileSync(ROWS, 'utf8').split('\n').filter(Boolean)
  .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const cutoff = Date.now() - DAYS * 86400_000;
const recent = rows.filter((r) => Number(r.at) >= cutoff);

const rule = {};
const drop = {};
const missing = {};
const falseRecord = []; // 词表记了、语义说没发生
const missRecord = [];  // 词表没记、语义说发生了
let disagree = 0;

for (const r of recent) {
  for (const t of r.rule || []) rule[t] = (rule[t] || 0) + 1;
  for (const t of r.drop || []) { drop[t] = (drop[t] || 0) + 1; falseRecord.push(r); }
  for (const t of r.missing || []) { missing[t] = (missing[t] || 0) + 1; missRecord.push(r); }
  if (r.disagree) disagree += 1;
}

let counter = {};
try { counter = JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { }

const out = {
  windowDays: DAYS,
  rows: recent.length,
  totalRows: rows.length,
  rule,
  drop,
  missing,
  disagree,
  falseRecord: falseRecord.length,
  missRecord: missRecord.length,
  counter
};

if (AS_JSON) {
  console.log(JSON.stringify({
    ...out,
    falseRecordSamples: falseRecord.slice(0, LIMIT),
    missRecordSamples: missRecord.slice(0, LIMIT)
  }, null, 2));
  process.exit(0);
}

const dist = (m) => Object.entries(m).map(([k, v]) => k + ' ' + v).join(' · ') || '—';
console.log('[情绪·语义] 近 ' + DAYS + ' 天 ' + out.rows + ' 条（全部 ' + out.totalRows + ' 条）');
console.log('[情绪·语义] 词表事件分布：' + dist(rule));
console.log('[情绪·语义] 分歧 ' + disagree + ' 条｜误记候选（词表记了·语义否）' + out.falseRecord +
  ' 条｜漏记候选（语义认·词表没记）' + out.missRecord + ' 条');
console.log('[情绪·语义] 误记明细：' + dist(drop));
console.log('[情绪·语义] 漏记明细：' + dist(missing));
console.log('[情绪·语义] 预算计数：' + JSON.stringify(counter));

const show = (title, list) => {
  if (!list.length) return;
  console.log('');
  console.log('── ' + title + '（前 ' + Math.min(LIMIT, list.length) + ' 条）');
  for (const r of list.slice(0, LIMIT)) {
    const sem = (r.events || []).map((e) => e.type + '/' + e.target + '/' + e.framing).join(',') || '无';
    console.log('  [' + new Date(r.at).toLocaleTimeString() + '] ' + r.sender +
      '｜词表=' + ((r.rule || []).join('/') || '无') +
      '｜语义=' + sem +
      '｜丢=' + ((r.drop || []).join('/') || '—') +
      '｜漏=' + ((r.missing || []).join('/') || '—') +
      ' :: ' + String(r.text || '').slice(0, 60));
  }
};
show('误记候选', falseRecord);
show('漏记候选', missRecord);
