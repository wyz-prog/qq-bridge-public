#!/usr/bin/env node
/**
 * 重启桥接前的守卫（2026-11-15）—— 默认走「优雅重启」，不再自己杀进程 + 拉进程。
 *
 * 两个起因：
 *   ① 为验证 qoder 组合连续「杀进程 + 拉起」四轮，把正在回复的那一轮掐断两次，
 *      DSH 侧发送工具打到已关闭的连接，QQ 里只留下两行红字 `Error: 发送失败: fetch failed`。
 *   ② 之后发现本脚本跟 bridge-daemon 抢着拉进程：脚本杀掉 bridge → 守护 5 秒后自己拉起一份，
 *      脚本同时 spawn 一份，两边撞端口/撞锁，输的一方被 SIGKILL 掉，在 crash log 里表现为
 *      「有 [boot] 却没有退出记录」。而且 `process.kill(pid)` 在 Windows 上等价于 TerminateProcess，
 *      bridge 自己的 SIGTERM 收尾（saveState / releaseLock）根本不会执行 → 状态可能丢、锁文件变脏。
 *
 * 现在的行为：
 *   1. 读 /api/status 的 busyTurns（桥接里按 3 分钟租约过滤过）；有回合在跑就等，最多 --wait-seconds；
 *   2. 空闲（或 --force）→ POST /api/restart：bridge 自己 saveState + releaseLock + exit(0)，
 *      由守护在 5 秒后拉起。脚本只负责**等新实例就绪**（比对 state/bridge.lock 的 pid 变了）；
 *   3. 守护没在跑 → 同样是请 bridge 自杀，再自己 spawn 一份（带退出探针）；
 *   4. 桥接彻底卡死（/api/status 无响应）→ 才走硬重启：结束占用 3100 的进程。守护在跑就让守护拉起，
 *      守护不在才自己 spawn。这条是唯一会丢未落盘状态的路，日志里会明确喊出来。
 *
 * 用法：
 *   node scripts/restart-bridge-safe.mjs                  # 温和重启（默认最多等 2 分钟）
 *   node scripts/restart-bridge-safe.mjs --dry-run        # 只报告忙不忙、谁在守护，不重启
 *   node scripts/restart-bridge-safe.mjs --wait-seconds 0 --force   # 立刻重启（紧急）
 */
import { execFileSync, spawn } from 'node:child_process'
import { EXE } from './lib-exe.mjs';
import { readFileSync, existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { listDshProcs, pickRoots } from './dsh-instance-guard.mjs'

const BRIDGE_DIR = 'D:/qq-bridge'
// 2026-12-18 纵深闸：旧桥移植内部插件期间，state/bridge-parked.off 在位时本脚本
// 不得重启/拉起外部 bridge（DSH 重启连带触发的路径同样会经过这里）。拆回旧桥
// 删掉该标记即恢复。
const PARK_FLAG = `${BRIDGE_DIR}/state/bridge-parked.off`
if (existsSync(PARK_FLAG)) {
  console.log('bridge 已停放（bridge-parked.off），restart-bridge-safe 跳过')
  process.exit(0)
}
// 退出探针（scripts/exit-tracer.mjs）：记录启动者 ppid、终止信号、退出栈，落到 state/bridge-crash.log。
// 用 file:// URL 传，免得 `--import D:/...` 被当成 "d:" 之类的协议名。
const TRACER_ARG = ['--import', pathToFileURL(`${BRIDGE_DIR}/scripts/exit-tracer.mjs`).href]
const BASE_URL = 'http://127.0.0.1:3100'
const STATUS_URL = `${BASE_URL}/api/status`
const PORT = 3100
const LOCK_FILE = `${BRIDGE_DIR}/state/bridge.lock`
const DAEMON_PID_FILE = `${BRIDGE_DIR}/state/bridge-daemon.pid`

// /api/status 走控制台鉴权（x-console-token 或 ?token=），无令牌一律 401。
// 优先读 config.consoleToken，缺失再读桥接自动生成并落盘的 state/console-token。
function consoleToken() {
  try {
    const cfg = JSON.parse(readFileSync(`${BRIDGE_DIR}/config.json`, 'utf8'))
    const t = String(cfg.consoleToken ?? '').trim()
    if (t) return t
  } catch {}
  try {
    return readFileSync(`${BRIDGE_DIR}/state/console-token`, 'utf8').trim()
  } catch {
    return ''
  }
}
const TOKEN = consoleToken()

const argv = process.argv.slice(2)
const argOf = (name, dflt) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt
}
const dryRun = argv.includes('--dry-run')
const force = argv.includes('--force')
const waitSeconds = Number(argOf('wait-seconds', '120'))

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM' // 存在但无权限探测
  }
}

function daemonPid() {
  try {
    const pid = Number(readFileSync(DAEMON_PID_FILE, 'utf8').trim())
    return pidAlive(pid) ? pid : 0
  } catch {
    return 0
  }
}

/** 桥接自己的 pid：由它写入 state/bridge.lock（acquireLock）。用来判断「换没换上新人」。 */
function bridgeLockPid() {
  try {
    const pid = Number(readFileSync(LOCK_FILE, 'utf8').trim())
    return Number.isInteger(pid) && pid > 0 ? pid : 0
  } catch {
    return 0
  }
}

let tokenRejected = false

async function readStatus(timeoutMs = 4000) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(STATUS_URL, {
      signal: ctrl.signal,
      headers: TOKEN ? { 'x-console-token': TOKEN } : {},
    })
    if (res.status === 401) {
      tokenRejected = true
      console.warn('[guard] /api/status 返回 401：没读到控制台令牌（config.consoleToken / state/console-token）。')
      return null
    }
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** 请 bridge 自己优雅退出（先 saveState / releaseLock 再 exit(0)）。 */
async function requestGracefulRestart() {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 6000)
  try {
    const res = await fetch(`${BASE_URL}/api/restart`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(TOKEN ? { 'x-console-token': TOKEN } : {}),
        // 2026-11-24：所有能重启桥接的调用方都必须自报家门，否则 restart-audit
        // 里只剩 source=unknown，事后无法归因（当天就出现了 3 次这样的记录）。
        'x-restart-source': 'restart-bridge-safe',
        'x-restart-reason': encodeURIComponent('restart-bridge-safe 优雅重启'),
      },
      body: '{}',
      signal: ctrl.signal,
    })
    const body = await res.json().catch(() => ({}))
    if (res.ok && body?.ok) return { ok: true }
    return { ok: false, why: `HTTP ${res.status}${body?.error ? ` ${body.error}` : ''}` }
  } catch (error) {
    return { ok: false, why: error?.message ?? String(error) }
  } finally {
    clearTimeout(timer)
  }
}

function busyOf(status) {
  if (!status || !Array.isArray(status.busyTurns)) return null
  return status.busyTurns
}

function pidsOnPort(port) {
  try {
    const out = execFileSync(EXE('netstat'), ['-ano'], { encoding: 'utf8', windowsHide: true })
    const pids = new Set()
    for (const line of out.split(/\r?\n/)) {
      if (!line.includes(`:${port} `)) continue
      if (!/LISTENING/i.test(line)) continue
      const parts = line.trim().split(/\s+/)
      const pid = Number(parts[parts.length - 1])
      if (Number.isInteger(pid) && pid > 0) pids.add(pid)
    }
    return [...pids]
  } catch {
    return []
  }
}

/**
 * 等桥接回来。graceful=false 时只要求 status 通；graceful=true 还要求锁文件里的 pid 换人，
 * 否则可能读到的是「还没死的旧实例」，会把重启当成功。
 */
async function waitForBridge({ timeoutMs, oldPid = 0, label }) {
  const deadline = Date.now() + timeoutMs
  let lastNote = 0
  while (Date.now() < deadline) {
    await sleep(2000)
    const status = await readStatus()
    // 优先用 /api/status 自己报的 pid（2026-11-15 起有），读不到才退回锁文件
    const nowPid = Number(status?.pid) || bridgeLockPid()
    const swapped = !oldPid || (nowPid && nowPid !== oldPid)
    if (status && swapped) {
      console.log(`[guard] ${label}：mode=${status.mode ?? '?'} dshReady=${status.dshReady} pid=${nowPid || '?'} busyTurns=${(status.busyTurns || []).length}`)
      return status
    }
    if (Date.now() - lastNote > 20_000) {
      lastNote = Date.now()
      const left = Math.round((deadline - Date.now()) / 1000)
      console.log(`[guard] ${label}：还在等（status=${status ? '通' : '不通'} 锁内 pid=${nowPid || '无'}）剩余 ${left}s`)
    }
  }
  return null
}

/** 等某个 pid 真的消失（Windows 上 process.kill 是 TerminateProcess，回收有延迟）。 */
async function waitForExit(pid, timeoutMs) {
  if (!pidAlive(pid)) return true
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await sleep(300)
    if (!pidAlive(pid)) return true
  }
  console.warn(`[guard] 等 pid ${pid} 退出超时（${Math.round(timeoutMs / 1000)}s）——继续拉起，锁冲突会让它自己退出。`)
  return false
}

function spawnBridge() {
  const child = spawn(process.execPath, [...TRACER_ARG, 'src/bridge.js'], {
    cwd: BRIDGE_DIR,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  child.unref()
  console.log(`[guard] 已拉起新桥接（pid ${child.pid}），等待 /api/status 恢复…`)
  return child.pid
}

/** 最后手段：结束占用端口/持锁的进程。会丢未落盘状态，所以只在 /api/status 不通时走。 */
async function hardRestart(reason) {
  const victims = new Set(pidsOnPort(PORT))
  const lockPid = bridgeLockPid()
  if (lockPid && pidAlive(lockPid)) victims.add(lockPid)
  console.warn(`[guard] 硬重启（${reason}）：/api/restart 用不了，只能结束进程 ${[...victims].join(', ') || '（无）'}。`)
  console.warn('[guard] 注意：这条路 bridge 的 SIGTERM 收尾不会执行，未落盘的会话状态可能丢。')
  for (const pid of victims) {
    try { process.kill(pid) } catch (error) { console.warn(`[guard] 结束 ${pid} 失败：${error.message}`) }
  }
  // Windows 上端口释放有延迟，抢跑会让新进程撞 EADDRINUSE 直接退出
  for (let i = 0; i < 30; i += 1) {
    await sleep(500)
    if (!pidsOnPort(PORT).length && !pidAlive(bridgeLockPid())) break
  }

  const supervisor = daemonPid()
  if (supervisor) {
    console.log(`[guard] 守护（pid ${supervisor}）在跑，交给它 5 秒后拉起，不跟它抢。`)
    const ok = await waitForBridge({ timeoutMs: 90_000, label: '等守护拉起' })
    if (ok) return 0
    console.error('[guard] 守护没把桥接拉起来，看 state/bridge-daemon.log。')
    return 4
  }
  spawnBridge()
  const ok = await waitForBridge({ timeoutMs: 60_000, label: '等新实例就绪' })
  return ok ? 0 : 4
}

async function main() {
  let status = await readStatus()
  const supervisor = daemonPid()
  const supervisorText = supervisor ? `守护 pid=${supervisor}` : '无守护（独立运行）'

  if (!status) {
    console.warn(`[guard] 连不上 ${STATUS_URL}（桥接没在跑，或已经卡死）。`)
    // 2026-12-23 现场教训：16:03 后桥接连起三个实例（37792/30380/27056）全卡在 loadConfig 之后——
    // 进程活着、~41MB、没有任何监听口、bridge.log 不前进；同一时间 DSH 的 host 也崩了
    // （restart-dsh-when-idle 的自检直接报「没有任何监听端口」）。DSH 于 16:40 拉起后，
    // 桥接 16:41 就自行起好了。**只是时间线相关，没做对照实验**，但足够说明：
    // 桥接起不来时先看 DSH 活没活着，别一头扎进桥接自己的代码。
    const snap = listDshProcs()
    if (!snap.ok) {
      console.warn(`[guard] 顺带查 DSH：读不到进程列表（${snap.error}）`)
    } else if (!snap.procs.length) {
      console.warn('[guard] **DSH 完全没在跑**：先 `node scripts/restart-dsh-when-idle.mjs --force` 把 DSH 拉起来再回来，DSH host 崩着的时候桥接多半也起不来。')
    } else {
      const roots = pickRoots(snap.procs)
      console.warn(`[guard] DSH 进程 ${snap.procs.length} 个（主实例 ${roots.length} 个）：进程在 ≠ host 没崩。用 \`node scripts/restart-dsh-when-idle.mjs --dry-run --idle-minutes 0\` 看它会不会报「没有任何监听端口」。`)
    }
  }
  // 401 = 令牌读不到，不是「桥接死了」。此时既看不到 busyTurns 也调不了 /api/restart，
  // 盲目硬杀会把正在回复的那一轮掐断 —— 直接拒绝，让人先去修令牌。
  if (!status && tokenRejected) {
    console.error('[guard] 只因为令牌不对才读不到状态，这种情况下不允许硬重启（会盲杀进行中的回合）。')
    console.error('[guard] 先确认 config.json 的 consoleToken 与 state/console-token 一致，再重跑。')
    process.exit(5)
  }

  let busy = busyOf(status)
  if (status && busy === null) {
    console.warn('[guard] /api/status 里没有 busyTurns 字段（旧版桥接？），按「无法判断」处理：不阻塞，但请看日志。')
    busy = []
  }
  busy = busy ?? []

  // --dry-run 只看一眼就走：不等待、不动进程。放进等待循环之后会让「预演」白等 2 分钟
  // （2026-11-15 实测踩到：dry-run 在忙的时候卡满 120s 才返回）。
  if (dryRun) {
    const detail = busy.length
      ? busy.map((b) => `${b.sessionId} 已跑 ${Math.round(b.runningMs / 1000)}s`).join('；')
      : '空闲'
    const how = status ? '经 /api/restart 优雅重启' : '硬重启（/api/status 不通）'
    console.log(`[guard] --dry-run：${busy.length ? `忙（${detail}）` : detail}；${supervisorText}；如需重启将${how}。未做任何改动。`)
    return
  }

  const deadline = Date.now() + Math.max(0, waitSeconds) * 1000
  while (busy.length && !force && Date.now() < deadline) {
    const one = busy[0]
    console.log(
      `[guard] 有 ${busy.length} 个回合进行中（${one.sessionId} 已跑 ${Math.round(one.runningMs / 1000)}s），`
      + `等它结束；剩余 ${Math.round((deadline - Date.now()) / 1000)}s`,
    )
    await sleep(5000)
    status = await readStatus()
    busy = busyOf(status) ?? []
  }

  if (busy.length && !force) {
    console.error(`[guard] 等待超时，仍有 ${busy.length} 个回合进行中 → 不重启（避免回复被掐断）。`)
    console.error('[guard] 确认可以牺牲这一轮时，加 --force 重跑。')
    process.exit(2)
  }

  if (busy.length && force) {
    console.warn(`[guard] --force：无视 ${busy.length} 个进行中的回合，立刻重启。`)
  }

  // ── 正常路径：请 bridge 自己体面退出 ────────────────────────────────────────
  if (status) {
    const oldPid = Number(status?.pid) || bridgeLockPid()
    const r = await requestGracefulRestart()
    if (r.ok) {
      console.log(`[guard] 已请求优雅重启（旧 pid=${oldPid || '?'}，${supervisorText}）。`)
      let ok
      if (supervisor) {
        ok = await waitForBridge({ timeoutMs: 120_000, oldPid, label: '等守护拉起新实例' })
      } else {
        // 没有守护：必须先等旧进程真的退出（/api/restart 延时 500ms 才退出），
        // 否则新进程会撞 bridge.lock 直接 exit(2)，看起来「重启失败」。
        await waitForExit(oldPid, 20_000)
        spawnBridge()
        ok = await waitForBridge({ timeoutMs: 60_000, oldPid, label: '等新实例就绪' })
      }
      process.exit(ok ? 0 : 4)
    }
    console.warn(`[guard] /api/restart 失败（${r.why}），改走硬重启。`)
  }

  process.exit(await hardRestart(status ? '/api/restart 失败' : '/api/status 不通'))
}

main().catch((error) => {
  console.error('[guard] 异常：', error?.message || error)
  process.exit(1)
})
