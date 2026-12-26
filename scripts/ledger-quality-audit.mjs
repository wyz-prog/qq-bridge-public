#!/usr/bin/env node
// 账本数据质量只读审计（2026-12-14 夜）
//
// 为什么：日检/周报这一票定时任务每天都在往 state/experience 里写账本，
// 但没有任何东西审"账本本身写得对不对"——坏行、字段缺失、未来时间戳、
// 整行重复、时间乱序，都会让面板读数失真（比如"命中 10 轮"里含 3 条坏行）。
// 本脚本只读、不修；输出一行一个文件，坏行只报位置不贴正文（账本可能含对话片段）。
//
// 用法：node scripts/ledger-quality-audit.mjs [--state=state] [--json]
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const flag = (n, d) => {
  const hit = argv.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : d;
};
const stateDir = path.resolve(ROOT, flag('state', 'state'));
const asJson = argv.includes('--json');
const dir = path.join(stateDir, 'experience');

// 每个账本的"必须有的字段"（宽松：只列一眼能判对错的）
const REQUIRED = {
  'inject-stats.jsonl': ['at'],
  'write-clash.jsonl': ['at', 'newId', 'hitId', 'sim'],
  'revival.jsonl': ['at', 'n'],
  'episodes.jsonl': ['id', 'at', 'source'],
  'recall-use.jsonl': ['k', 'at'],
  'recall.jsonl': ['at'],
  'usage.jsonl': ['at'],
  'history.jsonl': ['at'],
  'archive.jsonl': ['at'],
  'trust-review.jsonl': ['at'],
};
const TIMEKEYS = ['at', 'ts', 'time', 'createdAt', 'updatedAt', 'lastUsedAt'];

const now = Date.now();
const report = [];
let files = [];
try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')); } catch (e) {
  console.log(`读不到 ${dir}：${e.message}`);
  process.exit(2);
}

for (const f of files.sort()) {
  const p = path.join(dir, f);
  let text = '';
  try { text = fs.readFileSync(p, 'utf8'); } catch { continue; }
  const lines = text.split('\n').filter((l) => l.trim());
  const req = REQUIRED[f] || [];
  let bad = 0; let missing = 0; let future = 0; let old = 0;
  const dupMap = new Map();
  const times = [];
  let badSamples = [];
  lines.forEach((l, i) => {
    let row;
    try { row = JSON.parse(l); } catch { bad += 1; if (badSamples.length < 3) badSamples.push(`行${i + 1}`); return; }
    dupMap.set(l, (dupMap.get(l) || 0) + 1);
    if (req.some((k) => row[k] === undefined || row[k] === null || row[k] === '')) missing += 1;
    let t = 0;
    for (const k of TIMEKEYS) { const v = Number(row[k]); if (v > 0) { t = v; break; } }
    if (t) {
      times.push(t);
      if (t > now + 5 * 60000) future += 1;
      if (t < Date.UTC(2020, 0, 1)) old += 1;
    }
  });
  const dupLines = [...dupMap.values()].filter((c) => c > 1);
  const dupRows = dupLines.reduce((a, c) => a + c - 1, 0);
  let outOfOrder = 0;
  for (let i = 1; i < times.length; i += 1) if (times[i] < times[i - 1] - 60000) outOfOrder += 1;
  report.push({
    file: f, lines: lines.length, bad, missing, future, old,
    dupRows, dupGroups: dupLines.length, outOfOrder,
    first: times.length ? new Date(Math.min(...times)).toISOString().slice(0, 16) : '',
    last: times.length ? new Date(Math.max(...times)).toISOString().slice(0, 16) : '',
    badSamples,
  });
}

if (asJson) { console.log(JSON.stringify(report, null, 2)); } else {
  console.log('账本质量（只读）：文件 · 行 · 坏行 · 缺必填 · 未来时间 · 过老时间 · 重复行 · 乱序');
  for (const r of report) {
    const flags = [r.bad, r.missing, r.future, r.old, r.dupRows, r.outOfOrder];
    const dirty = flags.some((v) => v > 0);
    console.log(`  ${dirty ? '!' : ' '} ${r.file} · ${r.lines} · 坏${r.bad} 缺${r.missing} 未来${r.future} 过老${r.old} 重复${r.dupRows} 乱序${r.outOfOrder}${r.first ? ` · ${r.first}→${r.last}` : ''}`);
    if (r.badSamples.length) console.log(`      坏行位置：${r.badSamples.join(' / ')}`);
  }
  const dirty = report.filter((r) => r.bad || r.missing || r.future || r.old || r.dupRows || r.outOfOrder);
  console.log(dirty.length ? `\n有问题的账本 ${dirty.length} 个（上面带 ! 的行）` : '\n全部账本干净');
}
