#!/usr/bin/env node
// restart-dsh-when-idle.mjs — 等所有会话空闲后重启 DSH 主进程。
//
// 和 restart-when-idle.mjs（重启**桥接**）不是一回事：这里重启的是 **DSH**。
// 什么时候需要它：改了 src/mcp-snowluma-safe.js 这类 MCP server 文件后，新增/删除的
// 工具要等 DSH 重新连接 MCP 才会出现在模型能看到的工具清单里（文档 DSH_SETUP.md：
// 「MCP 工具没有出现：… 并重启 DSH」）。而 DSH 一没，正在进行的回合会被打断，
// 所以不能直接杀 —— 必须挑所有会话都安静的时候。
//
// **但先别急着跑它**：默认会先做一次「该不该重启」自检（见 preflight 上方注释）。
// 只有 src/mcp-*.js、plugins/**/*.mjs 或 resources/app.asar 比当前 DSH 进程更新时才真的往下走；
// 否则打印理由并 exit 0。改 preset / prefix 不必重启 —— 那是建会话时读的。
// 确实想强杀：加 --force。
//
// 为什么杀掉是安全的：`scripts/dsh-guard.mjs`（常驻，30s 一轮、连续 2 轮确认）
// 发现 DSH 进程消失会尝试拉起。**但别指望它** —— 2026-10-28 实测：守护用
// `spawn(exe)` 启动 DSH 在本环境**静默失败**（Electron 桌面应用必须由外壳打开），
// 守护连拉三次都没起来，机器人哑了整整 3 分钟才人工用快捷方式救回。
// 所以本脚本**自己负责拉起**，用 explorer.exe 打开桌面快捷方式（唯一验证过的方式）。
//
// 用法: node scripts/restart-dsh-when-idle.mjs [--idle-minutes 5] [--timeout-minutes 30]
//       --dry-run 只报告，不动手
//       --diagnose [--window-hours 6]
//                 只诊断不重启：列出最近几小时里「正在把空闲窗口清零」的日志模板，
//                 用来快速定位新的周期噪音（判读见 diagnoseNoise 上方注释）
//       --force   跳过「该不该重启」自检，强制重启
//       --restart-bridge  同一空窗里先重启桥接（改了 src/bridge.js 才需要），再重启 DSH
//       --bridge-only     只换桥接进程，不动 DSH（跳过「该不该重启 DSH」自检）
//       --clear-tiers codearts,bailian
//                 在桥接**死透**的间隙解隔离（顺序见 restartBridgeThenClear 上方注释）
//       --pin-default-model codearts/openpangu-2.0-pro [--pin-effort low]
//                 在「已杀掉、未拉起」的窗口把 profile 的 agent-default-model 钉成这个值
//                 （DSH 启动时读；不趁这个窗口写就会被下一次唤醒改回群聊链头档）
//
// 「空闲」= 下列三者**同时**静默超过 --idle-minutes：
//   1. 每个会话的 lastAiReplyAt（她最后一次真正发言）
//   2. state/bridge.log 的 mtime（桥的一切活动）
//   3. 桥专属 session.v4.jsonl.zstd 的最新 mtime（模型正在生成）
// 只判第 1 条会在「硬独白→标读收尾」这类回合上误判空闲，见 idleMinutes 上方的注释。
import fs from 'node:fs';
import { EXE } from './lib-exe.mjs';
import { pidAlive } from './lib/dsh-proc-identity.mjs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// 2026-12-02：asar 补丁状态判定（规则清单是唯一真源，两个 apply 脚本与本文件共用）。
import { allRuleStatus } from './lib-asar-patches.mjs';
// 2026-12-16：单实例守卫（见 dsh-instance-guard.mjs 文件头）。
import { guardBeforeLaunch } from './dsh-instance-guard.mjs';
// 2026-12-18 拆出：空闲噪音判定与热文件收集搬到独立模块（本文件过体量线，按域切、判据不变）。
import { diagnoseNoise, newestActivityMs } from './dsh-idle-noise.mjs';
import { hotFiles } from './dsh-hot-files.mjs';
// 2026-12-20 拆出：死透窗口同构补丁/守卫清单（顺序/超时/失败不阻塞由直测锁定）。
import { runDeadWindowJobs } from './dsh-restart-scripts.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG_PATH = path.join(ROOT, 'config.json');

const argOf = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const IDLE_MIN = Number(argOf('--idle-minutes', 5));
const TIMEOUT_MIN = Number(argOf('--timeout-minutes', 30));
// 只诊断不重启：列出「正在把空闲窗口清零」的日志模板（找噪音用，见 diagnoseNoise）。
const DIAGNOSE = process.argv.includes('--diagnose');
const DRY = process.argv.includes('--dry-run');
const FORCE = process.argv.includes('--force');
// 单实例锁：补丁守卫 / 人工操作可能在几十秒内挂起多个「空闲重启」（2026-11-18 实测挂了两个），
// 两个同时到点会互相踩 —— 双杀双拉反而可能把 DSH 弄不起来。--force 手动调用允许顶掉旧实例。
const PID_FILE = path.join(ROOT, 'state', 'restart-dsh.pid');
// 2026-11-24 修（缺陷②「--force 会顶掉旧实例」）：
// 旧行为是 --force 直接抢锁覆盖，于是两个实例可能**同时**执行 taskkill+launch，
// 实测后果是「杀了没人拉」。现在 --force 只表示「我愿意接管」，但必须先等旧实例退出：
// 它知道自己在干什么（可能在等空闲、可能在等 HTTP 就绪），30s 内不退才强行接管并留痕。
const FORCE_WAIT_S = 30;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 2026-12-23 补：api() 的 fetch 原先无 AbortController，Node fetch 默认不超时；
// 一旦撞上 /api/socialV2/states 间歇挂起（实测偶发 >2s、极端不回），await 永久阻塞，
// 既进不了 catch 重试、也轮不到 newestActivityMs() 文件信号兜底，整个等待循环冻死。
// 5s 足够覆盖正常 2ms~2.09s 的响应；超时 abort 抛错交回上层 catch 走 10s 重试。
const API_TIMEOUT_MS = 5000;

// pidAlive 已搬到 ./lib/dsh-proc-identity.mjs（Windows 判活的事故说明一并搬过去）。

if (!DRY) {
  try {
    const prev = Number(String(fs.readFileSync(PID_FILE, 'utf8')).trim());
    if (Number.isFinite(prev) && prev > 0 && prev !== process.pid) {
      let alive = pidAlive(prev, EXE);
      if (!alive) {
        console.log(`[restart-dsh] 锁文件里的 pid ${prev} 已退出（死锁残留），接管清理后继续`);
        try { fs.rmSync(PID_FILE, { force: true }); } catch { /* 删不掉也不影响下面写新 pid */ }
      }
      if (alive && !FORCE) {
        console.log(`[restart-dsh] 已有实例在等（pid ${prev}），本进程直接退出（要接管加 --force）`);
        process.exit(0);
      }
      if (alive && FORCE) {
        console.log(`[restart-dsh] --force：先等旧实例 pid ${prev} 退出（最多 ${FORCE_WAIT_S}s），不并肩抢着杀/拉`);
        for (let i = 0; i < FORCE_WAIT_S; i += 1) {
          await sleep(1000);
          // 同样不能用裸 process.kill(pid, 0)：Windows 上死 pid 也可能返回成功，
          // 会把「旧实例已退出」误判成「还在跑」，白等 30 秒再强行接管。
          if (!pidAlive(prev, EXE)) { alive = false; break; }
        }
        if (!alive) console.log('[restart-dsh] 旧实例已自行退出，由本进程接管');
        else console.log(`[restart-dsh] ⚠️ 旧实例 ${prev} ${FORCE_WAIT_S}s 未退，强行接管（若它随后仍在跑，可能双拉，见 state/restart-dsh.log 之外的这条）`);
      }
    }
  } catch { /* 没有 pid 文件＝第一次 */ }
  fs.writeFileSync(PID_FILE, String(process.pid));
  process.on('exit', () => {
    try {
      if (Number(String(fs.readFileSync(PID_FILE, 'utf8')).trim()) === process.pid) fs.rmSync(PID_FILE, { force: true });
    } catch { /* 文件已经不在了 */ }
  });
}
// 可选：在「进程已死、还没拉起」的窗口把部署默认模型钉成指定值。
// 为什么要挂在这里：`agent-default-model` 是 DSH **启动时**读的，而桥接每次唤醒都会
// selectModel 顺手回写全局默认（见 memory/MEMORY.md「selectModel 的全局副作用」）。
// 所以只有这个窗口写进去才不会被下一次唤醒冲掉。
// 用法：--pin-default-model codearts/openpangu-2.0-pro [--pin-effort low]
const PIN_MODEL = argOf('--pin-default-model');
const PIN_EFFORT = argOf('--pin-effort');
// 2026-11-15：改过 src/bridge.js 之后必须重启的是**桥接**进程，跟 DSH 不是一回事
// （见文件头：这里重启的是 DSH）。两个都改过时不该开两个窗口各等一次空闲 ——
// 她一整晚都不给 5 分钟空窗是常态，所以并到同一次里：先桥接，再 DSH。
const BRIDGE_RESTART = process.argv.includes('--restart-bridge');
// 2026-11-15 02:0x 补：只换桥接、不动 DSH。
// 为什么需要单独的开关：preflight 判的是「DSH 该不该重启」（mcp/plugins/asar），
// 而 src/bridge.js 的改动跟 DSH 一点关系都没有 —— 于是「DSH 不需要重启」时会 exit 0，
// 把桥接的重启也一起挡掉了；反过来「等 5 分钟全静默」在她被冷却/重试日志缠住的夜里
// 根本等不到（日志每 2~3 分钟就写一行 [cooldown]/[计划唤醒]，把空闲窗口一直清零）。
// 只换桥接是 ~10 秒的抖一下，不需要那么严格的空窗；DSH 留给 --restart-bridge 那一次。
const BRIDGE_ONLY = process.argv.includes('--bridge-only');
// 在桥接死透的间隙解隔离（为什么必须在这个间隙：见 restartBridgeThenClear 的注释）。
// 用法：--clear-tiers codearts,router
const CLEAR_TIERS = String(argOf('--clear-tiers', '') || '')
  .split(',').map((s) => s.trim()).filter(Boolean);

// 与 dsh-guard.mjs 保持一致：环境变量可覆盖，默认桌面版安装路径。
const DSH_EXE = process.env.DSH_EXE || '/srv/\DSH-Desktop\\DeepSeek Harness.exe';
// 桌面快捷方式：spawn 直接跑 exe 会静默失败，必须由 explorer.exe 打开它。
const DSH_LNK = process.env.DSH_LNK || path.join(os.homedir(), 'Desktop', 'DeepSeek Harness.lnk');
// 唯一启动入口（2026-12-16）：wscript 跑这个 VBS，VBS 内钉死 PSModulePath 再调启动器。
const DSH_VBS = process.env.DSH_VBS || path.join(os.homedir(), '.dsh', 'tools', 'dsh-launch-hidden.vbs');
const PS_51_MODULES = '/home/user\\Documents\\WindowsPowerShell\\Modules;C:\\Program Files\\WindowsPowerShell\\Modules;C:\\WINDOWS\\system32\\WindowsPowerShell\\v1.0\\Modules';
const DSH_IMAGES = ['DeepSeek Harness.exe', 'dsh.exe'];

// ── 拉起权互斥（2026-11-24 修 缺陷①「杀了没人拉」以及随之而来的双拉风险）──────
// 全库有两处会拉起 DSH：本脚本（计划内重启 / DSH 已死时自救）和 dsh-guard（保活）。
// 旧行为：本脚本发现 DSH 已死时只打一句「交给 dsh-guard 拉起即可」然后 exit 1 ——
// 但 guard 在手动模式（state/dsh-autostart.off）下**根本不拉**，这一刻等于没人拉，
// 本轮白屏事故就是只能人工 explorer.exe 打开快捷方式才救回来（见案例
// 20261124-dsh-whitescreen-tree-disposed）。现在改成自己拉，但两边必须互斥：
// 谁先写 state/dsh-launching.json 谁拉，另一个在 TTL 内不再重复拉（过期后照常兜底）。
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
// 自己拉起：explorer.exe 打开桌面快捷方式（spawn 跑 exe 会静默失败，见文件头注释）。
// 2026-11-04 修：execFileSync('explorer.exe', [DSH_LNK]) 在路径含空格时实测报
// Command failed（快捷方式根本没被打开）。改用已实测成功的 PowerShell Start-Process
// + 显式引号参数；仍走 explorer.exe / ShellExecute，不是直接跑 exe。
function launch(reason = '') {
  // 拉起前清一次 credentials 残锁（2026-12-16）。
  // 现场：上一次进程被杀/崩掉后 `.credentials.yaml.lock` 留在盘上（atomic-write 只等 2 秒），
  // 新实例的 `connection`（required）插件写凭据时等锁超时 → `startup failed: 1 required
  // plugin did not activate` → 主窗口黑掉、她在 QQ 那头静默消失。
  // 判定交给 scripts/heal-credentials-lock.mjs。2026-12-17 起分两档：
  //   默认（supervisor 每 8 秒）对「活进程持锁」一律不动，要连扫 3 次才认卡死；
  //   这里是**拉起前**，唯一的读者是马上要起来的 DSH（它只等 32s 就判 FileLockError），
  //   所以带 --startup 走激进档：活锁超 20s 也清。失败不拦拉起。
  //
  // 2026-12-24 挪位：这段原来在这里、**先于**单实例守卫，于是「本来就没打算拉起」的一轮
  // （守卫随后拦住二次拉起）也把活 DSH 的锁按 20s 门槛 rename 掉了。现场证据：
  // 02:10:54 `owner-live-stale pid=41988 age=32s reclaimable=true` → `[renamed]`，
  // 而 pid 41988 从 00:08:25 就没死过；`.credentials.yaml` 的 mtime 停在 01:59:01 不动，
  // 凭据写不进去 → 侧栏余额红。现在改成「确实要拉起」时（守卫放行之后）才清。
  markLaunching('restart-when-idle');
  // 2026-12-16：单实例守卫——已经有一个主实例，就绝不再拉第二个。
  // 为什么放在 markLaunching 之后、真正 spawn 之前：markLaunching 同时挡住 dsh-guard
  // 的重复拉起，这里是最后一道；两道都拦住才谈得上「不抢 credentials 锁」。
  // 现场：机器上同时活过 4 个主进程（26828/11912/33200/35836），
  // atomic-write 只等 2 秒 → connection(required) 超时 → 主窗口黑掉、她在 QQ 静默消失。
  // 要强行再拉（比如眼前那个已经僵死、你想换新的）加 --force-launch。
  try {
    const g = guardBeforeLaunch({ skip: process.argv.includes('--force-launch') });
    if (g.blocked) {
      console.log(`[restart-dsh] 拦住二次拉起：${g.reason}${g.activated ? '，已把已有窗口叫到前台' : '（窗口激活失败，可能最小化了）'}`);
      if (!g.activated) console.log('[restart-dsh] 若那个实例已经僵死（窗口黑屏/无响应），确认后加 --force-launch 再来');
      return true;
    }
    if (g.reason && g.reason !== 'skip' && g.reason !== '没有主实例') {
      console.log(`[restart-dsh] 单实例检查：${g.reason}`);
    }
  } catch (error) {
    console.log(`[restart-dsh] 单实例检查失败（继续拉起）：${String(error?.message ?? error).slice(0, 140)}`);
  }
  // 守卫放行 = 这一轮真的要把 DSH 拉起来，此刻清残锁才有意义（理由见函数开头的挪位说明）。
  try {
    const heal = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'heal-credentials-lock.mjs'), '--apply', '--startup'],
      { encoding: 'utf8', timeout: 15000, windowsHide: true });
    const line = String(heal.stdout || '').trim().split('\n').filter(Boolean).pop() || '';
    if (line) console.log(`[restart-dsh] 启前锁检查：${line.slice(0, 320)}`);
  } catch (error) {
    console.log(`[restart-dsh] 启前锁检查失败（继续拉起）：${String(error?.message ?? error).slice(0, 140)}`);
  }
  // 2026-12-16：改走 wscript + dsh-launch-hidden.vbs。
  // 为什么不再用 explorer.exe 打开 .lnk：.lnk 里是
  //   powershell.exe -File <用户目录>\.dsh\tools\dsh-launch-with-secrets.ps1
  // 而这个 ps1 要用 ConvertTo-SecureString（模块 Microsoft.PowerShell.Security）。
  // 由守护/沙箱进程拉起时，5.1 会继承本进程被改过的 PSModulePath，找不到自带模块，
  // 启动器只弹一个「DSH launcher」错误框就退出 —— 三个进程一个都不起，日志却写「已拉起」。
  // VBS 里把 PSModulePath 钉回 5.1 标准三路径，父进程环境再脏也不影响。
  if (fs.existsSync(DSH_VBS)) {
    try {
      // 2026-12-19 事故：裸 'wscript.exe' 走 PATH，而这个 shell 的 PATH 里没有 System32
      // → spawn ENOENT 以 'error' 事件抛出（try/catch 抓不到）→ 脚本崩在这里，
      // 而 DSH 已经被结束，结果「关掉了却没拉起来」。改用绝对路径 + 监听 error 后走兜底。
      const child = spawn(EXE('wscript.exe'), ['//B', '//NoLogo', DSH_VBS], {
        detached: true, stdio: 'ignore', windowsHide: true,
        env: { ...process.env, PSModulePath: PS_51_MODULES },
      });
      child.on('error', (error) => {
        console.log(`[restart-dsh] 启动器拉不起来（${String(error?.message ?? error).slice(0, 120)}）→ 试快捷方式`);
        try {
          execFileSync(EXE('powershell.exe'), ['-NoProfile', '-Command', `Start-Process -FilePath explorer.exe -ArgumentList '"${DSH_LNK}"'`], {
            encoding: 'utf8', windowsHide: true, timeout: 15000, env: { ...process.env, PSModulePath: PS_51_MODULES },
          });
          console.log('[restart-dsh] 已退回快捷方式拉起');
        } catch (e2) {
          console.log(`[restart-dsh] 快捷方式也失败：${String(e2?.message ?? e2).slice(0, 160)}`);
        }
      });
      child.unref();
      console.log(`[restart-dsh] 已通过启动器拉起${reason ? `（${reason}）` : ''}：${DSH_VBS}`);
      return true;
    } catch (error) {
      console.log(`[restart-dsh] VBS 拉起失败，退回快捷方式：${String(error?.message ?? error).slice(0, 160)}`);
    }
  }
  try {
    const ps = `Start-Process -FilePath explorer.exe -ArgumentList '"${DSH_LNK}"'`;
    execFileSync(EXE('powershell.exe'), ['-NoProfile', '-Command', ps], {
      encoding: 'utf8', windowsHide: true, timeout: 15000
    });
    console.log(`[restart-dsh] 已通过快捷方式拉起${reason ? `（${reason}）` : ''}：${DSH_LNK}`);
    return true;
  } catch (error) {
    console.log(`[restart-dsh] 拉起失败: ${String(error?.message ?? error).slice(0, 200)}`);
    return false;
  }
}
if (!fs.existsSync(DSH_LNK)) {
  console.log(`[restart-dsh] ⚠️ 快捷方式不存在：${DSH_LNK}（用 DSH_LNK 环境变量指定，否则只能靠 dsh-guard 碰运气）`);
}

const cfg = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));
let PORT = cfg.consolePort || 3100;
const TOKEN = cfg.consoleToken || '';
let BASE = `http://127.0.0.1:${PORT}`;

async function api(pathname, method = 'GET') {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE}${pathname}`, {
      method,
      // 2026-11-24 根修：以前这里只带 console-token，POST /api/restart 落到桥接那边
      // 就是 `source=unknown reason=-`，事后翻 restart-audit.jsonl 根本认不出是谁在重启，
      // 只能靠时间猜。凡是能重启桥接的调用方，都必须自报家门。
      headers: {
        'x-console-token': TOKEN,
        'content-type': 'application/json',
        'x-restart-source': 'restart-dsh-when-idle',
        'x-restart-reason': encodeURIComponent('重启 DSH 前先重启桥接，让新代码生效'),
      },
      body: method === 'POST' ? '{}' : undefined,
      signal: ctrl.signal,
    });
    return res.json();
  } finally {
    clearTimeout(timer);
  }
}

// 用 tasklist 判活/取 PID。不用 PowerShell 的 Get-Process：这里要的是「和 dsh-guard
// 同一套判据」（进程是否存在），且 execFileSync 在守护脚本里更省资源。
function dshPids() {
  try {
    const out = execFileSync(EXE('tasklist'), ['/FI', `IMAGENAME eq ${DSH_IMAGES[0]}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true });
    const pids = [];
    for (const line of out.split(/\r?\n/)) {
      const m = /"[^"]+","(\d+)"/.exec(line);
      if (m) pids.push(Number(m[1]));
    }
    return pids;
  } catch {
    return [];
  }
}

// 2026-12-02 空壳事故：explorer.exe 打开 .lnk 后，Windows 有时只冒出一个裸的
// "DeepSeek Harness.exe"（命令行无参数、11MB），它既被 tasklist 算进 dshPids()，
// 又能占住一个监听口骗过 dshHttpPortNow() → 两条等待路径都判「已恢复」，
// 实际 harness 没加载、桥接 settings.describe fetch failed、机器人一直是哑的。
// 真正的主进程命令行必带 --expose-internals 与 profile 路径（见进程 32400）：
//   "...DeepSeek Harness.exe" --expose-internals ...dsh-desktop-host\lib\index.js
//     ...app.asar\dsh /home/user\.dsh\profiles\desktop ...pnpm.mjs ...
// 空壳只有裸 exe。这里只认带完整参数的主进程，作为「真拉起」的硬判据。
function dshMainPids() {
  try {
    const ps = `Get-CimInstance Win32_Process -Filter "Name='${DSH_IMAGES[0]}'" | ` +
      `Where-Object { $_.CommandLine -match '--expose-internals' -and $_.CommandLine -match 'profiles' } | ` +
      `ForEach-Object { $_.ProcessId }`;
    const out = execFileSync(EXE('powershell.exe'), ['-NoProfile', '-Command', ps], {
      encoding: 'utf8', windowsHide: true, timeout: 15000
    });
    const pids = [];
    for (const line of String(out).split(/\r?\n/)) {
      const m = /(\d+)/.exec(line.trim());
      if (m) pids.push(Number(m[1]));
    }
    return pids;
  } catch {
    return [];
  }
}

// ── DSH 控制台端口漂移自适应（2026-11-04 补）────────────────────────────
// DSH 每次启动端口都漂移（62851→61164→57850→61706…），config.consolePort 会过期，
// 导致空闲探测连不上、脚本卡死。这里按 DSH 进程 PID 枚举其监听口并探 /api/（DSH 根路径
// 无 handler → 404 但服务在线），自动跟随到真实端口——与桥的 resolveDshApiPort 思路一致。
function listeningPortsOfPids(pids) {
  try {
    const out = execFileSync(EXE('netstat'), ['-ano'], { encoding: 'utf8', windowsHide: true });
    const ports = new Set();
    const numericPids = pids.map(Number); // 2026-11-04 修：dshPids() 返回字符串，
    // 原来用 pids.includes(Number(...)) 恒为 false → 端口发现从来没生效过。
    for (const line of out.split(/\r?\n/)) {
      if (!/LISTENING/i.test(line)) continue;
      // netstat 实际行： TCP  127.0.0.1:57131  0.0.0.0:0  LISTENING  40608
      // 旧正则只写了 3 列（把 PID 当第 3 列），一次都没命中过 → 判活恒失败（2026-11-04 二次修正）。
      const m = /^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line);
      if (m && numericPids.includes(Number(m[2]))) ports.add(Number(m[1]));
    }
    return [...ports];
  } catch {
    return [];
  }
}
// 判「这个口是不是 DSH 控制台」。两个调用方（probePort / discoverDshPort）共用一份判据，
// 免得一边判网关是控制台、另一边认得出来，两套标准打架。
//
// 2026-12-23 修三处（审查 aaa7ecf3 的两条发现 + 现场实证）：
//  ① 探的必须是**真正要用的 endpoint**。原来探 `/api/` 太宽——桥接自己（src/bridge.js pid 36660）
//     在 3100 回 404/200，于是 config.consolePort 一过期成桥接的口就被判「控制台在 3100」，
//     之后每轮 /api/socialV2/states 挂满 15s（现场 31 行日志里 15 行「读状态失败」）。
//  ② 401/403 要看 body 排除 DSH 自带的 OpenAI 兼容网关（8326）：网关回
//     {"error":{"message":"Missing or invalid API key","type":"authentication_error"}}，
//     控制台回空体/纯文本。只认 200 的话端口漂移永远发现不了（控制台 50994 不带票就是 401）。
//  ③ 超时器必须一直活到 body 读完。旧代码 `await fetch` 后立刻 clearTimeout，接着
//     `await res.text()` 就再没有超时保护——服务器不回 body 时这里永久挂住，
//     discoverDshPort 卡死，脚本进不到主循环（审查 aaa7ecf3 第 2 条）。
//     now finally 里才清，abort 能打断 res.text()。
async function isConsolePort(port, timeoutMs = 1500) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/socialV2/states`, { signal: ctrl.signal });
    if (res.ok) return true;
    if (res.status !== 401 && res.status !== 403) return false;
    const body = await res.text().catch(() => '');
    return !/authentication_error|Missing or invalid API key/.test(body);
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}
async function probePort(port) {
  return (await isConsolePort(port)) ? port : null;
}
async function discoverDshPort() {
  // 这里是「按 PID 找端口」，判据交给 isConsolePort（同一份标准）。
  for (const p of listeningPortsOfPids(startPids)) {
    if (await isConsolePort(p)) return p;
  }
  return null;
}
// 判活专用：拿「当前」DSH 进程的监听口做 HTTP 探活（不能用 startPids，重启后旧 PID 全死了）。
// 2026-11-04 事故：explorer 拉起失败后仍会短暂冒出一个 DeepSeek Harness.exe 然后退出，
// 旧逻辑只看到「有新 PID」就立刻宣布恢复 → 机器人哑了 3 分钟。
// 2026-11-14 修：旧逻辑把「/api/ 回 401/403」当"真 API 口"，但 8326 那路本地网关
// （DSH 自己 spawned 的、必须带 API key）也回 401，于是日志天天报错端口。
// 强判据换成 GET /v1/models 返回 200 且 body 是标准模型列表 —— 只有 DSH 自己的
// 网关才这样答。401 口降级为"进程活着"的兜底证据，不再当成结论端口。
// 2026-11-17：旧判据认 body 里出现 `loomy-*` 模型名，Loomy 两档摘除后手选框只剩 hw-*，
// 这个特征整体消失 → 活着的 DSH 会被判成「没起来」、重启脚本一路等到超时。
// 改用与 scripts/dsh-port-watchdog.mjs 的 isDshApiPortStrict 同口径：
// 200 + `object:"list"` + data 数组，与具体模型名彻底解耦。
async function dshHttpPortNow() {
  const ports = listeningPortsOfPids(dshPids());
  let alive = null;
  for (const p of ports) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 1500);
      const res = await fetch(`http://127.0.0.1:${p}/v1/models`, { signal: ctrl.signal });
      const body = res.ok ? await res.text() : '';
      clearTimeout(t);
      if (res.ok) {
        try {
          const js = JSON.parse(body);
          if (js && js.object === 'list' && Array.isArray(js.data)) return p; // DSH 真网关
        } catch { /* 非 JSON，不算 */ }
      }
    } catch { /* 下一个 */ }
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 1200);
      const res = await fetch(`http://127.0.0.1:${p}/api/`, { signal: ctrl.signal });
      clearTimeout(t);
      if (res.status === 401 || res.status === 403 || res.status === 404) alive ??= p;
    } catch { /* 下一个 */ }
  }
  return alive;
}

// ── 桥接重启 + 死亡间隙清隔离（2026-11-15）────────────────────────────
// 为什么「清隔离」非得赶在桥接死透的那一小段里做：
//   saveModelChainState() 是**整份写回**（tmp+rename），写的不是磁盘上的旧值，而是
//   进程内存里的隔离表。而她还在说话时，recordTierOutcome → scheduleTierHealthSave
//   最多每 30 秒就会落一次盘 —— 所以「先 clear、再等空闲重启」几乎必然白清：
//   清完的半分钟里，老进程把自己内存里那份隔离原封不动写回去。
//   /api/restart 的退出路径只 saveState/saveSocialV2State，**不写模型链状态**，
//   于是桥接一死、daemon 还没拉起的这几秒，状态文件没人抢 —— clear 才留得住。
// 时序实测：POST 后 ~0.5s 退出，daemon 间隔 BASE_DELAY_MS=5s 拉起。
// 因此「发现进程没了」到「clear 写完」（各 ≈0.3~0.6s）必须赶在 5s 里，轮询用 500ms。
// （sleep 已在文件顶部锁块处定义，全局复用。）

/** 桥接子进程 PID。tasklist 只给镜像名（daemon 和它拉起的桥都是 node.exe），
 *  只能问命令行；命令行里带 bridge.js 且不带 bridge-daemon 的就是桥本体。 */
function bridgePids() {
  try {
    const ps = "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | "
      + "Where-Object { $_.CommandLine -match 'bridge\\.js' -and $_.CommandLine -notmatch 'bridge-daemon' } | "
      + 'ForEach-Object { $_.ProcessId }';
    const out = execFileSync(EXE('powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8', windowsHide: true, timeout: 20000
    });
    return String(out).split(/\s+/).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  } catch {
    return [];
  }
}

/** 读状态文件里的隔离键（只读，用来验证 clear 有没有被覆盖回去）。 */
function quarantinedTiersNow() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'state', 'model-chain-state.json'), 'utf8'));
    return [...Object.keys(raw?.quarantine || {}), ...Object.keys(raw?.providerQuarantine || {}).map((p) => `provider:${p}`)];
  } catch {
    return [];
  }
}

/** 桥接还活着吗：以控制台接口能否应答为准。
 *  为什么不以 PID 为准：PID 要靠 PowerShell 取命令行（daemon 与桥都是 node.exe，tasklist
 *  分不开），而那条命令行里的引号/正则一旦被转义坏掉，就会把「活着」误判成「死了」——
 *  紧接着的 clear 便是在活进程身上做，白清。用接口探活没有这层转义风险。 */
async function bridgeAlive() {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 2000);
  try {
    const states = await api('/api/socialV2/states');
    return !!states?.conversations;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

async function restartBridgeThenClear() {
  const before = bridgePids();
  console.log(`[restart-dsh] 先重启桥接（当前 PID ${before.join(',') || '未找到'}）`
    + `${CLEAR_TIERS.length ? `，并在它死透的间隙清隔离：${CLEAR_TIERS.join(', ')}` : ''}`);
  try {
    await api('/api/restart', 'POST');
  } catch (error) {
    // 调不通就地收手：既没杀掉它，也不清隔离（清了会被它内存覆盖）。
    // 返回 true 让 DSH 该重启照样重启，桥接退回「下次它自己重启才生效」。
    console.log(`[restart-dsh] ⚠ 调 /api/restart 失败：${String(error?.message ?? error).slice(0, 200)}`);
    console.log('[restart-dsh]   桥接这轮不重启，接下来的 DSH 重启照常进行');
    return true;
  }

  // ① 等旧进程真消失（/api/restart 内部延迟 500ms 才 exit）
  const t0 = Date.now();
  let died = false;
  while (Date.now() - t0 < 20000) {
    if (!(await bridgeAlive())) { died = true; break; }
    await sleep(400);
  }
  if (!died) {
    // 20 秒都没死：可能锁定在收尾里。不清隔离（会白清），等它自己下一次重启。
    console.log(`[restart-dsh] ⚠ 20 秒内没看到桥接退出（PID ${bridgePids().join(',')} 仍在）→ 跳过清隔离`);
  } else {
    console.log(`[restart-dsh] 桥接已退出（用时 ${((Date.now() - t0) / 1000).toFixed(1)}s），此刻状态文件无人抢写`);
    for (const target of CLEAR_TIERS) {
      try {
        const out = execFileSync(process.execPath, [
          path.join(ROOT, 'scripts', 'model-chain-tiers.mjs'), 'clear', target, '--no-restart'
        ], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
        for (const line of String(out).trim().split('\n').filter(Boolean)) console.log(`[restart-dsh]   ${line}`);
      } catch (error) {
        console.log(`[restart-dsh]   ✗ clear ${target} 失败：${String(error?.message ?? error).slice(0, 200)}`);
      }
    }
  }

  // ② 等控制台回来（daemon 5s 后拉起；再给它 90s 把端口和 WS 都挂上）
  const t1 = Date.now();
  let back = false;
  while (Date.now() - t1 < 90000) {
    try {
      const states = await api('/api/socialV2/states');
      if (states?.conversations) { back = true; break; }
    } catch { /* 还没起来 */ }
    await sleep(2000);
  }
  if (!back) {
    console.log('[restart-dsh] ✗ 90 秒内桥接控制台没回来 —— 需要人看一下（daemon 是否还活着）');
    return false;
  }
  console.log(`[restart-dsh] 桥接已回来（PID ${bridgePids().join(',') || '?'}，用时 ${((Date.now() - t1) / 1000).toFixed(1)}s），`
    + `新代码已加载`);

  // ③ 验证 clear 没被新进程覆盖回去（它启动时读的就是刚清过的文件）
  if (CLEAR_TIERS.length) {
    const left = quarantinedTiersNow().filter((t) => CLEAR_TIERS.some((c) => t === c || t === `provider:${c}` || t.startsWith(`${c}/`)));
    if (left.length) {
      console.log(`[restart-dsh] ⚠ 隔离又出现了：${left.join(', ')}（说明新进程读到的是清之前的快照，需要手工再清一次）`);
      return false;
    }
    console.log(`[restart-dsh] ✓ 隔离已清干净（${CLEAR_TIERS.join(', ')} 均不在隔离表里）`);
  }
  return true;
}

function idleMinutes(conversations) {
  const now = Date.now();
  let min = Infinity;
  for (const c of conversations) {
    const t = Number(c.lastAiReplyAt || 0);
    const gap = t > 0 ? (now - t) / 60000 : Infinity;
    if (gap < min) min = gap;
  }
  return min;
}

// ── 「这次到底该不该重启」自检（2026-11-14 补）──────────────────────────────
// 起因：上一轮把「让新 prefix 生效」也当成需要重启，白等了一个重启窗口。实测之后
// 才看清边界 —— DSH 里只有三类东西是**启动时拉一次、之后不再读**的：
//   A. src/mcp-*.js：MCP server 由 DSH spawn，tools/list 在连上时拉一次
//   B. plugins 下的 .mjs/.js：cordis 插件在启动时加载
//   C. resources/app.asar 本体：patch-dsh-asar-*.mjs 打进去的包内插件代码
// 其余（agent-presets 的 prefix、表情/工具说明书、人格文案）都是**建会话时**读的，
// 改完下一个新会话自动生效，重启纯属白杀 —— 还会打断正在跑的回合。
// 判据：上述热文件的 mtime 是否**晚于当前 DSH 进程的启动时刻**。
//   · 没有晚于 → 打印理由并 exit 0（要强杀加 --force）
//   · 读不到启动时刻（PowerShell 不可用等）→ 不敢拦，照旧往下走，只打一行提示
// 注意 plugins 的热文件**不在顶层**（实测 plugins/*.mjs 一个都没有，全在
// plugins/qq-agent-presets/ 下），所以必须递归 —— 只 glob 一层会永远报「不需要重启」，
// 等于把自检写成了一句谎话。

// ── asar 补丁状态（2026-12-02）──────────────────────────────────────────────
// 为什么把 asar 从 hotFiles 里拿出来单独判：
//   原来的判据是「app.asar 的 mtime 比 DSH 进程启动时刻新 → 需要重启」。
//   这条判据**看不见补丁是否还在**，于是有两种静默失效：
//     ① DSH 升级覆盖了 app.asar（mtime 变新）→ 判「需要重启」→ 重启前把补丁打回去 →
//        这条路是通的；但 mtime 只在「文件被换过」时变，打补丁本身不改 mtime 语义。
//     ② 补丁因任何原因没打上（升级后自检判「不需要重启」，因为 asar 比进程旧）→
//        补丁永远打不上 → DSH 继续回写部署默认模型 → 家会话默认模型被冲成非法档。
//        现场 2026-12-02：两个 asar 补丁都是「官方原样」，而 app.asar 的 mtime（11-24）
//        比 DSH 进程启动（12-01 20:02）旧 → 旧自检判「不需要重启」→ 补丁没机会补上。
// 现在改成直接问「补丁在不在」：读 asar 里那两个条目、按片段组判定 patched/official/mixed。
// mixed（上游改写了这段代码）→ 明确报出来让人处理，不猜、不自动改。
function asarPatchStatus() {
  const asar = process.env.DSH_ASAR || '/srv/\DSH-Desktop\\resources\\app.asar';
  try {
    if (!fs.existsSync(asar)) return { ok: false, reason: '没有 app.asar（没装桌面版）', items: [] };
    const items = allRuleStatus(asar);
    return { ok: true, items };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e).slice(0, 160), items: [] };
  }
}

// 进程启动时刻：tasklist 不给，只能问 PowerShell。StartTime 是本地时间，
// ToFileTimeUtc() 转回 FILETIME（1601 起的 100ns 计数），再换成 epoch 毫秒。
// 多进程时取**最早**那个（DSH 一次会起好几个同镜像的进程，主进程最早）。
function dshStartedAtMs(pids) {
  try {
    const ps = `$p = Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue; `
      + 'if ($p) { ($p | Sort-Object StartTime | Select-Object -First 1).StartTime.ToFileTimeUtc() }';
    const out = execFileSync(EXE('powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8', windowsHide: true, timeout: 15000
    });
    const ft = Number(String(out).replace(/\D/g, ''));
    if (!Number.isFinite(ft) || ft <= 0) return null;
    return ft / 10000 - 11644473600000; // FILETIME → epoch ms
  } catch {
    return null;
  }
}

const fmtTime = (ms) => new Date(ms).toLocaleString('zh-CN', { hour12: false });
// 1s 容差：进程启动和文件写入可能落在同一秒里，不给容差会把自己吓一跳。
const START_SLACK_MS = 1000;

function preflight(pids) {
  const startedAt = dshStartedAtMs(pids);
  const hot = hotFiles();
  // asar 补丁状态是**独立判据**：补丁不在 → 必须重启（打完才生效），
  // 与「有没有文件比进程新」无关。
  const aps = asarPatchStatus();
  const patchMissing = aps.ok ? aps.items.filter((i) => i.state !== 'patched') : [];
  const patchMixed = aps.ok ? aps.items.filter((i) => i.state === 'mixed') : [];
  if (startedAt == null) {
    console.log('[restart-dsh] 自检：读不到 DSH 进程启动时刻（PowerShell 不可用？）→ 无法判断，照旧往下走');
    return true;
  }
  // 2026-12-11：host 子进程 V8 OOM 崩掉后，Electron 外壳 5 个进程仍活着，窗口白屏。
  // 只看「有没有文件晚于进程启动」会回「不需要重启」，于是白屏僵持 27 分钟没人拉。
  // 判据：有 DSH 进程却没有任何 127.0.0.1 监听端口 = host 已崩或卡死 → 直接要求重启。
  try {
    if (pids.length > 0 && listeningPortsOfPids(pids).length === 0) {
      console.log('[restart-dsh] 自检：DSH 进程在，但没有任何监听端口（host 已崩/窗口白屏）→ 跳过文件自检，直接重启');
      return true;
    }
  } catch { /* 探测失败就按老逻辑走，不误判 */ }
  const newer = hot.filter((h) => h.m > startedAt + START_SLACK_MS);
  const latest = hot[0];
  if (newer.length === 0 && patchMissing.length === 0) {
    const latestDesc = latest
      ? `${fmtTime(latest.m)}（${path.relative(ROOT, latest.p)}）`
      : '（一个都没找到）';
    console.log(`[restart-dsh] 自检：DSH 启动于 ${fmtTime(startedAt)}；热文件最新改动 ${latestDesc}，` +
      `没有一个晚于启动 → 不需要重启`);
    if (aps.ok) console.log(`[restart-dsh] asar 补丁：${aps.items.map((i) => `${i.id}=${i.state}`).join(' ')} → 补丁在位，无需重启`);
    console.log('[restart-dsh] preset / prefix / 表情与工具说明书 是「建会话时」读的，改它们不必重启；'
      + '真要强杀加 --force');
    if (!FORCE) return false;
    console.log('[restart-dsh] --force 已指定 → 忽略自检结论，继续重启');
    return true;
  }
  if (newer.length === 0 && patchMissing.length > 0) {
    console.log(`[restart-dsh] 自检：热文件都没有晚于进程启动，但 **asar 补丁不在位** → 需要重启（打完才生效）`);
    for (const i of patchMissing) console.log(`[restart-dsh]     ${i.id} = ${i.state}（${i.state === 'mixed' ? '上游改写了这段代码，需人工确认' : '补丁缺失'}）`);
    return true;
  }
  console.log(`[restart-dsh] 自检：${newer.length} 个热文件晚于进程启动（${fmtTime(startedAt)}）→ 确实需要重启`);
  for (const h of newer.slice(0, 6)) console.log(`[restart-dsh]     ${fmtTime(h.m)}  ${path.relative(ROOT, h.p)}`);
  if (newer.length > 6) console.log(`[restart-dsh]     …另有 ${newer.length - 6} 个`);
  return true;
}

const startPids = dshPids();
// --diagnose：只报告「空闲判定卡在谁身上」，不重启（DSH 在不在都能跑，随时可用）。
if (DIAGNOSE) {
  diagnoseNoise({ windowHours: Number(argOf('--window-hours', 6)) || 6 });
  process.exit(0);
}
if (startPids.length === 0) {
  // 缺陷①修（2026-11-24）：旧行为只打一句「交给 dsh-guard 拉起即可」就 exit 1，
  // 但本文件开头自己就写着「spawn(exe) 在本环境静默失败，别指望 guard」，而且
  // guard 在手动模式（state/dsh-autostart.off）下压根不拉 → 这一刻等于没人拉。
  // 现在自己拉；已有人在拉（标记新鲜）就让路，避免双拉。
  const age = launchMarkAgeMs();
  if (age < LAUNCH_MARK_TTL_MS) {
    console.log(`[restart-dsh] DSH 不在跑，但 ${(age / 1000).toFixed(0)}s 前已有人拉起（state/dsh-launching.json）→ 让路，本脚本退出`);
    process.exit(0);
  }
  if (DRY) {
    console.log('[restart-dsh] dry-run：DSH 不在跑，真跑时本脚本会自己拉起（不再指望 guard）');
    process.exit(0);
  }
  console.log('[restart-dsh] DSH 不在跑 → 本脚本自己拉起（guard 在手动模式下不拉，不能干等它）');
  launch('DSH 已死，自救');
  // 判据与下面的重启路径一致：连续两轮都看到 PID 且 HTTP 端口探得通才算真恢复。
  const waitUntil = Date.now() + 180000;
  let attempts = 1;
  let stable = 0;
  while (Date.now() < waitUntil) {
    await sleep(10000);
    const revived = dshMainPids();
    const httpPort = revived.length ? await dshHttpPortNow() : null;
    stable = revived.length && httpPort ? stable + 1 : 0;
    if (stable >= 2) {
      // 2026-12-02：只认带 --expose-internals+profile 的主进程，空壳不算。
      console.log(`[restart-dsh] DSH 已拉起（第 ${attempts} 次尝试），主进程 ${revived.join(',')}，HTTP 端口 ${httpPort}`);
      process.exit(0);
    }
    if (stable === 0 && !revived.length && attempts < 3) { attempts += 1; launch(`第 ${attempts} 次重试`); }
  }
  console.log('[restart-dsh] 3 分钟内没等到 DSH 稳定在线，请人工用桌面快捷方式启动，并看 state/dsh-guard.log');
  process.exit(3);
}
// 自检放在端口发现**之前**：省得先花几百毫秒探端口，最后发现根本不该重启。
// --bridge-only 跳过：这套自检判的全是「DSH 该不该重启」，跟桥接无关（见 BRIDGE_ONLY 注释）。
if (BRIDGE_ONLY) {
  console.log('[restart-dsh] --bridge-only：跳过「该不该重启 DSH」自检（只换桥接进程）');
} else if (!preflight(startPids)) {
  process.exit(0);
}
// DSH 控制台端口漂移自适应：默认端口连不上就按 PID 枚举监听口跟随，避免脚本卡死。
if (!(await probePort(PORT))) {
  const found = await discoverDshPort();
  if (found && found !== PORT) {
    PORT = found;
    BASE = `http://127.0.0.1:${PORT}`;
    console.log(`[restart-dsh] 控制台端口漂移，自动跟随到 ${PORT}（config.consolePort=${cfg.consolePort || '未设'} 已过期）`);
  }
}
console.log(`[restart-dsh] 当前 DSH 进程 ${startPids.join(',')}；控制台端口 ${PORT}；等待空闲 ${IDLE_MIN} 分钟（上限 ${TIMEOUT_MIN} 分钟）${DRY ? '｜dry-run' : ''}`);

const deadline = Date.now() + TIMEOUT_MIN * 60000;
let httpFails = 0; // 连续读状态失败次数（见下面降级分支）
while (Date.now() < deadline) {
  let states;
  try {
    states = await api('/api/socialV2/states');
    httpFails = 0;
  } catch (error) {
    httpFails += 1;
    // 2026-12-23 降级：控制台这个口要鉴权（config.consoleToken 会随 DSH 重启失效），
    // 读不到就 return 401 unauthorized → res.json() 抛「Unexpected token 'u'」。
    // 旧逻辑一律 continue 重试，于是「等空闲」永远判不出来（现场 31 行里 15 行读状态失败，
    // 每一轮还白挂一个 API 超时）。lastAiReplyAt 只是补充证据，主证据是文件信号
    // （bridge.log 的有意义行 + 会话文件字节增长），所以连错 3 次就降级成只吃文件信号。
    if (httpFails < 3) {
      console.log('[restart-dsh] 读状态失败:', error?.message, '｜10s 后重试');
      await new Promise((r) => setTimeout(r, 10000));
      continue;
    }
    if (httpFails === 3) {
      console.log('[restart-dsh] ⚠️ 连续 3 次读不到控制台状态（', error?.message, '）→ 降级：只用文件信号判空闲（bridge.log + 会话增长）');
    }
    states = null;
  }
  const convs = states?.conversations || [];
  const act = newestActivityMs();
  const idle = convs.length ? Math.min(idleMinutes(convs), act.gapMin) : act.gapMin;
  const desc = convs.map((c) => {
    const t = Number(c.lastAiReplyAt || 0);
    return `${c.key}:${t > 0 ? ((Date.now() - t) / 60000).toFixed(1) + '分' : '-'}`;
  }).join(' ') || '（读不到控制台状态，按文件信号判）';
  const actDesc = Number.isFinite(act.gapMin) ? `${act.gapMin.toFixed(1)}分` : '-';
  if (idle >= IDLE_MIN) {
    console.log(`[restart-dsh] 已空闲 ${idle.toFixed(1)} 分钟（发言 ${desc}｜最近写入 ${actDesc}）→ 结束 DSH 进程，随后用桌面快捷方式自行拉起`);
    if (DRY) { console.log('[restart-dsh] dry-run，跳过'); process.exit(0); }
    // ── 同一空窗里先重启桥接（2026-11-15 新增，--restart-bridge）────────────────
    // 为什么必须跟 DSH 重启挤在同一个空窗：改 src/bridge.js 要重启**桥接**进程才生效，
    // 而「清隔离」必须在桥接**死透的那一小段**里做，否则被它内存状态覆盖回去：
    //   · saveModelChainState() 是整份写回（tmp+rename），写的是**内存里**的隔离表；
    //   · 健康层每 30s 最多落盘一次，她还在说话时几乎必然会触发一次；
    //   · 所以「先 clear 再等空闲重启」＝大概率白清（本次 01:2x 就差这么干过）。
    // 而 /api/restart 的退出路径只 saveState/saveSocialV2State，**不写模型链状态**
    // （见 bridge.js 里 /api/restart 分支），于是桥接一死，状态文件就没人抢了。
    // 顺序：POST 重启 → 等子进程消失 → clear → 等控制台回来 → 再动 DSH。
    let bridgeOk = true;
    if (BRIDGE_RESTART) {
      bridgeOk = await restartBridgeThenClear();
      if (!bridgeOk) {
        console.log('[restart-dsh] ✗ 桥接没能回来 → 放弃这次的 DSH 重启（不要再叠一个故障，先看日志）');
        process.exit(3);
      }
    }
      if (!bridgeOk) process.exit(3);
      if (BRIDGE_ONLY) {
        if (!BRIDGE_RESTART) console.log('[restart-dsh] --bridge-only 没配 --restart-bridge，等于什么都没做');
        else console.log('[restart-dsh] --bridge-only：桥接已换新进程，DSH 不动'
          + '（app.asar 的两处补丁要等下次 --restart-bridge 或手工重启才加载，与本次故障无关）');
        process.exit(0);
      }
      for (const pid of startPids) {
      try {
        execFileSync(EXE('taskkill'), ['/PID', String(pid), '/F'], { encoding: 'utf8', windowsHide: true });
        console.log(`[restart-dsh] 已结束 PID ${pid}`);
      } catch (error) {
        console.log(`[restart-dsh] 结束 PID ${pid} 失败: ${String(error?.message ?? error).slice(0, 200)}`);
      }
    }
    // DSH 死透窗口 pre 组：登记清理 / 摘多余会话 / 清遗留 watch / cookie / profile 守卫 /
    // world-qq / 运行态注入补丁。清单（顺序、参数、超时、失败不阻塞）见 dsh-restart-scripts.mjs，直测锁定。
    runDeadWindowJobs({ ROOT, group: 'pre' });
    // 同一时机补齐「凭据写锁」这条线的两个缺口（2026-12-14）：
    // ① 清一次可能残留的 .credentials.yaml.lock —— 这个脚本平时就是"空闲换进程"的主力，
    //    但它拉起 DSH 前从来没扫过锁，锁是死的就直接白屏给用户看；
    // ② 校验 app.asar 里的 atomic-write 补丁还在不在 —— 桌面端自动更新会整包换掉
    //    app.asar，补丁静默消失（12-13 18:55 就这么丢过一次），表现就是"几天后又开始白屏"。
    //    两步都幂等、都不阻塞：补丁 unknown（上游改版）只告警，别把启动拦下来。
    try {
      const sweep = execFileSync(EXE('powershell.exe'), [
        '-NoProfile', '-ExecutionPolicy', 'Bypass',
        '-File', path.join(os.homedir(), '.dsh', 'tools', 'dsh-lock-sweep.ps1')
      ], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
      for (const line of String(sweep).trim().split('\n').filter(Boolean)) console.log(`[restart-dsh]   ${line}`);
    } catch (error) {
      console.log(`[restart-dsh] 凭据锁清扫跳过：${String(error?.message ?? error).slice(0, 160)}`);
    }
    try {
      const patchDir = path.join(os.homedir(), '.dsh', 'tools', 'dsh-asar-patch');
      const st = execFileSync(process.env.PYTHON || 'python', ['patch.py'], {
        cwd: patchDir, encoding: 'utf8', windowsHide: true, timeout: 30000
      });
      const text = String(st);
      if (text.includes('fully patched')) {
        console.log('[restart-dsh]   asar 锁补丁：fully patched');
      } else {
        console.log('[restart-dsh] ⚠️ asar 锁补丁不在位（本体更新覆盖了？）——先跑 extract-current.py 再 build-bodies-v2.py 再 patch.py --apply');
        for (const line of text.trim().split('\n').filter((l) => l.startsWith('main') || l.startsWith('module') || l.startsWith('STATUS'))) {
          console.log(`[restart-dsh]   ${line}`);
        }
      }
    } catch (error) {
      console.log(`[restart-dsh] asar 锁补丁检查跳过：${String(error?.message ?? error).slice(0, 160)}`);
    }
    // post 组：相册→QQ / 模型名窗口 / 复读熔断 / pet-watch surface / asar 默认模型+推理档 / 华为黑名单。
    // （两个 asar 补丁原为孤儿脚本，2026-12-02 并进重启流程；进程已死、asar 无占用，自带备份回滚。）
    runDeadWindowJobs({ ROOT, group: 'post' });
    // 同一窗口钉部署默认模型：进程已死（文件没人抢写）、还没拉起（DSH 尚未读配置），
    // 是唯一「写进去就稳」的时机。必须排在上面的 profile 守卫之后 —— 守卫会从快照
    // 补写 cordis.patch.yml，先钉会被它盖掉。失败不阻塞重启。
    if (PIN_MODEL) {
      const slash = PIN_MODEL.indexOf('/');
      if (slash <= 0 || slash === PIN_MODEL.length - 1) {
        console.log(`[restart-dsh] --pin-default-model 格式应为 provider/model，收到 ${JSON.stringify(PIN_MODEL)}，跳过`);
      } else {
        const args = [
          path.join(ROOT, 'scripts', 'pin-dsh-default-model.mjs'),
          '--provider', PIN_MODEL.slice(0, slash),
          '--model', PIN_MODEL.slice(slash + 1),
        ];
        if (PIN_EFFORT !== undefined) args.push('--effort', PIN_EFFORT);
        try {
          const pinned = execFileSync(process.execPath, args, {
            encoding: 'utf8', windowsHide: true, timeout: 20000
          });
          for (const line of String(pinned).trim().split('\n').filter(Boolean)) console.log(line);
        } catch (error) {
          console.log(`[restart-dsh] 钉默认模型失败：${String(error?.message ?? error).slice(0, 200)}`);
        }
      }
    }
    await new Promise((r) => setTimeout(r, 3000));
    launch();
    // 等它起来：拉起后进程 PID 必然与旧的不同。前两次失败就再拉一次，
    // 别像 dsh-guard 那样干等 —— 那是机器人哑着的 3 分钟。
    // 2026-11-04 修：必须「连续两轮」都有新 PID **且** HTTP 端口探得通，才算真恢复；
    // 只看到瞬时 PID 就宣布成功，正是这次 DSH 哑掉几分钟的误报根因。
    const waitUntil = Date.now() + 180000;
    let attempts = 1;
    let stable = 0;
    while (Date.now() < waitUntil) {
      await new Promise((r) => setTimeout(r, 10000));
      const revived = dshMainPids().filter((p) => !startPids.includes(p));
      const httpPort = revived.length ? await dshHttpPortNow() : null;
      stable = revived.length && httpPort ? stable + 1 : 0;
      if (stable >= 2) {
        // 2026-12-02：dshMainPids 只认带完整参数的主进程，空壳不再误报「已恢复」。
        console.log(`[restart-dsh] DSH 已恢复（第 ${attempts} 次拉起后），新主进程 ${revived.join(',')}，HTTP 端口 ${httpPort}`);
        process.exit(0);
      }
      // 只有「完全没起来」才重试拉起；进程已在但端口未就绪时别重复启动。
      if (stable === 0 && !revived.length && attempts < 3) { attempts += 1; launch(); }
    }
    console.log('[restart-dsh] 3 分钟内没等到 DSH 稳定在线，请人工用桌面快捷方式启动，并看 state/dsh-guard.log');
    process.exit(3);
  }
  console.log(`[restart-dsh] 忙碌中（最短空闲 ${Number.isFinite(idle) ? idle.toFixed(1) : '-'} 分）｜发言 ${desc}｜最近写入 ${actDesc}｜20s 后再看`);
  await new Promise((r) => setTimeout(r, 20000));
}
console.log('[restart-dsh] 等待超时，未重启');
// 超时只丢一句「没等到」，人就只能靠猜，下一手往往就是 --force（把正在跑的回合硬切断）。
// 所以在退出前自动跑一次诊断，直接指出「谁在把空闲窗口清零」，不用再手敲 --diagnose。
console.log('[restart-dsh] 自动诊断（同 --diagnose），看是谁在清零空闲窗口：\n');
diagnoseNoise({ windowHours: Math.max(1, Math.ceil(TIMEOUT_MIN / 60)) });
process.exit(2);
