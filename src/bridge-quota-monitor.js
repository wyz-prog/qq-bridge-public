// bridge-quota-monitor.js —— 从 bridge.js main() 工厂化搬出的 1 个函数（runQuotaMonitor）。
// 依赖全部显式注入，缺一个启动即抛错，不允许静默 undefined。
import { log } from './bridge-log.js';
import { quotaProbeDayKey, normalizeProviderId } from './bridge-pure-utils-misc.js';

const REQUIRED_DEPS = ["chainPolicy","quotaProbeUsedToday","saveQuotaMonitorState","anyTurnInFlight","probeUsageOnce","bumpProbeUsage","tiersOfProvider","recordProbeHealth","quotaProbeTargets","refreshAutoPromotion","evaluateUpgradeAll","quotaMonitorState","QUOTA_USAGE_PROBES","QUOTA_USAGE_BLOCK_RATIO","QUOTA_POOL_BACKED_PROVIDERS","sleep","applyProbeResult","probeTierOnce","getQuotaMonitorRunning","getQuotaProbeBudgetWarnedDay","getQuotaProbeDeferrals","getQuotaProbeRetryTimer","setQuotaMonitorRunning","setQuotaProbeBudgetWarnedDay","setQuotaProbeDeferrals","setQuotaProbeRetryTimer"];

export function createQuotaMonitor(deps = {}) {
  const missing = REQUIRED_DEPS.filter((k) => !(k in deps));
  if (missing.length) throw new Error(`${missing.join(', ')} 缺失：工厂化模块依赖必须全部注入`);
  const quotaMonitorRunning = { get value() { return deps.getQuotaMonitorRunning(); }, set value(v) { deps.setQuotaMonitorRunning(v); } };
  const quotaProbeBudgetWarnedDay = { get value() { return deps.getQuotaProbeBudgetWarnedDay(); }, set value(v) { deps.setQuotaProbeBudgetWarnedDay(v); } };
  const quotaProbeDeferrals = { get value() { return deps.getQuotaProbeDeferrals(); }, set value(v) { deps.setQuotaProbeDeferrals(v); } };
  const quotaProbeRetryTimer = { get value() { return deps.getQuotaProbeRetryTimer(); }, set value(v) { deps.setQuotaProbeRetryTimer(v); } };
  const chainPolicy = deps.chainPolicy;
  const quotaProbeUsedToday = deps.quotaProbeUsedToday;
  const saveQuotaMonitorState = deps.saveQuotaMonitorState;
  const anyTurnInFlight = deps.anyTurnInFlight;
  const probeUsageOnce = deps.probeUsageOnce;
  const bumpProbeUsage = deps.bumpProbeUsage;
  const tiersOfProvider = deps.tiersOfProvider;
  const recordProbeHealth = deps.recordProbeHealth;
  const quotaProbeTargets = deps.quotaProbeTargets;
  const refreshAutoPromotion = deps.refreshAutoPromotion;
  const evaluateUpgradeAll = deps.evaluateUpgradeAll;
  const quotaMonitorState = deps.quotaMonitorState;
  const QUOTA_USAGE_PROBES = deps.QUOTA_USAGE_PROBES;
  const QUOTA_USAGE_BLOCK_RATIO = deps.QUOTA_USAGE_BLOCK_RATIO;
  const QUOTA_POOL_BACKED_PROVIDERS = deps.QUOTA_POOL_BACKED_PROVIDERS;
  const sleep = deps.sleep;
  const applyProbeResult = deps.applyProbeResult;
  const probeTierOnce = deps.probeTierOnce;

async function runQuotaMonitor(force = false, opts = {}) {
    if (quotaMonitorRunning.value) return;
    const policy = chainPolicy();
    // fastCycle：由「降级复测」触发的加密轮。低额度档不参与，否则会被探针自己耗光额度。
    const fastCycle = opts?.fastCycle === true;
    if (!force && Date.now() - Number(quotaMonitorState.lastRunAt || 0) < policy.probeIntervalMs - 60_000) {
      // 2026-12-05：旧版直接 return，一轮被吞还不留痕——排查「探针为什么没跑」时
      // 日志里既没有完成行也没有跳过提示，误以为定时器坏了。跳过也要可观测。
      const waited = Date.now() - Number(quotaMonitorState.lastRunAt || 0);
      log(`[quota] 常规轮跳过：距上次完成仅 ${Math.round(waited / 60000)} 分钟（门槛 ${Math.round((policy.probeIntervalMs - 60_000) / 60000)} 分钟），下一轮按完成时刻顺延`);
      return;
    }
    // 每日请求上限：到顶就整天不再探（force 也一样），把 lastRunAt 推到现在避免反复空转。
    if (quotaProbeUsedToday() >= policy.probeDailyLimit) {
      const day = quotaProbeDayKey();
      if (quotaProbeBudgetWarnedDay.value !== day) {
        quotaProbeBudgetWarnedDay.value = day;
        log(`[quota] 今日探针已达上限 ${policy.probeDailyLimit} 次，暂停探测至明天（账号保护）`);
      }
      quotaMonitorState.lastRunAt = Date.now();
      saveQuotaMonitorState();
      return;
    }
    // 连续躲 5 次就不再躲（防止热聊时把额度监测永远压住），但正常情况下一两分钟就有空档。
    if (anyTurnInFlight() && quotaProbeDeferrals.value < 5) {
      quotaProbeDeferrals.value += 1;
      // 只留一个重试定时器：主 interval 和恢复扫描都会调到这里，
      // 不设闸门的话躲一次就挂一个 timer，最后同时发起好几轮探测。
      if (!quotaProbeRetryTimer.value) {
        quotaProbeRetryTimer.value = setTimeout(() => {
          quotaProbeRetryTimer.value = null;
          void runQuotaMonitor(true).catch((e) => log(`[quota] 延后探测异常：${e?.message ?? e}`));
        }, 60_000);
        quotaProbeRetryTimer.value.unref?.();
      }
      return;
    }
    quotaProbeDeferrals.value = 0;
    quotaMonitorRunning.value = true;
    try {
      const usageCovered = new Set();
      // ① usage 型（按 provider）：一次拿到日额度用量，套用到该 provider 的**每一个**档位。
      for (const p of QUOTA_USAGE_PROBES) {
        const r = await probeUsageOnce(p);
        if (r.kind !== 'skip') bumpProbeUsage(p.provider);
        usageCovered.add(p.provider);
        quotaMonitorState.results[p.provider] = { at: Date.now(), kind: r.kind, detail: r.detail || '' };
        if (r.kind === 'skip') continue;
        const over = r.kind === 'usage' && r.ratio >= QUOTA_USAGE_BLOCK_RATIO;
        // 超额但 provider 有累计池兜底 → pool（可用，只是烧池），不给 quota（不可用）
        const kind = r.kind === 'usage'
          ? (over ? (QUOTA_POOL_BACKED_PROVIDERS.has(p.provider) ? 'pool' : 'quota') : 'ok')
          : r.kind;
        for (const t of tiersOfProvider(p.provider)) {
          quotaMonitorState.tiers[t.tier] = {
            at: Date.now(),
            kind,
            detail: r.detail || '',
            ratio: r.ratio ?? null,
            // 请求数维度：hfapi 这类公益站真正的硬墙，看板/体检要能直接看到 320/700。
            reqRatio: r.reqRatio ?? null,
            reqUsed: r.reqUsed ?? null,
            reqLimit: r.reqLimit ?? null,
          };
          applyProbeResult(t, r, 'usage');
          recordProbeHealth(t.tier, kind);
        }
        await sleep(1000); // 串行 + 间隔：别让探针自己和真实对话抢并发
      }
      // ② ping 型（按档）：usage 覆盖不到的 provider 才逐档探 1 token。
      for (const t of quotaProbeTargets()) {
        if (usageCovered.has(normalizeProviderId(t.provider))) continue;
        // 孤儿档（已退出所有链、只剩到期隔离记录）：6 小时补探一次就够。
        // 探通 → applyProbeResult 自动解除隔离、面板销红；探不通 → 保持红并留一条新鲜证据。
        if (t.orphan) {
          const lastAt = Number(quotaMonitorState.tiers[t.tier]?.at || 0);
          if (Date.now() - lastAt < 6 * 3600_000) continue;
        }
        // 低额度档（魔搭这类「每日按次数」的免费档）：① 不参与降级加密轮，否则一天被探 288 次
        // 直接吃光当日额度、探死自己；② 常规轮也要隔 slowProbeIntervalMs 才探一次。
        if (policy.slowProbeTiers.has(t.tier)) {
          if (fastCycle) continue;
          const lastAt = Number(quotaMonitorState.tiers[t.tier]?.at || 0);
          if (Date.now() - lastAt < policy.slowProbeIntervalMs) continue;
        }
        const r = await probeTierOnce(t);
        if (r.kind !== 'skip') bumpProbeUsage(t.tier);
        // 余额/积分这类能读到数字的探针结论要跟着落盘（2026-11-15）：
        // 控制台「模型链」要显示「积分余额 900」，不能只剩一句泛泛的「可用」。
        quotaMonitorState.tiers[t.tier] = {
          at: Date.now(), kind: r.kind, detail: r.detail || '',
          ...(r.balance != null ? {
            balance: r.balance,
            ...(r.balanceTotal != null ? { balanceTotal: r.balanceTotal } : {}),
            balanceUnit: r.balanceUnit || '',
            balanceExpireAt: r.balanceExpireAt || '',
            // 2026-11-17：分组批次（果办每日签到当天清零）也要落盘，否则下一轮促销读不到「今天到期」。
            ...(Array.isArray(r.balanceBatches) && r.balanceBatches.length ? { balanceBatches: r.balanceBatches } : {}),
            // 2026-11-15：把「这个积分数字有多新」一起落盘。码道/果办读的是插件缓存，
            // 面板只写「积分 1999/4600」会让人误以为刚查过；要么标「缓存 12 分钟前」，要么标「实时」。
            ...(r.balanceLive ? { balanceLive: true } : {}),
            ...(r.balanceCacheAt ? { balanceCacheAt: r.balanceCacheAt } : {}),
          } : {}),
        };
        recordProbeHealth(t.tier, r.kind);
        // 2026-11-28：灵犀探针能读到真实积分余额，这就是「额度证据」，按 usage 语义
        // 上报，绕开 PROBE_GATE 对 1-token ping 的拦截；余额为 0 时仍按 ping 处理，
        // 避免「余额见底但 1 token 碰巧能发」被误判成额度恢复。
        const probeKind = (normalizeProviderId(t.provider) === 'wps-lingxi' && r.balance != null && r.balance > 0) ? 'usage' : 'ping';
        if (r.kind !== 'skip') applyProbeResult(t, r, probeKind);
        await sleep(800);
      }
      // ③ provider 级汇总是给「看板 / 兼容旧读法」用的，判定一律按档（tiers）。
      for (const t of quotaProbeTargets()) {
        if (usageCovered.has(normalizeProviderId(t.provider))) continue;
        const tiers = tiersOfProvider(normalizeProviderId(t.provider)).map((x) => quotaMonitorState.tiers[x.tier]).filter(Boolean);
        if (!tiers.length) continue;
        const kind = tiers.some((x) => x.kind === 'ok' || x.kind === 'pool') ? 'ok'
          : tiers.every((x) => x.kind === 'quota') ? 'quota'
          : tiers.find((x) => x.kind !== 'ok' && x.kind !== 'pool')?.kind || 'fail';
        quotaMonitorState.results[t.provider] = {
          at: Date.now(),
          kind,
          detail: tiers.map((x) => x.kind).join('/'),
        };
      }
      quotaMonitorState.lastRunAt = Date.now();
      saveQuotaMonitorState();
      log(`[quota] 本轮探测完成：今日 ${quotaProbeUsedToday()}/${chainPolicy().probeDailyLimit} 次`);
      // 探针刚拿到新积分/新到期日 → 立刻重算促销方案（临期富余变了就要跟着更新）。
      try { refreshAutoPromotion('探针更新'); } catch { /* 下个周期 */ }
      // 探针跑完立刻评估升档：刚确认可用的档，不该让会话干等着慢慢下沉
      evaluateUpgradeAll();
    } finally {
      quotaMonitorRunning.value = false;
    }
  }

  return { runQuotaMonitor };
}
