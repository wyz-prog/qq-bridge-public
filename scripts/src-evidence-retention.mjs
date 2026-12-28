#!/usr/bin/env node
// src-evidence-retention.mjs — 回滚基线 / 违规取证的旧版本回收（2026-12-22）。
//
// 背景（实测）：
//   · src-snapshots/ 由 src-snapshot-watch.mjs 写入，命名 <base>.<stamp>.js，watcher 内的
//     prune(base) 只在「该文件再次被改写」时触发，冷 base 的历史快照永不回收；实测 1518 文件 / 28.7MB。
//   · src-violations/ 存违规改写取证版，命名同形；无任何回收，实测 2534 文件 / 80.5MB。
//   · 两者都是「留最近 N 版兜底回滚/复核」的材料，不是无限归档；这里补一个全局清扫，把冷 base
//     超出保留版数、且已超保留期的旧版回收掉。
//
// 判据（保守，双闸同时满足才删）：
//   · 分组键 = 去掉末尾 .<stamp>.js 后的 base；
//   · 每组按 mtime 降序，前 keep 版保留；超出 keep 的旧版进入候选；
//   · 候选还必须 mtime 超 retentionMs 才真删（新鲜的多余版留到下轮，避免误删刚取证的版本）；
//   · 只删普通文件、跳符号链接；解析不出 base 的文件一律保留。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DAY = 86400_000;
const DEFAULT_RETENTION_DAYS = Number(process.env.EVIDENCE_RETENTION_DAYS || 14);
const SNAP_DIR = 'src-snapshots';
const VIOL_DIR = 'src-violations';
const SNAP_KEEP = 5;   // 对齐 src-snapshot-watch.mjs 的 KEEP
const VIOL_KEEP = 3;

/** 从快照/取证文件名取 base；不符命名返回 null（随机段 1~3 位） */
export function evidenceBase(name) {
  const m = /^(.+)\.\d{8}-\d{6}-\d{1,3}\.js$/.exec(name);
  return m ? m[1] : null;
}

/**
 * 挑出应回收的旧版本全路径（纯函数，便于反向注入）。
 * @param {{dir:string, keep:number, retentionMs:number, now:number, ageGate:boolean,
 *   readdir?:Function, stat?:Function, lstat?:Function}} o
 * @returns {{evict:string[], kept:string[], skipped:string[]}}
 */
export function pickEvidenceEvict({ dir, keep, retentionMs, now, ageGate = true, readdir = fs.readdirSync, stat = fs.statSync, lstat = fs.lstatSync }) {
  let names;
  try { names = readdir(dir, { withFileTypes: true }); } catch { return { evict: [], kept: [], skipped: [] }; }

  const groups = new Map(); // base -> [{full, mtimeMs}]
  const skipped = [];
  for (const ent of names) {
    if (!ent.isFile()) continue;
    const base = evidenceBase(ent.name);
    if (!base) { skipped.push(path.join(dir, ent.name)); continue; }
    const full = path.join(dir, ent.name);
    try {
      if (lstat(full).isSymbolicLink()) { skipped.push(full); continue; }
    } catch { skipped.push(full); continue; }
    let mtimeMs;
    try { mtimeMs = stat(full).mtimeMs; } catch { skipped.push(full); continue; }
    if (!groups.has(base)) groups.set(base, []);
    groups.get(base).push({ full, mtimeMs });
  }

  const evict = []; const kept = [];
  for (const list of groups.values()) {
    list.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      const overKeep = i >= keep;
      const overAge = now - item.mtimeMs > retentionMs;
      if (overKeep && (!ageGate || overAge)) evict.push(item.full); else kept.push(item.full);
    }
  }
  return { evict, kept, skipped };
}

/**
 * 回收一个目录里的超保留期旧版本。
 * @param {object} o 同 pickEvidenceEvict，另含 root、dryRun、rmSync
 */
export function pruneEvidenceDir({ root = DEFAULT_ROOT, dir, keep, retentionMs, now = Date.now(), ageGate = true, dryRun = true,
  readdir = fs.readdirSync, stat = fs.statSync, lstat = fs.lstatSync, rmSync = fs.rmSync }) {
  const fullDir = path.join(root, 'state', dir);
  const { evict, kept, skipped } = pickEvidenceEvict({ dir: fullDir, keep, retentionMs, now, ageGate, readdir, stat, lstat });
  const failed = [];
  let removed = 0;
  for (const full of evict) {
    if (dryRun) { removed++; continue; }
    try { rmSync(full, { force: true }); removed++; } catch { failed.push(full); }
  }
  return { evicted: removed, kept: kept.length, skipped: skipped.length + failed.length, evict: evict, failed };
}

// CLI 段：node scripts/src-evidence-retention.mjs [--apply] [--days=N] [--dir=<name>] [--json]
if (process.argv[1] && path.basename(process.argv[1]) === 'src-evidence-retention.mjs') {
  const arg = (k) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : ''; };
  const apply = process.argv.includes('--apply');
  const days = Number(arg('--days'));
  const retentionMs = Number.isFinite(days) && days > 0 ? days * DAY : DEFAULT_RETENTION_DAYS * DAY;
  const asJson = process.argv.includes('--json');
  const onlyDir = arg('--dir');
  const targets = onlyDir ? [{ dir: onlyDir, keep: Number(arg('--keep')) || 3 }]
    : [{ dir: SNAP_DIR, keep: SNAP_KEEP, ageGate: false }, { dir: VIOL_DIR, keep: VIOL_KEEP, ageGate: true }];

  const all = targets.map((t) => ({ ...t, res: pruneEvidenceDir({ root: DEFAULT_ROOT, dir: t.dir, keep: t.keep, ageGate: t.ageGate, retentionMs, dryRun: !apply }) }));
  if (asJson) { console.log(JSON.stringify(all, null, 2)); process.exit(0); }

  const mode = apply ? '（已真删）' : '（dry-run，未真删；加 --apply 回收）';
  console.log(`取证/快照回收${mode}`);
  for (const t of all) {
    const r = t.res;
    console.log(`  ${t.dir}: 候选 ${r.evicted}，保留 ${r.kept}，跳过 ${r.skipped}`);
    for (const f of r.evict.slice(0, 20)) console.log(`    - ${path.basename(f)}`);
  }
}
