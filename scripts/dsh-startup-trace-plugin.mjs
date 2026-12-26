/**
 * DSH 启动 trace 探针 v4（临时插桩，纯观测）
 *
 * v1/v2 已排除的假设（都是实测，别再重复验证）：
 *   · sessions 目录本身不慢：817 个会话文件 / 321 MB，串行全量 readFile 只要 963 ms，
 *     open+读 4KB×817 = 651 ms，fs.watch(recursive) 注册 0 ms  ⇒ 磁盘和目录树无罪
 *   · 所有 `SLOW readdir/lstat/readFile` 都是「回调被主线程饿死」的产物，不是 I/O 慢
 *   · 主线程实质是 +1.1s 起连续被堵 ~24.8s，CPU busy 23.6s 里 sys 占 15.6s（66%）
 *   · fs.promises 是异步的 ⇒ 堵住主线程的一定不是它，v2 只能看见异步的「受害者」
 *
 * v3 补的缺口：**同步**路径完全没被观测过，而同步 fs 才是能堵死事件循环的东西。
 *   1) fs.*Sync —— >120ms 逐条打调用栈，并按调用点累计
 *   2) require / import 每个模块的耗时 —— 按包名聚合 TOP
 *   3) 每秒打一条「本轮同步累计」把时间轴对齐 block 检测器
 *
 * v4 补的缺口（实测驱动，不是猜）：
 *   4) **fs.watch / watchFile** —— Windows 上 chokidar 是逐目录 ReadDirectoryChangesW，
 *      句柄创建是同步内核调用；日志已证实有 ReaddirpStream 在 readdir `/srv/agent-data\.dsh`。
 *      这里对每次注册计时并记录被 watch 的路径集合，句柄风暴会直接暴露条数。
 *   5) 异步 fs 按**调用点**聚合 n/总ms/最大ms（v2 只按单次 >800ms 报，看不见「每次 20ms
 *      但 8000 次」的温水型开销）。
 *   6) 真正的「主线程被堵」判据换成 monitorEventLoopDelay 的 max 延迟，而不是
 *      process.cpuUsage（它把 libuv 线程池算给整个进程，会误判成主线程忙）。
 *
 * 输出：D:/agent-data/.dsh/logs/startup-trace.log
 * 从 cordis.patch.yml 删除对应 insert 段即彻底失效。
 */
import {
  appendFileSync, readFileSync, readdirSync, statSync, lstatSync, openSync, existsSync,
  realpathSync, accessSync, watch as fsWatch, watchFile as fsWatchFile,
} from 'node:fs';
import fsp from 'node:fs/promises';
import Module from 'node:module';
import { monitorEventLoopDelay } from 'node:perf_hooks';

export const name = 'dsh-startup-trace';

const OUT = process.env.DSH_STARTUP_TRACE_OUT
  ?? '/srv/\agent-data\\.dsh\\logs\\startup-trace.log';
const T0 = Date.now();
const STOP_AFTER_MS = 120_000;
/** v1 用 150ms，一轮刷了 2026 条，全是排队噪声；v2 抬到 800ms 只看真异常 */
const SLOW_MS = 800;
/** 栈采样率：1/N 的调用记一条栈，够聚合出大头又不至于把主线程拖慢 */
const STACK_SAMPLE = 40;
/** v3：同步调用超过这个就点名（同步 120ms 已经明显卡手） */
const SYNC_SLOW_MS = 120;

const t0iso = (() => { try { return process.uptime(); } catch { return -1; } })();
let seq = 0;
function out(line) {
  const ms = String(Date.now() - T0).padStart(7, ' ');
  try {
    appendFileSync(OUT, `[+${ms}ms][pid ${process.pid}] ${line}\n`, 'utf8');
  } catch { /* 写不进去也不影响宿主 */ }
}

// ── v3-a：同步 fs 包装 ──────────────────────────────────────────────────────
const SYNC_OPS = {
  readFileSync, readdirSync, statSync, lstatSync, openSync, existsSync, realpathSync, accessSync,
};
/** 调用点 -> 累计 ms / 次数 / 最大单次 */
const syncSites = new Map();
let syncTotalMs = 0;
let syncCallCount = 0;

function siteOf(skip) {
  const e = new Error();
  const lines = String(e.stack ?? '').split('\n').slice(skip, skip + 3);
  return lines.map((l) => l.trim().replace(/^at\s+/, '')).join(' ← ').slice(0, 200);
}

function wrapSyncFs() {
  const fsns = import('node:fs').then(() => {});
  void fsns;
  // 直接改 module 对象上的属性；插件里的 `fs.readFileSync(...)` 会在调用时取属性
  const holder = Module.createRequire(import.meta.url)('node:fs');
  if (holder.__syncTraced) return;
  for (const [op, orig] of Object.entries(SYNC_OPS)) {
    if (typeof orig !== 'function') continue;
    holder[op] = function tracedSync(...args) {
      const s = performance.now();
      try {
        return orig.apply(this, args);
      } finally {
        const d = performance.now() - s;
        syncTotalMs += d;
        syncCallCount += 1;
        if (d >= SYNC_SLOW_MS) {
          const site = siteOf(3);
          const rec = syncSites.get(site) ?? { n: 0, ms: 0, max: 0, op };
          rec.n += 1; rec.ms += d; if (d > rec.max) rec.max = d;
          syncSites.set(site, rec);
          out(`SYNC ${op} ${Math.round(d)}ms  ${String(args[0]).slice(0, 110)}  ::  ${site}`);
        }
      }
    };
    // 11-22 事故修复：包装 fs 同步函数时必须在包装函数上保留原函数的 .native 等静态属性。
    // fs.realpathSync.native 是 DSH 内部 symlink/junction 解析依赖的原生快路径
    // （见主程序 pointsInto()），丢失会让每轮 agent 处理抛
    // "realpathSync.native is not a function"——群聊/私聊连续失败。
    // 纯观测探针绝不能改变被观测对象的行为，这里补回被覆盖掉的原生属性。
    if (typeof orig.native === 'function') holder[op].native = orig.native;
  }
  holder.__syncTraced = true;
}
try { wrapSyncFs(); } catch { /* 忽略 */ }

// ── v3-b：模块加载耗时（按包名聚合）────────────────────────────────────────
const moduleCost = new Map();
function pkgOf(request) {
  if (!request) return String(request);
  const norm = request.replace(/\\/g, '/');
  if (norm.startsWith('node:') || norm.startsWith('.')) return norm.slice(0, 60);
  const parts = norm.split('/');
  if (norm.startsWith('@')) return parts.slice(0, 2).join('/');
  if (norm.startsWith('file:')) {
    const m = norm.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/);
    return m ? m[1] : norm.slice(0, 60);
  }
  return parts[0];
}
let modTotalMs = 0;
let modCount = 0;
try {
  const M = Module;
  const origLoad = M._load;
  M._load = function tracedLoad(request, parent, isMain) {
    const s = performance.now();
    try {
      return origLoad.call(this, request, parent, isMain);
    } finally {
      const d = performance.now() - s;
      modTotalMs += d;
      modCount += 1;
      const k = pkgOf(request);
      const rec = moduleCost.get(k) ?? { n: 0, ms: 0, max: 0 };
      rec.n += 1; rec.ms += d; if (d > rec.max) rec.max = d;
      moduleCost.set(k, rec);
    }
  };
  out(`模块加载计时已挂上（Module._load @ ${process.pid}）`);
} catch { /* 忽略 */ }

// ── v4-a：异步 fs 按调用点聚合（温水型开销也要看得见）──────────────────────
/** key = "op :: 调用点" -> { n, ms, max } */
const asyncSites = new Map();
/** 只在启动窗口内抓栈，120s 之后不再花这笔钱 */
const SITE_UNTIL_MS = 120_000;
let siteCalls = 0;

function siteKeyOf(op, skip) {
  const e = new Error();
  const lines = String(e.stack ?? '').split('\n').slice(skip, skip + 3);
  const frames = lines.map((l) => {
    const t = l.trim().replace(/^at\s+/, '');
    // 只留「函数名 @ 文件:行」，去掉 file:// 前缀和长路径，避免同一调用点被拆成多桶
    return t.replace(/file:\/\/\/[^)]*?([^/\\()]+:\d+:\d+)/, '$1').slice(0, 90);
  });
  return `${op} :: ${frames.join(' ← ')}`;
}

function recordAsyncSite(key, ms) {
  let r = asyncSites.get(key);
  if (r === undefined) { r = { n: 0, ms: 0, max: 0 }; asyncSites.set(key, r); }
  r.n += 1; r.ms += ms; if (ms > r.max) r.max = ms;
}

// ── fs.promises 包装（沿用 v2，v4 增加按调用点聚合）────────────────────────
const OP_NAMES = ['readFile', 'readdir', 'stat', 'lstat', 'realpath', 'open', 'writeFile', 'access', 'readlink'];
const buckets = new Map();
const pathHist = new Map();
let inflight = 0;
let opCounter = 0;

function bump(sec, op) {
  let b = buckets.get(sec);
  if (b === undefined) { b = {}; buckets.set(sec, b); }
  b[op] = (b[op] ?? 0) + 1;
}

/** 取路径前 3 段做桶，避免把每个会话 id 都单独开一行 */
function prefixOf(p) {
  if (typeof p !== 'string') return String(p).slice(0, 40);
  const norm = p.replace(/\\/g, '/');
  const parts = norm.split('/');
  const keep = parts.slice(0, 4).join('/');
  return keep.length > 70 ? keep.slice(0, 70) : keep;
}

function callerFrames(skip = 3, depth = 5) {
  const e = new Error();
  const lines = String(e.stack ?? '').split('\n').slice(skip, skip + depth);
  return lines.map((l) => l.trim().replace(/^at\s+/, '')).join(' ← ');
}

function wrapFs() {
  if (fsp.__startupTraced) return;
  for (const op of OP_NAMES) {
    const orig = fsp[op];
    if (typeof orig !== 'function') continue;
    fsp[op] = function traced(...args) {
      const t = performance.now();
      const sec = Math.floor((Date.now() - T0) / 1000);
      inflight += 1;
      bump(sec, op);
      const key = `${op}  ${prefixOf(args[0])}`;
      pathHist.set(key, (pathHist.get(key) ?? 0) + 1);
      opCounter += 1;
      // v4：抽 1/8 记调用点（够聚合，又不让抓栈成为新的开销源）
      const doSite = opCounter % 8 === 0 && (Date.now() - T0) < SITE_UNTIL_MS;
      const siteKey = doSite ? siteKeyOf(op, 3) : null;
      if (siteKey !== null) siteCalls += 1;
      // 抽样记栈，只为聚合「谁在调」
      if (opCounter % STACK_SAMPLE === 0) {
        out(`CALL ${op}  ${String(args[0]).slice(0, 100)}  ::  ${callerFrames(3, 4)}`);
      }
      const p = orig.apply(this, args);
      if (p && typeof p.then === 'function') {
        p.then(
          () => {
            inflight -= 1;
            const d = performance.now() - t;
            if (siteKey !== null) recordAsyncSite(siteKey, d);
            if (d > SLOW_MS) out(`SLOW  ${op} ${Math.round(d)}ms  ${String(args[0]).slice(0, 120)}`);
          },
          () => {
            inflight -= 1;
            if (siteKey !== null) recordAsyncSite(siteKey, performance.now() - t);
          },
        );
      } else {
        inflight -= 1;
      }
      return p;
    };
  }
  fsp.__startupTraced = true;
  out('已包住 fs.promises（' + OP_NAMES.join('/') + '）');
}
wrapFs();

// ── v4-b：fs.watch / watchFile 计时（Windows 的句柄风暴在这里现形）──────────
/**
 * 关键怀疑：chokidar 在 Windows 上是「一个目录一个 ReadDirectoryChangesW 句柄」。
 * 若有人递归 watch 整个 .dsh（7,501 个目录），就是 7,501 次同步内核调用，
 * 全部计入 sys time —— 与实测 `sys 15578ms` 的量级完全对得上。
 */
const watchSites = new Map();     // 调用点 -> { n, ms, max }
const watchedPaths = new Map();   // 被 watch 的绝对路径 -> 次数
let watchTotal = 0, watchMs = 0, watchSlow = 0;
let watchDepth = 0;               // 递归护栏：>0 表示正处在一次真实 fs.watch 调用内部

// 真身寄存键：用进程级 Symbol，任何一次实例化都能拿到「最初的那个 fs.watch」，
// 而不是「上一次装上去的包装」。这是本文件最容易被自己坑坏的地方。
const REAL_WATCH_KEY = Symbol.for('dsh.startup-trace.real-fs-watch');
const REAL_WATCH_FILE_KEY = Symbol.for('dsh.startup-trace.real-fs-watch-file');

function wrapWatch() {
  const holder = Module.createRequire(import.meta.url)('node:fs');
  if (holder.__watchTraced) return;
  // v4-b 修正（2026-11-22 22:45）——先把事实说清楚，别再照抄旧结论：
  //
  // 现象（进程 6980 / 28960 的原始日志，两个 pid 共 31549 条 WATCH 行）：
  // 每一次来自 chokidar 的真实 fs.watch，都被记了**两条**，成对出现、时间戳与耗时
  // 完全相同，其中一条的父帧正是包装函数自己的第 259 行（即真正调真身那一行）：
  //   WATCH 495ms  .credentials.yaml :: tracedWatch(:256) ← tracedWatch(:259) ← createFsWatchInstance(handler.js:126)
  //   WATCH 495ms  .credentials.yaml :: tracedWatch(:256) ← createFsWatchInstance(handler.js:126) ← setFsWatchListener(:171)
  // 统计上 31531/31549（99.94%）都带这层自嵌套 ⇒ 一次调用被计费两次。
  //
  // 已排除的成因（都实测过，别再来一遍）：
  //   · 「ESM 命名导入是活绑定」——错。Node v22.22.2 实测：`import { watch as fsWatch }`
  //     与 `holder.watch` 初值同一，但改写 holder.watch 后 fsWatch 仍 === 原函数（**快照**），
  //     直接用 fsWatch(...) 调用根本不命中包装（命中计数 0）。而且内建模块的 ESM 门面
  //     在一个进程里只建一次，之后的 import 复用同一份快照 —— 所以无论谁先包装、
  //     包几层，`fsWatch.apply` 拿到的永远是「第一次 import 时的那个 watch」。
  //   · 「无限递归到栈溢出」——错。同一份日志里 `Maximum call stack` 出现 0 次；
  //     watchTotal 是整数倍而非天文数字，说明只是有限次重入。
  //   · 「插件被实例化两次」——错。即使人为删掉 __watchTraced 标记强制二次包装，
  //     旧写法仍然只记 1 笔（dbg3 夹具实测 stubCalls=1 / watchLines=1）。
  // 真正成因未定案（宿主用的是 Electron + asar，fs 层被它自己 patch 过，
  // 大概率是那层 patch 让某次调用兜回了包装）。既然成因在宿主内部，修法就不该依赖它。
  //
  // 修法（机制无关，三层叠加）：
  //   1) 真身从进程级 Symbol 取，取不到才从 holder.watch 取并立刻寄存 —— 任何一层
  //      后加的包装都不会被误当成真身；
  //   2) depth 护栏：一次真实调用期间的重入直接穿透真身、不再记账；
  //   3) siteKey 的 skip 从 2 改成 3 —— 实测 skip=2 时记下来的是
  //      `Object.tracedWatch [as watch] (:256) ← 真实调用者`，包装帧挤占了唯一的槽位，
  //      31549 条里绝大多数根本读不出是谁在 watch；skip=3 之后干净地就是 `真实调用者`。
  // 验收：一次真实 fs.watch 最多记一笔，且栈首帧必须是真实调用者。
  let realWatch = holder[REAL_WATCH_KEY];
  if (typeof realWatch !== 'function') {
    realWatch = holder.watch;
    holder[REAL_WATCH_KEY] = realWatch;
  }
  let realWatchFile = holder[REAL_WATCH_FILE_KEY];
  if (typeof realWatchFile !== 'function') {
    realWatchFile = holder.watchFile;
    holder[REAL_WATCH_FILE_KEY] = realWatchFile;
  }
  holder.watch = function tracedWatch(...args) {
    const t = performance.now();
    watchTotal += 1;
    const target = String(args[0]);
    watchedPaths.set(target, (watchedPaths.get(target) ?? 0) + 1);
    let key = '(栈不可用)';
    // skip=3：栈是 [站点自己] ← [tracedWatch] ← [真实调用者]，2 会把 tracedWatch 自己的帧当调用点
    try { key = siteKeyOf('watch', 3); } catch { /* 忽略 */ }
    // 递归护栏：正常永远进不去。一旦进去，说明 holder.watch 被别的插件二次套娃，
    // 此时必须直接穿透到真身，绝不能再记一条（否则又变成假数据 + 栈溢出）。
    if (watchDepth > 0) {
      watchDepth += 1;
      try { return realWatch.apply(this, args); } finally { watchDepth -= 1; }
    }
    let w;
    watchDepth += 1;
    try {
      w = realWatch.apply(this, args);
    } finally {
      watchDepth -= 1;
      const d = performance.now() - t;
      watchMs += d;
      let r = watchSites.get(key);
      if (r === undefined) { r = { n: 0, ms: 0, max: 0 }; watchSites.set(key, r); }
      r.n += 1; r.ms += d; if (d > r.max) r.max = d;
      if (d > 20) { watchSlow += 1; out(`WATCH ${Math.round(d)}ms  ${target.slice(0, 120)}  ::  ${key}`); }
    }
    return w;
  };
  // watchFile 是轮询版，单独计
  holder.watchFile = function tracedWatchFile(...args) {
    watchTotal += 1;
    watchedPaths.set(String(args[0]), (watchedPaths.get(String(args[0])) ?? 0) + 1);
    return realWatchFile.apply(this, args);
  };
  holder.__watchTraced = true;
  out('已包住 fs.watch / fs.watchFile');
}
try { wrapWatch(); } catch (e) { out('wrapWatch 失败: ' + String(e?.message ?? e)); }

// ── v4-c：真相检测器：主线程是否真被堵 ──────────────────────────────────────
const loopDelay = monitorEventLoopDelay({ resolution: 10 });
loopDelay.enable();

// ── workspace 的两个可疑 await 点 ──────────────────────────────────────────
let ctxRef = null;
const wrappedSvc = new Set();
const poll = setInterval(() => {
  try {
    const sd = ctxRef?.get?.('storageDomain');
    if (sd && typeof sd.open === 'function' && !wrappedSvc.has('sd')) {
      wrappedSvc.add('sd');
      const orig = sd.open.bind(sd);
      sd.open = function tracedOpen(spec, ...rest) {
        const t = performance.now();
        const label = String(spec?.name ?? spec?.id ?? spec).slice(0, 60);
        out(`OPEN  storageDomain.open(${label}) 起`);
        const p = orig(spec, ...rest);
        if (p && typeof p.then === 'function') {
          p.then(
            (v) => out(`OPEN  storageDomain.open(${label}) 完成 ${Math.round(performance.now() - t)}ms`),
            (e) => out(`OPEN  storageDomain.open(${label}) 失败 ${Math.round(performance.now() - t)}ms ${String(e?.message ?? e).slice(0, 120)}`),
          );
        }
        return p;
      };
    }
    const sp = ctxRef?.get?.('sessionPersistence');
    if (sp && typeof sp.list === 'function' && !wrappedSvc.has('sp')) {
      wrappedSvc.add('sp');
      const orig = sp.list.bind(sp);
      sp.list = function tracedList(...args) {
        const t = performance.now();
        seq += 1;
        const n = seq;
        out(`LIST#${n} 起  ::  ${callerFrames(2, 6)}`);
        const p = orig(...args);
        if (p && typeof p.then === 'function') {
          p.then(
            (v) => out(`LIST#${n} 完成 ${Math.round(performance.now() - t)}ms  返回 ${Array.isArray(v) ? v.length : typeof v} 条`),
            (e) => out(`LIST#${n} 失败 ${Math.round(performance.now() - t)}ms ${String(e?.message ?? e).slice(0, 120)}`),
          );
        }
        return p;
      };
    }
    if (wrappedSvc.size === 2) clearInterval(poll);
  } catch { /* 忽略 */ }
}, 2);
poll.unref?.();

// ── 每秒心跳 ────────────────────────────────────────────────────────────────
let lastEru = null;

function dumpSyncSites() {
  out('── 同步 fs 调用点 TOP20（仅统计 >= ' + SYNC_SLOW_MS + 'ms 的单次调用）──');
  const top = [...syncSites].sort((a, b) => b[1].ms - a[1].ms).slice(0, 20);
  for (const [site, r] of top) {
    out(`   ${String(Math.round(r.ms)).padStart(7)}ms  ${String(r.n).padStart(4)}次  单次最大 ${Math.round(r.max)}ms  ${r.op}  ::  ${site}`);
  }
  out(`── 同步 fs 合计 ${syncCallCount} 次 / ${Math.round(syncTotalMs)}ms（其中 >=${SYNC_SLOW_MS}ms 的 ${syncSites.size} 个调用点）──`);
}

function dumpModuleCost() {
  out(`── 模块加载 TOP30（共 ${modCount} 次 require / ${Math.round(modTotalMs)}ms）──`);
  const top = [...moduleCost].sort((a, b) => b[1].ms - a[1].ms).slice(0, 30);
  for (const [k, r] of top) {
    out(`   ${String(Math.round(r.ms)).padStart(7)}ms  ${String(r.n).padStart(5)}次  单次最大 ${Math.round(r.max)}ms  ${k}`);
  }
}

function dumpAsyncSites() {
  out(`── 异步 fs 调用点 TOP30（按累计 ms，采样 ${siteCalls} 次调用点）──`);
  const top = [...asyncSites].sort((a, b) => b[1].ms - a[1].ms).slice(0, 30);
  for (const [k, r] of top) {
    out(`   ${String(Math.round(r.ms)).padStart(8)}ms  ${String(r.n).padStart(5)}次  单次最大 ${String(Math.round(r.max)).padStart(6)}ms  ${k}`);
  }
}

function dumpWatches() {
  out(`── fs.watch 汇总：${watchTotal} 次注册 / ${Math.round(watchMs)}ms 累计 / ${watchSlow} 次 >20ms ──`);
  if (watchTotal > 0) {
    out(`   平均每次 ${(watchMs / watchTotal).toFixed(2)}ms —— 若被 watch 的目录数达到数千，即是句柄风暴`);
  }
  const bySite = [...watchSites].sort((a, b) => b[1].ms - a[1].ms).slice(0, 15);
  out('   调用点 TOP15：');
  for (const [k, r] of bySite) {
    out(`   ${String(Math.round(r.ms)).padStart(8)}ms  ${String(r.n).padStart(5)}次  单次最大 ${String(Math.round(r.max)).padStart(6)}ms  ${k}`);
  }
  const byPath = [...watchedPaths].sort((a, b) => b[1] - a[1]).slice(0, 20);
  out(`   被 watch 的路径共 ${watchedPaths.size} 个，TOP20：`);
  for (const [p, n] of byPath) out(`   ${String(n).padStart(6)}  ${p.slice(0, 130)}`);
}

export function apply(ctx) {
  ctxRef = ctx;
  out(`=========== startup-trace v4 applied（uptime ${t0iso}ms）===========`);

  const hb = setInterval(() => {
    const sec = Math.floor((Date.now() - T0) / 1000);
    let res = '';
    try {
      const hist = {};
      for (const r of process.getActiveResourcesInfo?.() ?? []) hist[r] = (hist[r] ?? 0) + 1;
      res = Object.entries(hist).map(([k, v]) => `${k}×${v}`).join(' ');
    } catch { /* 忽略 */ }
    let elu = '';
    try {
      const e = performance.eventLoopUtilization(lastEru);
      lastEru = performance.eventLoopUtilization();
      elu = `elu=${(e.utilization * 100).toFixed(1)}% act=${Math.round(e.active)}ms`;
    } catch { /* 忽略 */ }
    const heap = Math.round(process.memoryUsage().heapUsed / 1048576);
    const b = buckets.get(sec - 1) ?? {};
    const fsLine = Object.entries(b).map(([k, v]) => `${k}:${v}`).join(' ') || '-';
    let lag = '';
    try {
      const p99 = (loopDelay.percentile(99) / 1e6).toFixed(0);
      const mx = (loopDelay.max / 1e6).toFixed(0);
      lag = `lag99=${p99}ms lagMax=${mx}ms`;
      loopDelay.reset();
    } catch { /* 忽略 */ }
    out(`T+${sec}s  fs[上 1s]=${fsLine}  inflight=${inflight}  ${elu}  ${lag}  heap=${heap}MB  sync=${Math.round(syncTotalMs)}ms/${syncCallCount}次 watch=${watchTotal}次/${Math.round(watchMs)}ms mod=${modCount}个/${Math.round(modTotalMs)}ms  res=${res}`);

    if ((Date.now() - T0) > STOP_AFTER_MS) {
      clearInterval(hb);
      out('── 路径前缀直方图 TOP25 ──');
      const top = [...pathHist].sort((a, b) => b[1] - a[1]).slice(0, 25);
      for (const [k, v] of top) out(`   ${String(v).padStart(6, ' ')}  ${k}`);
      out(`── 合计 ${[...pathHist.values()].reduce((a, b) => a + b, 0)} 次异步文件操作 ──`);
      dumpSyncSites();
      dumpAsyncSites();
      dumpWatches();
      dumpModuleCost();
      out('=========== startup-trace v4 结束 ===========');
    }
  }, 1000);
  hb.unref?.();

  ctx.effect(() => () => {
    clearInterval(hb);
    clearInterval(poll);
    try { loopDelay.disable(); } catch { /* 忽略 */ }
    out('=========== startup-trace v4 disposed ===========');
  }, 'startup-trace.timers()');
}
