#!/usr/bin/env node
// dsh-port-watchdog.mjs — 监控 DSH 端口变化，自动修正 config.json 并重启桥接
// 背景：DSH Desktop 每次重启都会换监听端口，而桥接运行中不热加载 config.json，
//       导致「DSH 重启后小鲸鱼不回消息」。本看门狗把 detect-dsh-port + 重启桥接
//       这两步自动化。
// 用法: node scripts/dsh-port-watchdog.mjs [--once] [--interval 毫秒]
//   --once      检测一轮，发现不一致立即修正（用于测试）
//   默认常驻，每 30s 一轮；连续 2 轮探测到同一新端口才动作（防抖）
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG_PATH = path.join(ROOT, 'config.json');
const LOG_PATH = path.join(ROOT, 'state', 'watchdog.log');
const LOCK_PATH = path.join(ROOT, 'state', 'watchdog.lock');
// 2026-12-17：外部旧桥移植为 DSH 0.3 内部插件期间，state/bridge-parked.off 在位时
// 停止兜底拉起外部 bridge（3100 缺失不再 spawn start.bat）。新内部插件接管 OneBot 链路；
// 拆回旧桥时删掉该文件即可恢复拉起。SnowLuma/QQ 拉起不受此闸影响。
const BRIDGE_PARK_FLAG = path.join(ROOT, 'state', 'bridge-parked.off');
// 注意：看门狗重启桥接不再读取 bridge.lock 的 PID（见 applyPort 注释），
// 改为直接定位监听 3100 的进程，避免锁脱节误杀无辜 node 进程。
const EXCLUDE = new Set([3000, 3001, 3100, 5099]); // SnowLuma / 桥接控制台 / SnowLuma WebUI

const ONCE = process.argv.includes('--once');
const intervalArg = process.argv[process.argv.indexOf('--interval') + 1];
const INTERVAL_MS = Number(intervalArg) > 0 ? Number(intervalArg) : 30000;
const CONFIRM_ROUNDS = ONCE ? 1 : 2; // 常驻模式防抖：连续 2 轮相同才切换

function log(msg) {
  const line = `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] [watchdog] ${msg}`;
  try { fs.appendFileSync(LOG_PATH, line + '\n'); } catch {}
  console.log(line);
}

// 2026-12-18 纵深闸：停放标记在位时，本看门狗整体不启动（它只服务外部 bridge 的
// 3100 端口自愈/重启），不再被 bridge.js 带出后常驻；拆回旧桥删掉标记即可恢复。
if (fs.existsSync(BRIDGE_PARK_FLAG)) {
  process.exit(0);
}

// ---- 单实例锁（PID 存活检查）----
function acquireLock() {
  try {
    const old = fs.readFileSync(LOCK_PATH, 'utf8').trim();
    if (old && old !== String(process.pid)) {
      const out = execFileSync(EXE('tasklist'), ['/fi', `PID eq ${old}`],
        { encoding: 'utf8', timeout: 8000, windowsHide: true });
      if (/node\.exe/i.test(out)) {
        log(`已有看门狗在跑（pid ${old}），本实例退出`);
        // 退出码 9 = 撞锁，属正常退出：外层 start-watchdog.bat 的 :loop 见到 9 必须退出。
        // 否则每 5 秒重拉一次 node、闪一个黑窗（2026-11-03 与 config-guard 同源问题）。
        process.exit(9);
      }
    }
  } catch { /* 锁文件损坏/不存在 → 覆盖 */ }
  fs.writeFileSync(LOCK_PATH, String(process.pid));
}

// ---- 端口探测（与 detect-dsh-port.mjs 同逻辑）----
function dshPids() {
  try {
    const out = execFileSync(EXE('tasklist'), ['/fo', 'csv', '/fi', 'imagename eq DeepSeek Harness.exe'],
      { encoding: 'utf8', timeout: 8000, windowsHide: true });
    return [...out.matchAll(/"DeepSeek Harness\.exe","(\d+)"/g)].map(m => m[1]);
  } catch { return []; }
}

function listeningPorts(pids) {
  if (!pids.length) return [];
  try {
    const out = execFileSync(EXE('netstat'), ['-ano', '-p', 'TCP'],
      { encoding: 'utf8', timeout: 8000, windowsHide: true });
    const set = new Set();
    for (const m of out.matchAll(/^\s*TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/gim)) {
      const [, host, port, pid] = m;
      if (pids.includes(pid) && host === '127.0.0.1' && !EXCLUDE.has(Number(port))) set.add(Number(port));
    }
    return [...set];
  } catch { return []; }
}

function detectOnce() {
  const ports = listeningPorts(dshPids());
  if (!ports.length) return null;
  // 2026-10-27 完善（遗留项 1）：DSH Desktop 实测会**同时**监听多个端口（曾一次出现
  // 53330/53391/53415/54214/55965 五个）。旧逻辑 `return ports[0]` 有两个致命点：
  //   ① ports 来自 Set，顺序跟随 netstat 输出顺序，DSH 每新开一个端口顺序就可能变；
  //   ② 只要「第一个」不是 config 里那个，就判定为端口变化 → 于是日志里刷了 33 次
  //      「发现端口变化」却永远走不到修正（下一轮顺序又变了，防抖计数被清零）。
  // 修法两步：
  //   ① 排序，消除 netstat 输出顺序的抖动（保证同端口集合 → 同结果）；
  //   ② 若 config 当前端口**仍在**监听集合中，说明 DSH 压根没换端口（那几个多出来的
  //      端口是它的其它内部服务），直接返回它 —— 这是消除误判的关键。
  ports.sort((a, b) => a - b);
  const cur = currentConfigPort();
  if (cur && ports.includes(cur)) return cur;
  return ports[0];
}

/**
 * 2026-11-14 02:25：`/v1/models` 才是唯一稳定判据（治本）。
 *
 * 为什么换：`/api/` 的返回值随启动阶段变化 —— 同一端口在 DSH 刚起、鉴权中间件还没
 * 挂上时可能回 200 空体，加载完才回 401。01:46 与 02:04 两轮实测就是踩这个：
 * 中继口 8326 在启动窗口里被下面的 `open` 分支（200 + 非 JSON）认成 API 口，
 * 写进 config 后桥接拿到 invalid_api_key，而真正的 API 口是 57465。
 *
 * 唯一不会骗人的特征：真 API 口在 `/v1/models` 上回 200 + {"object":"list","data":[...]}。
 * 同一时刻同进程其余端口一律非 200（2026-11-14 02:21 实测 7 口）：
 *   8326      中继口        → 401 JSON "Missing or invalid API key"
 *   57466/67  内部服务      → 401 JSON "invalid api key"
 *   57468     内部服务      → 401 JSON "missing or invalid Authorization bearer"
 *   57450     其它          → 404 JSON "not found"
 *   7788      桌面 Web 口   → 404 空体
 *   57465     **API 口**    → 200 {"object":"list","data":[loomy-glm,loomy-spark]}
 * 所以「200 + data 数组」是干净、唯一、跨启动阶段稳定的判据。
 */
async function isDshApiPortStrict(port, timeoutMs = 1500) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    const res = await fetch(`http://127.0.0.1:${port}/v1/models`, { signal: ctrl.signal });
    const text = await res.text().catch(() => '');
    clearTimeout(t);
    if (res.status !== 200) return false;
    const js = JSON.parse(text);
    return js !== null && js.object === 'list' && Array.isArray(js.data);
  } catch {
    return false;
  }
}

/**
 * 选「真的会回应 API」的那个端口（2026-10-31 实锤坑）。
 *
 * DSH 桌面版重启后同一进程常挂多个 127.0.0.1 口（实测 2026-11-14 为 7 个），
 * 只有一个是 API，另一个对 `/api/` 一律 404 —— 而 portAlive() 只看「有没有 HTTP 响应」，
 * 404 也算活，于是它会被当成合法端口写进 config，桥接连上去就是永久「0 帧」。
 * 这里改成按回答区分：404 直接淘汰。
 */
async function pickApiPort(ports) {
  // ① 强判据优先：/v1/models 回 200 + data 数组 → 直接定案，不再猜文本。
  //    ports 已排序，多个命中时取最小口，保证「同端口集合 → 同结果」。
  const strict = (await Promise.all(
    ports.map(async (p) => ((await isDshApiPortStrict(p)) ? p : null)),
  )).filter((p) => p !== null);
  if (strict.length) return strict[0];

  // ② 回退：/api/ 文本判据。仅在 DSH 启动早期 /v1/models 还不可用时生效。
  const probes = [];
  for (const port of ports) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 1500);
      const res = await fetch(`http://127.0.0.1:${port}/api/`, { signal: ctrl.signal });
      clearTimeout(t);
      if (res.status === 404) continue;
      probes.push({
        port,
        status: res.status,
        ctype: String(res.headers.get('content-type') || ''),
        body: (await res.text().catch(() => '')).trim().slice(0, 32),
      });
    } catch { /* 试下一个 */ }
  }
  if (!probes.length) return null;
  // 2026-11-13 22:35 修（与 detect-dsh-port.mjs / src/dsh-client.js 同口径）：
  // 「401 + JSON」是 DSH 的其它内部服务口，不是 API 口。旧版 `status !== 404` 会挑中它，
  // 把 baseUrl 写成内部口 → 模型链探针拿到 "missing or invalid Authorization bearer"
  // → router 被误判账号级故障封 24 小时（loomy 整晚不上班）。
  const kernel = probes.find((p) => p.status === 401 && p.body === 'unauthorized');
  if (kernel) return kernel.port;
  const open = probes.find((p) => p.status === 200 && !p.body.startsWith('{'));
  if (open) return open.port;
  const rest = probes.find(
    (p) => !(p.status === 401 && (p.ctype.includes('application/json') || p.body.startsWith('{'))),
  );
  return rest ? rest.port : null;
}

function currentConfigPort() {
  // 2026-10-27：这里以前没有 try/catch。config.json 被并发编辑（人在改配置、
  // 另一个脚本在写）时 JSON.parse 会抛异常 → 未捕获 → 看门狗整个进程崩掉，
  // 日志里只留一行「看门狗启动」，之后无声消失（桥接死了也没人拉）。
  // 读失败只当「本轮读不到端口」，下一轮再试，绝不退出。
  try {
    const cfg = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));
    return Number(String(cfg?.dsh?.baseUrl || '').match(/:(\d+)\s*$/)?.[1] || 0);
  } catch { return 0; }
}

// ---- HTTP 探活：避免切到瞬时/僵尸端口 ----
async function portAlive(port) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2000);
    await fetch(`http://127.0.0.1:${port}/`, { signal: ctrl.signal });
    clearTimeout(t);
    return true; // 任何 HTTP 响应（含 404）都说明有服务
  } catch { return false; }
}

// ---- 会话忙碌检测 + 空闲平滑重启（2026-10-28 新增）----
//
// 为什么需要：DSH 每次重启都换端口，本看门狗发现后原本立刻 taskkill 桥接。
// 但群会话常年有回合在跑，硬杀会掐断进行中的回合；回合被掐断就没有 turn/end，
// 而桥接重启后的「重连恢复」逻辑会把这个僵尸回合的起始时间刷成 now，
// 于是会话被再锁一个租约期 —— 实测 group:<group-id> 在 23:54~00:08 连续判忙
// 14 分钟，期间 20+ 次唤醒全部暂存为 pendingWakeKey。
// 解法：会话正忙时不硬杀，改派 restart-when-idle 等它空闲；
// 同时保留硬超时兜底，避免 DSH 长期连着错误端口。
const IDLE_GRACE_MS = 8 * 60 * 1000; // 等待空闲的总窗口，超时后强制重启
const IDLE_MINUTES = 2;              // 判定「已空闲」所需的静默分钟数
let idlePending = null;              // { port, at }：已派发的平滑重启

async function minIdleMinutes() {
  let timer;
  try {
    const cfg = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));
    const port = cfg.consolePort || 3100;
    const token = cfg.consoleToken || '';
    const res = await Promise.race([
      fetch(`http://127.0.0.1:${port}/api/socialV2/states`, { headers: { 'x-console-token': token } }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('states timeout')), 4000); })
    ]);
    const js = await res.json();
    const convs = Array.isArray(js?.conversations) ? js.conversations : [];
    let min = Infinity;
    for (const c of convs) {
      const t = Number(c?.lastAiReplyAt || 0);
      // 从没发言过的会话不算忙
      if (t > 0) min = Math.min(min, (Date.now() - t) / 60000);
    }
    return min;
  } catch {
    return Infinity; // 读不到就当空闲，退化到原有行为，不给正常链路添风险
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function spawnIdleRestart(port) {
  try {
    const child = spawn(
      process.execPath,
      [path.join(ROOT, 'scripts', 'restart-when-idle.mjs'),
        '--idle-minutes', String(IDLE_MINUTES),
        '--timeout-minutes', String(Math.round(IDLE_GRACE_MS / 60000))],
      { detached: true, stdio: 'ignore', windowsHide: true }
    );
    child.unref();
    idlePending = { port, at: Date.now() };
    log(`会话正在对话，已派空闲重启：等 ${IDLE_MINUTES} 分钟静默后重启，窗口 ${Math.round(IDLE_GRACE_MS / 60000)} 分钟`);
    return true;
  } catch (e) {
    log(`派发空闲重启失败: ${e.message} → 退回立即重启`);
    return false;
  }
}

// ---- 2026-10-28：桥接 WS 僵死自愈 ----
//
// 现象（BRIDGE_OPS §16.5）：SnowLuma 换实例/重启后，3001 明明在监听、HTTP get_status 也通，
// 但桥接的 snowluma.connected 永久 false —— WS 客户端不会自愈，机器人全程哑掉，只能人工重启。
// 实测 13:14 断连后 26 分钟不自愈；15:20 SnowLuma 换实例后再次复发。
//
// 做法：用控制台 /api/status 探 connected。连续 4 轮（≈2 分钟）为 false 就杀掉
// 监听 3100 的 bridge 子进程，交给 bridge-daemon 重拉（约 20s 后重连）。
// 读不到状态（桥接正在启动/控制台未就绪）返回 null，**不判死**，避免误杀。
const WS_DEAD_CONFIRM_ROUNDS = 4;
const WS_DEAD_COOLDOWN_MS = 10 * 60 * 1000;
let wsDeadRounds = 0;
let lastWsRestart = 0;

async function snowlumaWsConnected() {
  try {
    const cfg = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));
    const port = cfg.consolePort || 3100;
    const token = cfg.consoleToken || '';
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4000);
    const res = await fetch(`http://127.0.0.1:${port}/api/status`, { headers: { 'x-console-token': token }, signal: ctrl.signal });
    clearTimeout(t);
    const js = await res.json();
    return js?.snowluma?.connected === true;
  } catch {
    return null; // 控制台不可用 → 本轮不判死
  }
}

async function recoverStaleWs() {
  const now = Date.now();
  if (!isPortListening(3001)) { wsDeadRounds = 0; return; }
  const ok = await snowlumaWsConnected();
  if (ok === null) return;
  if (ok) { wsDeadRounds = 0; return; }
  wsDeadRounds += 1;
  if (wsDeadRounds < WS_DEAD_CONFIRM_ROUNDS) {
    if (wsDeadRounds === 1) {
      log(`桥接 WS 已断开（snowluma.connected=false）；连续 ${WS_DEAD_CONFIRM_ROUNDS} 轮确认后自动重启桥接`);
    }
    return;
  }
  if (now - lastWsRestart < WS_DEAD_COOLDOWN_MS) {
    log(`WS 仍僵死，但 ${Math.round((now - lastWsRestart) / 60000)} 分钟前刚重启过 → 冷却中，不重复杀`);
    wsDeadRounds = 0;
    return;
  }
  const pid = pidListeningPort(3100);
  if (!pid) { wsDeadRounds = 0; return; }
  lastWsRestart = now;
  wsDeadRounds = 0;
  try {
    execFileSync(EXE('taskkill'), ['/PID', pid, '/F'], { timeout: 8000, windowsHide: true });
    log(`桥接 WS 僵死（3001 正常但 connected=false 连续 ${WS_DEAD_CONFIRM_ROUNDS} 轮）→ 已结束 bridge (pid ${pid})，守护进程将重拉并重连`);
  } catch (e) {
    log(`重启僵死桥接失败: ${e.message}`);
  }
}

// ---- 修正配置 + 重启桥接（start.bat 守护循环会自动拉回）----
async function applyPort(port) {
  // 2026-11-14 02:25：入口二次校验从 portAlive 换成 /v1/models 强校验。
  // 原 portAlive 只判断「有没有 HTTP 响应」，401/404 都算活 —— 中继口 8326 就是这样
  // 混进 config 的（写进去之后桥接拿到 invalid_api_key，dshReady 永远 false）。
  if (!(await isDshApiPortStrict(port))) {
    log(`端口 ${port} 未通过 /v1/models 校验（不是 API 口或模型目录尚未就绪），本轮跳过`);
    return false;
  }
  const cfg = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));
  const old = cfg?.dsh?.baseUrl;
  cfg.dsh.baseUrl = `http://127.0.0.1:${port}`;
  fs.writeFileSync(CFG_PATH, JSON.stringify(cfg, null, 2));
  log(`config.json 已更新: dsh.baseUrl ${old} -> ${cfg.dsh.baseUrl}`);

  // 2026-10-27 风险修复：重启桥接不再读取 bridge.lock 的 PID。
  // 旧逻辑读 lock 里的 PID 且只校验 node.exe 就 taskkill，一旦 lock 脱节（PID 已不是桥接、
  // 或被并发运维顶替）会误杀无辜的 node 进程。改为直接定位当前监听 3100 的桥接进程；
  // 若 3100 空闲（桥接已死/未拉起）则不杀，交由 ensureChain 兜底拉起。
  const pid = pidListeningPort(3100);
  if (!pid) {
    log('3100 未监听（桥接已死或未拉起），不按 lock 杀进程，交由链路兜底拉起新实例');
    return true;
  }
  // 2026-10-31：桥接自己带「端口自愈」后**不再硬杀**。
  // 事故回顾：22:28~22:37 DSH 换了 5 次端口，本看门狗每次都 taskkill 桥接再重拉，
  // 每次重拉都清空 turn 起始时间 / pendingWake / 长轮询租约，结果是
  // 会话反复「失忆 + 判忙 + 私聊 fetch failed」，用户侧看到的就是前言不搭后语。
  // 现在桥接在每次重连前自己探测端口并就地切换（含重铸绑 authority 的 Cookie），
  // 只丢一次重连、不丢上下文，所以这里做的是「改配置 + 通知」，不是杀进程。
  if (bridgeSupportsPortAutoSync(pid)) {
    log(`桥接 (pid ${pid}) 支持端口自愈：已更新 config.json，不重启进程（保住会话上下文）`);
    return true;
  }
  // 2026-10-28：会话正忙时不直接硬杀。
  // 群会话常年有回合在跑，硬杀会掐断回合、制造没有 turn/end 的僵尸回合，
  // 桥接重启后又给它续租约，会话随即进入长期判忙（所有新消息只能排队）。
  // 先读一次各会话最近发言时间，忙则交给 restart-when-idle 等空闲再来。
  const idle = await minIdleMinutes();
  if (Number.isFinite(idle) && idle < IDLE_MINUTES) {
    const waited = idlePending && idlePending.port === port ? Date.now() - idlePending.at : 0;
    if (waited > 0 && waited < IDLE_GRACE_MS) {
      log(`仍在等待空闲重启（已等 ${Math.round(waited / 1000)}s，当前最短空闲 ${idle.toFixed(1)} 分钟 < ${IDLE_MINUTES}）`);
      return true;
    }
    if (waited >= IDLE_GRACE_MS) {
      log(`等待空闲已超 ${Math.round(IDLE_GRACE_MS / 60000)} 分钟仍未静默 → 强制重启，避免 DSH 长期连错端口`);
    } else if (spawnIdleRestart(port)) {
      return true;
    }
  }
  try {
    execFileSync(EXE('taskkill'), ['/PID', pid, '/F'], { timeout: 8000, windowsHide: true });
    log(`桥接进程 (pid ${pid}) 已结束，守护循环将自动拉起新实例加载新端口`);
    if (idlePending && idlePending.port === port) idlePending = null;
  } catch (e) {
    log(`重启桥接时出错: ${e.message}`);
  }
  return true;
}

// ---- 全链路健康：QQ → SnowLuma(3001) → 桥接(3100) ----
const SNOWLUMA_DIR = '/srv/\SnowLuma\\snowluma';
const QQ_EXE = 'C:\\Program Files\\Tencent\\qqnt\\QQ.exe';
const CHAIN_COOLDOWN_MS = 60000; // 拉起动作冷却，避免启动未完成时重复拉

// ── 2026-10-28 19:01：关闭 QQ / SnowLuma 的自动拉起 ────────────────────────
// 事故现象：一个 Terminal 黑窗每隔几十秒弹一次，一直不停。
// 查明的闭环：3001 没监听 → 本看门狗 spawnHiddenJob('snowluma') 拉起 SnowLuma
//   → SnowLuma 注入小吉号 QQ → 该 QQ 实例在 15~90 秒内被踢下线
//   → 3001 随之消失 → 下一轮再拉 → 再弹窗。熔断只歇 5 分钟，之后又一轮。
// 而「被踢」的真实原因是账号侧风控（今天小吉号登录 6 次，存活时长 316s→15s→
//   24s→71s→89s→30s 逐次缩短，典型的频次风控曲线），不是注入崩溃。
// 结论：自动拉起既治不了病、还会 (a) 每轮弹一个窗 (b) 每拉一次都把风控推得更紧。
// 故两项自动拉起默认关闭，改为人工启动（冷确定后再起）。DSH 端口探测与
// 桥接兜底拉起不受影响，桥接挂了仍会自动恢复。
const AUTO_SPAWN_QQ = false;
// 2026-12-06：用户拍板恢复 SnowLuma 兜底拉起（2026-10-28 因风控/孤儿潮关过）。
// 三条件防旧问题：① 3001 未监听且确认无 SnowLuma 进程；② 最小间隔 10 分钟 + 单日上限 5 次；
// ③ 每次拉起/每次拦截都写 watchdog.log。
const AUTO_SPAWN_SNOWLUMA = true;

let lastQQSpawn = 0, lastBridgeSpawn = 0, bridgeMiss = 0;
// snowStuck —— SnowLuma 进程还活着、但 3001 迟迟没绑上的连续轮数（防孤儿潮）。
let snowStuck = 0;
// 2026-12-15（T-007）：容忍轮次 1 → 3。SnowLuma 冷启动要先起 WebUI 再绑 3000/3001，
// 实测绑定耗时常常跨过一轮 30s 巡检；原来第 1 轮就写「请重启 QQ 或清理旧实例」，
// 每次正常开机都留一条吓人的假告警（真故障反而被淹掉）。连续 3 轮（≈90s）仍没绑上
// 才值得喊人，且每 10 轮再提醒一次。
const SNOW_STUCK_TOLERANCE = 3;

const SNOW_MIN_INTERVAL_MS = 10 * 60 * 1000; // 两次拉起的最小间隔
const SNOW_DAILY_MAX = 5;                    // 单日最多拉起次数
const SNOW_STATE_PATH = path.join(ROOT, 'state', 'snowluma-autospawn.json');

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function loadSnowDaily() {
  try {
    const js = JSON.parse(fs.readFileSync(SNOW_STATE_PATH, 'utf8'));
    if (js && js.date === todayStr()) {
      return { date: js.date, count: Number(js.count) || 0, lastSpawn: Number(js.lastSpawn) || 0 };
    }
    return { date: todayStr(), count: 0, lastSpawn: Number(js?.lastSpawn) || 0 };
  } catch {
    return { date: todayStr(), count: 0, lastSpawn: 0 };
  }
}
// 落盘是为了看门狗被重启（含开机）后，间隔与单日上限仍然累计。
let snowDaily = loadSnowDaily();
function saveSnowDaily() {
  try { fs.writeFileSync(SNOW_STATE_PATH, JSON.stringify(snowDaily)); } catch {}
}

function isPortListening(port) {
  try {
    const out = execFileSync(EXE('netstat'), ['-ano', '-p', 'TCP'],
      { encoding: 'utf8', timeout: 8000, windowsHide: true });
    return new RegExp(`^\\s*TCP\\s+127\\.0\\.0\\.1:${port}\\s+\\S+\\s+LISTENING`, 'im').test(out);
  } catch { return false; }
}

// 2026-10-28 新增：SnowLuma 进程存活判定（刻意不用 wmic —— 本机 Win11 已移除）。
// 一个活着的 SnowLuma 至少会占住 WebUI(5099 起递增) 或 OneBot(3000/3001) 之一。
// 调用处已确定 3001 未监听，所以这里实际看的是 3000 与 5099..5200。
//
// 为什么必须有它：SnowLuma 遇到「旧实例还占着 3000/3001」时会 EADDRINUSE，日志停在
// `network startup degraded: failures=2` —— 进程活着，只是没绑上 3001。
// 旧逻辑只看 3001，就判定「未监听 → 再拉一个」，于是每 60 秒堆一个实例，
// 实测峰值 19 个 node 孤儿。必须先用「进程是否还活着」把这条路彻底堵死。
function snowlumaAlive() {
  // 只跑一次 netstat，避免 5099..5200 逐个探测（每个都起一次 netstat 会慢到 2~5 秒）。
  try {
    const out = execFileSync(EXE('netstat'), ['-ano', '-p', 'TCP'],
      { encoding: 'utf8', timeout: 8000, windowsHide: true });
    for (const raw of out.split('\n')) {
      const m = raw.trim().match(/^TCP\s+127\.0\.0\.1:(\d+)\s+\S+\s+LISTENING/i);
      if (!m) continue;
      const port = Number(m[1]);
      if (port === 3000 || (port >= 5099 && port <= 5200)) return true;
    }
    return false;
  } catch { return false; }
}

// 2026-12-06：真实进程判定，与上面的端口判定配合。
// 只认 SnowLuma 自己的 index.mjs —— 不能宽匹配 "snowluma"：桥接的
// src/mcp-snowluma-safe.js 命令行里也含这个词，宽匹配会误判成「进程还在」而永不拉起。
function snowlumaProcessAlive() {
  try {
    const out = execFileSync(EXE('powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -match 'SnowLuma.*index\\.mjs' } | Select-Object -First 1 -ExpandProperty ProcessId",
    ], { encoding: 'utf8', timeout: 12000, windowsHide: true });
    return /^\d+/.test(out.trim());
  } catch { return false; }
}

// 2026-10-27 风险修复：直接定位监听指定端口的进程 PID（不再依赖 bridge.lock）。
function pidListeningPort(port) {
  try {
    const out = execFileSync(EXE('netstat'), ['-ano', '-p', 'TCP'],
      { encoding: 'utf8', timeout: 8000, windowsHide: true });
    const target = '127.0.0.1:' + port + ' ';
    for (const raw of out.split('\n')) {
      const line = raw.trim();
      if (!line.toUpperCase().includes(target.toUpperCase())) continue;
      if (!line.toUpperCase().includes('LISTENING')) continue;
      const parts = line.split(/\s+/);
      const pid = parts[parts.length - 1];
      if (/^\d+$/.test(pid)) return pid;
    }
    return null;
  } catch { return null; }
}

/**
 * 当前在跑的桥接是否自带「DSH 端口自愈」（2026-10-31）。
 *
 * 判据：桥接启动时会在 state/bridge-capabilities.json 里自述能力 + 自己的 pid。
 * 只有 **pid 对得上**才算数 —— 文件是上一代进程留下的陈旧自述时不能当真，
 * 否则新起的旧版本桥接会被误判成「能自愈」，端口漂移后就再没人管它了。
 *
 * 没有文件 / pid 不符 / 解析失败 → 一律返回 false，退回原来的「改配置 + 重启」策略。
 */
function bridgeSupportsPortAutoSync(pid) {
  try {
    const file = path.join(ROOT, 'state', 'bridge-capabilities.json');
    const info = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (info?.dshPortAutoSync !== true) return false;
    return String(info.pid) === String(pid);
  } catch {
    return false;
  }
}

function imageAlive(image) {
  try {
    const out = execFileSync(EXE('tasklist'), ['/fi', `imagename eq ${image}`],
      { encoding: 'utf8', timeout: 8000, windowsHide: true });
    return out.toLowerCase().includes(image.toLowerCase());
  } catch { return false; }
}

// 生产 node 的绝对路径——别用裸 'node'（2026-12-10 事故）：
// PATH 上的 node 可能是豆包客户端 sandbox_runtime 里那份临时运行时，它拉起的
// 子进程会被系统/沙箱拒掉（Windows exit code 5 = ACCESS_DENIED），本机实测
// 守护自己拉 bridge 秒退、手动用 /srv/tools\node 起就正常。找不到再退回裸 'node'。
const NODE_EXE = ['/srv/\tools\\node\\node.exe',
  process.env.LOCALAPPDATA && `${process.env.LOCALAPPDATA}\\Programs\\nodejs\\node.exe`]
  .find((p) => p && fs.existsSync(p)) ?? 'node';


// 2026-12-15：禁止裸命令名走 PATH 找。本机（豆包沙箱 PowerShell 派生的进程）PATH 里
// 没有 System32，execFileSync(EXE('netstat')) 直接 ENOENT → 判活函数全部 catch 成 false →
// 看门狗误判「3001/3100 全死、QQ 没开」，实测 20:39 一个健康实例上线就在喊
// 「SnowLuma 进程不存在」。一律用 SystemRoot 拼绝对路径，找不到才退回裸名。
const SYS32 = `${process.env.SystemRoot || 'C:\\Windows'}\\System32\\`;
// 2026-12-15 第二刀：powershell.exe 不在 System32 根下，而在
// System32\WindowsPowerShell\v1.0\ —— 只拼 SYS32 会 existsSync=false，
// snowlumaProcessAlive 于是永远返回 false（实测进程 21912 明明在跑却报「不存在」）。
const EXE_DIRS = [SYS32, `${SYS32}WindowsPowerShell\\v1.0\\`];
function EXE(name) {
  const file = /\.exe$/i.test(name) ? name : `${name}.exe`;
  for (const dir of EXE_DIRS) {
    try { if (fs.existsSync(dir + file)) return dir + file; } catch {}
  }
  return name;
}

// 子进程环境：把 System32 补回 PATH 最前面再 spawn。
// 理由同上（2026-12-15）：沙箱派生的进程 PATH 缺 System32，spawn 出去的子孙全带着这个
// 残缺 PATH —— 那些脚本里还有 46 处裸 netstat/tasklist（T-015），会重演「全部 ENOENT →
// 判活恒 false」。在这里一次性补齐，等于给整棵进程树兜底。
const CHILD_ENV = { ...process.env, PATH: `${SYS32};${process.env.PATH || ''}` };

function spawnHiddenJob(job) {
  const c = spawn(NODE_EXE, [path.join(ROOT, 'scripts', 'spawn-hidden.mjs'), job],
    { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true, env: CHILD_ENV });
  c.unref();
}

async function ensureChain() {
  const now = Date.now();
  // 1) QQ：SnowLuma 依赖 QQ 进程在线
  if (AUTO_SPAWN_QQ && !imageAlive('QQ.exe') && now - lastQQSpawn > CHAIN_COOLDOWN_MS) {
    lastQQSpawn = now;
    log('QQ 未运行，自动拉起 QQ.exe（若弹出账号选择框需人工点一次登录）');
    try {
      // 2026-10-27 完善（遗留项 2）：17:46 实测出现 `拉起 QQ 失败: spawn EINVAL`。
      // 根因是 Node 在 Windows 上直接 CreateProcess 拉起带空格路径、且清单里声明了
      // 执行级别的 .exe 时会被系统拒绝，Node 把它统一报成 EINVAL。
      // 加 shell:true 走 cmd 启动（等价 ShellExecute），可正常拉起；windowsHide 防闪窗。
      spawn(QQ_EXE, [], { detached: true, stdio: 'ignore', windowsHide: true, shell: true, env: CHILD_ENV }).unref();
    } catch (e) { log(`拉起 QQ 失败: ${e.message}`); }
  }
  // 2) SnowLuma：整条链里唯一没有守护者的常驻进程
  // 2026-12-15：告警必须自带证据。原来只说「3001 未监听 / 进程不存在」，而真相可能是
  // 探活本身坏了（PATH 缺 System32、powershell 路径拼错都演过），光看这句话查不出方向。
  const diagSnow = () => `[诊断 3001=${isPortListening(3001)} webui/onebot=${snowlumaAlive()} index进程=${snowlumaProcessAlive()} netstat=${EXE('netstat')}]`;
  if (isPortListening(3001)) {
    snowStuck = 0;
  } else if (AUTO_SPAWN_SNOWLUMA) {
    // 条件①：进程还活着（占着 3000/5099+ 或 index.mjs 在跑）就绝不再拉，否则会堆孤儿实例。
    if (snowlumaAlive() || snowlumaProcessAlive()) {
      // 进程还在，但 3001 没绑上 —— 2026-10-28 实测典型原因：旧实例占着 3000/3001，
      // 新实例 EADDRINUSE 后停在 degraded（日志：network startup degraded failures=2）。
      // 此时再拉只会叠加孤儿，必须停手等人工（重启 QQ / 清掉旧实例）。
      snowStuck += 1;
      if (snowStuck === SNOW_STUCK_TOLERANCE || snowStuck % 10 === 0) {
        log(`SnowLuma 进程仍在但 3001 未监听（连续 ${snowStuck} 轮）：疑似旧实例占用端口或 QQ 注入管道陈旧，已停止重复拉起；请重启 QQ 或清理旧 SnowLuma 实例 ` + diagSnow());
      }
    } else {
      const today = todayStr();
      if (snowDaily.date !== today) snowDaily = { date: today, count: 0, lastSpawn: snowDaily.lastSpawn };
      const sinceLast = snowDaily.lastSpawn ? now - snowDaily.lastSpawn : Infinity;
      if (sinceLast < SNOW_MIN_INTERVAL_MS) {
        // 条件②：最小间隔，防「起来就死 → 立刻再拉」的风控/孤儿潮。
        log(`3001 未监听且 SnowLuma 进程不存在，但距上次拉起仅 ${Math.round(sinceLast / 60000)} 分钟（<${SNOW_MIN_INTERVAL_MS / 60000} 分钟）→ 间隔未到，本轮不拉 ` + diagSnow());
      } else if (snowDaily.count >= SNOW_DAILY_MAX) {
        log(`3001 未监听且 SnowLuma 进程不存在，但今日已拉起 ${snowDaily.count} 次（上限 ${SNOW_DAILY_MAX}）→ 停手，明日再试 ` + diagSnow());
      } else {
        snowStuck = 0;
        snowDaily.count += 1;
        snowDaily.lastSpawn = now;
        saveSnowDaily();
        // 条件③：拉起留痕。
        log(`OneBot 3001 未监听且 SnowLuma 进程不存在 → 自动拉起 SnowLuma（今日第 ${snowDaily.count}/${SNOW_DAILY_MAX} 次）`);
        // 2026-10-27 完善：三步各自隔离，任何一步失败只记录，不影响后续兜底。
        try { spawnHiddenJob('snowluma'); } catch (e) { log(`拉起 SnowLuma 失败: ${e.message}`); }
      }
    }
  }
  // 3) 桥接兜底：正常由 start.bat 守护循环负责；连续 3 轮缺失说明守护本身也死了。
  //    bridge.js 自带锁保护（二次启动 exit 2），原守护存活时新守护会立即退出，不会双实例。
  if (!isPortListening(3100)) {
    const parked = fs.existsSync(BRIDGE_PARK_FLAG);
    if (parked) {
      bridgeMiss = 0;
    } else {
      bridgeMiss += 1;
      if (bridgeMiss >= 3 && now - lastBridgeSpawn > CHAIN_COOLDOWN_MS) {
        lastBridgeSpawn = now;
        bridgeMiss = 0;
        log('3100 连续 3 轮未监听，兜底拉起桥接守护');
        try { spawnHiddenJob('bridge'); } catch (e) { log(`兜底拉起桥接失败: ${e.message}`); }
      }
    }
  } else {
    bridgeMiss = 0;
  }
}

// ---- 主循环 ----
acquireLock();
log(`看门狗启动 (pid ${process.pid}, 间隔 ${INTERVAL_MS}ms, 防抖 ${CONFIRM_ROUNDS} 轮)`);

let pending = null; // { port, hits }

async function tick() {
  try { await ensureChain(); } catch (e) { log(`链路检查出错: ${e.message}`); }
  try { await recoverStaleWs(); } catch (e) { log(`WS 自愈检查出错: ${e.message}`); }
  const port = detectOnce();
  if (!port) { pending = null; return; } // DSH 没跑（可能重启中），不动
  const cur = currentConfigPort();
  if (port === cur) { pending = null; return; }
  // 端口变了，但 config 那个未必是唯一候选：先确认新端口真的是 API，
  // 别把 404 的静态服务写进 config（那会让桥接永久 0 帧）。
  const verified = await pickApiPort(listeningPorts(dshPids()).sort((a, b) => a - b));
  if (!verified) {
    // 一个都探不到（DSH 还在启动），本轮不动，下一轮再说。
    pending = null;
    return;
  }
  if (verified !== port) {
    log(`端口 ${port} 不是 API（/api/ 回 404），改用 ${verified}`);
  }
  // 后面一律用 verified（探活通过的 API 端口），不要再用 detectOnce 猜出来的那个。
  if (verified === cur) { pending = null; return; }

  if (!pending || pending.port !== verified) {
    pending = { port: verified, hits: 1 };
  } else {
    pending.hits += 1;
  }
  if (pending.hits < CONFIRM_ROUNDS) {
    log(`发现 DSH 端口变化: config=${cur} -> 实际=${verified}（确认 ${pending.hits}/${CONFIRM_ROUNDS}）`);
    return;
  }
  log(`端口变化已确认（config=${cur} -> 实际=${verified}），开始修正`);
  const ok = await applyPort(verified);
  pending = null;
  if (ok) log('修正完成，进入下一轮监控');
}

// ---- 心跳（2026-11-24 新增）----
// health-watch.mjs 用「日志 mtime」判活：staleMin=30 → 30 分钟不更新 WARN、60 分钟 CRIT 弹窗。
// 但本脚本平时**只在有事件时**写日志（端口变化 / WS 僵死 / 撞锁），一切正常的静默期一行都不写，
// 于是被当成「疑似卡死」—— 2026-11-24 实测 18:04、19:27 两次假 CRIT，当时 pid 5144 的 CPU
// 仍在正常增长（17 分钟 +1.31s ≈ 每轮 0.04s），链路全绿，纯误报。
// 对策与 dsh-guard.mjs 的 manualMode 心跳同源：每 10 分钟留一行，让 mtime 保持新鲜；
// 若真的卡死，轮次不再增长、心跳随之消失 → 30 分钟后照常报警，检测能力不丢。
const HEARTBEAT_MS = 10 * 60 * 1000;
let round = 0;
let lastBeat = 0; // 0 = 启动后第一轮立刻打一拍（自证「循环已进入」），之后每 10 分钟

while (true) {
  round += 1;
  // 2026-12-15：锁只在启动时抢一次，实测挡不住并发（今天同仓并存过 40912/19056/21272/41016…，
  // 每个都在轮次里 taskkill 端口、拉起 SnowLuma）。改成每轮复核锁归属：锁已不是自己就主动退，
  // 让真正持锁的那个独占 —— 双看门狗互相抢端口比没有看门狗更糟。
  try {
    const owner = fs.readFileSync(LOCK_PATH, 'utf8').trim();
    if (owner && owner !== String(process.pid)) {
      // 2026-12-17：原来只比 pid 字符串就 exit(0)。死 pid 留在锁里时，
      // 新实例每轮都会「主动让位」→ 端口自愈链自己停摆，谁都不再修端口
      // （12-16 夜 config 一直停在死端口 56734 就是这么来的）。
      // 先验活：活着的才让位，死的直接接管（与 acquireLock 同一判据）。
      let alive = false;
      try {
        const out = execFileSync(EXE('tasklist'), ['/fi', `PID eq ${owner}`, '/fo', 'csv'],
          { encoding: 'utf8', timeout: 8000, windowsHide: true });
        alive = /node\.exe/i.test(out);
      } catch { alive = false; }
      if (alive) {
        log(`锁已被 pid ${owner} 接管，本实例（${process.pid}）退出，避免双看门狗抢端口`);
        process.exit(0);
      }
      log(`锁里 pid ${owner} 已死 → 接管残留锁（本实例 ${process.pid}）`);
      try { fs.writeFileSync(LOCK_PATH, String(process.pid)); } catch { /* 写不进下轮再试 */ }
    }
  } catch { /* 锁文件暂不可读 → 本轮跳过，下轮再核 */ }
  try { await tick(); } catch (e) { log(`轮询出错: ${e.message}`); }
  if (!ONCE && Date.now() - lastBeat >= HEARTBEAT_MS) {
    lastBeat = Date.now();
    const cfgPort = currentConfigPort() || '—';
    log(`心跳 #${round} pid=${process.pid} config端口=${cfgPort}（10 分钟一行，供 health-watch 判活；此行进=循环在转）`);
  }
  if (ONCE) break;
  await new Promise(r => setTimeout(r, INTERVAL_MS));
}
