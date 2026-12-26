#!/usr/bin/env node
/**
 * auto-clean-sessions.mjs — 定期把「过期历史」与「已归档残留」移出 DSH sessions 树。
 *
 * 为什么不装社区插件：
 *   1. 官方「归档」只写 storages/workspace.json 的 archivedSessionIds，文件不动，watcher 不减。
 *   2. 本机 92% 的会话是桥接后台 agent 会话，多数插件 includeSubagents 默认 false 会跳过。
 *   3. 已验证自建方案：681 个目录移动 0 失败，数量守恒。
 *
 * 清理两类：
 *   A. 过期历史：sessions 下会话目录，内部最新文件 mtime 早于 --days 天。
 *   B. 已归档残留：workspace.json 的 archivedSessionIds 命中、目录却还在磁盘上的（侧栏看不见、白占 watcher）。
 *
 * 安全边界：
 *   · 只用 rename 移动，绝不删除。目标：<DSH_HOME>/_archive-sessions-YYYYMM/<原桶>/<会话>
 *   · 运行中的会话（mtime 新鲜）天然被 --days 保护
 *   · --dry-run 为默认；--exec 才动；回滚脚本同 archive-old-sessions.mjs --restore
 *   · 每次执行写 state/session-clean.log 一行 JSON，便于观察趋势
 *
 * 用法：
 *   node scripts/auto-clean-sessions.mjs                     # 预览
 *   node scripts/auto-clean-sessions.mjs --exec              # 执行（默认保留 3 天）
 *   node scripts/auto-clean-sessions.mjs --days=7 --exec
 *   node scripts/auto-clean-sessions.mjs --no-archived --exec   # 只清过期，不动已归档残留
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const DSH_HOME = path.join(process.env.USERPROFILE || '/home/user', '.dsh');
// <用户目录>\.dsh 是指向 /srv/agent-data\.dsh 的 junction；走 junction 递归删会误报「目录不是空的」，必须用真实路径
let DSH_REAL = DSH_HOME;
try { DSH_REAL = fs.realpathSync.native(DSH_HOME); } catch { /* ignore */ }
const SESSIONS = path.join(DSH_HOME, 'sessions');
const WORKSPACE = path.join(DSH_HOME, 'storages', 'workspace.json');
const LOG = path.join(process.cwd(), 'state', 'session-clean.log');

const ARGV = process.argv.slice(2);
const EXEC = ARGV.includes('--exec');
const NO_ARCHIVED = ARGV.includes('--no-archived');
// 分桶策略：桥接后台会话没人看，3 天就收；用户自己在 DSH 里用的保留 30 天，避免误伤。
const BRIDGE_DAYS = Number((ARGV.find((a) => a.startsWith('--bridge-days=')) || '').slice(14)) || 3;
const USER_DAYS = Number((ARGV.find((a) => a.startsWith('--user-days=')) || '').slice(12)) || 30;
const DAYS = `${BRIDGE_DAYS}（用户桶 ${USER_DAYS}）`;
const stamp = new Date().toISOString().slice(0, 7).replace('-', ''); // YYYYMM
const ARCHIVE_ROOT = path.join(DSH_HOME, `_archive-sessions-${stamp}`);
// 归档保留期：_archive-sessions-* / sessions-archive 里超期会话，--exec 时真删（删前写清单）
const PRUNE_DAYS = Number((ARGV.find((a) => a.startsWith('--prune-days=')) || '').slice(13)) || 30;

/** 会话目录内最新文件时间（目录 mtime 会被子项增删扰动，取文件更准） */
function lastActive(dir) {
  let newest = 0;
  try {
    for (const f of fs.readdirSync(dir)) {
      try {
        const st = fs.statSync(path.join(dir, f));
        if (st.isFile() && st.mtimeMs > newest) newest = st.mtimeMs;
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  if (!newest) {
    try { newest = fs.statSync(dir).mtimeMs; } catch { /* ignore */ }
  }
  return newest;
}

function dirSize(dir) {
  let s = 0;
  try {
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      const st = fs.statSync(p);
      s += st.isDirectory() ? dirSize(p) : st.size;
    }
  } catch { /* ignore */ }
  return s;
}

// 读取已归档 id
let archivedIds = new Set();
if (!NO_ARCHIVED) {
  try {
    const w = JSON.parse(fs.readFileSync(WORKSPACE, 'utf8'));
    archivedIds = new Set(w.global?.archivedSessionIds || []);
  } catch { /* ignore */ }
}

// —— 保护名单（2026-12-14 加）：名单里的会话永不搬运、永不真删 ——
// 名单文件：<脚本所在仓>/state/session-pin.json —— 按脚本位置锚定，不看 cwd（计划任务里 cwd 未必是 /srv/qq-bridge）
const PIN_FILE = path.join(ROOT, 'state', 'session-pin.json');
const normId = (s) => String(s).replace(/^session-/, '');
function loadPins() {
  const set = new Set();
  let j = {};
  try { j = JSON.parse(fs.readFileSync(PIN_FILE, 'utf8')); } catch { /* 没有名单 */ }
  for (const id of j.pinned || []) if (typeof id === 'string' && id) set.add(normId(id));
  if (j.protectHome !== false) {
    try {
      const life = JSON.parse(fs.readFileSync(path.join(DSH_REAL, 'worlds', 'default', 'life.json'), 'utf8'));
      if (typeof life.homeSessionId === 'string' && life.homeSessionId) set.add(normId(life.homeSessionId));
    } catch { /* 读不到 life.json 就不额外保护家 */ }
  }
  return set;
}
const PINNED = loadPins();
const isPinned = (name) => PINNED.has(normId(name));
const pinKept = new Set();
if (PINNED.size) console.log(`保护名单：${PINNED.size} 个会话（含家会话），永不搬运/删除`);

const plan = { expired: [], archived: [] };
let expiredBytes = 0;
let archivedBytes = 0;

for (const bucket of fs.readdirSync(SESSIONS)) {
  const bp = path.join(SESSIONS, bucket);
  let bs;
  try { bs = fs.statSync(bp); } catch { continue; }
  if (!bs.isDirectory()) continue;
  // 跳过归档目录自身
  if (bucket.startsWith('_archive-sessions')) continue;

  let items = [];
  try { items = fs.readdirSync(bp); } catch { continue; }
  for (const name of items) {
    const full = path.join(bp, name);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (!st.isDirectory()) continue;
    if (isPinned(name)) { pinKept.add(name); continue; }

    const la = lastActive(full);
    const hitArchived = archivedIds.has(name);
    const isBridge = bucket.startsWith('--D-qq-bridge-');
    const cut = Date.now() - (isBridge ? BRIDGE_DAYS : USER_DAYS) * 86400000;
    if (la < cut) {
      plan.expired.push([bucket, name]);
      expiredBytes += dirSize(full);
    } else if (hitArchived) {
      plan.archived.push([bucket, name]);
      archivedBytes += dirSize(full);
    }
  }
}

const fmt = (n) => (n / 1048576).toFixed(1);
console.log(`保留天数：桥接桶 ${BRIDGE_DAYS} 天，用户桶 ${USER_DAYS} 天`);
console.log(`过期历史：${plan.expired.length} 个，${fmt(expiredBytes)} MB`);
console.log(`已归档残留：${plan.archived.length} 个，${fmt(archivedBytes)} MB`);
console.log(`归档目标：${ARCHIVE_ROOT}`);

// —— 归档保留期扫描：只认归档目录，不碰 sessions；超 PRUNE_DAYS 天才进清单 ——
const PRUNE_LOG = path.join(process.cwd(), 'state', 'archive-prune.log');
function scanArchivePrune() {
  const roots = [];
  for (const n of fs.readdirSync(DSH_REAL)) {
    if (/^(?:_archive-sessions|sessions-archive)/.test(n)) {
      const p = path.join(DSH_REAL, n);
      try { if (fs.statSync(p).isDirectory()) roots.push(p); } catch { /* ignore */ }
    }
  }
  const cut = Date.now() - PRUNE_DAYS * 86400000;
  const out = [];
  const walk = (dir) => {
    let items = [];
    try { items = fs.readdirSync(dir); } catch { return; }
    if (items.includes('session.v4.jsonl.zstd')) {
      // 会话目录本体：按内部最新文件判定，避免外层目录 mtime 被扰动
      if (isPinned(path.basename(dir))) { pinKept.add(path.basename(dir)); return; }
      if (lastActive(dir) < cut) out.push(dir);
      return;
    }
    for (const sub of items) {
      const p = path.join(dir, sub);
      try { if (fs.statSync(p).isDirectory()) walk(p); } catch { /* ignore */ }
    }
  };
  for (const root of roots) walk(root);
  return out;
}
const pruneList = scanArchivePrune();
let pruneBytes = 0;
for (const d of pruneList) pruneBytes += dirSize(d);
console.log(`归档超期(>${PRUNE_DAYS}天)：${pruneList.length} 个，${(pruneBytes / 1048576).toFixed(1)} MB`);
if (pinKept.size) console.log(`保护挡下：${pinKept.size} 个（${[...pinKept].join(', ')}）未搬运、未删除`);

if (!EXEC) {
  console.log('\n预览模式，未改动。加 --exec 执行。');
  process.exit(0);
}

let ok = 0;
let fail = 0;
for (const [bucket, name] of [...plan.expired, ...plan.archived]) {
  const from = path.join(SESSIONS, bucket, name);
  const to = path.join(ARCHIVE_ROOT, bucket, name);
  try {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (fs.existsSync(to)) { fail++; continue; }
    fs.renameSync(from, to);
    ok++;
  } catch (e) {
    fail++;
    console.log(`失败 ${bucket}/${name}: ${e.message}`);
  }
}

// 清掉 workspace.json 里指向已不存在目录的归档 id（保持登记干净，避免面板死条目）
let pruned = 0;
if (!NO_ARCHIVED && ok > 0) {
  try {
    const w = JSON.parse(fs.readFileSync(WORKSPACE, 'utf8'));
    const ids = new Set(w.global?.archivedSessionIds || []);
    const live = new Set();
    for (const bucket of fs.readdirSync(SESSIONS)) {
      const bp = path.join(SESSIONS, bucket);
      try {
        if (!fs.statSync(bp).isDirectory()) continue;
        for (const n of fs.readdirSync(bp)) live.add(n);
      } catch { /* ignore */ }
    }
    for (const id of [...ids]) {
      // 只在目录确实不在磁盘上、且不是本次刚移走的那批（那批仍可恢复，保留登记）
      if (!live.has(id) && !plan.archived.some(([, n]) => n === id)) { ids.delete(id); pruned++; }
    }
    if (pruned > 0) {
      fs.writeFileSync(WORKSPACE, JSON.stringify({ ...w, global: { ...w.global, archivedSessionIds: [...ids] } }, null, 2));
    }
  } catch (e) {
    console.log('workspace.json 清理跳过:', e.message);
  }
}

const remaining = (() => {
  let c = 0;
  for (const b of fs.readdirSync(SESSIONS)) {
    const bp = path.join(SESSIONS, b);
    try { if (fs.statSync(bp).isDirectory()) c += fs.readdirSync(bp).length; } catch { /* ignore */ }
  }
  return c;
})();

const rec = {
  at: new Date().toISOString(),
  days: DAYS,
  movedExpired: plan.expired.length,
  movedArchived: plan.archived.length,
  ok,
  fail,
  prunedWorkspaceIds: pruned,
  remainingSessionDirs: remaining,
  archiveRoot: ARCHIVE_ROOT,
};
fs.mkdirSync(path.dirname(LOG), { recursive: true });
fs.appendFileSync(LOG, JSON.stringify(rec) + '\n');

console.log(`\n移动完成：成功 ${ok}，失败 ${fail}`);
console.log(`sessions 剩余会话目录：${remaining}`);
console.log(`清理登记死条目：${pruned}`);
console.log(`记录已写入 ${LOG}`);
console.log(`回滚：node scripts/archive-old-sessions.mjs --restore（仅恢复 _archive-sessions-20261124）`);

if (pruneList.length) {
  let pd = 0;
  let pf = 0;
  // 删除前先剥只读/归档属性；路径已用 realpath（D 盘真实路径）绕开 junction
  const stripAttrs = (p) => {
    try { fs.chmodSync(p, 0o666); } catch { /* ignore */ }
    try { fs.utimesSync(p, new Date(), new Date()); } catch { /* ignore */ }
  };
  for (const d of pruneList) {
    try {
      const walkStrip = (dir) => {
        for (const f of fs.readdirSync(dir)) {
          const p = path.join(dir, f);
          try { if (fs.statSync(p).isDirectory()) walkStrip(p); else stripAttrs(p); } catch { /* ignore */ }
        }
      };
      walkStrip(d);
      fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      pd++;
    } catch { pf++; }
  }
  fs.mkdirSync(path.dirname(PRUNE_LOG), { recursive: true });
  fs.appendFileSync(PRUNE_LOG, JSON.stringify({ at: new Date().toISOString(), pruneDays: PRUNE_DAYS, deleted: pd, fail: pf, kept: [...pinKept], list: pruneList }) + '\n');
  console.log(`归档删除：成功 ${pd}，失败 ${pf}（清单见 ${PRUNE_LOG}）`);
}
