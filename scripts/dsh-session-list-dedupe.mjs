/**
 * DSH 启动提速补丁：`sessionPersistence.list()` 去重 / 合流
 *
 * ── 为什么需要（2026-11-22 实测，不是推测）─────────────────────────────────
 * 冷启动前 60 秒，宿主进程做了 ~22,600 次文件操作：
 *   stat 10,193 / open 5,168 / readdir 4,771 / lstat 1,966 / readFile 472
 * 其中最大的单一来源是 `sessionPersistence.list()`：它在启动期被调用 6~8 次，
 * 每次都要完整枚举 791 个会话（779 次 readdir + 791 次 stat + 791 次 open/读首行），
 * 单次耗时 3.9~16.6s，并发执行时互相抢同一个 4 线程 libuv 池。
 *
 * 调用方（探针打栈实测）：
 *   1 @deepseek-ai/dsh-session-query   SessionCorpus.load → listPersisted
 *   2 @michengai/dsh-im-connect        SessionRouter.recoverHistory → attachMappedSessions
 *   3 @deepseek-ai/dsh-workspace       WorkspaceRegistry.listStoredHeaders   ← 决定 ready
 *   4 @michengai/dsh-im-connect        SessionRouter.knownSessionIds
 *   5 @deepseek-ai/dsh-session-query   SessionCorpus.listSessions（连调 3 次）
 *   6 dsh-world                        sourceArchive.catchUp
 *
 * 副作用不只是慢：同一秒出现过 1,632 个并发 FSReqPromise，把 libuv 池灌满，
 * 导致 `readdir /home/user\.dsh\sessions`（只有 13 个条目）排队排了 8,696ms。
 * 磁盘是三星 PM9A1 NVMe，单次 stat 实测 0.2ms —— 慢的不是盘，是突发并发。
 *
 * ── 关键事实（读源码 + 栈证明，决定本补丁的做法）───────────────────────────
 * `dsh-session-persistence-jsonl/lib/index.js:2608 async list(options)`：整个函数体
 * 只用到 `options?.signal` 一个字段（其余是 `this.tracker.pendingEntries()` 和
 * `listArtifacts`）。**没有任何 limit / includeArchived / 过滤类选项。**
 * ⇒ 所有调用方的返回结果是同一份东西，可以安全合流。
 *
 * ── 做法（v2）──────────────────────────────────────────────────────────────
 * 只包 `sessionPersistence.list()` 一个方法：
 *   · 把 signal 从参数里摘掉，真实枚举只跑一次且不受任何调用方 abort 影响
 *   · 结果按 30s TTL 缓存（仅启动 90s 内；之后 TTL=0，只做 in-flight 合流，
 *     保证日常使用绝不读到过期列表）
 *   · 每次返回**浅拷贝数组**，避免调用方互相改到同一份
 *   · AbortSignal 只挂到该调用方自己的 promise 上 —— 他 abort 只 reject 他自己，
 *     不会把别人正在等的那次枚举打掉
 *   · 监听 sessions 目录变化（fs.watch recursive）立刻作废缓存
 * 不改 asar、不改任何上游代码；从 cordis.patch.yml 删掉 insert 段即完全恢复原状。
 *
 * ── v1 为什么失败（保留记录，防止有人改回去）──────────────────────────────
 * v1 对「带 signal 的调用」直接旁路不去重 —— 实测 6 次里 #3~#6 全被旁路，
 * 只有 #1/#2 进缓存，而它们参数对象形态不同（`{}` vs 无参）导致 key 不一致，
 * 一个都没省掉：6 次 5.6~16.6s 全部真跑。
 *
 * ── 反向验证 ───────────────────────────────────────────────────────────────
 * 关掉本插件后 trace 里 `LIST#` 应全部是真耗时（5~17s，6~8 次）；
 * 开启后应只有 1 次真枚举，其余接近 0ms。汇总行写进 trace 日志，前缀 `[DEDUPE]`。
 */

import { watch, appendFileSync } from 'node:fs';

export const name = 'dsh-session-list-dedupe';

const SESSIONS_DIR = process.env.DSH_SESSIONS_DIR ?? '/srv/\agent-data\\.dsh\\sessions';
const OUT = process.env.DSH_LIST_DEDUPE_OUT ?? '/srv/\agent-data\\.dsh\\logs\\startup-trace.log';
/** 启动窗口内的缓存存活时间：6~8 次调用集中在 +12s ~ +41s，30s 足够全命中。 */
const BOOT_TTL_MS = Number(process.env.DSH_LIST_DEDUPE_TTL_MS ?? 30_000);
/** 超过这个时间后 TTL 归零，只保留 in-flight 合流 —— 日常使用不会读到旧列表。 */
const BOOT_WINDOW_MS = Number(process.env.DSH_LIST_DEDUPE_WINDOW_MS ?? 90_000);
const T0 = Date.now();

const abortError = () => {
  const e = new Error('The operation was aborted');
  e.name = 'AbortError';
  e.code = 'ABORT_ERR';
  return e;
};

export function apply(ctx) {
  // 不写 `export const inject`：那样 cordis 会等 sessionPersistence 的 fiber ACTIVE
  // 才 apply 本插件，而 workspace 的 [Service.init] 是在同一时刻起跑的 —— 谁先谁后
  // 没有保证，抢不到就白搭。改成「服务对象一注册就包住」，比 fiber 激活早得多
  //（探针实测：服务对象 +2.2s 就在，第一次 list() 调用在 +11.4s）。
  const install = () => {
    let sp = null;
    try { sp = ctx.get?.('sessionPersistence') ?? ctx.sessionPersistence; } catch { sp = null; }
    if (!sp || typeof sp.list !== 'function') return false;
    if (sp.__listDedupeInstalled) return true;
    sp.__listDedupeInstalled = true;
    wrap(sp);
    return true;
  };

  const wrap = (sp) => {
    const orig = sp.list.bind(sp);
    /** key -> { at, value } */
    const cache = new Map();
    /** key -> Promise */
    const inflight = new Map();
    const stat = { calls: 0, real: 0, saved: 0 };

    const log = (msg) => {
      const line = `[DEDUPE +${Date.now() - T0}ms] ${msg}\n`;
      try { appendFileSync(OUT, line); } catch { /* 落盘失败不影响主流程 */ }
      try { ctx.logger?.info?.(`session-list-dedupe: ${msg}`); } catch { /* 忽略 */ }
    };

    /**
     * 把 options 里的 signal 摘出来，并归一化空 options，
     * 让 `list()` / `list({})` / `list({signal})` 得到同一个 key（它们结果等价）。
     * 返回 { signal, cleanArgs }
     */
    const splitSignal = (args) => {
      const [opts, ...rest] = args;
      let signal = null;
      let keep = opts;
      if (opts && typeof opts === 'object' && !Array.isArray(opts)) {
        signal = opts.signal ?? opts.abortSignal ?? null;
        // 带 signal，或本身就是空对象 → 折叠掉，让 key 与无参调用一致
        if (signal || Object.keys(opts).length === 0) {
          const { signal: _s, abortSignal: _a, ...others } = opts;
          keep = Object.keys(others).length ? others : undefined;
        }
      }
      return { signal: signal ?? null, cleanArgs: keep === undefined ? rest : [keep, ...rest] };
    };

    /** 结果 promise 只对「这一个调用方」响应 abort，不影响共享枚举 */
    const attachAbort = (p, signal) => {
      if (!signal) return p;
      if (signal.aborted) return Promise.reject(signal.reason ?? abortError());
      return new Promise((resolve, reject) => {
        const onAbort = () => reject(signal.reason ?? abortError());
        signal.addEventListener('abort', onAbort, { once: true });
        p.then(
          (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
          (e) => { signal.removeEventListener('abort', onAbort); reject(e); },
        );
      });
    };

    sp.list = function dedupedList(...args) {
      stat.calls += 1;
      const { signal, cleanArgs } = splitSignal(args);

      let key;
      try { key = JSON.stringify(cleanArgs); } catch { key = '[]'; }

      const ttl = (Date.now() - T0) < BOOT_WINDOW_MS ? BOOT_TTL_MS : 0;
      if (ttl > 0) {
        const hit = cache.get(key);
        if (hit !== undefined && (Date.now() - hit.at) < ttl) {
          stat.saved += 1;
          return attachAbort(Promise.resolve(hit.value.slice()), signal);
        }
      }

      const running = inflight.get(key);
      if (running !== undefined) {
        stat.saved += 1;
        return attachAbort(running.then((v) => v.slice()), signal);
      }

      // 共享枚举：不带 signal，谁 abort 都不影响这次真实 I/O
      stat.real += 1;
      const p = orig(...cleanArgs).then((v) => {
        const value = Array.isArray(v) ? v : [];
        if (ttl > 0) cache.set(key, { at: Date.now(), value });
        inflight.delete(key);
        return value;
      }, (e) => {
        inflight.delete(key);
        throw e;
      });
      inflight.set(key, p);
      return attachAbort(p.then((v) => v.slice()), signal);
    };

    // 会话目录任何变化都作废缓存 —— 防止「刚建的会话看不到」
    let watcher = null;
    let pending = null;
    try {
      watcher = watch(SESSIONS_DIR, { recursive: true }, () => {
        if (pending) return;
        pending = setTimeout(() => { pending = null; cache.clear(); }, 200);
        pending.unref?.();
      });
      watcher.on('error', () => { /* 目录不存在/句柄失效都不影响主流程 */ });
    } catch {
      /* 没有 watch 也能工作，只是 TTL 到期前可能读到旧列表 */
    }

    // 启动结束后打一条汇总，方便回看这层补丁值不值
    const report = setTimeout(() => {
      if (stat.calls > 0) {
        log(`启动期 list() 调用 ${stat.calls} 次，真实枚举 ${stat.real} 次，省掉 ${stat.saved} 次（每次约 791 个会话的完整枚举）`);
      }
    }, 90_000);
    report.unref?.();

    ctx.effect(() => () => {
      clearTimeout(report);
      if (pending) clearTimeout(pending);
      try { watcher?.close(); } catch { /* 忽略 */ }
      try { delete sp.list; } catch { /* 忽略 */ }
      sp.__listDedupeInstalled = false;
      log(`disposed（应用存活 ${Math.round((Date.now() - T0) / 1000)}s；累计 list() ${stat.calls} 次 / 真实 ${stat.real} 次 / 省 ${stat.saved} 次）`);
    }, 'session-list-dedupe.wrap()');
  };

  if (install()) return;
  // 服务对象还没注册：2ms 轮询抢在第一次 list() 之前包住（实测首次调用在 +11.4s）
  const poll = setInterval(() => {
    try {
      if (install()) clearInterval(poll);
    } catch { /* 忽略 */ }
  }, 2);
  poll.unref?.();
  setTimeout(() => clearInterval(poll), 60_000).unref?.();
}
