#!/usr/bin/env node
// quarantine-retention.mjs — 仓内 projcache 隔离区批次目录按保留期回收（2026-12-22）。
//
// 背景（实测）：
//   · 归档会话投影由 lib-projcache-hide.mjs 移入隔离区，每次批量隐藏新建一个带时间戳的
//     批次目录（state/projcache-hidden-<ts>）；早期批次另有 state/projcache-quarantine-<ts>。
//   · 既有 projcache-retention-prune.mjs 只负责「把归档投影移入隔离区」，不清仓内隔离区；
//     隔离目录从 12-08 起永久留存，实测 527 个 hidden 目录 / 77.4MB + 1 个 quarantine / 50.5MB。
//   · 隔离区设计是「可恢复窗口」：窗口内可原样移回；超窗即放弃恢复，可整目录回收。
//
// 判龄口径（保守）：
//   · 优先解析目录名 ISO 时间戳（<ts> = YYYY-MM-DDTHH-mm-ss）；解析失败退回目录 mtime；
//   · 只匹配前缀 projcache-hidden- / projcache-quarantine-，其它目录一律不碰；
//   · 默认保留 14 天（QUARANTINE_RETENTION_DAYS 可覆盖）；dry-run 默认，--apply 才真删；
//   · 跳符号链接/重解析点；删除走 rmSync recursive，失败计入 skipped 不中断。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_RETENTION_DAYS = Number(process.env.QUARANTINE_RETENTION_DAYS || 14);
const PREFIXES = ['projcache-hidden-', 'projcache-quarantine-'];

/** 从隔离目录名解析时间戳；不可解析返回 null */
export function parseQuarantineStamp(name) {
  const pre = PREFIXES.find((p) => name.startsWith(p));
  if (!pre) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})$/.exec(name.slice(pre.length));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

/**
 * 挑出超过保留期的隔离目录（全路径）。纯函数，便于反向注入测试。
 * @param {{root:string, now?:number, retentionMs?:number,
 *   readdir?:Function, stat?:Function, lstat?:Function}} o
 * @returns {{expired:string[], kept:string[], skipped:string[]}}
 */
export function pickExpiredQuarantineDirs({
  root = DEFAULT_ROOT,
  now = Date.now(),
  retentionMs = DEFAULT_RETENTION_DAYS * 86400_000,
  readdir = fs.readdirSync,
  stat = fs.statSync,
  lstat = fs.lstatSync,
}) {
  const dir = path.join(root, 'state');
  let names;
  try { names = readdir(dir, { withFileTypes: true }); } catch { return { expired: [], kept: [], skipped: [] }; }

  const expired = []; const kept = []; const skipped = [];
  for (const ent of names) {
    if (!ent.isDirectory()) continue;
    if (!PREFIXES.some((p) => ent.name.startsWith(p))) continue;
    const full = path.join(dir, ent.name);
    try {
      if (lstat(full).isSymbolicLink()) { skipped.push(full); continue; } // 跳符号链接防跨盘越界
    } catch { skipped.push(full); continue; }
    let atMs = parseQuarantineStamp(ent.name);
    if (!Number.isFinite(atMs)) {
      try { atMs = stat(full).mtimeMs; } catch { skipped.push(full); continue; }
    }
    if (now - atMs > retentionMs) expired.push(full); else kept.push(full);
  }
  return { expired, kept, skipped };
}

/**
 * 回收超期隔离目录。
 * @param {object} o 同 pickExpiredQuarantineDirs，另含 dryRun、rmSync
 * @returns {{expired:number, kept:number, skipped:number, expiredDirs:string[], failed:string[]}}
 */
export function pruneQuarantineDirs({
  root = DEFAULT_ROOT,
  now = Date.now(),
  retentionMs = DEFAULT_RETENTION_DAYS * 86400_000,
  dryRun = true,
  readdir = fs.readdirSync,
  stat = fs.statSync,
  lstat = fs.lstatSync,
  rmSync = fs.rmSync,
}) {
  const { expired, kept, skipped } = pickExpiredQuarantineDirs({ root, now, retentionMs, readdir, stat, lstat });
  const failed = [];
  let removed = 0;
  for (const full of expired) {
    if (dryRun) { removed++; continue; }
    try { rmSync(full, { recursive: true, force: true }); removed++; }
    catch { failed.push(full); }
  }
  return { expired: removed, kept: kept.length, skipped: skipped.length + failed.length, expiredDirs: expired, failed };
}

// CLI 段：node scripts/quarantine-retention.mjs [--apply] [--days=N] [--json]
if (process.argv[1] && path.basename(process.argv[1]) === 'quarantine-retention.mjs') {
  const arg = (k) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : ''; };
  const apply = process.argv.includes('--apply');
  const days = Number(arg('--days'));
  const retentionMs = Number.isFinite(days) && days > 0 ? days * 86400_000 : DEFAULT_RETENTION_DAYS * 86400_000;
  const asJson = process.argv.includes('--json');

  const res = pruneQuarantineDirs({ root: DEFAULT_ROOT, retentionMs, dryRun: !apply });

  if (asJson) { console.log(JSON.stringify(res, null, 2)); process.exit(0); }
  const mode = apply ? '（已真删）' : '（dry-run，未真删；加 --apply 回收）';
  console.log(`隔离区回收${mode}：候选超期 ${res.expired} 个目录，保留 ${res.kept} 个，跳过 ${res.skipped} 个`);
  for (const d of res.expiredDirs.slice(0, 50)) console.log(`  - ${path.basename(d)}`);
  if (res.failed.length) console.log(`  失败 ${res.failed.length} 个`);
  if (!res.expiredDirs.length) console.log('  无超期隔离目录');
}
