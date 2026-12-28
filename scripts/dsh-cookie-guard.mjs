#!/usr/bin/env node
// dsh-cookie-guard.mjs — 清掉 DSH 累积的 host 认证 cookie，防「welcome 认证失败」复发。
//
// 背景（2026-10-30 事故，见 knowledge-base/cases/20261030-dsh-welcome-cookie-overflow.md）：
// DSH 桌面版每次启动都写一条带全新随机后缀的 cookie（`dsh-auth-<random>`），旧的不清理。
// 攒到几十条后 Chromium 开始拒写 → welcome 握手拿不到凭据 → 401 → 崩溃 → 自愈重启 → 再写一条
// → 死循环，机器人哑掉，而且恢复流程还会顺手把 cordis.patch.yml 清空。
//
// 正确时机：**DSH 进程全关之后、拉起之前**（那时 SQLite 才不被锁）。
// restart-dsh-when-idle.mjs 已经在这个位置调用本脚本。
//
// 用法：node scripts/dsh-cookie-guard.mjs [--dry-run] [--keep 3]
//   --dry-run  只报告数量，不删
//   --keep N   保留最近 N 条（默认 3）。启动只需要最新那条能写进去，留几条当余量。
//   --wait-ms N  Cookies 被 DSH 短暂独占时最多等 N 毫秒（默认 0；重启脚本传 30000）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const DRY = process.argv.includes('--dry-run');
const keepIdx = process.argv.indexOf('--keep');
const KEEP = keepIdx >= 0 ? Math.max(0, Number(process.argv[keepIdx + 1]) || 3) : 3;
const waitIdx = process.argv.indexOf('--wait-ms');
const WAIT_MS = waitIdx >= 0 ? Math.max(0, Number(process.argv[waitIdx + 1]) || 0) : 0;

const COOKIES = path.join(
  process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
  '@deepseek-ai', 'dsh-desktop', 'Network', 'Cookies'
);

if (!fs.existsSync(COOKIES)) {
  console.log('[cookie-guard] 没找到 Cookie 库，跳过（首次安装或路径不同）');
  process.exit(0);
}

const py = `
import sqlite3, sys
p = sys.argv[1]; keep = int(sys.argv[2]); dry = sys.argv[3] == '1'
c = sqlite3.connect(p)
rows = c.execute("select rowid, name from cookies where name like 'dsh-auth-%' order by rowid desc").fetchall()
total = c.execute('select count(*) from cookies').fetchone()[0]
print(f'REPORT total={total} auth={len(rows)}')
if len(rows) > keep and not dry:
    drop = [r[0] for r in rows[keep:]]
    c.executemany('delete from cookies where rowid=?', [(i,) for i in drop])
    c.commit()
    print(f'DELETED {len(drop)}')
else:
    print('DELETED 0')
print('REMAIN', c.execute('select count(*) from cookies').fetchone()[0])
`;

// Windows 上 Chromium 会把 Cookies 独占打开；DSH 刚被杀时锁可能还要几百毫秒到几秒才释放，
// sqlite 报的是 "unable to open database file"（不是 database is locked）。这里按锁特征重试。
const sleep = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* ignore */ } };
let run = null;
let attempts = 0;
const deadline = Date.now() + WAIT_MS;
for (;;) {
  attempts += 1;
  run = spawnSync('python', ['-c', py, COOKIES, String(KEEP), DRY ? '1' : '0'], { encoding: 'utf8' });
  if (run.error) break;
  if (run.status === 0) break;
  const err = String(run.stderr || '');
  const locked = /unable to open database file|database is locked|正由另一进程|another process/i.test(err);
  if (!locked || Date.now() >= deadline) break;
  sleep(500);
}

if (run.error) {
  console.log(`[cookie-guard] 跳过：调用 python 失败（${run.error.message}）——不阻塞重启`);
  process.exit(0);
}
if (run.status !== 0) {
  console.log(`[cookie-guard] 跳过：清理失败（重试 ${attempts} 次，${(run.stderr || '').trim().slice(0, 200)}）——不阻塞重启`);
  process.exit(0);
}

const out = (run.stdout || '').trim();
const report = /REPORT total=(\d+) auth=(\d+)/.exec(out);
const deleted = /DELETED (\d+)/.exec(out);
const remain = /REMAIN (\d+)/.exec(out);

if (report && Number(report[2]) > 0) {
  // 数据库能写就顺手备份一份，出事能回看（只留最近 1 份，别自己变成垃圾源）。
  if (!DRY) {
    try {
      const bak = `${COOKIES}.guard-bak`;
      fs.copyFileSync(COOKIES, bak);
    } catch { /* 备份失败不影响清理 */ }
  }
  console.log(
    `[cookie-guard] dsh-auth cookie ${report[2]} 条（全库 ${report[1]}），` +
    `${DRY ? 'dry-run 未删' : `已删 ${deleted?.[1] ?? 0} 条`}，` +
    `保留最近 ${KEEP} 条${remain ? `，剩 ${remain[1]}` : ''}`
  );
} else {
  console.log('[cookie-guard] 没有累积的 dsh-auth cookie，无需处理');
}
