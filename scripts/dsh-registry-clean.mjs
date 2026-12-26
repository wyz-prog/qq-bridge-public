#!/usr/bin/env node
/**
 * dsh-registry-clean.mjs — 清 workspace.json 里的「登记了但目录不存在」死条目（2026-12-16）
 *
 * 为什么需要：
 *   workspace.json 是 DSH 的内存态周期回写文件（见 probe-archive-memory.mjs 注释：
 *   「界面读的是 session/list 内存态，不是 workspace.json 文件」）。DSH 活着时改磁盘，
 *   下一次回写就按内存把死条目写回来 —— 12-14 手工清过一条，12-16 01:13 又出现了。
 *   只有 DSH 死透的那一小段窗口里改，才改得住。
 *
 * 判定口径（只认三种 id 形态，别的一律不碰）：
 *   session-<uuid> / <uuid> / im:...:dm:... —— 前两种查磁盘，第三种是 IM 会话标识、
 *   本来就不在 sessions 下（12-14 那次误报就是它），一律保留。
 *
 * 安全边界：
 *   · 默认只报告（dry-run）；--apply 才写。
 *   · 写前整份备份 workspace.json.bak-regclean-<时间戳>。
 *   · 原子写：同目录 .tmp + rename，不先清空正式文件。
 *   · 家会话（life.json homeSessionId）与 session-pin.json 里的 id 永不删。
 *   · 只动 tables.workspaces.*.sessionIds，不碰 archivedSessionIds / unit / global。
 *
 * 用法：
 *   node scripts/dsh-registry-clean.mjs            # 只报告
 *   node scripts/dsh-registry-clean.mjs --apply    # 真写
 *   node scripts/dsh-registry-clean.mjs --json
 */
import fs from 'node:fs';
import path from 'node:path';

const DSH_HOME = process.env.DSH_HOME || '/srv/\agent-data\\.dsh';
const WS_FILE = path.join(DSH_HOME, 'storages', 'workspace.json');
const SESSIONS = path.join(DSH_HOME, 'sessions');
const LIFE = path.join(DSH_HOME, 'worlds', 'default', 'life.json');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const PIN_FILE = path.join(ROOT, 'state', 'session-pin.json');

const APPLY = process.argv.includes('--apply');
const JSON_OUT = process.argv.includes('--json');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function idOf(name) {
  if (UUID_RE.test(name)) return name;
  if (name.startsWith('session-') && UUID_RE.test(name.slice(8))) return name.slice(8);
  return null;
}

/** 磁盘上真实存在的会话 id 集合（裸 uuid）。 */
function existingIds() {
  const set = new Set();
  const walk = (dir, depth) => {
    let items;
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      if (!it.isDirectory()) continue;
      const full = path.join(dir, it.name);
      const id = idOf(it.name);
      if (id) set.add(id);
      if (depth < 3) walk(full, depth + 1);
    }
  };
  walk(SESSIONS, 0);
  return set;
}

function keepIds() {
  const keep = new Set();
  try {
    const j = JSON.parse(fs.readFileSync(LIFE, 'utf8'));
    if (typeof j.homeSessionId === 'string') keep.add(idOf(j.homeSessionId) || j.homeSessionId);
  } catch { /* 读不到就不额外保护 */ }
  try {
    const p = JSON.parse(fs.readFileSync(PIN_FILE, 'utf8'));
    for (const x of p.pinned || []) keep.add(idOf(String(x)) || String(x));
  } catch { /* 没有 pin 名单 */ }
  keep.delete(null);
  return keep;
}

/** 第三种形态：IM 会话（im:weixin_xxx:dm:yyy），不是 DSH 会话目录，永远保留。 */
function isForeign(id) { return /^im:/.test(String(id)) || !idOf(String(id)); }

const onDisk = existingIds();
const keep = keepIds();
let ws;
try { ws = JSON.parse(fs.readFileSync(WS_FILE, 'utf8')); }
catch (e) { console.error(`读不到 workspace.json：${e.message}`); process.exit(2); }

const removed = [];
const keptForeign = [];
let before = 0;
const workspaces = (ws.tables && ws.tables.workspaces) || {};
for (const [wsId, w] of Object.entries(workspaces)) {
  if (!Array.isArray(w.sessionIds)) continue;
  before += w.sessionIds.length;
  w.sessionIds = w.sessionIds.filter((sid) => {
    const id = idOf(String(sid));
    if (isForeign(sid)) { keptForeign.push({ ws: wsId, sid }); return true; }
    if (keep.has(id)) return true;
    if (onDisk.has(id)) return true;
    removed.push({ ws: wsId, sid });
    return false;
  });
}

const after = Object.values(workspaces).reduce((s, w) => s + (Array.isArray(w.sessionIds) ? w.sessionIds.length : 0), 0);
const report = {
  at: new Date().toISOString(),
  apply: APPLY,
  onDiskIds: onDisk.size,
  sessionIdsBefore: before,
  sessionIdsAfter: APPLY ? after : before - removed.length,
  removed,
  foreignKept: keptForeign.length,
};
if (JSON_OUT) process.stdout.write(JSON.stringify(report, null, 2) + '\n');
else {
  console.log(`登记清理  ${report.at}  ${APPLY ? '（--apply 真写）' : '（dry-run，不动文件）'}`);
  console.log(`  磁盘上真实会话 ${report.onDiskIds} 个 ｜ sessionIds ${before} → ${report.sessionIdsAfter}`);
  console.log(`  外部 id（im: 等，非会话目录）保留 ${keptForeign.length} 个，不动`);
  if (!removed.length) console.log('  没有死条目。');
  else for (const r of removed) console.log(`  将移除  ${r.ws}  →  ${r.sid}`);
}

if (!APPLY) process.exit(0);
if (!removed.length) { console.log('  无需写盘。'); process.exit(0); }

// 熔断（2026-12-16 加）：这条脚本会在 DSH 死透的窗口里自动跑，扫描一旦走空
// （盘符变了、sessions 被搬走、权限失败）就会把整张 sessionIds 当死条目清光。
// 所以两道上限：磁盘上一个会话都没找到 → 拒绝；要删的超过 3 成 → 拒绝，等人看。
const budget = Math.max(5, Math.floor(before * 0.3));
if (onDisk.size === 0) {
  console.error('  熔断：磁盘上一个会话都没扫到（sessions 路径不对或读不到），拒绝写盘。');
  process.exit(4);
}
if (removed.length > budget) {
  console.error(`  熔断：要删 ${removed.length} 条，超过上限 ${budget} 条，拒绝写盘（先人工核）。`);
  process.exit(4);
}

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const bak = `${WS_FILE}.bak-regclean-${stamp}`;
try { fs.copyFileSync(WS_FILE, bak); } catch (e) { console.error(`备份失败，放弃写盘：${e.message}`); process.exit(3); }
const tmp = `${WS_FILE}.tmp`;
fs.writeFileSync(tmp, JSON.stringify(ws), 'utf8');
JSON.parse(fs.readFileSync(tmp, 'utf8')); // 写前自校验：解析不了就不替换
fs.renameSync(tmp, WS_FILE);
console.log(`  已写盘（备份 ${path.basename(bak)}）`);
process.exit(0);
