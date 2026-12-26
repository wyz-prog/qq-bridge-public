/**
 * DSH 启动提速补丁：`configEditor.configuration()` 结果缓存
 *
 * ── 为什么需要（2026-11-24 三轮实测，全是数字不是推测）────────────────────
 * 第三轮 CPU 采样（pid 51096，35206 个 500µs 样本）：
 *   `dsh-config-editor/lib/index.js:39 configuration()` 的 **inclusive 占比 79.7%（≈14.0s）**，
 *   而这一轮 profile 只覆盖到 +42.8s —— 占的是「40.7 秒主线程全阻塞」里的大头。
 *   计数器（CFG# 行）另外证明：+42.5s~+63s 之间它又被调了 **59 次、累计 17.5 秒**
 *   （约 296ms/次）。两段相加约 31 秒，正好对上启动期那两次巨块。
 *
 * 调用方（profile 按调用链聚合，不是猜的）：
 *   51.2%  dsh-vision-router/lib/live-model-discovery.js
 *            configEditorProviders ← piProfilesState / rawPiProfiles / providerPlan /
 *            discover / pump；以及 invalidate → reconcileConfiguredProviders → queueConfigured
 *   ~25%   dsh-settings/lib/index.js:413 describe   ← cost-meter balanceModelRoute / localeOf、
 *            dsh-mnemon nativeDescriptor
 *   也就是说：模型路由、计费、设置表单各自独立地反复问同一件事。
 *
 * ── 为什么可以缓存（读源码得出，不是想当然）────────────────────────────────
 * `configuration()` 的返回值完全由两个输入决定：
 *   ① 磁盘上的 profile：`loadProfileDirectory("dsh", profile.dir, profile.installAnchor)`
 *      —— 每次调用都完整重读 39 个 bundle（~1200 次 syscall）+ composeEntries 全家桶；
 *   ② 当前 loader 里的 entry 集合：`this.entries()`（纯内存，很快）。
 * 两者不变 ⇒ 结果必然一模一样。所以缓存键 = (profile 文件版本, entry 集合签名)。
 * 不存在「数据会自己变」的情况：profile 变了 mtime/size 必变，entry 变了签名必变。
 *
 * ── 做法 ───────────────────────────────────────────────────────────────────
 * 不重写 configuration() 的逻辑（那才是容易改错的地方），只把**外层调用**包起来：
 *   · 命中：直接返回缓存，并把 inherited/override 各 structuredClone 一份 —— 语义与
 *     原实现「每次返回全新对象」保持一致，调用方互相改不到；
 *   · 未命中：原样调用原函数，再按当前 (版本, 签名) 记账；
 *   · 版本用 statSync(patch.yml) + statSync(package.json) 的 mtimeMs/size 拼成，成本 ~16µs；
 *   · `edit()` 一被调用就作废缓存（配置面板改东西立刻可见）；
 *   · **只在启动窗口内生效**（默认 600s），窗口外完全旁路 —— 日常使用零行为改变。
 * 不改 asar、不改任何上游代码；从 cordis.patch.yml 删掉 insert 段即完全恢复原状。
 *
 * ── 为什么包 prototype 而不是等 ctx.get() ─────────────────────────────────
 * 第三轮实测教训：boot-timeline 用 50ms 轮询 `ctx.get('configEditor')` 抢包装，
 * 结果 +42.5s 才装上 —— 因为主线程从 +1.8s 起就被这一大坨同步 I/O 堵死，定时器
 * 根本没机会跑。等到 +42s 再包，等于前面 14 秒一点没省。改成动态 import 拿 class
 * 直接改 prototype，发生在任何实例被 new 出来之前，与主线程是否卡死无关。
 */

import { appendFileSync, statSync } from 'node:fs';

export const name = 'dsh-config-cache';

const OUT = process.env.DSH_CONFIG_CACHE_OUT ?? '/srv/\agent-data\\.dsh\\logs\\config-cache.log';
const T0 = Date.now();
/** 缓存只在启动窗口内开；窗口外一律旁路，保证日常交互零风险。 */
const WINDOW_MS = Number(process.env.DSH_CONFIG_CACHE_WINDOW_MS ?? 600_000);
const ENABLED = process.env.DSH_CONFIG_CACHE !== '0';
const MOD = 'file:///D:/DSH-Desktop/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-config-editor/lib/index.js';

const stat = { calls: 0, hits: 0, misses: 0, savedMs: 0, missMs: 0, bypass: 0 };

const log = (msg) => {
  try { appendFileSync(OUT, `[CFGCACHE +${Date.now() - T0}ms] ${msg}\n`); } catch { /* 落盘失败不影响主流程 */ }
};

/** entry 签名：id + fiber 身份。fiber 换了（热重载重建）签名就得变，否则会返回死引用。 */
const fiberIds = new WeakMap();
let fiberSeq = 0;
const fiberIdOf = (fiber) => {
  if (fiber === null || typeof fiber !== 'object') return 0;
  let id = fiberIds.get(fiber);
  if (id === undefined) { fiberSeq += 1; id = fiberSeq; fiberIds.set(fiber, id); }
  return id;
};

export async function apply(ctx) {
  if (!ENABLED) { log('DSH_CONFIG_CACHE=0，补丁不启用'); return; }

  let Cls;
  try {
    const mod = await import(MOD);
    Cls = mod.default ?? mod.ConfigEditor;
  } catch (e) {
    log(`动态 import 失败，补丁不启用：${e?.message ?? e}`);
    return;
  }
  const proto = Cls?.prototype;
  if (!proto || typeof proto.configuration !== 'function') { log('没拿到 configuration()，补丁不启用'); return; }
  if (proto.__configCacheInstalled) { log('已装过，跳过'); return; }
  proto.__configCacheInstalled = true;

  const origConfiguration = proto.configuration;
  const origEdit = proto.edit;

  /** 当前 profile 文件版本（profile 改了这里必变）。 */
  const versionOf = (self) => {
    try {
      const pc = self.ownerContext?.profileContext;
      if (!pc) return 'nopc';
      const parts = [];
      for (const f of [pc.patchPath, pc.dir ? `${pc.dir}\\package.json` : null]) {
        if (!f) continue;
        try {
          const st = statSync(f);
          parts.push(`${st.mtimeMs}:${st.size}`);
        } catch { parts.push('absent'); }
      }
      return parts.join('|');
    } catch { return 'err'; }
  };

  const sigOf = (entries) => {
    try {
      return entries.map((e) => `${e.options.id}#${fiberIdOf(e.fiber)}`).join('|');
    } catch { return `err${Date.now()}`; }
  };

  /** 与原实现一致的「每次给你一份新对象」，只是底层数据来自缓存。 */
  const detach = (rows) => rows.map((r) => ({
    entry: r.entry,
    inherited: structuredClone(r.inherited),
    override: structuredClone(r.override),
  }));

  proto.configuration = function cachedConfiguration(...args) {
    stat.calls += 1;
    if (Date.now() - T0 > WINDOW_MS) { stat.bypass += 1; return origConfiguration.apply(this, args); }

    let ver;
    let sig;
    try {
      ver = versionOf(this);
      sig = sigOf(this.entries());
    } catch {
      stat.bypass += 1;
      return origConfiguration.apply(this, args);
    }

    const hit = this.__cfgCache;
    if (hit && hit.ver === ver && hit.sig === sig) {
      stat.hits += 1;
      stat.savedMs += hit.costMs;
      return detach(hit.rows);
    }

    const t = performance.now();
    const rows = origConfiguration.apply(this, args);
    const costMs = performance.now() - t;
    stat.misses += 1;
    stat.missMs += costMs;
    this.__cfgCache = { ver, sig, rows, costMs };
    return detach(rows);
  };

  // 配置面板一改就要立刻可见：edit() 结束（无论成败）后作废缓存。
  if (typeof origEdit === 'function') {
    proto.edit = async function cachedEdit(...args) {
      try {
        return await origEdit.apply(this, args);
      } finally {
        this.__cfgCache = undefined;
        log('edit() 已执行，缓存作废');
      }
    };
  }

  const report = setInterval(() => {
    if (stat.calls === 0) return;
    const total = stat.missMs + stat.savedMs;
    log(
      `configuration() 调用 ${stat.calls} 次｜命中缓存 ${stat.hits}｜真跑 ${stat.misses}｜旁路 ${stat.bypass}｜`
      + `真跑累计 ${Math.round(stat.missMs)}ms｜若全不缓存约 ${Math.round(total)}ms｜省掉 ${Math.round(stat.savedMs)}ms`,
    );
  }, 15_000);
  report.unref?.();

  ctx?.effect?.(() => () => {
    clearInterval(report);
    try { delete proto.configuration; } catch { /* 忽略 */ }
    if (typeof origEdit === 'function') { try { delete proto.edit; } catch { /* 忽略 */ } }
    proto.__configCacheInstalled = false;
    log(`disposed（调用 ${stat.calls} 次 / 命中 ${stat.hits} / 真跑 ${stat.misses} / 省 ${Math.round(stat.savedMs)}ms）`);
  }, 'config-cache.wrap()');

  log(`已包住 ConfigEditor.prototype.configuration（窗口 ${WINDOW_MS}ms，命中即省一次全量重读）`);
}
