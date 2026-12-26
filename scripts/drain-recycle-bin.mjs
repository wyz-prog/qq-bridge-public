#!/usr/bin/env node
// drain-recycle-bin.mjs — 把回收站积压「分块删干净」，专治本机这种量级（325 万项 / 111 GB）。
//
// 为什么不用现成手段（2026-12-22 实测）：
//   · Clear-RecycleBin -DriveLetter D：走 Shell 逐条 IPC，19 分钟零进度，放弃。
//   · rd /s /q 整目录：进程在半途被系统掐掉（0xC0000142），也没删成。
// 所以改成：自己分批（默认 2000 个/批）删，每批写完进度文件；进程随时挂掉，下次接着来。
//
// 安全边界：只删 $I（索引）及其成对的 $R（实体）；解析不了的一律跳过；
//   目录本身不删，不碰 $Recycle.Bin 根，不碰其它 SID。
// 用法：node scripts/drain-recycle-bin.mjs [--batch=2000] [--maxMinutes=600] [--dry]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const num = (k, d) => {
  const a = args.find((x) => x.startsWith('--' + k + '='));
  return a ? Math.max(0, Number(a.split('=')[1]) || d) : d;
};
const BATCH = num('batch', 2000);
const MAX_MIN = num('maxMinutes', 600);
// 2026-12-23 默认并发 16 → 64：本机 360（wsctrl11.exe）+ Defender 实时保护都在扫 $Recycle.Bin，
// 每个文件的 open/unlink 都要排队等扫描。实测 16 路并发只有 1~5 条/秒，把并发拉满让等待重叠。
const CONC = Math.max(1, Math.min(64, num('concurrency', 64)));
const DRY = args.includes('--dry');
const NO_BULK = args.includes('--no-bulk');   // 兜底开关：批量通道出问题时用 --no-bulk 退回逐条
const ROOT = path.dirname(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w):/, '$1:')));
const PROGRESS = path.join(ROOT, 'state', 'rb-drain-progress.json');
// 2026-12-23 加（用户点名「别再空转」）：按盘的扫描游标。
// 真实现场：D 盘 200 万个 $I 里，再生来源那一段删完之后，队头是一大片「用户自己删的」$I。
// 每批都从目录开头取 2 万个，判完全部跳过 → 下一批又取同样这 2 万个 → 批号在涨、deleted 不动，
// 后面的可再生 $I 永远轮不到（实测批 175 命中 315/20000、批 177 命中 299/20000）。
// 现在记住「这一盘上一批扫到的最后一个条目名」，下批从它后面接着扫，走到目录尾就绕回开头；
// 绕回一圈一条都没命中就判这一盘「走完了」，本轮不再碰它（下次任务触发时清零重来）。
const CURSOR_FILE = path.join(ROOT, 'state', 'rb-cursor.json');
function loadCursors() {
  try { return JSON.parse(fs.readFileSync(CURSOR_FILE, 'utf8')) || {}; } catch { return {}; }
}
function saveCursors(c) {
  try { fs.mkdirSync(path.dirname(CURSOR_FILE), { recursive: true }); fs.writeFileSync(CURSOR_FILE, JSON.stringify(c)); } catch { /* 游标丢了只影响效率，不影响正确性 */ }
}
// 2026-12-22 加探针：提权任务的进程命令行在普通权限下读不到（WMI 返回空），
// 之前「任务 State=Running 但零日志零进程」只能靠猜。探针每步落盘，外部看文件就知道走到哪一步。
const PROBE = path.join(ROOT, 'state', 'rb-drain-probe.json');
const LOG = path.join(ROOT, 'state', 'rb-drain.log');

const me = os.userInfo().username;
const t0 = Date.now();
let deleted = 0, bytes = 0, batches = 0, failed = 0;
function probe(step, extra = {}) {
  try {
    fs.writeFileSync(PROBE, JSON.stringify({
      at: new Date().toISOString(), step, conc: CONC, batch: BATCH,
      batches, deleted, failed, mbFreed: Number((bytes / 1048576).toFixed(1)),
      elapsedSec: Math.round((Date.now() - t0) / 1000), pid: process.pid, ...extra,
    }));
  } catch { /* best effort，探针不能拖垮排水 */ }
}
// 进主流程前先落一条 boot：以后「任务起来了但日志没写」时，看这条有没有就能分清
// 是「node 没起来」还是「起来了卡在扫盘」，不用再靠猜。
// 2026-12-22 改：boot 挪到单实例锁之后落盘——否则第二个实例一启动就把正在干活那个的探针覆盖掉。

function log(m) {
  const line = `${new Date().toISOString()} ${m}`;
  try { fs.appendFileSync(LOG, line + '\n'); } catch { /* best effort */ }
  console.log(line);
}

// 2026-12-22 加单实例锁：`schtasks /end` 只掐掉 cmd 壳，node 会变孤儿继续跑。
// 实测 20 分钟里堆出 6 个实例，互相抢同一批 $I（对方删掉的自己复核不到，白计一堆失败），
// 还把 CPU/IO 抢光。任务本身的 IgnoreNew 管不住孤儿，所以锁必须写在脚本里。
const LOCK = path.join(ROOT, 'state', 'rb-drain.lock');
// 2026-12-23 加「卡死自愈」阈值：进程活着但探针心跳 STUCK_MS 没动 = 卡在系统调用里，
// 由下一个实例把它杀掉接手（现场见 state/rb-drain-stuck.jsonl）。默认 10 分钟，可用 DRAIN_STUCK_MS 调。
const STUCK_MS = Math.max(60_000, Number(process.env.DRAIN_STUCK_MS) || 600_000);
const STUCK_LOG = path.join(ROOT, 'state', 'rb-drain-stuck.jsonl');
function readProbeFile() {
  try { return JSON.parse(fs.readFileSync(PROBE, 'utf8')); } catch { return null; }
}

// 2026-12-23 修（真事故）：19:20 那次实例卡在同步系统调用里，连 45 分钟的 maxMinutes 都没机会生效，
// 任务又是 IgnoreNew —— 后面每次触发都被「已有实例在跑」挡掉，排水静默死了 9 小时（日志里只有
// 19:20 的「开始」、没有「结束」，下一条「开始」已经是次日 12:29）。脚本自己判不了自己的卡死，
// 所以另起一个看门进程：父进程探针 DRAIN_WATCHDOG_STALE_MS（默认 10 分钟）没动就 taskkill 掉它。
// 用法：排水启动时 spawn 自己带 --watchdog=<pid>，该分支只看门、不碰回收站、也不抢锁。
const WATCHDOG_ARG = args.find((a) => a.startsWith('--watchdog='));
if (WATCHDOG_ARG) {
  const target = Number(WATCHDOG_ARG.split('=')[1]);
  const staleMs = Math.max(120_000, Number(process.env.DRAIN_WATCHDOG_STALE_MS) || 600_000);
  const S = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const alive = (pid) => {
    try {
      const r = spawnSync(path.join(S, 'tasklist.exe'), ['/fi', `PID eq ${pid}`, '/fo', 'csv', '/nh'],
        { encoding: 'utf8', timeout: 8000, windowsHide: true });
      return classifyTasklist(r, pid);
    } catch { return null; }
  };
  const tick = () => {
    const a = alive(target);
    if (a === false) process.exit(0);   // 明确已死才退出看门；true/null（仍活或未知）等下一轮再判
    const p = readProbeFile();
    const beat = p && p.at ? Date.now() - Date.parse(p.at) : Infinity;
    if (beat > staleMs) {
      try { fs.appendFileSync(STUCK_LOG, JSON.stringify({ at: new Date().toISOString(), pid: target, killedBy: 'watchdog', staleSec: Math.round(beat / 1000), step: p ? p.step : null }) + '\n'); } catch { /* best effort */ }
      spawnSync(path.join(S, 'taskkill.exe'), ['/F', '/PID', String(target)], { windowsHide: true, timeout: 15000 });
      process.exit(0);
    }
  };
  setInterval(tick, 30_000);
  tick();
  await new Promise(() => { /* 看门进程常驻到目标退出 */ });
}

function startWatchdog() {
  if (process.env.DRAIN_NO_WATCHDOG === '1') return;
  try {
    const child = spawn(process.execPath, [...process.argv.slice(1), `--watchdog=${process.pid}`], {
      detached: true, stdio: 'ignore', windowsHide: true,
    });
    child.unref();
    // 看得见的证据：看门有没有起来必须落一行，否则「没人收尸」这次事故永远查不到。
    log(`看门进程已起：盯 pid=${process.pid}`);
  } catch (e) { log(`看门进程起不来：${e && e.message}`); /* 起不来就退回「靠下一次触发的锁判活」 */ }
}
// 2026-12-23 关键修正：`process.kill(pid, 0)` 在 Windows 上会把「已经终止但句柄还没释放」的
// 僵尸进程判成活着（实测锁里 pid=39640，CPU 停在 0.33s、CommandLine 空、tasklist 查不到，
// 于是每个新实例都回「另一个实例在跑」直接退出 —— 排水就是这么静默停摆两小时的，不是扫盘慢）。
// 所以存活判据改用 tasklist 真查，查不到就算死。
// 走绝对路径：裸 tasklist/taskkill 依赖 PATH，换台机器或 PATH 被精简就 ENOENT（check-bare-exe 拦的正是这个）。
const SYS32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const sysExe = (name) => path.join(SYS32, `${name}.exe`);

// 三态纯判定：spawnSync 结果 + pid → true(明确活)/false(明确死)/null(未知)。与 spawn 解耦，便于桩测。
// 保守原则：判活不确定时保留锁、让位，宁可多拦一次也不放第二个实例双开抢删
// （社区 proper-lockfile2 / @osdlc/file-lock 同口径）。
function classifyTasklist(r, pid) {
  if (!r || r.error) return null;            // 命令没查成（ENOENT/ETIMEDOUT/抛错）→ 未知
  if (r.status !== 0) return null;            // tasklist 非 0 退出：结论不可信 → 未知
  const out = String(r.stdout || '');
  if (/^INFO:/i.test(out.trim())) return null; // 「没有运行的任务匹配」：权限/口径不清 → 未知
  return new RegExp(`"${pid}"|,\\s*${pid}\\s*,`).test(out);
}
function pidAliveReal(pid) {
  let r;
  try {
    r = spawnSync(sysExe('tasklist'), ['/fi', `PID eq ${pid}`, '/fo', 'csv', '/nh'],
      { encoding: 'utf8', timeout: 8000, windowsHide: true });
  } catch { return null; }
  return classifyTasklist(r, pid);
}
// 2026-12-23 修（真事故）：普通权限的 tasklist 看不见提权进程，会回「没有运行的任务匹配」，
// 于是每次到点触发都判「锁主人已死」→ 清锁重抢 → 双开打架（实测 14152 conc=16 与 37152 conc=64 同删一批，
// 折算速率被拖到 5~6 条/秒）。现在再加一条免权限的活证据：探针里 pid 相同且心跳新鲜（≤90s）就算活着。
const PROBE_FRESH_MS = 90000;
function probeFreshFor(pid) {
  const p = readProbeFile();
  return Boolean(p && Number(p.pid) === Number(pid) && p.at && Date.now() - Date.parse(p.at) <= PROBE_FRESH_MS);
}
// 三态透传：探针新鲜=活；否则透传 pidAliveReal 的 true/false/null（null=未知，不能排除持有）。
function holderAlive(pid) {
  if (probeFreshFor(pid)) return true;
  return pidAliveReal(pid);
}
function takeLock() {
  // 2026-12-23 修（真事故）：实测同时有 8 个排水实例在跑 —— schtasks /end 杀不掉自我重启出来的孤儿，
  // 每个实例都往同一个探针里写自己的 pid，锁里的 pid 与探针 pid 对不上就被判「已死」→ 清锁重抢 → 越抢越多，
  // 每个只跑 1~8 条/秒，加起来还不如一个快的。现在先看探针：90 秒内有人心跳就一律退出，不看 pid、不看锁。
  // 自我重启出来的子进程（DRAIN_REEXEC=1）例外，否则会把自己爹的 boot 心跳当别人。
  if (process.env.DRAIN_REEXEC !== '1') {
    const p0 = readProbeFile();
    if (p0 && p0.at && Date.now() - Date.parse(p0.at) <= PROBE_FRESH_MS
      && Number(p0.pid) !== process.pid && Number(p0.pid) !== process.ppid) {
      log(`探针 ${Math.round((Date.now() - Date.parse(p0.at)) / 1000)}s 前还有实例在跑（pid=${p0.pid}，step=${p0.step}）→ 本次退出，不叠加实例`);
      return false;
    }
  }
  for (let i = 0; i < 2; i += 1) {
    try {
      const fd = fs.openSync(LOCK, 'wx');
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      fs.closeSync(fd);
      return true;
    } catch (e) {
      // 2026-12-23 修（真事故）：非 EEXIST 的失败一律 `return true` 继续干活 —— 实测普通权限进程
      // 撞上提权实例留下的锁（openSync 报 EPERM）时会绕开锁直接开跑，两个实例同时删同一批。
      // 现在先看锁里的人在不在：在且心跳新鲜就退出，不在才按无锁继续。
      if (e.code !== 'EEXIST') {
        let holder2 = null;
        try { holder2 = JSON.parse(fs.readFileSync(LOCK, 'utf8')); } catch { /* 读不到就当没锁 */ }
        const pid2 = holder2 && Number(holder2.pid);
        const a2 = pid2 && pid2 !== process.pid ? holderAlive(pid2) : false;
        if (a2 !== false) {
          // true=活着 / null=未知：不能排除持有，保守让位退出，不绕开锁开跑（防双开抢删同一批）
          const p2 = readProbeFile();
          const fresh = p2 && Number(p2.pid) === pid2 && p2.at && Date.now() - Date.parse(p2.at) <= STUCK_MS;
          log(`锁文件写不了（${e.code}），锁里 pid=${pid2} ${a2 === null ? '状态未知' : '活着'}${fresh ? '且心跳新鲜' : ''} → 本次退出让位，不跟它抢`);
          return false;
        }
        log(`锁文件写不了（${e.code}）且锁里没有活实例 → 按无锁继续（避免整条链被一个坏锁卡死）`);
        return true;
      }
      let holder = null;
      try { holder = JSON.parse(fs.readFileSync(LOCK, 'utf8')); } catch { /* 空/坏文件按死锁处理 */ }
      const pid = holder && Number(holder.pid);
      const lockAgeMs = holder && holder.at ? Date.now() - Date.parse(holder.at) : Infinity;
      let alive = false;
      if (pid && pid !== process.pid) alive = holderAlive(pid);
      if (alive) {
        // 活着但心跳停了（实测 pid 39640 CPU 0.33s、主线程 Executive 等 I/O 十几分钟）也算卡死，
        // 否则整条排水链靠「等它」永远等不到头。探针被别人覆盖过（pid 不同）就退回去看锁的年龄。
        const p = readProbeFile();
        const probeAgeMs = p && p.at ? Date.now() - Date.parse(p.at) : Infinity;
        const samePid = p && Number(p.pid) === pid;
        const beatMs = samePid ? probeAgeMs : lockAgeMs;
        if (beatMs <= STUCK_MS) {
          log(`另一个实例在跑（pid=${pid}，起于 ${holder.at}，心跳 ${Math.round((beatMs || 0) / 1000)}s 前），本次直接退出，不抢它的活`);
          return false;
        }
        log(`旧实例 pid=${pid} 心跳停了 ${Math.round(beatMs / 1000)}s（step=${p ? p.step : '无探针'}），按卡死处理：杀掉接手`);
        try {
          fs.appendFileSync(STUCK_LOG, JSON.stringify({
            at: new Date().toISOString(), pid, step: p ? p.step : null, probeAt: p ? p.at : null,
            staleSec: Number.isFinite(beatMs) ? Math.round(beatMs / 1000) : null,
            scanned: p ? p.scanned : null, elapsedSec: p ? p.elapsedSec : null, by: process.pid,
          }) + '\n');
        } catch { /* best effort */ }
        const k = spawnSync(sysExe('taskkill'), ['/F', '/PID', String(pid)], { timeout: 15000, windowsHide: true, encoding: 'utf8' });
        log(`taskkill ${pid} → error=${k.error ? (k.error.code || k.error.message) : '-'} status=${k.status} ${String(k.stdout || k.stderr || '').trim().slice(0, 120)}`);
        // kill 后复核：只有明确已死（复核 === false）才删锁重抢；仍活或未知 → 保留旧锁、本次退出让位，
        // 避免 taskkill 失败/超时后旧进程还活着却失锁，第二个实例接手双开抢删同一批。
        const still = holderAlive(pid);
        if (still === false) {
          log(`taskkill ${pid} 已确认退出，清锁重抢`);
          try { fs.unlinkSync(LOCK); } catch { /* ignore */ }
          continue;   // 再抢一次锁，抢到就自己干
        }
        log(`taskkill ${pid} 后未确认退出（alive=${String(still)}），保留旧锁，本次退出让位，不抢它的活`);
        return false;
      }
      // 走到这里：锁里的 pid 已经不在（含僵尸/被强杀）→ 清掉锁重抢
      if (pid) log(`锁里 pid=${pid} 已不在（僵尸或被强杀），清掉旧锁重抢`);
      try { fs.unlinkSync(LOCK); } catch { /* ignore */ }
    }
  }
  return true;
}
// --selftest 只跑自检、不碰回收站，不能被正在干活的实例挡住（否则 CI 会随机失败）。
if (!args.includes('--selftest') && !takeLock()) process.exit(0);
function releaseLock() {
  try {
    if (JSON.parse(fs.readFileSync(LOCK, 'utf8')).pid === process.pid) fs.unlinkSync(LOCK);
  } catch { /* ignore */ }
}
process.on('exit', releaseLock);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { releaseLock(); process.exit(0); });
probe('boot');
// 看门进程必须在真正干活之前起来，否则卡在第一个同步调用里就没人收尸。
// 2026-12-23 挪到「自我重启之后」（原来在这里调，父进程 spawn 的看门盯的是父进程，
// 父进程交接完就退出，看门随即 exit —— 等于没看；实测 15:38→15:53 那段真实长卡
// 15 分钟没心跳、CPU 还在涨，看门一次都没动，stuck 账本空）。

// 2026-12-22 修：原来遍历 A–Z 所有盘符。本机挂着网络盘/空光驱时，
// `fs.existsSync('/srv/\$Recycle.Bin')` 这种调用会卡在 SMB 超时上（同步调用没有超时参数），
// 结果就是「任务 Running、node 在跑、但日志一行都不写」——今天两次都被这个坑误判成进程死了。
// 回收站只可能出现在固定盘上，默认只扫 C、D，要加盘用 DRAIN_DRIVES=E, F。
function sidDirs() {
  const out = [];
  // 2026-12-23 默认顺序改成 D 在前：D 盘积压 205 万个 $I（且 $R 全没了 → 走索引直删快路），
  // C 盘那 7.8 千条带着 $R 实体、要 curl cmd 通道，实测被杀毒拖到 29 分钟才走 900 条。
  // 先干 D 才能让真正的大头跑起来，C 排在后面照样会清。
  const letters = (process.env.DRAIN_DRIVES || 'DC').replace(/[^A-Za-z]/g, '').toUpperCase();
  for (const letter of letters) {
    const rb = `${letter}:\\$Recycle.Bin`;
    try {
      if (!fs.existsSync(rb)) continue;
      for (const e of fs.readdirSync(rb, { withFileTypes: true })) {
        if (!e.isDirectory() || !/^S-1-5-/.test(e.name)) continue;
        out.push(path.join(rb, e.name));
      }
    } catch { /* 别的 SID 读不了就算了 */ }
  }
  return out;
}

// 2026-12-22 补（用户要「清空后别占着，但以后得照样自动清」）：
// 这条提权任务没法停/开——`schtasks /change /disable` 普通权限直接 Access denied，
// 停了之后普通权限的盯梢也开不回来，等于埋一个「某天静默停死」的坑（上次断 10 天就是这么来的）。
// 所以改成「空仓秒退」：每次触发先用增量读探一下有没有 $I，没有就 1 秒内走人，不扫全盘、不写日志噪声。
// 有东西才干活，量再大也只取到一批就走，不再把几百万条名字一次读进内存。
function hasAnyIndex(dir) {
  let dh;
  try { dh = fs.opendirSync(dir); } catch { return false; }
  try {
    let e;
    while ((e = dh.readSync()) !== null) if (e.name.startsWith('$I')) return true;
  } catch { /* 读到一半没权限：当没有 */ } finally {
    try { dh.closeSync(); } catch { /* ignore */ }
  }
  return false;
}

// 只取前 limit 个 $I（顺序不保证，反正删完下一轮还会来取）
// 2026-12-23 加心跳（用户点名「启动阶段卡死自报」）：D 盘回收站有 412 万条目、其中 205 万个 $I，
// 纯扫一趟实测 46 秒起、赶上杀毒过滤驱动能卡到十几分钟。旧代码这一整段不落盘，
// 外面只能看到 step=start 一动不动，分不清「在慢慢扫」还是「真挂死」。
// 现在每看 2000 条回一次心跳（probe 写的是 scanned 进度），心跳不动 = 真卡。
// 2026-12-23 加游标支持（第 4 个参数 startAfter）：跳过上次扫过的条目，从它后面接着取。
// startAfter 在这一趟里没碰到（已被删掉 / 它本来就是最后一个）→ 说明已经到目录尾，
// 由调用方决定是否绕回开头重扫。扫到哪一条记在 lastScanInfo 里供调用方落游标。
let lastScanInfo = { last: null, reachedEnd: true };
function takeIndexes(dir, limit, onProgress, startAfter) {
  const out = [];
  let dh;
  try { dh = fs.opendirSync(dir); } catch { lastScanInfo = { last: null, reachedEnd: true }; return out; }
  let seen = 0;
  let last = null;
  let skipping = !!startAfter;
  try {
    let e;
    while (out.length < limit && (e = dh.readSync()) !== null) {
      seen += 1;
      last = e.name;
      if (skipping) {
        // 碰到上一批的锚点就停下跳过，锚点本身已经处理过了
        if (e.name === startAfter) skipping = false;
        continue;
      }
      if (e.name.startsWith('$I')) out.push(e.name);
      if (onProgress && seen % 2000 === 0) onProgress(seen, out.length);
    }
  } catch { /* 中途失败：拿到多少算多少 */ } finally {
    try { dh.closeSync(); } catch { /* ignore */ }
  }
  if (onProgress) onProgress(seen, out.length);
  lastScanInfo = { last, reachedEnd: skipping, scanned: seen };
  return out;
}

// 2026-12-22 加：只清「可再生来源」，用户自己的文件一概不碰。
// 用户口径是「回收站里不是我自己删的东西你都可以删」，所以按 $I 里记的原路径筛。
// 判定口径（关键）：进了回收站的东西**本来就已经被删掉了**，清掉它不会破坏任何在用的东西，
// 唯一的代价是「不能还原」。所以要护住的只有用户自己的文件；程序自己的数据目录（仓库状态、
// 镜像、依赖、缓存、临时、日志）都算可再生。抽样 300 条实测：只写 mirrors/node_modules/... 时命中 91%，
// 再加上 qq-bridge / agent-data / .dsh / .workbuddy 后基本覆盖（漏下的都是用户文档类）。
// 2026-12-23 修（审查 279a387/d4cd24f 指出）：原来把 `\Temp\` `\tmp\` `\logs?\` 当通用片段，
// 只要路径里带这几个字就判可再生 —— `<盘>:\资料\tmp\合同.docx`、`%USERPROFILE%\Documents\logs\x.txt`
// 这类用户文件会被当成垃圾清掉（回收站里就再也找不回来）。现在通用片段只在确定属于我们的根下才算：
// 我们自己的目录整棵可再生；临时目录只认 %LOCALAPPDATA%\Temp 与盘根 Temp\tmp；git 内部对象可再生。
// 宁可少清，也不碰用户自己的东西。
const REGEN_RE = new RegExp([
  '\\\\agent-data\\\\', '\\\\qq-bridge\\\\', '\\\\.dsh\\\\', '\\\\.workbuddy\\\\',
  '\\\\.codebuddy\\\\', '\\\\.mnemon\\\\', '\\\\oss-public\\\\',
  // ↑ 2026-12-24 实测.data-driven：这两个 Agent 程序目录与 oss-public 合起来占被跳过条目的 55%，
  //   且同一文件被反复删上百次（热重建的临时物）。微软 AppData 那两类故意不加（可能含 Edge 收藏/密码）。
  '\\\\node_modules\\\\', '\\\\.cache\\\\',
  '\\\\AppData\\\\Local\\\\Temp\\\\',
  '^[A-Za-z]:\\\\Temp\\\\', '^[A-Za-z]:\\\\tmp\\\\',
  '\\\\\\.git\\\\',
].join('|'), 'i');

// 2026-12-24 加 --all：一次性清空回收站（连用户自己删的也删），只在显式传 --all 时生效，
// 日常触发不带它、仍走上面的白名单。口径来源：用户原话「清理了吧」（针对积压里自己删的部分）。
// 安全边界不变：$R 实体确认处理完才收 $I；失败计入 failed 把索引留到下轮。
const ALL = args.includes('--all');
// 「这条该删吗」只有一处口径：同步快路与异步快路都走它，避免两处谓词各改一半。
const isHit = (p) => ALL || REGEN_RE.test(p);

// 读 $I 头拿原路径与原始大小（v2 格式：8B 版本 + 8B size + 8B 删除时间 + 4B 路径字符数 + UTF-16LE 路径）
function readIndexMeta(dir, name) {
  let fd;
  try {
    fd = fs.openSync(path.join(dir, name), 'r');
    const head = Buffer.alloc(4096);
    const n = fs.readSync(fd, head, 0, 4096, 0);
    if (n < 28) return null;
    if (head.readBigUInt64LE(0) !== 2n) return null;
    const size = Number(head.readBigUInt64LE(8));
    const chars = head.readUInt32LE(24);
    if (!chars || 28 + chars * 2 > n) return null;
    let end = 28 + chars * 2;
    while (end > 28 && head.readUInt16LE(end - 2) === 0) end -= 2;
    return { p: head.subarray(28, end).toString('utf16le'), size };
  } catch { return null; } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
  }
}

// 一次 cmd 调用删一批：社区实测 del / rmdir 比「每个文件一次 unlink」快一到两个数量级
// （20,000 个小文件 rd /s /q 4.6 秒；逐条 unlink 还要每条被杀毒扫一遍）。
// 只用来删已经确认「可再生」的路径，不做通配、不删目录本身。
function bulkDelete(list, { recursive = false } = {}) {
  // 2026-12-22 修（真凶）：原来按「120 条一组」拼，注释写的是「稳在 32 KB 上限内」——
  // 那是 CreateProcess 的上限，cmd.exe 自己的上限是 8191 字符。回收站里的绝对路径约 80 字符，
  // 120 条拼出来 10,212 字符（实测），cmd 直接回「命令行太长」，整组一条都没删，
  // 而 del 的退出码被当成成功，日志里只剩「批量通道仍有 300 个没删掉」+ 每条「找不到」。
  // 现在改成按「拼出来的长度」切组，上限 7000 字符，另留 120 条/组的安全上限。
  const MAX_CHARS = 7000;
  const MAX_ITEMS = 120;
  const verb = recursive ? 'rmdir /s /q' : 'del /f /q';
  let done = 0;
  const chunks = [];
  let cur = [];
  let curLen = 0;
  for (const p of list) {
    const cost = p.length + 4;            // 两个引号 + 一个空格 + 余量
    if (cur.length && (curLen + cost > MAX_CHARS || cur.length >= MAX_ITEMS)) {
      chunks.push(cur); cur = []; curLen = 0;
    }
    cur.push(p); curLen += cost;
  }
  if (cur.length) chunks.push(cur);
  for (const chunk of chunks) {
    // 审查发现（279a387c，高）：Node 在 Windows 上会给含引号的参数再转义成 \"…\"，
    // cmd.exe 不认反斜杠转义 → del 收到被拆碎的路径，整批删不掉。必须 verbatim 方式整串传。
    const line = `/c ${verb} ${chunk.map((p) => `"${p}"`).join(' ')}`;
    // 2026-12-22 修（卡死）：spawnSync 没有超时，实测被一个删不动的 $R 实体拖住——
    // node 的 CPU 停在 0.8s 不动、子 cmd 挂着不退，整个排水进程「Running 但零进度」。
    // 火绒逐文件扫描 + $R 里可能挂着失效的重解析点，都可能让 del 长时间不返回。
    // 加 60 秒超时：超时就杀掉子进程、这一组记失败、继续下一组，绝不整体冻住。
    const r = spawnSync(process.env.ComSpec || 'cmd.exe', [line], {
      windowsVerbatimArguments: true, windowsHide: true, encoding: 'utf8', timeout: 60000,
    });
    if (r.error && r.error.code === 'ETIMEDOUT' && !bulkTimedOut) {
      bulkTimedOut = true;
      log(`批量删除超时（60s）被杀掉 组内${chunk.length}条 样例=${chunk[0]} —— 这组下轮再试，不拖住整轮`);
    }
    // del/rmdir 对「已经不在了」返回非 0，这不算失败；真实结果下面用 existsSync 复核
    if (r.status === 0 || r.status === 1 || r.status === 2) done += chunk.length;
    // 2026-12-22 加：失败原因不能再静默。整批调用都没成功时，把 cmd 自己说的话记一条，
    // 否则表面只看到「failed=302」，分不清是权限、还是命令行过长、还是路径里有怪字符。
    else if (!bulkWarned) {
      bulkWarned = true;
      const msg = String(r.stderr || r.error?.message || '').trim().split(/\r?\n/).slice(0, 2).join(' | ');
      log(`批量调用失败 status=${r.status} 组内${chunk.length}条 行长=${line.length} 样例=${chunk[0]} stderr=${msg.slice(0, 300)}`);
    }
  }
  return done;
}
let bulkWarned = false;   // 只记第一条失败原因，避免日志刷屏
let bulkTimedOut = false; // 超时也只记第一条

// 2026-12-23 加「并发快路」。实测同步逐条删在 D 盘回收站只有 3 条/秒 —— 205 万个 $I 要 200 小时。
// 卡的不是 CPU，是每个系统调用都要等文件监控/杀毒把该文件扫一遍；串行等 = 把每次等待全叠起来。
// 改成 fs.promises + 有界并发让 libuv 线程池把这些等待重叠起来，线程池大小靠自我重启拉高
// （UV_THREADPOOL_SIZE 必须在进程启动前生效，所以这里 spawn 自己一次）。
const fsp = fs.promises;
const NO_ASYNC = args.includes('--no-async');

// 线程池默认只有 4 条线程，撑不起并发快路：拉高后重启自己一次（子进程 id 才是真正干活的 pid，
// 锁与探针都记它，不影响自愈判定）。--selftest / --no-async 不重启。
if (!NO_ASYNC && !args.includes('--selftest') && process.env.UV_THREADPOOL_SIZE !== '64' && !process.env.DRAIN_REEXEC) {
  // 2026-12-23 修（真事故）：父进程持着锁 spawn 自己，子进程进来一看「锁在别人手里 + 探针心跳 0 秒」
  // 就判定「另一个实例在跑」直接退出，父进程随即也退出 —— 结果每次触发都只写一行 boot 探针，
  // 一条都不删（实测 pid 14120/41776 卡在 step=boot 三分钟不动）。先放锁再 spawn，子进程才拿得到。
  releaseLock();
  const rr = spawnSync(process.execPath, process.argv.slice(1), {
    stdio: 'inherit', windowsHide: true,
    env: { ...process.env, UV_THREADPOOL_SIZE: '64', DRAIN_REEXEC: '1' },
  });
  process.exit(typeof rr.status === 'number' ? rr.status : 0);
}

// 看门进程放在这里起：此时（要么没走重启、要么已经是重启出来的那个干活的进程）
// 才真正是「持锁干活、会卡死」的那个 pid，盯它才有意义。
if (!args.includes('--selftest') && !WATCHDOG_ARG) startWatchdog();

async function readMetaAsync(dir, name) {
  let fh;
  try {
    fh = await fsp.open(path.join(dir, name), 'r');
    const head = Buffer.alloc(4096);
    const { bytesRead } = await fh.read(head, 0, 4096, 0);
    if (bytesRead < 28) return null;
    if (head.readBigUInt64LE(0) !== 2n) return null;
    const size = Number(head.readBigUInt64LE(8));
    const chars = head.readUInt32LE(24);
    if (!chars || 28 + chars * 2 > bytesRead) return null;
    let end = 28 + chars * 2;
    while (end > 28 && head.readUInt16LE(end - 2) === 0) end -= 2;
    return { p: head.subarray(28, end).toString('utf16le'), size };
  } catch { return null; } finally {
    if (fh) { try { await fh.close(); } catch { /* ignore */ } }
  }
}

// 不变量与同步路径一致：实体（$R）确认不在了，才收索引（$I）。
async function deleteOneAsync(dir, f, size) {
  const rPath = path.join(dir, '$R' + f.slice(2));
  try {
    const st = await fsp.lstat(rPath);
    if (st.isDirectory()) await fsp.rm(rPath, { recursive: true, force: false, maxRetries: 2 });
    else await fsp.unlink(rPath);
  } catch (e) {
    // 2026-12-23 修（审查挑出）：原来这里 `catch { }` 什么都吞，紧接着无条件收 $I。
    // 只有 ENOENT（实体早被系统回收、只剩索引）才能照样收索引；EPERM/EBUSY/ENOTEMPTY 说明
    // 实体**还在**，此时收掉 $I 就变成「回收站里看不到它、磁盘上一直占着、用户也没法自己清」。
    // 同步路径靠 546-551 行 `if (h.rPath && fs.existsSync(h.rPath)) continue` 守住了这条不变量，
    // 异步快路漏了。现在非 ENOENT 一律抛出，由调用处计入 failed，索引留着下轮再试。
    if (!e || e.code !== 'ENOENT') {
      const err = new Error(`$R 删不掉（${(e && e.code) || 'unknown'}）：${rPath}`);
      err.code = (e && e.code) || 'EFAIL';
      throw err;
    }
  }
  await fsp.unlink(path.join(dir, f));
  return size;
}

async function poolRun(items, conc, fn, onTick) {
  let i = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(conc, items.length)) }, async () => {
    while (i < items.length) {
      const idx = i++;
      await fn(items[idx]);
      if (onTick) onTick();
    }
  });
  await Promise.all(workers);
}

// 次序：先删实体（目录就递归删），实体确实处理完才删 $I；实体删不掉就返回 ok=false、$I 留着下轮再试。
function removeOne(dir, f) {
  const p = path.join(dir, f);
  const rPath = path.join(dir, '$R' + f.slice(2));
  let st = null;
  try { st = fs.lstatSync(rPath); } catch { /* 没有 $R：可能系统已回收，按「实体已不存在」处理 */ }
  let size = 0;
  try {
    if (st) {
      if (st.isDirectory()) fs.rmSync(rPath, { recursive: true, force: false, maxRetries: 2 });
      else { size = st.size; fs.unlinkSync(rPath); }
    }
    fs.unlinkSync(p);
    return { ok: true, size };
  } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, size };   // 别人已经删掉了，目的达成
    return { ok: false, size, code: e && e.code, msg: e && e.message };
  }
}

if (args.includes('--selftest')) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-drain-'));
  let bad = 0;
  const check = (cond, name) => { if (cond) console.log(`  ✓ ${name}`); else { bad += 1; console.log(`  ✗ ${name}`); } };
  check(hasAnyIndex(tmp) === false, '空目录 → 判为空仓（该秒退）');
  // 回归（审查发现①②）：三态判活——超时/报错/INFO 归未知，不贸然判死；kill 后仅确认死才删锁
  check(classifyTasklist({ status: 0, stdout: '"1234","node.exe",Console,1234' }, 1234) === true, 'tasklist 命中 pid → 判活');
  check(classifyTasklist({ status: 0, stdout: '' }, 1234) === false, 'tasklist 正常返回且查无此 pid → 判死');
  check(classifyTasklist({ status: 0, stdout: 'INFO: No running tasks match.' }, 1234) === null, 'INFO 口径不清 → 未知（不判死）');
  check(classifyTasklist({ status: null, error: new Error('ETIMEDOUT') }, 1234) === null, '超时/报错 → 未知（不判死）');
  check(classifyTasklist({ status: 1, stdout: '' }, 1234) === null, 'tasklist 非 0 退出 → 未知');
  check(classifyTasklist(null, 1234) === null, '无返回体 → 未知');

  fs.writeFileSync(path.join(tmp, '$IABC123.txt'), 'x');
  fs.writeFileSync(path.join(tmp, '$RABC123.txt'), 'payload');
  check(hasAnyIndex(tmp) === true, '有 $I → 判为有活');
  check(takeIndexes(tmp, 10).join(',') === '$IABC123.txt', 'takeIndexes 只取 $I、不取 $R');
  check(takeIndexes(tmp, 1).length === 1, 'takeIndexes 尊重上限');
  // 回归（2026-12-23 空转）：游标必须能跳过上一批扫过的条目，否则批号在涨、deleted 不动
  {
    const d4 = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-cur-'));
    for (const n of ['$IA.txt', '$IB.txt', '$IC.txt']) fs.writeFileSync(path.join(d4, n), 'x');
    const first = takeIndexes(d4, 2);
    check(first.length === 2, '游标：首批取满 2 条');
    const anchor = lastScanInfo.last;
    check(!!anchor, '游标：首批记下了锚点');
    const second = takeIndexes(d4, 2, null, anchor);
    check(second.length === 1 && !second.includes(first[0]) && !second.includes(first[1]),
      '游标：第二批只拿到锚点之后的条目，不再重复取队头');
    check(lastScanInfo.reachedEnd === false, '游标：第二批是从锚点后面扫的');
    const third = takeIndexes(d4, 2, null, '$IC.txt');
    check(third.length === 0 && lastScanInfo.reachedEnd === false,
      '游标：锚点是最后一个 → 取空，但锚点找到了（不算绕回）');
    const gone = takeIndexes(d4, 2, null, '$IZZZ.txt');
    check(gone.length === 0 && lastScanInfo.reachedEnd === true,
      '游标：锚点已被删 → 取空且标记已到目录尾（调用方据此绕回开头）');
    try { fs.rmSync(d4, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  check(hasAnyIndex(path.join(tmp, 'not-exist')) === false, '目录不存在 → 不抛、判空');
  // 回归（审查发现①）：$R 是目录时必须整棵删掉、不许留孤儿，$I 才跟着删
  {
    const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-dir-'));
    const rDir = path.join(d2, '$RDIR001');
    fs.mkdirSync(rDir);
    fs.writeFileSync(path.join(rDir, 'payload.bin'), 'x'.repeat(1024));
    const iFile = path.join(d2, '$IDIR001');
    fs.writeFileSync(iFile, 'x');
    const res = removeOne(d2, '$IDIR001');
    check(res.ok === true, '$R 是目录 → 视为删除成功');
    check(fs.existsSync(rDir) === false, '$R 目录整棵被删（不留孤儿）');
    check(fs.existsSync(iFile) === false, '$R 删掉后 $I 才删');
    try { fs.rmSync(d2, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  // 回归：$I 在、$R 不在（系统已回收实体）→ 也要能收掉索引
  {
    const d3 = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-idx-'));
    const iFile = path.join(d3, '$ILONE01.txt');
    fs.writeFileSync(iFile, 'x');
    const res = removeOne(d3, '$ILONE01.txt');
    check(res.ok === true && fs.existsSync(iFile) === false, '只有 $I 没有 $R → 索引照样收掉');
    try { fs.rmSync(d3, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  console.log(`drain-recycle-bin selftest: ${bad === 0 ? '全过' : bad + ' 项失败'}`);
  process.exit(bad === 0 ? 0 : 1);
}

// 空仓：写一条「我刚看过，确认没东西」的进度就退出（盯梢靠这个 mtime 判断还在动），
// 不进日志正文，免得每 30 分钟一条噪声把真事故淹掉。
const dirs = sidDirs();
if (!dirs.some(hasAnyIndex)) {
  try {
    fs.writeFileSync(PROGRESS, JSON.stringify({
      at: new Date().toISOString(), idle: true, remaining: 0, deleted: 0, bytes: 0, failed: 0, mbFreed: 0,
      elapsedSec: Math.round((Date.now() - t0) / 1000), ratePerMin: 0,
    }));
  } catch { /* best effort */ }
  probe('idle', { idle: true });
  // 空仓也要清孤儿：$I 没了不等于回收站干净，$R 孤儿会一直挂着占位（2026-12-24 加）
  // DRY 与异常兜底已收进 sweepOrphanR 内部，调用点不再各写一遍（2026-12-24 改）。
  {
    const o = sweepOrphanR();
    if (o.removed) probe('idle', { idle: true, orphanRemoved: o.removed });
  }
  console.log(`${new Date().toISOString()} 回收站是空的，秒退（不扫盘、不写日志）`);
  process.exit(0);
}

// 2026-12-24 加（用户口径「回收站要清干净」）：清 $R 孤儿。
// 为什么会有孤儿：$I 是索引、$R 是实体，一对一对出现。历史上做过一次 `robocopy /MIR` 清空回收站，
// 它只认文件名、不认配对，把 $R 拆走了却留下 $I（反过来也发生过）——于是出现「有实体没索引」的 $R：
// 资源管理器无法还原它，排水脚本的「先删 $R 再收 $I」不变量也永远匹配不到它，纯占位。
// 判据必须严：①只在本脚本认可的 SID 目录内；②$R 必须存在且没有同名 $I；③$R 的「进站时间」至少 10 分钟前
// （给「正在删除中的一对」留出写 $I 的窗口，否则会把用户刚删、还想还原的文件实体吃掉）。
// 2026-12-24 修（审查 c0fa1f21 两条）：
//  ① 不能用 mtime 算年龄 —— 文件移进回收站时 mtime 还是原文件时间，删一个一年前的文件 age 立刻超过阈值，
//     保护形同虚设；改用 birthtime（NTFS 上是「进站/创建」时间）。取不到 birthtime 就按「年轻」处理，宁可不删。
//  ② DRAIN_ORPHAN_MIN_AGE_MS 配成非数字会让 Number() 变 NaN、比较恒 false（保护被静默关掉）；改成显式校验回退默认值。
const ORPHAN_RAW_AGE = Number(process.env.DRAIN_ORPHAN_MIN_AGE_MS ?? 600_000);
const ORPHAN_MIN_AGE_MS = Number.isFinite(ORPHAN_RAW_AGE) && ORPHAN_RAW_AGE >= 0 ? ORPHAN_RAW_AGE : 600_000;
function entryAgeMs(st) {
  // birthtimeMs 在部分文件系统上为 0/无效，退化到 ctimeMs（NTFS 上改动/移动时间也晚于原始内容时间）
  const born = Number(st.birthtimeMs) || Number(st.ctimeMs) || 0;
  if (!born) return -1;                        // 取不到时间 → 返回 -1，调用方按「年轻」跳过
  return Date.now() - born;
}
// 2026-12-24 改（审查建议 c0fa1f2，收中）：DRY 判断与 fail-open 都收敛进函数自己。
// 原来每个调用点各写一遍 `if (!DRY) { try { … } catch { /* fail-open */ } }`，将来多一个调用点
// 漏写就是 dry 模式真删用户文件（这里用的是 rmSync / unlinkSync，删掉不可还原），
// 而且 sidDirs() 抛错时调用点还得各自兜。现在：函数内先判 DRY 直接返回空账，取目录失败也只返回 0。
function sweepOrphanR(dirs = null) {
  if (DRY) return { removed: 0, bytes: 0, failed: 0, keptYoung: 0 };
  let list = dirs;
  if (!list) {
    try { list = sidDirs(); } catch { return { removed: 0, bytes: 0, failed: 0, keptYoung: 0 }; }
  }
  let removed = 0, bytes = 0, failed = 0, keptYoung = 0;
  for (const dir of list) {
    let names;
    try { names = fs.readdirSync(dir); } catch { continue; }
    const iSet = new Set();
    for (const n of names) if (/^\$I/i.test(n)) iSet.add('R' + n.slice(2).toLowerCase());
    for (const n of names) {
      if (!/^\$R/i.test(n)) continue;
      if (iSet.has('R' + n.slice(2).toLowerCase())) continue;
      const p = path.join(dir, n);
      try {
        const st = fs.lstatSync(p);
        const age = entryAgeMs(st);
        if (age < 0 || age < ORPHAN_MIN_AGE_MS) { keptYoung += 1; continue; }
        let sz = 0;
        if (st.isDirectory()) {
          const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const q = path.join(d, e.name); if (e.isDirectory()) { walk(q); } else { try { sz += fs.statSync(q).size; } catch { /* 已不在 */ } } } };
          walk(p);
          fs.rmSync(p, { recursive: true, force: true });
        } else {
          sz = st.size;
          fs.unlinkSync(p);
        }
        removed += 1; bytes += sz;
      } catch { failed += 1; }
    }
  }
  if (removed || failed) log(`孤儿R 清扫：删${removed} 失败${failed} 释放${(bytes / 1048576).toFixed(1)}MB${keptYoung ? `（另有${keptYoung}个不到10分钟，留到下轮）` : ''}`);
  return { removed, bytes, failed, keptYoung };
}

log(`开始：batch=${BATCH} 并发=${CONC} 上限=${MAX_MIN}分钟 用户=${me}${DRY ? '（dry）' : ''}`);
probe('start');
const cursors = loadCursors();
for (const k of Object.keys(cursors)) { cursors[k].done = false; }   // 每次任务触发都当「可能有新垃圾」重扫一遍
outer:
while (Date.now() - t0 < MAX_MIN * 60_000) {
  let didWork = false;
  for (const dir of sidDirs()) {
    const cur = cursors[dir] || (cursors[dir] = { after: null, done: false });
    if (cur.done) continue;   // 这一盘本轮已绕完一圈且一条没命中，别再来回空转
    // 2026-12-23 加阶段自报：扫这一趟可能几十秒到十几分钟（D 盘 412 万条目），
    // 期间探针写 step=scan + scanned 进度，外面一眼能分清「在慢慢扫」还是「心跳不动=真卡死」。
    const tScan = Date.now();
    probe('scan', { dir, scanned: 0, after: cur.after });
    let lastSeen = 0;
    let lastGot = 0;
    const onScan = (seen, got) => {
      lastSeen = seen; lastGot = got;
      probe('scan', { dir, scanned: seen, taken: got });
    };
    let I = takeIndexes(dir, BATCH, onScan, cur.after || null);
    let wrapped = false;
    if (!I.length && (cur.after || lastScanInfo.reachedEnd)) {
      // 从锚点往后走到尾都没取到 → 绕回目录开头再取一批（锚点已删或它本来就是最后一个）
      if (cur.after || !lastScanInfo.last) {
        wrapped = true;
        cur.after = null;
        I = takeIndexes(dir, BATCH, onScan, null);
      }
    }
    if (I.length) log(`扫 ${dir.slice(0, 2)} 完：看了 ${lastSeen} 条、拿到 ${lastGot} 个 $I，扫了 ${Math.round((Date.now() - tScan) / 1000)}s`);
    if (!I.length) { cur.done = true; saveCursors(cursors); continue; }
    const batch = I.slice(0, BATCH);
    const failedAtStart = failed;
    let n = 0;
    // 2026-12-22 改并发：串行实测只有 48 条/分钟（每条 unlink 在 640 万条目的目录里约 1.2 秒，
    // 还叠着实杀毒扫描），254 万条要 36 天。改成 N 路并发后同一批的 IO 能重叠，实测见 state/rb-drain-probe.json。
    let cursor = 0;
    let doneInBatch = 0;
    // 2026-12-22 加中途落盘：进度原来只在「整批做完」时才写，而任务命令行给的是 batch=20000，
    // 串行时代一批要 6 小时 → 外部看到的是「任务 Running、进度文件半小时不动」，只能猜它死了没有。
    // 现在每 200 条就写一次进度 + 探针（midBatch:true），盯梢与人都能看见在动。
    const flushMid = () => {
      const snap = {
        at: new Date().toISOString(), dir,
        remaining: -1, deleted, bytes, failed,
        mbFreed: Number((bytes / 1048576).toFixed(1)),
        elapsedSec: Math.round((Date.now() - t0) / 1000),
        ratePerMin: Math.round(deleted / Math.max(1, (Date.now() - t0) / 60000)),
        midBatch: true, doneInBatch,
      };
      try { fs.writeFileSync(PROGRESS, JSON.stringify(snap)); } catch { /* best effort */ }
      probe('flush', { dir, batchSize: batch.length, doneInBatch });
    };
    const worker = () => {
      while (cursor < batch.length) {
        const f = batch[cursor++];
        if (DRY) { n += 1; continue; }
        // 审查发现①的修法保持：先删实体（目录递归删），实体处理完才删 $I；删不掉计失败、$I 留着下轮再试。
        const r = removeOne(dir, f);
        bytes += r.size;
        if (r.ok) n += 1;
        else {
          failed += 1;
          if (failed <= 3) log(`删除失败：${f} → ${r.code} ${r.msg}（$R 留着，$I 不删，下轮再试）`);
        }
        doneInBatch += 1;
        if (doneInBatch % 200 === 0) flushMid();
      }
    };
    // 2026-12-22 改批量通道：逐条 unlink 实测 60–80 条/分钟（每条一次系统调用 + 杀毒逐文件扫描），
    // 254 万条要 20 天。改成「先按 $I 原路径筛可再生来源 → 命中的打包给 cmd del / rmdir 批量删 → existsSync 复核」。
    // 非命中的（像是用户自己删的）一律跳过，只计 skipped，不删。
    if (!DRY && !NO_BULK) {
      const CHUNK = 300;
      let skippedTotal = 0;
      for (let start = 0; start < batch.length; start += CHUNK) {
        const slice = batch.slice(start, start + CHUNK);
        // 2026-12-23 分段探针：把「这一组走到读索引 / 走 cmd / 走逐条兜底」分开记，
        // 下次再卡住就能一眼看出卡在哪个系统调用上，不用像今天这样靠线程等待原因去猜。
        probe('meta', { dir, doneInBatch, slice: slice.length });
        // 2026-12-23 并发快路：读索引 + 删实体 + 收索引全部走异步并发（--no-async 可退回老路）。
        if (!NO_ASYNC) {
          const metas = await Promise.all(slice.map(async (f) => ({ f, meta: await readMetaAsync(dir, f) })));
          const hitList = metas.filter((x) => x.meta && isHit(x.meta.p))
            .map((x) => ({ f: x.f, size: x.meta.size }));
          skippedTotal += slice.length - hitList.length;
          let okN = 0; let failN = 0; let gotBytes = 0;
          probe('async', { dir, doneInBatch, hits: hitList.length });
          await poolRun(hitList, CONC, async (h) => {
            try { gotBytes += await deleteOneAsync(dir, h.f, h.size); okN += 1; } catch { failN += 1; }
            doneInBatch += 1;
            if (doneInBatch % 50 === 0) flushMid();
          });
          doneInBatch += slice.length - hitList.length;
          n += okN; failed += failN; bytes += gotBytes;
          flushMid();
          continue;
        }
        const hits = [];
        for (const f of slice) {
          const meta = readIndexMeta(dir, f);
          if (meta && isHit(meta.p)) hits.push({ f, size: meta.size, p: meta.p });
          else skippedTotal += 1;
        }
        if (hits.length) {
          probe('cmd', { dir, doneInBatch, hits: hits.length });
          const files = [];
          const dirs = [];
          for (const h of hits) {
            h.rPath = path.join(dir, '$R' + h.f.slice(2));
            try {
              if (fs.statSync(h.rPath).isDirectory()) dirs.push(h.rPath);
              else files.push(h.rPath);
            } catch { /* 实体本来就不在（只剩 $I）：下面照样收索引 */ }
          }
          // 2026-12-23 加快速路径：本机现状是 $R 实体早就被删光、只剩 205 万个 $I 索引。
          // 实体一个都不在时再 spawn cmd 毫无意义——实测 cmd.exe 每次启动都被杀毒逐个扫，
          // 一组能卡到 60s 超时（日志里 ETIMEDOUT 就是这么来的），整轮看着像死机。
          // 这种情况直接逐条 unlinkSync 收索引，每 25 条落一次心跳（step=unlink）。
          const noEntity = files.length === 0 && dirs.length === 0;
          if (!noEntity) {
            if (files.length) bulkDelete(files);
            if (dirs.length) bulkDelete(dirs, { recursive: true });
          }
          // 复核：实体确实不在了才收 $I（实体删不掉就留着 $I，下轮再试，别抄老 bug 谎报成功）
          const idxDone = [];
          let fastDone = 0;
          for (const h of hits) {
            if (h.rPath && fs.existsSync(h.rPath)) continue;
            if (!noEntity) { idxDone.push(path.join(dir, h.f)); continue; }
            try { fs.unlinkSync(path.join(dir, h.f)); } catch { /* 删不掉就留索引，下轮再试 */ }
            fastDone += 1;
            if (fastDone % 25 === 0) probe('unlink', { dir, batchSize: hits.length, doneInBatch: fastDone });
          }
          if (idxDone.length) bulkDelete(idxDone);
          let leftAfter = 0;
          for (const h of hits) if (fs.existsSync(path.join(dir, h.f))) leftAfter += 1;
          // 2026-12-22 兜底（提权实测）：`cmd del /f /q "<$Recycle.Bin 里的 $I>"` 一律回「找不到」，
          // 文件却还在（属性 Hidden+System，`[IO.File]::Delete` 同一路径直接删成功）。
          // 所以批量通道之后，对「还在」的逐条用 fs.unlinkSync 兜底，不再无限堆到下一轮。
          if (leftAfter) {
            let rescued = 0;
            for (const h of hits) {
              const ip = path.join(dir, h.f);
              if (!fs.existsSync(ip)) { rescued += 1; continue; }
              if (h.rPath && fs.existsSync(h.rPath)) {
                try { fs.rmSync(h.rPath, { recursive: true, force: true }); } catch { /* 实体还在就留索引 */ }
                if (fs.existsSync(h.rPath)) continue;
              }
              try { fs.unlinkSync(ip); rescued += 1; } catch { /* 留到下轮，不谎报 */ }
            }
            if (rescued) {
              leftAfter = Math.max(0, leftAfter - rescued);
              log(`批量通道漏删 ${rescued} 条，已用 fs.unlinkSync 兜底删掉（cmd del 对 $I 会回「找不到」）`);
            }
          }
          n += hits.length - leftAfter;
          failed += leftAfter;
          bytes += hits.reduce((s, h) => s + h.size, 0);
          if (leftAfter) {
            // 失败要能自证：留一条现场（哪个文件、什么属性、为什么删不掉），否则光看 failed 数字查不下去。
            // 审查发现（85d38b91，中）：诊断分支原来用 `cmd /c del` 试删，那是真删除——
            // 会把已计入 failed 的文件偷偷删掉，绕过「实体确认删了才收 $I」的不变量。改只读探测。
            const sample = hits.filter((h) => fs.existsSync(path.join(dir, h.f))).slice(0, 2);
            const detail = sample.map((h) => {
              const p = path.join(dir, h.f);
              let attr = 'gone';
              try {
                const s = fs.lstatSync(p);
                attr = `mode=${s.mode.toString(8)} uid=${s.uid}`;
              } catch { /* 已经不在 */ }
              // 2026-12-23 删掉原来的 openSync(p,'r+') 可写探测：实测它被杀毒独占扫描锁住时
              // 能把整批挂死 29 分钟（pid 23036 CPU 1.14s、无子进程、探针停在 step=flush）。
              // lstat 的属性已经够自证（mode/uid），为一个诊断字段冒整轮停摆的险不值。
              let rAttr = 'none';
              const rp = path.join(dir, '$R' + h.f.slice(2));
              try { rAttr = `mode=${fs.lstatSync(rp).mode.toString(8)}`; } catch { /* 只剩索引 */ }
              return `${h.f} [I:${attr} R:${rAttr}]`;
            }).join(' ; ');
            log(`批量通道仍有 ${leftAfter} 个没删掉（$I 留着，下轮再试）现场=${detail.slice(0, 400)}`);
          }
        }
        doneInBatch += slice.length;
        flushMid();
      }
      deleted += n; batches += 1; didWork = didWork || n > 0;
      cur.after = lastScanInfo.last || null;                       // 这批扫到哪，下批从它后面接着来
      // 审查（dc1451fa）指出：原来「wrapped 且这一批命中 0」就判这盘走完——错。
      // 绕回只是回到队头，队头这 2 万个如果全是用户自己删的，后面还有可再生 $I 也照样判死；
      // 失败条目（failed）同样不算「没东西」。改成按「一整圈」结算：跨过目录尾时
      // 看这一圈累计删成+失败的条数，整圈真为 0 才判这一盘走完。
      cur.lapHits = (cur.lapHits || 0) + n + (failed - failedAtStart);
      if (wrapped) { if (cur.lapHits === 0) cur.done = true; cur.lapHits = 0; }
      saveCursors(cursors);
      log(`批${batches} 批量通道：命中${n} 跳过${skippedTotal}（非可再生来源） 失败${failed} 累计删${deleted} ${(bytes / 1048576).toFixed(1)}MB${cur.done ? '（这一盘本轮走完）' : ''}`);
      continue;
    }
    await Promise.all(Array.from({ length: Math.min(CONC, batch.length) }, () => Promise.resolve().then(worker)));
    deleted += n; batches += 1; didWork = didWork || n > 0;
    cur.after = lastScanInfo.last || null;
    // 同上（审查 dc1451fa 第 2 条）：一圈走完才结算，别拿单批命中 0 当「这盘空了」
    cur.lapHits = (cur.lapHits || 0) + n + (failed - failedAtStart);
    if (wrapped) { if (cur.lapHits === 0) cur.done = true; cur.lapHits = 0; }
    saveCursors(cursors);
    const snap = {
      at: new Date().toISOString(), dir,
      // -1 = 「还有，但没全数」（本批取满说明里面还有）；0 = 这个目录到头了
      remaining: I.length >= BATCH ? -1 : Math.max(0, I.length - n),
      deleted, bytes, failed,
      mbFreed: Number((bytes / 1048576).toFixed(1)),
      elapsedSec: Math.round((Date.now() - t0) / 1000),
      ratePerMin: Math.round(deleted / Math.max(1, (Date.now() - t0) / 60000)),
    };
    // 2026-12-22 修（审查发现②，中）：--dry 不许写进度文件。
    // 老写法在 dry 下照样把虚构的 deleted / 新鲜时间戳写进 rb-drain-progress.json，
    // 盯梢据此判「正常推进」，真排水静默停死也不会被拉起——一个只读参数把哨兵骗了。
    if (!DRY) {
      try { fs.writeFileSync(PROGRESS, JSON.stringify(snap)); } catch { /* best effort */ }
    }
    probe(DRY ? 'dry-batch' : 'batch', {
      dir, batchSize: batch.length, dirRemaining: snap.remaining,
      lastFile: batch[batch.length - 1],
    });
    if (batches % 5 === 0 || n === 0) log(`批${batches} ${path.basename(path.dirname(dir))}/${path.basename(dir).slice(0, 18)} 本批${n} 累计删${deleted} ${snap.mbFreed}MB 剩余${snap.remaining < 0 ? '还有很多' : snap.remaining} 失败${failed}`);
    if (Date.now() - t0 >= MAX_MIN * 60_000) break outer;
  }
  // dry 只应该走一趟看看量：不许按 --maxMinutes 空转（默认 600 分钟），也不许续命进度。
  if (DRY) { log('（dry 模式：只探一轮，不删不写进度）'); break; }
  // 2026-12-23 修（现场踩到）：原来「这一趟没删到东西」就判收工 —— 实测批11 命中 0/20000
  // （那一带全是用户自己删的）就打出「没有可删的 $I 了，收工」退出，可 D 盘还剩 130 多万条 $I，
  // 后面还有可再生条目没轮到。收工的唯一合法判据是「每一盘都按游标走完一整圈且整圈没删成东西」，
  // 单趟没删到只说明这一窗是用户文件，游标照样往前推（每批 2 万条，进度有保证）。
  const allDone = sidDirs().every((d) => cursors[d] && cursors[d].done);
  if (allDone) { log('所有盘都按游标走完一整圈、没有可删的 $I 了，收工'); break; }
  if (!didWork) log('这一趟没删到东西，但还有盘没走完（游标继续往前推），不收工');
}
// 这一趟走完（或到时间）都清一遍孤儿 R：它跟 $I 无关，不受 --all 影响，也不需要可再生的前提（2026-12-24 加）
sweepOrphanR();
log(`结束：累计删 ${deleted} 项 / ${(bytes / 1073741824).toFixed(2)} GB，失败 ${failed}，用时 ${Math.round((Date.now() - t0) / 1000)}s`);
probe('done', { done: true });
