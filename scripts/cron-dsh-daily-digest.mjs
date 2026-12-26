// cron-dsh-daily-digest.mjs —— 原豆包定时任务「DSH 日汇总（体积+夜间）」（17 10 * * *）的本地替代（2026-12-22）
//
// 为什么搬走：豆包定时任务每跑一次就在客户端会话里留一条汇报，攒成几十条未读。
// 这条任务是「读体积守护日志 + 统计 sessions 目录 + 追加一行 digest」，判据都写死在原 query 里，
// 不需要模型临场判断，所以改成计划任务 + 脚本：正常只写 digest.md 一行，
// 触发报警条件时同时写 logs/cron-failures.log。
//
// 计划任务名：QQBridge-DshDailyDigest（每天 10:17）
// 手工验：node /srv/qq-bridge\scripts\cron-dsh-daily-digest.mjs
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const ROOT = 'D:/qq-bridge';
const SIZE_LOG = `${ROOT}/logs/dsh-session-size-guard.log`;
const DIGEST = `${ROOT}/state/dsh-daily-digest.md`;
const FAIL = `${ROOT}/logs/cron-failures.log`;
const SESSIONS = 'D:/agent-data/.dsh/sessions';
// 家会话真源是 life.json 的 homeSessionId（原 query 也是这么定的）；硬编码 id 会随家会话换代失效
const LIFE = 'D:/agent-data/.dsh/worlds/default/life.json';
const ROOM_DIR = `${SESSIONS}/--C-Users-user-.dsh-worlds-default-room--`;
let HOME_SESSION = '';
try {
  const homeId = JSON.parse(readFileSync(LIFE, 'utf8')).homeSessionId;
  if (homeId) HOME_SESSION = `${ROOM_DIR}/${homeId}`;
} catch { /* 落到下面的兜底 */ }
if (!HOME_SESSION || !existsSync(HOME_SESSION)) {
  // 兜底：room 目录里最新写入的那个会话
  try {
    const subs = readdirSync(ROOM_DIR, { withFileTypes: true }).filter((e) => e.isDirectory());
    let best = '', bestT = 0;
    for (const s of subs) {
      const w = walk(`${ROOM_DIR}/${s.name}`);
      if (w.newest > bestT) { bestT = w.newest; best = `${ROOM_DIR}/${s.name}`; }
    }
    if (best) HOME_SESSION = best;
  } catch { /* 都读不到就按缺失处理 */ }
}
// 探针族目录（原 query 明确要求排除）
const PROBE = ['--D-qq-bridge-state-agents--', 'plugin-proxy-ws', 'state-slang-agent', 'state-vision-agent', 'dsh-model-probe'];
const MB = (n) => Math.round((n / 1048576) * 10) / 10;

mkdirSync(dirname(DIGEST), { recursive: true });
const stamp = new Date().toISOString();
const today = new Date().toLocaleString('sv-SE').slice(0, 16);   // 本地时间 YYYY-MM-DD HH:mm（与既有 digest 行同格式）
const notes = [];

/** 目录递归求和 + 最新修改时间 */
function walk(dir) {
  let bytes = 0, newest = 0;
  let ents = [];
  try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return { bytes: 0, newest: 0 }; }
  for (const e of ents) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      const sub = walk(p);
      bytes += sub.bytes;
      if (sub.newest > newest) newest = sub.newest;
    } else {
      try {
        const st = statSync(p);
        bytes += st.size;
        if (st.mtimeMs > newest) newest = st.mtimeMs;
      } catch { /* 被占用就跳过 */ }
    }
  }
  return { bytes, newest };
}

// 1) 体积守护日志最新有效行（新口径带 real= / probe=）
let guardLine = '';
let guardAgeH = null;
if (existsSync(SIZE_LOG)) {
  const tail = readFileSync(SIZE_LOG, 'utf8').trim().split('\n').slice(-5);
  for (const ln of tail.reverse()) {
    if (/real=\d/.test(ln)) { guardLine = ln; break; }
  }
  if (!guardLine && tail.length) guardLine = tail[0];   // 只有旧口径也算一行，下面点出来
  try { guardAgeH = Math.round((Date.now() - statSync(SIZE_LOG).mtimeMs) / 3600000 * 10) / 10; } catch { /* 忽略 */ }
  if (!/real=/.test(guardLine)) notes.push('守护日志只有旧口径（real= 缺），守护没跑新版本');
  if (guardAgeH !== null && guardAgeH > 6) notes.push(`体积守护日志已 ${guardAgeH} 小时没更新（守护循环可能死了）`);
} else {
  notes.push('没有 dsh-session-size-guard.log');
}
const pick = (re) => { const m = guardLine.match(re); return m ? m[1] : '?'; };
const realTxt = /real=/.test(guardLine) ? `${pick(/real=([\d.]+MB)/)}/${pick(/rn=(\d+)/)}` : '?';

// 2) sessions 真实目录数与总量（排除探针族）
let realBytes = 0, realCount = 0;
try {
  for (const e of readdirSync(SESSIONS, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    if (PROBE.some((p) => e.name.startsWith(p))) continue;
    realCount++;
    realBytes += walk(join(SESSIONS, e.name)).bytes;
  }
} catch { notes.push('读不到 sessions 目录'); }

// 3) 家会话最近写入 + proactive 日志末行
let homeBytes = 0, homeNewest = 0;
if (existsSync(HOME_SESSION)) {
  const w = walk(HOME_SESSION);
  homeBytes = w.bytes; homeNewest = w.newest;
} else {
  notes.push('家会话目录不存在（homeSessionId 可能变了）');
}
const homeAgeD = homeNewest ? Math.floor((Date.now() - homeNewest) / 86400000) : null;
if (homeAgeD !== null && homeAgeD >= 3) notes.push(`家会话连续 ${homeAgeD} 天没有写入`);
let nightLine = '无';
try {
  const proactive = readdirSync(`${ROOT}/logs`).filter((f) => /proactive/i.test(f)).sort();
  if (proactive.length) {
    const last = readFileSync(`${ROOT}/logs/${proactive[proactive.length - 1]}`, 'utf8').trim().split('\n').pop() || '';
    nightLine = last.slice(0, 120) || '无';
  }
} catch { /* 忽略 */ }

// 4) 追加 digest 一行（同一天只写一条）
// 为什么：笔记本会休眠，错过触发点只能靠补跑；补跑 + 多触发点意味着一天可能被叫醒好几次，
// 台账必须幂等，否则一天堆出三四行一样的数（12-22 那天就真堆过 4 行）。
const todayDate = today.slice(0, 10);
let alreadyToday = false;
try {
  alreadyToday = readFileSync(DIGEST, 'utf8').trim().split('\n').some((ln) => ln.startsWith(todayDate));
} catch (e) { if (e.code !== 'ENOENT') throw e; }   // 只放过"文件还不存在"，别的读错误照旧炸出来
const realMB = MB(realBytes);
const homeMB = MB(homeBytes);
const row = `${today} | real=${realMB}MB/${realCount} | probe=${pick(/probe=([\d.]+MB)/)}/${pick(/pn=(\d+)/)} | home=${homeMB}MB | 家会话最近写入=${homeNewest ? new Date(homeNewest).toISOString().slice(5, 16).replace('T', ' ') : '无'} | 夜间写入=${nightLine === '无' ? '无' : '有'}`;
let skippedToday = false;
if (alreadyToday) {
  appendFileSync(`${ROOT}/logs/dsh-daily-digest.log`, `${stamp} 今天已有台账行，跳过重复写（补跑/多触发点幂等）\n`, 'utf8');
  skippedToday = true;
} else {
  appendFileSync(DIGEST, row + '\n', 'utf8');
}
void realTxt;

// 5) 报警判据（原 query：real>80MB / home>30MB / 家会话 3 天没写 / 守护日志 >6 小时没更新）
// 今天已经写过台账就不重复报警（否则一天三次触发会把同一条报警刷三遍）
const guardRealMB = Number.parseFloat(pick(/real=([\d.]+)MB/)) || realMB;
if (!skippedToday && guardRealMB > 80) notes.push(`真实会话总量 ${guardRealMB}MB 超 80MB`);
if (!skippedToday && homeMB > 30) notes.push(`家会话 ${homeMB}MB 超 30MB`);
if (notes.length) appendFileSync(FAIL, `${stamp} dsh-daily-digest：${notes.join('；')}\n`, 'utf8');

// 只读巡检结论落一行日志，client 不再为此开会话
if (!skippedToday) appendFileSync(`${ROOT}/logs/dsh-daily-digest.log`, `${stamp} ${notes.length ? '需看：' + notes.join('；') : `体积正常：real=${realMB}MB/${realCount} home=${homeMB}MB`}\n`, 'utf8');
process.exit(0);
