#!/usr/bin/env node
/**
 * 历史断档补录（2026-12-16）
 *
 * 为什么补：outage 事件是今天才加的类型；在此之前她坏过上百次（事件流 >3 分钟
 * 空档 126 处、最长 430 分钟）却一条记录都没有，恢复后锚点照样说「我现在在 QQ」。
 * 补它是为了让她重启后第一句就能说出「今天上午我不在了七个多小时」，而不是当没发生。
 *
 * 物证（不编）：
 *   - 掉线起点：state/dsh-unavailable-snapshot.jsonl（探活首次失败时落的现场快照，每条有 ts）；
 *   - 恢复时刻：state/runtime-events.jsonl 里该时刻之后第一条 venue-enter（她重新出现）。
 *   同一段断档里的多条快照（落在 [from, to) 内）只算一次，取最早那条。
 *   没有恢复证据的不补。
 *
 * 判定：断档 ≥60 秒才补（与 src/dsh-outage.mjs 的 OUTAGE_MIN_MS 一致）；
 *       status=observed、source_ref=bridge-log-backfill、dedupeKey=outage:<from> 防重。
 *
 * 用法：
 *   node backfill-outage-events.mjs            # 只报告（dry-run）
 *   node backfill-outage-events.mjs --apply    # 写入事件流
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'D:/qq-bridge';
const SNAP = process.env.SNAP_FILE || path.join(ROOT, 'state', 'dsh-unavailable-snapshot.jsonl');
const EVENTS = process.env.EVENTS_FILE || path.join(ROOT, 'state', 'runtime-events.jsonl');
const APPLY = process.argv.includes('--apply');
const MIN_MS = 60_000;

function readLines(file) {
  try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean); } catch { return []; }
}

// 1) 恢复时刻索引：事件流里 venue-enter 的 at（升序）
const venueAt = [];
const existingKeys = new Set();
for (const line of readLines(EVENTS)) {
  try {
    const e = JSON.parse(line);
    if (e.type === 'venue-enter' && Number.isFinite(Number(e.at))) venueAt.push(Number(e.at));
    if (e.type === 'outage' && Number.isFinite(Number(e.from))) existingKeys.add(`outage:${Number(e.from)}`);
  } catch { /* 坏行跳过 */ }
}
venueAt.sort((a, b) => a - b);
const firstVenueAfter = (t) => {
  let lo = 0, hi = venueAt.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (venueAt[mid] >= t) { ans = venueAt[mid]; hi = mid - 1; } else lo = mid + 1;
  }
  return ans;
};

// 2) 掉线快照按时间排序，用「恢复点」合并同一段断档
const snaps = [];
for (const line of readLines(SNAP)) {
  try {
    const o = JSON.parse(line);
    const at = Date.parse(o.ts);
    if (Number.isFinite(at)) snaps.push({ at, portKind: o.portKind || '' });
  } catch { /* 坏行跳过 */ }
}
snaps.sort((a, b) => a.at - b.at);

const episodes = [];
let cursor = -Infinity;   // 上一段断档的恢复点；落在它之前的快照属于同一段
for (const s of snaps) {
  if (s.at < cursor) continue;
  const to = firstVenueAfter(s.at);
  if (to < 0) { cursor = s.at; continue; }  // 还没恢复过，不补
  episodes.push({ from: s.at, to, ms: to - s.at, portKind: s.portKind });
  cursor = to;
}

const rows = episodes.filter((e) => e.ms >= MIN_MS).map((e) => ({ ...e, key: `outage:${e.from}`, dup: existingKeys.has(`outage:${e.from}`) }));
const todo = rows.filter((r) => !r.dup);
const totalMin = Math.round(rows.reduce((a, r) => a + r.ms, 0) / 60000);
const fmt = (t) => new Date(t).toLocaleString('zh-CN', { hour12: false });
console.log(`快照 ${snaps.length} 条 → 断档 ${episodes.length} 段；≥60s 的 ${rows.length} 段（合计 ${totalMin} 分钟），已存在 ${rows.length - todo.length} 段，待补 ${todo.length} 段`);
for (const r of rows.slice(-12)) {
  console.log(`  ${r.dup ? '已有' : '待补'}  ${fmt(r.from)} → ${fmt(r.to)}  ${(r.ms / 60000).toFixed(1)} 分钟  ${r.portKind}`);
}

if (!APPLY) {
  console.log('\n（dry-run：加 --apply 才写入）');
  process.exit(0);
}
let wrote = 0;
for (const r of todo) {
  const ev = {
    type: 'outage', status: 'observed', at: r.to, from: r.from, to: r.to,
    source_ref: 'bridge-log-backfill', writer: 'backfill', dedupeKey: r.key,
    reason: r.portKind === 'silent' ? 'DSH 僵死（端口在听不应答）' : 'DSH 不可达（进程不在）'
  };
  try { fs.appendFileSync(EVENTS, JSON.stringify(ev) + '\n', 'utf8'); wrote++; } catch (e) { console.log(`  写入失败 ${r.key}: ${e?.message}`); }
}
console.log(`\n已补 ${wrote} 段断档（source_ref=bridge-log-backfill）`);
