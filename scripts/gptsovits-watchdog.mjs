// gptsovits-watchdog.mjs —— 小吉声线引擎（GPT-SoVITS api_v2）的空闲管家。
//
// 为什么需要它：api_v2 一加载就吃 ~2.75GB 显存，而这台机器只有 6GB。
// 常驻最省心，但会把显存长期占死，玩游戏/剪视频时明显不够用。
// 所以采用「按需活着」：有人要用就拉起，闲置一段就退出，把显存还回去。
//
// 分工（刻意不让 tts-edge.js 自己 spawn，避免两个地方都能启动、互相打架）：
//   · tts-edge.js  -> 每次合成前 touch 心跳文件，然后**等**端口就绪（本守护是唯一启动者）
//   · 本守护        -> 看心跳：有需求且没起就拉起；没需求却还活着就杀掉
//
// 判定窗口（2026-11-05 起以「真说话」信号为准，预热心跳只作辅助）：
//   SPEAK 在 WANT_MS 内      = "现在就要说话"，服务没起就拉起（tts-edge 会等 90 秒）
//   SPEAK 超过 IDLE_MS 没有更新 = "冷落太久了"，服务还活着就杀掉，把显存还回去
//   预热心跳只用于「一小时内真的说过话」的连续对话里保活，单独不能拉起引擎
//   ——否则群里每 30 秒一次唤醒就永远拉活，等于没做省电。
//
// 两个刻意的取舍：
// 1. **杀之前先看心跳**，绝不按"进程活了多久"算——一次长对话里连续说话，按运行时长杀
//    会正好卡在用户最需要的时候。只有"没人说话"才是空闲。
// 2. 心跳文件不存在时**先建一个**再判，否则刚开机拉起服务、几秒后就被判"从没被用过"杀掉，
//    形成起-杀-起-杀的死循环。
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 2026-12-18：旧桥移植内部插件期间，bridge-parked.off 在位则退出，不管家声线引擎。
if (fs.existsSync(path.join(ROOT, 'state', 'bridge-parked.off'))) { console.log('[gptsovits-watchdog] bridge parked, exit'); process.exit(0); }
const HEARTBEAT = path.join(ROOT, 'state', 'gptsovits-heartbeat');
/** 「真的要说话了」信号（2026-11-05 新增）：只有实际发起合成时才更新。
 *  与 HEARTBEAT 分开的原因见 tts-edge.js 中 SPEAK 的注释 —— 预热心跳每次唤醒都摸，
 *  群里消息一密集就是每 30 秒一次，用它判空闲等于永远不空闲（实测白占 2.6GB 显存 10 小时）。
 *  文件不存在 = 桥接还没升级到会写它的版本，此时回退到旧的 HEARTBEAT 口径。 */
const SPEAK = path.join(ROOT, 'state', 'gptsovits-speak');
const PORT = Number(process.env.GSV_PORT || 9880);
const IDLE_MS = Number(process.env.GSV_IDLE_MS || 20 * 60 * 1000);
const WANT_MS = Number(process.env.GSV_WANT_MS || 5 * 60 * 1000);
/** 预热心跳在「刚说过话」之后还能维持引擎多久（默认 1 小时）。
 *  作用：一段连续对话里两次说话之间不该被释放；但冷落一小时后，光靠"可能会说"
 *  就不再拉起引擎，否则会变成「杀→预热拉起→杀」的显存抖动。 */
const WARM_KEEP_MS = Number(process.env.GSV_WARM_KEEP_MS || 60 * 60 * 1000);
const TICK_MS = Number(process.env.GSV_TICK_MS || 10 * 1000);

const GSV_DIR = process.env.GSV_DIR || '/srv/\GPT-SoVITS\\GPT-SoVITS-v5-20261006';
const PY = path.join(GSV_DIR, 'runtime', 'python.exe');
const CONF = 'GPT_SoVITS/configs/tts_infer_dafeiyu.yaml';

// Windows 内置命令一律写绝对路径：从非交互 shell 里裸调 netstat/taskkill 会被 MSYS 版抢占，
// 表现为"命令不认参数、立刻返回 0"，守护逻辑就会拿到一堆空结果还浑然不觉。
const NETSTAT = 'C:\\Windows\\System32\\netstat.exe';
const TASKKILL = 'C:\\Windows\\System32\\taskkill.exe';

const stamp = () => new Date().toLocaleTimeString('zh-CN', { hour12: false });
/** 自己写日志文件：从启动器（spawn-hidden）重定向 stdout 对这个进程无效
 *  （见 spawn-hidden.mjs 第 72 行注释，试过会直接起不来），所以由本进程 appendFileSync 落盘。
 *  没有日志的话，将来「该睡没睡 / 该醒没醒」只能靠猜。 */
const LOGFILE = path.join(ROOT, 'state', 'gptsovits-watchdog.log');
const log = (m) => {
  const line = `[${stamp()}] ${m}`;
  console.log(line);
  try { fs.appendFileSync(LOGFILE, line + '\n'); } catch {}
};

function portOpen(timeoutMs = 1000) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port: PORT });
    const done = (v) => { try { sock.destroy(); } catch {} resolve(v); };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
    sock.once('timeout', () => done(false));
  });
}

/** 找正在监听本端口的 PID（服务可能是本守护起的，也可能是别处手动起的，一律按端口认）。 */
function listenerPid() {
  return new Promise((resolve) => {
    execFile(NETSTAT, ['-ano', '-p', 'TCP'], { windowsHide: true, timeout: 8000 }, (err, stdout) => {
      if (err || !stdout) return resolve(null);
      for (const line of stdout.split(/\r?\n/)) {
        if (!line.includes(`:${PORT} `) || !line.includes('LISTENING')) continue;
        const cols = line.trim().split(/\s+/);
        const pid = Number(cols[cols.length - 1]);
        if (Number.isFinite(pid) && pid > 0) return resolve(pid);
      }
      resolve(null);
    });
  });
}

function startService() {
  try {
    const child = spawn(PY, ['api_v2.py', '-c', CONF, '-p', String(PORT)], {
      cwd: GSV_DIR,
      windowsHide: true,
      detached: true,          // 独立进程组：本守护重启/退出不影响它
      stdio: 'ignore'
    });
    child.unref();
    log(`拉起 api_v2（pid ${child.pid}），模型加载预计 30~60 秒`);
  } catch (error) {
    log(`拉起失败：${error?.message ?? error}`);
  }
}

function killService(pid) {
  return new Promise((resolve) => {
    execFile(TASKKILL, ['/PID', String(pid), '/F'], { windowsHide: true, timeout: 8000 }, (err, _o, stderr) => {
      if (err) log(`结束 pid ${pid} 失败：${(stderr || err.message).toString().trim().slice(0, 120)}`);
      resolve(!err);
    });
  });
}

function readHeartbeat() {
  try {
    const st = fs.statSync(HEARTBEAT);
    return st.mtimeMs;
  } catch {
    // 首次运行：补一个"刚刚用过"的心跳，给刚拉起的服务一个完整宽限期，避免起完立刻被杀
    try {
      fs.mkdirSync(path.dirname(HEARTBEAT), { recursive: true });
      fs.writeFileSync(HEARTBEAT, String(Date.now()));
      return Date.now();
    } catch { return Date.now(); }
  }
}

/** 「最近一次真的说话」的时间戳；0 = 桥接尚未写这个信号（升级前的旧口径）。 */
function readSpeak() {
  try { return fs.statSync(SPEAK).mtimeMs; } catch { return 0; }
}

const ago = (ms) => `${Math.round(ms / 60000)} 分钟`;

let starting = 0;      // 上次拉起的时间戳，用于给冷启动留出宽限，避免反复 spawn
let lastState = '';

async function tick() {
  const warm = readHeartbeat();
  const speak = readSpeak();
  // 迁移兼容：桥接还是旧版本、从没写过 SPEAK 时，退回按预热心跳判空闲（旧行为）。
  const idleBase = speak > 0 ? speak : warm;
  const idleMs = Date.now() - idleBase;
  const up = await portOpen();

  const state = up ? (idleMs > IDLE_MS ? 'idle-up' : 'up') : (idleMs < WANT_MS ? 'want' : 'down');
  if (state !== lastState) {
    lastState = state;
    if (state === 'up') log(`服务在线，真实使用 ${ago(idleMs)}前`);
    if (state === 'want') log('检测到使用需求但服务未起，准备拉起');
    if (state === 'idle-up') log(`已 ${ago(idleMs)} 没真正说过话，超过阈值，释放显存`);
  }

  if (up && idleMs > IDLE_MS) {
    const pid = await listenerPid();
    if (pid) {
      log(`结束 api_v2（pid ${pid}）`);
      const ok = await killService(pid);
      if (ok) log('显存已释放；下次有人说话会自动重新拉起');
    }
    return;
  }

  if (!up) {
    // 启动条件分两种：
    // ① 真的有人要说话（合成请求刚亮灯）——必须拉起；
    // ② 预热心跳还热，但仅限「最近一小时内真的说过话」的连续对话场景，
    //    否则群里一直有消息就会一直把引擎拉起来，显存白占。
    const wantSpeak = speak > 0 && Date.now() - speak < WANT_MS;
    const warmAllowed = Date.now() - warm < WANT_MS
      && (speak === 0 || Date.now() - speak < WARM_KEEP_MS);
    if (!wantSpeak && !warmAllowed) return;
    // 冷启动宽限：模型加载要几十秒，这段时间端口还没通，别重复 spawn 出第二个进程
    if (Date.now() - starting < 120 * 1000) return;
    starting = Date.now();
    startService();
  }
}

log(`守护已启动｜端口 ${PORT}｜${IDLE_MS / 60000} 分钟没说话就释放显存｜需求窗口 ${WANT_MS / 60000} 分钟`);

// 手动开关：`node scripts/gptsovits-watchdog.mjs --sleep` 立刻释放显存（打游戏/剪视频前用）；
// `--status` 只看当前状态不动手。守护进程继续在跑，下次说话照常自动拉起。
if (process.argv.includes('--status') || process.argv.includes('--sleep')) {
  const up = await portOpen();
  const pid = up ? await listenerPid() : null;
  if (process.argv.includes('--status')) {
    log(up ? `引擎在线（pid ${pid}），真实使用 ${ago(Date.now() - (readSpeak() || readHeartbeat()))}前` : '引擎已休眠，显存已释放');
    process.exit(0);
  }
  if (!up) { log('引擎已经是休眠状态，显存未被占用'); process.exit(0); }
  if (!pid) { log('端口在监听但找不到 PID，放弃（不动手更安全）'); process.exit(1); }
  log(`按手动指令结束 api_v2（pid ${pid}）`);
  const ok = await killService(pid);
  log(ok ? '显存已释放；下次说话会自动拉起' : '结束失败，请查看上面的错误');
  process.exit(ok ? 0 : 1);
}

// 单实例锁：两个守护同时判活会一个杀一个拉，把服务搅成起-杀死循环。
// 监听一个专用回环端口来占用身份，EADDRINUSE 就是"已有实例在跑"。
const LOCK_PORT = Number(process.env.GSV_LOCK_PORT || 9881);
const lock = net.createServer();
lock.once('error', (e) => {
  // 退出码 9 = 撞到已有实例。启动器 start-gpt-sovits.bat 认这个码并退出自己的 :loop，
  // 否则登录时两条自启路径（启动文件夹 vbs + 计划任务）会各留一个启动器每 30 秒
  // 重拉一次 node、空转刷日志（与 start-config-guard.bat 同一约定，2026-11-05）。
  if (e?.code === 'EADDRINUSE') { log('已有守护实例在运行，本实例退出'); process.exit(9); }
  log(`单实例锁异常（继续运行）：${e?.message ?? e}`);
});
lock.listen(LOCK_PORT, '127.0.0.1', () => {
  lock.unref();   // 只占身份，不阻止进程退出
  void tick();
  setInterval(() => { tick().catch((e) => log(`tick 异常：${e?.message ?? e}`)); }, TICK_MS);
});
