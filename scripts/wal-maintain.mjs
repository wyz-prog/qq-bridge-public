#!/usr/bin/env node
// SQLite WAL 回收（2026-12-13，ADR-0043）：只回收日志，不动数据。
//
// 为什么要有：layer-map 盘点发现 emotion.db-wal 已 4.0 MB，超过主库（3.8 MB）一倍。
// WAL 只在"检查点"时才会被截断；长期只读/低频写入的库，wal 会一直挂在那里占盘。
// 这不是故障，但会让备份/搬迁变大、也会让"库到底多大"判断失真。
//
// 安全边界：
//   - 默认 dry-run，只报告；--apply 才执行。
//   - 用 TRUNCATE 模式但带 busy_timeout；被别的连接占着就立即返回 busy（不阻塞桥接），跳过并记一笔。
//   - 只碰 state/ 下一层的 *.db，不递归进备份目录（那些不该动）。

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(import.meta.dirname, '..');
const STATE = process.env.QQ_BRIDGE_STATE || path.join(ROOT, 'state');
const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const MIN_WAL = Number((args.find((a) => a.startsWith('--min-wal=')) || '').split('=')[1] || 1024 * 1024);

if (!fs.existsSync(STATE)) {
  console.log('[wal] 没有 state 目录，跳过');
  process.exit(0);
}

const dbs = fs.readdirSync(STATE, { withFileTypes: true })
  .filter((d) => d.isFile() && /\.db$/.test(d.name))
  .map((d) => path.join(STATE, d.name));

const sizeOf = (p) => {
  try { return fs.statSync(p).size; } catch { return 0; }
};
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

let reclaimed = 0;
let skipped = 0;
let errors = 0;

for (const db of dbs) {
  const wal = `${db}-wal`;
  const before = sizeOf(wal);
  const name = path.basename(db);
  if (before < MIN_WAL) continue;

  if (!APPLY) {
    console.log(`[wal] ${name} · wal ${mb(before)} 超过阈值 ${mb(MIN_WAL)}（dry-run，加 --apply 回收）`);
    continue;
  }

  let conn = null;
  try {
    conn = new DatabaseSync(db);
    conn.exec('PRAGMA busy_timeout = 800;');
    const r = conn.prepare('PRAGMA wal_checkpoint(TRUNCATE);').get();
    // TRUNCATE 返回 {busy, log, checkpointed}；busy=1 表示有别的连接在读，本次没截断
    const busy = Number(r?.busy ?? 0);
    const after = sizeOf(wal);
    if (busy) {
      skipped += 1;
      console.log(`[wal] ${name} · 有其他连接占用（busy），本次跳过；wal 仍 ${mb(after)}`);
    } else {
      reclaimed += before - after;
      console.log(`[wal] ${name} · ${mb(before)} → ${mb(after)}（回收 ${mb(before - after)}）`);
    }
  } catch (e) {
    // busy / locked 都算"现在不方便"，不是错误；只有打不开才算
    if (/busy|locked/i.test(e.message)) {
      skipped += 1;
      console.log(`[wal] ${name} · 被占用，跳过（${e.message}）`);
    } else {
      errors += 1;
      console.error(`[wal] ${name} · 失败：${e.message}`);
    }
  } finally {
    try { conn?.close(); } catch { /* 已经关了 */ }
  }
}

if (APPLY) {
  console.log(`[wal] 汇总：回收 ${mb(reclaimed)} · 跳过 ${skipped} 个 · 失败 ${errors} 个`);
}
process.exit(errors ? 1 : 0);