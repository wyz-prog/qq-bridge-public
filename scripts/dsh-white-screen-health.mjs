#!/usr/bin/env node
/**
 * dsh-white-screen-health.mjs — 白屏防护链路健康快照（2026-12-13）
 *
 * 输出一行可读指标，同时追加一条 JSON 到 state/white-screen-health.jsonl，
 * 用来回答「家会话在长多大、有没有超线、上次搬家/体检是什么时候」。
 *
 * 只读，不改任何文件（health.jsonl 只追加）。
 *
 * 用法：
 *   node scripts/dsh-white-screen-health.mjs          # 一行文本
 *   node scripts/dsh-white-screen-health.mjs --json   # 一行 JSON
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DSH_HOME = process.env.DSH_HOME || '/srv/\agent-data\\.dsh';
const SESSIONS = path.join(DSH_HOME, 'sessions');
const LIFE = path.join(DSH_HOME, 'worlds', 'default', 'life.json');
const GUARD_LOG = path.join(ROOT, 'logs', 'dsh-session-size-guard.log');
const MOVE_AUDIT = path.join(ROOT, 'state', 'dsh-session-auto-move.jsonl');
const OUT = path.join(ROOT, 'state', 'white-screen-health.jsonl');
const FILE = 'session.v4.jsonl.zstd';
const WARN_MB = 80, CRIT_MB = 150;
const JSON_OUT = process.argv.includes('--json');

const homeId = (() => {
  try { return JSON.parse(fs.readFileSync(LIFE, 'utf8')).homeSessionId || null; } catch { return null; }
})();

let count = 0, total = 0, homeMb = 0, over = 0, crit = 0;
const walk = (dir, depth) => {
  let items;
  try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const it of items) {
    const full = path.join(dir, it.name);
    if (it.isDirectory()) { if (depth < 3) walk(full, depth + 1); continue; }
    if (it.name !== FILE) continue;
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    const mb = st.size / 1048576;
    count++; total += mb;
    if (mb >= WARN_MB) over++;
    if (mb >= CRIT_MB) crit++;
    if (homeId && path.basename(path.dirname(full)) === homeId) homeMb = mb;
  }
};
walk(SESSIONS, 0);

const lastLine = (p) => {
  try {
    const lines = fs.readFileSync(p, 'utf8').trim().split('\n');
    return lines[lines.length - 1] || null;
  } catch { return null; }
};
const lastGuard = lastLine(GUARD_LOG);
const lastMove = (() => {
  try {
    const l = lastLine(MOVE_AUDIT);
    return l ? JSON.parse(l) : null;
  } catch { return null; }
})();

const level = crit > 0 ? 'critical' : over > 0 ? 'warn' : 'ok';

/** 趋势：跟 20 小时前的快照比，算家会话日增与触线天数，用来提前预警而不是事后补救。 */
const history = (() => {
  try {
    return fs.readFileSync(OUT, 'utf8').trim().split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(r => r && typeof r.homeMb === 'number' && r.homeMb > 0);
  } catch { return []; }
})();
const ref = history.filter(r => Date.now() - Date.parse(r.at) > 20 * 3600e3).pop();
let homeMbPerDay = null, daysToWarn = null;
if (ref && ref.homeMb > 0) {
  const days = (Date.now() - Date.parse(ref.at)) / 86400e3;
  const d = (homeMb - ref.homeMb) / days;
  homeMbPerDay = +d.toFixed(2);
  if (d > 0.01) daysToWarn = Math.max(0, Math.round((WARN_MB - homeMb) / d));
}

const row = {
  at: new Date().toISOString(),
  level,
  sessions: count,
  totalMb: +total.toFixed(1),
  homeSessionId: homeId,
  homeMb: +homeMb.toFixed(1),
  overWarn: over,
  overCrit: crit,
  homeMbPerDay,
  daysToWarn,
  lastMoveAt: lastMove?.at ?? null,
  lastMoveAction: lastMove?.action ?? null,
};

try {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.appendFileSync(OUT, JSON.stringify(row) + '\n', 'utf8');
  fs.writeFileSync(path.join(ROOT, 'state', 'white-screen-status.json'), JSON.stringify(row, null, 2), 'utf8');
} catch { /* 只读场景下失败不影响输出 */ }

const trend = homeMbPerDay === null ? '家日增 待积累'
  : homeMbPerDay <= 0.01 ? '家会话没长'
  : `家日增 ${homeMbPerDay}MB${daysToWarn !== null ? `，约 ${daysToWarn} 天触 80MB` : ''}`;
const text = `白屏链路 ${level.toUpperCase()}｜家会话 ${row.homeMb}MB（${trend}）｜会话 ${row.sessions} 个/${row.totalMb}MB｜超 80MB ${over} 个、超 150MB ${crit} 个｜上次搬家 ${row.lastMoveAt ?? '无'}`;
console.log(JSON_OUT ? JSON.stringify(row) : text);
process.exit(crit > 0 ? 2 : over > 0 ? 1 : 0);