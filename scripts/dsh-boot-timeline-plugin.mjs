/**
 * DSH 启动时间线诊断插件（临时插桩，定位「白屏很久」用）
 *
 * 为什么需要：322 秒既不在模块加载（实测 4.8s），也不在配置组装（68.9ms），
 * 而是卡在 `loader.await()` 里。第二轮插桩已拿到关键证据：
 *   - `workspace`（@deepseek-ai/dsh-workspace）在 LOADING 停留 61,957ms
 *   - 之后 tick 7 -> tick 8 间隔 191,303ms —— setInterval 被冻死，
 *     说明主线程被**同步阻塞**，不是「等 I/O」而是真的被占住了
 * 所以本轮新增两件事：
 *   1) 事件循环延迟探针（setImmediate 自旋 + 期望时间对比），把阻塞的
 *      「起止时刻、持续时长」精确打出来
 *   2) 阻塞前后各采一次 process.cpuUsage()，区分「CPU 忙等」和「同步 I/O 等待」
 * 同时修掉 v1 的缺陷：resolveName() 曾全部返回 <unknown>，因为事件触发时
 * entry.fiber 还没绑进 loader.entries()；现在改为「按 fiber 反查 + 缓存 id」，
 * 并在快照里把 id 与 fiber 绑定关系回填。
 *
 * 完全不改 asar、不改 host 代码，纯外部插件；从 cordis.patch.yml 移除即彻底失效。
 *
 * 状态语义（cordis Fiber.state）：
 *   0 = PENDING   （等待依赖服务）
 *   1 = LOADING   （inertia 正在 _reload）
 *   2 = ACTIVE    （已激活）
 *   3 = FAILED
 *   5 = DISPOSED  （inertia 正在 _unload）
 *
 * 输出：/home/user\.dsh\logs\boot-timeline.log
 */

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

// v3.4：用 createRequire 拿 CJS 的 node:inspector —— 本文件是 ESM，没有 require。
const requireCjs = createRequire(import.meta.url);

// 允许用环境变量覆盖输出路径：离线单测要写独立文件，不能污染真实启动日志
// （v3 的单测曾因为写死路径把 492KB 的真日志清空过一次）。
let OUT = '/home/user\\.dsh\\logs\\boot-timeline.log';
try {
  if (process.env.DSH_BOOT_TIMELINE_OUT) OUT = process.env.DSH_BOOT_TIMELINE_OUT;
} catch { /* 忽略 */ }
const T0 = Date.now();
/** 同目录下的两份副产物：CPU 采样汇总 + 启动期控制台错误原文 */
const SIDE_DIR = dirname(OUT);
const PROF_OUT = join(SIDE_DIR, 'boot-cpu-profile.txt');
const CONSOLE_OUT = join(SIDE_DIR, 'boot-console.log');
/** 事件循环延迟超过这个值就单独记一条（正常应在 10ms 内） */
const LAG_WARN_MS = 300;
/** 采样上限，避免插件永远活着 */
const STOP_AFTER_MS = 900_000;

const STATE_NAME = {
  0: 'PENDING',
  1: 'LOADING',
  2: 'ACTIVE',
  3: 'FAILED',
  5: 'DISPOSED',
};

// ── 缓冲写 ────────────────────────────────────────────────────────────────
// 2026-11-24 实测：每行一次 appendFileSync，在启动期 276 个 entry 的状态变更上
// 吃掉了 CPU 采样里的 11.9%（约 4.8 秒）—— 插桩本身成了被测对象的一部分，
// 既拖慢启动又污染画像。改为攒批落盘：满 120 行或定时器/收尾时一次性写。
// 缓冲只在主线程能跑的时候才可能溢出，所以不会丢「卡死期间」之前的记录。
const OUT_BUF = [];
let outBusy = false;
function flushOut() {
  if (outBusy || OUT_BUF.length === 0) return;
  outBusy = true;
  try {
    const text = OUT_BUF.join('');
    OUT_BUF.length = 0;
    appendFileSync(OUT, text, 'utf8');
  } catch {
    /* 写不进去不影响 DSH 本身 */
  } finally {
    outBusy = false;
  }
}

function record(line) {
  const ms = String(Date.now() - T0).padStart(7, ' ');
  // pid 前缀：同一份日志会被 host / RENDERER / 多次冷启动混写，
  // 没有 pid 就无法判断某条记录属于哪次运行（v3 踩过这个坑，误把 8 小时前的
  // 记录当成本次启动的证据）。
  OUT_BUF.push(`[+${ms}ms][pid ${process.pid}] ${line}\n`);
  if (OUT_BUF.length >= 120) flushOut();
}

// 阶段日志：给每一步写「心跳」，卡在哪一步一眼可见（fetch 事件是缓冲的，
// 进程若在 emit 前挂掉就什么都看不到，所以用同步 appendFileSync 直写磁盘）
function stage(s) {
  try {
    appendFileSync(OUT, `[+${String(Date.now() - T0).padStart(7, ' ')}ms] [stage] ${s}\n`, 'utf8');
  } catch { /* 忽略 */ }
}

export const name = 'dsh-boot-timeline';

export function apply(ctx) {
  try {
    mkdirSync(dirname(OUT), { recursive: true });
  } catch {
    /* 忽略 */
  }

  // ── v3.4：启动期 CPU 采样 + 控制台原文落盘 ─────────────────────────────────
  // 为什么要有这一段：v3.3 已经能证明「定时器被饿死 54s」，但占住它的人是谁仍是黑箱。
  // 事件循环延迟探针本身在主线程上，卡住时它也跑不了，只能事后报一个总时长。
  // V8 的 CPU 采样器（Profiler）跑在**独立采样线程**上，主线程被同步代码锁死时
  // 照样能采到栈 —— 所以这里在 apply 最早期 Profiler.start()，等第一次 tick
  // （心跳恢复 = 卡顿结束）再 stop，把采样按「self time」聚合成排行榜。
  //
  // 同时把 console.error / console.warn 全量落盘：cordis 把插件激活失败的原因
  // 交给 logger，而 host 用 explorer.exe 快捷方式拉起、stdout 拿不到，
  // 于是 `modules state=FAILED` 这种最关键的原文一直无从得知。
  // 只在排障期间存在；从 cordis.patch.yml 摘掉本插件即彻底失效。
  const consoleHooked = [];
  const str = (a) => {
    if (a instanceof Error) return a.stack || a.message;
    if (typeof a === 'string') return a;
    try { return JSON.stringify(a); } catch { return String(a); }
  };
  for (const level of ['error', 'warn']) {
    const orig = console[level];
    if (typeof orig !== 'function') continue;
    console[level] = (...args) => {
      try {
        appendFileSync(
          CONSOLE_OUT,
          `[+${String(Date.now() - T0).padStart(7, ' ')}ms][pid ${process.pid}][${level}] `
          + args.map(str).join(' ').slice(0, 6000) + '\n',
          'utf8',
        );
      } catch { /* 落盘失败不能反过来影响 DSH */ }
      return orig.apply(console, args);
    };
    consoleHooked.push([level, orig]);
  }
  // cordis 把「插件激活失败」交给 ctx.logger.error(error)，而不是 console.error
  // （见 cordis-plugin-loader L93/L585），所以上面那层抓不到它。
  // host 是用 explorer.exe 快捷方式拉起的，stdout 也拿不到，唯一入口就是拦流。
  // 只落「像错误」的行，避免把正常日志灌成几百 MB。
  let streamBusy = false;
  for (const name of ['stdout', 'stderr']) {
    const stream = process[name];
    if (!stream || typeof stream.write !== 'function') continue;
    const orig = stream.write.bind(stream);
    stream.write = (chunk, enc, cb) => {
      try {
        if (!streamBusy) {
          streamBusy = true;
          const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
          if (/\b(error|Error|failed|Failed|throw|Throw|reject)\b/.test(text)) {
            appendFileSync(CONSOLE_OUT, `[+${String(Date.now() - T0).padStart(7, ' ')}ms][pid ${process.pid}][${name}] ${text.slice(0, 6000)}`, 'utf8');
          }
          streamBusy = false;
        }
      } catch { /* 落盘失败不能影响 DSH */ }
      return orig(chunk, enc, cb);
    };
  }

  let profiler = null;
  let profilerStopped = false;
  try {
    const { Session } = requireCjs('node:inspector');
    const session = new Session();
    session.connect();
    // 500µs 一采，54s 约 10 万样本；默认 1000µs 对「大块同步」也够，但热点函数
    // 可能只跑几十毫秒，采密一点才排得出来。
    session.post('Profiler.enable', () => {
      session.post('Profiler.setSamplingInterval', { interval: 500 }, () => {
        session.post('Profiler.start', (e) => {
          if (e) { record(`profiler.start 失败：${e.message}`); return; }
          profiler = session;
          record('=== CPU 采样已启动（500µs，独立采样线程）===');
        });
      });
    });
  } catch (e) {
    record(`profiler 不可用（本进程没有 node:inspector）：${e?.message ?? e}`);
  }

  const stopProfiler = (why) => {
    if (!profiler || profilerStopped) return;
    profilerStopped = true;
    try {
      profiler.post('Profiler.stop', (err, res) => {
        if (err || !res?.profile) { record(`profiler.stop 失败：${err?.message ?? '无 profile'}`); return; }
        try {
          const { nodes, startTime, endTime } = res.profile;
          const totalHits = nodes.reduce((n, x) => n + (x.hitCount || 0), 0);
          const spanMs = Math.round((endTime - startTime) / 1000);
          const self = new Map();
          const byUrl = new Map();
          for (const node of nodes) {
            const hits = node.hitCount || 0;
            if (!hits) continue;
            const cf = node.callFrame || {};
            const url = String(cf.url || '(native)').replace(/^file:\/\/\//, '');
            const fn = cf.functionName || '(anonymous)';
            const line = (cf.lineNumber ?? -1) + 1;
            const key = `${fn}  ${url}:${line}`;
            self.set(key, (self.get(key) || 0) + hits);
            byUrl.set(url, (byUrl.get(url) || 0) + hits);
          }
          const pct = (h) => (totalHits ? ((h / totalHits) * 100).toFixed(1) : '0.0');

          // ── 归因：把 (native) / node:internal 的采样往上追溯到第一个「真实文件」帧 ──
          // 第一版只排 self time，结果只看到 readFileUtf8 / existsSync 在烧 CPU，
          // 却不知道是谁在指挥它们 —— 等于知道有 8000 个样本在查文件、不知道查什么。
          // 这里给每个节点建立 parent 索引，然后：
          //   ① ownerOf：自底向上找到第一个 url 是真实磁盘文件的祖先帧，把样本记给它；
          //   ② hotStacks：把「自己 + 最近 3 个祖先」拼成调用链排行榜。
          const byId = new Map(nodes.map((n) => [n.id, n]));
          const parentOf = new Map();
          for (const n of nodes) for (const c of n.children || []) parentOf.set(c, n.id);
          const chainOf = (node, depth) => {
            const out = [];
            let cur = node;
            for (let i = 0; i < depth && cur; i += 1) {
              const cf = cur.callFrame || {};
              const url = String(cf.url || '').replace(/^file:\/\/\//, '');
              const fn = cf.functionName || '(anon)';
              // 真实文件帧带上「包名/文件名:行号」，否则一条 readFileUtf8 ← readFileSync
              // ← (anon) ← (anon) 的链子等于没说。
              const tail = /^[A-Za-z]:[\\/]/.test(url)
                ? `@${url.split(/[\\/]/).slice(-2).join('/')}:${(cf.lineNumber ?? -1) + 1}`
                : '';
              out.push(`${fn}${tail}`);
              cur = byId.get(parentOf.get(cur.id));
            }
            return out;
          };
          const isRealFile = (url) => /^[A-Za-z]:[\\/]/.test(url);
          const owner = new Map();
          const hotStack = new Map();
          for (const node of nodes) {
            const hits = node.hitCount || 0;
            if (!hits) continue;
            // ① 归属
            let cur = node;
            let ownerUrl = '(顶层/无 JS 调用者)';
            for (let i = 0; i < 40 && cur; i += 1) {
              const url = String(cur.callFrame?.url || '').replace(/^file:\/\/\//, '');
              if (isRealFile(url)) { ownerUrl = `${url}:${(cur.callFrame.lineNumber ?? -1) + 1}  [${cur.callFrame.functionName || '(anon)'}]`; break; }
              cur = byId.get(parentOf.get(cur.id));
            }
            owner.set(ownerUrl, (owner.get(ownerUrl) || 0) + hits);
            // ② 调用链（自己 + 8 个祖先）
            // v3.3 只留 3 层，结果 TOP1 的 existsSync ← packageDirFromAnchor 断在半路，
            // 看不出 21.6% 到底是谁在按着它跑 —— 3 层不够定位「放大器」。
            const cf = node.callFrame || {};
            const key = [
              cf.functionName || '(anon)',
              ...chainOf(byId.get(parentOf.get(node.id)), 8),
            ].join('  ←  ');
            hotStack.set(key, (hotStack.get(key) || 0) + hits);
          }
          const lines = [
            `# DSH 启动期 CPU 采样（${why}）`,
            `# 采样跨度 ${spanMs}ms，样本 ${totalHits} 个（500µs/次），pid ${process.pid}`,
            `# 「self%」= 该函数自己占的采样比例，不是含子调用的累计值`,
            '',
            '## 按文件聚合（哪个包/模块在烧 CPU）',
            ...[...byUrl.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25)
              .map(([u, h], i) => `${String(i + 1).padStart(2)}. ${pct(h).padStart(5)}%  ${String(h).padStart(6)}  ${u}`),
            '',
            '## 按函数聚合 TOP 45（self time）',
            ...[...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 45)
              .map(([k, h], i) => `${String(i + 1).padStart(2)}. ${pct(h).padStart(5)}%  ${String(h).padStart(6)}  ${k}`),
            '',
            '## 去往真实文件的归属（原生 I/O 往上追到第一个磁盘帧 —— 谁在指挥这些读写）',
            ...[...owner.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25)
              .map(([k, h], i) => `${String(i + 1).padStart(2)}. ${pct(h).padStart(5)}%  ${String(h).padStart(6)}  ${k}`),
            '',
            '## 热点调用链 TOP 30（自己 ← 8 层祖先）',
            ...[...hotStack.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30)
              .map(([k, h], i) => `${String(i + 1).padStart(2)}. ${pct(h).padStart(5)}%  ${String(h).padStart(6)}  ${k}`),
          ];
          writeFileSync(PROF_OUT, lines.join('\n') + '\n', 'utf8');
          // 原始 profile 一并留盘：以后想换维度重算（更深调用链、按 entry 归集、
          // 看 GC 分布）直接离线跑分析脚本就行，不用再重启一次 DSH 重新采样。
          try {
            writeFileSync(PROF_OUT.replace(/\.txt$/, '.cpuprofile'), JSON.stringify(res.profile), 'utf8');
          } catch { /* 原始件写失败不影响汇总 */ }
          record(`=== CPU 采样已停止并写出 ${PROF_OUT}（样本 ${totalHits}，跨度 ${spanMs}ms）===`);
        } catch (e) {
          record(`profiler 汇总失败：${e?.message ?? e}`);
        }
      });
    } catch (e) {
      record(`profiler.stop 抛错：${e?.message ?? e}`);
    }
  };

  stage('apply() 已进入');
  record(`=== boot-timeline armed v3.3（fiber.entry 取名 + LOADING 慢榜 + 排除 disabled）pid=${process.pid} exe=${process.execPath} ===`);
  record(`说明：延迟 > ${LAG_WARN_MS}ms 记「!!! 主线程阻塞」；IMPORT# 行记录每次 tree.import 的起止；STACK# 行是慢 import 期间的调用栈。`);

  // ── import 调用级追踪 ──────────────────────────────────────────────────────
  // v2 的盲区：只看到 30 个 entry「<no fiber>」，但不知道 import 是
  //   (a) 根本没被调用，(b) 被调用了但 promise 永不 settle，还是
  //   (c) settle 了但调用方没往下走。
  // 直接包住 EntryTree.import，就能把每一次调用的 specifier / 起止时间 / 耗时
  // 全部记下来。tree.import 是 loader 内的公共方法，包一层不改 asar。
  const importSeq = { n: 0 };
  /** importId -> 开始时刻（performance.now） */
  const importStarts = new Map();
  /** 已采样过的 importId */
  const sampleDone = new Set();
  /** 实际包住的 tree（可能晚于 apply 才出现） */
  let tracedTree;

  const wrapTree = () => {
    if (tracedTree) return true;
    let tree;
    try {
      // v3.1 修正：`ctx.loader` 本身就是 `EntryTree` 实例
      //（asar 里 `var Loader = class extends EntryTree`，loader 上没有 `.tree` 属性），
      // 所以 v3 写的 `ctx.loader.tree` 恒为 undefined，一次都没包上。
      tree = ctx.loader;
      // 兼容：万一将来 cordis 改了结构，loader.tree 存在就用它
      if (tree && typeof tree.import !== 'function' && tree.tree) tree = tree.tree;
    } catch { return false; }
    if (!tree || typeof tree.import !== 'function') return false;
    if (tree.__bootTraced) { tracedTree = tree; return true; }
    const origImport = tree.import.bind(tree);
    tree.import = function tracedImport(specifier, ...rest) {
      const id = ++importSeq.n;
      const t = performance.now();
      importStarts.set(id, t);
      importStarts.set(`spec:${id}`, specifier);
      record(`IMPORT#${id} START  ${specifier}`);
      let p;
      try {
        p = origImport(specifier, ...rest);
      } catch (e) {
        importStarts.delete(id);
        record(`IMPORT#${id} THROW  ${specifier}  ${String(e?.message ?? e).slice(0, 160)}`);
        throw e;
      }
      if (p && typeof p.then === 'function') {
        p.then(
          () => { importStarts.delete(id); record(`IMPORT#${id} OK     ${specifier}  (${Math.round(performance.now() - t)}ms)`); },
          (e) => { importStarts.delete(id); record(`IMPORT#${id} FAIL   ${specifier}  (${Math.round(performance.now() - t)}ms)  ${String(e?.message ?? e).slice(0, 160)}`); },
        );
      } else {
        importStarts.delete(id);
        record(`IMPORT#${id} SYNC   ${specifier}（非 Promise）`);
      }
      return p;
    };
    tree.__bootTraced = true;
    tracedTree = tree;
    record(`=== 已包住 EntryTree.import @ +${Date.now() - T0}ms ===`);
    return true;
  };

  // apply 时 tree 往往还没建（实测 +460ms 时 ctx.loader.tree 仍是 undefined），
  // 所以立刻试一次，失败就靠下面的 50ms 轮询补齐。
  if (!wrapTree()) {
    stage('ctx.loader.tree 尚未就绪，转 50ms 轮询等待');
  }

  // ── 50ms 轮询：等 tree 出现就挂包装 ────────────────────────────────────────
  // 保留全程轮询而不是只跑前 2 秒：tree 可能在任何时刻被重建，成本只有一次
  // 属性读取，可以忽略。
  const attachTimer = setInterval(() => {
    wrapTree();
    installCfgProbe();
  }, 50);
  attachTimer.unref?.();

  // ── 探针：configEditor.configuration() 被调了多少次（零行为改动，只计时）──────
  // CPU 采样说 app-boot 的 loadProfileDirectory 那一族占了 59.7%，但 asar 里
  // loadProfileDirectory 的静态调用点只有 8 处、desktop-host 启动时只调它一次。
  // 缺口只能是「某个调用点被循环触发」。configuration() 是唯一「每次访问都全量
  // loadProfileDirectory」的方法 —— 先把它数清楚，再决定要不要上缓存，避免对着
  // 一个只跑 3 次的方法写补丁。
  const cfgStat = { calls: 0, ms: 0, installed: false };
  const installCfgProbe = () => {
    if (cfgStat.installed) return true;
    let ce = null;
    try { ce = ctx.get?.('configEditor') ?? null; } catch { ce = null; }
    if (!ce || typeof ce.configuration !== 'function') return false;
    cfgStat.installed = true;
    const orig = ce.configuration.bind(ce);
    ce.configuration = function probedConfiguration(...args) {
      const t = performance.now();
      cfgStat.calls += 1;
      try {
        return orig(...args);
      } finally {
        cfgStat.ms += performance.now() - t;
      }
    };
    record(`CFG# 已包住 configEditor.configuration()（此前 0 次调用未计入）`);
    return true;
  };

  // ── 慢 import 期间的调用栈采样 ─────────────────────────────────────────────
  // 主线程被占时无法采样；但若某个 import promise 迟迟不 settle 而主线程空闲，
  // 定时抓一次当前调用栈可以证明「是谁在等」。
  const sampler = setInterval(() => {
    const long = [...importStarts.entries()]
      .filter(([k, t]) => typeof k === 'number' && performance.now() - t > 15_000);
    if (long.length === 0) return;
    for (const [id, t] of long.slice(0, 3)) {
      if (sampleDone.has(id)) continue;
      sampleDone.add(id);
      const spec = importStarts.get(`spec:${id}`);
      record(`STACK#${id} 已等待 ${Math.round((performance.now() - t) / 1000)}s：${spec ?? '?'}`);
      const stack = new Error('sampled').stack ?? '';
      for (const line of stack.split('\n').slice(1, 14)) record(`    ${line.trim()}`);
    }
  }, 5000);
  sampler.unref?.();

  // ── 名字解析：fiber -> entry id ────────────────────────────────────────────
  // v1/v2 的坑：遍历 ctx.loader.entries() 找 entry.fiber === fiber 永远匹配不上。
  // 原因（asar loader/lib/index.js L437-586 Entry._init）：entry.fiber 是在
  // `ctx.registry.plugin(...)` 之后才赋值的，而 internal/status 事件恰在 fiber
  // 创建瞬间触发 —— 此刻 entry.fiber 还是 undefined，所以遍历必然落空，
  // 于是满屏 <未命名/尚未绑定 N>，等于把最有价值的信息（是哪个插件卡住）丢了。
  //
  // v3.2 修正：cordis 在 fiber 上保留了反向引用 `fiber.entry`
  // （asar 里多处 `ctx.fiber.entry` / `if (fiber.entry) return fiber.entry.id`，
  //  以及 L767 `fiber.entry = fiber.parent[Entry.key]`），
  // 这个引用在 fiber 创建时就已就位，比 entry.fiber 早一个阶段，
  // 所以按它取名字是「同步可得」的，不需要延迟配对。
  const fiberId = new WeakMap();
  const nameOf = new WeakMap();
  const unresolved = new Set();

  const idOfEntry = (entry) => {
    if (!entry) return undefined;
    try {
      // 优先 options.id（配置里手写的 id，最贴近人读的键），
      // 其次 entry.id（cordis 生成的层级路径 a:b:c），最后 options.name（模块名）
      return entry.options?.id ?? entry.id ?? entry.options?.name ?? undefined;
    } catch {
      return undefined;
    }
  };

  const lookupByFiber = (fiber) => {
    const cached = fiberId.get(fiber);
    if (cached !== undefined) return cached;
    // ① 反向引用（同步可得，主要路径）
    let id;
    try {
      id = idOfEntry(fiber?.entry);
    } catch {
      /* 忽略 */
    }
    if (id !== undefined) {
      fiberId.set(fiber, id);
      return id;
    }
    // ② 兜底：遍历匹配（万一将来 cordis 改了 fiber.entry 的语义）
    try {
      for (const entry of ctx.loader?.entries?.() ?? []) {
        if (entry.fiber === fiber) {
          id = idOfEntry(entry);
          if (id !== undefined) {
            fiberId.set(fiber, id);
            return id;
          }
        }
      }
    } catch {
      /* 忽略 */
    }
    return undefined;
  };

  /** 每轮 tick 把还没配上名字的 fiber 再试一次 */
  const flushUnresolved = () => {
    for (const fiber of unresolved) {
      const id = lookupByFiber(fiber);
      if (id !== undefined) unresolved.delete(fiber);
    }
  };

  const resolveName = (fiber) => {
    const id = lookupByFiber(fiber);
    if (id !== undefined) return id;
    if (!unresolved.has(fiber)) unresolved.add(fiber);
    return nameOf.get(fiber) ?? `<未命名/尚未绑定 ${unresolved.size}>`;
  };

  // ── 事件循环延迟探针 ───────────────────────────────────────────────────────
  // 原理：setImmediate 会在当前轮事件循环末尾立刻执行；如果我们记录「本应执行的
  // 时刻」和「实际执行的时刻」，两者之差就是主线程被占住的时长。
  // 用 performance.now() 而非 Date.now()，避免系统时钟调整干扰。
  let expected = performance.now() + 50;
  let stopped = false;
  let lastCpu = process.cpuUsage();
  let peakLag = 0;

  const tickLoop = () => {
    if (stopped) return;
    const now = performance.now();
    const lag = now - expected;

    if (lag >= LAG_WARN_MS) {
      const cpu = process.cpuUsage(lastCpu);
      lastCpu = process.cpuUsage();
      const wallUs = lag * 1000;
      const busyUs = cpu.user + cpu.system;
      // busyUs/wallUs 接近 100% => 同步 CPU 忙等；远低于则 => 同步 I/O 等待或 GC
      const busyPct = wallUs > 0 ? Math.round((busyUs / wallUs) * 100) : 0;
      record(
        `!!! 主线程阻塞 ${Math.round(lag)}ms`
        + ` | CPU busy ${Math.round(busyUs / 1000)}ms / wall ${Math.round(lag)}ms = ${busyPct}%`
        + ` | user ${Math.round(cpu.user / 1000)}ms sys ${Math.round(cpu.system / 1000)}ms`,
      );
      peakLag = Math.max(peakLag, lag);
      // 阻塞刚结束、进程可能随时被判定致命错误而退出，这是最值得立刻落盘的一行。
      // 每轮阻塞只有一次，成本可忽略。
      flushOut();
    } else {
      // 没阻塞也要刷新 cpu 基线，避免累计值在下次真阻塞时虚高
      lastCpu = process.cpuUsage();
    }

    expected = performance.now() + 50;
    const handle = setImmediate(tickLoop);
    // 不阻止进程退出：DSH 本体有常驻事件源，探针不该成为唯一存活理由
    handle.unref?.();
  };
  const firstTick = setImmediate(tickLoop);
  firstTick.unref?.();

  // ── fiber 状态迁移 ─────────────────────────────────────────────────────────
  const since = new WeakMap();
  // v3.2 新增：每个 entry 在 LOADING 阶段的停留时长，启动结束后倒序排出来。
  // 之前只能靠人肉数日志（'在 LOADING 停留 NNNNNms' 几千行），
  // 真正的头号卡点（27.8s 那条）差点被淹没在探针 3 秒定时器的假象里。
  const dwellList = [];
  const DWELL_CAP = 4000;

  ctx.on('internal/status', (fiber, oldState) => {
    const now = Date.now();
    const prevAt = since.get(fiber);
    const dwell = prevAt === undefined ? null : now - prevAt;
    since.set(fiber, now);

    const from = STATE_NAME[oldState] ?? String(oldState);
    const to = STATE_NAME[fiber.state] ?? String(fiber.state);
    const name = resolveName(fiber);
    nameOf.set(fiber, name);
    // 只收「离开 LOADING」的样本：那是真正决定白屏时长的等待
    if (from === 'LOADING' && dwell !== null && dwellList.length < DWELL_CAP) {
      dwellList.push({ name, ms: dwell, at: now - T0 });
    }
    const dwellTxt = dwell === null ? '' : ` （在 ${from} 停留 ${dwell}ms）`;
    record(`${from} -> ${to}  ${name}${dwellTxt}`);

    // FAILED 时把异常原文带上。此前只知道「modules FAILED」却拿不到原因，
    // 只能翻 desktop.log —— 而 18:32 起那次启动根本没写 desktop.log，等于瞎猜。
    // cordis 把错误挂在 fiber.error 上，直接读它，不依赖任何日志通道。
    if (to === 'FAILED') {
      // cordis 的字段名在不同版本里挪过位置，所以不赌单一字段：
      // 按「最可能 → 兜底」顺序找，再把 fiber 上所有带 error/err/reason/message 的键都捞一遍。
      const picks = [];
      const tryPick = (label, v) => {
        if (v === undefined || v === null) return;
        const text = v?.stack ?? v?.message ?? (typeof v === 'string' ? v : null);
        if (text) picks.push(`${label} = ${String(text)}`);
      };
      tryPick('fiber.error', fiber?.error);
      tryPick('fiber._error', fiber?._error);
      tryPick('fiber.reason', fiber?.reason);
      tryPick('fiber.entry.error', fiber?.entry?.error);
      try {
        for (const k of Object.keys(fiber ?? {})) {
          if (!/err|reason|fail|message/i.test(k)) continue;
          tryPick(`fiber.${k}`, fiber[k]);
        }
      } catch { /* 忽略 */ }
      if (picks.length === 0) picks.push('（没找到任何异常字段，fiber 自有键：' + (() => { try { return Object.keys(fiber ?? {}).join(','); } catch { return '?'; } })() + '）');
      for (const block of picks) {
        for (const line of block.split('\n').slice(0, 10)) record(`    ERR ${name}: ${line.trim()}`);
      }
    }
  });

  // ── 快照 ───────────────────────────────────────────────────────────────────
  const dumpPending = () => {
    try {
      const entries = [...(ctx.loader?.entries?.() ?? [])];
      const rows = [];
      let active = 0;
      let disabled = 0;
      for (const entry of entries) {
        const fiber = entry.fiber;
        const id = entry.options?.id ?? entry.options?.name ?? '<unnamed>';
        // v3.4 修正：disabled 判定必须走 loader 的 getter（cordis-plugin-loader
        // lib/index.js:463 `get disabled()`），不能只看 options.disabled === true。
        // 原因有两个，都会让 `=== true` 漏判：
        //   ① loader 允许把 disabled 写成 `!!js <表达式>`（_resolveDisabled 会拿
        //      loader 上下文求值）。此时 options.disabled 是 `{__jsExpr: ...}` 对象，
        //      `=== true` 恒为 false；
        //   ② disabled 会从父 entry 一路继承下来（getter 里的 do/while 上溯）。
        // 漏判的后果就是这些行掉进下面的 `<no fiber>` 分支，被报成「import 未完成/
        // 失败」——bash-sandbox 那条假阳性（其余 22 行同类）就是这么来的。
        const isDisabled = (() => {
          try { if (entry.disabled === true) return true; } catch { /* getter 可能抛，退回原始字段 */ }
          try { return entry.options?.disabled === true; } catch { return false; }
        })();
        if (isDisabled) { disabled += 1; continue; }
        if (fiber === undefined) {
          // 真·未就绪才会到这里。把 options.disabled 原样带上，下次再出现能直接
          // 判断是「又一种 disabled 写法」还是「import 真的失败」。
          let raw = '?';
          try {
            const d = entry.options?.disabled;
            raw = d === undefined ? 'undefined' : (typeof d === 'object' ? `object(${Object.keys(d).join('|')})` : String(d));
          } catch { /* 忽略 */ }
          rows.push(`${id}  <no fiber>（import 未完成/失败；options.disabled=${raw}）`);
          continue;
        }
        // 顺手回填 fiber -> id，让后续事件行也能带上名字
        if (!fiberId.has(fiber)) fiberId.set(fiber, id);
        if (fiber.state === 2) { active += 1; continue; }
        const sinceAt = since.get(fiber);
        const stuck = sinceAt === undefined ? '?' : `${Date.now() - sinceAt}ms`;
        rows.push(`${id}  state=${STATE_NAME[fiber.state] ?? fiber.state}  已停 ${stuck}`);
      }
      const live = entries.length - disabled;
      record(`进度：ACTIVE ${active} / 共 ${live} 个启用 entry（另有 ${disabled} 个 disabled 按设计不加载；未就绪 ${rows.length}）`);
      if (rows.length === 0) return;
      for (const r of rows) record(`    ${r}`);
      // v3.2：按 LOADING 停留时长倒序，直接点名最慢的几个 entry。
      // 过滤 <3000ms：探针自身 3 秒定时器会让同一批 entry 看起来"刚好各停 3001ms"，
      // 那是假象，真正拖时间的是秒级以上的那几个。
      const slow = dwellList
        .filter((d) => d.ms >= 3000)
        .sort((a, b) => b.ms - a.ms)
        .slice(0, 8);
      if (slow.length > 0) {
        record(`  ── LOADING 慢榜 TOP${slow.length}（≥3s，已剔除定时器假象）──`);
        for (const d of slow) record(`     ${String(d.ms).padStart(6, ' ')}ms  ${d.name}`);
      }
    } catch {
      /* 忽略 */
    }
  };

  let ticks = 0;
  const timer = setInterval(() => {
    ticks += 1;
    const elapsed = Math.round((Date.now() - T0) / 1000);
    flushUnresolved();
    record(`=== tick ${ticks} @ +${elapsed}s（峰值阻塞 ${Math.round(peakLag)}ms）===`);
    record(`CFG# configuration() 累计 ${cfgStat.calls} 次 / ${Math.round(cfgStat.ms)}ms（未包住=${cfgStat.installed ? '否' : '是'}）`);
    dumpPending();
    // 卡顿结束的那一刻（心跳恢复）就是停采样的最佳时点：profile 里正好完整包含
    // 整个饿死窗口。若到 +25s 还没记录到 ≥2s 的阻塞，也停 —— 说明这一轮不卡，
    // 没必要让采样器一直烧 CPU。
    if (peakLag >= 2000 || elapsed >= 25) {
      stopProfiler(`tick ${ticks} @ +${elapsed}s，峰值阻塞 ${Math.round(peakLag)}ms`);
    }
    if (elapsed * 1000 > STOP_AFTER_MS) {
      clearInterval(timer);
      stopped = true;
      record('=== boot-timeline 采样结束（15 分钟）===');
    }
    // tick 是唯一「稳定回到事件循环」的时刻，把攒的缓冲一次性落盘。
    // 不放在 record 里逐行 flush，正是这轮修 11.9% 开销的关键。
    flushOut();
  }, 5000);
  timer.unref?.();

  ctx.effect(() => () => {
    clearInterval(timer);
    clearInterval(sampler);
    clearInterval(attachTimer);
    stopped = true;
    stopProfiler('插件被销毁');
    for (const [level, orig] of consoleHooked) console[level] = orig;
    record(`=== boot-timeline disposed（峰值主线程阻塞 ${Math.round(peakLag)}ms；import 调用 ${importSeq.n} 次，未 settle ${[...importStarts.keys()].filter(k => typeof k === 'number').length} 个）===`);
    flushOut();
  }, 'boot-timeline.timer()');
}
