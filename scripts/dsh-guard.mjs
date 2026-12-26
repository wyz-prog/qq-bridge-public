#!/usr/bin/env node
// dsh-guard.mjs — DSH 主进程守护：发现 DeepSeek Harness 消失就自动拉起。
//
// 背景（2026-10-27 排查结论）：
//   DSH 会「静默退出」——无 crash 日志、无 WER 报告、Application 日志无错误，
//   进程直接归零。诱因是内存压力（实测已用 85%+、Memory Compression 占 1.3GB，
//   Electron 多进程被系统回收）。DSH 一没，桥接只能干等
//   「DSH 事件流已结束（本次收到 0 帧）」，机器人全程哑的，必须人工双击。
//
//   注意：不要和「端口变化」混淆。DSH 会同时监听多个端口，端口跳动 ≠ 进程重启，
//   判活必须查进程是否存在（dsh-port-watchdog 已修过多端口误判，见其源码注释）。
//
// 用法: node scripts/dsh-guard.mjs [--once] [--interval 30000]
//   --once      只检测一轮，发现缺失立即拉起（用于验证）
//   默认常驻，每 30s 一轮；连续 2 轮确认缺失才拉起（防抖，避免启动瞬间误判）
import { execFileSync, spawn } from 'node:child_process';
import { EXE } from './lib-exe.mjs';
import { isDshProcess, startedBefore } from './lib/dsh-proc-identity.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';// 只借「最后活动时刻」两个纯函数：判定库里已经踩过 bridge.log 噪音行与
// 「硬独白回合 lastAiReplyAt 不动」两个坑，别在这里重写第三份。
import { lastMeaningfulLineMs, newestSessionMtime } from './lib-busy.mjs';
// 崩溃回执水位快照（2026-12-13）：只读判定「已收到但未回执」的结果未知窗口，绝不自动重投。
import { snapshotReceipts, judgeUnknownOutcome } from './lib-crash-receipt.mjs';
// 单实例守卫（2026-12-16）：见 dsh-instance-guard.mjs 文件头。和 restart-dsh-when-idle
// 共用同一个判据，避免「两条拉起路径各写一套、只挂住一条」的老坑（profile-guard 12-11 就吃过）。
import { guardBeforeLaunch } from './dsh-instance-guard.mjs';
import { createCtxWatch } from './dsh-ctx-watch.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOG_PATH = process.env.GUARD_LOG || path.join(ROOT, 'state', 'dsh-guard.log');
const LOCK_PATH = path.join(ROOT, 'state', 'dsh-guard.lock');
// 手动模式（2026-11-24）：state/dsh-autostart.off 存在时，本守护只保活、不检测也不拉起 DSH。
// 用户明确要求「DSH 不要自启（太卡了）」。删掉该文件即恢复原来的自动拉起。进程保持常驻，
// 这样 bridge-daemon 的「守护不在就重新拉起」与健康哨兵的「进程缺失」都不会误报。
const MANUAL_FLAG = path.join(ROOT, 'state', 'dsh-autostart.off');
// 手动模式过期（2026-12-16 晚）：这个开关是个 0 字节空文件，谁写的、什么时候写的都看不出来。
// 现场有一条 23:41:09 建的空开关，全仓 grep 只命中 .trash 里的旧备份——**现役代码里没有任何地方创建它**；
// 它一在位，本守护就只保活、不拉起，DSH 崩了就再没人管，人还以为「她说不出话」。
// 人的明确意图是「暂时不要自启」，不是「永远不要」。所以给它一个上限：
// 超过 TTL 就当作失效，日志写明，别让一个忘删的文件把守护永久挂住。
const MANUAL_FLAG_TTL = 2 * 60 * 60_000;
// 开关取证（2026-12-17 凌晨）：这个 0 字节空文件在 12-16 23:41:09、12-17 00:03:04 各冒出来一次，
// 全仓活代码零命中、豆包别的会话零命中，写者在仓库外。抓不到人，就至少留现场：
// 开关第一次出现（mtime 变 + 年龄 10 分钟内）时拍一张 node/pwsh 进程快照落盘，
// 下次它再冒出来，能对着那一刻谁在跑反推。
const FLAG_AUDIT = path.join(ROOT, 'state', 'autostart-flag-audit.log');
let flagSnapshotMtime = 0;
let manualStateLogged = null; // 'on' / 'expired'，只在状态切换时打一行，避免每轮刷屏
const PS_EXE = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const snapshotFlagWriter = (st, age) => {
  if (st.mtimeMs === flagSnapshotMtime || age > 10 * 60_000) return;
  flagSnapshotMtime = st.mtimeMs;
  try {
    const ps = "Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'node|pwsh|powershell|cmd' } | Select-Object ProcessId,CreationDate,CommandLine | ConvertTo-Json -Compress";
    const out = execFileSync(PS_EXE, ['-NoProfile', '-NonInteractive', '-Command', ps],
      { encoding: 'utf8', timeout: 15000, windowsHide: true });
    fs.appendFileSync(FLAG_AUDIT,
      `[${new Date().toISOString()}] flag mtime=${st.mtime.toISOString()} age=${Math.round(age / 1000)}s\n${out.trim()}\n\n`, 'utf8');
  } catch { /* 取证失败不能影响守护判断 */ }
};
const manualMode = () => {
  try {
    if (!fs.existsSync(MANUAL_FLAG)) {
      flagSnapshotMtime = 0;
      if (manualStateLogged) { log('手动模式开关已消失 → 恢复检测与拉起'); manualStateLogged = null; }
      return false;
    }
    const st = fs.statSync(MANUAL_FLAG);
    const age = Date.now() - st.mtimeMs;
    snapshotFlagWriter(st, age);
    if (age <= MANUAL_FLAG_TTL) {
      if (manualStateLogged !== 'on') {
        log(`手动模式：开关在位 ${Math.round(age / 60000)} 分钟（上限 ${MANUAL_FLAG_TTL / 3600000} 小时后自动恢复）→ 只保活不拉起`);
        manualStateLogged = 'on';
      }
      return true;
    }
    if (manualStateLogged !== 'expired') {
      log(`手动模式开关已在位 ${(age / 3600000).toFixed(1)} 小时，超过 ${MANUAL_FLAG_TTL / 3600000} 小时上限 → 视为失效，恢复检测与拉起`);
      manualStateLogged = 'expired';
    }
    return false;
  } catch { return false; }
};
// DSH 消失取证（2026-11-20）：谁杀的、杀之前有没有在跑回合。
const EXITS_PATH = path.join(ROOT, 'state', 'dsh-exits.jsonl');
const INTENT_PATH = path.join(ROOT, 'state', 'dsh-intent.json');
const SOCIAL_V2_PATH = path.join(ROOT, 'state', 'social-v2.json');
// 拉起权互斥（2026-11-24）：restart-dsh-when-idle.mjs 现在在「DSH 已死」时也会自己拉起
// （以前它只打一句「交给 guard」就退出，手动模式下等于没人拉）。两边并肩拉起会在 Electron
// 单实例锁下表现成「秒退 + 零日志」，最难查。标记文件谁先写谁拉，TTL 内另一方让路。
const LAUNCH_MARK = path.join(ROOT, 'state', 'dsh-launching.json');
const LAUNCH_MARK_TTL_MS = 120000;
function launchMarkAgeMs() {
  try {
    const at = Number(JSON.parse(fs.readFileSync(LAUNCH_MARK, 'utf8')).at || 0);
    return at > 0 ? Date.now() - at : Infinity;
  } catch { return Infinity; }
}
function markLaunching(by) {
  try { fs.writeFileSync(LAUNCH_MARK, JSON.stringify({ at: Date.now(), by, pid: process.pid })); }
  catch { /* 标记写不了不该阻塞拉起 */ }
}
const DSH_EXE = process.env.DSH_EXE || '/srv/\DSH-Desktop\\DeepSeek Harness.exe';
const DSH_CWD = '/srv/\DSH-Desktop';

const ONCE = process.argv.includes('--once');
// --dry-launch（2026-12-16）：把「DSH 不在」这条路走一遍（含锁清扫、profile guard、单实例守卫
// 等全部前置），但走到真正 spawn 前一步就停。用途是验前置到底会不会拦——不然守卫要等下一次
// 真的重启才验得上，而那时出错就是她黑窗口。绝不 spawn 是硬约束：下面 spawn 前一行的短路是喉舌。
const DRY_LAUNCH = process.argv.includes('--dry-launch');
const intervalArg = process.argv[process.argv.indexOf('--interval') + 1];
const INTERVAL_MS = Number(intervalArg) > 0 ? Number(intervalArg) : 30000;
const CONFIRM_ROUNDS = ONCE ? 1 : 2; // 常驻防抖：连续 2 轮都缺失才动手
const COOLDOWN_MS = 120000;          // 两次拉起之间至少间隔 2 分钟，避免疯狂重试

function log(msg) {
  const line = `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] [dsh-guard] ${msg}`;
  try { fs.appendFileSync(LOG_PATH, line + '\n'); } catch {}
  console.log(line);
}

// ---- 单实例锁（PID + 命令行双重校验）----
// 2026-12-14：旧判据只问「这个 pid 是不是 node.exe」。本机常驻 node 进程有十几个
// （bridge、daemon、MCP、各种 checkin），pid 复用或锁里写错一个 pid，就会出现
// 「真的守护启动 → 看到 node.exe → 以为自己重复 → 退出」，反过来两个守护同时活。
// 今天实测就同时跑着两个（35296 / 43988），两边各有一套 2 轮防抖，等于给
// 「旧实例还活着就再拉一个新实例」这台事故机器又加了一只手。判据改成问命令行。
function isGuardPid(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    const out = execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      ['-NoProfile', '-Command', `$c=(Get-CimInstance Win32_Process -Filter ("ProcessId=${pid}") -ErrorAction SilentlyContinue).CommandLine; if($c){$c}else{''}`],
      { encoding: 'utf8', timeout: 8000, windowsHide: true }).trim();
    return /dsh-guard\.mjs/i.test(out);
  } catch { return false; }
}
function acquireLock() {
  try {
    const old = parseInt(fs.readFileSync(LOCK_PATH, 'utf8').trim(), 10);
    if (old && old !== process.pid && isGuardPid(old)) {
      log(`已有守护在跑（pid ${old}，命令行确认是 dsh-guard），本实例退出`);
      process.exit(0);
    }
  } catch { /* 锁文件损坏/不存在 → 覆盖 */ }
  try { fs.writeFileSync(LOCK_PATH, String(process.pid)); } catch {}
  // 只清自己写的那份：别的守护接管后删掉等于给它开门。
  process.on('exit', () => {
    try { if (Number(fs.readFileSync(LOCK_PATH, 'utf8').trim()) === process.pid) fs.unlinkSync(LOCK_PATH); } catch {}
  });
}

// 2026-12-17 17:5x 修：原实现 `catch { return [] }` 把「探测失败」和「真的没进程」
// 判成同一件事。今天实测 dsh-guard.log 一天里「DSH 消失」169 次、「已发起拉起」75 次，
// 而主实例从 17:15:32 起一直没换过 pid —— 全是误判：她忙的时候 tasklist 8s 超时，
// 守护以为进程没了，于是又拉一个实例，两个实例抢同一份 userData，desktop.log 里
// 反复出现 `Unable to move the cache: 拒绝访问 (0x5)`，新实例随即退出，又被判成「消失」，
// 形成「误判 → 双实例 → 崩 → 再误判」的死亡螺旋（在途回合被截断，表现就是她哑一下）。
// 现在把探测结果分成三态：ok+pids / ok+空 / 失败（不确定）。只有「ok+空」才计入消失轮次。
function dshProbe() {
  // 测试钩子：只为验证「探测失败」这条分支真的走了，不带这个环境变量时完全无效。
  if (process.env.DSH_PROBE_FORCE === 'fail') return { ok: false, pids: [], error: 'forced by DSH_PROBE_FORCE=fail' };
  try {
    const out = execFileSync(EXE('tasklist'), ['/fo', 'csv', '/fi', 'imagename eq DeepSeek Harness.exe'],
      { encoding: 'utf8', timeout: 20000, windowsHide: true });
    const pids = [...out.matchAll(/"DeepSeek Harness\.exe","(\d+)"/g)].map(m => m[1]);
    return { ok: true, pids };
  } catch (e) {
    return { ok: false, pids: [], error: String(e?.message || e).slice(0, 180) };
  }
}

function dshPids() {
  return dshProbe().pids;
}

// 第二数据源：CIM（和 dsh-instance-guard.mjs 用同一路）。tasklist 会因负载超时或返回空表，
// CIM 走 WMI，慢但稳。只在「准备拉起」那一刻查一次，不给主循环添开销。
// 返回 -1 表示查询本身失败（不确定），>=0 是进程数。
function cimDshCount() {
  try {
    const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    const out = execFileSync(ps, ['-NoProfile', '-NonInteractive', '-Command',
      "@(Get-CimInstance Win32_Process -Filter \"Name='DeepSeek Harness.exe'\").Count"],
      { encoding: 'utf8', timeout: 25000, windowsHide: true });
    const n = Number(String(out).trim());
    return Number.isFinite(n) ? n : -1;
  } catch { return -1; }
}

// 启动耗时观测（2026-11-20）：用户反馈"DSH 启动越来越慢"，但日志里只有"已发起拉起"，
// 没有"多久可见可交互"。这里在拉起后开一个观测窗：3 秒粒度轮询窗口可见性，
// 首次可见时打一行「启动耗时」，超 180 秒未见窗口再告警一次。
// 只读窗口状态，不参与拉起重试判定，失败也只写日志。
let launchAudit = null;

// ---------------------------------------------------------------------------
// 凭据锁看门狗（2026-12-14，锁第 N 次复发的根修）
//
// 现场：14:43:28 lock-sweep.log 记的是「kept lock: live DeepSeek Harness pid 45988
// (age 374s)」，紧接着那次冷启就死在
//   atomic-write: timed out waiting for the writer lock at ...credentials.yaml.lock
// 因为「上一代还活着」这件事既瞒过了 app 内的回收（kill(pid,0) 成功 = 还活着），
// 也瞒过了拉起前的清扫（看到活 DSH 就不动）。它的等待窗口只有 2000ms，不给第二次机会。
//
// 单赢家判据：这把锁只允许最新一代 DSH 主进程持有。主进程 = 父进程不是 DSH 的那个
// （Electron 的 renderer/utility/gpu 都是它的子进程，按「最新进程」判会误伤）。
// 对应 proper-lockfile2 修 #121 的思路：回收必须只有一个赢家，否则两个进程会同时
// 认为锁是自己的。
const DSH_HOME = process.env.DSH_HOME || path.join(process.env.USERPROFILE || '/home/user', '.dsh');
const CRED_LOCK_PATH = path.join(DSH_HOME, '.credentials.yaml.lock');


function reapCredLockOnce(newGenPid) {
  try {
    if (!fs.existsSync(CRED_LOCK_PATH)) return null;
    const raw = fs.readFileSync(CRED_LOCK_PATH, 'utf8').trim();
    if (!/^\d+$/.test(raw)) {
      fs.unlinkSync(CRED_LOCK_PATH);
      return `清掉不可解析的锁（内容长度 ${raw.length}）`;
    }
    const pid = parseInt(raw, 10);
    let alive = false;
    if (Number.isFinite(pid) && pid > 0) {
      try { process.kill(pid, 0); alive = true; } catch { alive = false; }
    }
    if (!alive) {
      fs.unlinkSync(CRED_LOCK_PATH);
      return `清掉死 pid ${pid} 的锁`;
    }
    if (!isDshProcess(pid, EXE)) {
      fs.unlinkSync(CRED_LOCK_PATH);
      return `清掉 pid 复用锁：${pid} 不是 DSH`;
    }
    if (!newGenPid) return null; // 不知道新一代是谁时不动活锁
    if (!startedBefore(pid, newGenPid)) return null; // 本代自己的写锁，保留
    fs.unlinkSync(CRED_LOCK_PATH);
    return `摘掉上一代的锁（holder ${pid} 启动早于新实例 ${newGenPid}）`;
  } catch (e) {
    return `锁看门狗异常: ${String(e?.message || e).slice(0, 100)}`;
  }
}

let lockWatchTimer = null;
function startLockWatchWindow(childPid, ms = 150000) {
  if (lockWatchTimer) return lockWatchTimer;
  const t0 = Date.now();
  let quiet = false;
  lockWatchTimer = setInterval(() => {
    if (Date.now() - t0 > ms) { clearInterval(lockWatchTimer); lockWatchTimer = null; return; }
    const did = reapCredLockOnce(childPid);
    if (did) log(`锁看门狗：${did}（新实例 pid ${childPid}）`);
    else if (!quiet && Date.now() - t0 > 30000) { quiet = true; log(`锁看门狗：启动窗口内锁干净（新实例 pid ${childPid}）`); }
  }, 1500);
  lockWatchTimer.unref?.();
  return lockWatchTimer;
}

// 单轮自检入口：node scripts/dsh-guard.mjs --lock-watch-once [新实例主进程 pid]
{
  const i = process.argv.indexOf('--lock-watch-once');
  if (i >= 0) {
    const pidArg = parseInt(process.argv[i + 1], 10) || 0;
    const did = reapCredLockOnce(pidArg);
    console.log(did ? did : 'clean');
    process.exit(0);
  }
}

function launchDsh() {
  const age = launchMarkAgeMs();
  if (age < LAUNCH_MARK_TTL_MS) {
    log(`有人刚在拉起 DSH（${(age / 1000).toFixed(0)}s 前，state/dsh-launching.json）→ 本轮让路，等它成或标记过期再兜底`);
    return false;
  }
  // 2026-12-16 单实例守卫：本守护的「消失」判据是 tasklist 里看不到 exe，但双拉的现场
  // 恰恰是「exe 在、主进程不止一个、谁都没窗口」——那种时候它会看到"有"而不拉，
  // 或者看到"没有"却拉起第三、第四个，结果它们一起去抢 .credentials.yaml.lock。
  // 所以拉起前先认一下主实例（父进程不属 DSH 集合的那个），有就只把窗口叫到前台。
  // 放在 markLaunching 之前：被拦下时不留 120s 的让路标记，下一轮该判定还能正常跑。
  // 真要换掉一个僵死的旧实例：DSH_FORCE_LAUNCH=1 或 restart 脚本的 --force-launch。
  try {
    const g = guardBeforeLaunch({ skip: process.env.DSH_FORCE_LAUNCH === '1' });
    if (g.blocked) {
      log(`拦住二次拉起：${g.reason}${g.activated ? '，已把已有窗口叫到前台' : '（窗口激活失败，可能最小化了）'}`);
      return false;
    }
    if (g.reason && g.reason !== 'skip' && g.reason !== '没有主实例') log(`单实例检查：${g.reason}`);
  } catch (e) {
    log(`单实例检查失败（继续拉起）: ${String(e?.message || e).slice(0, 140)}`);
  }
  markLaunching('dsh-guard');
  if (!fs.existsSync(DSH_EXE)) {
    log(`拉起失败：可执行文件不存在 ${DSH_EXE}`);
    return false;
  }
  try {
    // 2026-11-16: DSH 的 stdout/stderr 以前是 stdio:'ignore'，插件用
    // console.log/warn 打的东西（比如灵犀「签到失败」的原因）直接进黑洞，
    // 面板上只剩一句汇总，事后没法定位。现在把两个流都接到 desktop.log（追加写）。
    // 实测结论：a) PowerShell 包装（*>> / -Command / -File）从这个 spawn 上下文
    // 根本拉不起 DSH（窗口隐藏/管道导致起不来）；b) 直接 spawn + fd 传给 stdio
    // 既能把 DSH 拉起来，也能真的收到主进程 console.log（dsh-pet-watch 的启动行
    // 就是证据）。所以只有这一种写法，打不开日志就退回原来的 ignore，DSH 优先。
    const DESKTOP_LOG = '/home/user\\.dsh\\logs\\desktop.log';
    let logFd = null;
    try {
      fs.mkdirSync(path.dirname(DESKTOP_LOG), { recursive: true });
      if (fs.existsSync(DESKTOP_LOG) && fs.statSync(DESKTOP_LOG).size > 20 * 1024 * 1024) {
        fs.renameSync(DESKTOP_LOG, `${DESKTOP_LOG}.1`);
      }
      logFd = fs.openSync(DESKTOP_LOG, 'a');
    } catch (e) {
      log(`打不开 desktop.log，本次不带日志: ${e?.message || e}`);
      logFd = null;
    }
    // 根修（2026-11-21 白屏卡死）：DSH 崩溃自愈会把 profile/package.json 重写成带
    // UTF-8 BOM，启动时 readProfileManifest 直接 JSON.parse 抛 "Unexpected token '﻿'"，
    // 桌面端白屏卡死（17:43/17:50 两次实测）。profile-guard 原本只挂在
    // restart-dsh-when-idle.mjs，开机 boot-all 与本守护的 spawn 路径都没拦住。
    // 这里在拉起前先跑一次（幂等、只去 BOM 补 bundles、不删用户条目），失败只记一行不阻塞。
    // 根修（2026-12-14 白屏根治）：凭据写入锁 .credentials.yaml.lock 内容是持有者 PID。
    // DSH 被强杀（重启脚本/任务管理器/崩溃自愈）时锁文件残留，下次启动 atomic-write 等锁
    // 超时 → dsh-client-connection 插件 failed → 依赖链全 pending → 白屏。
    // crash-host.log 原文：
    //   "atomic-write: timed out waiting for the writer lock at ...\.credentials.yaml.lock"
    //   {"id":"include:connection", ... "state":"failed"}
    // 拉起前判 PID 死活：死了（或非数字）就删锁；活着说明是正常运行中的锁，不动。
    // 幂等，失败只记一行不阻塞拉起。
    try {
      const home = process.env.DSH_HOME || path.join(process.env.USERPROFILE || '/home/user', '.dsh');
      const credLock = path.join(home, '.credentials.yaml.lock');
      if (fs.existsSync(credLock)) {
        let raw = '';
        try { raw = fs.readFileSync(credLock, 'utf8').trim(); } catch { }
        const pid = parseInt(raw, 10);
        let alive = false;
        if (Number.isFinite(pid) && pid > 0) {
          try { process.kill(pid, 0); alive = true; } catch { alive = false; }
        }
        if (!alive) {
          try {
            fs.unlinkSync(credLock);
            log(`清了残留的凭据锁（PID ${raw || '?'} 已不在，本机 PID 不同不可能被它持有）`);
          } catch (e) {
            log(`凭据锁残留但删不掉，本次照常拉起（atomic-write 可能 10s 超时）: ${String(e?.message || e).slice(0, 120)}`);
          }
        }
      }
    } catch (e) {
      log(`凭据锁检查跳过: ${String(e?.message || e).slice(0, 120)}`);
    }
    // 2026-12-14 根修（锁第 N 次复发）：上面那段只看「PID 还活着吗」，挡不住
    // 「上一代 DSH 进程还没死透就拉起新一代」——旧的主力进程仍持有
    // .credentials.yaml.lock，新实例的 connection 插件只等 2000ms 就整个启动失败。
    // 实测 14:43:28 的 lock-sweep.log：「kept lock: live DeepSeek Harness pid 45988 (age 374s)」
    // 而紧接着的那次冷启就死在这把锁上。所以拉起前改为调用统一的清扫脚本，
    // 它按「锁必须属于最新一代 DSH 主进程」判定，并顺手清掉 takeover 残留。
    try {
      const toolsDir = path.join(process.env.USERPROFILE || '/home/user', '.dsh', 'tools');
      const sweep = path.join(toolsDir, 'dsh-lock-sweep.ps1');
      if (fs.existsSync(sweep)) {
        const out = execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', sweep],
          { encoding: 'utf8', windowsHide: true, timeout: 20000 });
        if (String(out || '').trim()) log(`锁清扫: ${String(out).trim().slice(0, 200)}`);
      }
    } catch (e) {
      log(`锁清扫跳过: ${String(e?.message || e).slice(0, 120)}`);
    }
    try {
      execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'dsh-profile-guard.mjs')], {
        encoding: 'utf8', windowsHide: true, timeout: 20000
      });
    } catch (e) {
      log(`profile 去 BOM/补挂载跳过: ${String(e?.message || e).slice(0, 160)}`);
    }
    // 拉起前补模型选择器名字后的窗口后缀：插件升级会整包覆盖 node_modules，
    // 「DeepSeek-Flash · 200K · x0.10」里的窗口会静默消失（2026-11-20 第 3 次复发）。
    // 幂等脚本，失败只记一行、不阻塞拉起。
    try {
      execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'patch-model-window-names.mjs')], {
        encoding: 'utf8', windowsHide: true, timeout: 20000
      });
    } catch (e) {
      log(`模型名窗口补丁跳过: ${String(e?.message || e).slice(0, 160)}`);
    }
    // 同一时机补「思考复读熔断」：openpangu 档思考会退化成「好。发。写。」，
    // shim 侧按 SSE 块检测并中止本轮（2026-11-21）。插件升级会覆盖 node_modules，故用幂等脚本。
    try {
      execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'patch-huawei-repeat-breaker.mjs')], {
        encoding: 'utf8', windowsHide: true, timeout: 20000
      });
    } catch (e) {
      log(`思考复读熔断补丁跳过: ${String(e?.message || e).slice(0, 160)}`);
    }
    // 同一时机补 pet-watch 的 surface 参数：dsh-pet 0.2.2 起 /anim 必填，缺了动作全静默失败（2026-11-21）。
    try {
      execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'patch-pet-watch-surface.mjs')], {
        encoding: 'utf8', windowsHide: true, timeout: 20000
      });
    } catch (e) {
      log(`pet-watch surface 补丁跳过: ${String(e?.message || e).slice(0, 160)}`);
    }
    // DSH 死透的窗口清掉遗留 watch_loop.py，避免重启后两个进程抢 danmaku 端口 7788（2026-11-21）。
    try {
      execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'kill-stale-pet-watch.mjs')], {
        encoding: 'utf8', windowsHide: true, timeout: 20000
      });
    } catch (e) {
      log(`遗留 pet-watch 清理跳过: ${String(e?.message || e).slice(0, 160)}`);
    }
    if (DRY_LAUNCH) {
      log('[dry] 前置全部走完，本该在这里 spawn DSH —— 已按 --dry-launch 停手（没有拉起任何进程）');
      // 上面 markLaunching 写下的让路标记要拿走，否则接下来 120s 真出事时本守护会以为自己让过路。
      try {
        const m = JSON.parse(fs.readFileSync(LAUNCH_MARK, 'utf8'));
        if (m?.by === 'dsh-guard' && Number(m?.pid) === process.pid) fs.unlinkSync(LAUNCH_MARK);
      } catch { /* 标记不存在或已过期，无需处理 */ }
      return false;
    }
    // 2026-12-15：补 V8 堆上限。Electron 主进程默认 old-space ≈4G，今天多次
    // FATAL: JavaScript heap out of memory 都是堆吃到 3941/4004MB 顶满。物理 16G、
    // 常驻可用仅 3G，取 5G 作缓冲（再多会引发大量换页）。会话累积的正解是压缩接管，
    // 这里只做崩溃缓冲，不是替代方案。
    const launched = spawn(DSH_EXE, ['--js-flags=--max-old-space-size=5120', '--max-old-space-size=5120'], {
      cwd: DSH_CWD,
      detached: true,
      stdio: ['ignore', logFd ?? 'ignore', logFd ?? 'ignore'],
      windowsHide: false, // GUI 程序：必须显示窗口，隐藏会导致起不来
    });
    if (logFd !== null) { try { fs.closeSync(logFd); } catch { /* 子进程已各自持有一份 */ } }
    const child = launched;
    child.on('error', (e) => log(`拉起出错: ${e?.message || e}`));
    child.unref();
    // 拉起后 150s 内的看门狗。原先这里 spawn 一个 PowerShell 跑
    // dsh-lock-watch.ps1，实测从 node 侧 detached + stdio:'ignore' 起不来
    // （进程号有、脚本一行日志都没写），所以改成在守护进程内直接用 JS 判。
    startLockWatchWindow(child.pid);
    log(`已发起拉起 ${DSH_EXE}（pid ${child.pid}${logFd !== null ? '，输出写 desktop.log' : ''}）`);
    launchAudit = { at: Date.now(), pid: child.pid, warned: false, done: false, logBase: desktopLogSize() };
    return true;
  } catch (e) {
    log(`拉起异常: ${e?.message || e}`);
    return false;
  }
}

// 窗口可见状态缓存：同 pid 且窗口已可见时，CACHE_MS 内不再 spawn show-dsh-window。
// 旧口径每 30s 起一条 node→powershell→C# 编译子进程链，窗口早可见时纯属空转；
// pid 变化（DSH 重启）、上次不可见、缓存过期都会失效重查。
const WINDOW_CACHE_MS = 5 * 60_000;
const windowCache = { pid: null, visible: false, checkedAt: 0 };

/**
 * DSH 启动后主窗口常被创建成隐藏状态（IsWindowVisible=False）：进程在、后端在，
 * 用户双击图标只会命中单实例锁、去激活一个看不见的窗口 —— 2026-11-19 实测。
 *
 * 这里每轮做一次轻量检查。宽限期在 show-dsh-window.mjs 里（默认 5 分钟），
 * 超过仍隐藏的视为用户主动最小化到托盘，不会被反复弹出来。
 * 失败只记日志：唤不出窗口不该影响"守护 DSH 进程"这个主职责。
 */
// 「窗口不可见」也要缓存（2026-12-19）：用户把窗口最小化到托盘后，旧逻辑 visible=false
// 永不进缓存 → 每轮守护都起一条 node→powershell(Add-Type 编译) 子进程链空转，桌面上
// 就是一闪一闪的黑窗。托盘态是稳定状态，按 NEG_CACHE_MS 复查足够；只有「刚拉起 DSH、
// 还在等窗口出现」时才逐轮查。
const WINDOW_NEG_CACHE_MS = 90_000;

function ensureWindowShown(pid) {
  const now = Date.now();
  const cacheMs = windowCache.visible ? WINDOW_CACHE_MS : WINDOW_NEG_CACHE_MS;
  const awaitingLaunch = !!(launchAudit && !launchAudit.done);
  if (pid && windowCache.pid === pid && !awaitingLaunch && now - windowCache.checkedAt < cacheMs) {
    ensureStartupProbe();
    return;
  }
  try {
    const raw = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'show-dsh-window.mjs')], {
      encoding: 'utf8',
      timeout: 30000,
      windowsHide: true,
    }).trim();
    const parsed = JSON.parse(raw.split(/\r?\n/).filter(Boolean).pop() ?? '{}');
    const isVisible = !!(parsed.window && parsed.visible);
    if (pid) {
      windowCache.pid = pid;
      windowCache.visible = isVisible;
      windowCache.checkedAt = now;
    }
    if (launchAudit && !launchAudit.done && parsed.window && parsed.visible) {
      const sec = ((Date.now() - launchAudit.at) / 1000).toFixed(1);
      log(`DSH 启动耗时 ${sec}s（从发起到窗口可见，进程龄 ${Math.round((parsed.ageMs ?? 0) / 1000)}s）`);
      launchAudit.done = true;
      launchAudit.doneAt = Date.now();
    } else if (launchAudit && !launchAudit.done && !launchAudit.warned
      && Date.now() - launchAudit.at > 180_000) {
      launchAudit.warned = true;
      log(`DSH 启动超过 180s 仍未见到窗口，请检查 desktop.log 或系统内存/磁盘压力`);
    }
    if (parsed.shown) {
      log(`DSH 窗口原本隐藏，已唤出（进程已运行 ${Math.round((parsed.ageMs ?? 0) / 1000)}s）`);
    }
    ensureStartupProbe();
  } catch (error) {
    windowCache.visible = false; // 失败不缓存可见，下轮重查
    log(`窗口检查失败（忽略）：${error?.message ?? error}`);
  }
}

/**
 * 启动阶段探测（2026-11-22）。为什么加：
 *
 * `DSH 启动耗时 Ns（窗口可见）` 只量到窗口出现，量不到「内容可见」。老大反复报
 * 「白很久」，但 guard 日志一直报 4.6s——两者不矛盾，是度量口径漏了后半程：
 *   窗口可见  ← navigateMain('dsh://app/') + window.show()   （早）
 *   内容可见  ← host boot 完插件树 + 前端 await 所有插件到终态（晚，这才是"白"）
 *
 * 所以这里再加一道：拉起后轮询 DSH 的 HTTP 端口，直到 / 返回 2xx 才认为
 * 「后端可用」，把窗口可见 → 后端可用的间隔单独打一行。
 *
 * 注意：新进程不一定自己打印 `dsh web:`（端口是持久的，可能直接复用旧端口），
 * 所以不能靠 grep desktop.log，必须真去连端口。
 * 探测失败只记日志，绝不影响守护。
 */
const PROBE_PORTS_STATE = path.join(ROOT, 'state', 'dsh-last-port.txt');
// 注：DESKTOP_LOG 在本文件 89 行附近的拉起逻辑里已作为局部常量定义，这里不重复声明。

function readKnownPorts() {
  const ports = new Set();
  // 1) desktop.log 里历史上出现过的端口（从后往前找最近的几条）
  try {
    const logPath = '/home/user\\.dsh\\logs\\desktop.log';
    if (fs.existsSync(logPath)) {
      const st = fs.statSync(logPath);
      const readFrom = Math.max(0, st.size - 200_000);
      const fd = fs.openSync(logPath, 'r');
      const buf = Buffer.alloc(st.size - readFrom);
      try { fs.readSync(fd, buf, 0, buf.length, readFrom); } finally { fs.closeSync(fd); }
      const text = buf.toString('utf8');
      for (const m of text.matchAll(/dsh web: http:\/\/127\.0\.0\.1:(\d{2,5})\//g)) ports.add(Number(m[1]));
      for (const m of text.matchAll(/base=http:\/\/127\.0\.0\.1:(\d{2,5})/g)) ports.add(Number(m[1]));
    }
  } catch { /* 读不到就算了 */ }
  // 2) 上次探测成功的端口
  try {
    const n = Number(fs.readFileSync(PROBE_PORTS_STATE, 'utf8').trim());
    if (Number.isFinite(n) && n > 0) ports.add(n);
  } catch { /* 没有就跳过 */ }
  return [...ports];
}

const DESKTOP_LOG = '/home/user\\.dsh\\logs\\desktop.log';

/** 取 desktop.log 当前字节数 —— 拉起瞬间存一份，之后只有「比它更大」的 dsh web 行才算本轮的就绪。 */
function desktopLogSize() {
  try { return fs.statSync(DESKTOP_LOG).size; } catch { return 0; }
}

/**
 * 在 desktop.log 里找「本次拉起之后才写入」的 `dsh web:` 行。
 *
 * 为什么按字节偏移而不是 grep 全文：端口是持久的（多次启动都用 59833），
 * 全文搜索会命中上一轮的历史行，直接把就绪时间判成 0 秒。只有偏移 > baseOffset
 * 的那条才是这一轮 host 真的打印的。
 */
function findRecentDshWebLine(baseOffset) {
  try {
    const st = fs.statSync(DESKTOP_LOG);
    if (st.size <= baseOffset) return null;
    const fd = fs.openSync(DESKTOP_LOG, 'r');
    let text = '';
    try {
      const buf = Buffer.alloc(st.size - baseOffset);
      fs.readSync(fd, buf, 0, buf.length, baseOffset);
      text = buf.toString('utf8');
    } finally { fs.closeSync(fd); }
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      const m = line.match(/dsh web: http:\/\/127\.0\.0\.1:(\d{2,5})\//);
      if (m) return { port: Number(m[1]), line: line.trim(), offset: st.size };
    }
  } catch { /* 读不到就算了 */ }
  return null;
}

/**
 * 端口活不活。401 也算活（DSH 的 HTTP 服务对无 token 请求返 401，
 * 说明监听已起、鉴权在工作）；ECONNREFUSED / TIMEOUT 才是真没起来。
 */
function probePortOnce(port) {
  try {
    const out = execFileSync(process.execPath, ['-e', `
      const http=require('http');
      const req=http.get({host:'127.0.0.1',port:${port},path:'/',timeout:1200},res=>{
        res.resume(); process.stdout.write(String(res.statusCode)); process.exit(0);
      });
      req.on('timeout',()=>{req.destroy();process.stdout.write('TIMEOUT');process.exit(0)});
      req.on('error',e=>{process.stdout.write('ERR:'+e.code);process.exit(0)});
    `], { encoding: 'utf8', timeout: 4000, windowsHide: true }).trim();
    return /^[23]\d\d$/.test(out) || out === '401' ? out : null;
  } catch { return null; }
}

function ensureStartupProbe() {
  // 没有正在跟踪的拉起 → 不探测
  if (!launchAudit || launchAudit.done !== true) return;
  if (launchAudit.backendAt) return; // 只报一次
  const sinceLaunch = Date.now() - launchAudit.at;
  if (sinceLaunch > 10 * 60_000) {
    if (!launchAudit.backendWarned) {
      launchAudit.backendWarned = true;
      log(`⚠️ 拉起后 10 分钟仍未在 desktop.log 见到本轮 dsh web 行 —— 大概率卡在插件加载/boot`);
    }
    return;
  }
  if (launchAudit.logBase == null) {
    launchAudit.logBase = desktopLogSize();
    return;
  }
  // 1) 本轮日志里有没有 dsh web 行
  const hit = findRecentDshWebLine(launchAudit.logBase);
  if (!hit) return;
  // 2) 有行还得端口真活（日志写了但进程已崩的情况要排除）
  const status = probePortOnce(hit.port);
  if (!status) return;

  launchAudit.backendAt = Date.now();
  try { fs.writeFileSync(PROBE_PORTS_STATE, String(hit.port), 'utf8'); } catch { /* 忽略 */ }
  const backendSec = ((launchAudit.backendAt - launchAudit.at) / 1000).toFixed(1);
  const winSec = ((launchAudit.doneAt - launchAudit.at) / 1000).toFixed(1);
  const gap = ((launchAudit.backendAt - launchAudit.doneAt) / 1000).toFixed(1);
  log(`DSH 后端可用 ${backendSec}s（端口 ${hit.port} / HTTP ${status}；窗口可见 ${winSec}s → 内容可用又等了 ${gap}s）`);
  if (Number(gap) > 15) {
    log(`⚠️ 窗口出来到内容可用隔了 ${gap}s —— 这就是体感的「白很久」。瓶颈在插件激活/前端就绪，不在窗口创建`);
  }
}

/**
 * dsh-router 窗口补丁守卫（2026-11-19）。
 *
 * 背景：DSH 升级会整包覆盖 node_modules，`dsh-router-core` 里的本地补丁
 * （未知供应商跳过 + 预热重试 + 模型表落盘）会被冲掉，症状是「上下文环消失，
 * 同时自动压缩静默关闭」。这里每 5 分钟看一次标记，缺了就重打一次，
 * 再挂空闲重启让新代码加载。
 *
 * 失败只记日志：补丁不是守护的主职责，绝不能因此影响拉起 DSH。
 */
const ROUTER_PATCH = path.join(ROOT, 'scripts', 'patch-dsh-router-window.mjs');
const ROUTER_LIB = path.join(process.env.USERPROFILE || '/home/user', '.dsh', 'profiles', 'desktop', 'node_modules', 'dsh-router-core', 'lib', 'index.js');
const PATCH_CHECK_MS = 5 * 60_000;
let patchCheckedAt = 0;

// 根治（2026-11-22）：DSH 崩溃自愈会把 profile/package.json 重写成带 UTF-8 BOM，
// host 启动时 readProfileManifest 直接 JSON.parse → "Unexpected token '﻿'" →
// boot 失败 → 前端永远卡在 "Loading plugins…"。profile-guard 原本只在「拉起前」跑，
// 覆盖不到「老大手动关窗口 → 双击桌面图标打开」这条路（本次 00:50 复现，卡 16 分钟）。
// 这里在常驻巡检里每轮幂等检查前 3 字节，一旦发现 BOM 立刻去掉——不管谁、用什么方式
// 启动 DSH，只要本守护在跑，BOM 都会在下一次巡检（≤30s）被拦下。
// 只动 BOM 这 3 字节，不改任何配置内容；每轮只读 3 字节，无性能影响。
function ensureNoBom() {
  try {
    // DSH_ROOT 在下方 280 行才定义（const → TDZ），这里必须运行时取，不能提到模块顶层
    const root = process.env.DSH_HOME || path.join(process.env.USERPROFILE || '/home/user', '.dsh');
    const profilePkg = path.join(root, 'profiles', 'desktop', 'package.json');
    if (!fs.existsSync(profilePkg)) return;
    const fd = fs.openSync(profilePkg, 'r');
    const head = Buffer.alloc(3);
    let n = 0;
    try { n = fs.readSync(fd, head, 0, 3, 0); } finally { fs.closeSync(fd); }
    if (n < 3 || head[0] !== 0xef || head[1] !== 0xbb || head[2] !== 0xbf) return;
    // 带 BOM：读全文去掉首 3 字节再写回（与 dsh-profile-guard.readJsonText 同口径）
    const raw = fs.readFileSync(profilePkg, 'utf8');
    fs.writeFileSync(profilePkg, raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw, 'utf8');
    log('⚠️ 巡检发现 profile/package.json 带 UTF-8 BOM（会让 host boot 失败卡 Loading plugins），已去除');
  } catch (e) {
    log(`巡检去 BOM 跳过（不影响守护）: ${String(e?.message || e).slice(0, 120)}`);
  }
}

function ensureRouterPatch() {
  if (Date.now() - patchCheckedAt < PATCH_CHECK_MS) return;
  patchCheckedAt = Date.now();
  try {
    if (!fs.existsSync(ROUTER_LIB)) return;
    const code = fs.readFileSync(ROUTER_LIB, 'utf8');
    if (code.includes('本地补丁·窗口兜底') && code.includes('本地补丁·模型表持久化')) return;
    log('dsh-router 窗口补丁缺失（疑似升级覆盖），重新应用');
    const out = execFileSync(process.execPath, [ROUTER_PATCH], {
      encoding: 'utf8',
      timeout: 90000,
      windowsHide: true,
    });
    const lastLine = String(out).trim().split(/\r?\n/).filter(Boolean).pop() ?? '';
    log(`补丁结果：${lastLine}`);
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'restart-dsh-when-idle.mjs')], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    log('已挂空闲重启，让补丁生效');
  } catch (error) {
    log(`补丁守卫失败（忽略）：${error?.message ?? error}`);
  }
}

/**
 * 家会话上下文巡检（2026-11-20）：治「静默」，不是治「慢」。
 *
 * 为什么：压缩成功/失败只写一行 `worlds/default/compactions.jsonl`（ok:false + error），
 * 没有任何人读它。11-02 那次 Connection error 之后一路到 11-19 才再压成，中间上下文
 * 涨到 66 万，每一轮首字 20 多秒、单步 25~80 秒——没人知道，因为失败不出声。
 * 这里每 5 分钟看两眼，只看现成文件、不碰 DSH 内部：
 *   ① 某会话「最后一次压缩就是失败的」→ 告警（按失败时间戳去重，不刷屏）
 *   ② 当前上下文已顶到触发点 92%、且两小时内没压成 → 告警（该压没压）
 * 结论落 state/dsh-ctx-watch.json（ops status 直接读），告警追加 dsh-ctx-alerts.jsonl。
 * 失败只记日志：巡检坏了也绝不影响拉起 DSH。
 */
const DSH_ROOT = process.env.DSH_HOME || path.join(process.env.USERPROFILE || '/home/user', '.dsh');
const DSH_WORLD = process.env.DSH_WORLD || 'default';
const COMPACTIONS_PATH = path.join(DSH_ROOT, 'worlds', DSH_WORLD, 'compactions.jsonl');
// 会话缓存目录。2026-11-22 起可单独指定（DSH_PROJCACHE_DIR）：
// 这段巡检的判据要能拿假数据实测——把 DSH_HOME 指到临时世界时，
// 会话缓存通常仍在真实位置，硬绑 DSH_ROOT 会让「该压没压」这一支无法验证。
const PROJCACHE_DIR = process.env.DSH_PROJCACHE_DIR
  || path.join(DSH_ROOT, 'storages', 'session_projcache', 'sessions');
const CORDIS_PATCH = path.join(DSH_ROOT, 'profiles', 'desktop', 'cordis.patch.yml');
const CTX_WATCH_PATH = path.join(process.env.CTX_OUT_DIR || path.join(ROOT, 'state'), 'dsh-ctx-watch.json');
const CTX_ALERTS_PATH = path.join(process.env.CTX_OUT_DIR || path.join(ROOT, 'state'), 'dsh-ctx-alerts.jsonl');
const CTX_CHECK_MS = 5 * 60_000;
const CTX_WARN_RATIO = 0.92;          // 顶到触发点 92% 还没压 → 该压没压
const CTX_STALE_MS = 2 * 3600_000;    // 两小时内没有成功压缩才判
const CTX_ALERT_KEEP_MS = 7 * 86400_000;
// 2026-12-18 拆出：巡检函数体搬到 scripts/dsh-ctx-watch.mjs（本文件过体量线按域切；阈值常量仍留这里给 spec-gate 量）。
// ctxCheckedAt 节流状态归模块闭包，--ctx-check 一次性入口调 ctxWatch.resetThrottle()。
const ctxWatch = createCtxWatch({
  DSH_ROOT, DSH_WORLD, COMPACTIONS_PATH, PROJCACHE_DIR, CORDIS_PATCH, CTX_WATCH_PATH, CTX_ALERTS_PATH,
  CTX_CHECK_MS, CTX_WARN_RATIO, CTX_STALE_MS, CTX_ALERT_KEEP_MS, log,
});
const { ensureCtxWatch, worldCompactionSegment, loomyPolicyOf } = ctxWatch;

/**
 * 配置重载自检（2026-11-20）。
 *
 * 为什么不用定时任务：老大一句「我电脑要是关了你这定时任务就没用了」——
 * 定时依赖开机时刻，而 DSH 关机后进程也会退。真正可靠的判据与几点钟无关：
 *   · 关机 → DSH 进程消失 → 开机必然重新读配置 → 新值自动生效，根本不用管；
 *   · 不关机 → 只有这里能发现「配置改了、进程没换、所以行为没变」，并挑她空闲时换进程。
 *
 * 判据不用「进程启动时间」：这台机器上 wmic 不在 PATH、powershell 又被安全闸拦，
 * 而且每 5 分钟调一次外部进程太重。改用**进程指纹**，判据反而更硬：
 *   pid 集合变了 ＝ 进程重建过 ＝ 必然读到新配置 → 视为已重载；
 *   pid 没变、配置 mtime 变了 ＝ 改了没重载 → 待重载。
 *
 * 换进程前必须先证明配置能被加载（YAML 可解析 + 触发点合法）：自动动作一旦把 DSH
 * 弄成起不来，就比「没生效」糟得多。校验不过只告警、不动进程。
 */
const RELOAD_STATE_PATH = path.join(ROOT, 'state', 'dsh-reload-state.json');
const RELOAD_PENDING_PATH = path.join(ROOT, 'state', 'dsh-reload-pending.json');
const RELOAD_CHECK_MS = 5 * 60_000;
const RELOAD_IDLE_MIN = 5;            // 自动换进程要求她静默 5 分钟（比手动的 2 分钟更保守）
const RELOAD_QUIET_MS = 3 * 60_000;   // 配置改完先等 3 分钟，避开编辑器保存中途的半成品
const RELOAD_RETRY_MS = 2 * 3600_000; // 同一版本试过一次后，两小时还没换成功才再试
let reloadCheckedAt = 0;

function readJsonOrNull(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

/** 配置内容指纹：用来区分「真改了内容」和「只是被重写了一遍（mtime 变、内容同）」。
 *  为什么必须有这一层（2026-11-20 实测）：这台机器有配置守护会周期性重写
 *  `cordis.patch.yml`，实测 01:38 与 01:43 两次 mtime 变化里内容并未实质改变。
 *  只看 mtime 的话，这种重写会被当成「待重载」，每隔几分钟就换一次 DSH 进程——
 *  那比不生效更糟。 */
function configHash(text) {
  return crypto.createHash('sha1').update(text, 'utf8').digest('hex').slice(0, 16);
}

/** DSH 主进程启动时刻（毫秒）。只在建立基线时调一次：之后靠 pid 集合判重建，
 *  不用每 5 分钟去调外部进程（这台机器 wmic 不在 PATH，powershell 单次约 0.5s）。 */
function dshStartTimeMs() {
  try {
    const out = execFileSync(EXE('powershell'), ['-NoProfile', '-NonInteractive', '-Command',
      "(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue | Sort-Object StartTime | Select-Object -First 1).StartTime.ToUniversalTime().ToString('o')",
    ], { encoding: 'utf8', timeout: 20000, windowsHide: true }).trim();
    const t = Date.parse(out);
    return Number.isFinite(t) ? t : null;
  } catch { return null; }
}

/** 配置能不能被 DSH 加载：返回问题列表，空数组＝没问题。 */
function configProblems() {
  let text = '';
  try { text = fs.readFileSync(CORDIS_PATCH, 'utf8'); } catch { return ['配置文件读不到']; }
  const problems = [];
  // ① 真解析一遍：缩进/引号写坏了，DSH 会整段回落，光看正则是看不出来的
  try {
    const require = createRequire(import.meta.url);
    const yaml = require(path.join(DSH_ROOT, 'profiles', 'desktop', 'node_modules', 'js-yaml'));
    // 2026-11-29 根修：cordis.patch.yml 用着 cordis 私有扩展 !!js，原生 schema 不认识它，
    // 于是从 15:42 起每 5 分钟报一次「YAML 解析失败」，配置永远判成不可重载。校验要查的是缩进引号，
    // 不是 DSH 的私有类型认不认识，所以补上类型再解析。
    // 注意这台机器的 js-yaml 是 5.5.0，API 已换：没有 yaml.Type、没有 yaml.DEFAULT_SCHEMA，
    // 扩展方式是 CORE_SCHEMA.withTags(defineScalarTag(...))。两种写法都留着，换版本不会瞎。
    const jsTagName = 'tag:yaml.org,2002:js';
    const jsTag = typeof yaml.defineScalarTag === 'function'
      ? yaml.defineScalarTag(jsTagName, {
        resolve: (s, isExplicit) => (isExplicit ? String(s) : yaml.NOT_RESOLVED),
        identify: () => false,
      })
      : new yaml.Type(jsTagName, { kind: 'scalar', construct: (d) => String(d) });
    const baseSchema = yaml.CORE_SCHEMA || yaml.DEFAULT_SCHEMA;
    yaml.load(text, { schema: baseSchema.withTags([jsTag]) });
  } catch (e) {
    const msg = String((e && e.message) || e);
    if (!/Cannot find module/.test(msg)) problems.push(`YAML 解析失败：${msg.split('\n')[0].slice(0, 120)}`);
  }
  // ② 关键字段：解析器挪走时这一步仍然管用（两条加载期硬约束）
  const at = text.indexOf('id: world-compaction');
  if (at < 0) problems.push('找不到 world-compaction 配置块');
  else {
    const seg = worldCompactionSegment(text, at);
    // 2026-12-17：整块被 disabled 时这些是「加载期硬约束」，而禁用的插件根本不会加载，
    // 继续按它报错会让 ops 永远判「配置待重载但校验不过」、自动换进程停手（12-15 禁用
    // world-compaction 后一直卡在这里：loomy 档 0.1336 是群聊 140K 口径，天然小于 0.16）。
    const segDisabled = /^\s*disabled:\s*true\s*$/m.test(seg);
    if (!segDisabled) {
      const pol = loomyPolicyOf(seg);
      if (!pol) problems.push('world-compaction 的 loomy-glm 缺 thresholdRatio / defaultContextWindow');
      else {
        if (!(pol.ratio > 0.16)) problems.push(`thresholdRatio ${pol.ratio} 不大于 retainRatio 0.16，加载会被拒`);
        if (!(pol.ratio < 1)) problems.push(`thresholdRatio ${pol.ratio} 必须小于 1`);
        if (!(pol.win > 0)) problems.push('defaultContextWindow 不是正数');
      }
    }
  }
  return problems;
}

function ensureReload(pids) {
  if (Date.now() - reloadCheckedAt < RELOAD_CHECK_MS) return;
  reloadCheckedAt = Date.now();
  try {
    if (!fs.existsSync(CORDIS_PATCH) || !pids.length) return; // DSH 没起时不必管：拉起时自然读新配置
    let cfgText = '';
    try { cfgText = fs.readFileSync(CORDIS_PATCH, 'utf8'); } catch { return; }
    const cfgHash = configHash(cfgText);
    const cfgMtime = fs.statSync(CORDIS_PATCH).mtimeMs;
    const curSet = pids.map(String);
    const pidSig = [...curSet].sort((a, b) => a - b).join(',');
    const st = readJsonOrNull(RELOAD_STATE_PATH) || {};
    const prevSet = Array.isArray(st.pidSet) && st.pidSet.length
      ? st.pidSet.map(String)
      : (st.pidSig ? String(st.pidSig).split(',').filter(Boolean) : []);
    if (!st.pidSig && !prevSet.length) {
      // 基线不能默认「已加载」——那会把「配比比进程新」的真实待重载状态直接掩盖掉
      // （2026-11-20 实测踩到：01:35 重启、01:38 又改了配置，基线却记成已加载）。
      // 用进程启动时刻做上限：比它晚的配置一定没被读过。
      const startMs = dshStartTimeMs();
      const loadedAt = startMs ?? cfgMtime;
      fs.writeFileSync(RELOAD_STATE_PATH, JSON.stringify({
        loadedAt, startMs: startMs ?? null, pidSig, pidSet: curSet, baselineAt: Date.now(),
        loadedHash: cfgMtime <= loadedAt + 1000 ? cfgHash : null,
      }, null, 2));
      log(`配置基线已建立：DSH 启动于 ${startMs ? new Date(startMs).toLocaleString('zh-CN', { hour12: false }) : '未知（保守按已加载）'}，` +
        `配置 mtime ${new Date(cfgMtime).toLocaleString('zh-CN', { hour12: false })}`);
      return;
    }
    // 「进程重建」的判据是**旧进程全部消失且出现全新集合**，不是「集合有变化」。
    // 实测踩点：DSH 常驻 6~7 个进程（渲染/utility），子进程寿命只有几分钟，
    // 拿集合差异判重建会把每一次子进程生灭都当成「刚重启过」，配置永远等不到换。
    const overlap = curSet.some((p) => prevSet.includes(p));
    if (prevSet.length && !overlap) {
      const hadPending = fs.existsSync(RELOAD_PENDING_PATH);
      fs.writeFileSync(RELOAD_STATE_PATH, JSON.stringify({
        loadedAt: Date.now(), startMs: null, pidSig, pidSet: curSet, reloadedAt: Date.now(),
        baselineAt: st.baselineAt ?? null, loadedHash: cfgHash,
      }, null, 2));
      try { fs.unlinkSync(RELOAD_PENDING_PATH); } catch { /* 本来就没有 */ }
      if (hadPending) log(`DSH 主进程已重建（${st.pidSig} → ${pidSig}）→ 新配置已加载，待重载标记清除`);
      return;
    }
    // 内容一个字没变 → 只是被谁重写了一遍（mtime 变了而已），不算待重载。
    // 这一条挡的是「配置守护周期性重写 → 每隔几分钟换一次进程」的自我折腾。
    if (st.loadedHash && st.loadedHash === cfgHash) {
      try { fs.unlinkSync(RELOAD_PENDING_PATH); } catch { /* 没有就算了 */ }
      return;
    }
    // 配置不比进程新 → 已加载，清掉可能残留的标记
    if (cfgMtime <= Number(st.loadedAt || 0) + 1000) {
      try { fs.unlinkSync(RELOAD_PENDING_PATH); } catch { /* 没有就算了 */ }
      return;
    }
    // 配置改了、进程没换 → 待重载
    const ageMs = Date.now() - cfgMtime;
    const pending = {
      at: Date.now(),
      since: cfgMtime,
      ageMin: Math.round(ageMs / 60000),
      pidSig,
      loadedMtime: st.loadedAt || null,
      cfgMtime,
    };
    const problems = configProblems();
    if (problems.length) {
      pending.blocked = problems;
      fs.writeFileSync(RELOAD_PENDING_PATH, JSON.stringify(pending, null, 2));
      log(`⚠️ 配置改了 ${pending.ageMin} 分钟但校验不通过，不自动换进程：${problems.join('；')}`);
      return;
    }
    if (ageMs < RELOAD_QUIET_MS) {
      pending.waitReason = '刚改完，等落定';
      fs.writeFileSync(RELOAD_PENDING_PATH, JSON.stringify(pending, null, 2));
      return;
    }
    const lastAct = Math.max(lastMeaningfulLineMs(), newestSessionMtime());
    const idleMin = lastAct > 0 ? (Date.now() - lastAct) / 60_000 : 999;
    pending.idleMin = Number(idleMin.toFixed(1));
    fs.writeFileSync(RELOAD_PENDING_PATH, JSON.stringify(pending, null, 2));
    if (idleMin < RELOAD_IDLE_MIN) {
      log(`待重载：配置比当前进程新 ${pending.ageMin} 分钟，但她 ${idleMin.toFixed(1)} 分钟前还在动 → 等空闲`);
      return;
    }
    const triedSame = Number(st.autoReloadMtime || 0) > 0 && Math.abs(Number(st.autoReloadMtime) - cfgMtime) < 1000;
    if (triedSame && Date.now() - Number(st.autoReloadAt || 0) < RELOAD_RETRY_MS) return;
    // 先写「计划内」意图：否则消失取证会把这次换进程记成「硬杀」，假警报比不报更糟
    try {
      fs.writeFileSync(INTENT_PATH, JSON.stringify({
        action: 'restart', at: Date.now(), by: 'dsh-guard#config-reload', reason: '配置已改未重载',
      }));
    } catch { /* 写不进也不影响换进程 */ }
    const child = spawn(process.execPath, [
      path.join(ROOT, 'scripts', 'restart-dsh-when-idle.mjs'),
      '--idle-minutes', String(RELOAD_IDLE_MIN), '--timeout-minutes', '40',
    ], { detached: true, stdio: 'ignore', windowsHide: true, cwd: ROOT });
    child.unref();
    fs.writeFileSync(RELOAD_STATE_PATH, JSON.stringify({
      loadedAt: st.loadedAt, startMs: st.startMs ?? null,
      pidSig: prevSet.join(','), pidSet: prevSet,
      autoReloadMtime: cfgMtime, autoReloadAt: Date.now(),
      baselineAt: st.baselineAt ?? null, loadedHash: st.loadedHash ?? null,
    }, null, 2));
    log(`配置已改 ${pending.ageMin} 分钟未重载、已空闲 ${idleMin.toFixed(1)} 分钟 → 已排空闲换进程（子进程 pid ${child.pid}）`);
  } catch (error) {
    log(`配置重载自检失败（忽略）：${error?.message ?? error}`);
  }
}

/**
 * DSH 消失取证（2026-11-20）。
 *
 * 为什么需要：ops 能拦住「先看一眼再停」，但拦不住 `taskkill /IM "DeepSeek Harness.exe"`
 * 和任务管理器 —— 那是进程外的一刀，任何脚本都改不了。所以至少让它「留得下来」：
 * 每次 DSH 消失都落一条记录，区分「计划内换进程（走 ops dsh-restart 会写 intent）」
 * 和「非计划内（硬杀 / 崩溃）」，并记下消失前 5 分钟有没有活动。
 * 这样 ops status 能直接写出「上次是被硬杀的，当时还在生成」，而不是无声无息。
 */
function noteDisappearance() {
  try {
    let intent = null;
    try { intent = JSON.parse(fs.readFileSync(INTENT_PATH, 'utf8')); } catch { /* 没有就是没走过 ops */ }
    // 只认 15 分钟内的意图：dsh-restart 可能在等空闲而挂很久，但超过一刻钟的旧意图不算数，
    // 否则一次计划内重启会让之后两小时内的崩溃全被误标成「计划内」。
    const expected = Boolean(intent && intent.action === 'restart' && Date.now() - Number(intent.at || 0) < 15 * 60_000);
    const logAt = lastMeaningfulLineMs();
    const sessAt = newestSessionMtime();
    const lastAct = Math.max(logAt, sessAt);
    const lastMin = lastAct > 0 ? (Date.now() - lastAct) / 60_000 : null;
    const busyBefore = lastMin != null && lastMin < 5;
    const rec = {
      at: Date.now(),
      expected,
      by: expected ? String(intent.by || 'ops') : null,
      busyBefore,
      lastActivityMinAgo: lastMin == null ? null : Number(lastMin.toFixed(1)),
    };
    // 回执水位快照 + 结果未知判定（纯只读，失败不影响留痕主流程；绝不自动重投）。
    // 价值：崩溃那一刻各会话「已收到但未回执」的窗口被记下来，重启后人工据此对账，
    // 不再靠猜「那一轮发没发出去」——补齐成熟度评估里唯一的真缺口。
    try {
      const social = JSON.parse(fs.readFileSync(SOCIAL_V2_PATH, 'utf8'));
      const snap = snapshotReceipts(social, rec.at);
      const verdict = judgeUnknownOutcome(snap, { at: rec.at });
      rec.receiptSnapshot = {
        sessions: verdict.total,
        unknown: verdict.flagged,   // 每项带 autoReplay:false —— 交人工对账，不自动补
      };
      if (verdict.flagged.length) {
        log(`⚠️ ${verdict.flagged.length} 个会话存在「已收到但未回执」窗口（见退出记录 receiptSnapshot，需人工对账，不会自动补投）`);
      }
    } catch { /* social-v2 缺失/坏/结构变：跳过快照，不影响崩溃留痕 */ }
    fs.appendFileSync(EXITS_PATH, `${JSON.stringify(rec)}\n`);
    log(`DSH 消失：${expected ? `计划内（${rec.by} 发起）` : '非计划内（无 ops 意图 → 硬杀或崩溃）'}`);
    if (busyBefore) log(`⚠️ 消失前 ${rec.lastActivityMinAgo} 分钟还有活动：那一轮很可能被截断`);
    // 2026-12-14 老大要的「退出前快照」：一次崩溃只留一份，落下死前最后一段现场。
    // 只读、只写 state/dsh-death/，不碰 DSH 本体，也不改拉起逻辑；写失败只记日志。
    try {
      const dir = path.join(ROOT, 'state', 'dsh-death');
      fs.mkdirSync(dir, { recursive: true });
      const tail = (f, n) => {
        try {
          const lines = String(fs.readFileSync(f, 'utf8')).split(/\r?\n/).filter(Boolean);
          return lines.slice(-n);
        } catch { return []; }
      };
      const snap = {
        at: rec.at,
        atLocal: new Date(rec.at).toLocaleString('zh-CN'),
        expected,
        busyBefore,
        lastActivityMinAgo: rec.lastActivityMinAgo,
        memoryGuard: (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'state', 'dsh-memory-guard.json'), 'utf8')); } catch { return null; } })(),
        unavailable: tail(path.join(ROOT, 'state', 'dsh-unavailable-snapshot.jsonl'), 3),
        desktopLog: tail('/home/user\\.dsh\\logs\\desktop.log', 60),
        bridgeLog: tail(path.join(ROOT, 'state', 'bridge.log'), 40)
      };
      const f = path.join(dir, `${new Date(rec.at).toISOString().replace(/[:.]/g, '-')}.json`);
      fs.writeFileSync(f, JSON.stringify(snap, null, 2));
      log(`退出前快照：${path.relative(ROOT, f)}`);
    } catch (error) {
      log(`退出前快照写入失败（忽略）：${error?.message ?? error}`);
    }
  } catch (error) {
    log(`消失取证写入失败（忽略）：${error?.message ?? error}`);
  }
}

async function main() {
  // --once 是自检/单轮入口，不参与单实例仲裁（否则在有守护时常驻时会直接被劝退）。
  if (!ONCE) acquireLock();
  log(`守护启动：exe=${DSH_EXE} 间隔=${INTERVAL_MS}ms 防抖=${CONFIRM_ROUNDS}轮${ONCE ? '（--once）' : ''}`);

  let missRounds = 0;
  let lastLaunch = 0;
  // 只在「这一轮消失」记一次，别每 30s 记一条（会把 dsh-exits.jsonl 刷成噪音）。
  let exitNoted = false;
  let lastManualLog = 0;

  for (;;) {
    if (manualMode()) {
      // 手动模式：不扫进程、不补 BOM/补丁、不等窗口、不换进程，更不拉起 DSH。
      // 每 10 分钟留一行心跳，保证 health-watch 的「日志 30 分钟没动」判据不误报。
      if (Date.now() - lastManualLog > 10 * 60_000) {
        log('手动模式：state/dsh-autostart.off 存在 → 不检测、不拉起 DSH（删掉该文件恢复守护）');
        lastManualLog = Date.now();
      }
      if (ONCE) break;
      await new Promise(r => setTimeout(r, INTERVAL_MS));
      continue;
    }
    ensureNoBom();
    ensureRouterPatch();
    ensureCtxWatch();
    const probe = dshProbe();
    const pids = probe.pids;
    if (DRY_LAUNCH) {
      // 不碰真实判定：直接把 launchDsh 这条路过一遍，看前置会不会拦住。
      log('[dry] 跳过「DSH 在不在」判定，直接演练拉起路径');
      launchDsh();
      break;
    }
    if (!probe.ok) {
      // 2026-12-17：探测失败（tasklist 超时/无输出）≠ 进程没了。以前这种情况会被算成
      // 「消失」并触发拉起，导致双实例抢 userData。现在只记一行，不动 missRounds。
      log(`进程探测失败，本轮不计（不确定，missRounds=${missRounds}）：${probe.error}`);
    } else if (pids.length > 0) {
      if (missRounds > 0) log(`DSH 已恢复（${pids.length} 个进程），计数归零`);
      missRounds = 0;
      exitNoted = false;
      ensureWindowShown(pids[0]);
      ensureReload(pids);
      // 2026-12-10 host OOM 止血：内存超阈且空闲时主动换进程（走 restart-dsh-when-idle 安全链路）。
      // 独立脚本、可 --dry-run、可 state/dsh-memory-guard.off 关闭；失败不影响守护主循环。
      try {
        execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'dsh-memory-guard.mjs')], {
          cwd: ROOT, encoding: 'utf8', timeout: 30_000, windowsHide: true, stdio: 'ignore'
        });
      } catch { /* 内存守护失败不影响 DSH 存活检测 */ }
    } else {
      missRounds++;
      log(`未检测到 DSH 进程（第 ${missRounds}/${CONFIRM_ROUNDS} 轮）`);
      if (missRounds >= CONFIRM_ROUNDS) {
        if (!exitNoted) {
          noteDisappearance();
          exitNoted = true;
        }
        const since = Date.now() - lastLaunch;
        if (since < COOLDOWN_MS) {
          log(`距上次拉起仅 ${Math.round(since / 1000)}s，冷却中（需 ${COOLDOWN_MS / 1000}s），跳过`);
        } else {
          // 2026-12-17：拉起前再复核两次（间隔 1.5s）。防抖 2 轮挡不住「连续两轮都超时」，
          // 而多拉一个实例的代价是两个 DSH 抢同一份 userData（cache 拒绝访问 → 新实例退出 →
          // 又被判成消失）。复核只要有任意一次看到进程，就取消本次拉起。
          const first = dshProbe();
          await new Promise((r) => setTimeout(r, 1500));
          const second = dshProbe();
          const recheck = [first, second].find((p) => p.ok && p.pids.length > 0);
          // 最后一道：CIM 复核。tasklist「成功但空」这种情形三态挡不住，CIM 能。
          const cim = cimDshCount();
          if (cim > 0) {
            log(`拉起前 CIM 复核：进程仍在（${cim} 个），取消本次拉起`);
          } else if (recheck) {
            log(`拉起前复核：进程仍在（${recheck.pids.length} 个，pid ${recheck.pids[0]}），取消本次拉起`);
          } else {
            launchDsh();
            lastLaunch = Date.now();
          }
        }
        missRounds = 0;
      }
    }

    if (ONCE) break;
    // 启动观测窗口内用 3 秒粒度；30 秒一轮会把「启动用了多久」糊成半分钟。
    const waitMs = launchAudit && !launchAudit.done && Date.now() - launchAudit.at < 300_000
      ? 3000 : INTERVAL_MS;
    await new Promise(r => setTimeout(r, waitMs));
  }
}

// --ctx-check：只跑一轮上下文巡检就退出，不碰锁、不碰 DSH 进程。
// 用途：① 手工复查告警判据（配 DSH_HOME / CTX_OUT_DIR 指向假数据即可实测）；
//       ② 出事时立刻看当前算出来的结论，不必等 5 分钟一轮。
if (process.argv.includes('--ctx-check')) {
ctxWatch.resetThrottle();
  ensureCtxWatch();
  try { console.log(fs.readFileSync(CTX_WATCH_PATH, 'utf8')); } catch { console.log('没写出快照'); }
  process.exit(0);
}

// --probe-check：只跑进程探测三态，不碰锁、不碰 DSH 进程。
// 用途：改完探测逻辑后一条命令自证「正常时 ok+有 pid、失败时 ok=false 且不会当成消失」。
// 配 DSH_PROBE_FORCE=fail 可强制走失败分支（模拟 tasklist 超时）。
if (process.argv.includes('--probe-check')) {
  const r = dshProbe();
  console.log(JSON.stringify({ ok: r.ok, pids: r.pids, error: r.error ?? null }));
  console.log(r.ok ? `判定：探测成功（${r.pids.length} 个进程）→ 空数组才算消失` : '判定：探测失败（不确定）→ 不计入消失轮次、不拉起');
  process.exit(0);
}

// --reload-check：只跑一轮「配置重载」判定就退出，不碰锁、不碰 DSH 进程。
// 用途：改完配置想立刻知道「它到底会不会被自动换进程」，不必等 5 分钟一轮。
if (process.argv.includes('--reload-check')) {
  reloadCheckedAt = 0;
  const pids = dshPids();
  console.log(`[reload] DSH ${pids.length ? `pid=${pids.join(',')}` : '未运行（未运行时不必重载：拉起即读新配置）'}`);
  ensureReload(pids);
  for (const f of [RELOAD_STATE_PATH, RELOAD_PENDING_PATH]) {
    try { console.log(`${path.basename(f)}: ${fs.readFileSync(f, 'utf8')}`); } catch { /* 没有就不打印 */ }
  }
  process.exit(0);
}

main().catch((e) => {
  log(`主循环异常: ${e?.stack || e}`);
  process.exit(1);
});

