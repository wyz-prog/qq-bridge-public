// DSH 会话目录清理（2026-11-17，老大批准方案 A+C）
//
// 背景：`~/.dsh/sessions` 下堆了 1292 个会话目录，其中 1228 个没被桥接任何状态引用，
// 792 个 7 天没动；大头是 state-agents（784 个 / 339MB）和 slang-agent（338 个 / 48MB）。
// 桥接自带的「机器会话自动清扫」只做归档、不删目录，所以越积越多。
//
// 安全边界（删除红线：宁可漏删，不可错删）：
//   1. 只碰 --D-qq-bridge 开头的项目目录，其它工作区一概不动；
//   2. 被 state/*.json 任何一处引用的会话永不删（含在用、退役、管家、黑话清单）；
//   3. 只搬「7 天没写过」的；目录里带 lock 的一律跳过；
//   4. 不是直接删，是**搬到 ~/.dsh/_session-trash/<日期>/ 隔离**，默认保留 7 天再清，
//      期间原样可还原。
//
// 用法：
//   node scripts/prune-dsh-sessions.mjs                 # 只报告（dry-run）
//   node scripts/prune-dsh-sessions.mjs --apply         # 搬到隔离区
//   node scripts/prune-dsh-sessions.mjs --empty-trash   # 清掉隔离区里超过 7 天的
//   参数：--days=7（多久没写算老） --trash-days=7（隔离保留天数）

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const args = process.argv.slice(2);
const argOf = (name, dflt) => {
  const i = args.findIndex((a) => a.startsWith(`${name}=`));
  return i >= 0 ? Number(args[i].split('=')[1]) : dflt;
};
const APPLY = args.includes('--apply');
const EMPTY = args.includes('--empty-trash');
const DAYS = argOf('--days', 7);
const TRASH_DAYS = argOf('--trash-days', 7);

const HOME = os.homedir();
const SESSIONS = path.join(HOME, '.dsh', 'sessions');
const TRASH = path.join(HOME, '.dsh', '_session-trash');
const STATE = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'state');
const stamp = (ts) => new Date(ts).toISOString().slice(0, 10);
const sizeOf = (dir) => {
  let total = 0;
  const walk = (p) => {
    let ents = [];
    try { ents = fs.readdirSync(p, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = path.join(p, e.name);
      if (e.isDirectory()) walk(full);
      else { try { total += fs.statSync(full).size; } catch {} }
    }
  };
  walk(dir);
  return total;
};

if (EMPTY) {
  let n = 0;
  let bytes = 0;
  if (fs.existsSync(TRASH)) {
    for (const day of fs.readdirSync(TRASH)) {
      const dayDir = path.join(TRASH, day);
      const ageDays = (Date.now() - fs.statSync(dayDir).mtimeMs) / 86400000;
      if (ageDays < TRASH_DAYS) continue;
      bytes += sizeOf(dayDir);
      fs.rmSync(dayDir, { recursive: true, force: true });
      n++;
    }
  }
  console.log(`清隔离区：删了 ${n} 个日期批次，约 ${Math.round(bytes / 1048576)}MB（保留 ${TRASH_DAYS} 天内）`);
  process.exit(0);
}

// 1) 收集所有被引用的会话 id（state 下所有 .json 文本里出现过就算引用）
const refs = new Set();
const stateFiles = fs.existsSync(STATE) ? fs.readdirSync(STATE).filter((f) => f.endsWith('.json')) : [];
for (const f of stateFiles) {
  let raw = '';
  try { raw = fs.readFileSync(path.join(STATE, f), 'utf8'); } catch { continue; }
  for (const m of raw.matchAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g)) refs.add(m[0]);
}

// 2) 扫候选
const projects = fs.existsSync(SESSIONS)
  ? fs.readdirSync(SESSIONS).filter((p) => p.startsWith('--D-qq-bridge'))
  : [];
const cands = [];
const stats = {};
for (const proj of projects) {
  const pdir = path.join(SESSIONS, proj);
  let ents = [];
  try { ents = fs.readdirSync(pdir, { withFileTypes: true }); } catch { continue; }
  for (const e of ents) {
    if (!e.isDirectory()) continue;
    const dir = path.join(pdir, e.name);
    const st = stats[proj] || (stats[proj] = { total: 0, keepRef: 0, keepNew: 0, locked: 0, cand: 0 });
    st.total++;
    if (refs.has(e.name)) { st.keepRef++; continue; }
    let files = [];
    try { files = fs.readdirSync(dir); } catch { continue; }
    if (files.some((f) => f.toLowerCase().includes('lock'))) { st.locked++; continue; }
    const sessionFile = path.join(dir, 'session.v4.jsonl.zstd');
    let mtime = 0;
    try { mtime = fs.existsSync(sessionFile) ? fs.statSync(sessionFile).mtimeMs : fs.statSync(dir).mtimeMs; } catch { continue; }
    if (Date.now() - mtime < DAYS * 86400000) { st.keepNew++; continue; }
    st.cand++;
    cands.push({ proj, id: e.name, dir, mtime, bytes: sizeOf(dir) });
  }
}

const totalBytes = cands.reduce((a, c) => a + c.bytes, 0);
console.log(`${APPLY ? '执行' : '演练（dry-run）'}：命中 ${cands.length} 个可清目录，约 ${Math.round(totalBytes / 1048576)}MB（阈值 ${DAYS} 天未写）`);
for (const [proj, s] of Object.entries(stats)) {
  console.log(`  ${proj.slice(0, 40).padEnd(42)} 总${s.total} 引用${s.keepRef} 太新${s.keepNew} 加锁${s.locked} 候选${s.cand}`);
}
for (const c of cands.slice(0, 8)) {
  console.log(`    ${c.proj.slice(0, 34)}/${c.id.slice(0, 20)} ${new Date(c.mtime).toISOString().slice(0, 10)} ${Math.round(c.bytes / 1024)}KB`);
}

if (!APPLY) {
  console.log('（只报告，未动任何文件；确认后加 --apply）');
  process.exit(0);
}

// 3) 搬到隔离区（同日同项目下保持原目录名）
const batch = path.join(TRASH, stamp(Date.now()));
let moved = 0;
let failed = 0;
for (const c of cands) {
  const dest = path.join(batch, c.proj, c.id);
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    try {
      fs.renameSync(c.dir, dest);
    } catch {
      // 跨盘/占用时退化为复制后删除，失败就保留原目录
      fs.cpSync(c.dir, dest, { recursive: true });
      fs.rmSync(c.dir, { recursive: true, force: true });
    }
    moved++;
  } catch (e) {
    failed++;
    console.log(`  跳过 ${c.id.slice(0, 20)}：${e?.message || e}`);
  }
}
console.log(`已搬入隔离区：${moved} 个（失败 ${failed}），约 ${Math.round(totalBytes / 1048576)}MB`);
console.log(`还原：把 ${batch}\\<项目>\\<会话id> 搬回 ~/.dsh/sessions/<项目>/ 即可`);
console.log(`清理隔离区：node scripts/prune-dsh-sessions.mjs --empty-trash（默认保留 7 天）`);
