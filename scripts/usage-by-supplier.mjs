#!/usr/bin/env node
/**
 * 按 supplier 聚合 token-usage.jsonl 的当日用量。
 * 用途：监察项 our-free-model 额度判据的「usage 按 supplier 当日量」取证。
 * 背景：token-usage.jsonl 不是按时间排序（末尾可能停在旧日期），必须全量扫描取 max/当日，
 *       不能 tail。2026-11-26 曾因 tail 误判「停在 11-01、源已废弃」。
 * 只读脚本：不写任何文件，不需要重启桥接。
 * 用法：node scripts/usage-by-supplier.mjs [--date=YYYY-MM-DD] [--json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.join(__dirname, '..', 'state', 'token-usage.jsonl');

const args = process.argv.slice(2);
const dateArg = args.find((a) => a.startsWith('--date='))?.slice(7);
const asJson = args.includes('--json');
const dayStart = dateArg
  ? new Date(`${dateArg}T00:00:00+08:00`).getTime()
  : (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); })();
const dayEnd = dayStart + 86400000;

// 只计真实 token 事件（base/turn）；evict 是缓存淘汰事件，不含新调用。
const COUNT_KINDS = new Set(['base', 'turn']);
const tokensOf = (b = {}) => (b.cacheMiss || 0) + (b.cacheHit || 0) + (b.cacheWrite || 0) + (b.output || 0) + (b.reasoning || 0);

let lines = 0, bad = 0, outOfRange = 0, counted = 0;
let maxT = 0;
const bySupplier = new Map();

const text = fs.readFileSync(FILE, 'utf8');
for (const line of text.split('\n')) {
  if (!line.trim()) continue;
  lines++;
  let o;
  try { o = JSON.parse(line); } catch { bad++; continue; }
  const t = Number(o.t || 0);
  if (t > maxT) maxT = t;
  if (t < dayStart || t >= dayEnd) { outOfRange++; continue; }
  if (!COUNT_KINDS.has(o.k)) continue;
  const supplier = String(o.provider || '(unknown)');
  const cur = bySupplier.get(supplier) || { calls: 0, tokens: 0, outputTokens: 0 };
  cur.calls++;
  cur.tokens += tokensOf(o.b);
  cur.outputTokens += (o.b?.output || 0) + (o.b?.reasoning || 0);
  bySupplier.set(supplier, cur);
  counted++;
}

const fmt = (t) => new Date(t).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
const rows = [...bySupplier.entries()]
  .map(([supplier, v]) => ({ supplier, ...v }))
  .sort((a, b) => b.tokens - a.tokens);

const result = {
  date: dateArg || fmt(dayStart).slice(0, 10),
  fileMaxAt: fmt(maxT),
  scanned: { lines, bad, outOfRange, counted },
  suppliers: rows,
};

if (asJson) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`日期 ${result.date} ｜ 文件最新事件 ${result.fileMaxAt} ｜ 扫描 ${lines} 行（无效 ${bad}、非当日 ${outOfRange}、计入 ${counted}）`);
  console.log('supplier'.padEnd(18), 'calls'.padStart(7), 'tokens'.padStart(12), 'out+reason'.padStart(12));
  for (const r of rows) {
    console.log(r.supplier.padEnd(18), String(r.calls).padStart(7), r.tokens.toLocaleString().padStart(12), r.outputTokens.toLocaleString().padStart(12));
  }
  if (!rows.length) console.log('（当日无 base/turn 事件）');
}
