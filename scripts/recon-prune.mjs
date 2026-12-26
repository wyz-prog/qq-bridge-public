#!/usr/bin/env node
// recon-prune.mjs — 开工调研记录过期清扫（2026-12-22）。
//
// 背景：recon-gate.mjs 只做新鲜度校验（2h 内才算数），超期记录只是「不被认」，
// 文件本身留在 state/recon/ 不被回收；调研记录是开工证据，过期后无复核价值，长期
// 会缓慢攒零散 JSON（state/ 已 gitignore，不入库，但磁盘越攒越多）。本模块沿用
// txn-index-sweep.mjs / lease-prune.mjs 的既有清扫惯例：纯函数 + dry-run 先行。
//
// 判龄口径（保守）：
//   · 优先用记录内 at（ISO 开工时间）；at 缺失/不可解析时退回文件 mtime；
//   · 只删 .json；坏 JSON 跳过不删（宁可留旧记录，不误删可读证据）；
//   · 默认保留 24h（RECON_RETENTION_MS 可覆盖），闸门本身只用 2h 窗，留 24h 供事后翻查。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RECON_DIR } from './recon-gate.mjs';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_RETENTION_MS = Number(process.env.RECON_RETENTION_MS || 24 * 60 * 60_000);

/**
 * 清扫 state/recon 里超过保留期的调研记录。
 * @param {{root:string, now?:number, retentionMs?:number, dryRun?:boolean,
 *   readdir?:Function, readFile?:Function, stat?:Function, rmSync?:Function}} o
 * @returns {{removed:number, kept:number, skipped:number, stale:string[]}}
 */
export function pruneReconRecords({
  root = DEFAULT_ROOT,
  now = Date.now(),
  retentionMs = DEFAULT_RETENTION_MS,
  dryRun = false,
  readdir = fs.readdirSync,
  readFile = fs.readFileSync,
  stat = fs.statSync,
  rmSync = fs.rmSync,
}) {
  const dir = path.join(root, RECON_DIR);
  let names;
  try { names = readdir(dir).filter((n) => n.endsWith('.json')); } catch { return { removed: 0, kept: 0, skipped: 0, stale: [] }; }

  let removed = 0; let kept = 0; let skipped = 0;
  const stale = [];
  for (const name of names) {
    const full = path.join(dir, name);
    let atMs = NaN;
    try {
      const rec = JSON.parse(readFile(full, 'utf8'));
      const t = Date.parse(rec.at);
      if (Number.isFinite(t)) atMs = t;
    } catch { skipped++; continue; } // 坏 JSON：保守保留
    if (!Number.isFinite(atMs)) {
      try { atMs = stat(full).mtimeMs; } catch { skipped++; continue; }
    }
    if (now - atMs > retentionMs) {
      stale.push(name);
      if (!dryRun) { try { rmSync(full, { force: true }); removed++; } catch { skipped++; } }
      else removed++; // dry-run 下 counted 为候选数，不真删
    } else {
      kept++;
    }
  }
  return { removed, kept, skipped, stale };
}

// CLI 段：node scripts/recon-prune.mjs [--dry-run] [--older-than=MINS] [--json]
if (process.argv[1] && path.basename(process.argv[1]) === 'recon-prune.mjs') {
  const arg = (k) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : ''; };
  const dryRun = process.argv.includes('--dry-run');
  const older = Number(arg('--older-than'));
  const retentionMs = Number.isFinite(older) && older > 0 ? older * 60_000 : DEFAULT_RETENTION_MS;
  const asJson = process.argv.includes('--json');

  const res = pruneReconRecords({ root: DEFAULT_ROOT, retentionMs, dryRun });

  if (asJson) { console.log(JSON.stringify(res, null, 2)); process.exit(0); }
  const mode = dryRun ? '（dry-run，未真删）' : '';
  console.log(`调研记录清扫${mode}：候选超期 ${res.removed} 条，保留 ${res.kept} 条，跳过 ${res.skipped} 条`);
  for (const n of res.stale) console.log(`  - ${n}`);
  if (!res.stale.length) console.log('  无超期记录');
}
