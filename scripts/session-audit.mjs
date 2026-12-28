#!/usr/bin/env node
/**
 * session-audit.mjs — 会话体积/年龄体检（只读，不改任何文件）
 *
 * 为什么需要（2026-12-12）：
 *   三个会话清理脚本（archive-old-sessions / auto-clean-sessions / prune-dsh-sessions）
 *   全都只按「多久没动」清，没有一行代码读单文件大小。结果是
 *   1372 个会话文件 / 294.7 MB 长期躺着，单个最大 25.2 MB；315 MB 的会话直接把宿主撑到 OOM。
 *   社区做法（LangGraph checkpointer TTL / LangSmith TTL）是「时间窗口 + 批量清扫上限」两条一起配，
 *   而不是只看时间。本脚本先把「能回收多少」量出来，再决定改哪条清理策略。
 *
 * 用法：
 *   node scripts/session-audit.mjs                  # 人读报告
 *   node scripts/session-audit.mjs --json           # 机器读
 *   node scripts/session-audit.mjs --max-mb 8 --keep-days 30
 *   node scripts/session-audit.mjs --dir <会话目录>
 *
 * 判据口径：
 *   · 只读：不删、不归档、不改 mtime。
 *   · 退出码恒为 0——这是体检不是门禁；要卡阈值请由调用方读 --json 的 reclaimableMB。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}
const DIR = arg('dir', process.env.SESSIONS_DIR || 'D:/agent-data/.dsh/sessions');
const MAX_MB = Number(arg('max-mb', '8'));
const KEEP_DAYS = Number(arg('keep-days', '30'));
const JSON_OUT = process.argv.includes('--json');

function walk(dir, out = []) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile()) {
      try {
        const st = fs.statSync(p);
        out.push({ p, size: st.size, mtime: st.mtimeMs });
      } catch { /* 单个文件读不到就跳过 */ }
    }
  }
  return out;
}

if (!fs.existsSync(DIR)) {
  const msg = `会话目录不存在：${DIR}（可用 --dir 或 SESSIONS_DIR 指定）`;
  if (JSON_OUT) console.log(JSON.stringify({ ok: false, error: msg }));
  else console.error(msg);
  process.exit(0);
}

const files = walk(DIR);
const now = Date.now();
const MB = (n) => Math.round((n / 1048576) * 10) / 10;
const totalBytes = files.reduce((s, f) => s + f.size, 0);
const maxFile = files.reduce((a, f) => (f.size > (a?.size || 0) ? f : a), null);

const buckets = [
  { label: '≤7 天', max: 7, n: 0, bytes: 0 },
  { label: '8–30 天', max: 30, n: 0, bytes: 0 },
  { label: '31–90 天', max: 90, n: 0, bytes: 0 },
  { label: '>90 天', max: Infinity, n: 0, bytes: 0 },
];
for (const f of files) {
  const days = (now - f.mtime) / 86400000;
  const b = buckets.find((x) => days <= x.max);
  b.n += 1; b.bytes += f.size;
}

const keepMs = KEEP_DAYS * 86400000;
const maxBytes = MAX_MB * 1048576;
const oversized = files.filter((f) => f.size > maxBytes);
const aged = files.filter((f) => now - f.mtime > keepMs);
const reclaimSet = new Set([...oversized, ...aged].map((f) => f.p));
const reclaimBytes = [...reclaimSet].reduce((s, p) => s + (files.find((f) => f.p === p)?.size || 0), 0);

const report = {
  ok: true,
  dir: DIR,
  thresholds: { maxFileMB: MAX_MB, keepDays: KEEP_DAYS },
  count: files.length,
  totalMB: MB(totalBytes),
  maxFile: maxFile ? { path: path.relative(DIR, maxFile.p), sizeMB: MB(maxFile.size), ageDays: Math.round((now - maxFile.mtime) / 86400000) } : null,
  buckets: buckets.map((b) => ({ label: b.label, n: b.n, MB: MB(b.bytes) })),
  oversized: { n: oversized.length, MB: MB(oversized.reduce((s, f) => s + f.size, 0)) },
  aged: { n: aged.length, MB: MB(aged.reduce((s, f) => s + f.size, 0)) },
  reclaimable: { n: reclaimSet.size, MB: MB(reclaimBytes) },
  top5: files.sort((a, b) => b.size - a.size).slice(0, 5).map((f) => ({
    path: path.relative(DIR, f.p), sizeMB: MB(f.size), ageDays: Math.round((now - f.mtime) / 86400000),
  })),
};

// ── 归档（N6b，2026-12-12）────────────────────────────────────────────
// 风险点：删会话 = 永久丢上下文，所以我只做"搬"，不删，并留 manifest 可一键搬回。
// 候选口径：超过 KEEP_DAYS 没动过的（活跃会话再大也不碰——那正是 OOM 场景，该提醒搬家而不是清掉）。
// 用法：--sweep [--dry-run] 归档；--restore <manifest> 全部搬回。
const SWEEP = process.argv.includes('--sweep');
const DRY_RUN = process.argv.includes('--dry-run');
const ARCHIVE_ROOT = process.env.SESSIONS_ARCHIVE || path.join(path.dirname(DIR), 'sessions-archive');
const EVENTS = process.env.COORD_EVENTS || path.join(os.homedir(), '.workbuddy', 'coord', 'events.log');
const RESTORE = arg('restore', '');

function logEvent(text) {
  try {
    fs.mkdirSync(path.dirname(EVENTS), { recursive: true });
    const d = new Date(); const p2 = (n) => String(n).padStart(2, '0');
    fs.appendFileSync(EVENTS, `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())} | qq-bridge | [会话归档] ${text}\n`);
  } catch { /* 旁证，不挡归档 */ }
}
function moveFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try { fs.renameSync(from, to); }
  catch { fs.copyFileSync(from, to); fs.unlinkSync(from); }   // 跨盘时 rename 会失败
}

if (RESTORE) {
  let man;
  try { man = JSON.parse(fs.readFileSync(RESTORE, 'utf8')); }
  catch { console.error(`读不到 manifest：${RESTORE}`); process.exit(1); }
  let back = 0;
  for (const it of man.items || []) {
    const from = path.join(path.dirname(RESTORE), 'files', it.rel);
    const to = path.join(DIR, it.rel);
    try { if (fs.existsSync(from)) { moveFile(from, to); back += 1; } } catch { /* 单个失败不中断 */ }
  }
  logEvent(`restore ${back}/${(man.items || []).length} 个（manifest=${path.basename(RESTORE)}）`);
  console.log(`已搬回 ${back} / ${(man.items || []).length} 个会话文件`);
  process.exit(0);
}

if (SWEEP) {
  const cand = files.filter((f) => now - f.mtime > keepMs);
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const dest = path.join(ARCHIVE_ROOT, stamp);
  const manifest = path.join(dest, 'manifest.json');
  const items = cand.map((f) => ({ rel: path.relative(DIR, f.p), size: f.size, mtime: f.mtime }));
  if (DRY_RUN || !cand.length) {
    console.log(`将归档 ${cand.length} 个 / ${MB(cand.reduce((s, f) => s + f.size, 0))} MB（>${KEEP_DAYS} 天没动；--dry-run 不动手）`);
    for (const it of items.slice(0, 10)) console.log(`  ${(it.size / 1024).toFixed(0).padStart(6)} KB  ${it.rel}`);
    process.exit(0);
  }
  let moved = 0;
  for (const it of items) {
    try { moveFile(path.join(DIR, it.rel), path.join(dest, 'files', it.rel)); moved += 1; } catch { /* 单个失败不中断 */ }
  }
  fs.writeFileSync(manifest, JSON.stringify({ archivedAt: new Date().toISOString(), from: DIR, keepDays: KEEP_DAYS, items }, null, 2));
  logEvent(`归档 ${moved}/${items.length} 个 → ${dest}（manifest=${path.basename(manifest)}）`);
  console.log(`已归档 ${moved} / ${items.length} 个会话文件 → ${dest}`);
  console.log(`搬回：node scripts/session-audit.mjs --restore "${manifest}"`);
  process.exit(0);
}

if (JSON_OUT) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

console.log(`会话体检 — ${DIR}`);
console.log(`共 ${report.count} 个文件，合计 ${report.totalMB} MB；阈值：单文件 > ${MAX_MB} MB 或 ${KEEP_DAYS} 天未动。`);
console.log('');
console.log('年龄分布');
for (const b of report.buckets) console.log(`  ${b.label.padEnd(9)} ${String(b.n).padStart(5)} 个   ${String(b.MB).padStart(8)} MB`);
console.log('');
console.log(`超大文件（> ${MAX_MB} MB）：${report.oversized.n} 个，${report.oversized.MB} MB`);
console.log(`陈旧文件（> ${KEEP_DAYS} 天）：${report.aged.n} 个，${report.aged.MB} MB`);
console.log(`可回收合计：${report.reclaimable.n} 个，${report.reclaimable.MB} MB`);
if (report.maxFile) console.log(`最大单文件：${report.maxFile.path}（${report.maxFile.sizeMB} MB，${report.maxFile.ageDays} 天前）`);
console.log('');
console.log('体积前 5');
for (const f of report.top5) console.log(`  ${String(f.sizeMB).padStart(7)} MB  ${String(f.ageDays).padStart(4)} 天  ${f.path}`);
console.log('');
console.log('说明：本脚本只读，不删不改；回收策略需另行落地（见 docs/协同补足动工计划-20261212.md A3）。');
