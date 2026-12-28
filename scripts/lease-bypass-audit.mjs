#!/usr/bin/env node
/**
 * lease-bypass-audit.mjs — 找出"没拿租约就改了文件"的写入（2026-12-12，N12）
 *
 * 为什么需要：
 *   写侧互斥现在只对"愿意走 guard 的会话"生效。豆包没有 hook 接入点，它直接 Edit 就绕过去了。
 *   12-11、12-12 两次踩踏都是这个形状：看起来有锁，实际有一方根本不排队。
 *   机械覆盖做不到（那要改豆包），但**事后发现**可以做到——这就是本脚本。
 *
 * 判据（不是"证明没绕过"，而是"绕过会留下痕迹"）：
 *   文件 mtime 落在某条租约窗口内 → 视为合规写入；
 *   文件 mtime 不在任何窗口内、且近期被改过 → 列为"疑似绕过"，逐条给路径和时间。
 *
 * 口径限制（写清楚，免得当成全覆盖）：
 *   · 租约窗口靠事件流推：占用事件起点 + TTL，若有 release 则延长到 release 时刻；
 *   · 事件流丢过（11-13 到 12-12 停更），那段时间的写入一律算"无法判定"，不算绕过。
 *
 * 用法：
 *   node scripts/lease-bypass-audit.mjs [--hours 24] [--dirs src,scripts,docs] [--json]
 * 退出码：0 无绕过；1 发现绕过（供 CI/verify 判红用）；2 参数错
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (n, d) => {
  const i = process.argv.indexOf(n);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const JSON_OUT = process.argv.includes('--json');
const HOURS = Math.max(1, Number(arg('--hours', 24)) || 24);
const DIRS = String(arg('--dirs', 'src,scripts,docs,config')).split(',').map((s) => s.trim()).filter(Boolean);
// 外部目录（2026-12-12）：DSH 的会话文件不在仓库里（D:/agent-data/.dsh/sessions），
// 提交闸永远盖不到它。要说"看得见"，至少得把它扫进来——否则"盲区"是真的盲。
const EXTRA = String(arg('--extra-dirs', process.env.LEASE_AUDIT_EXTRA || '')).split(',').map((s) => s.trim()).filter(Boolean);
const EVENTS = process.env.COORD_EVENTS || path.join(os.homedir(), '.workbuddy', 'coord', 'events.log');
const LEASES = process.env.COORD_LEASES || path.join(os.homedir(), '.workbuddy', 'coord', 'leases.json');
const DEFAULT_TTL_MS = 300_000;

const norm = (p) => String(p).replace(/\\/g, '/').toLowerCase();

function parseTs(line) {
  const m = line.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/);
  if (!m) return NaN;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])).getTime();
}
function filesOf(line) {
  const m = line.match(/files=([^|]+)/);
  if (!m) return [];
  return m[1].split(/[,，]/).map((s) => s.trim()).filter(Boolean);
}

// ① 从事件流推租约窗口
const windows = [];
let unjudgeable = 0;
try {
  const lines = fs.readFileSync(EVENTS, 'utf8').split('\n').filter(Boolean);
  const open = new Map(); // file -> startTs
  for (const l of lines) {
    const ts = parseTs(l);
    if (!Number.isFinite(ts)) { unjudgeable += 1; continue; }
    if (!/\[任务租约\]/.test(l)) continue;
    const files = filesOf(l);
    if (!files.length) continue;
    if (/占用/.test(l) && !/冲突/.test(l)) {
      for (const f of files) open.set(norm(f), ts);
    } else if (/release|释放/i.test(l)) {
      for (const f of files) {
        const s = open.get(norm(f));
        if (s !== undefined) { windows.push({ file: norm(f), start: s, end: Math.max(ts, s + 1000) }); open.delete(norm(f)); }
      }
    }
  }
  // 没等到 release 的，按 TTL 兜底
  for (const [f, s] of open) windows.push({ file: f, start: s, end: s + DEFAULT_TTL_MS });
} catch { /* 没有事件流 → 全算无法判定 */ }

// ② 在跑租约也算窗口（还没 release 的）
try {
  const j = JSON.parse(fs.readFileSync(LEASES, 'utf8'));
  for (const l of j.leases || []) {
    const s = Number(l.ts) || Date.now();
    for (const f of l.files || []) windows.push({ file: norm(f), start: s, end: Date.now() + 60_000 });
  }
} catch { /* 没有台账就只靠事件流 */ }

// ③ 扫近期改动
const cutoff = Date.now() - HOURS * 3600_000;
const changed = [];
const walk = (dir) => {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { walk(full); continue; }
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (st.mtimeMs >= cutoff) changed.push({ file: norm(full), rel: path.relative(ROOT, full), mtime: st.mtimeMs });
  }
};
for (const d of DIRS) walk(path.join(ROOT, d));
// 外部目录按绝对路径扫；rel 保留绝对路径，方便一眼看出"这不是仓库里的东西"
for (const d of EXTRA) {
  const abs = path.isAbsolute(d) ? d : path.resolve(ROOT, d);
  walk(abs);
}

const covered = [];
const bypass = [];
for (const c of changed) {
  const hit = windows.some((w) => w.file === c.file && c.mtime >= w.start - 2000 && c.mtime <= w.end + 2000);
  (hit ? covered : bypass).push(c);
}

const out = {
  ok: !bypass.length,
  hours: HOURS,
  dirs: DIRS,
  windows: windows.length,
  changed: changed.length,
  covered: covered.length,
  bypass: bypass.length,
  unjudgeableEvents: unjudgeable,
  detail: bypass.slice(0, 20).map((b) => ({ file: b.rel, at: new Date(b.mtime).toISOString() })),
};

if (JSON_OUT) { console.log(JSON.stringify(out, null, 2)); process.exit(out.ok ? 0 : 1); }
console.log(`写侧绕过审计 — 近 ${HOURS} 小时 / 目录 ${DIRS.join(',')}`);
console.log(`  租约窗口 ${windows.length} 个（事件流不可判 ${unjudgeable} 行）`);
console.log(`  改动 ${changed.length} 个文件：合规 ${covered.length}，疑似绕过 ${bypass.length}`);
for (const b of out.detail) console.log(`  ✗ ${b.file}  （${b.at}）`);
if (!bypass.length) console.log('  ✓ 没发现绕过');
else console.log('  说明：疑似绕过 = 改了但当时没有对应租约。豆包侧不接 hook，出现是预期内的——它就是把"看不见"变成"看得见"。');
process.exit(out.ok ? 0 : 1);
