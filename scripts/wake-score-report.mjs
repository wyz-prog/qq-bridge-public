#!/usr/bin/env node
// wake-score-report.mjs — 看影子数据，决定要不要切档（2026-11-20）
//
// 用法：
//   node scripts/wake-score-report.mjs              # 看全部
//   node scripts/wake-score-report.mjs --days 1     # 只看最近一天
//   node scripts/wake-score-report.mjs --by-key     # 按会话拆
//
// 它回答三个问题（也是切档前唯一该看的三件事）：
//   1. 现在实际触发率多少（旧逻辑），评分后「本来会触发」多少 —— 差多少就是省钱空间；
//   2. 分数分布长什么样 —— 阈值卡在哪里才不会两头不讨好；
//   3. 被评分拦掉的都是些什么话 —— 这是最关键的：拦住"哈哈"是对的，拦住正经问题就是灾难。
//
// 只读 state/wake-score-shadow.jsonl，不碰任何运行时状态。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'state', 'wake-score-shadow.jsonl');
const ARGS = new Set(process.argv.slice(2));
const argVal = (name, dflt) => {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=')[1] : dflt;
};

const days = Number(argVal('days', 0)) || 0;
const cutoff = days ? Date.now() - days * 86400000 : 0;

function readRows() {
  if (!fs.existsSync(FILE)) return [];
  const rows = [];
  for (const line of fs.readFileSync(FILE, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      const t = Date.parse(r.t);
      if (cutoff && !(t >= cutoff)) continue;
      rows.push(r);
    } catch {}
  }
  return rows;
}

const rows = readRows();
console.log(`数据：${FILE}`);
console.log(days ? `范围：最近 ${days} 天` : '范围：全部');
console.log(`条数：${rows.length}\n`);
if (!rows.length) {
  console.log('还没有数据。确认 config.json > social.wakeScore.mode = "shadow"，且桥接已重启。');
  console.log('（shadow 只写这个文件、不打 bridge.log，所以日志里搜不到是正常的。）');
  process.exit(0);
}

const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : '-');
const legacy = rows.filter((r) => r.legacy).length;
const would = rows.filter((r) => r.would).length;
const pass = rows.filter((r) => r.verdict === 'pass').length;

console.log('一、触发率');
console.log(`  旧逻辑（掷骰子）：${legacy} / ${rows.length} = ${pct(legacy, rows.length)}`);
console.log(`  评分会放行：      ${pass} / ${rows.length} = ${pct(pass, rows.length)}`);
console.log(`  影子下的实际：    ${would} / ${rows.length} = ${pct(would, rows.length)}  ← shadow 模式下恒等于旧逻辑`);

console.log('\n二、分数分布（每 10 分一档）');
const buckets = new Map();
for (const r of rows) {
  const s = Number(r.score);
  if (!Number.isFinite(s)) continue;
  const b = Math.floor(s / 10) * 10;
  buckets.set(b, (buckets.get(b) ?? 0) + 1);
}
for (const b of [...buckets.keys()].sort((a, x) => a - x)) {
  const n = buckets.get(b);
  const bar = '█'.repeat(Math.max(1, Math.round((n / rows.length) * 40)));
  console.log(`  ${String(b).padStart(3)}-${String(b + 9).padStart(3)} │ ${String(n).padStart(4)} ${bar}`);
}

console.log('\n三、被评分拦掉的（旧会触发、评分不放行）');
const blocked = rows.filter((r) => r.legacy && r.verdict === 'hold');
console.log(`  共 ${blocked.length} 条${blocked.length ? '：' : '（没有）'}`);
const whyCount = new Map();
for (const r of blocked.slice(0, 200)) {
  for (const w of String(r.why ?? '').split(' ')) {
    if (!w) continue;
    if (w.startsWith('jitter') || w.startsWith('base')) continue;
    whyCount.set(w, (whyCount.get(w) ?? 0) + 1);
  }
}
for (const [w, n] of [...whyCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)) {
  console.log(`    ${w}  ×${n}`);
}

if (ARGS.has('--by-key')) {
  console.log('\n四、按会话');
  const byKey = new Map();
  for (const r of rows) {
    const k = String(r.key ?? '?');
    const o = byKey.get(k) ?? { n: 0, legacy: 0, pass: 0 };
    o.n++; if (r.legacy) o.legacy++; if (r.verdict === 'pass') o.pass++;
    byKey.set(k, o);
  }
  for (const [k, o] of [...byKey.entries()].sort((a, b) => b[1].n - a[1].n)) {
    console.log(`  ${k.padEnd(24)} 共 ${String(o.n).padStart(4)} · 旧触发 ${pct(o.legacy, o.n)} · 评分放行 ${pct(o.pass, o.n)}`);
  }
}

console.log('\n怎么看这份报告：');
console.log('  · 「评分放行」远低于「旧触发」＝ 省得下来，可考虑切 gate（普通消息用 gate 只会更省）。');
console.log('  · 第三段里如果出现大量 question/substance 被拦，说明阈值偏高，别急着切。');
console.log('  · 切档：改 config.json > social.wakeScore.mode = "gate"，重启桥接。回滚改回 "shadow"。');
