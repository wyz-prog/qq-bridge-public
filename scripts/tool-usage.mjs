// 工具使用频率统计（2026-11-17，老大要求「放监察组测频率」）
//
// 为什么从会话归档数：桥接日志不记工具调用（实测只有 6 条零散字样），
// 真实调用记录在 DSH 归档的 tool/call 里。这里只读归档，不改任何东西。
//
// 用法：
//   node scripts/tool-usage.mjs --days=7
//   node scripts/tool-usage.mjs --days=30 --json
//
// 判定口径：同一工具在窗口内被调用次数 = 归档里 mcp__snowluma__<name> 出现的轮次数（近似值，
// 一轮里重复调用同工具只算一次；对「要不要关掉」这个决策够用）。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readZstdFrames } from './../src/dsh/dsh-recall.js';

const args = process.argv.slice(2);
const days = Number((args.find((a) => a.startsWith('--days=')) || '').split('=')[1]) || 7;
const asJson = args.includes('--json');
const cutoff = Date.now() - days * 86400000;

const root = path.join(os.homedir(), '.dsh', 'sessions');
const files = [];
const walk = (dir, depth) => {
  if (depth > 3) return;
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, depth + 1);
    else if (e.name === 'session.v4.jsonl.zstd') files.push(p);
  }
};
walk(root, 0);

const counts = new Map();
// 工具返回体积（2026-11-17）：判断「要不要裁剪」先要知道谁的返回最大。
// 用整行 JSON 字符数当近似值，不做二次解析（结果里可能有图片 base64，解析反而更慢）。
const resultChars = new Map();
const resultTimes = new Map();
// tool/result 只带 toolCallId、不带工具名：先用 tool/call 建 callId → 工具名 的映射
const callName = new Map();
// 单个会话内先扫两遍（call → result），避免结果行先于调用行出现时认不出名字
let scanned = 0;
let skipped = 0;
for (const f of files) {
  let mtime = 0;
  try { mtime = fs.statSync(f).mtimeMs; } catch { continue; }
  if (mtime < cutoff) { skipped++; continue; }
  const text = readZstdFrames(f);
  if (!text) continue;
  scanned++;
  const lines = text.split('\n');
  // 第一遍：建立 callId → 工具名（只认 mcp__snowluma__），同时统计调用次数
  for (const line of lines) {
    const s = line.trim();
    if (!s.includes('"tool/call"')) continue;
    let j;
    try { j = JSON.parse(s); } catch { continue; }
    if (j?.type !== 'tool/call') continue;
    const raw = String(j?.data?.name ?? '');
    const callId = String(j?.data?.callId ?? j?.data?.message?.toolCallId ?? '');
    if (callId) callName.set(callId, raw);
    if (!raw.startsWith('mcp__snowluma__')) continue;
    const name = raw.slice('mcp__snowluma__'.length);
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  // 第二遍：按 callId 找回工具名，累计返回体积
  for (const line of lines) {
    const s = line.trim();
    if (!s.includes('"tool/result"')) continue;
    let j;
    try { j = JSON.parse(s); } catch { continue; }
    if (j?.type !== 'tool/result') continue;
    const callId = String(j?.data?.toolCallId ?? j?.data?.message?.toolCallId ?? '');
    const raw = callName.get(callId) || '';
    if (!raw.startsWith('mcp__snowluma__')) continue;
    const name = raw.slice('mcp__snowluma__'.length);
    resultChars.set(name, (resultChars.get(name) || 0) + s.length);
    resultTimes.set(name, (resultTimes.get(name) || 0) + 1);
  }
}

const rows = [...counts.entries()].sort((a, b) => b[1] - a[1]);
// 返回体积排行：平均每次多少 K 字，谁最该裁
const heavy = [...resultChars.entries()]
  .map(([name, chars]) => ({ name, avgK: Math.round(chars / (resultTimes.get(name) || 1) / 102.4) / 10, times: resultTimes.get(name) || 0, mb: Math.round(chars / 1048576 * 10) / 10 }))
  .sort((a, b) => b.mb - a.mb);
if (asJson) {
  console.log(JSON.stringify({ days, scanned, skipped, rows, heavy }, null, 1));
} else {
  console.log(`近 ${days} 天：扫了 ${scanned} 个会话（跳过 ${skipped} 个更早的），用到 ${rows.length} 个工具`);
  for (const [name, n] of rows) console.log(`  ${String(n).padStart(5)}  ${name}`);
  console.log('\n返回体积最大的工具（总量 / 次数 / 平均每次）：');
  for (const h of heavy.slice(0, 6)) console.log(`  ${h.mb}MB  ${h.times} 次  平均 ${h.avgK}K 字  ${h.name}`);
}
