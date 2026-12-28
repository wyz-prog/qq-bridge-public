// 清掉对话日档里的测试夹具行（2026-12-18）
//
// 为什么做：scripts/test-*.mjs 走 bridgeHarness 建临时 state，但 chat-day-archive 以前把
// 落点写成模块级常量，测试照样往生产 state/chat-days 追加 fixture 行。落点已在同一天
// 改成按调用时解析（src/chat-day-archive.js），这里清历史残留——不清的话，补账的对齐率、
// 日记取材、episode 库的来源统计都还在被这些假人话稀释。
//
// 判据只有一个：who === 'fixture-person'（4 个测试脚本引用的固定测试身份）。不按 key、
// 不按文本猜，避免误删真人发言。
//
// 用法：
//   node scripts/chat-day-scrub.mjs          只统计，不动盘
//   node scripts/chat-day-scrub.mjs --apply  先备份再剔除
import fs from 'node:fs';
import path from 'node:path';

const DIR = process.env.QQ_CHAT_DAY_DIR || 'D:/qq-bridge/state/chat-days';
const FIXTURE_WHO = 'fixture-person';
const APPLY = process.argv.includes('--apply');

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

let names = [];
try {
  names = fs.readdirSync(DIR).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort();
} catch (e) {
  console.log(`读不到目录：${e.message}`);
  process.exit(1);
}

const bakDir = path.join(DIR, '.scrub-backup');
const tag = stamp();
let totalKept = 0, totalDropped = 0;
const perDay = [];

for (const name of names) {
  const file = path.join(DIR, name);
  const raw = fs.readFileSync(file, 'utf8');
  const lines = raw.split('\n');
  const keep = [];
  let dropped = 0;
  for (const line of lines) {
    if (!line.trim()) { keep.push(line); continue; }
    let rec = null;
    try { rec = JSON.parse(line); } catch { keep.push(line); continue; } // 坏行原样留着，别当垃圾删
    if (String(rec?.who) === FIXTURE_WHO) { dropped++; continue; }
    keep.push(line);
  }
  totalKept += keep.length;
  if (!dropped) continue;
  totalDropped += dropped;
  perDay.push({ day: name.replace('.jsonl', ''), dropped });
  if (APPLY) {
    fs.mkdirSync(bakDir, { recursive: true });
    fs.copyFileSync(file, path.join(bakDir, `${name}.bak-${tag}`));
    fs.writeFileSync(file, keep.join('\n'), 'utf8');
  }
}

console.log(`对话日档 scrub · ${APPLY ? 'apply' : 'dry'} · ${DIR}`);
console.log(`文件 ${names.length} 天 · 剔除 ${totalDropped} 行（${FIXTURE_WHO}）· 保留行 ${totalKept}`);
for (const r of perDay) console.log(`  ${r.day}  −${r.dropped}`);
if (APPLY && totalDropped) console.log(`备份在 ${bakDir}（后缀 -${tag}）`);
if (!APPLY && totalDropped) console.log('加 --apply 才真写盘。');
