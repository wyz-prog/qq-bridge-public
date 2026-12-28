// 整函数搬出：pickUpgradeTarget（79 行，原 src/bridge.js L15745~L15823）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPickUpgradeTarget(deps) {
  const tierHealth = deps.tierHealth;
  const upgradeGuardDecision = deps.upgradeGuardDecision;
  const lastBadAtOf = deps.lastBadAtOf;
  const logThrottled = deps.logThrottled;
  const modelTierFailAt = deps.modelTierFailAt;
  const tierRecentFails = deps.tierRecentFails;
  const resolveModelChain = deps.resolveModelChain;
  const chainPolicy = deps.chainPolicy;
  const currentContextTokens = deps.currentContextTokens;
  const kindCeilingOf = deps.kindCeilingOf;
  const isTierBlocked = deps.isTierBlocked;
  const modelWindowOf = deps.modelWindowOf;
  const tierProbe = deps.tierProbe;
  const quotaAtLimit = deps.quotaAtLimit;
  const recentBadCount = deps.recentBadCount;
  const adaptiveRegulateCfg = deps.adaptiveRegulateCfg;
  const tierLoadSnapshot = deps.tierLoadSnapshot;
  const tierConcurrencyLimit = deps.tierConcurrencyLimit;
  const providerLoadSnapshot = deps.providerLoadSnapshot;
  const providerConcurrencyLimit = deps.providerConcurrencyLimit;
  const HEALTH_UPGRADE_BLOCK_MS = deps.HEALTH_UPGRADE_BLOCK_MS;

  function pickUpgradeTarget(key, cur, ctxOverride) {
    if (!(cur > 0)) return -1;
    const chain = resolveModelChain(key);
    const policy = chainPolicy();
    // 2026-11-04：升档也必须看窗口。原来只看「探针 ok + 安静期够了」就升，
    // 实测 02:29 / 02:34 两次把群聊从 qwen-flash(1M) 拉回 glm-4.5-flash(131K)，
    // 而那时上下文已经 165K —— 升上去立刻 1261，再降回来，每 5 分钟白烧一轮。
    // 升档本意是「换回更划算的档」，不是「换回装不下的档」。
    const ctx = ctxOverride != null ? Math.max(0, Number(ctxOverride) || 0) : currentContextTokens(key);
    const need = ctx > 0 ? Math.ceil(ctx * policy.contextPreferRatio) : 0;
    // 群聊付费天花板：升档只考虑免费段内的档（不得越过 kindCeiling）
    const ceil = kindCeilingOf(key);
    const top = Math.min(cur, ceil === Infinity ? cur : ceil);
    for (let i = 0; i < top; i += 1) {
      const tier = `${chain[i].provider}/${chain[i].model}`;
      if (isTierBlocked(tier)) continue; // 隔离中 / 冷却中
      // 窗口装不下当前上下文 → 跳过（没配窗口的档乐观放行）
      if (need > 0) {
        const win = modelWindowOf(chain[i].provider, chain[i].model);
        if (win > 0 && win < need) continue;
      }
      const probe = tierProbe(tier);
      // 探针明确说额度用尽/鉴权失败 → 跳过；说限流 → 照样给机会（限流是分钟级的事）。
      // 2026-11-15：`skip` 不再一律挡。skip 的语义是「这一档没有可打的探针」
      //（码道/果办只有插件缓存，免费道没有 ping 端点），**不是**「这档不能用」。
      // 旧写法让这些档永远当不了升档目标，会话一旦降到它们下面、或降过它们，就再也爬不回来
      //（内部链首 codearts 正是这种档）。缓存里积分已归零才算真没额度，单独挡。
      if (probe && (probe.kind === 'quota' || probe.kind === 'hard')) continue;
      if (probe && probe.balance != null && Number(probe.balance) <= 0) continue;
      // 2026-11-16 额度闸门：目标档额度已用 ≥ quotaGuardRatio（默认 90%）→ 不主动升回去。
      // 不加这一条会和下面的「额度下移」形成死循环：升回 90% 的链首 → 智能调控立刻又把
      // 会话赶下来 → 每轮探针白抖一次。升档的本意是「换回更划算的档」，额度快满的档不划算。
      if (quotaAtLimit(chain[i].provider)) continue;
      // 实时健康护栏（2026-11-07）：这一档最近 30 分钟在**真实调用**里失败 ≥2 次，
      // 就别升回去。否则会形成「降下去 → 30 分钟后又升回正在限流的档 → 再撞一次」的循环，
      // 用户看到的就是「一直在报错」，而链上还有几档额度全闲着。
      // 用事件驱动的健康层，不额外打探针、不占额度。
      if (recentBadCount(tierHealth.get(tier), Date.now(), HEALTH_UPGRADE_BLOCK_MS) >= 2) continue;
      // 2026-11-08 升档护栏（应对实时变化）：旧版只看「30 分钟内 ≥2 次失败」，
      // 01:06 仍把 3 个会话一起升到 01:03 刚撞过 503 的 hfapi/hy3（只有 1 次失败），
      // 8 分钟后 01:14 又撞一次。补两条：近期**任何**真实失败 + 目标档/账号并发。
      // typeof 守卫：按源码切段的离线回归仍能跑同一份实现。
      if (typeof adaptiveRegulateCfg === 'function') {
        const ad = adaptiveRegulateCfg();
        let tierLoad = 0, tierCap = 0, provLoad = 0, provCap = 0;
        if (ad.enabled && ad.upgradeCheckConcurrency) {
          try {
            const load = tierLoadSnapshot();
            tierLoad = Number(load.get(tier) || 0);
            tierCap = tierConcurrencyLimit(tier);
            const pm = providerLoadSnapshot(load);
            provLoad = Number(pm.get(String(chain[i].provider)) || 0);
            provCap = providerConcurrencyLimit(String(chain[i].provider));
          } catch { /* 拿不到并发快照就退化为只判失败安静期，绝不阻断升档主流程 */ }
        }
        const guard = upgradeGuardDecision({
          enabled: ad.enabled, quietAfterFailMs: ad.upgradeQuietAfterFailMs,
          lastBadAt: lastBadAtOf(tierHealth.get(tier)), now: Date.now(),
          checkConcurrency: ad.upgradeCheckConcurrency, tierLoad, tierCap, provLoad, provCap,
        });
        if (!guard.allow) {
          logThrottled(`up-guard:${tier}`, 10 * 60_000,
            `[adaptive] 暂不升到 ${tier}：${guard.why}`);
          continue;
        }
      }
      const failedAt = Number(modelTierFailAt.get(tier) || 0);
      if (failedAt) {
        // 安静期：探针刚确认可用只需 probeRestoreMs；没有佐证用 restoreMs；
        // 一小时内挂过多次则指数拉长（封顶 probeMaxQuietMs）。
        const fails = Math.max(1, tierRecentFails(tier));
        const base = probe?.kind === 'ok' ? policy.probeRestoreMs : policy.restoreMs;
        const quiet = Math.min(policy.probeMaxQuietMs, base * Math.pow(2, Math.min(3, fails - 1)));
        if (Date.now() - failedAt < quiet) continue;
      }
      return i;
    }
    return -1;
  }

  return pickUpgradeTarget;
}
