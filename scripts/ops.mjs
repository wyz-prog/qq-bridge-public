// 桥接唯一操作入口（2026-11-16）
//
// 为什么要有它：三个 agent（WorkBuddy / Trae CN / MiniMax）都能启停桥接，谁也不认识谁。
// 11-16 20:43~20:52 的现场就是多边同时拉起/重启：守护日志连拉 6 次 bridge、零条退出记录，
// 还出现两个 bridge 各带一份内存配置（私聊落到早已撤掉的 hfapi 档）。
//
// 约定：启停/重启只能走这里，禁止直接 kill、`bridge-daemon --start/--stop`、手删 state/*.lock。
// 这里做四件事：
//   1. 启停互斥：state/ops.lock（O_EXCL + TTL 90s）。锁是全局文件锁，同 agent 多会话同样生效；
//      提示里带 agent#session 与 pid，持有者进程已死则立即回收；--wait=N 可自动排队。
//   2. 编辑租约：state/ops-claims.json，按文件路径占位（改代码前 claim、改完 release，TTL 兜底）。
//   3. 留痕：state/ops-audit.jsonl（agent/session/动作/原因/结果）。
//   4. 只走优雅重启：POST /api/restart，由守护拉起，绝不硬杀。
//
// 用法：
//   node scripts/ops.mjs status
//   node scripts/ops.mjs busy                  # 只读：现在有没有回合在跑（0=空闲 6=在途）
//   node scripts/ops.mjs history --limit=8
//   node scripts/ops.mjs restart --agent=trae --session=窗口A --reason="改完情绪系统" --wait=60
//   node scripts/ops.mjs dsh-restart           # 重启 DSH 的唯一入口（等空闲+安全拉起）
//   node scripts/ops.mjs guard-recycle         # 只换 dsh-guard 进程（加载新代码，不碰 DSH）
//   node scripts/ops.mjs start  --agent=workbuddy
//   node scripts/ops.mjs stop   --agent=workbuddy --reason="手动停机"
//   node scripts/ops.mjs claim   --path=src/bridge.js --ttl=900 --reason="改重启审计"
//   node scripts/ops.mjs release --path=src/bridge.js
//   node scripts/ops.mjs claims
import fs from 'node:fs';
import os from 'node:os';
import { EXE } from './lib-exe.mjs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
// 在途判定唯一真源（2026-11-20）：三 agent 停/重启前必须过这一关。
import { busySnapshot, describeBusy, dshPids } from './lib-busy.mjs';
import { reapOrphanBridges } from './lib-orphan-bridge.mjs';

const ROOT = 'D:/qq-bridge';
const STATE = path.join(ROOT, 'state');
const OPS_LOCK = path.join(STATE, 'ops.lock');
const CLAIMS = path.join(STATE, 'ops-claims.json');
const AUDIT = path.join(STATE, 'ops-audit.jsonl');
const DAEMON_PID = path.join(STATE, 'bridge-daemon.pid');
const CONFIG = path.join(ROOT, 'config.json');
const POOLS = path.join(STATE, 'model-pools.json');
const BRIDGE_LOCK = path.join(STATE, 'bridge.lock');
const TOKEN_FILE = path.join(STATE, 'console-token');
const LOCK_TTL_MS = 90_000;
const PORT = 3100;

const argv = process.argv.slice(2);
const action = String(argv[0] || 'status').toLowerCase();
const opt = (name, fallback = '') => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const AGENT = (opt('agent') || process.env.KB_AGENT || process.env.USERNAME || 'unknown').slice(0, 40);
const REASON = (opt('reason') || '').slice(0, 160);
const LIMIT = Number(opt('limit', '5')) || 5;
// 同一个 agent 可能开着多个窗口/会话：--session 用来区分是谁占的锁，
// 只影响提示与审计，不影响互斥（锁是全局文件锁，跨会话同样生效）。
const SESSION = (opt('session') || process.env.OPS_SESSION || 'default').slice(0, 40);
const ID = `${AGENT}#${SESSION}`;
const WAIT_SEC = Math.max(0, Number(opt('wait', '0')) || 0);
// 在途闸（2026-11-20）：默认等 2 分钟空闲、最多等 3 分钟；等不到就拒绝。
// 为什么默认是「等+拒绝」而不是「警告后放行」：2026-11-19 trae 一天 8 次停/重启，
// 全是直接动手，从不看在途 —— 警告它也不会看，只有拦住才有效。
const IDLE_MIN = Math.max(0, Number(opt('idle-minutes', '2')) || 0);
const IDLE_WAIT_MIN = Math.max(0, Number(opt('idle-wait', '3')) || 0);
const FORCE_BUSY = argv.includes('--force-busy');
const DSH_INTENT = path.join(STATE, 'dsh-intent.json');
const DSH_EXITS = path.join(STATE, 'dsh-exits.jsonl');
// restart-dsh-when-idle.mjs 认的参数，ops dsh-restart 原样透传（别在这里另造一套语义）。
const DSH_PASSTHROUGH = new Set([
  'idle-minutes', 'timeout-minutes', 'dry-run', 'force', 'restart-bridge', 'bridge-only',
  'pin-default-model', 'pin-effort', 'clear-tiers',
]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** PID 是否在册存活（kill(0) + tasklist 复核，防 Windows 下已退 PID 静默成功）。 */
function pidRegistered(pid) {
  try { process.kill(pid, 0); } catch { return false; }
  if (process.platform !== 'win32') return true;
  try {
    const out = execFileSync(EXE('tasklist'), ['/FI', `PID eq ${pid}`, '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
    return new RegExp(`\\b${pid}\\b`).test(out);
  } catch { return false; }
}

function alivePid(file) {
  try {
    const pid = Number(fs.readFileSync(file, 'utf8').trim());
    if (!Number.isInteger(pid) || pid <= 0) return 0;
    if (!pidRegistered(pid)) return 0;
    return pid;
  } catch {
    return 0;
  }
}


/**
 * 读取控制台令牌。**顺序与桥接 startConsoleServer() 镜像：config 优先，文件兜底。**
 *
 * 桥接在 config.consoleToken 合法时直接用它，**不写** state/console-token；
 * 只有 config 缺失/不合法才生成那个文件。所以「文件优先」在本机恒是空串，
 * 只是这里恰好还有 config 兜底才没出事 —— 顺序颠倒不算错，但会让下一个人
 * 以为文件才是真源，然后在别的脚本里照抄成「只读文件」（config-guard 和
 * bridge-daemon 就是这么翻的，见 scripts/test-console-token-parity.mjs）。
 */
function readToken() {
  try {
    const fromCfg = String(JSON.parse(fs.readFileSync(CONFIG, 'utf8'))?.consoleToken ?? '').trim();
    if (fromCfg) return fromCfg;
  } catch {}
  try {
    return fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  } catch {
    return '';
  }
}

function headers(extra = {}) {
  const token = readToken();
  return { ...(token ? { 'x-console-token': token } : {}), ...extra };
}

async function api(pathname, method = 'GET') {
  const res = await fetch(`http://127.0.0.1:${PORT}${pathname}`, {
    method,
    headers: headers({ 'content-type': 'application/json' }),
    body: method === 'POST' ? '{}' : undefined,
    signal: AbortSignal.timeout(8000),
  });
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { ok: res.ok, raw: text.slice(0, 200) }; }
}

function lockInfo() {
  try { return JSON.parse(fs.readFileSync(OPS_LOCK, 'utf8')); } catch { return null; }
}

function pidAlive(pid) {
  try { process.kill(Number(pid), 0); return true; } catch { return false; }
}

function describeHolder(cur) {
  const started = Number(cur?.at || 0);
  const age = Math.round((Date.now() - started) / 1000);
  const left = Math.max(0, Math.round((LOCK_TTL_MS - (Date.now() - started)) / 1000));
  const why = cur?.reason ? `，原因：${cur.reason}` : '';
  return `${cur?.agent || '?'}#${cur?.session || 'default'}（pid=${cur?.pid || '?'}，${age}s 前开始，锁剩 ${left}s${why}）`;
}

/**
 * 抢全局操作锁。同 agent 的多会话也走这一把，所以窗口 A 在重启时窗口 B 会被挡住。
 * 两处比首版更准：① 持有者 pid 已死＝上一条命令崩了，立刻回收，不必等满 90s；
 * ② --wait=N 让第二个会话自动排队，而不是直接失败。
 */
async function acquire(waitSec = 0) {
  const deadline = Date.now() + Math.max(0, waitSec) * 1000;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      const fd = fs.openSync(OPS_LOCK, 'wx');
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, agent: AGENT, session: SESSION, reason: REASON, at: Date.now() }));
      fs.closeSync(fd);
      return;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
    const cur = lockInfo();
    const holderDead = cur ? !pidAlive(cur.pid) : true;
    const expired = cur ? Date.now() - Number(cur.at || 0) >= LOCK_TTL_MS : true;
    if (cur && !holderDead && !expired) {
      if (Date.now() < deadline) {
        await sleep(2000);
        continue;
      }
      console.log(`[ops] 拒绝：${describeHolder(cur)}。等它释放后重试，或加 --wait=60 自动排队。`);
      process.exit(3);
    }
    if (cur) console.log(`[ops] 回收残留锁：${describeHolder(cur)}${holderDead ? '（进程已退出）' : '（超时）'}`);
    try { fs.unlinkSync(OPS_LOCK); } catch {}
  }
  console.log('[ops] 拒绝：拿不到操作锁（多次重试失败）');
  process.exit(3);
}

function release() {
  try {
    const cur = lockInfo();
    if (cur && Number(cur.pid) === process.pid) fs.unlinkSync(OPS_LOCK);
  } catch {}
}

/** process.exit 不会执行 finally —— 退出前必须先显式释放锁（2026-11-16 实测踩到）。 */
function exitWith(code) {
  release();
  process.exit(code);
}

/**
 * 停/重启前的在途闸（2026-11-20）。
 *
 * 为什么要有：`stop`/`restart` 以前只有调研闸，谁也没检查「她现在是不是正在生成」。
 * 2026-11-19 审计里 trae 一天 6 次 restart + 2 次 stop，正在跑的回合被一刀切断，
 * 用户侧就是「问到一半哑了」。等空闲的判定早就存在（restart-when-idle.mjs），
 * 但那是「有人主动去调才会等」—— 靠自觉等于没有。
 *
 * 行为：默认等 IDLE_MIN 分钟空闲，最多等 IDLE_WAIT_MIN 分钟；
 * 等不到就 exit 6 拒绝，不静默放行（经验：安全网挂在顺利路径上等于没有）。
 * 逃生口 --force-busy，但会在 ops-audit.jsonl 留一条「明知在途还动手」。
 */
async function ensureIdle(label) {
  if (FORCE_BUSY) {
    console.log('[ops] ⚠️ --force-busy：跳过在途闸，截断风险自负（已写审计）');
    audit(`${label}-force-busy`, 'ok');
    return;
  }
  const deadline = Date.now() + IDLE_WAIT_MIN * 60000;
  let snap = await busySnapshot();
  let announced = false;
  while (Number.isFinite(snap.gapMin) && snap.gapMin < IDLE_MIN) {
    if (!announced) {
      console.log(`[ops] ${describeBusy(snap, IDLE_MIN)}`);
      console.log(`[ops] 等它跑完再动，最多等 ${IDLE_WAIT_MIN} 分钟（真要现在动就加 --force-busy，会留痕）`);
      announced = true;
      audit(`${label}-wait-idle`, 'wait');
    }
    if (Date.now() >= deadline) {
      console.error(`[ops] 拒绝 ${label}：等了 ${IDLE_WAIT_MIN} 分钟仍未空闲。${describeBusy(snap, IDLE_MIN)}`);
      console.error('[ops] 现在动手会截断正在生成的那一轮。等会儿重跑，或确认可截断后加 --force-busy。');
      audit(label, 'refused-busy');
      exitWith(6);
    }
    await sleep(5000);
    snap = await busySnapshot();
  }
  console.log(`[ops] 空闲确认：${describeBusy(snap, IDLE_MIN)}`);
}

/** 最近一条 DSH 消失记录（dsh-guard 写的），用于把「硬杀」摆到 status 里。 */
function lastDshExit() {
  try {
    const lines = fs.readFileSync(DSH_EXITS, 'utf8').trim().split(/\r?\n/).filter(Boolean);
    if (!lines.length) return null;
    return JSON.parse(lines[lines.length - 1]);
  } catch {
    return null;
  }
}

/** 家会话上下文巡检快照（dsh-guard 写的）：压缩失败 / 该压没压，直接摆到 status 上。 */
function ctxWatch() {
  try {
    return JSON.parse(fs.readFileSync(path.join(STATE, 'dsh-ctx-watch.json'), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * 待重载（dsh-guard 写的）：配置改了、DSH 进程还是旧的 —— 这种「改了等于没改」
 * 最容易骗人，因为文件明明是对的。2026-11-20 加。
 */
function reloadPending() {
  try {
    return JSON.parse(fs.readFileSync(path.join(STATE, 'dsh-reload-pending.json'), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * 资料库体检摘要（2026-11-22）：直接复用 `kb-followup.mjs --brief` 的输出，
 * 不在这里重算——判据只该有一份实现，两边各算一遍迟早会算出两个答案。
 *
 * 三条约束：
 *   1. 用 --brief 而不是 --json：这里只要一行人话，不值得为它拉一整份报告；
 *   2. 超时 30s：它要逐条 stat 一百多个锚点，磁盘慢时不能把 status 拖住；
 *   3. 任何失败（脚本不在/超时/退出码非 0/输出为空）都返回空串静默降级。
 *      体检坏了是体检的事，不该让 status 报错——那会教人「别跑 status」。
 */
function kbFollowupBrief() {
  const script = path.join(ROOT, 'scripts', 'kb-followup.mjs');
  if (!fs.existsSync(script)) return '';
  try {
    const r = spawnSync(process.execPath, [script, '--brief', '--no-write'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30_000,
      windowsHide: true,
    });
    // P0>0 时脚本退出码是 2，那正是最该把话带出去的时候，所以不能只看 status===0。
    const line = String(r.stdout || '').split('\n').map((s) => s.trim()).filter(Boolean)[0] || '';
    return line.startsWith('资料库跟进') ? line : '';
  } catch {
    return '';
  }
}

/**
 * 上线核对里那句「DSH 现在怎么样」。
 *
 * 为什么单独抽出来（2026-11-22 16:11）：status 那 13 项全是桥接自己的判据，
 * 进程在跑、配置对、行为对——**没有一条看 DSH 是否可达**。那天 DSH 正冷启动，
 * 日志里 ready / not-ready 每几十秒抖一次，status 却写「13 项全部在线」。
 * 全绿但对端是黑的，比报错更危险：人会拿着绿信号去别处找 bug。
 *
 * 三条约束：
 *   1. 走 live-check 的 checkDshReachable（自带 8s 上限），**不继承 API 客户端的 30s**；
 *   2. optional 语义：DSH 没开/在修 → 明确说「未核」，不装成通过，也不把整条核对变红；
 *   3. 永不抛：体检坏了是体检的事，不该让 status 报错。
 */
async function dshReachBrief() {
  try {
    const { checkDshReachable } = await import('../src/live/live-check.mjs');
    const r = await checkDshReachable({ optional: true });
    if (r.skipped) return `未核（${String(r.detail || '').replace(/^未核：/, '').slice(0, 48)}）`;
    if (!r.ok) return `不可达 —— ${String(r.detail || '').slice(0, 60)}`;
    return r.warn ? String(r.detail || '').slice(0, 70) : '可达';
  } catch {
    return '';
  }
}

/**
 * 编辑期租约：只护「改代码」这段窗口。启停锁只活几秒，盖不住两个会话同时改
 * src/bridge.js（后写静默覆盖先写）。按路径登记，谁改谁占，改完手动 release。
 * 不用 pid 判活——每个命令都是一个新进程，退出即「死」，拿它判活等于永远过期。
 * 兜底只有 TTL：过期自动失效，忘释放最多挡到 TTL 结束。
 */
function readClaims() {
  try {
    const j = JSON.parse(fs.readFileSync(CLAIMS, 'utf8'));
    return j && typeof j === 'object' ? j : {};
  } catch {
    return {};
  }
}

function writeClaims(claims) {
  fs.writeFileSync(CLAIMS, `${JSON.stringify(claims, null, 2)}\n`, 'utf8');
}

function pruneClaims(claims) {
  const now = Date.now();
  let removed = 0;
  for (const [p, v] of Object.entries(claims)) {
    if (now - Number(v.at || 0) >= Number(v.ttl || 900) * 1000) {
      delete claims[p];
      removed += 1;
    }
  }
  return removed;
}

function claimLeftSec(v) {
  return Math.max(0, Math.round((Number(v.ttl || 900) * 1000 - (Date.now() - Number(v.at || 0))) / 1000));
}

/**
 * 模型池台账：余额/到期是人工维护的（华为账号文件里没有余额字段），
 * 这里只做「还剩几天 / 按日均能不能烧完 / 该不该促销」的判断，不改配置。
 */
function readPools() {
  try {
    return JSON.parse(fs.readFileSync(POOLS, 'utf8'));
  } catch {
    return { pools: {} };
  }
}

function backupConfig() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const name = `config.json.bak-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  fs.copyFileSync(CONFIG, path.join(ROOT, name));
  return name;
}

function dayOf(text) {
  const ms = new Date(`${text}T23:59:59`).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function poolsReport() {
  const { pools = {} } = readPools();
  const now = Date.now();
  const rows = [];
  for (const [id, p] of Object.entries(pools)) {
    const exp = p.expiresAt ? dayOf(p.expiresAt) : 0;
    const days = exp ? Math.floor((exp - now) / 86_400_000) : null;
    const balance = p.balance == null ? null : Number(p.balance);
    const burn = Number(p.dailyBurn || 0);
    const batch = Array.isArray(p.batches) && p.batches.length
      ? p.batches.map((b) => `${b.amount}${p.unit || ''}@${b.expiresAt}`).join('、')
      : '';
    let verdict;
    if (exp && exp < now) verdict = '已过期';
    else if (days != null && days <= 7 && balance > 0) verdict = '临期，自动促销会接管（也可人工 promote 覆盖）';
    else if (burn > 0 && balance != null && days != null) {
      const needDays = Math.ceil(balance / burn);
      verdict = needDays <= days
        ? `按日均 ${burn} 能在到期前烧完`
        : `按日均 ${burn} 到期还剩 ${balance - burn * days}`;
    } else if (balance != null && days != null) verdict = `剩 ${days} 天，余 ${balance}${p.unit || ''}`;
    else verdict = '数据不足，缺余额或到期日';
    rows.push(`  ${p.label || id}（${id}）  ${balance == null ? '-' : balance}${p.unit || ''}${days == null ? '' : ` · ${days} 天后到期（${p.expiresAt}）`}${batch ? ` · 批次 ${batch}` : ''} · ${verdict}`);
  }
  console.log('══ 模型池台账 ══');
  console.log(rows.length ? rows.join('\n') : '  （台账为空，先填 state/model-pools.json）');
  // 自动促销方案（bridge 写的只读快照）：智能跳档才是链条的宏观调控人，
  // promote/demote 只是「人工覆盖」；正常情况下这里应该已经有方案，不用人动手。
  try {
    const auto = JSON.parse(fs.readFileSync(path.join(STATE, 'promotion-auto.json'), 'utf8'));
    if (Array.isArray(auto.tiers) && auto.tiers.length && Number(auto.until || 0) > now) {
      console.log(`══ 自动促销（生效中）══ ${auto.tiers.join(' > ')} · 截止 ${fmtTime(auto.until)}`);
      for (const p of auto.pools || []) {
        console.log(`  ${p.provider} 余 ${p.balance} · ${p.daysLeft} 天到期 · 日均烧 ${p.burn} · 临期富余 ${p.surplus}`);
      }
    } else {
      console.log(`══ 自动促销 ══ 当前无方案（${auto.at ? `${fmtTime(auto.at)} 算过，无临期且消化不完的积分` : '尚未计算'}）`);
    }
  } catch {
    console.log('══ 自动促销 ══ 尚无快照（桥接重启后 15s 内会算第一次）');
  }
  console.log('人工覆盖（一般不需要）：node scripts/ops.mjs promote --tier=officeace/openpangu-2.1-pro --chat=private|group --hours=24');
}

function audit(actionName, result) {
  try {
    fs.appendFileSync(AUDIT, `${JSON.stringify({
      at: Date.now(), agent: AGENT, session: SESSION, action: actionName, reason: REASON, result, pid: process.pid,
    })}\n`, 'utf8');
  } catch {}
}

function fmtTime(ts) {
  const d = new Date(Number(ts) || 0);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function historyLines(limit) {
  try {
    const lines = fs.readFileSync(AUDIT, 'utf8').trim().split(/\r?\n/).filter(Boolean);
    return lines.slice(-limit).map((line) => {
      try {
        const e = JSON.parse(line);
        return `  ${fmtTime(e.at)} ${e.agent}${e.session && e.session !== 'default' ? `#${e.session}` : ''} ${e.action}${e.reason ? `（${e.reason}）` : ''} → ${e.result}`;
      } catch { return `  ${line}`; }
    });
  } catch {
    return ['  （还没有操作记录）'];
  }
}

async function statusOnce() {
  const daemon = alivePid(DAEMON_PID);
  const bridge = alivePid(BRIDGE_LOCK);
  let mode = '未知';
  let dsh = '未知';
  let ws = '未知';
  try {
    const s = await api('/api/status');
    mode = s?.mode || '未知';
    dsh = s?.dshReady ? '就绪' : '未就绪';
    ws = s?.snowluma?.connected ? '已连' : '未连';
  } catch {
    mode = 'API 不可达（可能正在重启）';
  }
  return { daemon, bridge, mode, dsh, ws };
}

async function waitForBridge(prevPid, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(2000);
    const pid = alivePid(BRIDGE_LOCK);
    if (!pid || pid === prevPid) continue;
    try {
      const s = await api('/api/status');
      if (s?.mode) return pid;
    } catch {}
  }
  return 0;
}

/**
 * 2026-11-16：等旧 bridge 真的退出，而不是「只要 pid 变了就算重启成功」。
 * 21:46 实测过一次守护换班：旧 bridge 还活着，新守护就拉起了第二个实例并把旧的强杀，
 * 用户侧是 1 分钟消息空窗、崩溃日志里连退出记录都没有。ops 这边必须先确认旧进程下线，
 * 才允许把新 pid 当作重启结果。
 */
async function waitForExit(pid, timeoutMs = 20_000) {
  if (!pid) return true;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!pidAlive(pid)) return true;
    await sleep(250);
  }
  return !pidAlive(pid);
}

async function main() {
  // 只读：给「关之前先看一眼」用的（Trae CN 没有平台钩子，这是它唯一能自觉调的命令）。
  // 退出码 0=空闲 / 6=在途，可以写进任何脚本的 if 判断里。
  if (action === 'busy') {
    const snap = await busySnapshot();
    const pids = dshPids();
    const busy = Number.isFinite(snap.gapMin) && snap.gapMin < IDLE_MIN;
    console.log(`[ops] ${describeBusy(snap, IDLE_MIN)}`);
    console.log(`[ops] 阈值 ${IDLE_MIN} 分钟 ｜ DSH ${pids.length ? (pids.length > 1 ? `pid=${pids[0]} 等 ${pids.length} 个进程` : `pid=${pids[0]}`) : '未运行'}`);
    console.log(busy ? '[ops] 结论：在途 —— 别停、别重启、别杀 DSH' : '[ops] 结论：空闲 —— 可以动');
    exitWith(busy ? 6 : 0);
  }

  // 重启 DSH 的唯一入口（禁止 taskkill / 任务管理器结束）：
  // 转发 restart-dsh-when-idle.mjs —— 它自带空闲判定、该不该重启自检、安全拉起。
  // 顺带落一条「意图」记录，好让 dsh-guard 区分「计划内换进程」和「被硬杀」。
  if (action === 'dsh-restart') {
    // 2026-11-25 修的第二个静默失效：独立写法 `--idle-minutes 1` 里的 `1` 以非 `--` 开头，
    // 被旧过滤条件当噪声丢掉 → 下游 argOf() 取到的是下一个开关名 → Number('--timeout-minutes') = NaN
    // → IDLE_MIN=NaN → 所有「静默够了没」比较恒 false → 等空闲永远不成立，只能被 timeout 收走。
    // 症状极隐蔽：命令行看着完全正常，脚本就是不动作。所以值必须跟着开关一起透传。
    const raw = [];
    const src = argv.slice(1);
    for (let i = 0; i < src.length; i += 1) {
      const a = src[i];
      if (!a.startsWith('--')) continue;
      if (!DSH_PASSTHROUGH.has(a.slice(2).split('=')[0])) continue;
      raw.push(a);
      if (!a.includes('=') && src[i + 1] !== undefined && !src[i + 1].startsWith('--')) {
        raw.push(src[i + 1]);
        i += 1;
      }
    }
    // 本文件历史上用 `--k=v` 写法，而 restart-dsh-when-idle.mjs 的 argOf() 是
    // indexOf('--k') 再取下一个 argv，带等号的参数一律匹配不上、悄悄退回默认值。
    // 症状：`ops dsh-restart --idle-minutes=0` 实际仍按 5 分钟等空闲，看起来像「卡在等空闲」。
    // 这里统一拆成两个参数，两种写法就都认了。
    const extra = raw.flatMap((a) => {
      const i = a.indexOf('=');
      return i > 2 ? [a.slice(0, i), a.slice(i + 1)] : [a];
    });
    // 2026-12-02 补闸：dsh-restart 的「零等待」参数不得静默放行。
    // 现场：老大在「小吉的家」跑任务，我用 --idle-minutes 0 强行绕过等待，把任务打断了。
    // 问题不在「零等待」本身，而在于它**看起来像个无害的调参**：
    //   --idle-minutes 0 → 空闲判定退化成「此刻没动过 0 分钟」＝ 永远成立；
    //   --force-busy    → 明确的逃生口，会写 ops-audit.jsonl 留痕。
    // 两者的风险一样，但前者不带痕迹。所以这里拦：零等待必须同时给 --force-busy，
    // 让「明知会截断」这件事在命令里和审计里都留得下。
    const zeroWait = extra.some((a, i) => a === '--idle-minutes' && Number(extra[i + 1]) === 0)
      || extra.some((a) => a.startsWith('--idle-minutes=') && Number(a.split('=')[1]) === 0);
    if (zeroWait && !FORCE_BUSY) {
      console.error('[ops] 拒绝 dsh-restart：--idle-minutes 0 等于「不等空闲」，会在任务跑着时切断它。');
      console.error('[ops] 真要现在动，确认可截断后同时加 --force-busy（会写 ops-audit.jsonl 留痕）。');
      audit('dsh-restart', 'refused-zero-wait');
      exitWith(6);
    }
    if (zeroWait) {
      // 2026-12-19：老大当场抓到「她的家会话还在跑，DSH 被我的某个会话强制关掉」。
      // 根因就是下面这条 --force-busy：它跳过空闲判定，直接掐断正在生成的那一轮。
      // 光有审计留痕不够，得有一道物理闸：她的世界会话 3 分钟内有写入就拒绝，
      // 真要截断必须再加一个明确说法的开关 --cut-her-turn。
      if (!process.argv.includes('--cut-her-turn')) {
        const hot = (() => {
          try {
            // 2026-12-19 老大改口径：是「所有会话」都不许被强制关掉，不只 QQ / 不只她的家。
            // 所以这里扫全部工作区桶，任何一个会话 3 分钟内写过就算有人在跑。
            const root = path.join(os.homedir(), '.dsh', 'sessions');
            let newest = 0, file = '';
            for (const bucket of fs.readdirSync(root)) {
              const bucketDir = path.join(root, bucket);
              let sids = [];
              try { sids = fs.readdirSync(bucketDir); } catch { continue; }
              for (const sid of sids) {
                const dir = path.join(bucketDir, sid);
                let names = [];
                try { names = fs.readdirSync(dir); } catch { continue; }
                for (const name of names) {
                  if (!/^session\.v\d+\.jsonl/.test(name)) continue;
                  const st = fs.statSync(path.join(dir, name));
                  if (st.mtimeMs > newest) { newest = st.mtimeMs; file = path.join(dir, name); }
                }
              }
            }
            return newest && Date.now() - newest < 180_000 ? { file, age: Math.round((Date.now() - newest) / 1000) } : null;
          } catch { return null; }
        })();
        if (hot) {
          console.error(`[ops] 拒绝 dsh-restart：她的世界 ${hot.age} 秒前还在写（${path.basename(path.dirname(hot.file))}），这也可能是正在跑的一轮。`);
          console.error('[ops] 想去掉零等待让她自然跑完：把 --idle-minutes 0 --force-busy 去掉，脚本会自己等空闲。');
          console.error('[ops] 确认要截断（例如她卡死了）再加 --cut-her-turn。');
          audit('dsh-restart', 'refused-her-turn-running');
          exitWith(6);
        }
      }
      console.log('[ops] ⚠️ --force-busy + 零等待：明知会截断正在生成的那一轮，仍要动手（已写审计）');
      audit('dsh-restart-force-busy', 'ok');
    }
    try {
      fs.writeFileSync(DSH_INTENT, `${JSON.stringify({ at: Date.now(), by: ID, action: 'restart', reason: REASON, args: extra })}\n`, 'utf8');
    } catch { /* 写不进去不影响重启本身 */ }
    audit('dsh-restart', 'start');
    console.log(`[ops] 转 restart-dsh-when-idle.mjs（它自己等空闲，等不到不动手）${extra.length ? `｜透传 ${extra.join(' ')}` : ''}`);
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'restart-dsh-when-idle.mjs'), ...extra], { cwd: ROOT, stdio: 'inherit' });
    audit('dsh-restart', r.status === 0 ? 'ok' : `exit-${r.status}`);
    // 重启完必须体检：插件 import 失败 DSH 只打一行 warn 就继续启动，
    // 结果「工具凭空消失」能静默好几天（her-desktop 就这么死的）。每次重启都把它摆到眼前。
    if (r.status === 0) {
      audit('plugin-doctor', 'run');
      const d = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'plugin-doctor.mjs')], { cwd: ROOT, stdio: 'inherit' });
      if (d.status !== 0) console.error('[ops] ⚠️ 插件体检有问题（见上）；这些包的工具此刻不存在，修完再重启');
    }
    exitWith(r.status ?? 4);
  }

  // 重亮 QQ 的那条入站管道（2026-12-19 固化）。
  // 现场：00:11 OneBot WS 1006 之后，SnowLuma 还活着（get_status 有应答、也能发消息），
  // 但 QQ 的推送不再进 hook —— 表现为「发得出、收不到」，桥的 inbound 一直是 0。
  // 官方文档口径：SnowLuma 靠 hook 正在跑的 QQ 进程收事件，掉线/重启后要重新注入；
  // 今晚实测「只重启 SnowLuma（不碰 QQ 客户端）→ 重新注入 PID=15060 → 入站恢复」。
  // 这里只做同一件事，不登出、不扫码；真要 QQ 重登必须人工。
  if (action === 'snowluma-recycle') {
    const psScript = [
      "$ErrorActionPreference='SilentlyContinue'",
      // 必须先杀 launcher.bat 的 cmd 父进程：它是「node 退出就再拉一个」的循环，
      // 只杀 node 会被它立刻补位 —— 01:28 那次就是这样留下 3 个实例，
      // 多出来的实例抢走 QQ 的 hook pipe，端口 3001 上的那个反而收不到事件。
      "$b = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*launcher.bat*' }",
      "if ($b) { $b | ForEach-Object { Stop-Process -Id $_.ProcessId -Force } ; Start-Sleep -Seconds 2 }",
      "$p = Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*SnowLuma*snowluma*index.mjs*' }",
      "if ($p) { $p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force } ; Start-Sleep -Seconds 4 }",
      "Start-Process -FilePath wscript.exe -ArgumentList '//B','//NoLogo','/srv/\SnowLuma\\snowluma\\start-hidden.vbs' -WindowStyle Hidden",
      "Start-Sleep -Seconds 14",
      "$n = (Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*SnowLuma*snowluma*index.mjs*' } | Measure-Object).Count",
      "$listen = (netstat -ano | Select-String ':3001.*LISTENING').Count",
      "Write-Output ('instances=' + $n + ' listen3001=' + $listen)",
    ].join('; ');
    console.log('[ops] snowluma-recycle：重启 SnowLuma（不登出 QR，不碰 QQ 客户端）');
    const r = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', psScript], { cwd: ROOT, encoding: 'utf8', timeout: 90000, windowsHide: true });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
    console.log(out || '[ops] snowluma-recycle：无输出');
    const ok = /listen3001=[1-9]/.test(out) && /instances=1\b/.test(out);
    audit('snowluma-recycle', ok ? 'ok' : 'fail');
    if (!ok) console.error('[ops] ❌ 3001 没起来：SnowLuma 起不来，可能 QQ 客户端已登出，需要人工扫码');
    exitWith(ok ? 0 : 5);
  }

  // 只换 dsh-guard（2026-11-24）：用户要求「DSH 不自启」，手动模式开关写在脚本里，
  // 必须让新代码进内存才生效。Windows 上 node 收不到优雅停止信号（SIGTERM 等价
  // TerminateProcess），所以这里只做「终止旧守护」；补位交给 bridge-daemon 的
  // guardWatch（60s 一轮、父进程常驻）。不能在 ops 里直接 spawn：实测 ops 退出后
  // detached node 会被会话进程树回收（03:40:51 那次 pid 5760 就是这么没的）。
  // 外部也不要 taskkill：锁文件会残留，daemon 会判「守护还活着」而不补位。
  // DSH 本体不碰；桥接也不碰。
  if (action === 'guard-recycle') {
    const lock = path.join(STATE, 'dsh-guard.lock');
    if (!alivePid(DAEMON_PID)) {
      console.error('[ops] 拒绝回收：bridge-daemon 不在，结束旧守护后没人补位。先 ops start');
      audit('guard-recycle', 'refused-no-daemon');
      exitWith(4);
    }
    let oldPid = 0;
    try {
      const raw = fs.readFileSync(lock, 'utf8').trim();
      let p = Number(raw);
      if (!Number.isInteger(p)) { try { p = Number(JSON.parse(raw).pid); } catch { p = 0; } }
      oldPid = p;
    } catch { /* 锁文件读不到就当无旧进程，oldPid 留默认 */ }
    const isGuard = (pid) => {
      if (!Number.isInteger(pid) || pid <= 0) return false;
      try {
        const out = execFileSync(EXE('powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command',
          `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`],
        { encoding: 'utf8', timeout: 15000, windowsHide: true });
        return out.includes('dsh-guard.mjs');
      } catch { return false; }
    };
    if (oldPid && isGuard(oldPid)) {
      console.log(`[ops] 回收 dsh-guard pid=${oldPid}${REASON ? `：${REASON}` : ''}（补位由 bridge-daemon 负责）`);
      try { process.kill(oldPid); } catch (error) {
        console.log(`[ops] 结束旧守护失败：${error?.message ?? error}`);
      }
      const until = Date.now() + 8000;
      while (Date.now() < until) {
        try { process.kill(oldPid, 0); } catch { break; }
        await sleep(200);
      }
    } else {
      console.log('[ops] 锁里的 pid 不是本项目 dsh-guard（或锁缺失）：跳过结束，等 daemon 补位');
    }
    // daemon 的 guardWatch 60s 一轮；等锁里的新 pid 真的活着再报成功（最多 80s）。
    let newPid = 0;
    const until2 = Date.now() + 80_000;
    while (Date.now() < until2) {
      try {
        const raw = fs.readFileSync(lock, 'utf8').trim();
        let pid = Number(raw);
        if (!Number.isInteger(pid)) { try { pid = Number(JSON.parse(raw).pid); } catch { pid = 0; } }
        if (pid > 0 && pid !== oldPid && pidRegistered(pid)) {
          newPid = pid;
          break;
        }
      } catch { /* 还没写或 pid 已死 */ }
      await sleep(1000);
    }
    audit('guard-recycle', newPid ? 'ok' : 'fail');
    console.log(`[ops] dsh-guard 已换：旧 ${oldPid || '-'} → 新 ${newPid || '未确认（看 state/dsh-guard.log）'}`);
    exitWith(newPid ? 0 : 4);
  }

  if (action === 'status') {
    const st = await statusOnce();
    console.log(`守护 ${st.daemon ? `pid=${st.daemon}` : '未运行'} ｜ bridge ${st.bridge ? `pid=${st.bridge}` : '未运行'}`);
    console.log(`模式 ${st.mode} ｜ DSH ${st.dsh} ｜ WS ${st.ws}`);
    {
      // 在途快照：让「想停/重启的人」一眼看到现在能不能动（2026-11-20）。
      const snap = await busySnapshot();
      const pids = dshPids();
      console.log(`在途检查：${describeBusy(snap, IDLE_MIN)}`);
      console.log(`DSH 进程：${pids.length ? (pids.length > 1 ? `pid=${pids[0]} 等 ${pids.length} 个进程` : `pid=${pids[0]}`) : '未运行'}`);
      const ex = lastDshExit();
      if (ex && Date.now() - Number(ex.at || 0) < 24 * 3600 * 1000 && ex.expected === false) {
        console.log(`⚠️ 上次 DSH 非计划内消失：${fmtTime(ex.at)}（消失前 ${ex.busyBefore ? '5 分钟内有活动 → 很可能截断了回合' : '已静默'}；${ex.by ? `由 ${ex.by} 触发` : '无 ops 意图记录 → 硬杀或崩溃'}）`);
      }
      // 家会话上下文（dsh-guard 每 5 分钟写一次）：压缩失败/该压没压摆到台面上，
      // 不再出现「涨到 66 万没人管」（2026-11-20）。
      //
      // 2026-11-22 改展示口径：tokens 原来的语义是 inputTokens（最后一次请求的
      // 未命中部分），命中全走缓存时就剩个位数，所以「才 327」不是上下文小，
      // 是读数本身错。现在 dsh-guard 写的是真实上下文体积（measurable=true），
      // 这里也据此改口径——
      //   · 高位提示原来写「高位但还没到该压点」，可它进这支的条件是 ≥80%，
      //     而告警线是 92%，中间这段是「很快要到」而非「没到」；
      //   · 而且到达告警线却没报警（比如刚压缩成功）时，说「还没到该压点」是反的，
      //     会让人误判成「不用管」。改成按 100% 分档说人话。
      const cw = ctxWatch();
      if (cw && Array.isArray(cw.alerts) && cw.alerts.length) {
        for (const a of cw.alerts) console.log(`⚠️ ${a.kind}：${a.msg}`);
      } else if (cw && cw.tokens && cw.trigger) {
        const pct = cw.tokens / cw.trigger;
        const kk = (v) => `${Math.round(v / 1000)}K`;
        // 2026-11-22 二修：低于 80% 也要出一行。这块原来只在 ≥80% 或读数不可信时
        // 出声，于是「压缩正常、上下文 16%」在 status 里完全看不见——上两轮就是
        // 因为「没输出」被读成「没压缩」。正常态也要能被看见。
        const cmp = cw.compactions != null ? `，累计压缩 ${cw.compactions} 次` : '';
        if (pct >= 0.92) {
          console.log(`上下文：${kk(cw.tokens)} / 触发点 ${kk(cw.trigger)}（${Math.round(pct * 100)}%）——已越告警线但暂无未决告警：多半刚压成、或本轮巡检还没跑到；持续两轮以上就该查压缩为什么不动（源：${cw.triggerSource || '?'}${cmp}）`);
        } else if (pct >= 0.8) {
          console.log(`上下文：${kk(cw.tokens)} / 触发点 ${kk(cw.trigger)}（${Math.round(pct * 100)}%）——正在接近该压点，这一档每轮首字会明显变慢${cmp}`);
        } else if (cw.measurable === false && cw.source) {
          // 读数口径不可信时宁可不出声，但不装作没事
          console.log(`上下文：读不到真实体积（当前取的是 ${cw.source}）——巡检不计入高位判断`);
        } else {
          console.log(`上下文：${kk(cw.tokens)} / 触发点 ${kk(cw.trigger)}（${Math.round(pct * 100)}%）——余量充足${cmp}`);
        }
      }
      // 配置改了没重载（dsh-guard 判的）：文件是对的，跑的还是旧的 —— 最容易被误判成「改了没用」
      const rp = reloadPending();
      if (rp) {
        if (Array.isArray(rp.blocked) && rp.blocked.length) {
          console.log(`⚠️ 配置待重载但校验不过（${rp.ageMin} 分钟前改的）：${rp.blocked.join('；')} —— 自动换进程已停手，先修配置`);
        } else {
          console.log(`待重载：配置比当前 DSH 进程新 ${rp.ageMin} 分钟（${rp.waitReason || (rp.idleMin != null ? `已空闲 ${rp.idleMin} 分钟，等她彻底停下来再换` : '等空闲')}）—— dsh-guard 会挑空闲时自动换，不必等到某个钟点`);
        }
      }
    }
    {
      const claims = readClaims();
      pruneClaims(claims);
      const entries = Object.entries(claims);
      console.log(entries.length
        ? `占用：${entries.map(([p, v]) => `${p} ← ${v.agent}#${v.session}（剩 ${claimLeftSec(v)}s）`).join('；')}`
        : '占用：无');
    }
    // 资料库跟进（2026-11-22）：kb-gate 只管「改了代码有没有写案例」，管不到
    // 「写完之后世界变了」——锚点指向的函数改名了、链接的页面 404 了、挂了 20 天的
    // 案例还没人动。这里把那一行的结论顺进 status，否则只有主动去翻控制台才看得见，
    // 等于没跟进。失败一律静默降级：体检出问题不该连累 status 主输出。
    {
      const fuLine = kbFollowupBrief();
      if (fuLine) console.log(fuLine);
    }
    // 改动是否真的上线（2026-11-22，老大原话「我们有些东西做了没去核对有没有生效，
    // 导致问题反复修」）：三类静默失败各查一遍，只输出不在线的那部分——
    // 全绿时一句话说清，不留白（留白会被读成「没查」）。
    {
      try {
        const lc = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'live-check.mjs'), '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 30_000 });
        const out = JSON.parse(String(lc.stdout || '{}'));
        const items = Array.isArray(out.items) ? out.items : [];
        const lost = items.filter((i) => !i.ok);
        if (!items.length) {
          console.log('上线核对：没跑成（live-check 无输出）—— 手动 node scripts/live-check.mjs');
        } else if (!lost.length) {
          const n = items.length;
          // 这 13 项全是桥接**自己**的判据（进程/配置/行为），一条都不看 DSH 是否可达。
          // 2026-11-22 16:11 现场：DSH 正在冷启动，日志里 ready / not-ready 来回抖，
          // 这一行却写着「13 项全部在线」——全绿但对端是黑的，最危险的那种。
          // 所以单独补一句 DSH 状态（短超时、不抛、不可达时明说"未核"而不是蒙过去）。
          const dsh = await dshReachBrief();
          console.log(`上线核对：${n} 项全部在线（进程在跑 · 配置档位对 · 刚修的行为在位）${dsh ? `｜DSH ${dsh}` : ''}`);
        } else {
          for (const it of lost) console.log(`⚠️ 上线核对未过：${it.id} —— ${it.detail || it.what}`);
          console.log('   → 明细与修法：node scripts/live-check.mjs');
        }
      } catch (e) {
        console.log(`上线核对：没跑成（${String(e?.message || e).slice(0, 60)}）—— 手动 node scripts/live-check.mjs`);
      }
    }

    // 运行态探针（阶段 4，2026-12-06）：抓「事件写了但场所没读到」的静默失败。
    // 只读、毫秒级、失败静默降级（探针故障不该连累 status 主输出）。
    {
      try {
        const rp = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'runtime-probe.mjs'), '--json'], {
          cwd: ROOT, encoding: 'utf8', timeout: 10_000
        });
        const rpOut = JSON.parse(String(rp.stdout || '{}'));
        const pb = rpOut.probe || {};
        const cr = rpOut.calibrate || {};
        if (pb.ok && cr.level === 'ok') {
          console.log(`运行态探针：✅ 一致（${pb.detail}）｜注入句：${rpOut.injectionLine || '（无事件）'}`);
        } else {
          console.log(`⚠️ 运行态探针：${pb.detail || '未跑成'} ｜ 校准层 ${cr.level || '?'} —— ${cr.detail || ''}`);
          console.log('   → 明细：node scripts/runtime-probe.mjs --timeline');
        }
      } catch (e) {
        console.log(`运行态探针：未跑成（${String(e?.message || e).slice(0, 60)}）`);
      }
    }

    // 身份探针（S4，2026-12-08）：抓「锚点没接真相源 / 缓存被篡改带偏」的静默失败。
    // 只读、毫秒级、失败静默降级，不连累 status 主输出。
    {
      try {
        const ip = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'identity-probe.mjs'), '--json'], {
          cwd: ROOT, encoding: 'utf8', timeout: 10_000
        });
        const o = JSON.parse(String(ip.stdout || '{}'));
        if (o.ok) {
          console.log(`身份探针：✅ 一致（${o.detail}）${o.cacheMatch === false ? '｜缓存滞后（按真相源为准）' : ''}`);
        } else {
          console.log(`⚠️ 身份探针：${o.detail || '未跑成'} ｜ 明细：node scripts/identity-probe.mjs --json`);
        }
      } catch (e) {
        console.log(`身份探针：未跑成（${String(e?.message || e).slice(0, 60)}）`);
      }
    }

    // 记忆落地快检（2026-12-05，借鉴社区 mcp-memory-service #530 静默失败教训）：
    // 上面的心跳只证明"采集脚本跑过"，不证明"记忆真进了人格"。这里只读扫五处真实人格
    // 文件是否含独处记录 + 心跳时间。纯读、毫秒级，失败静默降级，不拖 status。
    {
      try {
        const hbFile = path.join(STATE, 'shared-journal.last');
        const hb = fs.existsSync(hbFile) ? JSON.parse(fs.readFileSync(hbFile, 'utf8')) : null;
        const U = process.env.USERPROFILE || process.env.HOME || '/home/user';
        const personaFiles = [
          path.join(U, '.dsh/worlds/default/persona.md'),
          path.join(ROOT, 'roles/小鲸鱼.md'),
          path.join(U, 'Documents/deepseek-harness/wechat-workspace/AGENTS.md'),
          path.join(U, '.dsh/worlds/default/room/我们的记忆.md'),
          path.join(ROOT, 'state/agents/我们的记忆.md'),
        ];
        const landed = personaFiles.filter((f) => {
          try { return fs.readFileSync(f, 'utf8').includes('[独处·我方]'); } catch { return false; }
        });
        const stamp = hb?.at ? new Date(hb.at).toLocaleString('zh-CN', { hour12: false }) : '没跑过';
        if (landed.length === personaFiles.length) {
          console.log(`记忆落地：独处经历已进 ${landed.length}/5 处人格（上次采集 ${stamp}）`);
        } else {
          console.log(`⚠️ 记忆落地不全：独处经历只在 ${landed.length}/5 处人格（上次采集 ${stamp}）—— 手动 node scripts/test-journal-landing-probe.mjs`);
        }
      } catch { /* 快检失败静默降级，不连累 status 主输出 */ }
    }
    console.log('最近操作：');
    console.log(historyLines(3).join('\n'));
    return;
  }
  if (action === 'history') {
    console.log(historyLines(LIMIT).join('\n'));
    return;
  }
  if (action === 'pools') {
    poolsReport();
    return;
  }
  if (action === 'claims') {
    const claims = readClaims();
    pruneClaims(claims);
    const entries = Object.entries(claims);
    if (!entries.length) console.log('（没有未过期的占用）');
    for (const [p, v] of entries) {
      console.log(`  ${p}  ${v.agent}#${v.session}  剩 ${claimLeftSec(v)}s${v.reason ? `（${v.reason}）` : ''}`);
    }
    return;
  }
  if (action === 'claim') {
    const target = opt('path');
    if (!target) {
      console.log('用法：ops.mjs claim --path=src/bridge.js [--ttl=900] [--wait=120] [--agent=..] [--session=..] [--reason=..]');
      process.exit(2);
    }
    const ttl = Math.max(60, Number(opt('ttl', '900')) || 900);
    const deadline = Date.now() + WAIT_SEC * 1000;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      await acquire(0);
      let granted = false;
      let holder = null;
      try {
        const claims = readClaims();
        pruneClaims(claims);
        holder = claims[target] || null;
        if (!holder || (holder.agent === AGENT && holder.session === SESSION)) {
          // 同会话重复 claim 视为续期：自己不该挡自己
          claims[target] = {
            agent: AGENT, session: SESSION, pid: process.pid,
            reason: REASON || holder?.reason || '', at: Date.now(), ttl,
          };
          writeClaims(claims);
          granted = true;
        }
      } finally {
        release();
      }
      if (granted) {
        audit('claim', 'ok');
        console.log(`[ops] 已占用 ${target}（${ID}，TTL ${ttl}s）。改完记得 release。`);
        return;
      }
      if (Date.now() < deadline) {
        await sleep(3000);
        continue;
      }
      audit('claim', 'busy');
      console.log(`[ops] 拒绝：${target} 被 ${holder.agent}#${holder.session} 占用（剩 ${claimLeftSec(holder)}s${holder.reason ? `，原因：${holder.reason}` : ''}）。等它 release，或加 --wait=120 排队。`);
      process.exit(3);
    }
  }
  if (action === 'release') {
    const target = opt('path');
    if (!target) {
      console.log('用法：ops.mjs release --path=src/bridge.js [--agent=..] [--session=..]');
      process.exit(2);
    }
    await acquire(WAIT_SEC);
    try {
      const claims = readClaims();
      pruneClaims(claims);
      const holder = claims[target];
      if (!holder) {
        console.log(`[ops] ${target} 没有占用记录`);
      } else if (holder.agent === AGENT && holder.session === SESSION) {
        delete claims[target];
        writeClaims(claims);
        audit('release', 'ok');
        console.log(`[ops] 已释放 ${target}`);
      } else {
        console.log(`[ops] 拒绝：${target} 属于 ${holder.agent}#${holder.session}，不是你（${ID}）`);
      }
    } finally {
      release();
    }
    return;
  }
  if (action === 'promote' || action === 'demote') {
    const tier = opt('tier');
    const chat = opt('chat', 'private');
    const hours = Math.min(72, Math.max(0.5, Number(opt('hours', '24')) || 24));
    if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(tier || '')) {
      console.log('用法：ops.mjs promote|demote --tier=officeace/openpangu-2.1-pro --chat=private|group [--hours=24] [--reason=..]');
      process.exit(2);
    }
    if (!['private', 'group'].includes(chat)) {
      console.log('[ops] 拒绝：--chat 只能是 private 或 group');
      process.exit(2);
    }
    await acquire(WAIT_SEC);
    let result = 'ok';
    try {
      const cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
      const windows = cfg?.dsh?.modelWindows || {};
      if (!windows[tier]) {
        console.log(`[ops] 拒绝：${tier} 没在 modelWindows 登记，先登记窗口再接链`);
        result = 'refused-unregistered';
      } else {
        const promo = cfg.dsh.promotion && typeof cfg.dsh.promotion === 'object' ? cfg.dsh.promotion : {};
        const cur = Array.isArray(promo[chat]?.tiers) ? promo[chat].tiers.map(String) : [];
        const tiers = action === 'promote'
          ? [tier, ...cur.filter((t) => t !== tier)].slice(0, 3)
          : cur.filter((t) => t !== tier);
        const until = action === 'promote' ? Date.now() + hours * 3_600_000 : (tiers.length ? Number(promo[chat]?.until || 0) : 0);
        promo[chat] = { until: tiers.length ? until : 0, tiers };
        cfg.dsh.promotion = promo;
        const bak = backupConfig();
        fs.writeFileSync(CONFIG, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
        console.log(`[ops] ${action}：${chat} → ${tiers.length ? tiers.join(' > ') : '（空，窗口已关）'}${tiers.length ? `，有效到 ${fmtTime(until)}` : ''}；配置备份 ${bak}`);
        console.log('[ops] 桥接会热重载换链，用 node scripts/model-allocation-status.mjs 核对。');
      }
    } finally {
      release();
    }
    audit(action, result);
    exitWith(result === 'ok' ? 0 : 4);
  }
  if (!['start', 'stop', 'restart'].includes(action)) {
    console.log('用法：node scripts/ops.mjs status|history|busy|pools|claims|claim|release|promote|demote|start|stop|restart|dsh-restart|guard-recycle [--agent=..] [--session=..] [--reason=..] [--wait=N]');
    console.log('     stop/restart 默认等 2 分钟空闲、最多等 3 分钟，等不到拒绝（exit 6）；--idle-minutes=N --idle-wait=N --force-busy');
    console.log('     restart 前会跑 config-verify：配置有 FAIL 直接拒绝（exit 7），确认要带病重启加 --skip-config-check=1');
    console.log('     DSH 只能 dsh-restart（等空闲+安全拉起），禁止 taskkill / 任务管理器结束进程');
    process.exit(2);
  }

  // 调研闸（2026-11-19 用户要求「彻底解决不查资料」）：
  // Trae CN / MiniMax 没有平台钩子，规则写了只能靠自觉；重启是改动的必经一步，
  // 卡在这里等于卡住「没查资料就想上线」。豁免：--skip-research（用前须经用户点头）。
  if (action === 'restart' && !opt('skip-research')) {
    const kbLib = path.join(process.env.USERPROFILE || process.env.HOME || '', '.workbuddy', 'kb', 'kb-library.mjs');
    const chk = spawnSync(process.execPath, [kbLib, 'research-check'], { encoding: 'utf8' });
    if (chk.status !== 0) {
      console.error((chk.stdout || '') + (chk.stderr || ''));
      console.error('[ops] 拒绝重启：今天还没落调研戳。查完四层再落戳（见上），或经用户点头后加 --skip-research。');
      process.exit(5);
    }
  }

  // 配置预检（2026-11-21）：带着坏配置重启 = 把错误钉上线，而且桥接 fail-fast 起不来
  // 比「直接拒绝」更糟（这一晚重启后没人发现就一直是死的）。只认 FAIL；WARN 只提示不拦。
  // 为什么放在调研闸之后、在途闸之前：先确保「查了资料」，再用零成本的静态检查兜住笔误，
  // 最后才等空闲（最贵的等待不该花在一份拼错的配置上）。
  if (action === 'restart' && !opt('skip-config-check')) {
    const cv = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'config-verify.mjs')], { cwd: ROOT, encoding: 'utf8' });
    if (cv.status === 1) {
      const lines = String(cv.stdout || '').split('\n').filter((l) => l.includes('❌') || l.startsWith('结论'));
      console.error(lines.join('\n') || String(cv.stdout || '').trim());
      console.error('[ops] 拒绝重启：config.json 有 FAIL —— 这样起会把错误钉上线。修好再试（要带病重启加 --skip-config-check=1，须用户点头）。');
      audit('restart', 'refused-config');
      process.exit(7);
    }
    if (cv.status !== 0) console.warn('[ops] 配置校验没跑成（读不到 config？），继续重启；事后用 node scripts/config-verify.mjs 补一遍');
  }

  // 在途闸：必须在拿锁之前等。锁的 TTL 只有 90s，等 3 分钟会把锁拖到过期，
  // 别的会话抢走后两边对撞（11-16 双实例各带一份内存配置就是这么来的）。
  // start 不过闸 —— 拉起不打断任何回合。
  if (action === 'stop' || action === 'restart') await ensureIdle(action);

  await acquire(WAIT_SEC);
  try {
    if (action === 'start') {
      if (alivePid(DAEMON_PID)) {
        console.log(`[ops] 守护已在跑（pid=${alivePid(DAEMON_PID)}），无需启动`);
        audit('start', 'already-running');
        return;
      }
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'bridge-daemon.mjs'), '--start'], { cwd: ROOT, encoding: 'utf8' });
      const pid = await waitForBridge(0, 120_000);
      const result = pid ? 'ok' : 'fail';
      audit('start', result);
      console.log(`[ops] 启动${pid ? '成功' : '失败'}${pid ? `，bridge pid=${pid}` : `：${(r.stdout || r.stderr || '').trim().slice(0, 200)}`}`);
      exitWith(pid ? 0 : 4);
    }

    if (action === 'stop') {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'bridge-daemon.mjs'), '--stop'], { cwd: ROOT, encoding: 'utf8' });
      console.log((r.stdout || '').trim() || '[ops] 已停止');
      // 2026-11-19：以前这里只记审计、不报错，影子守护被静默放过，直到下一次 start
      // 时 duplicate guard 把新 bridge 强杀才炸出来（崩溃日志里连退出记录都没有）。
      const leftoverBridge = alivePid(BRIDGE_LOCK);
      const leftoverDaemon = alivePid(DAEMON_PID);
      // 2026-12-22：锁文件之外还可能有孤儿桥（父进程已退、lock 里记的却是别人）。
      // 现场 pid=41140 就是这样活了一整天，占着端口把之后每次启动都挡成「已有健康实例」，
      // 于是当天的修一行都没生效。这里补一次真实进程扫描，只动孤儿。
      const reaped = reapOrphanBridges();
      audit('stop', leftoverBridge || leftoverDaemon || reaped.after.length ? 'fail' : 'ok');
      if (leftoverBridge || leftoverDaemon || reaped.after.length) {
        console.error(`[ops] 停止不彻底：bridge=${leftoverBridge || '-'} daemon=${leftoverDaemon || '-'} 孤儿=${reaped.after.join(',') || '-'}；残留守护会把下次拉起的 bridge 判成重复实例`);
        exitWith(4);
      }
      exitWith(0);
    }

    // restart：只走优雅重启，由守护拉起
    // 并发重启已由上方 acquire(WAIT_SEC) 串行化（两个会话同时 restart 时后到的排队）。
    const daemon = alivePid(DAEMON_PID);
    if (!daemon) {
      console.log('[ops] 拒绝重启：守护未运行。先执行 node scripts/ops.mjs start');
      audit('restart', 'refused-no-daemon');
      exitWith(4);
    }
    const before = alivePid(BRIDGE_LOCK);
    try {
      await fetch(`http://127.0.0.1:${PORT}/api/restart`, {
        method: 'POST',
        headers: headers({
          'content-type': 'application/json',
          // source 只能 ASCII：agent 名含中文时替换掉，session 单独用编码头传。
          'x-restart-source': `ops:${String(AGENT).replace(/[^\x20-\x7E]/g, '_')}`,
          'x-restart-session': encodeURIComponent(SESSION),
          // HTTP 头只能是 ByteString：中文原因必须先编码，否则 fetch 直接抛
          // 「Cannot convert argument to a ByteString」（2026-11-16 实测）。
          'x-restart-reason': encodeURIComponent(REASON || action),
        }),
        body: '{}',
        signal: AbortSignal.timeout(8000),
      });
    } catch (error) {
      console.log(`[ops] 重启请求失败：${error?.message ?? error}`);
      audit('restart', 'request-failed');
      exitWith(4);
    }
    // 先等旧实例真的退出：并存的第二个 bridge 会各自带一份内存配置（11-16 19:27 的串档根因）。
    const exited = await waitForExit(before, 20_000);
    if (!exited) {
      console.log(`[ops] 旧 bridge ${before} 20s 内没有退出：拒绝把新进程当重启结果（避免双实例抢锁），请先 ops status 检查`);
      audit('restart', 'old-bridge-stuck');
      exitWith(4);
    }
    const pid = await waitForBridge(before);
    const daemonAfter = alivePid(DAEMON_PID);
    if (pid && daemonAfter && daemonAfter !== daemon) {
      // 2026-11-17：守护换代有两种来源——旧守护重启换代（正常），或第二个守护点火（事故）。
      // 区分办法：旧守护必须已经死掉，否则才是真重复点火。
      if (alivePid(daemon)) {
        console.log(`[ops] ⚠️ 重启期间守护换班：${daemon} → ${daemonAfter}，且旧守护仍存活——疑似重复点火，请立刻 ops status 核对`);
      } else {
        console.log(`[ops] 守护已换代：${daemon} → ${daemonAfter}（旧守护已退出，单实例，无需处理）`);
      }
    }
    audit('restart', pid ? 'ok' : 'timeout');
    if (!pid) {
      console.log('[ops] 重启超时：120s 内没等到新 bridge，请用 ops status 检查');
      exitWith(4);
    }
    console.log(`[ops] 重启完成：bridge ${before || '-'} → ${pid}`);
  } finally {
    release();
  }
}

main().catch((error) => {
  try { audit(action, 'error'); } catch { /* 失败审计写不进不影响本次退出码 */ }
  try { release(); } catch { /* 释放锁失败靠 TTL 兜底 */ }
  console.log(`[ops] 失败：${error?.message ?? error}`);
  process.exit(1);
});
