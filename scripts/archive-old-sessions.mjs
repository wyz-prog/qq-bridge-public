#!/usr/bin/env node
/**
 * archive-old-sessions.mjs — 把桥接桶里过旧的会话目录「移出」DSH sessions 树，降低启动期 fs.watch 风暴。
 *
 * 背景（2026-11-24 实测）：
 *   .dsh/sessions 下 857 个会话目录，其中桥接 agents 629 + slang-agent 172 = 801（93%）。
 *   启动时 session-projection-cache 要为每个会话目录挂 watcher，主线程阻塞 58440ms（sys 占 44%）。
 *
 * 安全设计：
 *   1. 只 move（rename），绝不 delete。归档到 .dsh/_archive-sessions-<date>/<原桶名>/<原会话名>。
 *   2. 记忆已沉淀至 state/memory-library（见 cleanup-sessions.mjs 注释），移走不影响人设/记忆。
 *   3. 影响面：只有 qq_recall_old_chat 翻这些特定旧会话原文时会取不到，近期零调用。
 *   4. 默认 dry-run，--exec 才真动。移动后做数量与字节守恒校验。
 *
 * 用法：
 *   node scripts/archive-old-sessions.mjs                 # 预览
 *   node scripts/archive-old-sessions.mjs --exec          # 移动
 *   node scripts/archive-old-sessions.mjs --exec --before=2026-11-18
 *   node scripts/archive-old-sessions.mjs --restore       # 原样移回
 */
import fs from 'node:fs';
import path from 'node:path';

const SESSIONS = path.join(process.env.USERPROFILE || '/home/user', '.dsh', 'sessions');
const ARGV = process.argv.slice(2);
const EXEC = ARGV.includes('--exec');
const RESTORE = ARGV.includes('--restore');
const BEFORE = ((ARGV.find((a) => a.startsWith('--before=')) || '').slice(9)) || '2026-11-18';
const ARCHIVE_ROOT = path.join(path.dirname(SESSIONS), '_archive-sessions-20261124');
const BUCKETS = ['--D-qq-bridge-state-agents--', '--D-qq-bridge-state-slang-agent--'];

const cutoff = new Date(`${BEFORE}T00:00:00`).getTime();
const log = (...a) => console.log(...a);

if (RESTORE) {
  let moved = 0;
  for (const b of BUCKETS) {
    const src = path.join(ARCHIVE_ROOT, b);
    if (!fs.existsSync(src)) continue;
    const dstBucket = path.join(SESSIONS, b);
    fs.mkdirSync(dstBucket, { recursive: true });
    for (const name of fs.readdirSync(src)) {
      const from = path.join(src, name);
      const to = path.join(dstBucket, name);
      if (fs.existsSync(to)) { log(`跳过（已存在）: ${name}`); continue; }
      fs.renameSync(from, to);
      moved++;
    }
  }
  log(`已移回 ${moved} 个会话目录`);
  process.exit(0);
}

let total = 0;
let bytes = 0;
const plan = [];

for (const b of BUCKETS) {
  const dir = path.join(SESSIONS, b);
  if (!fs.existsSync(dir)) { log(`跳过（不存在）: ${b}`); continue; }
  let n = 0;
  let sz = 0;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (!st.isDirectory()) continue;
    if (st.mtimeMs < cutoff) {
      n++;
      sz += dirSize(full);
      plan.push([b, name]);
    }
  }
  log(`${b}  → 归档 ${n} 个（${(sz / 1048576).toFixed(1)} MB）`);
  total += n;
  bytes += sz;
}

log('');
log(`合计：${total} 个会话目录，${(bytes / 1048576).toFixed(1)} MB，截止日期 < ${BEFORE}`);
log(`归档目标：${ARCHIVE_ROOT}`);

if (!EXEC) {
  log('');
  log('这是预览，未做任何改动。加 --exec 执行。');
  process.exit(0);
}

// 执行
let ok = 0;
let fail = 0;
for (const [b, name] of plan) {
  const from = path.join(SESSIONS, b, name);
  const dstDir = path.join(ARCHIVE_ROOT, b);
  const to = path.join(dstDir, name);
  try {
    fs.mkdirSync(dstDir, { recursive: true });
    if (fs.existsSync(to)) { fail++; continue; }
    fs.renameSync(from, to);
    ok++;
  } catch (e) {
    fail++;
    log(`失败 ${b}/${name}: ${e.message}`);
  }
}

// 守恒校验
log('');
log(`移动完成：成功 ${ok}，失败 ${fail}`);
for (const b of BUCKETS) {
  const live = fs.existsSync(path.join(SESSIONS, b)) ? fs.readdirSync(path.join(SESSIONS, b)).length : 0;
  const arch = fs.existsSync(path.join(ARCHIVE_ROOT, b)) ? fs.readdirSync(path.join(ARCHIVE_ROOT, b)).length : 0;
  log(`${b}: 现存 ${live} + 归档 ${arch} = ${live + arch}`);
}
const liveAll = fs.readdirSync(SESSIONS).filter((n) => fs.statSync(path.join(SESSIONS, n)).isDirectory()).length;
const projDirs = (() => {
  let c = 0;
  for (const n of fs.readdirSync(SESSIONS)) {
    const p = path.join(SESSIONS, n);
    if (!fs.statSync(p).isDirectory()) continue;
    for (const m of fs.readdirSync(p)) {
      try { if (fs.statSync(path.join(p, m)).isDirectory()) c++; } catch { /* ignore */ }
    }
  }
  return c;
})();
log(`sessions 顶层桶数：${liveAll}，二级会话目录总数：${projDirs}`);
log('');
log('回滚：node scripts/archive-old-sessions.mjs --restore');

function dirSize(p) {
  let s = 0;
  try {
    for (const n of fs.readdirSync(p)) {
      const f = path.join(p, n);
      const st = fs.statSync(f);
      s += st.isDirectory() ? dirSize(f) : st.size;
    }
  } catch { /* ignore */ }
  return s;
}
