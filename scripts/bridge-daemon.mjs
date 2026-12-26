// 桥接常驻守护：无窗口、无批处理、单实例、自带自愈循环。
//
// 为什么不再用 start.bat（2026-10-27 23:47）：
//   bat 方案有两个不可接受的问题：
//   1. 会在桌面开一个可见 cmd 窗口，循环里 `ping -n 6` 的等待让窗口标题在
//      node/PING 之间来回变、内容周期性刷新 —— 视觉噪音，打扰使用。
//   2. 实测 `detached + windowsHide` 拉起 cmd 会直接失败退出（bat 依赖控制台语境）。
//   Node 原生 spawn 可以直接做到这两点：windowsHide 隐藏窗口、stdio 接文件描述符
//   彻底不用 shell 重定向，退避等待用 setTimeout 而不是外部 ping 命令。
//
// 为什么是「点火 + 守护」两段式：
//   直接常驻的进程挂在当前会话的进程树下，会话结束或回合被中止就会被连带回收
//   （实测 23:33 桥接就这样静默消失过一次）。所以点火进程 spawn 出守护后立即
//   `process.exit(0)`，守护变成孤儿被系统接管，遍历杀进程树时杀不到它。
//
// 为什么加单实例锁（2026-10-28 00:05）：
//   实测出现过**两套拉起源并存**：本守护在跑的同时，另一个工作区用 start.bat 也拉起了
//   一个（PID 54080，对方日志自述"裸跑无 :loop 守护"）。两个实例抢同一个 3100 端口和
//   同一把锁文件，互相把对方挤死，表现为莫名的 exit code=1/code=2。
//   守护自己必须是单例，否则「自愈」会变成「互相残杀」。
//
// 用法：
//   node scripts/bridge-daemon.mjs            # 点火（已有守护在跑则自动跳过）
//   node scripts/bridge-daemon.mjs --serve    # 守护模式（由点火进程内部调用）
//   node scripts/bridge-daemon.mjs --stop     # 停止守护及其拉起的 bridge
//   node scripts/bridge-daemon.mjs --status   # 查看守护状态
import fs from 'node:fs';
import { EXE } from './lib-exe.mjs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { ALIVE, DEAD, UNKNOWN, triageTasklist, watchDecision, cleanExitPlan } from './lib-daemon-probe.mjs';

const SELF_FILE = fileURLToPath(import.meta.url);
const ROOT = 'D:/qq-bridge';
const STATE = path.join(ROOT, 'state');
const LOG_PATH = path.join(STATE, 'bridge-stdout.log');
const DAEMON_LOG = path.join(STATE, 'bridge-daemon.log');
const DAEMON_PID = path.join(STATE, 'bridge-daemon.pid');
const BRIDGE_LOCK = path.join(STATE, 'bridge.lock');
// 2026-12-17：外部旧桥移植为 DSH 0.3 内部插件期间，state/bridge-parked.off 在位时：
// --serve 不再拉起 bridge，也不再兜底拉起 dsh-guard / supervisor（这些由内部插件链路接管）。
// 拆回旧桥时删掉该文件即可恢复全部看护。
const PARK_FLAG = path.join(STATE, 'bridge-parked.off');
const parked = () => fs.existsSync(PARK_FLAG);
// 退出追踪器：以 --import 预加载，用于定位 bridge 的 exit code=1 究竟出自哪一行。
// 它是排障期的临时探针，根因定位后应从这里摘掉。
const TRACER = path.join(ROOT, 'scripts', 'exit-tracer.mjs');
const USE_TRACER = fs.existsSync(TRACER);

const BASE_DELAY_MS = 5000;
const MAX_BACKOFF_MS = 60_000;
const TAIL_LINES = 12;
// #68 看护阈值：连续 3 轮（约 3 分钟）确证死亡才拉起；连续 6 轮存疑打 WARN，不自动动作。
const PROBE_DEAD_LIMIT = 3;
const PROBE_UNKNOWN_LIMIT = 6;

// ── WS 断流看门狗（2026-10-28 事故现场）────────────────────────────────────
//
// 事故：14:59 SnowLuma 重启后桥接的 WS 断开，日志只打了「重连中…」就再无下文，
// 而 /api/status 的 accountOnline / good 一直是 true —— 因为**发消息走 HTTP 3000，
// 收消息走 WS 3001**，两条链条会独立死掉。结果是监控全绿，小吉从 13:20 到 15:00
// 整整一个下午收不到任何群消息，谁 @ 她都毫无反应，谁也看不出来。
//
// 根因在 @snowluma/sdk 的 connect()：`if (this.connectPromise) return this.connectPromise;`
// 只要有一次建连既没 open 也没 close（TCP 通了、WS 握手挂住），这个 promise 就永久
// pending，之后每次重连都拿到同一个死 promise，scheduleReconnect 的无限重试形同虚设。
//
// 于是在守护这一层加外部仲裁：**只看 snowluma.connected 这一个真实信号**，
// 断开够久就调 /api/restart（该接口会先 saveState/saveSocialV2State 再退出，
// 守护随后拉起），比 kill 安全，不会丢未落盘的唤醒配置与会话状态。
// 桥接自身的平滑自愈（close + connect）留给 src/bridge.js，这里是兜底。
const CONSOLE_TOKEN_FILE = path.join(STATE, 'console-token');
const WS_DOWN_GRACE_MS = 90_000;      // 断开超过 90s 才动手，避开正常重连与 token 自愈
const WS_BOOT_GRACE_MS = 120_000;     // 桥接刚起来给足 2 分钟，避免「连不上→重启」死循环
const WS_CHECK_INTERVAL_MS = 30_000;
// 连续快速重启的刹车：如果重启多次仍连不上，说明病根不在桥接（多半是 SnowLuma 整个没了），
// 这时候继续重启只是把桥接变成抖动源、反复打断 DSH 会话，必须拉长间隔。
const WS_FAST_RESTART_LIMIT = 3;
const WS_RESTART_COOLDOWN_MS = 300_000;

// ── 启动前 stdout 日志轮转（2026-11-19）──────────────────────────────────
// bridge-stdout.log 是子进程 stdout 的追加目标：句柄由 bridge 进程持有，运行中
// 在 Windows 上 rename 会 EBUSY，所以只在「拉起前」轮转。重启频率足够高
// （每天多次），8MB 阈值下实际体积不会超过阈值太多；只保留一份 .1。
const ROTATE_BYTES = 8 * 1024 * 1024;
function rotateStdoutLog() {
  try {
    const st = fs.statSync(LOG_PATH);
    if (st.size < ROTATE_BYTES) return;
    const old = LOG_PATH + '.1';
    try { fs.rmSync(old, { force: true }); } catch {}
    fs.renameSync(LOG_PATH, old);
    note(`bridge-stdout.log 已轮转（${(st.size / 1048576).toFixed(1)}MB → .1）`);
  } catch { /* 文件不存在或被占用都不影响拉起 */ }
}

fs.mkdirSync(STATE, { recursive: true });

// 401 只报一次（模块级：probeWs 在模块作用域，拿不到 start() 里的局部变量）。
// 恢复连通后重置，这样「令牌改好又坏掉」还能再报一次。
let wsAuthWarned = false;

function note(msg) {
  try {
    fs.appendFileSync(DAEMON_LOG, `${new Date().toISOString()} [daemon] ${msg}\n`, 'utf8');
  } catch {}
}

/**
 * 备份自动清理（2026-11-15）：每天第一次拉起 bridge 时扫一次 .bak 备份，每个文件每组只留最近 3 份。
 * 规则与安全护栏都在 scripts/backup-prune.mjs 里；这里只负责「每天一次」——脚本自带日期戳，
 * 当天已跑过就只花几十毫秒读个文件就退出。detached 跑，绝不阻塞拉起 bridge。
 */
function pruneBackupsIfDue() {
  try {
    const script = path.join(ROOT, 'scripts', 'backup-prune.mjs');
    if (!fs.existsSync(script)) return;
    const ch = spawn(resolveNodeExe(), [script, '--if-due'], {
      cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true,
    });
    ch.unref();
  } catch (error) {
    note(`备份清理未启动：${error?.message ?? error}`);
  }
}

/**
 * 小浣熊积分守卫（2026-11-28）：每天第一次拉起 bridge 时跑一次。
 * 任一小浣熊账号剩余积分 ≤10% → 把 raccoon/sn-sensenova-6-8-flash 从链上隔离到次日 00:05；
 * 全部恢复到阈值以上 → 解除（只解自己设的，故障隔离不动）。取不到余额时脚本自己退 2、不动状态。
 *
 * 为什么挂在这里：仓库没有别的「每天一次」调度，本守护每次拉起 bridge 都会调 backup-prune
 * 的同款日期闸门；守卫同样自带 --if-due（当天跑过就几十毫秒退出），detached 不阻塞拉起。
 * 桥接只在启动时读 model-chain-state.json，所以脚本落盘后会自己请求 /api/restart ——
 * 否则隔离要等到下一次重启才生效（那时可能已经烧掉一截积分）。
 */
function raccoonGuardIfDue() {
  try {
    const script = path.join(ROOT, 'scripts', 'raccoon-points-guard.mjs');
    if (!fs.existsSync(script)) return;
    const ch = spawn(resolveNodeExe(), [script, '--apply', '--if-due', '--restart'], {
      cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true,
    });
    ch.unref();
  } catch (error) {
    note(`积分守卫未启动：${error?.message ?? error}`);
  }
}

/**
 * 标准 node 解释器解析（与 boot-all.bat 同一条 fallback 链）。
 * 不再继承点火者的 process.execPath：从豆包会话点火出 sandbox node、从计划任务/boot 点火出
 * tools node，两套底座并存会让 PID/身份判断更易混乱。统一钉到固定标准 node。
 */
function resolveNodeExe() {
  const candidates = [];
  const envNode = process.env.QBRIDGE_NODE;
  if (envNode) candidates.push(envNode);
  candidates.push('D:/tools/node/node.exe');
  const wbVersions = path.join(os.homedir(), '.workbuddy', 'binaries', 'node', 'versions');
  // current 可能是指向版本名的文本文件，也可能本身就是目录/符号链接；单独容错，
  // 别让它读取抛 EISDIR/EACCES 连累下面 versions/* 候选列举被整体跳过。
  try {
    const cur = path.join(wbVersions, 'current');
    if (fs.existsSync(cur)) {
      let curIsDir = false;
      try { curIsDir = fs.statSync(cur).isDirectory(); } catch { curIsDir = false; }
      if (curIsDir) {
        candidates.push(path.join(cur, 'node.exe'));
      } else {
        const ver = fs.readFileSync(cur, 'utf8').trim();
        if (ver) candidates.push(path.join(wbVersions, ver, 'node.exe'));
      }
    }
  } catch { /* current 不可读：跳过，仍由 versions/* 候选兜底 */ }
  try {
    for (const d of fs.readdirSync(wbVersions)) {
      candidates.push(path.join(wbVersions, d, 'node.exe'));
    }
  } catch { /* versions 目录缺失就跳过 */ }
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return process.execPath; // 极端情况：标准 node 全缺，退回当前解释器，至少不比原来更差
}

/**
 * PID 三态判活：alive / dead / unknown（口径见 lib-daemon-probe.mjs，#68）。
 * Windows 上 kill(0) 对已退出 PID 不一定抛 ESRCH，故再用 tasklist 复核；
 * 复核命令在 detached 长跑里会间歇失灵，失败时归 unknown——探测通道失败 ≠ 进程不存在，
 * 不再把活守护误判死。
 */
function probeProc(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return DEAD;
  let killSig;
  try { process.kill(pid, 0); killSig = ALIVE; }
  catch (e) {
    if (e?.code === 'ESRCH') return DEAD;
    killSig = e?.code === 'EPERM' ? ALIVE : UNKNOWN;
  }
  if (process.platform !== 'win32') return killSig === DEAD ? DEAD : ALIVE;
  try {
    const out = execFileSync(EXE('tasklist'), ['/FI', `PID eq ${pid}`, '/NH'], {
      encoding: 'utf8', windowsHide: true, timeout: 8000,
    });
    return triageTasklist(out, pid);
  } catch {
    // 复核失败：kill0 说死才确证死，其余按存疑处理
    return killSig === DEAD ? DEAD : UNKNOWN;
  }
}

/** 命令行身份核对：match / nomatch / unknown。查询失败归 unknown，不判身份不符（防 PID 复用误杀）。 */
function probeIdentity(pid, needle) {
  if (!needle || process.platform !== 'win32') return 'match';
  let out;
  try {
    out = execFileSync(EXE('powershell.exe'), [
      '-NoProfile', '-NonInteractive', '-Command',
      `$p=Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue; if($p){ $p.CommandLine }`,
    ], { encoding: 'utf8', timeout: 8000, windowsHide: true });
  } catch {
    return 'unknown';
  }
  const cmd = (out || '').trim();
  if (!cmd) return 'unknown';
  return cmd.includes(needle) ? 'match' : 'nomatch';
}

/** 读 PID/锁文件返回三态；JSON 锁文件取 pid 字段。 */
function probeState(file, expectScript) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8').trim(); } catch { return DEAD; }
  let pid = Number(raw);
  if (!Number.isInteger(pid)) {
    try { pid = Number(JSON.parse(raw).pid); } catch { return DEAD; }
  }
  const state = probeProc(pid);
  if (state !== ALIVE || !expectScript) return state;
  return probeIdentity(pid, expectScript) === 'nomatch' ? DEAD : ALIVE;
}

/** 布尔判活：只在确证 alive 时为真（保留给 stop/status/runOnce 等只认死活的调用点）。 */
function alivePid(file, expectScript) {
  return probeState(file, expectScript) === ALIVE;
}

/**
 * 请桥接优雅退出（它自己会 saveState 再 exit(0)，守护随后拉起）。
 * 2026-11-16：抽出公用，供 WS 看门狗与「锁被活进程占用」两处调用。
 */
async function postRestart(source, reason) {
  const token = readConsoleToken();
  try {
    await fetch('http://127.0.0.1:3100/api/restart', {
      method: 'POST',
      headers: {
        ...(token ? { 'x-console-token': token } : {}),
        'x-restart-source': source,
        'x-restart-reason': reason,
      },
      signal: AbortSignal.timeout(6000),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * 读取本地控制台令牌。**顺序必须与桥接 startConsoleServer() 镜像**：
 * config.consoleToken 合法就用它，此时桥接压根不写 state/console-token；
 * 只有 config 缺失/不合法时才回落到那个自动生成的文件。
 *
 * 旧版只读文件，在本机 config 已配令牌时恒为空串，于是：
 *   · probeWs() 带空 token → /api/status 返回 **401** → 下面的 `if (!res.ok) return 'unknown'`
 *     把 401 归成「端口没起来/正在重启」，WS 看门狗**永不判定断流**；
 *   · 真断流时 postRestart() 也带空 token → /api/restart 401，而函数照样 `return true`，
 *     看门狗以为重启已发出。两个判据一起失效，且不抛异常、不报错。
 * 401 不能被当成「未知」：它说明我们连鉴权都没过，是**肯定拿不到真话**，必须说清楚。
 */
function readConsoleToken() {
  try {
    const fromCfg = String(JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'))?.consoleToken ?? '').trim();
    if (fromCfg) return fromCfg;
  } catch {}
  try {
    return fs.readFileSync(CONSOLE_TOKEN_FILE, 'utf8').trim();
  } catch {
    return '';
  }
}

/**
 * WS 健康探针：唯一判据是 snowluma.connected。
 * accountOnline / good 一律不看 —— 它们描述的是 HTTP action 通道，
 * 正是这次事故里「看起来一切正常」的假象来源。
 *
 * @returns {Promise<'connected'|'down'|'unknown'>}
 */
async function probeWs() {
  const token = readConsoleToken();
  const headers = token ? { 'x-console-token': token } : {};
  let body;
  try {
    const res = await fetch('http://127.0.0.1:3100/api/status', {
      headers,
      signal: AbortSignal.timeout(6000),
    });
    // 端口没起来 / 正在重启：交给进程存活逻辑，不计入 WS 断流
    if (!res.ok) {
      // 401 单独拎出来：它不是「端口没起来」，而是「我们没拿到令牌」。
      // 归成 unknown 会让看门狗永远沉默（宁可不重启，也不误重启 —— 但代价是
      // 真断流时也一声不响）。这条消息隔 30 秒打一次，不刷屏，但别让它无声。
      if (res.status === 401 && !wsAuthWarned) {
        wsAuthWarned = true;
        note('⚠️ /api/status 返回 401：控制台令牌读不到或与桥接不一致，WS 看门狗无法判定断流（检查 config.consoleToken 与 state/console-token）');
      }
      return 'unknown';
    }
    body = await res.json();
  } catch {
    return 'unknown';
  }
  const ws = body?.snowluma;
  if (!ws || typeof ws.connected !== 'boolean') return 'unknown';
  wsAuthWarned = false; // 能读到 body 说明鉴权已过，下次再 401 要重新报
  return ws.connected ? 'connected' : 'down';
}

/**
 * TCP 端口连通性（不用 fetch，避免被 SnowLuma 的鉴权干扰）。
 * 用来区分两种「WS 连不上」：SnowLuma 还在（该重启桥接）vs SnowLuma 整个没了
 * （重启桥接毫无意义，只会把桥接变成抖动源）。
 */
function portOpen(port, timeout = 2500) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host: '127.0.0.1' });
    const done = (v) => { try { sock.destroy(); } catch {} resolve(v); };
    sock.setTimeout(timeout);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });
}

/** 取 bridge 崩溃前的最后若干行输出：崩溃现场和守护日志不必再分开看 */
function tailOfBridgeLog() {
  try {
    const text = fs.readFileSync(LOG_PATH, 'utf8');
    const lines = text.split(/\r?\n/).filter(Boolean);
    return lines.slice(-TAIL_LINES).map((l) => `      | ${l}`).join('\n');
  } catch {
    return '      | （读取 bridge-stdout.log 失败）';
  }
}

/**
 * 单实例判定。
 * PID 文件里的 pid 是**常驻守护自己**写的（不是一次性 CLI），可以安全用于判活。
 * ⚠️ 反例见 coord.js：那里记的是一次性 CLI 的 process.pid，命令返回即消失，
 *    用它判活会把每一条租约都误杀 —— 能不能用 PID 判活，取决于那个 pid 是否属于常驻进程。
 */
function acquireDaemonSlot() {
  const st = probeState(DAEMON_PID, 'bridge-daemon.mjs');
  if (st === ALIVE) {
    const existing = Number(fs.readFileSync(DAEMON_PID, 'utf8').trim());
    return existing && existing !== process.pid ? existing : 0;
  }
  if (st === UNKNOWN) {
    // 存疑：不确证旧守护已死，也不删它的 pid 文件，本轮退出避免双开；
    // 下一轮探测恢复后再判定。
    note('守护状态存疑（判活探测通道间歇失败），本轮退出避免重复双开');
    try { return Number(fs.readFileSync(DAEMON_PID, 'utf8').trim()) || 1; } catch { return 1; }
  }
  // DEAD：残留旧 pid 文件。2026-11-16：O_EXCL 原子创建，避免两个点火都通过判活、
  // 先后覆盖对方 pid，最后都以为自己是唯一实例。
  try {
    const fd = fs.openSync(DAEMON_PID, 'wx');
    fs.writeSync(fd, String(process.pid));
    fs.closeSync(fd);
    return 0;
  } catch (error) {
    if (error?.code !== 'EEXIST') {
      note(`写守护 PID 失败：${error?.message ?? error}`);
      return 0;
    }
  }
  const other = probeState(DAEMON_PID, 'bridge-daemon.mjs');
  if (other === ALIVE) {
    const o = Number(fs.readFileSync(DAEMON_PID, 'utf8').trim());
    return o !== process.pid ? o : 0;
  }
  if (other === UNKNOWN) {
    try { return Number(fs.readFileSync(DAEMON_PID, 'utf8').trim()) || 1; } catch { return 1; }
  }
  // 残留的旧 pid 文件（进程已死）：删掉后抢一次。
  try { fs.unlinkSync(DAEMON_PID); } catch {}
  try {
    const fd = fs.openSync(DAEMON_PID, 'wx');
    fs.writeSync(fd, String(process.pid));
    fs.closeSync(fd);
    return 0;
  } catch (error) {
    note(`接管守护 PID 失败：${error?.message ?? error}`);
    return alivePid(DAEMON_PID, 'bridge-daemon.mjs');
  }
}

function serve() {
  const occupied = acquireDaemonSlot();
  if (occupied) {
    note(`已有守护在跑（pid=${occupied}），本次退出以免重复拉起`);
    process.exit(0);
  }

  let failures = 0;
  let stop = false;
  let child = null;
  let childStartedAt = 0;
  let wsDownSince = 0;
  let wsRestarting = false;
  let wsFastRestarts = 0;
  let wsCooldownUntil = 0;
  let dupTries = 0; // 发现「锁被活进程持有」后的重试次数（见 runOnce）
  let adoptedHolder = 0; // 已被本守护接管观察的 bridge pid（换班期间不抢不杀）

  // 事件循环续命：`child.unref()` 之后子进程不再持有本进程的 handle，
  // 而监听器（exit/error）本身也不算活跃 handle —— 没有这个心跳的话
  // Node 会在 runOnce() 返回后立刻以 exit 0 退出，守护一头一尾才拉一次就没了
  // （2026-10-27 23:52 实测）。
  const heartbeat = setInterval(() => {}, 1 << 30);

  /**
   * WS 断流看门狗的一次检查。
   *
   * 为什么需要它：桥接「活着」和「收得到消息」是两件事。WS 死在 3001，而
   * /api/status 的 accountOnline / good 反映的是 HTTP 3000 的 action 通道，
   * 于是进程在、端口在、自评健康，唯独事件流是空的 —— 这种状态没有任何
   * 自我报告的通道能暴露出来，只能靠外部按 `connected` 这一个字段戳破。
   */
  async function wsTick() {
    if (stop || wsRestarting) return;
    // 刚拉起的这段时间不给判：启动 + token 自愈本身就要几十秒，
    // 否则会陷入「连不上 → 重启 → 又来不及连 → 再重启」的死循环。
    if (childStartedAt && Date.now() - childStartedAt < WS_BOOT_GRACE_MS) return;
    const state = await probeWs();
    if (state === 'unknown') return;            // 端口没响应＝正在重启，不是断流
    if (state === 'connected') { wsDownSince = 0; wsFastRestarts = 0; return; }
    const now = Date.now();
    if (!wsDownSince) { wsDownSince = now; return; }
    if (now - wsDownSince < WS_DOWN_GRACE_MS) return;

    const secs = Math.round((now - wsDownSince) / 1000);
    wsDownSince = 0;

    // 刹车一：SnowLuma 本身已经不在了。此时重启桥接只会连不上再重启，
    // 把桥接变成抖动源、反复打断 DSH 会话 —— 宁可让它保持「安静地断开」，
    // 由人和 SnowLuma 的拉起源去处理。
    if (!(await portOpen(3000)) && !(await portOpen(3001))) {
      note(`⚠️ WS 断开 ${secs}s，且 SnowLuma 的 3000/3001 都不通 —— 判定为 SnowLuma 已停止，跳过重启桥接`);
      return;
    }

    // 刹车二：连续快速重启仍救不回来，说明病根不在桥接，拉长到 5 分钟一次。
    if (now < wsCooldownUntil) {
      note(`WS 仍断开 ${secs}s，处于冷却期（${Math.round((wsCooldownUntil - now) / 1000)}s 后可再试）`);
      return;
    }

    wsRestarting = true;
    note(`⚠️ WS 已断开 ${secs}s 仍未恢复（HTTP 通、WS 死 → 收不到任何消息），调用 /api/restart`);
    try {
      const token = readConsoleToken();
      await fetch('http://127.0.0.1:3100/api/restart', {
        method: 'POST',
        headers: {
          ...(token ? { 'x-console-token': token } : {}),
          'x-restart-source': 'daemon-ws-watchdog',
          'x-restart-reason': `ws-down-${secs}s`,
        },
        signal: AbortSignal.timeout(6000),
      });
      wsFastRestarts += 1;
      if (wsFastRestarts >= WS_FAST_RESTART_LIMIT) {
        wsCooldownUntil = Date.now() + WS_RESTART_COOLDOWN_MS;
        note(`已连续重启 ${wsFastRestarts} 次仍未见好，进入 5 分钟冷却，避免把桥接变成抖动源`);
        wsFastRestarts = 0;
      }
      note('已请求桥接重启（该接口会先保存状态再退出，守护随后拉起）');
    } catch (error) {
      note(`调用 /api/restart 失败：${error?.message ?? error}`);
    } finally {
      setTimeout(() => { wsRestarting = false; }, 15_000);
    }
  }

  const wsWatch = setInterval(() => { void wsTick(); }, WS_CHECK_INTERVAL_MS);

  // 2026-11-19：dsh-guard 的 :loop 被拿掉了（它在 Win11 默认终端下会开一个可见标签页，
  // 且每 5 秒重起一个被锁踢出的 node）。改由守护进程看护：只要 daemon 活着，guard 挂了
  // 就会被重新拉起；反过来 guard 管 DSH 存活。直接用 node 隐藏启动，不经 bat，无窗口。
  const GUARD_LOCK = path.join(STATE, 'dsh-guard.lock');
  const guardState = () => probeState(GUARD_LOCK, 'dsh-guard.mjs');
  const guardStreak = { dead: 0, unknown: 0 };
  const guardWatch = setInterval(() => {
    if (stop || parked()) return;
    const d = watchDecision(guardState(), guardStreak, PROBE_DEAD_LIMIT, PROBE_UNKNOWN_LIMIT);
    guardStreak.dead = d.streak.dead;
    guardStreak.unknown = d.streak.unknown;
    if (d.action === 'spawn') {
      const ch = spawn(resolveNodeExe(), [path.join(ROOT, 'scripts', 'dsh-guard.mjs')], {
        cwd: ROOT,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      ch.unref();
      note(`dsh-guard 连续 ${PROBE_DEAD_LIMIT} 轮确证不在，已重新拉起（pid ${ch.pid}）`);
      guardStreak.dead = 0;
      guardStreak.unknown = 0;
    } else if (d.action === 'warn') {
      note('⚠️ dsh-guard 判活连续多轮存疑：探测通道可能故障，本轮不自动拉起，请人工检查');
    }
  }, 60_000);

  // 2026-12-17 01:18 加：unified-watchdog-supervisor 是 17 个常驻 job 的总开关
  // （白屏巡检、credentials 锁自愈、ledger 锁自愈、会话体积守卫…），但它在此之前
  // **没有任何人看护** —— 不在 ops 的守护链里，bridge-daemon 也不管它，全靠手动起。
  // 于是它一退出，17 个 job 全停，而界面上看不出任何异常：锁又开始滞留、白屏又没人查，
  // 最后表现成「她家老被锁住 / 她哑了一整夜」。本次实测它死了一段时间，
  // credentials-lock-heal 的最后一轮记录还是我手动跑出来的，不是它跑的。
  // 这里照 dsh-guard 同一个模式补看护：60s 一轮，lock 里的 pid 不活就拉起。
  // supervisor 自己也有 acquireLock，两边重复拉也只会有一份在跑。
  const SUP_LOCK = path.join(STATE, 'unified-supervisor.lock');
  // 2026-12-22：判活走三态（#68）。pid 被复用给别的 node 进程时身份核对判 nomatch=死；
  // 探测通道失败归 unknown，不重复拉起。
  const supState = () => probeState(SUP_LOCK, 'unified-watchdog-supervisor.mjs');
  const supStreak = { dead: 0, unknown: 0 };
  const supWatch = setInterval(() => {
    if (stop || parked()) return;
    const d = watchDecision(supState(), supStreak, PROBE_DEAD_LIMIT, PROBE_UNKNOWN_LIMIT);
    supStreak.dead = d.streak.dead;
    supStreak.unknown = d.streak.unknown;
    if (d.action === 'spawn') {
      const ch = spawn(resolveNodeExe(), [path.join(ROOT, 'scripts', 'unified-watchdog-supervisor.mjs')], {
        cwd: ROOT,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      ch.unref();
      note(`unified-watchdog-supervisor 连续 ${PROBE_DEAD_LIMIT} 轮确证不在，已重新拉起（pid ${ch.pid}）`);
      supStreak.dead = 0;
      supStreak.unknown = 0;
    } else if (d.action === 'warn') {
      note('⚠️ unified-watchdog-supervisor 判活连续多轮存疑：探测通道可能故障，本轮不自动拉起，请人工检查');
    }
  }, 60_000);

  const shutdown = () => {
    clearInterval(heartbeat);
    clearInterval(wsWatch);
    clearInterval(guardWatch);
    clearInterval(supWatch);
    stop = true;
    note('收到停止信号，正在退出');
    try { child?.kill(); } catch {}
    // 只清自己的 pid 文件：若已有新守护接管，删掉等于给它开门（2026-11-16）。
    try {
      if (Number(fs.readFileSync(DAEMON_PID, 'utf8').trim()) === process.pid) fs.unlinkSync(DAEMON_PID);
    } catch {}
    setTimeout(() => process.exit(0), 300);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('SIGHUP', shutdown);

  const runOnce = async () => {
    if (stop) return;
    // 2026-12-23 补（审查 a31b2ba7 指出的真问题）：锁判活依赖 tasklist，本机经常
    // ETIMEDOUT → 真身的锁被误判成残留 → 起一个重复实例；重复实例看到端口被占又
    // code=0 自退，被退出处理当成「主动重启」→ 每 15s 一轮。
    // 这里加一道与锁/tasklist 完全无关的前置判据：控制台 3100 还通 = 真身在跑，绝不起第二个。
    let consoleAlive = false;
    try { consoleAlive = await portOpen(3100, 1200); } catch { consoleAlive = false; }
    if (consoleAlive) {
      note('控制台 3100 仍通（真身在跑）→ 不起第二个 bridge，10s 后复核');
      scheduleAgain(10_000, true);
      return;
    }
    // 2026-11-16：锁被活进程持有 = 还有另一个 bridge 在跑。旧写法无条件删锁，
    // 等于给第二个实例开门：两个 bridge 各带一份内存配置，私聊可能落到早已撤掉的
    // hfapi 档上（11-16 19:27 实测），进程还会互相覆盖日志、退出记录对不上。
    const holder = alivePid(BRIDGE_LOCK, 'bridge.js');
    if (holder && holder !== process.pid) {
      // 2026-11-16 21:46 事故：重复守火把刚拉起 65s 的 bridge 判成「旧实例」，
      // 3 次 SIGKILL —— 崩溃日志里没有任何退出记录，用户侧是 1 分钟消息空窗。
      // 现在先看「活着的 bridge + 控制台可通」：通就是健康在跑的实例（bridge.lock
      // 本身就是单实例锁），本守护转为观察；只有活着但控制台不通才请它退出/强杀。
      void portOpen(3100, 1500).then((healthy) => {
        if (stop) return;
        if (healthy) {
          dupTries = 0;
          if (adoptedHolder !== holder) {
            adoptedHolder = holder;
            note(`bridge.lock 由活进程 ${holder} 持有且控制台可通：本守护转为观察，不抢不杀`);
          }
          scheduleAgain(20_000, true);
          return;
        }
        dupTries += 1;
        if (dupTries <= 3) {
          note(`⚠️ bridge.lock 被活进程 ${holder} 持有且控制台不通：先请它优雅退出（第 ${dupTries}/3 次）`);
          void postRestart('daemon-duplicate-guard', `live-bridge-${holder}`);
          scheduleAgain(8_000, true);
          return;
        }
        note(`⚠️ 连续 3 次未能让旧 bridge(${holder}) 退出，强制结束它再拉起`);
        try { process.kill(holder, 'SIGKILL'); } catch (e) { note(`⚠️ 强制结束旧 bridge(${holder}) 失败，留给下一轮重复守卫：${e?.message || e}`); }
        scheduleAgain(1_500, true);
      }).catch(() => scheduleAgain(8_000, true));
      return;
    }
    adoptedHolder = 0;
    dupTries = 0;
    // 走到这里说明没有活着的持有者，锁文件只是没清干净的残留。
    try { fs.unlinkSync(BRIDGE_LOCK); } catch {}

    // 打开句柄前轮转：此刻没有进程持有该文件，rename 安全。
    rotateStdoutLog();
    const out = fs.openSync(LOG_PATH, 'a');
    // 诊断用（2026-12-10）：子进程 stderr 单独落一份，排查「秒退且零输出」。
    // 原先 stdout/stderr 共用一个 fd，无法判断是「没写」还是「写不进去」。
    const errOut = fs.openSync(path.join(STATE, 'bridge-child.err'), 'a');
    // 2026-12-23 补：让 Node 在**致命错误**时留一份诊断报告（含 JS 栈、堆统计、活跃句柄）。
    // 起因：16:52:42 桥接跑一个含图回合时 exit=1，`bridge-crash.log` 里连语言层退出记录都没有
    // （tracer 写「没有任何退出记录 → 被强制终止，或崩溃时来不及写盘」），查不下去。
    // 比 WER 本地转储轻：不用管理员权限、不用改进程外配置，报告是文本，能直接 Read。
    // 注意：只覆盖 Node 自己判定的 fatal error（OOM、未捕获异常、断言失败）；
    // 被 taskkill /F 或原生 SIGSEGV 仍可能什么都不留，那种只能上 WER。
    const REPORT_DIR = path.join(STATE, 'reports');
    try { fs.mkdirSync(REPORT_DIR, { recursive: true }); } catch { /* 建不出来就退化成默认目录 */ }
    const reportArgs = ['--report-on-fatalerror', `--report-directory=${REPORT_DIR}`];
    const args = USE_TRACER
      ? [...reportArgs, '--import', `file:///${TRACER.replace(/\\/g, '/')}`, path.join(ROOT, 'src', 'bridge.js')]
      : [...reportArgs, path.join(ROOT, 'src', 'bridge.js')];
    const ch = spawn(resolveNodeExe(), args, {
      cwd: ROOT,
      detached: true,
      // 接文件描述符：既不用 shell 重定向，也不会出现「stdout 读者消失」的崩溃来源
      // （见 docs/guides/BRIDGE_OPS.md §11）。
      stdio: ['ignore', out, errOut],
      windowsHide: true,
    });
    child = ch;
    childStartedAt = Date.now();
    ch.unref();
    note(`已拉起 bridge pid=${ch.pid}${USE_TRACER ? '（挂载退出追踪）' : ''}`);

    pruneBackupsIfDue();
    raccoonGuardIfDue();

    ch.on('error', (error) => {
      failures += 1;
      note(`spawn 失败(failures=${failures}): ${error?.message ?? error}`);
      scheduleAgain(Math.min(BASE_DELAY_MS * failures, MAX_BACKOFF_MS));
    });

    ch.on('exit', (code, signal) => {
      // 崩溃现场直接进守护日志。此前要交叉比对 bridge.log / stdout / crash.log 三处，
      // 而现在 exit code=1 且不落任何异常时，只有这样才能看到「咽气前最后说了什么」。
      note(`bridge exited code=${code} signal=${signal ?? '-'} failures=${failures} life=${Date.now() - (childStartedAt || Date.now())}ms exec=${resolveNodeExe()}`);
      if (code !== 0) note(`崩溃前最后 ${TAIL_LINES} 行：\n${tailOfBridgeLog()}`);

      if (code === 0) failures = 0;
      else failures += 1;

      // ── 正常退出 = 主动重启（/api/restart），这是唯一「按计划该发生」的退出 ──
      //
      // 2026-11-24 根修：以前这里落到下面的统一退避式子，failures=0 时算出
      //   Math.min(5000 * 2 ** Math.min(0 - 1, 3), 60000) = 5000 * 0.5 = **2500ms**
      // 于是每次主动重启都要白等 2.5 秒才 spawn。叠加 node 冷启动（36k 行单文件
      // 解析约 2~3s）+ 初始化后 listen，合起来正好是实测的 5~7 秒空窗 ——
      // MCP 那边一次 fetch 落进来就是「获取未读消息失败 fetch failed」。
      //
      // 现在两件事：
      //   ① 存活够久的实例（>=20s）→ 0 延迟立刻拉起，把空窗压到只剩冷启动；
      //   ② 存活不足 20s 的实例又被要求重启 → 说明有东西在连续发重启请求
      //      （今天实测出现过 16s 就被重启一次），补足 20s 再做，防止抖动循环。
      //      这个防抖只作用于 code=0，崩溃路径仍走指数退避。
      if (code === 0) {
        const ageMs = childStartedAt ? Date.now() - childStartedAt : Number.POSITIVE_INFINITY;
        // 2026-12-23 根修：重复实例发现「端口已被一个健康实例占用」时也是 code=0 自退，
        // 旧写法一律当成「主动重启」重拉 → 每 15s 一轮无限起进程（当天 45 次），
        // 日志被刷、CPU 白烧，还把空闲判定顶成「一直有动作」（自动重启永远等不到空闲）。
        // 现在先看控制台 3100：还通就是真身在跑，本次不拉，10s 后复核。
        void portOpen(3100, 1200).then((consoleAlive) => {
          const plan = cleanExitPlan({ consoleAlive, ageMs });
          note(
            `正常退出（存活 ${Math.round(ageMs / 1000)}s，控制台${consoleAlive ? '通' : '不通'}）→ ${
              plan.relaunch
                ? (plan.delayMs ? `防抖 ${Math.round(plan.delayMs / 1000)}s 后拉起` : '立即拉起（不等退避）')
                : `已有健康实例在跑，本次不拉，${Math.round(plan.delayMs / 1000)}s 后复核`
            }`,
          );
          scheduleAgain(plan.delayMs, true);
        }).catch(() => scheduleAgain(10_000, true));
        return;
      }

      // 被外部强杀：Windows 上典型 code=<qq-id>（uint32 的 -1）。
      // 特征是既不走 process.exit 钩子、也不留任何日志 —— 多半是有人手动重启，
      // 或宿主会话被回收。此时不该抢着起来跟对方打架，先让对方走完流程。
      if (code > 0x7fffffff) {
        note('判定为被外部强杀（非自退出），等待 20s 避免与其他拉起源冲突');
        scheduleAgain(20_000, true);
        return;
      }
      // 码 2 = 「已有实例在跑」（多半是别处也在拉），不该立刻重试去抢。
      if (code === 2) {
        note('检测到并发实例（code 2），等待 30s 让对方站稳');
        scheduleAgain(30_000, true);
        return;
      }
      // 指数退避：连续崩溃时从 5s 一路退到 60s。此前固定 5s 会在几秒内反复重启，
      // 既刷爆日志又把 DSH 会话反复打断。
      scheduleAgain(Math.min(BASE_DELAY_MS * 2 ** Math.min(failures - 1, 3), MAX_BACKOFF_MS));
    });
  };

  function scheduleAgain(delay, keepFailures = false) {
    if (stop) return;
    if (keepFailures && failures > 0) failures -= 1; // code 2 不是真故障，不计入退避
    note(`${Math.round(delay / 1000)}s 后重试`);
    setTimeout(runOnce, delay);
  }

  runOnce();
}

/**
 * 按命令行兜底查找本项目的守护进程（2026-11-19）。
 *
 * 为什么需要：`stopDaemon` 只认 `daemon.pid` 里的 pid。实测该文件可能与真实守护不一致
 * （14:56 那次 stop 只杀了 bridge、守护成了影子），影子守护的 duplicate guard 会把
 * 新拉起的 bridge 判成"活着的旧实例"并 SIGKILL，崩溃日志里连退出记录都留不下。
 *
 * 只匹配含本项目守护脚本绝对路径的 node 进程，避免误伤别的项目；排除自己（--stop/--start
 * 点火进程的命令行同样含这个路径）。
 */
function findStrayDaemonPids() {
  try {
    const needle = SELF_FILE.replace(/'/g, "''");
    const out = execFileSync(EXE('powershell.exe'), [
      '-NoProfile', '-NonInteractive', '-Command',
      `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*${needle}*' } | ForEach-Object { $_.ProcessId }`,
    ], { encoding: 'utf8', timeout: 15000, windowsHide: true });
    return out.split(/\s+/)
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0 && n !== process.pid);
  } catch {
    return [];
  }
}

function stopDaemon() {
  // 2026-11-02：Windows 上 `process.kill(pid, 'SIGTERM')` 等价于 TerminateProcess，
  // **目标进程收不到 SIGTERM 事件**，守护里的 shutdown() 永远不会执行 —— 而 shutdown()
  // 里那句 `child?.kill()` 正是唯一会停掉 bridge 的地方。
  //
  // 结果就是本函数注释写着「停止守护及其拉起的 bridge」，实际只硬杀了守护：
  //   · bridge 变孤儿继续跑，占着 bridge.lock 与 3100 端口
  //   · 新守护起来后想拉起新 bridge，旧实例还在，于是跑的还是旧代码
  //   · 表现就是「改了代码、点了重启，但新代码永远不生效」
  // 今天上午（19:57 那次）和刚才各踩了一遍，都是这个原因。
  //
  // 所以改成：两个 PID 都直接结束，再清锁文件，不指望信号处理器。
  const dpid = alivePid(DAEMON_PID, 'bridge-daemon.mjs');
  const bpid = alivePid(BRIDGE_LOCK, 'bridge.js');
  if (!dpid && !bpid) {
    console.log('没有存活的守护或 bridge 进程');
    cleanupLocks();
    return;
  }
  const targets = [['守护', dpid], ['bridge', bpid]];
  for (const [name, pid] of targets) {
    if (!pid || pid === process.pid) continue;
    try {
      process.kill(pid, 'SIGKILL');
      console.log(`已结束${name}进程 pid=${pid}`);
    } catch (error) {
      console.log(`结束${name}进程失败：${error?.message ?? error}`);
    }
  }
  // 给 OS 一点回收时间，否则紧接着点火时旧 PID 可能仍被判活，新实例会误以为「已有实例在跑」。
  const until = Date.now() + 3000;
  while (Date.now() < until && (alivePid(DAEMON_PID, 'bridge-daemon.mjs') || alivePid(BRIDGE_LOCK, 'bridge.js'))) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
  }

  // 兜底：daemon.pid 可能指向失效 pid，导致上面那轮漏掉真实守护。按命令行再扫一次。
  for (const stray of findStrayDaemonPids()) {
    try {
      process.kill(stray, 'SIGKILL');
      console.log(`已结束残留守护进程 pid=${stray}`);
    } catch (error) {
      console.log(`结束残留守护进程失败 pid=${stray}：${error?.message ?? error}`);
    }
  }
  const until2 = Date.now() + 2000;
  while (Date.now() < until2 && findStrayDaemonPids().length) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
  }

  cleanupLocks();
}

/** 删掉 PID/锁文件。只在确认进程已死后调用，否则等于给第二个实例开门。 */
function cleanupLocks() {
  for (const [label, file] of [['bridge.lock', BRIDGE_LOCK], ['bridge-daemon.pid', DAEMON_PID]]) {
    try {
      if (fs.existsSync(file)) {
        fs.unlinkSync(file);
        console.log(`已清理 ${label}`);
      }
    } catch (error) {
      console.log(`清理 ${label} 失败：${error?.message ?? error}`);
    }
  }
}

function readPidFile(file) {
  try { return Number(fs.readFileSync(file, 'utf8').trim()); } catch { return 0; }
}
function status() {
  const dState = probeState(DAEMON_PID, 'bridge-daemon.mjs');
  const bState = probeState(BRIDGE_LOCK, 'bridge.js');
  const dpid = readPidFile(DAEMON_PID);
  const bpid = readPidFile(BRIDGE_LOCK);
  console.log(dState === ALIVE ? `守护运行中 pid=${dpid}` : dState === UNKNOWN ? '守护状态存疑（探测通道间歇失败）' : '守护未运行');
  console.log(bState === ALIVE ? `bridge    pid=${bpid}` : bState === UNKNOWN ? 'bridge    状态存疑' : 'bridge    未运行');
}

const mode = process.argv[2];
if (mode === '--serve') {
  if (parked()) { console.log('bridge 已停放（bridge-parked.off），--serve 退出不拉起 bridge'); process.exit(0); }
  serve();
} else if (mode === '--stop') {
  stopDaemon();
} else if (mode === '--status') {
  status();
} else {
  // 纵深闸：无参点火（start.bat / spawn-hidden bridge）也先查 parked，避免绕过
  // --serve 分支的早退直接拉起守护。拆回旧桥删掉 bridge-parked.off 即恢复。
  if (parked()) {
    console.log('bridge 已停放（bridge-parked.off），点火跳过');
    process.exit(0);
  }
  const ign = probeState(DAEMON_PID, 'bridge-daemon.mjs');
  if (ign === ALIVE) {
    const existing = Number(fs.readFileSync(DAEMON_PID, 'utf8').trim());
    console.log(`已有守护在跑（pid=${existing}），跳过点火`);
    process.exit(0);
  }
  if (ign === UNKNOWN) {
    console.log('守护状态存疑（判活探测通道间歇失败），本轮跳过点火，避免重复双开');
    process.exit(0);
  }
  // 点火：把自己以「无窗口 + 脱离进程树」的方式拉起，然后立刻退出。
  const out = fs.openSync(DAEMON_LOG, 'a');
  const self = spawn(resolveNodeExe(), [SELF_FILE, '--serve'], {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', out, out],
    windowsHide: true,
  });
  self.unref();
  console.log(`已点火：守护进程 pid=${self.pid}（无窗口、已脱离本会话进程树）`);
  console.log(`日志：${DAEMON_LOG}`);
  process.exit(0);
}
