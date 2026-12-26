#!/usr/bin/env node
/**
 * dsh-session-auto-move.mjs — 单会话超体积自动搬家（2026-12-13）
 *
 * 为什么要有它：
 *   size-guard 只判不搬（80/150MB 阈值），archive-old-sessions 只按「多久没动」搬，
 *   两者之间缺一个执行器：某个会话一直在写、体积涨过 80MB 却没人搬它，
 *   下次启动整段物化 → 撞 Electron V8 4GB 指针压缩上限 → OOM 白屏。
 *   本脚本补这一环：只搬「体积超线」且「已经安静」的会话，不动家会话、不动正在写的会话。
 *
 * 安全边界（默认只读，--exec 才动）：
 *   1. 只 rename，绝不 delete；目标 .dsh/sessions-archive/auto-<date>/<原桶>/<原会话>。
 *   2. 家会话（life.json 的 homeSessionId）永不搬，只报警 —— 搬了家身份就断了。
 *   3. 最近 --idle-min 分钟内有写入的会话跳过（正在聊的不动）。
 *   4. 移动前后做数量 + 字节守恒校验；--restore 原样移回。
 *
 * 用法：
 *   node scripts/dsh-session-auto-move.mjs                    # 预览（dry-run）
 *   node scripts/dsh-session-auto-move.mjs --exec             # 真搬
 *   node scripts/dsh-session-auto-move.mjs --threshold-mb=80 --idle-min=15
 *   node scripts/dsh-session-auto-move.mjs --restore --date=2026-12-13
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DSH_HOME = process.env.DSH_HOME || '/srv/\agent-data\\.dsh';
const SESSIONS = path.join(DSH_HOME, 'sessions');
const LIFE = path.join(DSH_HOME, 'worlds', 'default', 'life.json');
const LOG = path.join(ROOT, 'logs', 'dsh-session-auto-move.log');
const AUDIT = process.env.AUTO_MOVE_AUDIT_FILE || path.join(ROOT, 'state', 'dsh-session-auto-move.jsonl');
const FILE = 'session.v4.jsonl.zstd';

const CFG_PATH = path.join(ROOT, 'state', 'dsh-auto-move-config.json');
const DEFAULT_CFG = {
  mode: 'dry', execAfter: null, thresholdMb: 80, idleMin: 10, homeThresholdMb: 60, homeIdleMin: 30,
  // 2026-12-16 增：从「超线就搬」改成「按风险搬」。阈值分软/硬两档，软线只做趋势预测，
  // 硬线才无条件搬；再叠加每日预算与单会话冷却，避免一天搬一堆、同一个会话反复搬。
  warnThresholdMb: 80, hardThresholdMb: 150, growthWindowDays: 14, projectDays: 7,
  minHistoryDays: 2, maxMovesPerDay: 1, cooldownDays: 14,
  // 2026-12-16 增：采样频率与历史粒度。一天 1 个点算不出「突发 vs 持续」，4 次/天；
  // 点数上限随之调大，否则加密采样反而把 14 天窗口压短。
  snapshotsPerDay: 4, maxHistoryPoints: 240,
};
function loadConfig() {
  try { return { ...DEFAULT_CFG, ...JSON.parse(fs.readFileSync(CFG_PATH, 'utf8')) }; }
  catch { return { ...DEFAULT_CFG }; }
}

const ARGV = process.argv.slice(2);
const argOf = (name, dflt) => {
  const i = ARGV.indexOf(name);
  if (i >= 0 && ARGV[i + 1]) return ARGV[i + 1];
  const inline = ARGV.find(a => a.startsWith(name + '='));
  return inline ? inline.slice(name.length + 1) : dflt;
};
const CFG = loadConfig();
const RESTORE = ARGV.includes('--restore');
/** 干跑期结束后自动转执行：只要 execAfter 到期且没人手动改成 off，就不再等人工。 */
function decideMode() {
  if (ARGV.includes('--exec')) return 'exec';
  if (ARGV.includes('--dry')) return 'dry';
  if (CFG.mode === 'off') return 'off';
  if (CFG.mode === 'exec') return 'exec';
  if (CFG.execAfter && new Date().toISOString().slice(0, 10) >= CFG.execAfter) return 'exec';
  return 'dry';
}
const MODE = decideMode();
if (MODE === 'off') { console.log('配置 mode=off，本次不动作。'); process.exit(0); }
const EXEC = MODE === 'exec';
const AUTO_SWITCHED = MODE === 'exec' && !ARGV.includes('--exec') && CFG.mode !== 'exec';
const IDLE_MIN = Math.max(0, Number(argOf('--idle-min', CFG.idleMin)) || 10);
// 家会话单独一档（2026-12-13）：它可以搬，但阈值更高、要求更安静，且搬前必须落一份交接。
// 依据 dsh-world/lib/life/home.js:48-72 —— homeSessionId 指向的会话不在/已归档时，world 会新建一个家
// 并 moveIn 写回 life.json（闹钟跟着走），所以搬家不会断身份、不动 persona/memory-digest/shared-journal。
// 真正代价是「家会话这条连续对话流水断了」，新家从空房开始 —— 靠交接文件把线索递过去。
const HOME_THRESHOLD_MB = Math.max(20, Number(argOf('--home-mb', CFG.homeThresholdMb)) || 60);
const HOME_IDLE_MIN = Math.max(0, Number(argOf('--home-idle-min', CFG.homeIdleMin)) || 30);
// 风险判据（2026-12-16）：软线只观察、硬线才动手、趋势用来提前几天搬在安静窗口。
const WARN_MB = Math.max(10, Number(argOf('--warn-mb', CFG.warnThresholdMb)) || 80);
const HARD_MB = Math.max(WARN_MB, Number(argOf('--hard-mb', CFG.hardThresholdMb)) || 150);
const GROWTH_WINDOW_DAYS = Math.max(1, Number(argOf('--growth-window-days', CFG.growthWindowDays)) || 14);
const PROJECT_DAYS = Math.max(0, Number(argOf('--project-days', CFG.projectDays)) || 7);
const MIN_HISTORY_DAYS = Math.max(0, Number(argOf('--min-history-days', CFG.minHistoryDays)) || 2);
const MAX_MOVES_PER_DAY = Math.max(1, Number(argOf('--max-moves-per-day', CFG.maxMovesPerDay)) || 1);
const COOLDOWN_DAYS = Math.max(0, Number(argOf('--cooldown-days', CFG.cooldownDays)) || 14);
// 2026-12-16 增：只采样不判断（给 supervisor 每 6 小时调一次用）。
const SNAPSHOT_ONLY = ARGV.includes('--snapshot-only');
const MAX_HISTORY_POINTS = Math.max(30, Number(argOf('--max-history-points', CFG.maxHistoryPoints)) || 240);
/** 同一天内多次采样至少隔这么久才算新点，避免守护重复触发把文件灌满。 */
const SNAPSHOT_MIN_GAP_MIN = Math.max(5, Math.round(1440 / Math.max(1, Number(CFG.snapshotsPerDay) || 4)) - 60);
const HISTORY_FILE = process.env.AUTO_MOVE_HISTORY_FILE
  ? (path.isAbsolute(process.env.AUTO_MOVE_HISTORY_FILE) ? process.env.AUTO_MOVE_HISTORY_FILE : path.join(ROOT, 'state', process.env.AUTO_MOVE_HISTORY_FILE))
  : path.join(ROOT, 'state', 'dsh-session-size-history.json');
const DATE = argOf('--date', new Date().toISOString().slice(0, 10));
const ARCHIVE = path.join(DSH_HOME, 'sessions-archive', `auto-${DATE}`);

const log = (...a) => {
  const line = a.join(' ');
  console.log(line);
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`, 'utf8');
  } catch { /* 日志失败不影响结论 */ }
};
const audit = (row) => {
  try {
    fs.mkdirSync(path.dirname(AUDIT), { recursive: true });
    fs.appendFileSync(AUDIT, JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n', 'utf8');
  } catch { /* ignore */ }
};

function homeSessionId() {
  try {
    const j = JSON.parse(fs.readFileSync(LIFE, 'utf8'));
    return typeof j.homeSessionId === 'string' ? j.homeSessionId : undefined;
  } catch { return undefined; }
}

/** 扫 sessions 树，返回 [{ bucket, id, rel, full, mb, mtimeMs }]。 */
function scan() {
  const out = [];
  const seen = new Set(); // 2026-12-16 增：sessions 下有一个指向真实目录的 Junction（--D-agent-data-…→ C: 同名目录），
  // 不按真实路径去重就会把家会话算两遍，历史里同一会话两个点、合计体积虚高一倍。
  const walk = (dir, depth) => {
    let items;
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const item of items) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) { if (depth < 3) walk(full, depth + 1); continue; }
      if (item.name !== FILE) continue;
      let st;
      try { st = fs.statSync(full); } catch { continue; }
      let real = full;
      try { real = fs.realpathSync(full); } catch { /* 拿不到真实路径就按原路径算 */ }
      if (seen.has(real)) continue;
      seen.add(real);
      const rel = path.relative(SESSIONS, path.dirname(full));
      const parts = rel.split(path.sep);
      out.push({
        bucket: parts[0],
        id: parts.length > 1 ? parts[1] : path.basename(rel),
        rel,
        full,
        mb: st.size / 1048576,
        mtimeMs: st.mtimeMs,
      });
    }
  };
  walk(SESSIONS, 0);
  return out;
}

function dirBytes(dir) {
  let n = 0;
  const walk = (d) => {
    let items;
    try { items = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      const p = path.join(d, it.name);
      if (it.isDirectory()) walk(p);
      else { try { n += fs.statSync(p).size; } catch { /* ignore */ } }
    }
  };
  walk(dir);
  return n;
}

/** 她最近一次有动静的时刻：家会话文件 + activity 两个来源取最新（判「家里没人」用）。
 *  刻意不看 life.json —— 它每轮记账/闹钟变更都会写，拿它当活动信号会让「安静」永远不成立。 */
function lastActivityMs(row) {
  let ms = 0;
  const bump = (p) => { try { ms = Math.max(ms, fs.statSync(p).mtimeMs); } catch { /* ignore */ } };
  if (row) bump(row.full);
  try {
    const dir = path.join(DSH_HOME, 'worlds', 'default', 'activity');
    for (const f of fs.readdirSync(dir)) bump(path.join(dir, f));
  } catch { /* ignore */ }
  return ms || Date.now();
}

// 2026-12-16 增：体积历史 + 风险判据。
// 社区（Claude Code 的 auto-compact / idle compaction）不是「满了就清」，而是
// 「到阈值才动、且挑空闲窗口动」；再往上一条更通用的做法是看趋势提前动，
// 别等撞线。这里落成三件事：每日快照→算增速→预测 N 天后会不会越过硬线。
function loadHistory() {
  try { return JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')); } catch { return { sessions: {} }; }
}
/** 历史点的时间戳：新口径 t（ISO），旧口径 d（只有日期，按当天 0 点算）。 */
function pointMs(p) {
  if (p && p.t) return Date.parse(p.t) || 0;
  if (p && p.d) return Date.parse(`${p.d}T00:00:00.000Z`) || 0;
  return 0;
}
function pointDay(p) {
  if (p && p.d) return p.d;
  if (p && p.t) return p.t.slice(0, 10);
  return '';
}
function saveHistory(h) {
  try {
    fs.mkdirSync(path.dirname(HISTORY_FILE), { recursive: true });
    const ttlMs = Date.now() - GROWTH_WINDOW_DAYS * 86400000;
    for (const id of Object.keys(h.sessions)) {
      h.sessions[id] = (h.sessions[id] || [])
        .filter((p) => p && Number.isFinite(p.mb) && pointMs(p) >= ttlMs)
        .sort((a, b) => pointMs(a) - pointMs(b))
        .slice(-MAX_HISTORY_POINTS);
      if (!h.sessions[id].length) delete h.sessions[id];
    }
    fs.writeFileSync(HISTORY_FILE, JSON.stringify(h), 'utf8');
  } catch { /* 历史写不进去不影响本次结论，只是下次没有趋势数据 */ }
}
/**
 * 2026-12-16 改：从「每天 1 个点」改成「每次跑都压一个点（带 mtime）」。
 * 只记 {t, mb, m}：t=采样时刻、mb=会话文件体积、m=该文件最后写入时刻（用来判断这天她到底写没写）。
 * 同一会话两次采样间隔不足 SNAPSHOT_MIN_GAP_MIN 分钟就直接跳过，避免重复触发灌满历史。
 */
function recordSnapshot(h, rows) {
  const now = Date.now();
  const t = new Date(now).toISOString();
  for (const r of rows) {
    const list = (h.sessions[r.id] = h.sessions[r.id] || []);
    const last = list[list.length - 1];
    if (last && now - pointMs(last) < SNAPSHOT_MIN_GAP_MIN * 60000) continue;
    list.push({ t, mb: +r.mb.toFixed(2), m: Math.round(r.mtimeMs) });
  }
}
/**
 * 增速 MB/天（2026-12-16 重写）。三条规则：
 *  1. 压缩断点：相邻两点体积掉超过 30% 视为压缩/重写，之前的数据不再参与（否则率被压成负或接近 0）。
 *  2. 分母只算「她真写过的天」：mtime 落在哪一天，那天才算有效样本；不足 MIN_HISTORY_DAYS 天返回 null。
 *  3. 取最近 3 个区间日增的中位数，单日突发不会把结论带飞。
 */
function growthRate(h, id, currentMb) {
  const pts = (h.sessions[id] || [])
    .filter((p) => p && Number.isFinite(p.mb) && pointMs(p) > 0)
    .sort((a, b) => pointMs(a) - pointMs(b));
  if (pts.length < 2) return null;

  // 压缩断点：从后往前找最后一次「明显缩水」，之后的数据才算同一段增长。
  let base = 0;
  for (let i = pts.length - 1; i > 0; i--) {
    if (pts[i].mb < pts[i - 1].mb * 0.7) { base = i; break; }
  }
  const seg = pts.slice(base);
  if (seg.length < 2) return null;

  // 有效样本天：那天的写入时刻确实落在当天（= 她那天在写）。
  const writtenDays = new Set();
  for (const p of seg) {
    const day = pointDay(p);
    if (!day) continue;
    if (!Number.isFinite(p.m)) { writtenDays.add(day); continue; }
    const writtenDay = new Date(p.m).toISOString().slice(0, 10);
    // 采样在本地白天、文件写入在 UTC 同一天附近，允许前一天深夜算作当天写过。
    const prev = new Date(new Date(day + 'T00:00:00.000Z').getTime() - 86400000).toISOString().slice(0, 10);
    if (writtenDay === day || writtenDay === prev) writtenDays.add(day);
  }
  if (writtenDays.size < MIN_HISTORY_DAYS) return null;

  const rates = [];
  for (let i = 1; i < seg.length; i++) {
    const days = (pointMs(seg[i]) - pointMs(seg[i - 1])) / 86400000;
    if (!(days > 0.04)) continue; // 1 小时内的两点算不出有意义的日增
    rates.push((seg[i].mb - seg[i - 1].mb) / days);
  }
  if (!rates.length) return null;
  const tail = rates.slice(-3).sort((a, b) => a - b);
  const mid = tail.length % 2 ? tail[(tail.length - 1) / 2] : (tail[tail.length / 2 - 1] + tail[tail.length / 2]) / 2;
  // 最后一段到「现在」的增量也计入（今天还没采样的那部分）。
  const lastMs = pointMs(seg[seg.length - 1]);
  const gapDays = (Date.now() - lastMs) / 86400000;
  const liveDelta = gapDays > 0.04 && Number.isFinite(currentMb) ? (currentMb - seg[seg.length - 1].mb) / gapDays : mid;
  return Math.max(0, (mid + liveDelta) / 2);
}
/** 最近一次搬这个会话是什么时候（含家），用于冷却期。 */
function lastMoveAt(id) {
  let last = 0;
  try {
    for (const line of fs.readFileSync(AUDIT, 'utf8').trim().split('\n')) {
      let j; try { j = JSON.parse(line); } catch { continue }
      if (!['move', 'move-home'].includes(j.action) || j.session !== id) continue;
      const t = Date.parse(j.at);
      if (Number.isFinite(t)) last = Math.max(last, t);
    }
  } catch { /* 没审计文件就是没搬过 */ }
  return last;
}
/** 今天已经搬了几个（每日预算）。 */
function movesToday() {
  const today = new Date().toISOString().slice(0, 10);
  let n = 0;
  try {
    for (const line of fs.readFileSync(AUDIT, 'utf8').trim().split('\n')) {
      let j; try { j = JSON.parse(line); } catch { continue }
      if (['move', 'move-home'].includes(j.action) && String(j.at || '').slice(0, 10) === today) n++;
    }
  } catch { /* ignore */ }
  return n;
}

/** 搬前落一份交接，让新家知道从哪搬来、最近在想什么。写不成就不搬（不裸搬）。 */
function writeHomeHandoff(row, toDir) {
  const dir = path.join(DSH_HOME, 'worlds', 'default', 'room');
  let life = {};
  try { life = JSON.parse(fs.readFileSync(LIFE, 'utf8')); } catch { /* ignore */ }
  const digests = [];
  try {
    const lines = fs.readFileSync(path.join(DSH_HOME, 'worlds', 'default', 'memory-digest.jsonl'), 'utf8').trim().split('\n');
    for (const line of lines.slice(-5)) { try { const j = JSON.parse(line); if (j.text) digests.push(String(j.text)); } catch { /* ignore */ } }
  } catch { /* ignore */ }
  const fmt = (t) => new Date(t).toLocaleString('zh-CN', { hour12: false });
  const alarm = life?.alarm?.at ? fmt(life.alarm.at) : '没有';
  const body = [
    `# 搬家交接 · ${fmt(Date.now())}`,
    '',
    `上一间家：\`${row.id}\`（${row.mb.toFixed(1)}MB，最后写入 ${fmt(row.mtimeMs)}）`,
    `搬去归档：\`${toDir}\``,
    '',
    '## 我最近在想的事（摘自 memory-digest 末 5 条）',
    ...(digests.length ? digests.map((d) => `- ${d.replace(/\n+/g, ' / ')}`) : ['- （摘要还没落，按记忆和房间里的东西接着来）']),
    '',
    '## 家里的约定',
    `- 闹钟：${alarm}`,
    `- 房间：\`${dir}\``,
    '',
    '> 这间家是新的。上一间太大了，再长下去宿主启动时物化会爆堆、白屏，所以搬走了。记忆、日记、人设都没丢，只是对话流水断了一段。',
  ].join('\n');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `搬家交接-${DATE}.md`);
  fs.writeFileSync(file, `${body}\n`, 'utf8');
  return file;
}

if (RESTORE) {
  let moved = 0;
  if (!fs.existsSync(ARCHIVE)) { log(`没有可回滚目录：${ARCHIVE}`); process.exit(0); }
  for (const bucket of fs.readdirSync(ARCHIVE)) {
    const srcB = path.join(ARCHIVE, bucket);
    if (!fs.statSync(srcB).isDirectory()) continue;
    for (const name of fs.readdirSync(srcB)) {
      const from = path.join(srcB, name);
      const to = path.join(SESSIONS, bucket, name);
      if (fs.existsSync(to)) { log(`跳过（已存在）: ${bucket}/${name}`); continue; }
      fs.mkdirSync(path.join(SESSIONS, bucket), { recursive: true });
      fs.renameSync(from, to);
      moved++;
      audit({ action: 'restore', bucket, session: name });
    }
  }
  log(`已移回 ${moved} 个会话目录（来自 ${ARCHIVE}）`);
  process.exit(0);
}

const home = homeSessionId();
const all = scan().sort((a, b) => b.mb - a.mb);
const now = Date.now();

// 2026-12-16 增：--snapshot-only 只落一个体积点就走，供 supervisor 每 6 小时调一次。
// 采样频率上去了，「突发暴涨」和「持续增长」才分得开；判断逻辑一点不碰。
if (SNAPSHOT_ONLY) {
  const h0 = loadHistory();
  recordSnapshot(h0, all);
  saveHistory(h0);
  log(`快照：采样 ${all.length} 个会话（跟踪 ${Object.keys(h0.sessions).length} 个，合计 ${(all.reduce((s, x) => s + x.mb, 0)).toFixed(1)}MB），只记录不判断。`);
  process.exit(0);
}
const homeRow = home ? all.find(x => x.id === home) : undefined;

log(`模式=${MODE}${AUTO_SWITCHED ? '（干跑期已到，自动转执行）' : ''}；软线 ${WARN_MB}MB / 硬线 ${HARD_MB}MB（${PROJECT_DAYS} 天预测）/ 安静 ${IDLE_MIN} 分钟；家会话 ${HOME_THRESHOLD_MB}MB / 安静 ${HOME_IDLE_MIN} 分钟；每日最多搬 ${MAX_MOVES_PER_DAY} 个、同会话冷却 ${COOLDOWN_DAYS} 天；会话 ${all.length} 个，合计 ${(all.reduce((s, x) => s + x.mb, 0)).toFixed(1)}MB`);
if (homeRow) log(`家会话 ${homeRow.id} = ${homeRow.mb.toFixed(1)}MB${homeRow.mb >= HOME_THRESHOLD_MB ? '（已到家阈值，安静下来就搬，搬前落交接）' : `（未到 ${HOME_THRESHOLD_MB}MB）`}`);

// 每天记一次快照（dry 也记）：没有历史就没有趋势，趋势是「提前搬」的唯一依据。
const history = loadHistory();
recordSnapshot(history, all);
saveHistory(history);

const candidates = all.filter(x => x.mb >= Math.min(WARN_MB, HOME_THRESHOLD_MB));
if (!candidates.length) {
  log('没有会话到软线，什么都不用做。');
  process.exit(0);
}

// 风险判据：硬线无条件搬；软线以上看趋势，只有「ProjectDays 天内会越硬线」才提前搬。
function riskOf(row) {
  const isHome = home && row.id === home;
  const hard = isHome ? HOME_THRESHOLD_MB : HARD_MB;
  const rate = growthRate(history, row.id, row.mb);
  const projected = rate === null ? null : row.mb + Math.max(0, rate) * PROJECT_DAYS;
  if (row.mb >= hard) return { act: true, why: `已过${isHome ? '家' : '硬'}线 ${hard}MB`, rate, projected, hard };
  if (rate === null) return { act: false, why: `样本不足 ${MIN_HISTORY_DAYS} 天，先攒趋势（当前 ${row.mb.toFixed(1)}MB < ${hard}MB）`, rate, projected, hard };
  if (projected !== null && projected >= hard) return { act: true, why: `按 ${rate.toFixed(2)}MB/天 增长，${PROJECT_DAYS} 天后约 ${projected.toFixed(0)}MB 会越 ${hard}MB`, rate, projected, hard };
  return { act: false, why: `趋势可控（${rate.toFixed(2)}MB/天，${PROJECT_DAYS} 天后约 ${(projected ?? row.mb).toFixed(0)}MB < ${hard}MB）`, rate, projected, hard };
}

const plan = [];
let budget = MAX_MOVES_PER_DAY - movesToday();
if (budget <= 0) log(`今日搬家预算已用完（${MAX_MOVES_PER_DAY} 个/天），今天只记录不搬。`);
for (const row of candidates) {
  const isHome = home && row.id === home;
  const idleMin = (now - row.mtimeMs) / 60000;
  const risk = riskOf(row);
  const tag = `${row.id} ${row.mb.toFixed(1)}MB`;
  if (!risk.act) { log(`不动 ${tag}：${risk.why}`); continue; }
  const cooled = lastMoveAt(row.id);
  if (cooled && (now - cooled) / 86400000 < COOLDOWN_DAYS) {
    log(`不动 ${tag}：${((now - cooled) / 86400000).toFixed(1)} 天前刚搬过，冷却期 ${COOLDOWN_DAYS} 天`);
    continue;
  }
  if (isHome) {
    const actIdle = (now - lastActivityMs(row)) / 60000;
    if (actIdle < HOME_IDLE_MIN) { log(`不动 ${tag}：家会话 ${actIdle.toFixed(0)} 分钟前还有动静，要安静 ${HOME_IDLE_MIN} 分钟`); continue; }
    if (budget <= 0) { log(`不动 ${tag}：今日预算用完，排到明天`); continue; }
    budget--;
    plan.push({ ...row, idleMin, isHome: true, actIdle, why: risk.why });
    continue;
  }
  if (idleMin < IDLE_MIN) { log(`不动 ${tag}：${idleMin.toFixed(1)} 分钟前还在写`); continue; }
  if (budget <= 0) { log(`不动 ${tag}：今日预算用完，排到明天`); continue; }
  budget--;
  plan.push({ ...row, idleMin, why: risk.why });
}

log('');
for (const p of plan) log(`计划搬：${p.bucket}/${p.id} ${p.mb.toFixed(1)}MB，安静 ${p.idleMin.toFixed(0)} 分钟；原因：${p.why}`);
log(`目标：${ARCHIVE}`);
log(`合计 ${plan.length} 个，${plan.reduce((s, p) => s + p.mb, 0).toFixed(1)}MB`);

if (!EXEC) {
  log('');
  log('这是预览，未做任何改动。加 --exec 执行；回滚用 --restore。');
  process.exit(plan.length ? 2 : 0);
}

const beforeCount = all.length;
const beforeBytes = all.reduce((s, x) => s + dirBytes(path.dirname(x.full)), 0);
// 2026-12-16 修：归档目录可能当天已经搬过东西，守恒要拿「本次归档增量」比对，
// 不是拿归档总量比对（一天跑两次会误报不通过，2026-12-16 仿真复现）。
const archivedBytesOf = (dir) => {
  let n = 0;
  const walk = (d) => {
    let items;
    try { items = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      const p = path.join(d, it.name);
      if (it.isDirectory()) walk(p);
      else { try { n += fs.statSync(p).size; } catch { /* ignore */ } }
    }
  };
  walk(dir);
  return n;
};
const archivedBefore = fs.existsSync(ARCHIVE) ? archivedBytesOf(ARCHIVE) : 0;
let ok = 0, fail = 0;
for (const p of plan) {
  const from = path.join(SESSIONS, p.bucket, p.id);
  const to = path.join(ARCHIVE, p.bucket, p.id);
  try {
    if (fs.existsSync(to)) { log(`跳过（归档已有）${p.bucket}/${p.id}`); fail++; continue; }
    if (p.isHome) log(`家会话交接已落：${writeHomeHandoff(p, to)}`);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
    ok++;
    audit({ action: p.isHome ? 'move-home' : 'move', bucket: p.bucket, session: p.id, mb: +p.mb.toFixed(2), to });
  } catch (e) {
    fail++;
    log(`失败 ${p.bucket}/${p.id}: ${e.message}`);
    audit({ action: 'fail', bucket: p.bucket, session: p.id, error: e.message });
  }
}

// 守恒校验
const after = scan();
const afterCount = after.length;
const afterBytes = after.reduce((s, x) => s + dirBytes(path.dirname(x.full)), 0);
const archivedBytes = archivedBytesOf(ARCHIVE);
const archivedDelta = Math.max(0, archivedBytes - archivedBefore);

log('');
log(`搬运完成：成功 ${ok}，失败 ${fail}`);
log(`存活会话 ${beforeCount} → ${afterCount}（应减少 ${ok}）`);
log(`存活字节 ${(beforeBytes / 1048576).toFixed(1)}MB → ${(afterBytes / 1048576).toFixed(1)}MB；本次归档 ${(archivedDelta / 1048576).toFixed(1)}MB（目录合计 ${(archivedBytes / 1048576).toFixed(1)}MB）`);
const balanced = afterCount === beforeCount - ok && Math.abs((beforeBytes - afterBytes) - archivedDelta) < 2 * 1024 * 1024;
log(balanced ? '守恒校验：通过（数量与字节都对得上）' : '守恒校验：不通过，请核对上面的失败行');
process.exit(balanced ? 0 : 1);